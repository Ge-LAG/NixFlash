# Versioned backups of Nix systems

A protected cache keeps a system in the local Nix store. A vault is an independent encrypted backup. Keep the [standalone .nfc archives](CACHES.md) you already trust. Creating or importing a vault leaves those files and their protection links in place.

## First backup

1. Inspect the intended Git project and accept the exact revision and lock. Open the cache manager and protect a system that is still available.
2. Select an empty dedicated directory for a new vault. Use a local filesystem with reliable exclusive creation, file permissions and locks. Give each replica its own directory. Keep only one writer on a repository. Reserve deletion authority for a local repository you control.
3. Save the selected protected version. Source backup is opt-in. If enabled, inspect the committed files for secrets first. Keep sensitive projects in approved storage.
4. Wait for verification to finish. Record the repository identifier and the full snapshot identifier. Save the complete `~/.config/nixflash/cache.agekey` separately on a private encrypted medium. Keep the first line and all comments. Losing the key makes the contents inaccessible.
5. Verify the snapshot and test recovery to a separate disposable store before relying on it. A mounted directory reporting a successful local copy cannot establish that a synchronization service has transferred or retained it remotely.

The encrypted store contains a signed binary cache of the selected system and all its references. The disk image, the boot medium, the full development store and the Git history are outside this backup. For a ready-to-write image keep a separate verified image and manifest.

## What is incremental

Each snapshot contains a complete logical tree. There is no chain of patches to replay. Restic splits the staged files into content-defined blobs, reuses matching content within the repository, compresses where useful and authenticates and encrypts the stored data. Identical compressed NAR files can be reused across versions. A new one-time signing identity can still change metadata. Changing a compressor can change the stored representation of an otherwise identical logical NAR.

Creation still reads and stages the full closure locally, then reads the candidate back. Plan for temporary space and time even if a small amount of new data reaches the repository. The size of an additional backup depends on actual shared blobs and metadata. No time saving is inferred.

### Storage figures

| Field | How to interpret it |
| --- | --- |
| `logical_bytes` | Sum of all NAR sizes across all selected snapshots, with repeats |
| `unique_paths` and `unique_bytes` | Store paths and NAR bytes counted once per distinct path |
| `shared_paths` and `shared_bytes` | Paths present in two or more selected snapshots, counted once each |
| `saved_bytes` | Cumulative logical bytes minus unique path bytes |
| `unique_objects` and `unique_object_bytes` | Distinct NAR content identities by NAR hash, including identical data reachable under different paths |
| `unique_compressed_bytes` and `compressed_saved_bytes` | Distinct compressed payload bytes and repeated compressed bytes by file digest, before repository encryption |
| `physical_bytes` | Sum of file lengths in the encrypted repository, including indexes, metadata and unused packs. It excludes filesystem allocation effects |
| `added_bytes` | Repository file-length growth during that backup before final tagging. Unknown for copies, older snapshots and negative changes |
| `compression_delta_bytes` | Distinct NAR bytes minus distinct encoded payload bytes, before encryption. Negative indicates expansion. Unknown when one NAR has multiple encodings or a comparable mapping cannot be established |
| `next_growth_bytes` | Median of up to nine latest recorded additions for that project and profile, rounded down, only after three usable observations. Includes initial setup effects and excludes final tag changes. It is an estimate, never a space reservation |
| `transfer_bytes` | Unknown without an observed transfer. [Preview a directory copy](STORAGE.md) to compare missing encoded payloads |
| `exclusive_bytes` | NAR volume referenced only by this snapshot within the current inventory |

For snapshots ABCD, ABCE and ABEF, six paths appear twelve times in total. A, B, C and E contribute once each to the shared volume. If each path is 10 MiB, the total is 120 MiB before deduplication and 60 MiB by distinct path. These figures do not predict reclaimable disk space. Restic may retain packs for other snapshots, and filesystem snapshots may retain deleted data.

## Recover after reinstalling

Keep the original repository intact. Open its directory and select the separately backed-up private key. The key must be owner-only, regular and free of links. First inspect the repository ID returned with the candidate key. Compare it with the ID you saved independently. Confirm that exact ID to install the key after a full repository data check. NixFlash will not overwrite a key or accept a mismatch with an existing `key-id`.

Use **Reindex** to check all encrypted data and rebuild the view from the signed snapshot trees. This operation needs no original clone or local database. An unavailable or damaged repository index requires recovery of an intact replica. Reindexing never repairs or deletes packs automatically. A new installation lacks the original local deletion authority.

1. Select the intended profile and revision. Verify its snapshot. Inspect the lock digest and NAR volume.
2. Confirm the full snapshot ID to restore. The worker verifies the selected tree again, imports the signed closure, registers a protection root and checks the installed NAR contents against the signed cache. If a trusted local project is selected, its recorded Git commit and lock must still match.
3. Without a clone, the manager records protection in a separate catalogue keyed by the snapshot project identifier. Keep its roots intact. After obtaining the original Git clone, inspect it again and register the recovered system in that clone's catalogue. Registrations are independent.
4. If a multi-user store refuses a signature, review the source identity and choose the separate one-command authorization only for your own trusted backup. The ordinary import is retried first. The conditions in the [multi-user recovery guide](CACHES.md#import-sur-une-installation-multi-utilisateur) apply.
5. If you included sources, export them to a new subdirectory of an existing destination. The recovered files are the tracked regular files of that revision, with executable permissions preserved. No Git metadata, untracked edits, ignored local files or submodules are restored. To reconstruct history and prove a particular commit, recover the original Git repository independently.

Source export refuses links, known private filenames, obvious private-key headers, individual files over 32 MiB and source trees over 256 MiB. This check cannot identify every secret in source code. Audit the selected commit before including source files.

### Migrate and export

Verify a legacy `.nfc` with its corresponding clone and key. Import it explicitly using its freshly computed file fingerprint. NixFlash rechecks the envelope, commit, lock, signature and closure and creates a new complete snapshot. The original archive is retained. The reverse export verifies a snapshot, seals the system as a standalone v1 archive, reads it back and copies only the encrypted file to the selected destination. A source tree stays separate from a v1 archive.

### Recovery boundaries

A failure before publication may leave an encrypted candidate tagged `nixflash-v1-preparing`. The normal list excludes it and counts it as interrupted. Only a verified candidate receives the `nixflash-v1` tag. The retention engine refuses to discard data when raw and published inventories disagree. If a writer terminates unexpectedly, first confirm that no writer remains. Preserve all copies and check the repository before any manual repair. No automatic unlock, rollback of repository data or global garbage collection is performed.

A previously verified snapshot can be read independently of earlier snapshots. Loss or corruption of a shared pack can affect more than one snapshot. Keep an independent verified replica and maintain a separate backup of the private key.

## Identity and trust

The encrypted store uses [restic repository format 2](https://restic.readthedocs.io/en/stable/030_preparing_a_new_repo.html) and the NixFlash v1 manifest. Each repository has its own authenticated identifier. Replicas use the source's chunking parameters and independent encryption keys. Matching complete manifests identify corresponding data when destination snapshot IDs change. The repository password is derived from the exact complete age key file with a dedicated domain prefix and passed by an anonymous memory descriptor. Restic manages its own password derivation, encryption and authentication. No raw age key is written to the repository or passed through command-line arguments.

Project identity in a new vault is independent of the clone path. By default the identifier is derived from all Git root commits reachable from the selected commit, sorted deterministically. Moving or cloning the same history preserves it. Combining unrelated histories can change it. Forks with a common ancestry can share this grouping identifier. For a separate, stable grouping, commit a regular non-executable `.nixflash-project-id` file containing exactly 64 lowercase hexadecimal digits, optionally followed by a newline. Use a new random identifier for each independent project. Shallow repositories require this explicit marker. Older path-based vault manifests remain readable. The legacy cache-v1 registration scheme continues to use the canonical clone path. A grouping identifier never authorizes code execution.

The manifest records the profile, revision, lock digest, store paths, references, NAR hashes and sizes, compression formats, compressed payload fingerprints, one-use public signing key and optional source inventory. Before extraction, NixFlash checks the bounded manifest and the [restic file listing](https://restic.readthedocs.io/en/stable/075_scripting.html) against the declared names, sizes and file types. After extraction it rehashes the materialized files and delegates signature and decompressed-content checking to [Nix store verification](https://nix.dev/manual/nix/2.18/command-ref/new-cli/nix3-store-verify). No private signing key is included. Restic's encrypted snapshot metadata may contain the local staging path and system account metadata. Keep decrypted listings and diagnostics private.

## Command-line interface

The installed CLI accepts a single JSON object on standard input. Each request includes an absolute `repository` path. The example uses a fictional path.

```bash
printf '%s\n' '{"repository":"/srv/example/nixflash-vault"}' | nixflash lifecycle vault list
```

| Action after `nixflash lifecycle vault` | Additional JSON fields |
| --- | --- |
| `init` | Optional `local_authority: true` only for a dedicated local single-writer directory |
| `list`, `stats`, `reindex` | None |
| `save` | `project`, approved `revision`, `lock_sha256`, cache entry `id`, optional `include_sources` |
| `import` | `project`, approved `revision`, `lock_sha256`, verified archive `file`, its SHA-256 as `confirm` |
| `verify` | Full `snapshot` ID |
| `restore`, `restore_admin` | Full `snapshot` ID and identical `confirm`, optional `project` |
| `export`, `sources` | `snapshot` and absolute existing `destination` directory |
| `recover_key` | Backup key `file`, then repeat with the separately checked repository ID as `confirm` |

The isolated integration suite in `tests/vault_roundtrip.py` is restricted to disposable CI stores. Use `python3 -m unittest discover -s tests -v` for fixture tests. No production key, physical medium or live project is required.
