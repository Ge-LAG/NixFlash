<a id="mvp-virtuel-010--preuves-et-limites"></a>

# Virtual MVP 0.1.0 — evidence and limitations

**Reference revision: branch `vibe/nixflash-mvp-a0cbf6`, December 25, 2026.** This document distinguishes results actually executed from functions that are merely implemented or unverified. It constitutes neither hardware qualification nor permission to write.

<a id="résultat-démontré"></a>

## Demonstrated result

The following workflow works on temporary files, without Nix, QEMU or a device:

1. inspection of a local Git project without evaluating the flake;
2. consent bound to the revision and the lock fingerprint;
3. build of a synthetic image explicitly marked `NOT BOOTABLE`;
4. raw export with SHA-256 manifest and independent verification;
5. inventory of virtual disks and reasoned refusal of protected targets;
6. plan bound to the image, inode, size and inventory generation;
7. bounded copy, exclusive lock, synchronization and read-back;
8. synthetic offline bundle, second confirmation bound to the machine and read-back-verified virtual installation;
9. preservation of the boot drive and control disk fingerprints.

The report produced by the CLI contains `builder=synthetic`, `simulation=true` and `reboot_observed=false`.

<a id="preuves-exécutées"></a>

## Executed evidence

| Check | Result |
| --- | --- |
| `cargo fmt --all -- --check` | Passed |
| `cargo clippy --workspace --all-targets -- -D warnings` | Passed |
| `cargo test --workspace` | 39 Rust tests passed |
| `npm run check` | Passed |
| `npm test -- --reporter=dot` | 5 React tests passed |
| `npm run build` | Vite build passed |
| `python scripts/verifier_plan.py` | Consistent plan, 26 tasks, 14 references, valid links |
| `python -m unittest discover -s tests -v` | 7 Python tests passed |
| `git diff --check` | Passed |
| `cargo run -p nixflash-cli -- demo <répertoire-temporaire>` | Export, read-back-verified copy and virtual installation passed |

The tests cover, among other things, raw and Zstandard streams, truncation, cancellation, non-overwriting, injected secrets, arguments and environment of a fake Nix executable, ambiguous outputs, two readers of the same capacity, symbolic links, a target that is too small, concurrent locking, one-byte corruption, truncation and target replacement during copying, disk reordering, machine changes and interruption after the first byte.

<a id="couverture-par-jalon"></a>

## Coverage by milestone

| Milestone | Demonstrated status | Limitation |
| --- | --- | --- |
| M0 · Feasibility | Contracts, threats, declared profiles and Pi 5/PC templates | Unlocked and unqualified templates; no Nix image built |
| M1 · Export | Complete synthetic workflow, manifest and redacted diagnostic | Nix adapter tested with a dummy executable, not with actual Nix |
| M2 · Simulation | Protections, revocable confirmation, copy and read-back on virtual files | Linux inventory implemented read-only, not qualified on the host |
| M3 · microSD card | Virtual equivalent of locking, copying and read-back | No UDisks2/polkit, initial access, touchscreen, desktop session or Pi 5 test |
| M4 · Installer drive | Synthetic bundle, double confirmation, preserved control disk and read-back-verified installation | No actual Nix closure, UEFI partitioning or QEMU boot |
| M5 · Linux candidate | Not started | No package published |

Public statuses in `.method/map.json` and the generated view `docs/TRAVAUX.md` have not been edited by hand. Since the private Method_dev 9.1.0 engine is absent, this document constitutes the factual resumption point pending reconciliation by the official tool.

<a id="architecture-livrée"></a>

## Delivered architecture

- `crates/core`: inspection, consent, Nix or synthetic build, atomic export, manifest and diagnostic based on an allowlist of fields.
- `crates/device`: inventory, eligibility, plans, confirmations, virtual files with magic header, locking, copying and read-back.
- `crates/installer`: bundle, second confirmation, exclusion of the drive and control disks, virtual installation and recovery.
- `crates/cli`: command-line adapter and `demo` workflow.
- `src-tauri/src/engine.rs`: locked local state, paths retained on the engine side and separate aliases from technical identities.
- `src-tauri/src/commands.rs`: thin Tauri commands without added security logic.
- `ui`: French/English React/TypeScript workflow, keyboard accessible, without remote fonts or network calls.

The virtual functions refuse symbolic links, non-regular files and any file without the NixFlash magic header. The frontend never supplies an arbitrary write path. No block device writer is included in this MVP.

<a id="limites-et-preuves-non-acquises"></a>

## Limitations and evidence not yet obtained

- **Actual Nix: unverified.** Nix is absent from the sandbox. Tests use a dummy executable to check arguments, environment, cancellation and outputs.
- **ARM64/x86_64 booting: unverified.** QEMU is absent. No boot outcome is inferred from a read-back-verified copy.
- **Native Tauri window: build not completed in the sandbox.** `cargo check -p nixflash-desktop --features desktop` stops in `glib-sys` because `pkg-config` and GLib are absent. The desktop engine and frontend are tested separately; no native window has been launched.
- **Physical media: no tests.** No block device has been opened for writing, no elevated process has been used and no real credential has been injected.
- **Actual offline installation: unverified.** A Nix manifest cannot declare its bundle complete without measuring its closure; only synthetic mode is accepted at this stage.
- **Raspberry Pi 5 TFT/touch and desktop environments: unverified.** The templates in `profiles/reference` are neither locked nor qualified.

<a id="reproduire"></a>

## Reproduce

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
npm ci
npm run check
npm test -- --reporter=dot
npm run build
python scripts/verifier_plan.py
python -m unittest discover -s tests -v
git diff --check
out="$(mktemp -d)"
cargo run -p nixflash-cli -- demo "$out"
```

<a id="prochaines-actions-avant-tout-essai-matériel"></a>

## Next actions before any hardware testing

1. On an authorized Linux workstation, install Nix, QEMU and the Tauri prerequisites documented by the distribution, without elevation in automated tests.
2. Review the templates, generate a real `flake.lock`, build the images, and record build, copy, read-back and boot separately.
3. Implement and measure the offline closure, UEFI partitioning and initial access without a shared secret.
4. Perform an independent destructive review on disposable machines. Only propose a physical card or drive after explicit permission from the person present.
