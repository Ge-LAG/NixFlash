<a id="contrats-du-mvp"></a>

# MVP contracts

The shared Rust types in `nixflash-core` and `nixflash-device` and their TypeScript equivalents in `ui/contracts.ts` form the boundary between phases. Root paths and raw logs are never serialized in a shareable report.

<a id="responsabilités"></a>

## Responsibilities

- `crates/core`: inspection without evaluation, consent, declared profiles, Nix or synthetic build, atomic export, SHA-256 manifest and diagnostic based on an allowlist of fields.
- `crates/device`: read-only inventory, protections, plan bound to the image and identity, revocable confirmation, bounded copy to a regular file, synchronization and read-back.
- `crates/installer`: offline bundle, second confirmation, exclusion of the drive and control disks, virtual installation and recovery after interruption.
- `crates/cli` and `src-tauri`: adapters with no security logic of their own; they call the same engines.
- `ui`: French/English workflow, keyboard accessibility, explicit alerts and an interface service replaceable by a demonstration adapter.

<a id="interdits"></a>

## Prohibitions

No block device path is accepted by the virtual functions. Symbolic links, non-regular files, mounted targets and changing identities are refused. No command passes through a shell and no secret is passed in the Nix environment.

<a id="preuves"></a>

## Evidence

Each claim distinguishes synthetic or built image, simulated or real copy, read-back and observed boot. A feature that cannot be executed in the sandbox is documented as unverified.
