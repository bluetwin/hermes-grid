#!/usr/bin/env python3
"""Hermes Grid City: standalone read-only server.

Serves ./public and three JSON routes built by hermes-grid/grid_data.py, the same data layer the Hermes
plugin uses. Never writes to Hermes. Binds to loopback only, unless started with --lan (or HERMES_GRID_LAN=1): then it
also answers other devices on the home network. LAN mode has no login, so it refuses any caller whose address is not
on this machine or a private network (192.168.x, 10.x, 172.16-31.x), and it still only serves GET.
"""
from __future__ import annotations

import ipaddress
import json
import os
import sys
import time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "hermes-grid"))
import grid_data  # noqa: E402

grid_data.set_home(os.environ.get("HERMES_HOME") or Path.home() / ".hermes")
ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
LAN = "--lan" in sys.argv or os.environ.get("HERMES_GRID_LAN") == "1"
PORT = int(os.environ.get("PORT") or (ARGS[0] if ARGS else 9130))


LOCAL_NETS = [ipaddress.ip_network(n) for n in ("127.0.0.0/8", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]
# extra names this page may be opened under, comma-separated: a .local name, or the name a proxy on this machine uses
EXTRA_HOSTS = {h.strip().lower() for h in os.environ.get("HERMES_GRID_HOSTS", "").split(",") if h.strip()}


def local_caller(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr)
    except ValueError:
        return False
    if getattr(ip, "ipv4_mapped", None):
        ip = ip.ipv4_mapped
    return ip.is_loopback or (ip.version == 4 and any(ip in n for n in LOCAL_NETS))


def known_host(header: str | None) -> bool:
    """Whether the page was asked for under localhost, a bare address or a name listed in HERMES_GRID_HOSTS.
    A website that points its own domain name at this machine (DNS rebinding) is turned away here: the browser
    sends that domain as the Host, and without this check it could read the grid through the visitor's browser."""
    host = (header or "").strip().lower()
    if host.startswith("["):
        host = host[1:].split("]", 1)[0]
    elif host.count(":") == 1:
        host = host.rsplit(":", 1)[0]
    if host == "localhost" or host in EXTRA_HOSTS:
        return True
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        return False


class Handler(SimpleHTTPRequestHandler):
    def allowed(self) -> bool:
        if local_caller(self.client_address[0]) and known_host(self.headers.get("Host")):
            return True
        self.send_error(403)
        return False

    def do_GET(self):
        if not self.allowed():
            return
        route, _, query = self.path.partition("?")
        if route in ("/api/state", "/api/replay", "/api/trees"):
            try:
                if route == "/api/trees":
                    body = json.dumps(grid_data.read_trees(time.time())).encode()
                elif route == "/api/replay":
                    hours = 24.0
                    for part in query.split("&"):
                        if part.startswith("hours="):
                            hours = min(168.0, max(1.0, float(part[6:])))
                    body = json.dumps(grid_data.read_replay(hours)).encode()
                else:
                    body = json.dumps(grid_data.current_state()).encode()
                code = 200
            except Exception as exc:
                body = json.dumps({"error": type(exc).__name__}).encode()
                code = 500
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def do_HEAD(self):
        if not self.allowed():
            return
        super().do_HEAD()

    def end_headers(self):
        if not self.path.startswith("/vendor/"):
            self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    handler = partial(Handler, directory=str(HERE / "public"))
    srv = ThreadingHTTPServer(("0.0.0.0" if LAN else "127.0.0.1", PORT), handler)
    where = "this machine and the local network" if LAN else "this machine only"
    print(f"Hermes Grid City on port {PORT}, {where}  (reading {grid_data.HOME}, read-only)", flush=True)
    srv.serve_forever()
