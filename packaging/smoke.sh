#!/usr/bin/env bash
# Disposable CI runner only, in a private network namespace and X server.
set -euo pipefail
[[ $EUID -ne 0 && $# -eq 2 && $1 == /nix/store/* && $2 == /* ]]
out=$1
capture=$2
[[ -x $out/bin/nixflash && ! -e $capture ]]
[[ $(awk 'NR > 2 { print $1 }' /proc/net/dev) == lo: ]]
export HOME
HOME=$(mktemp -d)
export XDG_RUNTIME_DIR="$HOME/session" XDG_DATA_HOME="$HOME/.local/share"
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
export XDG_DATA_DIRS="$out/share:/usr/share" GDK_BACKEND=x11
export LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
export PATH="$out/bin:/usr/bin:/bin"
mkdir -m 700 "$XDG_RUNTIME_DIR"
cd "$HOME"
# Exercise the packaged dispatcher and its embedded helpers in the same
# unprivileged, offline session, before the GUI creates any local history.
printf '{}\n' | nixflash lifecycle images projects | grep -q '"projects"'
printf '{}\n' | nixflash lifecycle activity list | grep -q '"operations"'
nixflash doctor --output "$HOME" > "$HOME/checks.json"
cat "$HOME/checks.json"
python3 -IB - "$HOME/checks.json" <<'PY'
import json
import sys
with open(sys.argv[1]) as source:
    results = {row["id"]: row["level"] for row in json.load(source)}
for key in ("nix", "git", "age", "zstd", "restic", "python", "disk", "permissions"):
    if results.get(key) != "ok":
        raise SystemExit("Required capability missing from the installed package: " + key)
PY
entry="$out/share/applications/org.nixflash.desktop.desktop"
desktop-file-validate "$entry"
for size in 16 24 32 48 64 96 128 256 512; do
    png="$out/share/icons/hicolor/${size}x$size/apps/org.nixflash.desktop.png"
    [[ $(identify -format '%wx%h' "$png") == "${size}x$size" ]]
done

# Use the actual entry, no interactive shell or inherited stdin for the GUI.
gio launch "$entry" </dev/null
window=$(timeout 45 xdotool search --sync --onlyvisible --name '^NixFlash$' | head -n 1)
xprop -id "$window" WM_CLASS | grep -F '"NixFlash"'
# The first mapped frame can precede WebKit's first paint.
for attempt in {1..20}; do
    import -window "$window" "$HOME/frame.png"
    colors=$(identify -format '%k' "$HOME/frame.png")
    if (( colors > 128 )); then break; fi
    sleep 1
done
(( colors > 128 ))
# Wait for the system theme, first diagnostic and entrance transition.
sleep 3
import -window "$window" "$capture"
# Capture a second layout without interacting with a real desktop.
timeout 15 xdotool windowsize --sync "$window" 930 560
sleep 1
import -window "$window" "${capture%.png}-compact.png"
xdotool windowclose "$window"
