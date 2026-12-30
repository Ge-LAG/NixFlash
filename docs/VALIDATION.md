<a id="comment-qualifier-nixflash"></a>

# How to qualify NixFlash

**Test plan and evidence.** The results actually executed for the virtual MVP are recorded in [MVP.md](MVP.md). The hardware scenarios below remain unverified and no successful boot is inferred from a simulation. Repository consistency tests cover documents, their dependencies and the virtual engine.

<a id="règles-dessai"></a>

## Test rules

Initially, no physical medium is connected to the test environment. Use dummy data, a temporary directory, followed by disposable QEMU machines without direct access to host disks. Keep a control disk initialized with a known sequence and verify its fingerprint before and after each test.

When an operation is refused before the first write, the write counter for the target and neighboring media must be zero. After interruption during copying, the target may be incomplete. All other data should remain intact and an explicit recovery instruction should be available.

<a id="matrice-minimale"></a>

## Minimum matrix

| Case | Preparation and action | Observable result | Promises |
| --- | --- | --- | --- |
| V01 | Select an incomplete project, then a project with two profiles. Refuse evaluation. | Nothing is executed before agreement. After agreement, the targets are distinguished or the missing prerequisite is indicated. | R1, P1 |
| V02 | Disable the ARM64 builder. Then repeat on a compatible host. | The first test stops with an explanation. The second indicates the target actually built. | R1, P1 |
| V03 | Without a reader connected, export the same stream raw and then compressed. Independently verify the image. | Same length and fingerprint of the raw content. No write access to any device. | R2, P2 |
| V04 | Limit available space, truncate the stream or interrupt the build. | No incomplete image is announced as ready. The previous export remains intact. | R2, P2 |
| V05 | Simulate root on an encrypted volume, RAID, swap, active mount, source disk, system medium and read-only reader. | Each protected target is refused with a reason. Its physical parents are protected too. | R3, P3 |
| V06 | Prepare two readers of the same size. Swap the card just before opening, then reuse the same system path. | The previous agreement expires. No bytes are written. Uncertain identity leads to refusal. | R3, P3 |
| V07 | Present a target just one byte smaller than the decompressed image. Then modify the image after confirmation. | Each test is blocked before writing. | R2, R3, P3 |
| V08 | Refuse authorization, then reserve the target with a second process. | No circumvention of the refusal and no privileged graphical process. | R3, P3 |
| V09 | Inject a short write, synchronization error, disconnection and cancellation. | Bytes actually transferred are counted. A failure produces no success. The control disk remains intact. | R4, P4 |
| V10 | Invert one byte after copying and before read-back. Then repeat without alteration. | Failure detected in the first case. In the second, the exact range is verified before customization. | R4, P4 |
| V11 | Trigger an error with fake tokens, a personal path, a private address and a dummy serial number. | None of these elements appears in the shareable report. The useful cause remains readable. | R7, P7 |
| V12 | Attempt account initialization on an unknown profile, then on the reference profile. | The first case remains to be configured. The second opens a session without any credential common to all images. | R5, R7, P5 |
| V13 | On a test card only, perform the Pi 5 checks below. | One result line per variant, including observed degradation. | R5, P5 |
| V14 | Boot the installer as a virtual USB device in UEFI, without a network connection. Remove one component of the target system for a negative test. | The missing dependency is reported before touching partitions. The complete medium allows continuation. | R1, R6, P6 |
| V15 | Swap the order of two virtual disks. Refuse the second erasure, then perform an authorized test on the disposable disk. | Refusal preserves both disks. Authorized installation preserves the control disk and the drive. | R3, R6, P6 |
| V16 | Detach the drive and boot twice without a network connection. Repeat on a new virtual machine. | The installed system matches the manifest, boots and allows local access. | R6, P6 |

<a id="qualification-du-raspberry-pi-5"></a>

## Raspberry Pi 5 qualification

Use a dedicated test card and the display variants declared by the project under review. Keep a separate local record of the hardware, display modes and session settings needed to reproduce the test. In public results, describe each variant by function and report only the details needed to explain the outcome.

1. Identify the test card with the person present. Set the original card aside and verify that restoration is possible. Prohibit any automatic use of a real disk in tests.
2. Check the copy before booting. For an external display profile, record first access, network connectivity, keyboard input and reboot.
3. For a touch profile, test the supported orientations and scaling options. Check that dialog text and controls remain visible. Tap the four corners, four edge midpoints and center.
4. Test the primary session and each available fallback separately. Record pointer trails, display dropouts and any thermal warnings.
5. Where supported, start the machine both with and without the external display. Check layout restoration, touch alignment and recovery via the external display. Mark unavailable scenarios as unverified.

<a id="fiche-de-résultat-à-copier"></a>

## Result sheet to copy

| Field | Fill in |
| --- | --- |
| Test | Case identifier, date, role of the independent tester |
| Version | Program revision, lock fingerprint, target and image fingerprint |
| Environment | Simulation, virtual machine or hardware, versions and generic models |
| Observation | Reproduced steps, expected result, observed result, state of the control disk |
| Conclusion | Passed, failed, partial or unverified, with limitation and next action |
| Evidence | Reference to redacted, reproducible evidence |

Keep serial numbers, private repository names, local paths and raw export manifests out of public results. Use a disposable project and a clean session for screenshots. Record missing hardware as an unverified test.

## Desktop and backup acceptance matrix

Run the [ordinary checks](../CONTRIBUTING.md) in a disposable checkout. Workflow jobs use synthetic fixtures and ephemeral homes. Never point a destructive test at an existing store, clone, key, backup, root or device. The two integration scripts for real cache operations are restricted to disposable CI stores. Their explicit environment flags are safety guards. Do not reproduce them on a workstation.

| Desktop scenarios | Automated evidence | Separate observation required |
| --- | --- | --- |
| 1–3, 29 | Flake build, install check, desktop file validation and offline X11 window smoke | KDE menu, desktop shortcut, Wayland and single task icon |
| 4–8 | Workbench fixtures, real Git revision change, dry-run parser, localized preferences | Native picker and remote builder |
| 9–13 | React worker requests, Rust lock tests, multiple real CLI processes and interrupted workers | Reconnect a live Tauri worker in Plasma |
| 14–16 | Notification and power logic, synthetic worker and real minimal Nix builds | Actual session bus delivery, eco service and power recovery |
| 17–23 | Pairwise comparison, cache protection, signed archive and recovery tests on both store configurations | Polkit session and real-scale closure |
| 24–28 | Image pairs, altered digest, insufficient space, language flows and Imager catalogue tests | Physical verification, real scale factor and both keyboard layouts |
| 30 | Existing workspace and CLI tests, packaged dispatcher and synthetic demo | Legacy configurations outside the fixture set |

| Lifecycle scenarios | Test surface |
| --- | --- |
| 1–6 | `cache_roundtrip.py` and `vault_roundtrip.py`, three four-path closures, independent replica, middle removal and surviving versions |
| 7–9 | Missing pack, changed bytes and wrong recovery key. Refuse publication or restoration on inconsistency |
| 10–12 | Interrupted tag publication, interrupted registration after Nix import, receipt loss and interrupted pruning. Recheck state before retry |
| 13–16 | Replica conflict, new home, separate key, verified reindex, standalone export and reimport |
| 17–19 | `test_images.py` with regular files, no recursive removal, synthetic roots and preservation of foreign links |
| 20–23 | Capacity and network failure injection, offline fixtures, global and project rules, pinned history |
| 24–25 | Credential and path checks, synthetic fresh home, empty fixture closure in an isolated single-user Nix store. Multi-user signature behavior is checked separately |

The synthetic measurement below is from the initial integrated three-version CI exercise at `34f7026`. The three top-level paths differ and three dependencies are common to every version. This is separate from the ABCD, ABCE, ABEF unit fixture.

| Measure | Observed |
| --- | --- |
| Path occurrences across all versions | 12 |
| Distinct paths and NAR contents | 6 each |
| Shared paths | 3 |
| Cumulative NAR bytes | 4,032 |
| Distinct NAR bytes | 2,304 |
| Repeated NAR bytes avoided | 1,728 (42.86%) |

The tiny synthetic repository can exceed the size of the NARs because metadata and encrypted packs have overhead. The percentage is a logical measurement. No physical saving or production performance is inferred. See [the formulas](VAULT.md) and [cleanup semantics](STORAGE.md).

### Independent recovery drill

Use only a throwaway host. Install the package without its source checkout on the runtime path, launch without a network, then select an independently retrieved repository. Restore the separately held test key after checking the ID. Reindex, verify each desired snapshot, restore one version without a clone, check the installed closure and new protection, and compare the stored image digest independently. Repeat with a missing object and an incorrect key. Confirm the original backup remains intact. Separately test a relocated clone with the same revision and lock. Record the platform, exact commit, test fixtures, unavailable evidence and any authorization prompts.
