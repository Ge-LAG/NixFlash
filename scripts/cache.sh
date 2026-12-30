#!/usr/bin/env bash
# No privileged process. Keep paths and arguments separate.
set -euo pipefail
umask 077
if [[ $EUID == 0 ]]; then
    echo "Utiliser un terminal utilisateur, sans sudo." >&2
    exit 1
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd "$root"
if command -v python3 >/dev/null && python3 -IB -c 'import tomllib' 2>/dev/null; then
    case "${1:-}" in
        archive|verify|restore|restore_admin|unpack|check_key|restore_key)
            if command -v age >/dev/null && command -v age-keygen >/dev/null; then
                exec python3 -IB scripts/cache.py "$@"
            fi ;;
        *) exec python3 -IB scripts/cache.py "$@" ;;
    esac
fi
tools=(nixpkgs#python3)
case "${1:-}" in
    archive|verify|restore|restore_admin|unpack|check_key|restore_key) tools+=(nixpkgs#age) ;;
esac
exec nix --extra-experimental-features 'nix-command flakes' shell "${tools[@]}" -c python3 -IB scripts/cache.py "$@"
