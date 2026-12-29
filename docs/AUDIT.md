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

- `verify` checks formatting, Clippy warnings, Rust tests, typing, React tests, frontend build and roadmap consistency.
- `linux` checks Tauri code with Linux libraries and then runs a minimal local Nix derivation on a disposable machine. This derivation reads a module and produces a non-bootable file with no remote dependency. The Nix configuration for this test is reserved for that disposable machine.
- The handoff's partitioning checks cover an MBR table with a FAT partition followed by a Linux partition. They certify neither firmware nor Pi booting. Other layouts remain exportable.
- The fingerprint protects consistency between the build and handoff to Imager. The external software then opens the file by path. Keep it in a private folder and avoid modifications during copying. The handoff replaces neither Imager's verification nor an independent backup.
- Full hardware validation requires building the real ARM64 target, testing Imager with the catalogue, reading back the medium, then booting and testing both sessions.
