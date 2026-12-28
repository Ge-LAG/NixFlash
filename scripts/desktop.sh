#!/usr/bin/env bash
# Native NixOS launcher. Keep the Cargo cache across invocations.
set -euo pipefail
if [[ $EUID == 0 || $# != 0 ]]; then
    echo "Depuis un compte utilisateur, exécuter bash scripts/desktop.sh sans argument." >&2
    exit 1
fi
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
exec nix-shell scripts/desktop.nix --run '
    set -euo pipefail
    stamp=node_modules/.nixflash-lock
    version=$(node --version)
    inputs=$(sha256sum package-lock.json package.json)
    if [[ ! -x node_modules/.bin/vite || ! -f $stamp || $(cat "$stamp") != "$version $inputs" ]]; then
        npm ci --no-audit --no-fund
        printf "%s\n" "$version $inputs" > "$stamp"
    fi
    npm run build
    exec cargo run --locked --release -p nixflash-desktop --features desktop,custom-protocol
'
