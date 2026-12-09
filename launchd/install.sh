#!/bin/sh
# Runs the standalone grid page at login on macOS. Usage: launchd/install.sh [port] [--lan]
# Writes ~/Library/LaunchAgents/com.hermes-grid.server.plist for this checkout and starts it.
# Remove with: launchctl bootout gui/$(id -u)/com.hermes-grid.server && rm ~/Library/LaunchAgents/com.hermes-grid.server.plist
set -e
REPO="$(cd "$(dirname "$0")/.." && pwd)"
PORT=9130; LAN=""
for a in "$@"; do case "$a" in --lan) LAN="<string>--lan</string>";; *) PORT="$a";; esac; done
case "$PORT" in ''|*[!0-9]*) echo "port must be a number" >&2; exit 2;; esac
PY="$(command -v python3)"
case "$REPO$HOME$PY${HERMES_HOME:-}" in *[\&\<\>]*) echo "paths with &, < or > are not supported" >&2; exit 2;; esac
LABEL=com.hermes-grid.server
OUT="$HOME/Library/LaunchAgents/$LABEL.plist"
cat > "$OUT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>$LABEL</string>
    <key>ProgramArguments</key>
    <array><string>$PY</string><string>$REPO/server.py</string><string>$PORT</string>$LAN</array>
    <key>WorkingDirectory</key><string>$REPO</string>
    <key>EnvironmentVariables</key>
    <dict>
        <key>HERMES_HOME</key><string>${HERMES_HOME:-$HOME/.hermes}</string>
        <key>HERMES_GRID_HOSTS</key><string>${HERMES_GRID_HOSTS:-}</string>
        <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>30</integer>
    <key>StandardOutPath</key><string>$HOME/Library/Logs/hermes-grid.log</string>
    <key>StandardErrorPath</key><string>$HOME/Library/Logs/hermes-grid.log</string>
</dict>
</plist>
PLIST
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$OUT"
echo "Hermes Grid runs at http://127.0.0.1:$PORT (log: ~/Library/Logs/hermes-grid.log)"
