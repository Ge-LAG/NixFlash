<a id="contrats-du-mvp"></a>

# Application contracts

The shared Rust types in `nixflash-core` and `nixflash-device` and their TypeScript equivalents in `ui/contracts.ts` form the boundary between phases. Root paths and raw logs are never serialized in a shareable report.

<a id="responsabilités"></a>

## Project catalogue

A [system repository](PROFILES.md) owns its entire profile list. The frontend discards the previous selection and approval when switching sources. It rejects a repeated ID, unknown entry or changed field in discovery. The native builder reopens the source and resolves the selected ID against the approved revision and lock before using the committed files. The demonstration catalogue is isolated.

## Responsibilities

- `crates/core`: inspection without evaluation, consent, declared profiles, Nix or synthetic build, atomic export, SHA-256 manifest and diagnostic based on an allowlist of fields.
- `crates/device`: read-only inventory, protections, plan bound to the image and identity, revocable confirmation, bounded copy to a regular file, synchronization and read-back.
- `crates/installer`: offline bundle, second confirmation, exclusion of the drive and control disks, virtual installation and recovery after interruption.
- The CLI and Tauri adapters validate their own inputs and use the same Rust and embedded Python operations.
- `ui`: French/English workflow, keyboard accessibility, explicit alerts and an interface service replaceable by a demonstration adapter.

<a id="interdits"></a>

## Prohibitions

No block device path is accepted by the virtual functions. Symbolic links, non-regular files, mounted targets and changing identities are refused. No command passes through a shell and no secret is passed in the Nix environment.

<a id="preuves"></a>

## Evidence

Each claim distinguishes synthetic or built image, simulated or real copy, read-back and observed boot. A feature that cannot be executed in the sandbox is documented as unverified.

## Persistent operations and receipts

The `jobs` command reads the same history as the desktop. IDs are 32 lowercase hexadecimal characters. The worker owns an advisory lock, validates the requested revision and writes bounded JSON snapshots. Terminal states are `succeeded`, `failed`, `cancelled` and `interrupted`. A succeeded image can carry an `archive_failed` warning. The separate archive outcome must be checked before discarding anything.

The `lifecycle` command takes an area and action plus one JSON object of at most 128 KiB on standard input. Command fields override JSON action and area. TypeScript submits the same object via Tauri. Both use a fixed dispatcher, a bounded reply and stable error codes. `printf '{}\n' | nixflash lifecycle activity list` reads the last 100 tracked requests. These records contain time, operation ID, action and state. A successful preview records a successful check only. Consult the corresponding result or repository receipt to confirm publication.

The operation surfaces are [images](IMAGES.md), [vault](VAULT.md), [storage](STORAGE.md) and [UEFI flash drives](USB.md). A destructive confirmation must identify the exact target and pass a fresh preflight. A replica receipt concerns read-back of a directory at a specific time. Local presence cannot certify a cloud copy. The engine cannot revoke a remote writer or prove that a synchronized directory has finished downloading.
