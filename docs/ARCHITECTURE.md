<a id="architecture-de-nixflash"></a>

# NixFlash architecture

> The [virtual MVP](MVP.md) describes the initial safety model. See [the desktop guide](DESKTOP.md) for implemented paths and [validation](VALIDATION.md) for evidence. Physical media and PC installation below remain qualification targets.

NixFlash shares a Rust engine between a local command and a Tauri window. The window presents intentions and results. The engine verifies each transition, even if requested directly by the local command.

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

## Desktop process model

The installed dispatcher selects the GUI with no arguments, the CLI when given a command and the cache worker for the existing cache workflow. The Tauri window makes named requests. It has no generic shell interface. The UI can display an approved project and a proposed operation. Rust validates the current files, lock digest, profile, revision and export location again.

- A desktop build re-executes the installed binary in worker mode. Its one-time request and start acknowledgement travel over inherited pipes. The worker has its own process group. Closing the frontend need not end the build. An interactive CLI build owns its own worker lifetime.
- A per-account lock in `jobs-v1` serializes incompatible operations. Private, atomically replaced records expose a random operation ID, events, actual observations and final locations to the CLI and desktop. A matching cancellation marker is consumed by the owner. No reader signals an arbitrary process. Loss of the lease before a terminal result makes the job interrupted.
- The same lock is acquired before cache or lifecycle mutations. The optional archive stage can inherit the existing lease after checking the inode. Cross-client attachment and cancellation apply to monitored builds. Image, vault and replica commands have a separate bounded activity journal without inputs. A receipt is distinct from a running process.
- [Project profiles](PROFILES.md) are versioned in the system repository. A GitHub import stages a single branch privately, validates its Git tree before checkout and publishes a new directory without replacing an existing entry. Opening a local clone requires no network call. The same inspection path binds both flows to the current commit.
- GUI Git updates fetch the matching origin branch via a temporary repository, verify ancestry, import objects and display the proposed target. The in-memory approval is consumed once and bound to the path, revision, lock, branch and target. The checkout must remain clean. Approval for building the updated source is separate.
- Python workers are embedded as reviewed source, extracted into a private directory by the Rust adapter and started in isolated mode. The packaged launcher supplies the runtime. No configuration project chooses the worker code.

## Persistence boundaries

| Data | Durable identity | Recovery boundary |
| --- | --- | --- |
| Recent items and local image history | Canonical path and local metadata | Reinspect moved clones and reimport verified pairs |
| Export | Profile, Git commit, lock digest, image digest | Read back the exact image and manifest |
| System closure | Nix store path, recursive references, NAR hashes | Use a known protection, standalone archive or verified snapshot |
| Snapshot | Repository ID, snapshot ID, project identity and version | Reindex authenticated trees without an original checkout |
| Replica | Independent repository ID and manifest digests | Compare previous receipts with a fresh read-back |

The storage engine deliberately uses a signed Nix file cache as the interoperability boundary. A plain shared binary cache would expose store path names and reference metadata. Individual randomized encrypted archives preserve portability but repeat payloads. Restic format 2 supplies encrypted metadata, authenticated content, chunk reuse across complete trees and repository-aware pruning. Every snapshot remains logically complete. NixFlash stages and checks the full closure even if the repository only needs new blobs. This costs local reads and temporary space.

Treat each vault and its intended replicas as a trust domain. Do not mix independent customers in a single vault. Separate accounts and separately secured recovery keys isolate independent domains. Directory observers can still infer file sizes, timing and repository growth. Authenticated contents alone cannot prove freshness following rollback of an entire remote copy. Compare with separately retained receipts.

See [the vault format](VAULT.md), [image lifecycle](IMAGES.md) and [storage protocol](STORAGE.md). No cloud provider, background synchronization service or private Git credential is required by the backup engine.
