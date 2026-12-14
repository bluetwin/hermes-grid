"""Hermes Grid: the read-only data layer.

Builds the three JSON documents the city draws (state, replay, trees) from the Hermes kanban and
session databases. Every database is opened read-only (mode=ro + query_only); nothing here writes
to Hermes. Only names, counts, statuses and timestamps leave: never message, comment or file text.

Used by the Hermes plugin (dashboard/plugin_api.py) and by the standalone server (server.py).
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = Path.home() / ".hermes"


def set_home(path) -> None:
    """Point the reader at a Hermes root (the default profile's home, where the boards live)."""
    global HOME
    HOME = Path(path).resolve()


OPEN = ("todo", "ready", "running", "blocked", "scheduled", "review", "triage")
DONE_WINDOW_S = 36 * 3600      # finished cards stay lit this long
MAX_OPEN_PER_BOARD = 60
MAX_DONE_PER_BOARD = 16
EVENT_KINDS = ("created", "claimed", "completed", "blocked", "unblocked", "review_requested",
               "changes_requested", "crashed", "gave_up", "commented", "promoted", "archived")


# git runs in folders agents can write to, so nothing a repository's own settings name is ever started
GIT = ("git", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null")
os.environ.setdefault("GIT_TERMINAL_PROMPT", "0")
os.environ.setdefault("GIT_NO_LAZY_FETCH", "1")

AGENT_COLORS = ("#19e6ff", "#ff3df2", "#3dff8b", "#ff8a1f", "#a56bff", "#c8ff3d", "#ff5c8a", "#ffd23d", "#5fb8ff")
_config_cache: dict = {"mtime": None, "data": {}}


def load_config() -> dict:
    """Optional settings in <Hermes home>/grid.json: brand, core_name, colors by board, agents. See grid.example.json.
    The file lives outside the plugin so an update never overwrites it. Missing or broken means defaults."""
    path = HOME / "grid.json"
    try:
        mtime = path.stat().st_mtime
    except OSError:
        return {}
    if _config_cache["mtime"] != mtime:
        try:
            data = json.loads(path.read_text())
        except Exception:
            data = {}
        _config_cache.update(mtime=mtime, data=data if isinstance(data, dict) else {})
    return _config_cache["data"]


def _hex(value) -> str | None:
    return value if isinstance(value, str) and re.fullmatch(r"#[0-9a-fA-F]{6}", value) else None


def load_agents() -> list[dict]:
    """The agents named in grid.json, then every other profile on disk with a name and colour made up from its folder."""
    out, seen = [], set()
    listed = load_config().get("agents")
    for a in listed if isinstance(listed, list) else []:
        if not isinstance(a, dict) or not isinstance(a.get("id"), str) or a["id"] in seen:
            continue
        seen.add(a["id"])
        out.append({"id": a["id"], "name": str(a.get("name") or a["id"])[:40], "role": str(a.get("role") or "")[:60],
                    "color": _hex(a.get("color")) or AGENT_COLORS[len(out) % len(AGENT_COLORS)],
                    "hood": "eng" if a.get("hood") == "eng" else "up"})
    profiles = HOME / "profiles"
    found = ["default"] + ([d.name for d in sorted(profiles.iterdir()) if d.is_dir() and not d.name.startswith(".")]
                           if profiles.is_dir() else [])
    for pid in found:
        if pid not in seen:
            seen.add(pid)
            out.append({"id": pid, "name": pid.replace("-", " ").replace("_", " ").title()[:40], "role": "",
                        "color": AGENT_COLORS[len(out) % len(AGENT_COLORS)], "hood": "eng" if len(out) % 2 else "up"})
    return out


def ro(path: Path) -> sqlite3.Connection:
    con = sqlite3.connect(f"{path.as_uri()}?mode=ro", uri=True, timeout=1.0)
    con.execute("PRAGMA query_only = ON")
    con.row_factory = sqlite3.Row
    return con


def board_files() -> list[tuple[str, str, Path]]:
    out = []
    root = HOME / "kanban.db"
    if root.exists():
        out.append(("default", str(load_config().get("core_name") or "Core")[:24], root))
    boards = HOME / "kanban" / "boards"
    if boards.is_dir():
        for d in sorted(boards.iterdir()):
            db = d / "kanban.db"
            if not db.exists():
                continue
            name = d.name
            try:
                meta = json.loads((d / "board.json").read_text())
                if meta.get("archived"):
                    continue
                name = meta.get("name") or name
            except Exception:
                pass
            out.append((d.name, name, db))
    return out


# ---- which folders a card's branch changes (names only; resolved in the background, never blocks a request)
_folders: dict[tuple[str, str], dict] = {}
_folder_jobs: dict[tuple[str, str], tuple] = {}
_folder_lock = threading.Lock()
_workdirs: dict[str, Path | None] = {}


def board_workdir(slug: str) -> Path | None:
    if slug not in _workdirs:
        try:
            meta = json.loads((HOME / "kanban" / "boards" / slug / "board.json").read_text())
            w = Path(meta.get("default_workdir") or "")
            _workdirs[slug] = w if (w / ".git").exists() else None
        except Exception:
            _workdirs[slug] = None
    return _workdirs[slug]


def folders_for(slug, task_id, title, branch, work, status):
    _ensure_worker()
    key = (slug, task_id)
    with _folder_lock:
        got = _folders.get(key)
        fresh = got and (got["final"] or time.time() - got["at"] < 120)
        if not fresh:
            _folder_jobs[key] = (title, branch, work, status)
    return got["folders"] if got else []


def _git(repo: Path, *args: str) -> str:
    res = subprocess.run([*GIT, "-C", str(repo), *args], capture_output=True, text=True, timeout=15)
    return res.stdout if res.returncode == 0 else ""


def _resolve(slug: str, title: str, branch, work) -> list[dict]:
    repo = board_workdir(slug)
    if not repo:
        return []
    refs = []
    if work and Path(work).is_dir():
        head = _git(Path(work), "rev-parse", "HEAD").strip()
        if head:
            refs.append(head)
    if branch:
        refs.append(branch)
    m = re.search(r"@([0-9a-f]{7,40})\b", title or "")
    if m:
        refs.append(m.group(1))
    base = _git(repo, "symbolic-ref", "--short", "refs/remotes/origin/HEAD").strip() or "origin/main"
    for ref in refs:
        names = _git(repo, "diff", "--name-only", f"{base}...{ref}").splitlines()
        if not names:
            continue
        tally: dict[str, int] = {}
        for n in names:
            top = n.split("/", 1)[0] if "/" in n else "(root)"
            tally[top] = tally.get(top, 0) + 1
        return [{"name": k, "files": v} for k, v in sorted(tally.items(), key=lambda kv: -kv[1])[:3]]
    return []


def _folder_worker():
    while True:
        with _folder_lock:
            job = _folder_jobs.popitem() if _folder_jobs else None
        if not job:
            time.sleep(1.0)
            continue
        (slug, task_id), (title, branch, work, status) = job
        try:
            found = _resolve(slug, title, branch, work)
        except Exception:
            found = []
        with _folder_lock:
            _folders[(slug, task_id)] = {"folders": found, "at": time.time(), "final": status == "done" and bool(found)}


_worker_started = False


def _ensure_worker() -> None:
    global _worker_started
    with _folder_lock:
        if _worker_started:
            return
        _worker_started = True
    threading.Thread(target=_folder_worker, daemon=True, name="hermes-grid-folders").start()

_tree_cache: dict = {"at": 0.0, "data": {}}


def read_trees(now: float) -> dict:
    """Folder shape of each board's repository: names and file counts only, never contents."""
    if now - _tree_cache["at"] < 600 and _tree_cache["data"]:
        return _tree_cache["data"]
    out = {}
    boards = HOME / "kanban" / "boards"
    for d in sorted(boards.iterdir()) if boards.is_dir() else []:
        try:
            meta = json.loads((d / "board.json").read_text())
            work = Path(meta.get("default_workdir") or "")
            if meta.get("archived") or not (work / ".git").exists():
                continue
            res = subprocess.run([*GIT, "-C", str(work), "ls-files"],
                                 capture_output=True, text=True, timeout=20)
            if res.returncode != 0:
                continue
            root: dict = {}
            total = 0
            for line in res.stdout.splitlines():
                parts = line.split("/")
                total += 1
                node = root
                for part in parts[:-1]:
                    node = node.setdefault(part, {})
                node["\0"] = node.get("\0", 0) + 1      # files directly in this folder

            def count(n: dict) -> int:
                return sum(v if k == "\0" else count(v) for k, v in n.items())

            def leaves(n: dict, want: int) -> list[dict]:
                # split the biggest folder into its children until there are enough buildings
                items = [("", n)]
                done: list[tuple[str, int]] = []
                while items and len(items) + len(done) < want:
                    items.sort(key=lambda it: -count(it[1]))
                    path, big = items.pop(0)
                    subs = [(k, v) for k, v in big.items() if k != "\0"]
                    if not subs or count(big) < 6:
                        done.append((path or "(files)", count(big)))
                        continue
                    if big.get("\0"):
                        done.append(((path + "/" if path else "") + "(files)", big["\0"]))
                    items += [((path + "/" if path else "") + k, v) for k, v in subs]
                done += [(pth or "(files)", count(v)) for pth, v in items]
                return [{"name": k, "files": c} for k, c in sorted(done, key=lambda kv: -kv[1]) if c]

            tops = {k: v for k, v in root.items() if k != "\0"}
            dirs = [{"name": n, "files": count(t), "kids": leaves(t, 40)}
                    for n, t in sorted(tops.items(), key=lambda kv: -count(kv[1]))]
            if root.get("\0"):
                dirs.append({"name": "(root)", "files": root["\0"], "kids": [{"name": "(files)", "files": root["\0"]}]})
            out[d.name] = {"repo": work.name, "files": total, "dirs": dirs}
        except Exception:
            continue
    _tree_cache.update(at=now, data=out)
    return out


def sender(kind: str, payload, created_by):
    """Who a kanban event came from: the comment's author or the card's creator. Never any text."""
    if kind == "commented":
        try:
            return (json.loads(payload or "{}").get("author") or None)
        except Exception:
            return None
    if kind == "created":
        return created_by
    return None


def read_asks(since: float) -> list[dict]:
    """ask-teammate exchanges as (from, to, time) only; questions and answers are not read out."""
    out = []
    try:
        lines = (HOME / "logs" / "ask-teammate.jsonl").read_text(errors="replace").splitlines()[-400:]
    except Exception:
        return out
    for line in lines:
        try:
            d = json.loads(line)
        except Exception:
            continue
        ts = d.get("ts") or 0
        if ts < since or not d.get("asker") or not d.get("target"):
            continue
        ask = d.get("event") == "started"
        out.append({"id": f"ask:{d.get('id')}:{d.get('event')}", "board": None, "task": None,
                    "kind": "ask" if ask else "answer", "at": ts,
                    "title": f"{d['asker']} asks {d['target']}" if ask else f"{d['target']} answers {d['asker']}",
                    "who": d["target"] if ask else d["asker"], "from": d["asker"] if ask else d["target"],
                    "to": d["target"] if ask else d["asker"]})
    return out


_repo_cache: dict = {"at": 0.0, "data": {}}
PR_REF = re.compile(r"(?<![\w/.-])([A-Za-z][\w.-]{1,40})#(\d{1,6})\b")


def repo_urls(now: float) -> dict[str, str]:
    """GitHub web address of every repository checked out beside the boards' work folders, by lower-case name."""
    if now - _repo_cache["at"] < 600 and _repo_cache["data"]:
        return _repo_cache["data"]
    out: dict[str, str] = {}
    roots = set()
    boards = HOME / "kanban" / "boards"
    for d in sorted(boards.iterdir()) if boards.is_dir() else []:
        try:
            work = Path(json.loads((d / "board.json").read_text()).get("default_workdir") or "")
            if work.parent.is_dir() and str(work) not in ("", "."):
                roots.add(work.parent)
        except Exception:
            continue
    for root in roots:
        for repo in sorted(root.iterdir()):
            if not (repo / ".git").exists():
                continue
            try:
                url = subprocess.run([*GIT, "-C", str(repo), "remote", "get-url", "origin"],
                                     capture_output=True, text=True, timeout=5).stdout.strip()
            except Exception:
                continue
            m = re.match(r"(?:https://github\.com/|git@github\.com:)([\w.-]+)/([\w.-]+?)(?:\.git)?$", url)
            if m:
                web = f"https://github.com/{m.group(1)}/{m.group(2)}"
                out.setdefault(m.group(2).lower(), web)
                out.setdefault(repo.name.lower(), web)
    _repo_cache.update(at=now, data=out)
    return out


def pr_of(reason: str | None, now: float) -> dict | None:
    """The pull request a block reason names first, as a reference and a link. The reason text itself is not passed on."""
    for m in PR_REF.finditer(reason or ""):
        web = repo_urls(now).get(m.group(1).lower())
        if web:
            return {"ref": f"{m.group(1)}#{m.group(2)}", "url": f"{web}/pull/{m.group(2)}"}
    return None


# ---- CI: what GitHub's checks say about each open pull request, read with the `gh` command if it is installed and logged in
CI_TTL_S = 120
CI_BAD = {"FAILURE", "TIMED_OUT", "CANCELLED", "STARTUP_FAILURE", "ACTION_REQUIRED", "ERROR"}
_ci_cache: dict = {"at": 0.0, "data": {}, "busy": False}


def _ci_of(checks: list) -> dict | None:
    """One pull request's checks as failing, running or passing. Only check names and counts are kept."""
    if not checks:
        return None
    failed, pending = [], 0
    for c in checks:
        result = (c.get("conclusion") or c.get("state") or "").upper()
        if result in CI_BAD:
            failed.append(str(c.get("name") or c.get("context") or "check")[:60])
        elif (c.get("status") or "COMPLETED").upper() != "COMPLETED" or result in ("PENDING", "EXPECTED"):
            pending += 1
    return {"state": "fail" if failed else "run" if pending else "pass", "total": len(checks),
            "failed": sorted(set(failed))[:4], "pending": pending}


def _ci_worker(webs: list[str]) -> None:
    out: dict = {}
    try:
        for web in webs:
            slug = web.split("github.com/", 1)[1]
            try:
                res = subprocess.run(["gh", "pr", "list", "-R", slug, "--state", "open", "--limit", "100", "--json",
                                      "number,headRefName,isDraft,statusCheckRollup"], capture_output=True, text=True, timeout=25)
                prs = json.loads(res.stdout) if res.returncode == 0 else []
            except Exception:
                continue
            for pr in prs:
                ci = _ci_of(pr.get("statusCheckRollup") or [])
                if not ci:
                    continue
                ci.update(ref=f"{slug.split('/')[1]}#{pr['number']}", url=f"{web}/pull/{pr['number']}", draft=bool(pr.get("isDraft")))
                out[ci["url"]] = ci
                out.setdefault("branch:" + (pr.get("headRefName") or ""), ci)
        _ci_cache["data"] = out
    finally:
        _ci_cache.update(at=time.time(), busy=False)


def read_ci(now: float) -> dict:
    """Checks by pull request address and by branch name. Refreshed in the background, so a slow GitHub never holds up the page."""
    if now - _ci_cache["at"] >= CI_TTL_S and not _ci_cache["busy"]:
        webs = sorted(set(repo_urls(now).values()))
        if webs:
            _ci_cache["busy"] = True
            threading.Thread(target=_ci_worker, args=(webs,), daemon=True, name="hermes-grid-ci").start()
    return _ci_cache["data"]


def read_board(slug: str, name: str, db: Path, now: float, others: dict | None = None) -> tuple[dict, list[dict], list[dict]]:
    """`others` maps a tenant name to another board's slug. A card on the shared Core board whose tenant is one of the
    app boards belongs to that app's city, so it is marked with `home` and the caller moves it there."""
    others = others or {}

    def home_of(tenant) -> str:
        return others.get((tenant or "").lower().replace("_", "-"), slug)

    checks = read_ci(now)
    con = ro(db)
    try:
        marks = ",".join("?" * len(OPEN))
        cols = "id,title,assignee,status,priority,created_at,started_at,completed_at,block_kind,last_heartbeat_at,branch_name,workspace_path,tenant"
        open_rows = con.execute(
            f"SELECT {cols} FROM tasks WHERE status IN ({marks}) ORDER BY created_at DESC LIMIT ?",
            (*OPEN, MAX_OPEN_PER_BOARD)).fetchall()
        done_rows = con.execute(
            f"SELECT {cols} FROM tasks WHERE status='done' AND completed_at>=? ORDER BY completed_at DESC LIMIT ?",
            (now - DONE_WINDOW_S, MAX_DONE_PER_BOARD)).fetchall()
        counts = {r[0]: r[1] for r in con.execute("SELECT status,count(*) FROM tasks GROUP BY status")}
        done_today = con.execute("SELECT count(*) FROM tasks WHERE status='done' AND completed_at>=?",
                                 (now - 86400,)).fetchone()[0]
        cards = [dict(r) for r in (*open_rows, *done_rows)]
        moved: dict[str, dict] = {}       # other board's slug -> the share of this board's counts that belongs to it
        if others:
            for r in con.execute("SELECT tenant, status, count(*) n, sum(status='done' AND completed_at>=?) today FROM tasks GROUP BY 1, 2",
                                 (now - 86400,)):
                h = home_of(r["tenant"])
                if h != slug:
                    m = moved.setdefault(h, {"counts": {}, "done_today": 0})
                    m["counts"][r["status"]] = m["counts"].get(r["status"], 0) + r["n"]
                    m["done_today"] += r["today"] or 0
        ids = {c["id"] for c in cards}
        parents: dict[str, list[str]] = {}
        for p, c in con.execute("SELECT parent_id, child_id FROM task_links"):
            if p in ids and c in ids:
                parents.setdefault(c, []).append(p)
        for c in cards:
            if c["status"] == "blocked":
                waits = con.execute("SELECT p.assignee, p.status FROM task_links l JOIN tasks p ON p.id=l.parent_id "
                                    "WHERE l.child_id=? AND p.status NOT IN ('done','archived')", (c["id"],)).fetchall()
                ev = con.execute("SELECT payload, created_at FROM task_events WHERE task_id=? AND kind IN ('blocked','gave_up') "
                                 "ORDER BY id DESC LIMIT 1", (c["id"],)).fetchone()
                actor, reason = None, None
                c["waiting_since"] = (ev["created_at"] if ev else None) or c["created_at"]
                try:
                    pl = json.loads(ev["payload"]) if ev and ev["payload"] else {}
                    actor = pl.get("actor") if isinstance(pl.get("actor"), str) else None
                    reason = pl.get("reason") if isinstance(pl.get("reason"), str) else None
                except Exception:
                    pass
                pr = pr_of(reason, now)
                if pr:
                    c["pr"] = pr
                if c["block_kind"] == "needs_input":
                    c["blocker"] = {"kind": "you", "by": ["you"]}
                elif waits:
                    c["blocker"] = {"kind": "cards", "by": sorted({w["assignee"] or "unassigned" for w in waits}), "count": len(waits)}
                elif reason == "initial_status":
                    c["blocker"] = {"kind": "parked", "by": [actor or "unknown"]}
                else:
                    c["blocker"] = {"kind": "agent" if actor else "unknown", "by": [actor or "unknown"]}
            if c["status"] in ("todo", "ready", "triage", "review"):
                c["waiting_since"] = c["created_at"]      # never picked up: waiting since it was filed
            if c["status"] == "ready":                    # runnable: since when has it been sitting there unclaimed?
                ev = con.execute("SELECT created_at FROM task_events WHERE task_id=? AND kind NOT IN ('heartbeat','commented') "
                                 "ORDER BY id DESC LIMIT 1", (c["id"],)).fetchone()
                c["ready_since"] = (ev["created_at"] if ev else None) or c["created_at"]
            c["parents"] = parents.get(c["id"], [])
            c["title"] = (c["title"] or "")[:120]
            branch, work = c.pop("branch_name", None), c.pop("workspace_path", None)
            found = checks.get((c.get("pr") or {}).get("url")) or (checks.get("branch:" + branch) if branch else None)
            if found:                                     # a finished card keeps its light while its pull request is still open
                c["ci"] = found
            c["home"] = home_of(c.pop("tenant", None))
            c["folders"] = folders_for(c["home"], c["id"], c["title"], branch, work, c["status"])
        runs = [{"board": slug, "task": r["task_id"], "profile": r["profile"], "started_at": r["started_at"],
                 "heartbeat": r["last_heartbeat_at"]}
                for r in con.execute("SELECT task_id,profile,started_at,last_heartbeat_at FROM task_runs "
                                     "WHERE status='running' AND ended_at IS NULL ORDER BY started_at")]
        km = ",".join("?" * len(EVENT_KINDS))
        events = [{"id": f"{slug}:{r['id']}", "board": slug, "task": r["task_id"], "kind": r["kind"],
                   "at": r["created_at"], "title": (r["title"] or "")[:90], "who": r["assignee"],
                   "from": sender(r["kind"], r["payload"], r["created_by"])}
                  for r in con.execute(
                      f"SELECT e.id,e.task_id,e.kind,e.created_at,e.payload,t.title,t.assignee,t.created_by FROM task_events e "
                      f"LEFT JOIN tasks t ON t.id=e.task_id WHERE e.kind IN ({km}) ORDER BY e.id DESC LIMIT 30",
                      EVENT_KINDS)]
    finally:
        con.close()
    board = {"slug": slug, "name": name, "cards": cards, "counts": counts,
             "done_total": counts.get("done", 0), "done_today": done_today, "moved": moved}
    return board, runs, events


STATUS_OF = {"created": "todo", "dependency_wait": "todo", "promoted": "ready", "unblocked": "ready",
             "changes_requested": "ready", "crashed": "ready", "claimed": "running", "blocked": "blocked",
             "gave_up": "blocked", "review_requested": "review", "completed": "done", "archived": "none"}
_usage_cache: dict = {"at": 0.0, "data": {}}


def profile_homes() -> dict[str, Path]:
    out = {"default": HOME}
    profiles = HOME / "profiles"
    if profiles.is_dir():
        for d in sorted(profiles.iterdir()):
            if d.is_dir() and not d.name.startswith("."):
                out[d.name] = d
    return out


def provider_of(provider: str | None, model: str | None) -> str:
    """Which power company a session drew from: anthropic, openai, xai, or other when it cannot be told."""
    for text in ((provider or "").lower(), (model or "").lower()):
        if not text:
            continue
        if "anthropic" in text or "claude" in text:
            return "anthropic"
        if "openai" in text or "gpt" in text or "codex" in text or text.startswith(("o1", "o3", "o4")):
            return "openai"
        if "xai" in text or "x-ai" in text or "grok" in text or "spacex" in text:
            return "xai"
    return "other"


def app_of(cwd: str | None, apps: set[str]) -> str:
    """Which city a session's work belongs to, from the folder it ran in: an app's repository, Core for other shared
    work folders, or 'chat' when it ran in no folder at all (conversations and scheduled runs)."""
    if not cwd:
        return "chat"
    m = re.search(r"/hermes-workspaces/([^/]+)", cwd)
    if m:
        slug = m.group(1).lower().replace("_", "-")
        return slug if slug in apps else "default"
    return "default"


def card_apps(now: float) -> tuple[dict[str, str], dict[str, list[tuple[float, float, str]]]]:
    """For spend by app: which city each card belongs to (the same rule that places the card: its own board, or for a
    Core card the app its tenant names), and every run of the last day per profile as (start, end, card)."""
    files = board_files()
    apps = {slug for slug, _, _ in files}
    home: dict[str, str] = {}
    runs: dict[str, list[tuple[float, float, str]]] = {}
    for slug, _, db in files:
        try:
            con = ro(db)
            try:
                for r in con.execute("SELECT id, tenant FROM tasks"):
                    t = (r["tenant"] or "").lower().replace("_", "-")
                    home[r["id"]] = t if slug == "default" and t in apps else slug
                for r in con.execute("SELECT task_id, profile, started_at, ended_at FROM task_runs "
                                     "WHERE coalesce(ended_at, ?) >= ?", (now, now - 90000)):
                    runs.setdefault(r["profile"] or "", []).append((r["started_at"], r["ended_at"] or now, r["task_id"]))
            finally:
                con.close()
        except Exception:
            continue
    return home, runs


def session_app(pid: str, source: str | None, cwd: str | None, started: float | None, apps: set[str],
                home: dict[str, str], runs: dict[str, list[tuple[float, float, str]]]) -> str:
    """The city a session's spend counts toward. Card work follows its card: named by the worktree folder, or else the
    run of this profile that was open when the session began. Everything else falls back to the folder it ran in."""
    if source == "kanban":
        m = re.search(r"/\.worktrees/(t_[0-9a-f]+)", cwd or "")
        task = m.group(1) if m else None
        if task not in home and started:
            open_then = [x for x in runs.get(pid, []) if x[0] - 30 <= started <= x[1] + 30]
            task = max(open_then, key=lambda x: x[0])[2] if open_then else None
        if task in home:
            return home[task]
    return app_of(cwd, apps)


def read_usage(now: float) -> dict:
    """Tokens per profile over the last 24 h and each profile's latest session activity.
    Aggregates only: no titles, messages or activity text leave the database.
    The session databases can be large and busy, so they are read on a side thread: a caller gets the last totals at
    once and never waits on them, except for a moment the first time so the first page is complete."""
    if now - _usage_cache["at"] >= 30 and not _usage_cache.get("busy"):
        _usage_cache["busy"] = True
        worker = threading.Thread(target=_usage_worker, args=(now,), daemon=True, name="hermes-grid-usage")
        worker.start()
        if not _usage_cache["at"]:
            worker.join(1.5)
    return _usage_cache["data"]


def _usage_worker(now: float) -> None:
    try:
        _refresh_usage(now)
    except Exception:
        pass
    finally:
        _usage_cache.update(at=time.time(), busy=False)


def _refresh_usage(now: float) -> None:
    out = {}
    apps = {slug for slug, _, _ in board_files() if slug != "default"}
    repos: dict[str, dict] = {}
    card_home, card_runs = card_apps(now)
    for pid, home in profile_homes().items():
        db = home / "state.db"
        if not db.exists():
            continue
        try:
            con = ro(db)
            try:
                r = con.execute(
                    "SELECT count(*) n, coalesce(sum(input_tokens),0) i, coalesce(sum(output_tokens),0) o, "
                    "coalesce(sum(cache_read_tokens),0) cr, coalesce(sum(cache_write_tokens),0) cw "
                    "FROM sessions WHERE started_at >= ?", (now - 86400,)).fetchone()
                last = con.execute(
                    "SELECT source, coalesce(last_activity_at, started_at) at FROM sessions "
                    "WHERE coalesce(message_count, 0) > 0 "       # script-only scheduled runs open an empty session; that is not the agent thinking
                    "ORDER BY coalesce(last_activity_at, started_at) DESC LIMIT 1").fetchone()
                tg = con.execute("SELECT max(coalesce(last_activity_at, started_at)) at FROM sessions WHERE source='telegram'").fetchone()
                mdl = con.execute("SELECT model, billing_provider FROM sessions WHERE model IS NOT NULL AND model != '' "
                                  "ORDER BY coalesce(last_activity_at, started_at) DESC LIMIT 1").fetchone()
                providers: dict[str, int] = {}
                cost_providers: dict[str, float] = {}
                cost = 0.0
                # dollars are Hermes's own estimate at list API prices; on a subscription they are not what was billed
                for p in con.execute(
                        "SELECT billing_provider bp, model m, cwd, source, min(started_at) at, coalesce(sum(input_tokens + output_tokens + cache_write_tokens + cache_read_tokens),0) t, "
                        "coalesce(sum(coalesce(actual_cost_usd, estimated_cost_usd)),0) usd "
                        "FROM sessions WHERE started_at >= ? GROUP BY 1, 2, 3, 4, CASE WHEN source='kanban' THEN id END", (now - 86400,)):
                    if p["t"] or p["usd"]:
                        k = provider_of(p["bp"], p["m"])
                        providers[k] = providers.get(k, 0) + p["t"]
                        cost_providers[k] = cost_providers.get(k, 0.0) + p["usd"]
                        cost += p["usd"]
                        app = session_app(pid, p["source"], p["cwd"], p["at"], apps, card_home, card_runs)
                        r_ = repos.setdefault(app, {"tokens": 0, "usd": 0.0})
                        r_["tokens"] += p["t"]; r_["usd"] += p["usd"]
            finally:
                con.close()
            out[pid] = {"model": mdl["model"] if mdl else None, "provider": provider_of(mdl["billing_provider"], mdl["model"]) if mdl else None,
                        "providers": providers, "cost": round(cost, 2),
                        "cost_providers": {k: round(v, 2) for k, v in cost_providers.items()}, "telegram_at": tg["at"] if tg else None, "sessions": r["n"], "fresh": r["i"] + r["o"] + r["cw"], "cache_read": r["cr"],
                        "total": r["i"] + r["o"] + r["cw"] + r["cr"],
                        "last_at": last["at"] if last else None, "last_source": last["source"] if last else None}
        except Exception as exc:
            out[pid] = {"error": type(exc).__name__}
    _usage_cache.update(at=now, data=out, repos={k: {"tokens": v["tokens"], "usd": round(v["usd"], 2)} for k, v in repos.items()})
    return out


_replay_cache: dict = {}
_replay_lock = threading.Lock()


def read_replay(hours: float) -> dict:
    """The replay for a span of hours, kept for half a minute and built by one caller at a time: it scans every event."""
    key = round(float(hours), 2)
    with _replay_lock:
        hit = _replay_cache.get(key)
        if hit and time.time() - hit[0] < 30:
            return hit[1]
        data = _build_replay(key)
        if len(_replay_cache) > 8:
            _replay_cache.clear()
        _replay_cache[key] = (time.time(), data)
        return data


def _build_replay(hours: float) -> dict:
    now = time.time()
    start = now - hours * 3600
    boards = []
    msgs: list[dict] = []
    for slug, name, db in board_files():
        try:
            con = ro(db)
            try:
                cards = {r["id"]: {"id": r["id"], "title": (r["title"] or "")[:120], "assignee": r["assignee"],
                                   "created_at": r["created_at"], "completed_at": r["completed_at"], "parents": [], "tenant": r["tenant"]}
                         for r in con.execute(
                             "SELECT id,title,assignee,created_at,completed_at,tenant FROM tasks "
                             "WHERE (completed_at IS NULL OR completed_at >= ?) AND status != 'archived' "
                             "ORDER BY coalesce(completed_at, created_at) DESC LIMIT 140", (start,))}
                initial: dict[str, str] = {}
                merge_at_start: set[str] = set()
                events = []
                km = ",".join("?" * len(STATUS_OF))
                creators = {r["id"]: r["created_by"] for r in con.execute("SELECT id, created_by FROM tasks")}
                for r in con.execute(
                        "SELECT task_id, kind, created_at, payload FROM task_events "
                        "WHERE kind='commented' AND created_at >= ? ORDER BY id", (start,)):
                    if r["task_id"] in cards:
                        msgs.append({"at": r["created_at"], "board": slug, "task": r["task_id"], "kind": "commented",
                                     "from": sender("commented", r["payload"], None)})
                for r in con.execute(
                        f"SELECT task_id, kind, created_at, payload FROM task_events WHERE kind IN ({km}) ORDER BY id",
                        tuple(STATUS_OF)):
                    tid = r["task_id"]
                    if tid not in cards:
                        continue
                    # same rule as the live view: a block only the founder can clear that names a pull request is
                    # "built, waiting for your merge". Only that yes/no is passed on, never the reason text.
                    merge = False
                    if r["kind"] == "blocked" and r["payload"] and '"needs_input"' in r["payload"]:
                        try:
                            pl = json.loads(r["payload"])
                            merge = pl.get("kind") == "needs_input" and isinstance(pl.get("reason"), str) \
                                and pr_of(pl["reason"], now) is not None
                        except Exception:
                            pass
                    if r["created_at"] < start:
                        initial[tid] = STATUS_OF[r["kind"]]
                        (merge_at_start.add if merge else merge_at_start.discard)(tid)
                    else:
                        events.append({"at": r["created_at"], "task": tid, "kind": r["kind"],
                                       "status": STATUS_OF[r["kind"]], "merge": merge,
                                       "from": creators.get(tid) if r["kind"] == "created" else None})
                runs = [{"task": r["task_id"], "profile": r["profile"], "start": r["started_at"], "end": r["ended_at"]}
                        for r in con.execute(
                            "SELECT task_id,profile,started_at,ended_at FROM task_runs "
                            "WHERE started_at <= ? AND (ended_at IS NULL OR ended_at >= ?) AND ended_at IS NOT started_at "
                            "ORDER BY started_at", (now, start)) if r["task_id"] in cards]
            finally:
                con.close()
            boards.append({"slug": slug, "name": name, "cards": list(cards.values()), "initial": initial,
                           "initial_merge": sorted(merge_at_start), "events": events, "runs": runs})
        except Exception:
            continue
    # same rule as the live view: work filed on the shared Core board for one of the apps replays in that app's city
    by_slug = {b["slug"]: b for b in boards}
    core, rehomed = by_slug.get("default"), {}
    for b in boards:
        for c in b["cards"]:
            target = by_slug.get((c.pop("tenant", None) or "").lower().replace("_", "-"))
            if b is core and target is not None and target is not core:
                rehomed[c["id"]] = target
    if core and rehomed:
        for key in ("cards", "events", "runs"):
            id_of = (lambda x: x["id"]) if key == "cards" else (lambda x: x["task"])
            for x in core[key]:
                if id_of(x) in rehomed:
                    rehomed[id_of(x)][key].append(x)
            core[key] = [x for x in core[key] if id_of(x) not in rehomed]
        for tid, target in rehomed.items():
            if tid in core["initial"]:
                target["initial"][tid] = core["initial"].pop(tid)
            if tid in core["initial_merge"]:
                core["initial_merge"].remove(tid)
                target["initial_merge"].append(tid)
        for m in msgs:
            if m.get("board") == "default" and m.get("task") in rehomed:
                m["board"] = rehomed[m["task"]]["slug"]
    msgs.extend({"at": a["at"], "board": None, "task": None, "kind": a["kind"], "from": a["from"], "to": a["to"]}
                for a in read_asks(start))
    msgs.sort(key=lambda m: m["at"])
    return {"from": start, "to": now, "boards": boards, "messages": msgs}


BUSY_STALE_S = 120      # a turn that has reported nothing for this long is taken to have died
LINGER_S = 20           # how long a finished turn still shows, so a quick reply is not missed


def read_live(now: float) -> dict:
    """Each profile's session activity right now, read fresh on every request (the token totals are cached, this is not).
    Hermes keeps a short status on a session while a turn runs and clears it when the turn ends; only whether it is set
    is used here, never its text."""
    out = {}
    for pid, home in profile_homes().items():
        db = home / "state.db"
        if not db.exists():
            continue
        try:
            con = ro(db)
            try:
                last = con.execute(
                    "SELECT source, coalesce(last_activity_at, started_at) at, coalesce(last_activity_description, '') != '' busy "
                    "FROM sessions WHERE coalesce(message_count, 0) > 0 "       # script-only scheduled runs open an empty session
                    "ORDER BY coalesce(last_activity_at, started_at) DESC LIMIT 1").fetchone()
                tg = con.execute("SELECT max(coalesce(last_activity_at, started_at)) at FROM sessions WHERE source='telegram'").fetchone()
            finally:
                con.close()
            age = now - last["at"] if last and last["at"] else None
            out[pid] = {"last_at": last["at"] if last else None, "last_source": last["source"] if last else None,
                        "telegram_at": tg["at"] if tg else None,
                        "active": bool(age is not None and (age < LINGER_S or (last["busy"] and age < BUSY_STALE_S)))}
        except Exception:
            continue
    return out


def read_caps() -> dict:
    """How many workers Hermes may run at once (whole machine, and per agent), from the kanban block of config.yaml."""
    out = {"total": None, "per_profile": None}
    try:
        block = re.search(r"^kanban:\n((?:[ \t]+.*\n)+)", (HOME / "config.yaml").read_text(errors="replace"), re.M)
        for key, name in (("total", "max_in_progress"), ("per_profile", "max_in_progress_per_profile")):
            m = block and re.search(rf"^[ \t]+{name}:[ \t]*(\d+)[ \t]*$", block.group(1), re.M)
            if m:
                out[key] = int(m.group(1))
    except Exception:
        pass
    return out


_state: dict = {"data": None, "busy": False, "done": threading.Event()}
_state_lock = threading.Lock()
STATE_FRESH_S, STATE_WAIT_S, STATE_FIRST_WAIT_S = 1.0, 2.0, 30.0


def _state_worker() -> None:
    try:
        _state["data"] = build_state()
    except Exception:
        pass
    finally:
        with _state_lock:
            _state["busy"] = False
            _state["done"].set()


def current_state() -> dict:
    """The state for a page. It is built on a side thread, one build at a time, and a caller waits at most two seconds
    for it: when the machine is busy and the databases answer slowly, the page gets the last good state (its `at` says
    how old) at once, and the city stays on screen. Only the very first caller waits longer."""
    with _state_lock:
        data = _state["data"]
        if data and time.time() - data["at"] < STATE_FRESH_S:
            return data
        if not _state["busy"]:
            _state["busy"] = True
            _state["done"] = threading.Event()
            threading.Thread(target=_state_worker, daemon=True, name="hermes-grid-state").start()
        done = _state["done"]
    done.wait(STATE_WAIT_S if data else STATE_FIRST_WAIT_S)
    if _state["data"] is None:
        raise TimeoutError("state not ready")
    return _state["data"]


def build_state() -> dict:
    now = time.time()
    boards, runs, events, errors = [], [], [], []
    files = board_files()
    apps = {slug: slug for slug, _, _ in files if slug != "default"}
    for slug, name, db in files:
        try:
            b, r, e = read_board(slug, name, db, now, apps if slug == "default" else None)
            boards.append(b); runs.extend(r); events.extend(e)
        except Exception as exc:  # one unreadable board must not hide the rest
            errors.append({"board": slug, "error": type(exc).__name__})
    # Core is the shared board: work filed there for one of the apps is shown in that app's city
    by_slug = {b["slug"]: b for b in boards}
    rehomed: dict[str, str] = {}
    for b in boards:
        stay = []
        for c in b["cards"]:
            target = by_slug.get(c.get("home"))
            if target is not None and target is not b:
                target["cards"].append(c); rehomed[c["id"]] = target["slug"]
            else:
                stay.append(c)
        b["cards"] = stay
        for h, m in b.pop("moved", {}).items():
            target = by_slug.get(h)
            if target is None:
                continue
            for status, n in m["counts"].items():
                b["counts"][status] = b["counts"].get(status, 0) - n
                target["counts"][status] = target["counts"].get(status, 0) + n
            b["done_today"] -= m["done_today"]; target["done_today"] += m["done_today"]
    for b in boards:
        b["done_total"] = b["counts"].get("done", 0)
    for item in (*runs, *events):
        if item.get("task") in rehomed and item.get("board") == "default":
            item["board"] = rehomed[item["task"]]
            if isinstance(item.get("id"), str) and item["id"].startswith("default:"):
                item["id"] = rehomed[item["task"]] + item["id"][7:]
    events.extend(read_asks(now - 86400))
    events.sort(key=lambda e: e["at"], reverse=True)
    known = load_agents()
    usage = read_usage(now)
    live = read_live(now)
    for a in known:
        mine = [r for r in runs if r["profile"] == a["id"]]
        a["runs"] = mine
        a["usage"] = {**usage.get(a["id"], {}), **{k: v for k, v in live.get(a["id"], {}).items() if k != "active"}}
        chatting = live.get(a["id"], {}).get("active", False)
        a["state"] = "working" if mine else ("chatting" if chatting else "home")
    cfg = load_config()
    colors = cfg.get("colors") if isinstance(cfg.get("colors"), dict) else {}
    for b in boards:
        if _hex(colors.get(b["slug"])):
            b["color"] = colors[b["slug"]]
    return {"at": now, "brand": str(cfg.get("brand") or "")[:40], "boards": boards, "agents": known, "events": events[:60], "errors": errors,
            "caps": read_caps(), "running": len(runs), "spend": _usage_cache.get("repos", {})}
