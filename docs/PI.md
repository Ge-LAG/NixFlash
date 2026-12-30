<a id="du-clone-git-à-une-microsd-raspberry-pi-5"></a>

# From a Git clone to a Raspberry Pi 5 microSD card

[Install NixFlash](INSTALL.md) and open it from the applications menu as your regular user. If someone has already prepared the system project, go straight to [inspection](#2-mettre-à-jour-et-inspecter). If you already have the image and manifest, use **Images → Open export** and check them before [opening Imager](#4-écrire-et-vérifier-la-carte). No card is needed to build, inspect or back up an image.

The [desktop guide](DESKTOP.md) introduces the controls. Preparing a card erases the selected device in Imager. Physical boot and peripheral testing remain separate qualification steps.

<a id="1-déclarer-les-images-dans-le-projet-système"></a>

## 1. Declare the images in the system project

NixFlash works on a trusted local Git clone. GitHub credentials stay in the usual Git tools. The flake defines the modules, kernel, desktop and hardware configuration. NixFlash does not attempt to infer a write target from Nix filenames.

At the project root, next to `flake.nix` and `flake.lock`, add a versioned `nixflash.toml` file. Example for a flake exposing its image under `packages.aarch64-linux.sd`.

```toml
schema_version = 1

[[profiles]]
id = "pi5"
name = "Raspberry Pi 5"
description = "Desktop and touchscreen"
architecture = "aarch64"
kind = "sd_card"
encoding = "zstd"
target_attribute = "packages.aarch64-linux.sd"
```

The ID `pi5` is an example. Use the ID in your own [project declaration](PROFILES.md) in place of it throughout this guide. The `pi` command can infer the profile when exactly one ARM64 SD profile is eligible. If several are eligible, supply `--profile ID` to build.

For a second image, add a `[[profiles]]` block with a unique identifier and the corresponding target. A target such as `nixosConfigurations.pi5.config.system.build.sdImage` is suitable too. An isolated `configuration.nix` file must first be incorporated in a flake that produces the complete image. Symbolic links and Git submodules are not supported in the snapshot. Version all necessary modules. Keep secrets outside the repository and Nix store.

The output must be a regular file or a directory with a single image in `sd-image/`. Declare `raw` for `.img` or `zstd` for `.img.zst`. The exported file is always a raw `.img`. The fingerprint covers the decompressed bytes.

<a id="2-mettre-à-jour-et-inspecter"></a>

## 2. Update and inspect

Choose **Project → Choose folder** and select the root of your system clone. Select **Inspect project**. A recent project can also be reopened from **Project**. Expand **Source details** to compare the full commit and lock digest with the values you trust. Resolve local changes in Git before continuing.

If an update is needed, review the current revision and lock before accepting them. **Update Git project → Check for changes** contacts the tracked remote. Review the proposed revision before choosing **Confirm fast-forward update**. A divergent history needs manual resolution in Git. Review the updated project and authorize the new revision separately.

### Optional terminal inspection

With the installed CLI, inspect an existing project without updating it. Replace the example path with your local project folder.

```bash
nixflash pi "$HOME/DEV/my-pi" --profile pi5 --inspect
```

If you prefer updating the system clone in a terminal, the following example assumes a clean `main` branch tracking `origin/main`. Run it only when you intend to change the checkout. The installed NixFlash package has its own [update procedure](INSTALL.md).

```bash
(
  set -euo pipefail
  project="$HOME/DEV/my-pi"
  test "$(git -C "$project" branch --show-current)" = main
  test -z "$(git -C "$project" status --porcelain)"
  git -C "$project" pull --ff-only origin main
  test "$(git -C "$project" rev-parse HEAD)" = "$(git -C "$project" rev-parse origin/main)"
  git -C "$project" log -1 --oneline
  nixflash pi "$project" --profile pi5 --inspect
)
```

Compare the revision with the expected changes. Inspection reads the declarations without executing the selected flake. An update after inspection requires new consent. Ignored files, local changes and Git metadata are not imported into the store. The build copy is a Nix source of type `path`. A flake that requires `self.rev` must provide a fallback value.

<a id="3-construire-depuis-linterface-ou-konsole"></a>

## 3. Build from the interface or Konsole

Use an ARM64 host, a configured ARM64 builder or working emulation. Check free space for the store and decompressed image. The final compilation and compression stages may take a long time. Do not start two builds for the same need.

### Desktop

1. Open **History** to check for a matching build before starting a new one. Use **Follow build** if offered.
2. On **Project**, open **Prerequisites**. Check your builder and storage. If you trust the displayed revision and lock, check the consent box and choose **Compatible profiles**.
3. Select the ARM64 SD profile for your Pi and choose **Continue**. Check its target and **Destination folder**. Choose an existing folder outside the system clone. For supported profiles, **Preview build** can help you decide whether to reuse [previous work](#reconstruction).
4. Select **Build and export**. Follow progress in **History**. After completion, choose **Verify and open image**. Record the path, size and SHA-256. Keep the matching JSON file next to the image.
5. When ready, choose **Open Raspberry Pi Imager** for an eligible Nix-built ARM64 SD image. For an export outside local history, obtain the expected SHA-256 from an independent trusted record. Copying the value displayed by the file itself defeats that check. NixFlash verifies the files again and passes a local catalog to Imager.

### Optional terminal build

The installed CLI uses the same engine. The example uses your home directory as the export parent. Pick a different existing absolute directory outside the clone if needed.

```bash
nixflash pi "$HOME/DEV/my-pi" --profile pi5 --output "$HOME" --imager
```

Enter the first twelve characters of the reviewed revision when prompted. After export, enter `IMAGER` to offer the verified image. Without `--imager`, the command stops after read-back. The CLI creates a new private `nixflash-…` subdirectory and keeps it even if Imager fails to open. Without `--output`, the installed CLI uses the current directory.

Developers running from a trusted NixFlash checkout can substitute `bash scripts/pi.sh` for `nixflash pi`. That script obtains Rust tools from the host’s nixpkgs registry, builds the CLI and defaults to the home directory. The system project retains its own locked inputs. The desktop development entry point is `bash scripts/desktop.sh`.

For a long build, [live monitoring](SUIVI.md) appears automatically in an interactive terminal. The **Temporary power saver** and **Notify me when finished** checkboxes correspond to the `--eco` and `--notify` options. They concern only this operation on the host computer. If the power saver request fails, check the active profile before restarting.

<a id="reconstruction"></a>

<a id="refaire-une-image-en-conservant-les-paquets-déjà-construits"></a>

### Rebuild an image while keeping already built packages

Before starting another build, check **History** and **Images**. To reuse an old system after approving the clone, open **Project caches → Systems → Find a previous build → Export manifest**. The [cache guide](CACHES.md) explains how to retrieve and protect the system of an older revision, even if the clone has evolved.

On the same machine, keep the Nix store and, unless a dependency update is intended, the same `flake.lock`. Nix automatically reuses compatible outputs from the store, including ones from an earlier conventional build. An ordinary desktop preview requests only the declared image. The terminal's `pi --plan` and incremental builds also require a profile identifier that matches an entry in the flake’s `nixosConfigurations`. Thus, `pi5` must expose `nixosConfigurations.pi5.config.system.build.toplevel`. The identifier must not contain a dot. The configuration must be the one actually used by the image. For a project without this convention, use the ordinary build.

**On the desktop**, after approving the revision and choosing the profile, select **Keep the system for future images**. Check the displayed NixOS configuration name, then choose **Build and export**. The checkbox is unchecked by default. It appears only for ARM64 SD profiles with an ID matching `[A-Za-z0-9_][A-Za-z0-9_-]{0,63}` whose target is a `packages.aarch64-linux.*` package or the SD image of the configuration with the same name. The flake must expose the corresponding system. Actual availability of this target is checked at build time. The link stays on the workstation in the export directory. Changing profile or project resets this choice. Demonstration mode offers no retention.

**In the CLI**, run these commands separately with an existing local destination directory outside the target clone. Read the plan before starting the build.

```bash
project="$HOME/DEV/my-pi"
output="$HOME/Images"
nixflash pi "$project" --profile pi5 --output "$output" --plan
nixflash pi "$project" --profile pi5 --output "$output" --incremental --notify
```

1. **Planning.** After confirming the revision, `--plan` requests both targets, system and image, with `nix build --dry-run --no-link`. Nix can retrieve flake inputs and consult caches. Imports that would require building a derivation during evaluation are disabled. The plan launches neither export, nor Imager, nor creation of a permanent link. Build and download counters depend on the Nix format and available portion of the log. An unknown value appears as `?` or `null`. Local presence of the two expected paths measures neither package reuse, time saved, nor content integrity. Even with 0/2, most dependencies may be present.
2. **Build.** After a new confirmation, `--incremental` first requests the profile's system, then its image from the same Git copy. Monitoring starts again for each Nix command. Optional power saver mode covers both phases. Missing dependencies may be downloaded or rebuilt. Assembling, compressing, exporting and reading back a new image can still take time. The previous `.img` file and manifest remain intact in their own directory.
3. **Retention.** The new private export also contains `gc-pi5/system`, a result link created by Nix to the system and its dependencies. Keeping this link in its original location protects them from automatic garbage collection. The compressed image, compilation tools and other intermediates are not all protected. The link points to this machine's store and must not accompany the shared image.
4. **Optional archive.** Select the encrypted component archive option after enabling retention, or add `--archive` to `--incremental`. Verify the archive result independently of the export. Follow the [key backup instructions](CACHES.md#archives-et-clé). A multi-version [snapshot repository](VAULT.md) is another way to keep components. To recover the original image bytes, keep the image pair or a verified [exact image backup](IMAGES.md).
5. **Space.** Each retained export can keep a system version in the store. Common packages are shared. Allow room for the new raw image alongside the old one. To retire an old export while retaining its components, register it in **Images** and open **Protections and manual cleanup**. Preview **Create central protection** if needed, confirm it and check the new root. Then preview and confirm **Release the export root** separately. Leave external or unknown roots alone. See [image cleanup](IMAGES.md) before removing any files. Never erase files manually from the Nix store.

An isolated older raw image does not reconstruct the builder's cache. No existing image is mounted or modified. If garbage collection has already happened, the plan helps estimate what is missing. Avoid garbage collection between the two commands. A changed project or lock requires fresh inspection.

Nix references for [building and result links](https://nix.dev/manual/nix/stable/command-ref/new-cli/nix3-build.html) and [garbage collector roots](https://nix.dev/manual/nix/stable/package-management/garbage-collector-roots.html).

<a id="4-écrire-et-vérifier-la-carte"></a>

## 4. Write and verify the card

Proceed only with explicit approval from the person responsible for the machine and the medium. First confirm that an independent backup is readable. Disconnect backup media. Identify the microSD card by comparing inventory before and after connecting it. If there is ambiguity, stop the operation.

```bash
lsblk -b -o NAME,MODEL,SIZE,TYPE,TRAN,FSTYPE,LABEL,MOUNTPOINTS
```

1. In Imager, select the Pi 5 and then the NixFlash entry matching the profile and the first twelve characters of the fingerprint. If the catalog does not appear, use **Use custom** with the displayed `.img` file. You can verify the local image file with `nixflash verify /path/to/image.img /path/to/image.json`.
2. Check the medium's model and capacity. Confirming in Imager erases the entire selected medium. Disable Raspberry Pi OS customization.
3. Wait until Imager's verification ends. NixFlash infers no outcome from it. Closing Imager does not guarantee a successful copy.
4. Follow the project's provisioning procedure, especially if an account must be prepared offline. Then test physical boot, session access and peripherals.

The local catalog relies on [--repo handling in Raspberry Pi Imager 2.0.12](https://github.com/raspberrypi/rpi-imager/blob/v2.0.12/src/main.cpp). Handoff to the graphical interface selects no device and contains no write argument.
