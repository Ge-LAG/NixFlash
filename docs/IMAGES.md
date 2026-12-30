# Images and storage recovery

An image backup restores the original byte stream. A Nix closure can help **rebuild** an image and the resulting bytes may differ. The image catalogue keeps these results separate.

## Choose a recovery path

| Available evidence | What it allows |
| --- | --- |
| A raw `.img` or `.iso` and the matching version 1 JSON manifest | Register the pair and compare the entire image against its recorded SHA-256. A match proves consistency only. |
| A compressed `.img.zst` or `.iso.zst` created here | Recreate the original file at its stored path, verify its size and digest, and retain the compressed file. |
| An authenticated `.nfi` and the matching key | Restore exact image and manifest bytes into a fresh private subfolder, even without the Git clone. |
| A protected Nix system, `.nfc` archive or store snapshot | Potentially reuse components when rebuilding. None proves the original image is recoverable. |
| A matching Git commit and lock | Investigate a rebuild. A local commit does not guarantee that inputs, builders or network access are available. |

## Prepare PC media

Registering an ISO preserves an entry in the image inventory. To write it, use **Open for verification and preparation** or **Open export**. The [USB writer](USB.md) requires a verified hybrid NixOS PC export and its matching manifest. An arbitrary ISO, a compressed file or a synthetic export cannot authorize a write.

## Register and check an image

Use the project catalogue for a known clone or the detached catalogue for an image with no clone. Existing successful jobs can be discovered without reading multi-gigabyte files. Select **Register** to read the bytes. A JSON choice must resolve unambiguously to one sibling image with the same stem. Selecting a file with a different manifest never silently replaces the previous entry. To locate a moved pair, register the new path. Automatic relinking requires one missing entry and byte-identical metadata.

Paths, checksums and hardware notes stay local. The project directory must be absolute and canonical. Files must be regular, owned by this account and without symlinks or extra hard links. For writes, use an account-owned folder without group or public write access. The catalogue under `~/.local/share/nixflash/images-v1` retains a private copy of the exact sidecar. A label change affects this catalogue only. Selecting hardware validation records a user observation. Neither a digest nor closing Raspberry Pi Imager sets this flag.

The presence check uses file identity and stat information. A missing file keeps its previous verification history. A changed file requires a new verification. A check that returns `invalid` is a failure, even though the catalogue was updated successfully. Treat any backup path as a candidate until it has been authenticated again. Never choose an image as a physical write destination.

## Copies, compression and encrypted recovery

- Copy writes to a new subfolder and re-reads the bytes. The original remains in place.
- Compression writes a separate Zstandard file, decompresses it into a digest calculation, and checks the raw size and SHA-256. It never removes the original.
- Backup requires the existing, valid [NixFlash cache key and key-id](CACHES.md). Keep a private copy of the **entire** `cache.agekey` file separately. A conventional age identity without its NixFlash authentication line is insufficient. New installations can create their first key through a protected cache archive. A backup never sends the key to the destination.
- Select an external or synchronized directory to place a single encrypted `.nfi` there. Synchronization is controlled by the directory provider. The file name is random. The backup embeds image bytes, exact JSON, suffix, date, label and user flags. The catalogue's local file paths are excluded. Metadata in the original manifest remains part of the encrypted payload.
- Backup reserves temporary local headroom of approximately three raw images for compression, encryption and independent read-back. Restoration needs room for two encrypted-file equivalents locally and the full raw image at the destination. Space checks are conservative and cannot reserve space against other writers.
- To recover on a new account without a clone, choose the detached catalogue. If the private key is absent, select the saved key (owner-only permissions) and an independently trusted `.nfi`. Check the key, then confirm installation. The entire backup must authenticate and decode, and any pre-existing `key-id` must match. Recovery verifies again and never replaces an existing identity. Restore the image to a separate directory and verify it before any handoff. Restoration does not recreate a Git repository or Nix cache.

The `NIXFLASH-IMAGE-1` envelope stores its ASCII magic line, a 32-byte HMAC-SHA-256 of that line followed by the age ciphertext, then the ciphertext. The age plaintext consists of a four-byte big-endian metadata length, bounded JSON containing the base64 sidecar and attributes, and the Zstandard stream. The reader authenticates a private copy before decoding, bounds the raw stream by the declared length and compares its digest with the manifest. The same key material is used as for `.nfc` with a separate magic prefix. The archive formats remain independent.

## Protection and cleanup

The catalogue distinguishes the export's `gc-<profile>/system` link from the central catalogue root and other Nix roots observed for the same store path. It leaves unsupported or unproven ownership unknown. External roots may include temporary roots. Their count can change. They cannot be removed here.

1. For a registered, trusted export from this clone, preview the transfer. Review the project, profile, Git revision, lock and both paths. The preview does not evaluate the flake.
2. Approve the revision explicitly to apply the transfer. NixFlash resolves the committed system target offline and requires it to match the existing root. It creates and verifies the central protection while retaining the export link.
3. Preview **Release export protection** separately. Confirm only after checking the central protection. The application rechecks both roots and removes only the export link. This action neither deletes Nix paths nor runs garbage collection.
4. To remove an image or its compressed sibling, preview just that file and inspect recovery options. The other file, catalogue, manifest, backups and cache protections survive. If no exact copy remains, rebuilding may be the only option.
5. Folder removal only accepts a private `nixflash-XXXXXX` export directory after independent image and root removal. Its sole remaining file must be the unchanged manifest. An empty known GC subdirectory is allowed. Unrelated files, other entries, links or unknown contents block removal. The manifest bytes remain in local history. No tree is recursively erased.

Each preview returns exact paths, logical file bytes, a specific confirmation phrase and a private proof valid for 15 minutes. Apply requires that phrase and proof. It regenerates the plan with current file identities, relevant root observations, project, policy and entry data. A change requires another preview. Keep the application and CLI on the same account. The worker shares the build lease and takes the cache lock for every request.

## Retention and metrics

Global settings apply unless a project stores its own complete policy. Resetting that override restores inheritance. Each class (raw images, compressed copies, cache protection, archives, snapshots) has a separate rule. The default keeps everything. Other choices retain the most recent N for each profile, N per UTC calendar week, month or year, or items newer than N days. Counts range from 1 to 36,500. Flags for favorite, fallback and observed hardware validation suppress cleanup recommendations. The free-space threshold is in bytes on the catalogue filesystem. Zero disables the warning.

**Recommendations never delete anything.** Cache, archive and snapshot suggestions are review-only. A snapshot reference shows the last observed matching profile, Git commit and lock digest at save, import or verified reindex. It requires a fresh repository check before use. Different exports of the same version can have different bytes. A store snapshot with no demonstrated association remains unknown and produces no removal suggestion. Image dates come from the original modification time or the restored record. The summary distinguishes observed raw and compressed bytes, encrypted closure archive sizes and logical NAR sizes. Shared store paths are counted once. Missing or unreadable cache entries can make these measurements partial. Orphan and staging counts refer to the managed cache directory only. They are review hints, never authorization to delete. Logical size does not predict physical space reclaimed on Btrfs, shared extents, snapshots or garbage collection.

## Worker contract and validation

The desktop and CLI lifecycle dispatcher supply `area=images`. Use `action=projects` to find project paths. An empty `project` selects detached history. For one project use `list`, `register` with `file`, `verify` or `update` with an entry `id`, `copy`, `compress`, `decompress`, `backup` or `restore`. A restore takes `file` and `destination`. `check_key` and `restore_key` take a key `file` and image backup `target`. Installation also requires the returned `key_proof` as `confirm`. Policies use `policy` and `policy_reset`.

For `remove_raw`, `remove_compressed`, `remove_folder`, `transfer` or `release_export`, submit `action=preview` with the operation and entry ID. Send `action=apply` with that same ID and operation plus the returned `token` and independently confirmed `confirm` phrase. Transfer additionally requires `accepted=true`, `revision` and `lock_sha256` from the approved version. Never persist these approvals for a future action.

Run `python3 -m unittest discover -s tests -p test_images.py -v` with Python 3.11 or newer. The fixtures use fresh temporary homes. Root queries and transfers are simulated. With age and Zstandard installed, tests exercise the actual local codecs with dummy material. No result from those tests qualifies a hardware write, a real Nix root transfer or a production backup.

## Retire one local component archive

When a registered image has a matching managed `.nfc`, select that archive and a separate existing backup file outside the project and NixFlash data directory. Preview the operation. NixFlash authenticates the managed file, compares the full digest of the alternate file and binds the plan to both identities and the catalogue entry. It rechecks both files when you confirm. A changed, linked or missing copy prevents removal. This is a local read-back only. A second file on the same device still shares its failure risks.

Use `nixflash lifecycle images archive_preview` with `project`, image `id`, managed archive `file` and alternate `copy`. Inspect the returned plan. To remove the selected local archive only, use `archive_retire` with the same fields, `token` and `confirm`. The plan expires after 15 minutes. The alternate archive, image, manifest, repository snapshots and protections remain untouched.
