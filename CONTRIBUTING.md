<a id="contribuer-à-nixflash"></a>

# Contributing to NixFlash

<a id="depuis-un-clone-public"></a>

## From a public clone

For a first run, follow the [installation guide](docs/INSTALL.md) and [desktop walkthrough](docs/DESKTOP.md). Use **Try sample data** for a safe first check. Read the [image](docs/IMAGES.md), [cache](docs/CACHES.md) and [snapshot](docs/VAULT.md) guides before changing how data is stored or removed.

Read the [product vision](Vision.md), the [roadmap](ROADMAP.md) and then the [detailed work list](docs/TRAVAUX.md). Propose a change limited to an observable outcome and explain how to reproduce it. For storage-related work, use dummy media and also document when the operation must be refused.

Use Git 2.38+ and Python 3.11+ for the full suite. CI uses Python 3.12. Run these checks in a terminal at the repository root.

```bash
python scripts/verifier_plan.py
python -m unittest discover -s tests -v
git diff --check
```

If your distribution names the interpreter `python3`, substitute that command throughout. The plan check verifies vision references, local links, dependencies and index consistency offline. On Linux, have `age`, `age-keygen`, `zstd` and `restic` available for the relevant storage tests. Record any skipped tests. Run tests as a regular user with synthetic fixtures and isolated temporary homes.

Do not attach identifying configurations, secrets or media images to public contributions. For reports, describe the symptoms and use fictional values. This repository's comments, tickets and files are public, including [Retours-PO.md](Retours-PO.md).

## Check for private data before publishing

Keep actual projects, local state, recovery keys, media, export manifests and reports outside this clone. Use synthetic profiles and generic hardware descriptions in examples. Ignore rules help with new files. They cannot remove an existing commit.

With Git and the Gitleaks CLI installed, check the index after staging and the current branch's complete history before pushing. The scanner runs locally. These tools are optional for desktop users.

```bash
bash scripts/check-secrets.sh --staged
bash scripts/check-secrets.sh --history
```

On NixOS you can also run `nix shell nixpkgs#gitleaks --command bash scripts/check-secrets.sh --staged` with flakes enabled. Use a full clone for the history check. Both modes also reject tracked paths covered by this repository's ignore rules, including files added with `git add -f`.

On pushes and pull requests the existing Ubuntu `verify` job runs the history check with Gitleaks CLI 8.30.1, verified by SHA-256. It combines upstream rules with NixFlash archive authentication and private signing key patterns. The job suppresses raw findings, uploads no scan report and requires no license key. Run `python3 -IB tests/privacy_scan.py -v` to exercise the checks in disposable repositories.

CI runs **after** publication. Review paths, patches, commit messages and screenshots yourself. If a check fails, inspect the following output only in a private terminal. Redaction can still leave identifying context.

```bash
git ls-files --cached --ignored --exclude-per-directory=.gitignore
gitleaks git --config=.gitleaks.toml --ignore-gitleaks-allow --redact=100 --verbose --staged .
gitleaks git --config=.gitleaks.toml --ignore-gitleaks-allow --redact=100 --verbose --log-opts='--full-history -m --no-renames --no-ext-diff --no-textconv --diff-filter=AMT HEAD' .
```

Remove sensitive material from pending changes before pushing. If a credential was published, revoke or rotate it immediately and notify the maintainer privately. Never post raw findings in an issue.

<a id="pour-la-maintenance"></a>

## Maintenance

The project was initialized with **Method_dev 9.1.0**, pilot edition dated December 23, 2026. NixFlash-specific state is versioned in [project.json](.method/project.json), [map.json](.method/map.json) and [gates.json](.method/gates.json). Tools, templates and work reports remain local. The entire roadmap can be consulted without installing those tools.

If the kit is already available on the workstation, specify its directory containing `START.md` and `tools/` in the command below. The script checks fingerprints of the immutable files for the expected version, downloads nothing, and preserves existing tracking state. Do not repeat `init`.

```bash
python scripts/installer_methode.py "/path/to/the-kit-9.1.0"
python .method/tools/method.py next
python .method/tools/method.py validate
python .method/tools/method.py vision depth
```

Tracking changes are made through the method command. Then regenerate the readable view with `python scripts/verifier_plan.py --ecrire` and inspect the diff and indexed files. The view must never be edited manually. The `.method/STATUS.html` file is a local rendering.

Consult the recorded decisions and gates before changing project scope. Work on a separate branch by default. The mere existence of a ticket does not authorize merging, publishing a release, incurring expenses, or operations on real media.

At the end of a pass, examine opportunities for reuse, review new entries to eliminate private information, and record the point at which to resume. Evidence and raw logs stay outside the public repository.

<a id="contrôles-de-lapplication-mvp"></a>

## Application checks

Use stable Rust with rustfmt and Clippy, and Node.js 22 with npm. From the repository root, run the following checks as separate steps.

```bash
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo test --locked --workspace
cargo build --locked -p nixflash-cli
NIXFLASH_TEST_CLI="$PWD/target/debug/nixflash" python -IB tests/test_shared_jobs.py -v
npm ci
npm run check
npm test
npm run build
git diff --check
```

The cross-process test uses a fake Nix command in a private home on Linux. For a manual CLI smoke test, `cargo run --locked -p nixflash-cli -- demo "$(mktemp -d)"` uses only synthetic images and `.virtual` files.

The desktop engine can be tested without GTK using `cargo test --locked -p nixflash-desktop`. After building the frontend, run `cargo check --locked -p nixflash-desktop --features desktop,custom-protocol` for the native application with bundled assets. It requires pkg-config, GLib, GTK and WebKitGTK. Record missing dependencies as environment limitations. The [package checks](docs/INSTALL.md) include a separate installed-launcher test.

Keep the full Nix store and daemon exercises on disposable test machines. Never copy CI’s system configuration steps to a personal workstation. No application test may open a physical device for writing or run NixFlash as root. Verify desktop changes in both English and French. Keep existing document anchors when updating headings so older links still work.
