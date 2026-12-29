<a id="contribuer-à-nixflash"></a>

# Contributing to NixFlash

<a id="depuis-un-clone-public"></a>

## From a public clone

Read the [proposed vision](Vision.md), the [roadmap](ROADMAP.md) and then the [detailed work list](docs/TRAVAUX.md). Propose a change limited to an observable outcome and explain how to reproduce it. For storage-related work, use dummy media and also document when the operation must be refused.

With Python 3.10+ and Git 2.38+ in a terminal opened at the repository root, run the following checks.

```bash
python scripts/verifier_plan.py
python -m unittest discover -s tests -v
git diff --check
```

Depending on the distribution, use `python3` if necessary. The check verifies vision references, local links, dependencies and index consistency. It requires neither a connection to a hosting service nor elevated privileges. Application tests will be added as the product takes shape.

Do not attach identifying configurations, secrets or media images to public contributions. For reports, describe the symptoms and use fictional values. This repository's comments, tickets and files are public, including [Retours-PO.md](Retours-PO.md).

<a id="pour-la-maintenance"></a>

## Maintenance

The project was initialized with **Method_dev 9.1.0**, pilot edition dated December 23, 2026. NixFlash-specific state is versioned in [project.json](.method/project.json), [map.json](.method/map.json) and [gates.json](.method/gates.json). Tools, templates and work reports remain local. The entire roadmap can be consulted without installing those tools.

If the kit is already available on the workstation, specify its directory containing `START.md` and `tools/` in the command below. The script checks fingerprints of the immutable files for the expected version, downloads nothing, and preserves existing tracking state. Do not repeat `init`.

```bash
python scripts/installer_methode.py "/chemin/vers/le-kit-9.1.0"
python .method/tools/method.py next
python .method/tools/method.py validate
python .method/tools/method.py vision depth
```

Tracking changes are made through the method command. Then regenerate the readable view with `python scripts/verifier_plan.py --ecrire` and inspect the diff and indexed files. The view must never be edited manually. The `.method/STATUS.html` file is a local rendering.

The first development stage awaits explicit approval of the foundations by the product owner. By default, autonomy is limited to work branches. The mere existence of a ticket does not authorize merging, publishing a release, incurring expenses, or operations on real media.

At the end of a pass, examine opportunities for reuse, review new entries to eliminate private information, and record the point at which to resume. Evidence and raw logs stay outside the public repository.

<a id="contrôles-de-lapplication-mvp"></a>

## MVP application checks

Also run `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace`, `npm ci`, `npm run check`, `npm test` and `npm run build`. The `cargo run -p nixflash-cli -- demo <répertoire-temporaire>` workflow uses only synthetic images and `.virtual` files.

The native build `cargo check -p nixflash-desktop --features desktop` requires `pkg-config`, GLib, GTK and WebKit for Tauri. A failure in an environment that does not provide these must be recorded as an environment limitation, never as success. No test may open a physical device for writing or use elevated privileges.
