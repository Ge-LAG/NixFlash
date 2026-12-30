<a id="revue-du-parcours-raspberry-pi-5--26-décembre-2026"></a>

# Raspberry Pi 5 workflow review — December 26, 2026

Review starting point: PR no. 1 at revision `968a058`. The results of the [first MVP](MVP.md) concern simulation. The [Raspberry Pi procedure](PI.md) documents building from a local clone.

| Finding | Fix | Associated check |
| --- | --- | --- |
| Ignored local files could enter the build source. | Extract objects from the approved commit, check the lock, profile and clone cleanliness before and after the build. Refuse local Git filters, links and submodules. | Git tests with ignored files, hidden changes and revision changes. |
| The usual NixOS output contains an `sd-image` directory. | Read Nix's JSON response, select a single output, refuse ambiguities and check the extension. | Tests with simulated outputs and an offline flake importing a versioned module. |
| A large log could block the builder. | Concurrent reading of outputs, bounded size and filtered diagnostics. | Build and cancellation tests. |
| The interface confused examples with local projects. | Asynchronous native workflow, consent reset, build icon and local IPC permission. | React tests and Tauri compilation check with embedded interface. |
| An image and its manifest could be replaced together after export. | Compare with the session's initial manifest and perform SHA-256 read-back before creating the catalogue. | Tests replacing the image, the manifest and the pair. |
| Inventory could classify a physical disk as eligible for a virtual engine. | Refuse all physical devices in the internal plan and multiply linked virtual targets on Unix. | Refusal tests on files and simulated machines. |
| No workflow to a real microSD card. | The optional handoff opens the local catalogue in Imager after user action. The catalogue contains only one ARM64 Nix image and no write target. | Catalogue tests on dummy bytes. The Imager interface and real card remain to be qualified. |

<a id="périmètre-des-preuves"></a>

## Scope of the evidence

- `verify` checks the current history for secrets and the index for ignored files. [Local publication checks](../CONTRIBUTING.md#check-for-private-data-before-publishing) describe the same Gitleaks rules and disposable test cases. The job also checks Clippy warnings, Rust tests, typing, React tests, frontend build and roadmap consistency.
- `linux` checks Tauri code with Linux libraries and then runs a minimal local Nix derivation on a disposable machine. This derivation reads a module and produces a non-bootable file with no remote dependency. The Nix configuration for this test is reserved for that disposable machine.
- The handoff's partitioning checks cover an MBR table with a FAT partition followed by a Linux partition. They certify neither firmware nor Pi booting. Other layouts remain exportable.
- The fingerprint protects consistency between the build and handoff to Imager. The external software then opens the file by path. Keep it in a private folder and avoid modifications during copying. The handoff replaces neither Imager's verification nor an independent backup.
- Full hardware validation requires building the real ARM64 target, testing Imager with the catalogue, reading back the medium, then booting and testing both sessions.

## Desktop and lifecycle follow-up · December 30, 2026

The baseline reviewed was `d1afcd49daaab47df61cf7366091ac14e37f09ea`. It already contained a real Nix export path, a separate cache and archive implementation, typed virtual media workflows and a Pi handoff. The development launcher, process-local frontend state and path-based lookup limited reuse across sessions. A full closure archive had no mechanism to share objects with other standalone archives. The changes preserve the existing crate boundaries and archive reader. The public plan generator and method state are left intact.

### Review findings and actions

| Area | Finding and remedy | Evidence or open boundary |
| --- | --- | --- |
| IPC and cancellation | A window could lose its build state. Use an owned worker, per-account lock, random ID and atomic records. Validate the worker lease before archiving | Rust job tests and independent CLI processes. Terminal lifetime and system shutdown remain relevant |
| Source change | Selecting, reopening and updating a project must invalidate previous permission. Bind a desktop fast-forward to the reviewed target and recheck revision and lock | Rust Git fixtures, React project tests. Live authenticated origins are outside the test environment |
| Data exposure | Never send raw build logs, source paths or credentials in a report. Stage only declared cache data and explicitly selected committed source files. Reject known private file patterns | Synthetic report, secret marker, oversized metadata, linked file and credential tests. Manual source review remains necessary |
| Archive restore | A missing key must not be silently replaced. Verify the complete key and signed closure. One-time administrative import requires separate explicit approval | Archive and vault round trips, refusal tests. Native polkit dialog remains unqualified |
| Repository | Empty auxiliary cache directories caused a valid Nix snapshot to fail closed. Strip empty staging directories before backup and validate all declared regular files on read-back | Real Restic and Nix tests, including wrong key, corruption and missing data |
| External receipt | A previous successful read-back or a local sync folder could be mistaken for a fresh remote check. Only the requested copy can show a current local result | Replica consistency tests. Provider-level verification remains unavailable |
| Cleanup | Forgetting a snapshot and saving the receipt are separate writes. Record intent first. Check the exact survivors before resuming the prune | Simulated failure on both sides of the receipt, interrupted publication, real three-version removal |
| Image and roots | An export may contain a live root. Transfer protection first and bind each subsequent action to a fresh preview. Never recursively delete an export | Synthetic roots, actual regular files, real age and Zstandard. Hardware and real root transfer require separate checks |

Reviewers examined the image, cache and desktop boundaries outside their own implementation areas. Integration checks also found and corrected a project field mismatch in backup requests, a stale replica status and a test fixture that tried to modify a read-only Restic pack. This is an engineering cross-review, without external certification.

### Public backlog

| Issue | Branch implementation | Qualification still relevant |
| --- | --- | --- |
| #2 | KDialog folder picker, preserved manual input, explicit inspection and cancellation | Keyboard and native portal behavior on Plasma |
| #3 | Recent canonical folders, fresh checks, moved entries and history removal | Reopen after profile migration |
| #4 | Regional system locale, English fallback and saved manual override | Visual review of regional formatting |
| #5 | Per-project union of paths, exclusive sizes, archive bytes and accessible tabular equivalents | Large, unavailable and encrypted external volumes |
| #6 | Two-version set difference plus separate Nix preview of system and image | Network and builder variability |
| #7 | Saved systems first, expandable lookup and guided empty state | Short window keyboard order in both languages |

### Historical tasks

These assessments describe available evidence. They do not change the official task tracker or waive any approval gate.

| Task | Assessment |
| --- | --- |
| T-001 | Partial. Synthetic fixtures and a minimal real Nix derivation. Two representative bootable reference images remain to qualify |
| T-002–T-003 | Inventory and safety decisions implemented for virtual targets. Recheck real device identity and novice comprehension |
| T-004–T-006 | Local inspection, trust warning, revision-scoped permission and declared profiles implemented. No security proof for arbitrary Nix inputs |
| T-007–T-010 | Private worker, exported pair, verification, redacted diagnostic and device-free exercises implemented |
| T-011–T-014 | Virtual protections, plan, invalidation and bounded copy/read-back implemented. Real drive claims remain excluded |
| T-015 | Disposable CI stores and virtual files exercised. A complete isolated graphical VM installation remains outstanding |
| T-016–T-017 | Physical writer and exclusive device authorization deferred. Separate Imager handoff for compatible exports. No built-in physical write |
| T-018–T-020 | First-access policy, human destructive-flow review and physical Pi qualification remain open |
| T-021–T-025 | Offline PC prerequisites and virtual tests exist. Bootable UEFI installer and two complete network-free VM installations remain unqualified |
| T-026 | Locked native Linux package, entry, icon and smoke workflow added. Plasma, ARM64 host, Wayland and distribution sign-off remain open |

The earlier development script remains available to contributors. It is superseded as the normal launch path. None of the physical safety gates has become obsolete.
