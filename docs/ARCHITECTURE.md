<a id="architecture-de-nixflash"></a>

# NixFlash architecture

> **Status as of December 25, 2026.** The Rust/Tauri 2/React stack is confirmed. The implementation and evidence for the virtual MVP are described in [docs/MVP.md](MVP.md); the following sections retain the product target and do not constitute hardware qualification.

The first version targets a shared Rust engine between a local command and a Tauri window. The window presents intentions and results. The engine verifies each transition, even if requested directly by the local command.

<a id="modules-du-mvp"></a>

## MVP modules

| Module | Responsibility |
| --- | --- |
| `crates/core` | Frozen source, consent, build, export, manifest and diagnostic |
| `crates/device` | Inventory, protections, plans, virtual disks, copy and read-back |
| `crates/installer` | Bundle, double confirmation, control disks and recovery |
| `crates/cli` | Local commands and virtual demonstration |
| `src-tauri` | Local state, commands and native window |
| `ui` | Bilingual, accessible React workflow |

<a id="1-de-la-source-à-limage"></a>

## 1. From source to image

| Phase | Input | Verifiable output |
| --- | --- | --- |
| Discovery | Selected local folder | File presence, Git state, paths and size. No evaluation. |
| Authorization | Project and revision shown to the person | Permission limited to evaluating and building this source. |
| Diagnostic | Frozen copy of the revision | Explicit image attribute, builder architecture, destination machine, space and prerequisites. |
| Build | Selected target and unchanged lock | Nix output protected from garbage collection until the end of export. |
| Export | A single compatible file, raw or compressed with Zstandard | Complete raw image, exact length and SHA-256 fingerprint calculated on the decompressed bytes. |

<a id="contrat-dentrée-initial"></a>

### Initial input contract

Example target for a trusted project exposing an SD image. This command illustrates the future engine. This repository does not yet provide the example flake.

```bash
nix build --json --no-update-lock-file --out-link "$JOB/image" .#packages.aarch64-linux.sd
```

The engine must create a new private directory itself for each task. It passes a list of arguments to Nix without a shell. It accepts no free-form arguments from the interface. Selected paths must belong to the expected output. It refuses a link to an external file, multiple candidate images, or an archive while its contents remain ambiguous.

- Allow a declared output such as `packages.<système>.sd` or `nixosConfigurations.<hôte>.config.system.build.sdImage`. An arbitrary NixOS configuration does not necessarily expose an image builder.
- For a future adaptation, consider the NixOS `sd-card` and `iso-installer` variants. Check modules already imported to avoid declaring the builder twice.
- Distinguish host architecture, the architecture on which derivations execute, and target architecture. An x86_64 workstation cannot run ARM64 stages simply by changing the target name. Diagnose available builders and emulation before the long build.
- A locked source can still be dangerous. Disable automatic acceptance of settings proposed by the flake. Use a restricted environment, without implicitly forwarding tokens, an SSH agent or user configuration. Show when the network or a remote builder will be needed.

<a id="manifeste-envisagé"></a>

### Envisioned manifest

The manifest specifies the format version, image type, revision, lock fingerprint, selected attribute, architectures, Nix version, size and raw stream fingerprint. Private information remains local. The shareable data sheet is built from a restricted list of fields, without copying command output. The fingerprint lets two contents be compared. It proves neither the image's origin nor its ability to boot.

<a id="2-de-limage-au-support"></a>

## 2. From image to medium

1. **Inventory.** Ask UDisks2 for the identity and relationships of devices. Cross-check mounts, active volumes and the chain of parent disks. Exclude system disks, source, Nix store, export destination, swap and volumes whose use is uncertain. The “removable” flag alone is insufficient.
2. **Prepare.** Do not preselect anything. Bind the plan to the verified image, its length, the target identity and its appearance in the current inventory. Check the decompressed capacity. Block mounted or busy media. Never unmount them automatically.
3. **Request confirmation.** Display the model, capacity, connection and data at risk. Any disconnection, new selection or change invalidates the confirmation. If the reader cannot reliably detect a card swap, refuse to use that reader.
4. **Open.** Keep the interface unprivileged. Test one-time authorization through polkit and `UDisks2.Block.OpenDevice` with exclusive access and synchronization. Recheck the descriptor's identity, size and use before the first byte. If there is a discrepancy, close it. Never restart based solely on a device name.
5. **Write and verify.** Handle short writes, synchronize, read back the exact image length while controlling for cache effects, then compare. A synchronization or read-back error prevents declaring success. Space beyond the stream may retain previous data. Flashing does not guarantee secure erasure.
6. **Prepare access.** For a recognized profile, distinguish verification of the initial image from any changes for initial access. Prefer local entry at first boot. Any customization write requires a tested profile contract. Never execute a program supplied by the medium with elevated privileges on the host.
7. **Conclude.** Display “image built,” “copy read back,” “access prepared,” and “boot observed” separately. After a write interruption, treat the medium as incomplete and start again from the beginning after making a new selection.

<a id="3-installer-un-pc-hors-ligne"></a>

## 3. Install a PC offline

The temporary system on the drive and the final PC system are two distinct configurations. The drive must contain the already-built target system and all its dependencies, along with the installer and partitioning tools. A first prototype could include the `system.build.toplevel` output in `isoImage.storeContents`. Validate booting the medium presented as a USB disk, then its ability to perform an installation without accessing remote caches.

On the target PC, verify availability of all elements before proposing erasure. Exclude the boot medium and identify disks again. Build the partition plan from a profile explicitly compatible with the final system. Provide consistent mount identifiers and the expected UEFI mode. Once the destination is confirmed on-site, test the `nixos-install --system` workflow on volumes prepared and mounted in the virtual machine. Evaluate Disko for partition descriptions. No partitioning command is provided in this phase.

<a id="repères-techniques"></a>

## Technical references

- [Nix build and JSON outputs](https://nix.dev/manual/nix/stable/command-ref/new-cli/nix3-build)
- [NixOS 26.11 image variants](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/nixos/modules/image/images.nix)
- [NixOS ISO composition](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/nixos/modules/installer/cd-dvd/iso-image.nix)
- [nixos-install implementation](https://github.com/NixOS/nixpkgs/blob/nixos-26.11/pkgs/by-name/ni/nixos-install/nixos-install.sh)
- [UDisks2 Block API](https://storaged.org/doc/udisks2-api/latest/gdbus-org.freedesktop.UDisks2.Block.html)
- [Secrets and the Nix store](https://nix.dev/manual/nix/stable/store/secrets)
- [Installation with Disko](https://github.com/nix-community/disko/blob/master/docs/disko-install.md)
