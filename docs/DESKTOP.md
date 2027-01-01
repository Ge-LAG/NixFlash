# NixFlash desktop guide

[Installation and updates](INSTALL.md) · [Building for Raspberry Pi](PI.md) · [Build history](SUIVI.md) · [Images](IMAGES.md) · [Storage](STORAGE.md)

## Before you start

Open NixFlash from your application menu. Run it as your usual account. You can try the sample without a project, card or network. Its files cannot boot. The interface follows the system language when supported. Choose French or English explicitly in settings to override it. The theme and recent projects belong to this desktop account.

Under **Project**, choose **Try sample data** above **Local folder** and **From GitHub**. Check the synthetic demo badge, inspect the sample and approve the simulation. The profiles are examples. Go back to the first step and choose **Return to local clone** to leave the demo. Review your own revision again before building.

For your own system, [connect a GitHub branch or a local clone](PROFILES.md) with at least one declared NixFlash profile. A profile identifies an output, architecture and purpose. A lock records pinned dependencies. A revision identifies a Git commit. A closure contains a Nix store path and all the paths it references.

## Build and keep a version

1. Check **History**. A build may already be running. Following it never launches a second construction. Only builds started by a compatible NixFlash worker under the same account are visible.
2. Select **Project** and choose **Local folder** or **From GitHub**. For an existing checkout, choose the folder or enter its full path. For a new clone, provide the repository URL, optional branch and parent folder. Inspect the resolved project. Opening a recent item repeats inspection. Forget missing entries or select the new location. Removing a recent entry leaves the clone intact. Consent never carries over.
3. Examine the project identity, branch, revision, lock and prerequisite checks. Stop if the code is unfamiliar. Executing a Nix project can run build instructions and fetch data. For an update, review the proposed Git change first. The desktop accepts only a clean fast-forward from the matching origin branch. Use HTTPS with a credential helper or SSH with your system agent. Embedded web credentials, query strings and fragments are refused. It never resets your work. Review the new revision again.
4. Approve only this revision and lock, then inspect compatible profiles. Check whether you need a ready-to-boot SD image or an installer. A different target architecture requires a suitable builder. The diagnostic can report uncertainty even when a remote builder is configured.
5. Choose a separate writable export directory. Use a fresh directory for each incremental build so an older automatic root remains intact. Review the dry run. Missing counts remain unknown. Forecasts depend on the enabled caches and builder. A historical duration, when available, compares at least three successful measurements and excludes archive time.
6. Select the options you need. Incremental mode protects the system closure. The optional standalone archive requires that mode. Temporary power saving depends on the system service. Keep the computer awake. A build can continue with the desktop closed if you choose the background option.
7. Refresh history, check the result, then verify the image and its JSON file. The report omits private paths and raw logs. Keep the original JSON and SHA-256 separately. A verified image can survive a failed archive step. Check both outcomes.

## Decide what to save

| Goal | Use | Keep independently |
| --- | --- | --- |
| Faster rebuild on this computer | Incremental root or a named cache protection | Trusted project and dependencies |
| Recover one closure | [Standalone .nfc](CACHES.md) | Complete private recovery key and sources |
| Retain many closures | [Versioned vault](VAULT.md) | Key, repository and snapshot IDs, independently verified replica |
| Write identical image bytes later | [Image backup](IMAGES.md) or verified image copy with manifest | Independent digest and any required private key |
| Keep selected source files | Optional tracked source snapshot | Git history, excluded secrets, submodules and unavailable external inputs separately |

Before freeing space, review each data type separately. Pin important exports. Check the source, automatic export link, central protection, other roots and independent copies. A control that cannot establish a safe action may refuse it. A recommendation never schedules a deletion. See [cleanup and recovery](STORAGE.md).

## Recover after reinstalling

Install NixFlash, mount an intact backup, open the vault and select a separately stored backup key. Compare the repository identifier with your independent record before confirming. Reindex, choose the exact version, verify it, then restore its components. A restoration can be completed without a clone. A multi-user daemon may require a separate, one-time authorization for the verified signer. Read [the recovery guide](VAULT.md) for the controls and limitations. Reopen or import the matching image backup if you require identical bytes. To rebuild, recover and inspect the source and verify availability of the pinned inputs first. No remote Git host is assumed to exist.

## Troubleshooting

| Observation | Check first |
| --- | --- |
| No matching profile | Select the correct checkout and ask its author to verify `nixflash.toml`, the lock and committed files |
| Folder chooser unavailable | Use the full path in the project field. Verify the installed package and the desktop session |
| Update refused | Check local edits, Git identity, origin, branch ancestry and authentication. Preserve divergent work for manual review |
| Busy or stale status | Refresh history and inspect the current account and active worker. Avoid deleting locks or sending signals to recorded processes |
| Interrupted construction | Inspect again, choose an unused export directory and retry. Nix may reuse finished outputs |
| Space warning | Check the store, temporary workspace, export and backup filesystems independently. Preview any removal |
| Missing archive key | Stop writing. Locate the complete key backup. A new key cannot decrypt existing files |
| Unavailable or incomplete replica | Reconnect the original volume, resolve conflicts and verify the copy. Never prune on that basis |
| Hardware action unavailable | Keep the verified export. Check [USB prerequisites](USB.md) for a PC ISO. Raspberry Pi images require Imager. The sample and virtual installer never open a real disk |

## CLI and desktop coverage

| Operation | Desktop | Installed CLI and technical scope |
| --- | --- | --- |
| Inspect and select | Project and profiles | `inspect`, `profiles`. Folder chooser, recent items, languages and Git preview are desktop controls |
| Estimate and build | Preview, build and export | `pi --plan`, `pi`, `export`. The monitored Pi path shares the worker. Legacy one-shot commands remain separate |
| Follow and stop | History | `jobs`, `jobs ID`, `cancel ID`. Cancellation is a request to the owning worker |
| Image and report | Images, open export, verify | `verify`, `diagnostic` and `lifecycle images`. Redacted reports deliberately omit sensitive details |
| Systems and closures | Caches and version comparison | `cache` and the existing cache script share the same Python operations. Graphs are desktop views |
| Snapshots and copies | Vault and external copies | `lifecycle vault` and `lifecycle storage` use the same validated action payloads |
| [UEFI install media](USB.md) | Images → Prepare USB drive | Real removable USB support through UDisks2 after explicit confirmation. No automatic SSD installation |
| Experimental media and installer | Virtual workflow | `devices`, `plan-virtual`, `flash-virtual`, `plan-install`, `install-virtual`, `demo`. No real disk authorization |

Run `nixflash doctor` to see the same prerequisite checks as the desktop. Add `--output /absolute/path` to inspect the intended export directory without creating any files. Required tools or permissions marked as blocked need attention. An unknown ARM builder requires confirmation on the host. A successful check alone cannot guarantee that a build or export will succeed.

Run `nixflash --help` for flags. Detailed JSON contracts are in the three lifecycle guides. Operations such as external checks and backups are serialized with builds. They have their own activity records, repository evidence and receipts. Refresh the activity panel or run `printf '{}\n' | nixflash lifecycle activity list`. Only monitored builds support live cross-client attachment and cancellation. Keep the application open until an interactive backup or verification finishes.
