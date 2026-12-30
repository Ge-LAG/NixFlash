# NixFlash

Build a NixOS image from a trusted Git project, verify the exported files and keep a recoverable copy. NixFlash includes a desktop application for NixOS and a command-line interface for the same account.

**Your repository defines the profiles.** Open a local Git clone or import a branch from GitHub. NixFlash reads the selected commit's `nixflash.toml` and uses the image outputs declared by that project. The samples stay in demonstration mode. See [Connect a project and declare profiles](docs/PROFILES.md).

**PC installation media.** Build a hybrid NixOS x86-64 ISO, inspect a removable USB flash drive and explicitly confirm erasure. The [USB workflow](docs/USB.md) uses the desktop's system authorization dialog and reads the written area back before reporting success. Physical hardware qualification is pending. Installing the OS on the PC remains a separate decision in the booted installer.

**Raspberry Pi.** NixFlash hands a verified ARM64 SD image to Raspberry Pi Imager. Imager handles device selection, erasure and verification. NixFlash cannot observe that copy or a successful boot. The sample project and virtual commands always use disposable files.

## Start on the desktop

1. [Install NixFlash on NixOS](docs/INSTALL.md) once. Search for **NixFlash** in the KDE application launcher and open it as your regular user. You can pin the same launcher for next time.
2. Open **History** first if you already started a build. Select **Follow build** when available. For a first look without a project, choose **Try sample data**. The sample image cannot boot.
3. For a real build, open **Project**. Choose **Local folder** and **Inspect project**, or **From GitHub** and **Clone and inspect**. It needs a clean Git revision containing `flake.nix`, `flake.lock`, `nixflash.toml` and the required modules. Inspection reads local files without running Nix.
4. Review the revision, lock and prerequisites. Only approve code you trust. Choose **Compatible profiles**, select the intended machine, then **Continue**. Check the destination and free space. On supported profiles, **Preview build** estimates the work before you select **Build and export**.
5. Follow the build in **History**. At completion, select **Verify and open image**. Keep the image and its matching JSON manifest together. You can stop here without connecting a device.
6. For a compatible PC ISO, select **Prepare USB drive** in **Images**. Disconnect backup disks first. Review the model, capacity and serial suffix, then follow the [USB guide](docs/USB.md).

The [desktop guide](docs/DESKTOP.md) covers the controls, settings and recovery steps. The [build monitor](docs/SUIVI.md) explains progress, cancellation and the limits of each measurement.

<a id="préparer-une-microsd-depuis-un-clone-local"></a>

## Prepare a Raspberry Pi 5 microSD card

Use the [Raspberry Pi guide](docs/PI.md) to check the profile and ARM64 builder. If the exported image is already available, open **Images → Open export** and select the image or manifest. Check the profile and SHA-256 before handing the image to Imager. For a file outside local history, obtain the expected digest independently. Opening Imager selects no device.

To speed up future builds, see [reusing system components](docs/PI.md#reconstruction). The [technical review](docs/AUDIT.md) describes the scope of earlier checks.

<a id="retrouver-ou-sauvegarder-une-compilation"></a>

## Decide what to keep

| Goal | Where to go | What it preserves |
| --- | --- | --- |
| Use the same image again | [Images](docs/IMAGES.md) | The exact image and manifest, with options for compression or an encrypted `.nfi` backup |
| Reuse components locally | [Project caches → Systems](docs/CACHES.md) after project approval | A protected system and its dependencies in this computer’s Nix store |
| Move a system cache to another installation | [Project caches → Archives](docs/CACHES.md#archives-et-clé) | A self-contained, encrypted `.nfc` archive of reusable components |
| Keep multiple versions together | [Backups](docs/VAULT.md) | Encrypted snapshots that share repeated data, with optional source files and separate replicas |

Keep your Git history and locked inputs. A component backup can help rebuild an image, but the bytes may differ. Back up the **complete private key** separately before relying on encrypted files. Test recovery before removing any original.

<a id="essayer-le-mvp-sans-nix-et-sans-périphérique"></a>

## Optional terminal demo

With the installed application, run `nixflash demo "$(mktemp -d)"`. From a source checkout with Rust and Cargo, you can also run the demo without Nix, QEMU or administrator privileges.

```bash
out="$(mktemp -d)"
cargo run --locked -p nixflash-cli -- demo "$out"
```

The demo creates a synthetic `NOT BOOTABLE` image, performs a read-back-verified copy and simulates installation onto `.virtual` files. It reports `simulation=true` and `reboot_observed=false`. Always use an empty directory.

<a id="contrôles"></a>

## Checks

See [Contributing](CONTRIBUTING.md) for the Rust, frontend, Python and cross-process checks. The [installation guide](docs/INSTALL.md) also explains how to build and check the package without installing it in a profile.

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
