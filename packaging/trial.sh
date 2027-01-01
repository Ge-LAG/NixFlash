#!@shell@
# Use a clean per-run data directory without replacing the live session bus.
set -euo pipefail
umask 077
export PATH="@coreutils@:$PATH"
if [[ $# -gt 1 || ( $# -eq 1 && ${1:-} != --plasma-icon ) ]]; then
    echo 'Usage: nixflash-trial [--plasma-icon]' >&2
    exit 2
fi
apps="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
base="${XDG_CACHE_HOME:-$HOME/.cache}/nixflash-trials"
[[ $base == /* && $apps == /* && $HOME == /* && $EUID -ne 0 ]] || exit 2
mkdir -p -- "$base"
trial=$(mktemp -d -- "$base/session.XXXXXXXX")
if [[ -z ${XAUTHORITY:-} && -r $HOME/.Xauthority ]]; then
    export XAUTHORITY="$HOME/.Xauthority"
fi

# KWin looks in the *session's* application directories, outside the test
# home. Register only on request, never replace an existing launcher, and
# never redirect a click to real data, even if a trial was interrupted.
if [[ ${1:-} == --plasma-icon ]]; then
    entry="$apps/@appId@.desktop"
    candidate="$trial/@appId@.desktop"
    mkdir -p -- "$apps"
    cat > "$candidate" <<'ENTRY'
[Desktop Entry]
Type=Application
Name=NixFlash (Trial)
Name[fr]=NixFlash (Essai)
NoDisplay=true
Terminal=false
Exec=@out@/bin/nixflash-trial
Icon=@out@/share/icons/hicolor/256x256/apps/@appId@.png
StartupWMClass=Org.nixflash.desktop
ENTRY
    cleanup() {
        if [[ -L $entry && $(readlink -- "$entry") == "$candidate" ]]; then
            unlink -- "$entry"
        fi
    }
    if ln -sT -- "$candidate" "$entry" 2>/dev/null; then
        trap cleanup EXIT
    else
        echo 'Temporary icon registration skipped. Existing launchers are unchanged.' >&2
    fi
fi

export HOME="$trial" XDG_CONFIG_HOME="$trial/.config" XDG_CACHE_HOME="$trial/.cache"
export XDG_DATA_HOME="$trial/.local/share" XDG_STATE_HOME="$trial/.local/state"
mkdir -p -- "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" "$XDG_STATE_HOME"
cd "$trial"
printf 'NixFlash trial home: %s\n' "$HOME"
"@out@/bin/nixflash"
