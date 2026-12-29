<a id="du-clone-git-à-une-microsd-raspberry-pi-5"></a>

# From a Git clone to a Raspberry Pi 5 microSD card

<a id="1-déclarer-les-images-dans-le-projet-système"></a>

## 1. Declare the images in the system project

NixFlash works on a trusted local Git clone. GitHub credentials stay in the usual Git tools. The flake defines the modules, kernel, desktop and hardware configuration. NixFlash does not attempt to infer a write target from Nix filenames.

At the project root, next to `flake.nix` and `flake.lock`, add a versioned `nixflash.toml` file. Example for a flake exposing its image under `packages.aarch64-linux.sd`.

```toml
schema_version = 1

[[profiles]]
id = "pi5"
name = "Raspberry Pi 5"
description = "Bureau et écran tactile"
architecture = "aarch64"
kind = "sd_card"
encoding = "zstd"
target_attribute = "packages.aarch64-linux.sd"
```

For a second image, add a `[[profiles]]` block with a unique identifier and the corresponding target. A target such as `nixosConfigurations.pi5.config.system.build.sdImage` is suitable too. An isolated `configuration.nix` file must first be incorporated in a flake that produces the complete image. Symbolic links and Git submodules are not supported in the snapshot. Version all necessary modules. Keep secrets outside the repository and Nix store.

The output must be a regular file or a directory with a single image in `sd-image/`. Declare `raw` for `.img` or `zstd` for `.img.zst`. The exported file is always a raw `.img`. The fingerprint covers the decompressed bytes.

<a id="2-mettre-à-jour-et-inspecter"></a>

## 2. Update and inspect

The examples assume two trusted clones in `~/DEV`. Replace `mon-pi` with the project name. On NixOS, Git and Nix must be accessible in the system profile. The launcher retrieves Rust tools from the host's nixpkgs registry. The target image retains its own locked inputs.

```bash
(
  set -euo pipefail
  projet="$HOME/DEV/mon-pi"
  for dossier in "$HOME/DEV/NixFlash" "$projet"; do
    test "$(git -C "$dossier" branch --show-current)" = main
    test -z "$(git -C "$dossier" status --porcelain)"
    git -C "$dossier" pull --ff-only origin main
    test "$(git -C "$dossier" rev-parse HEAD)" = "$(git -C "$dossier" rev-parse origin/main)"
    git -C "$dossier" log -1 --oneline
  done
  cd "$HOME/DEV/NixFlash"
  bash scripts/pi.sh "$projet" --profile pi5 --inspect
)
```

Compare the revision with the expected changes. Inspection reads the declarations without executing the selected flake. An update after inspection requires new consent. Ignored files, local changes and Git metadata are not imported into the store. The build copy is a Nix source of type `path`. A flake that requires `self.rev` must provide a fallback value.

<a id="3-construire-depuis-linterface-ou-konsole"></a>

## 3. Build from the interface or Konsole

Use an ARM64 host, a configured ARM64 builder or working emulation. Check free space for the store and decompressed image. The final compilation and compression stages may take a long time. Do not start two builds for the same need.

**Native interface on NixOS**. In the NixFlash clone, open the window as an ordinary user with the embedded resources.

```bash
bash scripts/desktop.sh
```

Enter the absolute path of the system clone, inspect, check the revision, accept and choose the profile. Start the build. The image path, size and fingerprint appear upon export. The “Open Raspberry Pi Imager” (Ouvrir Raspberry Pi Imager) button prepares the catalogue only for ARM64 SD images built by Nix. The browser demonstration mode uses dummy data.

**Konsole on NixOS**. To perform the entire workflow using the same Rust engine and open Imager at the end of the build, use this command in the NixFlash clone.

```bash
bash scripts/pi.sh "$HOME/DEV/mon-pi" --profile pi5 --imager
```

Enter the requested twelve characters of the revision to authorize the build. Only a read and approved repository should be evaluated. Enter `IMAGER` after export to offer the verified image. The launcher creates a private `nixflash-…` directory in the home folder. For a different destination, add `--output` with an existing absolute directory outside the target clone. Without `--imager`, the command stops after read-back. The exported directory is retained even if opening Imager fails.

For a long build, [live monitoring](SUIVI.md) appears automatically in an interactive terminal. The “Temporary Eco mode” (Mode éco temporaire) and “Notify me when finished” (Me prévenir à la fin) checkboxes correspond to the `--eco` and `--notify` options. They concern only this operation on the host computer. If Eco mode is refused, check the active profile before restarting.

<a id="reconstruction"></a>

<a id="refaire-une-image-en-conservant-les-paquets-déjà-construits"></a>

### Rebuild an image while keeping already built packages

**Image already built?** Before starting another build, open **Project caches → Systems → Export manifest** (Caches du projet → Systèmes → Manifeste d’un export). The [cache guide](CACHES.md) explains how to retrieve and protect the system of an older revision, even if the clone has evolved.

On the same machine, keep the Nix store and, unless a dependency update is intended, the same `flake.lock`. Nix automatically reuses compatible outputs from the store, including ones from an earlier conventional build. The CLI adds two options for profiles whose name matches an entry in the flake's `nixosConfigurations`. Thus, `pi5` must expose `nixosConfigurations.pi5.config.system.build.toplevel`. The identifier must not contain a dot. The configuration must be the one actually used by the image. For a project without this convention, use the ordinary build.

**In the local window**, after approval of the revision and profile selection, select “Keep the system for subsequent images” (Conserver le système pour les prochaines images). Check the displayed NixOS configuration name, then choose “Build and export” (Construire et exporter). The checkbox is unchecked by default. It appears only for ARM64 SD profiles named `pi5` or `pi5-…`, without dots, whose target is a `packages.aarch64-linux.*` package or the SD image of the configuration with the same name. The flake must expose the corresponding system. Actual availability of this target is checked at build time. The link path is indicated next to the exported files, only on the workstation. Changing profile or project resets this choice. Demonstration mode offers no retention.

**In the CLI**, run the two commands separately from the NixFlash clone, with an existing local destination directory outside the target clone. Planning is available in the CLI.

```bash
projet="$HOME/DEV/mon-pi"
sortie="$HOME/Images"
bash scripts/pi.sh "$projet" --profile pi5 --output "$sortie" --plan
bash scripts/pi.sh "$projet" --profile pi5 --output "$sortie" --incremental --notify
```

1. **Planning.** After confirming the revision, `--plan` requests both targets, system and image, with `nix build --dry-run --no-link`. Nix can retrieve flake inputs and consult caches. Imports that would require building a derivation during evaluation are disabled. The plan launches neither export, nor Imager, nor creation of a permanent link. Build and download counters depend on the Nix format and available portion of the log. An unknown value appears as `?` or `null`. Local presence of the two expected paths measures neither package reuse, time saved, nor content integrity. Even with 0/2, most dependencies may be present.
2. **Build.** After a new confirmation, `--incremental` first requests the profile's system, then its image from the same Git copy. Monitoring starts again for each Nix command. Optional Eco mode covers both phases. Missing dependencies may be downloaded or rebuilt. Assembling, compressing, exporting and reading back a new image can still take time. The previous `.img` file and manifest remain intact in their own directory.
3. **Retention.** The new private export also contains `gc-pi5/system`, a result link created by Nix to the system and its dependencies. Keeping this link in its original location protects them from automatic garbage collection. The compressed image, compilation tools and other intermediates are not all protected. The link points to this machine's store and must not accompany the shared image.
4. **Space.** Each retained incremental export protects its version. Common packages are shared in the store. After validating the new export, only the `gc-pi5/system` link of an identified older export may be removed to lift that protection. The `.img` and `.json` files remain usable. Never manually erase files from the store. Allow space for the new raw image in addition to the old one.

An isolated older raw image does not reconstruct the builder's cache. No existing image is mounted or modified. If garbage collection has already happened, the plan helps estimate what is missing. Avoid garbage collection between the two commands. A changed project or lock requires fresh inspection.

Nix references for [building and result links](https://nix.dev/manual/nix/stable/command-ref/new-cli/nix3-build.html) and [garbage collector roots](https://nix.dev/manual/nix/stable/package-management/garbage-collector-roots.html).

<a id="4-écrire-et-vérifier-la-carte"></a>

## 4. Write and verify the card

First confirm that an independent backup is readable. Disconnect backup media. Identify the microSD card by comparing inventory before and after connecting it. If there is ambiguity, stop the operation.

```bash
lsblk -b -o NAME,MODEL,SIZE,TYPE,TRAN,FSTYPE,LABEL,MOUNTPOINTS
```

1. In Imager, select the Pi 5 and then the NixFlash entry matching the profile and the first twelve characters of the fingerprint. If the catalogue does not appear, use “Use custom image” (Utiliser une image personnalisée) with the displayed `.img` file. Manual read-back is possible with `target/release/nixflash verify CHEMIN.img CHEMIN.json`.
2. Check the medium's model and capacity. Confirming in Imager erases the entire selected medium. Disable Raspberry Pi OS customization.
3. Wait until Imager's verification ends. NixFlash infers no outcome from it. Closing Imager does not guarantee a successful copy.
4. Follow the project's provisioning procedure, especially if an account must be prepared offline. Then test physical boot, session access and peripherals.

The local catalogue relies on [--repo handling in Raspberry Pi Imager 2.0.12](https://github.com/raspberrypi/rpi-imager/blob/v2.0.12/src/main.cpp). Handoff to the graphical interface selects no device and contains no write argument.
