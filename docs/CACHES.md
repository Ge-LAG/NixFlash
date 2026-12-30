<a id="retrouver-protéger-et-restaurer-un-système-nix"></a>

# Retrieve, protect and restore a Nix system

After building a first image, keep the `.img` file and its associated `.json` manifest together. Also retain the Git repository, its history and `flake.lock`. To find reusable components, work on the machine that built the image, using the same account. Wait until protection has been verified before garbage-collecting the store.

<a id="depuis-le-bureau"></a>

## From the desktop

After you [install NixFlash](INSTALL.md), start **NixFlash** from the applications menu or run `nixflash` as your regular user. The web demonstration stays isolated from the store. Developers working from a checkout can still use `bash scripts/desktop.sh`.

1. Enter the absolute path of the system's Git clone. Inspect the clean project, then verify and accept the revision. Open **Project caches** (Caches du projet).
2. **Systems** (Systèmes) shows saved versions first. For an empty project the lookup is already open. Otherwise expand **Find a previous build** (Retrouver une compilation). Choose **Export manifest** (Manifeste d’un export) for an earlier image. Enter the absolute path of the JSON file next to the image, then select **Read manifest** (Lire le manifeste). Compare the profile, revision and lock with the expected sources. This step verifies metadata consistency with Git. It does not read the image bytes and does not guarantee that the code is trustworthy.
3. For a known and approved revision, authorize its evaluation. The **Current profile** (Profil actuel) option can also verify the current commit directly. NixFlash evaluates the system offline, without switching branches or launching the image build.
4. If the system is present, check its path, volume and number of components. Choose **Protect this system** (Protéger ce système), confirm and refresh. The row should indicate **Protected** (Protégé). NixFlash verifies that Nix recognizes its link as a garbage-collection root.
5. Select **Create an archive** (Créer une archive) on a protected row. The optional folder picker adds a second copy, for example to an external drive or a synchronized folder. A local archive is always created first. Only the encrypted `.nfc` goes to the selected destination. Allow compression, encryption and read-back to finish. **Immediately back up the complete key separately.**
6. Under **Archives**, select an archive or paste the absolute path of an external local copy. Select **Verify archive** (Vérifier l’archive) before confirming **Restore system** (Restaurer le système). Restoration checks the fingerprint again, imports missing components if necessary, compares the inventory and reinstates protection. It changes neither the active system nor the SD card.

The archive list shows the encrypted file size and, where the system size is known, the ratio of encrypted bytes to logical NAR bytes. A smaller percentage means a smaller file relative to the closure. It includes metadata, encryption and signatures. Failure of an additional copy preserves the verified local archive. Treat a partial external file as unusable and retry to a new name. The manager never replaces an existing backup.

The activity panel reports the current stage and, where available, a count of files or bytes processed within that stage. Nix compression and imports can take time without reporting a count. Keep the manager open until it reports the outcome. Refresh the catalogue after any interruption. Never assume that closing an interrupted window released a root or completed an archive.

<a id="lire-les-mesures"></a>

### Understanding the measurements

| Display | Interpretation |
| --- | --- |
| Logical volume | Sum of NAR sizes of paths present, counting each path only once in the project |
| Shared per entry | Portion of this entry's volume also referenced by another available entry for this clone |
| Shared for the project | Sum of NAR bytes for paths referenced by at least two available entries, counting each path once |
| Exclusive | NAR bytes belonging to only one available entry in this project |
| Free space | Available space on the filesystem of `/nix/store` |
| Archive size | Actual size of the encrypted file, distinct from the logical volume |
| Present without manager protection | Another Nix root may still retain the system |
| Absent | The system path is missing. Some dependencies may remain |

Nix keeps its objects in a shared store. The catalogue is indexed by the clone's canonical path. Moving a clone or selecting another one opens a separate catalogue. Figures cover the registered versions. They do not predict the space gained after garbage collection, particularly with Btrfs, hard links, other profiles and other projects. Two self-contained archives can contain the same components.

**Storage** (Stockage) shows a chart and a keyboard-scrollable table. For each distinct path, the worker checks that all measurements agree on its NAR size. A project with 4 GiB shared by three versions plus exclusive sizes of 1, 2 and 3 GiB occupies 10 GiB of logical NAR volume. If only two versions share another path, it contributes to the same shared segment. An unavailable version contributes no observation. Its size remains unknown. Timeline bars show today's measurements in catalogue registration order, using the entry file modification time as the registration date. They do not reconstruct past disk usage.

**Compare** (Comparer) takes a baseline A and a target B of the same profile. Both must still be measurable. Commit and lock digests identify the versions. A changed lock is highlighted. The comparison calculates the following sets from fresh inventory, independently of any third version.

| Indicator | Definition |
| --- | --- |
| Common | Paths in both A and B |
| Added | Paths in B absent from A |
| Removed | Paths in A absent from B |
| Logical difference | NAR bytes in B minus NAR bytes in A |
| Reusable volume | NAR bytes common to A and B, also shown as a percentage of all NAR bytes in B |
| Shared path count ratio | 100 × common path count divided by path count in B |

A zero denominator yields an unknown percentage. Neither ratio estimates build time saved, transfer size or physical space reclaimed. Expand a group to review its paths. To assess a future revision, use the separate [build preview](PI.md#reconstruction) after reviewing and accepting its sources.

The latest local encrypted archive size comes from the catalogue. Image size and elapsed time come from the most recent matching successful export in local job history, keyed by canonical clone, profile, revision and lock. An image may have moved after export. Free space for its filesystem is shown only when the file is still available at the recorded location with the expected size. This check is separate from verifying its SHA-256. Older exports without a matching job leave these figures unknown.

**Removing protection** (Retirer la protection) requires entering the first eight characters of the cache identifier. Only the link created by the manager disappears. Roots from [incremental](PI.md#reconstruction) exports, NixOS generations and protection for other projects remain independent. This action starts no garbage collection, removes no archive and does not delete the image. A version still present can be protected again.

<a id="ce-qui-est-conservé"></a>

## What is retained

The `pi5` profile must correspond to the system actually used for the image and expose `nixosConfigurations.pi5.config.system.build.toplevel`. The manager retains this output and every path it references, also called the system closure. Programs needed only for building, flake inputs, temporary files and the disk image itself are not systematically included.

For the next version, retain the lock as long as dependencies do not need to change. Use [planning and incremental building](PI.md#reconstruction). Nix reuses compatible outputs and can rebuild modified parts, reassemble and recompress a new image. A cache archive replaces neither a backup of the code nor a backup of the ready-to-flash image.

- **Commit not found** — retrieve the project's Git history from its usual source. A shallow clone may not include the sought version.
- **Evaluation impossible** — check the profile declaration, lock and local availability of the flake inputs. An evaluation error does not establish that the system is absent.
- **System absent after evaluation** — check the profile and old commit, then look for an archive. Without an archive, retain the image and remaining paths. Examine the plan before rebuilding. The manager does not attempt to infer the cache from the raw image.
- **Protection unavailable** — check space, permissions and access to the Nix daemon. Do not move the manager's links. No personal folder should be added to the system repository.

<a id="archives-et-clé"></a>

## Archives and key

Catalogues, links and local archives are stored under `~/.local/share/nixflash/cache-v1/`. Each `.nfc` archive contains a Nix binary cache compressed with zstd, its signatures, the inventory and file fingerprints. NixFlash encrypts the contents with age and authenticates the envelope. It publishes neither archives nor keys. Allow space for the intermediate cache, the verified private copy and components to be reimported. Among its checks, creation verifies availability of twice the logical volume plus a margin.

**Retain the complete file `~/.config/nixflash/cache.agekey`, including the first line and comments.** This private key, shared across the account's projects, is created during the first archive. Back it up on a separate encrypted medium. To use remote storage, copy only the desired `.nfc` files, then verify a retrieved copy before removing protection. Keep the key outside the synchronized folder, Git and messages. Losing it renders archives unusable.

On another workstation, retrieve the clone with the original commit and restore the key to its location before the first archive operation. The key directory must be private (0700), the file must belong to the account (0600), and it must not be a symbolic link. Avoid overwriting an existing key. If the local identity differs, use a separate dedicated account. Verify and then restore from the external path. Only use archives from trusted sources.

### Recover a missing private key

In **Archives**, check the key status. Choose your own separately saved key with the native file chooser. It must be a regular file owned by you and accessible only to you, without symbolic links or hard links. Select **Check backup key**. The worker checks the age identity and compares the complete file with the local `key-id`. On a new account without a marker, also select one of your trusted archives. The worker uses a temporary private key copy to authenticate, decrypt and verify it against the project before allowing installation. This can take as long as a full verification.

Review the paths and confirm **Restore my key**. The worker rechecks the proof and exclusively publishes the key. It never replaces an existing key. Changing the selection invalidates the check. A mismatched marker or damaged backup requires another backup. Avoid starting a new key store while trying to recover the existing one.

<a id="commandes-équivalentes"></a>

## Equivalent commands

The installed command is `nixflash cache ACTION --project ABSOLUTE_CLONE` and accepts the same arguments as `bash scripts/cache.sh`. The development launcher uses Python 3.11 or newer and age for archives. If they are missing, it requests them from the host's nixpkgs registry, which may require a download. Do not use sudo for NixFlash. The clone and files must be specified using absolute paths. Each operation produces JSON. Run the commands separately and stop at the first error.

<a id="identifier-une-ancienne-version"></a>

### Identify an older version

```bash
PI="$HOME/DEV/mon-pi"
nixflash_cache() { bash scripts/cache.sh "$1" --project "$PI" "${@:2}"; }
nixflash_cache list
read -r -p "Chemin absolu du manifeste JSON de l’image : " MANIFESTE
nixflash_cache inspect_manifest --manifest "$MANIFESTE"
```

Compare `origin.revision`, `origin.profile` and `origin.lock_sha256` with the expected project. After establishing trust in the revision, copy `origin.fingerprint`. This fingerprint identifies the JSON file.

```bash
read -r -p "Empreinte complète du manifeste : " EMPREINTE
nixflash_cache probe --manifest "$MANIFESTE" --confirm "$EMPREINTE"
```

If `probe.present` is `true` and the path matches, register protection and read back the result.

```bash
nixflash_cache protect --manifest "$MANIFESTE" --confirm "$EMPREINTE"
nixflash_cache list
```

With an already known, checked revision, the other method is to run `nixflash_cache probe --profile pi5 --revision "$REV"` followed by `nixflash_cache protect --profile pi5 --revision "$REV"`, with the complete Git SHA in `REV`. Without `--revision`, NixFlash uses the clone's latest commit. Uncommitted changes are not evaluated.

Compare two full identifiers from `entries[].id` with `nixflash_cache compare --id "$BASELINE" --target "$TARGET"`. The JSON includes paths and counts for each set. Keep this output local.

<a id="sauvegarder-et-vérifier"></a>

### Back up and verify

```bash
read -r -p "Identifiant complet de la version protégée (entries[].id) : " ID
nixflash_cache archive --id "$ID"
```

Use `--destination "$FOLDER"` on the archive command for an additional copy. Check `copied` or `copy_failed` separately from `created`. Back up the key separately. Use the file indicated by `created` or the file from a retrieved copy.

```bash
read -r -p "Chemin absolu de l’archive .nfc : " ARCHIVE
nixflash_cache verify --file "$ARCHIVE"
```

To recover a backup key first, use `nixflash_cache check_key --file "$BACKUP" --target "$ARCHIVE"` and copy the returned `key_proof` into `KEY_PROOF`. Repeat the input paths with `nixflash_cache restore_key --file "$BACKUP" --target "$ARCHIVE" --confirm "$KEY_PROOF"`. The archive is required only when no local marker exists. Keep the proof private.

<a id="restaurer-après-vérification"></a>

### Restore after verification

Check the profile and commit in `verified`, then copy the complete value of the `fingerprint` field from archive verification.

```bash
read -r -p "Empreinte de l’archive vérifiée : " PREUVE
nixflash_cache restore --file "$ARCHIVE" --confirm "$PREUVE"
```

<a id="import-sur-une-installation-multi-utilisateur"></a>

### Import on a multi-user installation

First use ordinary **Restore system**. If Nix reports a signature refusal, **Authorize this import only** becomes available. Only proceed for an archive you created and trust. This decision authorizes importing software with the archive's signing identity. Recheck the archive path, SHA-256 and Git revision before accepting the separate confirmation.

The equivalent CLI action is `nixflash_cache restore_admin --file "$ARCHIVE" --confirm "$PREUVE"`. It authenticates and verifies the archive again and first retries the ordinary import. Only another signature refusal can reach the system authorization prompt. The system must provide an active graphical polkit agent, a system `pkexec` and an administrator-controlled Nix binary. Only a fixed offline `nix copy` runs under that authorization with required signatures, the temporary public key, the verified private cache directory and the exact store output. The desktop and archive worker stay unprivileged. No key is installed permanently. The worker checks the resulting closure and restores protection as the regular user. If the prompt is cancelled, inspect the catalogue before another attempt. The graphical system prompt still needs qualification with the host's polkit policy.

For a manual fallback on a workstation you administer, prepare a temporary decrypted local copy from an archive that you produced and verified yourself.

```bash
nixflash_cache unpack --file "$ARCHIVE" --confirm "$PREUVE"
```

Check the three returned values. `cache_uri` must be a local `file://` URI for your private `verified-…` folder, `signing_key` the **public** key of this archive beginning with `nixflash-`, and `path` the Nix path of the expected system. Never enter the private age key. If you administer this workstation and accept these components, the authorization below applies solely to the copy command.

```bash
read -r -p "cache_uri : " URI
read -r -p "signing_key : " PUB
read -r -p "path : " SYSTEME
if [[ "$URI" == file:///*/verified-* && "$PUB" == nixflash-*:* && "$SYSTEME" == /nix/store/* ]]; then
  sudo nix --extra-experimental-features 'nix-command flakes' --offline \
    --extra-trusted-public-keys "$PUB" copy --from "$URI" "$SYSTEME"
fi
```

After a successful copy, rerun `nixflash_cache restore --file "$ARCHIVE" --confirm "$PREUVE"` as an ordinary user. NixFlash checks the inventory and protects the system already present. Confirm the status with `nixflash_cache list`. Then delete only the decrypted `verified-…` directory indicated by this operation. It remains on disk as long as you retain it.

<a id="gérer-une-protection-existante"></a>

### Manage an existing protection

For a version identified by its complete `ID`, `nixflash_cache pin --id "$ID"` reactivates protection if the system is still present. To remove only this link after checking the backup, use `nixflash_cache release --id "$ID" --confirm "$PREFIXE"` with the first eight characters copied into `PREFIXE`. There is no automatic deactivation.
