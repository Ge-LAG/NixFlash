# Storage, external copies and safe cleanup

Start with [the image manager](IMAGES.md) and [the vault guide](VAULT.md). An image, a protection link, a signed closure archive and a snapshot each have a separate lifetime. Releasing a link never predicts what Nix will collect. Keep an independent recovery route before retiring anything.

## Decide which location can be cleaned

Use a dedicated local filesystem with reliable rename and locking. Only enable local cleanup authority while creating an empty, exclusively managed repository. Keep one writer. Never grant this authority to a directory synchronized in either direction, a shared mount, or a disk other writers can change. NixFlash cannot detect every synchronization client or split-brain network mount.

The private custody record under `~/.local/share/nixflash/storage-v1` stores the repository ID, creator location, expected snapshot IDs and manifest digests, pending transaction, queue, recent observations, replica receipts and a bounded operation log. The directory is private to the account. This is a local safety interlock. It is separate from the encrypted snapshots and is unnecessary for recovery.

After a move or reinstall, use the vault's verified reindex for reading and recovery. A newly discovered directory cannot promote itself to deletion authority. Reindexing cannot prove that a synchronized folder is up to date. Compare the repository ID and snapshot IDs with a separate record. A missing expected ID is never silently accepted. To resume managed cleanup without the original ledger, create a fresh authoritative local vault and migrate verified versions individually. Keep the earlier repository intact.

## Add a copy

1. Open a vault, refresh its destinations and add a parent directory on the desired volume. The directory must exist. NixFlash creates a distinct encrypted child repository. Choose a location outside the source repository and project.
2. Select **Copy or resume**. The first transfer initializes the destination's data. Later transfers copy missing versions. Source and replica snapshot IDs may differ. The app compares authenticated manifest digests, checks the data and reopens every retained closure.
3. Reconnect the volume and request a new read-back before relying on a previous receipt. Missing, mismatched and partial replicas require attention. If an earlier acknowledged version disappears, investigate the conflict before choosing a fresh destination. Unlinking removes the local association only.
4. Save the private recovery key on separate secure media. Recovery uses the repository ID of the actual copy. Source deletions do not propagate to replicas.

**Estimate copy** checks both inventories and counts the distinct compressed NAR file digests absent from the destination. Only missing snapshot payloads contribute. The count excludes metadata, optional sources and the effects of Restic blob sharing, so it cannot predict exact bytes on the network.

A local read-back proves what this computer could read at that time. A synchronized folder may still have queued uploads, evicted files or hidden conflicts. For cloud recovery, download a complete independent copy to a new directory, compare the expected identifiers and verify it there. The application has no Google Drive account access, remote delivery receipt or provider API. A future adapter must supply independent evidence of remote inventory and read-back before reporting a remote verification. The directory adapter always returns `verified_remote=false`.

## Interruptions

- A write interrupted before Restic publishes its candidate can leave unreferenced data. Retry the backup. A complete candidate marked as preparing stays outside the ready inventory. Refresh destinations to see its ID. On the creating host at the original location, one isolated candidate can be checked and published with explicit confirmation. This operation grants no pruning rights. NixFlash verifies the repository data, immutable manifest, references, Nix signatures and matching nonce before promotion. It rechecks the published set. No intermediate snapshot is needed.
- Unexpected entries, duplicate candidates, missing data or failed verification stop cleanup. Preserve the repository. Check the original medium and synchronization history. Recover intact versions individually to a separate location. Never resolve a conflict by deleting unknown files or locks.
- A ready snapshot can precede its local receipt if power fails. A verified reindex can add missing receipts while requiring every previously recorded manifest to remain identical.
- A transfer interrupted before a receipt is pending or incomplete. Use **Copy or resume** to compare again. A partial restore may leave verified paths already imported into Nix. Recheck and retry after correcting the cause.
- An interrupted removal records an intent before forgetting a version. Resume with its ID. If the original inventory remains, the intent is cancelled. Otherwise only the exact intended set of survivors allows further cleanup. A mismatch blocks the operation.

## Selective removal

1. Select one snapshot and preview removal. Every snapshot must be readable, authenticated and consistent with the local inventory. NixFlash checks repository data and materializes each closure. This can take substantial temporary space.
2. Review the project, profile, revision, lock digest, source file count and every store path without a retained reference. The comparison uses the path and NAR hash. A separate warning identifies the last matching source bundle for that revision in this repository. All transitive closure members are included. Logical and compressed totals are candidate payload sizes. Restic packs, other content with identical bytes, filesystem snapshots, compression and hard links make physical recovery unknown. Removing a final copy forfeits recovery from this repository.
3. Confirm the selected ID for seven days of reversible quarantine. Nothing is forgotten during the delay. Undo the selection at any time before removal. There is no timer job.
4. After the deadline, preview again and confirm the same version. The plan proof binds the repository, expected inventory, victim, candidate set and quarantine deadline. NixFlash verifies the set again under the operations lock. It forgets exactly that ID. Restic traces all retained trees and shared blobs before an actual prune. The repository-wide prune can also remove unreferenced packs from earlier interrupted writes. NixFlash never removes a pack directly.
5. The remaining repository and every surviving closure are checked again. Keep independent media until the final check succeeds.

Image retention rules only produce advice. Favorites, hardware-validated and fallback versions are excluded from recommendations. An explicit repository-level removal uses its own ID and authorization. Review its connections to pinned images before proceeding. There is no scheduled deletion, Nix store garbage collection or remote deletion.

## CLI operations

Use `nixflash lifecycle storage ACTION` with a single JSON object on standard input. Supply an absolute `repository` each time. Keys and passphrases do not belong on the command line.

| Action | Additional fields |
| --- | --- |
| `list` | None. Returns the local ledger, recent actions, destinations, pending IDs and queue |
| `add` | Existing absolute parent `folder` |
| `estimate`, `copy`, `verify` | `destination` ID |
| `detach` | `destination` and the same ID in `confirm` |
| `finish_backup` | Single preparing `snapshot` and its full ID in `confirm` |
| `plan`, `undo` | Full `snapshot` ID |
| `queue`, `purge` | `snapshot`, current `proof` returned by plan and full ID in `confirm` |
| `resume` | Pending removal ID in `confirm` |

```bash
printf '%s\n' '{"repository":"/srv/example/primary"}' | nixflash lifecycle storage list
```

Run `python3 -m unittest discover -s tests -p test_storage.py -v` for the fault simulations. The disposable CI job also exercises actual encrypted copy, interruption and removal. Only the test fixture shortens the grace period.
