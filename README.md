# Hermes Grid

A live 3D city of your [Hermes](https://github.com/NousResearch/hermes-agent) agents and the work on their kanban boards.

- Every board is a city, every card a tower that grows as it moves along, every agent has a home and travels to the
  card it is working on.
- Blocked cards flicker red, cards waiting for review or a merge queue at the city gate, and a diamond over a tower
  shows its pull request's CI.
- Panels list what needs you, what is blocked and by whom, what has waited longest, and where tokens were spent.
- Replay the last 24 hours or 7 days in 90 seconds, or render the day as a 20-second video.

It is read-only. Databases are opened `mode=ro`, and only names, counts, statuses and timestamps are read: never
message, comment or file text. It registers no tools, hooks or scheduled tasks.

Needs a Hermes install with kanban boards. Optional: `gh` for CI status; Node, Chrome and ffmpeg for the video.

## Install as a Hermes plugin

    hermes plugins install bluetwin/hermes-grid/hermes-grid
    hermes plugins enable hermes-grid

Then restart the Hermes gateway (or rescan plugins in the app) and open the "Grid" page. Nothing else is needed: the
plugin folder carries its own built page, and it has no Python dependencies.

## Layout

- `hermes-grid/`: the Hermes plugin. This folder is all that `hermes plugins install` copies.
  - `grid_data.py`: the read-only data layer (shared with `server.py`). Names and colours come from `grid.json` (see Settings).
  - `dashboard/plugin_api.py`: routes at `/api/plugins/hermes-grid/{state,trees,replay}`.
  - `desktop/plugin.js`: GENERATED page bundle (city + three.js), committed so an install needs no build.
- `public/city.js`, `public/shell.js`: the city. `mountCity(host, api)` mounts it into any element.
- `src/desktop-entry.js`: source of the page wrapper.
- `public/index.html` + `server.py`: an optional standalone page on http://127.0.0.1:9130 (`npm install`, then `python3 server.py`).
- `clip/`, `launchd/`: optional extras for the standalone page (daily video, run at login on macOS).

## Working on it

Link the folder instead of installing it: `ln -s "$PWD/hermes-grid" ~/.hermes/plugins/hermes-grid`.

    ./build.sh        # rebuilds hermes-grid/desktop/plugin.js; the Hermes app hot-reloads it. Commit the result.

## Standalone page

    npm install               # three.js for the page
    python3 server.py         # http://127.0.0.1:9130, loopback only
    launchd/install.sh        # optional, macOS: run it at login (add --lan for LAN mode)

The plugin's routes sit behind the Hermes sign-in like any other plugin route. The standalone page has no login, which is
why it listens on loopback unless you start it in LAN mode.

## Daily timelapse clip

`node clip/render.mjs [--hours 24] [--seconds 20] [--out file.mp4]` renders the replay as a video. It opens the local grid
page in headless Chrome, steps it one frame at a time (`window.__city.startClip` / `clipFrame`) and pipes the frames to
ffmpeg, so the result does not depend on machine speed. About 15 seconds with the GPU, about 5 minutes with `--gl swiftshader`.

`clip/grid-daily-clip.py` wraps it for a no-agent Hermes cron job: it writes `~/.hermes/cache/videos/grid-<date>.mp4`
(a week is kept) and prints a caption plus a `MEDIA:` line, which Hermes attaches to the delivery. Install by copying it
to `~/.hermes/scripts/` and setting `HERMES_GRID_REPO` to this checkout.

## LAN mode

`server.py 9130 --lan` (or `HERMES_GRID_LAN=1`) also answers other devices on the home network at `http://<this machine's address>:9130`.
There is no login: callers must come from this machine or a private-network address, everything stays read-only (GET only).
Without the flag the server listens on loopback only.

The page only answers when it is opened as `localhost` or by a bare address. To open it under a name (a `.local` name,
or the name a proxy gives it), list the names in `HERMES_GRID_HOSTS`, comma-separated. This stops a website from reading
the grid through your browser by pointing its own domain at your machine.

A proxy on the same machine (`tailscale serve`, cloudflared, ngrok) reaches the server as a local caller, so the
private-network check does not apply to whoever comes through it. Only put it behind a proxy that has its own access
control, and never expose it to the internet. `launchd/install.sh 9130 --lan` sets that up at login.

## CI status

If the `gh` command is installed and logged in, the server asks GitHub every two minutes for the checks on each open
pull request in the boards' repositories. A card whose branch or block reason matches a pull request gets a diamond
above its stack: green for passing, amber for running, red and blinking for failing. The same state shows as a chip
in the Needs You and Blocked panels and as a CI row when you click the card. Only check names and counts are kept.
Without `gh` nothing is shown and nothing else changes.

## Settings

Everything works with no settings: each Hermes profile becomes an agent named after its folder, and boards get colours
from a built-in palette. To choose your own, copy `grid.example.json` to `<Hermes home>/grid.json` (usually
`~/.hermes/grid.json`) and edit it. The file sits outside the plugin, so updates never overwrite it, and it is read
again whenever it changes.

- `brand`: a short line shown under the title.
- `core_name`: the name of the shared board's city (default "Core").
- `colors`: a colour per board, keyed by the board's folder name (`default` is the shared board).
- `agents`: `id` (the profile folder; `default` is the main profile), `name`, `role`, `color`, and `hood`
  (`up` or `eng`: which of the two home neighbourhoods the agent lives in). Profiles not listed still appear.

## Licence

MIT. See `LICENSE`. Three.js, bundled into the page, is also MIT.
