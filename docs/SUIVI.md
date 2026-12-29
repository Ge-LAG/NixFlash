<a id="suivre-une-construction-nixos"></a>

# Monitor a NixOS build

Monitoring begins after approval of the project and its revision. It covers the task started from this version of NixFlash. It does not attach to an already-running build, does not alter the target system and requires no medium.

<a id="depuis-le-bureau-ou-le-terminal"></a>

## From the desktop or terminal

In the native window, select the profile, then the desired options before clicking **Build and export** (Construire et exporter). Both checkboxes are disabled by default. The browser demonstration queries no sensors.

In Konsole, for a new build without opening Imager, use for example the following command with a trusted clone.

```bash
bash scripts/pi.sh "$HOME/DEV/mon-pi" --profile pi5 --eco --notify
```

| Choice | Effect |
| --- | --- |
| No option | Monitoring appears in the interactive terminal. The active profile remains unchanged. |
| `--eco` | Asks the workstation's profile service to hold power-saving mode throughout computation, export and read-back. |
| `--notify` | Requests a local success or failure notification from the Linux desktop. |
| `--no-progress` | Disables the terminal dashboard. |
| `--progress` | Enables readings on standard error even if it is redirected. A file created this way can contain component names and local measurements. |

The `pi` and `export` commands accept these options for an actual build. Standard output retains its JSON. Inspection and simulation refuse monitoring options. A short operation may finish before the first reading.

<a id="interpréter-le-tableau"></a>

## Interpreting the dashboard

1. **Preparation.** NixFlash checks launch conditions and, if requested, verifies Eco mode.
2. **Nix build.** An active component, simultaneous builds and ongoing substitutions are shown according to the events received. The completed / planned counter concerns Nix builds. The total may change. The substitution of a package from a cache, compile duration and image size cannot be inferred from this counter.
3. **Export.** NixFlash writes the raw bytes while calculating their SHA-256, with decompression if needed.
4. **Read-back.** The software reads the image back and compares its size and fingerprint with the manifest. Success applies only to these files. If Imager is opened, that happens afterwards.

Monitoring uses `internal-json` events emitted on Nix's standard error. This internal format may evolve. Missing or unknown events, an already populated cache, or a long stage with no new messages can leave the details empty. Elapsed time remains visible. No overall percentage or estimated completion time is extrapolated.

CPU load and RAM concern the entire local machine, even if computation is delegated to a remote builder. The first CPU calculation requires two readings. Temperature comes from a recognized processor or SoC sensor, notably Tctl on some AMD processors. AMDGPU watts correspond to the available GPU or APU sensor. They do not measure power at the wall. An unknown measurement remains unavailable. Monitoring does not set any thermal threshold.

<a id="mode-éco-et-notification"></a>

## Eco mode and notification

The profile is read using `powerprofilesctl get`. The Eco option uses a temporary hold through `powerprofilesctl launch --profile power-saver`. The profile affects the entire computer. NixFlash checks the active profile before launching Nix. If the service or profile is missing, the task is refused. Check the service or restart without this option. Manual intervention or a service restart may interrupt the hold. Monitoring reports this if reading no longer confirms Eco mode. No forced reactivation takes place.

When computation and verification end, NixFlash closes the channel of the holding program, including on error. The service then decides which profile to use based on other active requests. NixFlash never invokes `powerprofilesctl set`. The hold does not prevent suspension. To check behavior from a second Linux terminal, use `powerprofilesctl get` and `powerprofilesctl list-holds` before, during and after the test.

The notification uses `notify-send` if the desktop allows it. It contains neither a path, nor project profile, nor Nix log. Cancellation in the native window may also generate a notification. Abrupt termination of the process or Ctrl+C in the terminal guarantees neither notification nor cleanup of temporary files.

<a id="vérifier-sans-carte"></a>

## Verify without a card

- Run the [project checks](../README.md#contrôles) on Linux. Tests use fake Nix events, simulated sensors, temporary files and a fake profile service. The offline Nix build test is reserved for the disposable CI machine.
- With a test image, check states with no metrics and no total, then cancellation, restart and read-back. Do not select any device.
- Check the profile and absence of residual holds after both success and failure. Verify receipt of the notification on the desktop in use.
- Compare the exported JSON with the manifest. Machine measurements, logs and active component names are added neither to the manifest nor to the diagnostic report.
