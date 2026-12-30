#!@shell@
# No working-directory assumptions. Each argument stays a separate argument.
set -eu
umask 077
export PATH="@tools@:${PATH:-/run/current-system/sw/bin:/usr/bin:/bin}"
if [ "$#" -eq 0 ]; then
    exec "@out@/bin/nixflash-desktop"
fi
if [ "$1" = cache ]; then
    shift
    exec "@python@" -IB "@out@/libexec/nixflash/cache.py" "$@"
fi
exec "@out@/bin/nixflash-cli" "$@"
