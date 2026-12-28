#!/bin/sh
# Invoked through a per-test symlink. Never call a host power service.
set -eu
case "$1" in
    get)
        IFS= read -r profile < "$0.profile"
        printf '%s\n' "$profile"
        ;;
    launch)
        [ "$2" = "--profile" ] && [ "$3" = "power-saver" ] || exit 1
        "$8" || exit 3
        echo done > "$0.done"
        ;;
    *) exit 2 ;;
esac
