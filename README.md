# NixFlash

**Prepare your NixOS system from a declarative configuration.** NixFlash is a desktop utility and a CLI that build an image, verify its bytes, and prepare a card or installer drive.

> **December 26, 2026 • Raspberry Pi 5 preparation.** NixFlash can build a profile from a local Git clone, export the raw image, read it back, and offer it to Raspberry Pi Imager. Imager handles card selection, erasure, and physical verification. The internal writing engine remains limited to virtual files. Hardware qualification is still pending.

| I want to… | Prepared medium | Where will NixOS run? |
| --- | --- | --- |
| Keep an image for later | Raw image file and SHA-256 manifest | On the medium that receives the image |
| Set up a Raspberry Pi 5 | microSD card with the complete system | Directly on the card |
| Reinstall a UEFI PC | USB drive containing the installer and selected system | On another disk, selected on the PC |

<a id="retrouver-ou-sauvegarder-une-compilation"></a>

## Retrieve or back up a build

On NixOS, start the desktop application from the NixFlash clone as an ordinary user.

```bash
bash scripts/desktop.sh
```

Inspect the system clone and verify its revision. After approval, open **Project caches** (Caches du projet). Under **Systems** (Systèmes), select the current profile or the JSON manifest of an older export. Verify that the system is present, then protect it. Under **Archives**, verify and restore encrypted backups. The first archive creates a private key that must be backed up separately.

The [cache guide](docs/CACHES.md) explains how to measure shared dependencies, protect against garbage collection, restore on multi-user NixOS, and use equivalent commands. The same functions are available with `bash scripts/cache.sh --help` without compiling the desktop application.

<a id="préparer-une-microsd-depuis-un-clone-local"></a>

## Prepare a microSD card from a local clone

On NixOS, from the NixFlash clone, start by inspecting a clean project containing `flake.nix`, `flake.lock`, its modules, and `nixflash.toml`. The first run compiles the CLI. Inspection mode does not evaluate the target project.

```bash
bash scripts/pi.sh "$HOME/DEV/mon-pi" --profile pi5 --inspect
```

The [Raspberry Pi guide](docs/PI.md) describes the flake contract, launching the native interface, building, and handing off to Imager with `--imager`. The [technical review](docs/AUDIT.md) distinguishes automated checks from tests that remain to be performed.

After a change, the Pi CLI offers `--plan` to estimate the remaining work. In the local window, select “Conserver le système pour les prochaines images” (Keep the system for subsequent images) to protect the system in the Nix store. This checkbox corresponds to `--incremental` in the CLI. The [rebuild guide](docs/PI.md#reconstruction) details prerequisites, space costs and releasing the cache.

The [dashboard](docs/SUIVI.md) shows the stage, duration, work reported by Nix, and measurements from the computer building the image. It appears in the native window and terminal. Temporary Eco mode and the completion notification are optional. No measurements are attached to the image.

<a id="essayer-le-mvp-sans-nix-et-sans-périphérique"></a>

## Try the MVP without Nix or a device

Prerequisites: Rust, Node.js 22, Git, and Python 3.10+. The demonstration requires neither Nix nor QEMU nor administrator privileges.

```bash
out="$(mktemp -d)"
cargo run -p nixflash-cli -- demo "$out"
```

The command exports a synthetic image marked `NOT BOOTABLE` and its manifest, then performs a read-back-verified copy and a simulated installation onto `.virtual` files. It displays `simulation=true` and `reboot_observed=false`. The directory must be new: no existing destination is overwritten.

<a id="contrôles"></a>

## Checks

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm ci
npm run check
npm test
npm run build
python scripts/verifier_plan.py
python -m unittest discover -s tests -v
git diff --check
```

The native window uses Tauri 2 with the Rust `desktop` feature. Its Linux system libraries are documented in [docs/MVP.md](docs/MVP.md#limites-et-preuves-non-acquises). The desktop engine can be tested without GTK:

```bash
cargo test -p nixflash-desktop
```

<a id="se-repérer"></a>

## Finding your way around

- [Product vision](Vision.md) — approved foundations and expected results.
- [Key decisions](docs/DECISIONS.md) — decisions made by the product owner.
- [MVP evidence](docs/MVP.md) — demonstrated functions, commands and limitations.
- [Development roadmap](ROADMAP.md) — milestones and advancement criteria.
- [Detailed work list](docs/TRAVAUX.md) — dependencies and acceptance criteria.
- [Architecture](docs/ARCHITECTURE.md) — engine boundaries and trust model.
- [Validation protocol](docs/VALIDATION.md) — refusal scenarios and future hardware qualification.
- [Contributing](CONTRIBUTING.md) — local checks and progress tracking.

Published examples and reports must remain anonymous. Never attach personal configurations, tokens, media images or raw logs. No writing to physical media is authorized without an explicit decision by the product owner present at the machine.
