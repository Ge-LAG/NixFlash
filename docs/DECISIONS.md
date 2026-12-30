<a id="décisions-structurantes"></a>

# Key decisions

<a id="arbitrages-du-25-décembre-2026"></a>

## Decisions of December 25, 2026

The product owner approved the foundations of Part A of the [Vision](../Vision.md), including D1 through D3. The first MVP covers M1 through M4 on exclusively virtual media with the Rust, Tauri 2, React and TypeScript stack.

Synthetic images are accepted for initial evidence. Actual Nix builds, Raspberry Pi 5 booting and x86_64 UEFI booting remain separate, unverified results until Nix, QEMU and the required hardware are available.

No writes to physical media, elevated desktop processes, real credentials or host disks are authorized in tests. Simulation, build, read-back and boot statuses are never conflated.

<a id="organisation"></a>

## Organization

The original feasibility pass used grouped tool calls. The desktop pass uses separate reviews of packaging and images, cache and snapshot code, and the graphical client, followed by integration tests.

The repository references Method_dev 9.1.0, but its private engine is not installed locally. Public tracking files are not rewritten by hand; this document preserves decisions while waiting for the private kit to be attached.

<a id="preuves-de-la-première-passe"></a>

## Evidence from the first pass

Executed results and virtual MVP limitations are recorded in [MVP.md](MVP.md). They do not change roadmap statuses without the official tool.

## Desktop integration · December 30, 2026

- Prefer a locked native Nix package and desktop entry. A portable binary cannot supply Nix permissions, a target builder or a desktop session.
- Use one local owner for a monitored build. The journal and inherited pipes avoid an exposed network listener. There is no system service to install.
- Keep the established archive and key format. Add complete, authenticated Restic snapshots of signed native Nix caches. Store transferable images independently.
- Keep recommendation policies separate from manual destructive actions. Require a local creation ledger, explicit review and a grace period for repository cleanup. A moved or reindexed repository retains recovery access without gaining cleanup authority.

These technical choices leave the original product and hardware approval gates intact.
