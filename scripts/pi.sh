#!/usr/bin/env bash
# Depuis un clone de confiance de NixFlash, sur NixOS.
set -euo pipefail
umask 077
if [[ $EUID == 0 || $(uname -s) != Linux ]]; then
    echo "Utiliser un compte Linux ordinaire." >&2
    exit 1
fi
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
if [[ $# -lt 1 ]]; then
    echo "Usage: bash scripts/pi.sh PROJET [--profile pi5] [--inspect | --plan | --incremental] [--imager] [--output DOSSIER] [--eco] [--notify] [--progress | --no-progress]" >&2
    exit 2
fi
project=$(realpath -e -- "$1")
shift
if [[ ! -d "$project/.git" && ! -f "$project/.git" ]]; then
    echo "Indiquer la racine du clone Git local." >&2
    exit 1
fi
pkgs=(nixpkgs#cargo nixpkgs#rustc nixpkgs#gcc nixpkgs#pkg-config)
for arg in "$@"; do
    if [[ $arg == --imager ]]; then
        pkgs+=(nixpkgs#rpi-imager)
    fi
    if [[ $arg == --notify ]]; then
        pkgs+=(nixpkgs#libnotify)
    fi
done
# Charger la configuration Cargo du lanceur de confiance, jamais celle du projet lu.
out=(--output "$HOME")
for arg in "$@"; do
    if [[ $arg == --output || $arg == --output=* ]]; then out=(); fi
done
cd "$root"
exec nix --extra-experimental-features 'nix-command flakes' shell "${pkgs[@]}" -c \
    cargo run --release --locked -p nixflash-cli -- pi "$project" "${out[@]}" "$@"
