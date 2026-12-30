<a id="plan-de-développement-de-nixflash"></a>

# NixFlash development roadmap

**Proposed sequencing decision** — prove that the image is correct before opening a medium. The first real-world case targets a Raspberry Pi 5 from a Linux workstation. The PC installation workflow reuses media preparation and adds a second erasure decision on the target machine.

[Vision](Vision.md) · [Detailed work list](docs/TRAVAUX.md) · [Test scenarios](docs/VALIDATION.md)

Version numbers designate objectives. The [desktop and lifecycle review](docs/AUDIT.md) records current code and tests separately from milestone sign-off. The [desktop package](docs/INSTALL.md) is available for qualification. No release date is committed. Advancement criteria apply separately to each architecture and each tested profile.

| Milestone | What can be demonstrated at the end | Advancement condition |
| --- | --- | --- |
| [M0 · Feasibility](docs/TRAVAUX.md#m0) | Two public Nix outputs, a mockup, a risk inventory | The ARM64 build is documented and blockers are reproducible. Subsequent tests require at least one built image. |
| [M1 · 0.1 · Export](docs/TRAVAUX.md#m1) | Profile selection, raw image, manifest and redacted report | Another tester exports without a reader, verifies the file and reproduces an error without altering the source. |
| [M2 · 0.2 · Simulation](docs/TRAVAUX.md#m2) | Read-only inventory and copy to dummy media | All planned refusal cases block writing. Altering one byte is detected. |
| [M3 · 0.3 · microSD card](docs/TRAVAUX.md#m3) | Verified write, initial access and boot on Pi 5 | Independent review precedes the test on a dedicated card. Display, touch and reboot results are published separately. |
| [M4 · 0.4 · Installer drive](docs/TRAVAUX.md#m4) | Offline x86_64 UEFI installation from a virtual drive | Two blank virtual machines reboot without the drive; their control disk remains identical. The physical PC remains to be qualified. |
| [M5 · Linux candidate](docs/TRAVAUX.md#m5) | Test package, recovery guide, list of actually measured compatibility | A fresh installation reproduces the diagnostic. License, scope and publication require an explicit decision. |

<a id="première-itération"></a>

## First iteration

Four tasks can begin in parallel, without accessing a physical disk.

1. **Build control images.** Start with a minimal, locked public example, with a touch-enabled Pi 5 profile and an HDMI-only profile. Provide commands, versions, outputs and differences between native builds and emulation. Do not depend on any personal repository.
2. **Map refusal cases.** Draw the path between the source file and its physical disks. Produce fictional machine inventories with RAID, encrypted volumes and two similar readers.
3. **Test the choice of medium with users.** Present two distinct intentions: “use this card in the machine” and “install onto another disk.” Record which destination testers believe will have its data erased.
4. **Define the boundaries of trust.** List what the software can infer before any Nix evaluation, what access is needed afterwards, and which elements must be excluded from reports.

The mockup and the trust study unblock the first selector. The inventory and build tests then feed two independent development branches. The [work map](docs/TRAVAUX.md) contains the exact dependencies.

<a id="choix-proposés-pour-le-premier-périmètre"></a>

## Proposed choices for the initial scope

| Choice | Why start this way | What would lead to revisiting the choice |
| --- | --- | --- |
| Linux, desktop interface and local command | Test the same diagnostic in interactive use and automation | The prototype requires administrator privileges for the window or makes refusals difficult to understand. |
| Clean local Git project with `flake.lock` and explicit image target | Identify the exact source and preserve the lock | A conventional configuration can be imported into an isolated copy using explicit, reversible choices. |
| Raspberry Pi 5 ARM64 followed by x86_64 UEFI PC | Independently verify direct boot and installation onto a disk | Drivers or boot fail on a variant. Compatibility should then be limited to the demonstrated profile. |
| Dedicated whole disk for the first installation | Avoid the complexity of shared partitioning | A separate procedure for preserving data is tested and approved. |

<a id="à-reporter-après-les-parcours-locaux"></a>

## Defer until after the local workflows

- Extend [GitHub branch import](docs/PROFILES.md) to additional hosting providers and temporary access mechanisms. The desktop currently supports public HTTPS and SSH through an existing agent.
- Assisted conversion of a conventional NixOS configuration and inspection of hardware dependencies.
- Encrypted disks, recovery, installation alongside another system, and remote deployment.
- Windows host with a Linux builder, followed by other architectures after investigating privileges and drivers.

<a id="ce-qui-constitue-une-livraison"></a>

## What constitutes a delivery

The evaluated revision must be the one that passed the checks. A change in behavior requires an independent review and test. Any test regression must be explained. Criteria for a milestone that have not been observed remain marked as unknown. Publishing a release online is a separate operation.

## Desktop and lifecycle review · December 2026

The current branch connects a native Linux launcher to the shared build journal, cache catalogue, signed archives, image history and encrypted snapshot repositories. [Desktop coverage](docs/DESKTOP.md), [storage procedures](docs/STORAGE.md) and [acceptance tests](docs/VALIDATION.md) describe what can be exercised today.

1. Qualify the package on Plasma Wayland and X11, including the task manager, language, accessible dialogs, notifications and one-time privilege prompts.
2. Run an end-to-end isolated recovery drill with a representative ARM closure and an independently recovered external directory. Measure staging overhead and resource use at scale. Keep the synthetic results separate from target evidence.
3. Qualify the real SD workflow independently. A verified handoff to an external writer cannot close a hardware validation task.
4. Retain the PC installer and built-in physical writer gates. A provider adapter with independent remote read-back, recovery of every external flake input and cross-host packaging remain future work.

The original task IDs and milestone gates remain in [the generated index](docs/TRAVAUX.md). The public review records progress without modifying that index.
