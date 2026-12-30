#!/usr/bin/env bash
# Offline. Only the current repository is examined. No raw scanner output in CI.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# != 1 ]]; then
    echo 'Usage: bash scripts/check-secrets.sh --staged | --history' >&2
    exit 2
fi
case "$1" in
    --staged) scope=(--staged) ;;
    --history)
        if [[ $(git rev-parse --is-shallow-repository) != false ]]; then
            echo 'History check needs a full checkout.' >&2
            exit 2
        fi
        git rev-parse --verify --quiet 'HEAD^{commit}' >/dev/null
        # Include merges, even a secret added only during conflict resolution.
        scope=('--log-opts=--full-history -m --no-renames --no-ext-diff --no-textconv --diff-filter=AMT HEAD')
        ;;
    *) echo 'Choose --staged or --history.' >&2; exit 2 ;;
esac
if ! command -v gitleaks >/dev/null; then
    echo 'Install the Gitleaks CLI or run it through nix shell. See CONTRIBUTING.md.' >&2
    exit 2
fi

# .gitignore alone does not stop git add -f. Check tracked files too, without
# using personal ignore settings or printing paths to the public job log.
ignored=$(git ls-files --cached --ignored --exclude-per-directory=.gitignore --)
if [[ -n "$ignored" ]]; then
    echo 'Refused a tracked file excluded by repository rules. Inspect the index privately.' >&2
    exit 1
fi

unset GITLEAKS_CONFIG GITLEAKS_CONFIG_TOML
if gitleaks git --config=.gitleaks.toml --ignore-gitleaks-allow \
    --no-banner --no-color --redact=100 --exit-code=23 "${scope[@]}" . >/dev/null 2>&1; then
    echo 'NixFlash secret check passed.'
else
    status=$?
    if [[ $status == 23 ]]; then
        echo 'Possible secret detected. Check privately using CONTRIBUTING.md. Do not share raw logs.' >&2
        exit 1
    fi
    echo 'Secret scan did not complete. Check the CLI and repository locally.' >&2
    exit 2
fi
