#!/usr/bin/env bash
# Disposable CI VM, isolated D-Bus and network, no host desktop or media.
set -euo pipefail
umask 077
[[ $EUID -ne 0 && $# == 1 && $1 == /nix/store/* ]]
[[ $(awk 'NR > 2 { print $1 }' /proc/net/dev) == lo: ]]
out=$1
export HOME
HOME=$(mktemp -d)
export XDG_RUNTIME_DIR="$HOME/session" XDG_DATA_HOME="$HOME/.local/share"
export XDG_CONFIG_HOME="$HOME/.config" XDG_CACHE_HOME="$HOME/.cache"
mkdir -m 700 "$XDG_RUNTIME_DIR"
cd "$HOME"
unset DISPLAY
export WAYLAND_DISPLAY=wayland-nixflash GDK_BACKEND=wayland XDG_SESSION_TYPE=wayland
export LIBGL_ALWAYS_SOFTWARE=1 WEBKIT_DISABLE_DMABUF_RENDERER=1
weston --backend=headless-backend.so --socket="$WAYLAND_DISPLAY" --idle-time=0 --no-config >weston.log 2>&1 &
compositor=$!
trap 'kill "$compositor" 2>/dev/null || true' EXIT
for i in {1..100}; do
    if [[ -S $XDG_RUNTIME_DIR/$WAYLAND_DISPLAY ]]; then break; fi
    sleep .1
done
[[ -S $XDG_RUNTIME_DIR/$WAYLAND_DISPLAY ]] || { cat weston.log; exit 1; }

# Only app IDs from our empty synthetic session are retained.
WAYLAND_DEBUG=client "$out/bin/nixflash-trial" --plasma-icon \
    2> >(LC_ALL=C grep --line-buffered -oE 'xdg_toplevel[@#][0-9]+\.set_app_id\("[A-Za-z0-9._-]+"\)' > app-ids) &
trial=$!
entry="$XDG_DATA_HOME/applications/org.nixflash.desktop.desktop"
for i in {1..150}; do
    if grep -Fq '.set_app_id("org.nixflash.desktop")' app-ids 2>/dev/null; then break; fi
    if ! kill -0 "$trial" 2>/dev/null; then break; fi
    sleep .2
done
cat app-ids
grep -Fq '.set_app_id("org.nixflash.desktop")' app-ids
desktop-file-validate "$entry"
grep -Fx "Exec=$out/bin/nixflash-trial" "$entry"
icon=$(sed -n 's/^Icon=//p' "$entry")
[[ "$icon" == "$out/share/icons/hicolor/256x256/apps/org.nixflash.desktop.png" && -s $icon ]]
# End this synthetic session and ensure the temporary registration disappears.
kill "$compositor"
wait "$compositor" || true
trap - EXIT
wait "$trial" || true
[[ ! -e $entry && ! -L $entry ]]
echo 'PASS: GTK Wayland app ID, temporary launcher, icon and cleanup'
