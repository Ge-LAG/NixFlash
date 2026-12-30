<a id="suivre-une-construction-nixos"></a>

# Monitor a NixOS build

[Install NixFlash](INSTALL.md) and open **History** in the [desktop application](DESKTOP.md). It shows builds recorded by the desktop and CLI under the same local account. You can reopen the window during a build. Arbitrary Nix processes, older builds without a NixFlash job record and operations on other accounts are outside this history. You need no card to monitor a build.

<a id="depuis-le-bureau-ou-le-terminal"></a>

## From the desktop or terminal

For a new build, review the [project and profile](PI.md), select any desired options, then choose **Build and export**. **Temporary power saver** and **Notify me when finished** are optional. The sample demonstration queries no sensors.

- **Follow build** opens the current task. In **History**, choose an entry by time, profile and revision. Check the project path. **Local events and details** shows additional evidence. If a refresh fails, the last displayed status may be stale. Use **Refresh** before acting.
- To leave a desktop build running, minimize the window or choose **Continue in background** when offered. Stay signed in and keep the machine awake. Reopen NixFlash to check the outcome. A terminal build still depends on its originating process. Keep that terminal open.
- To stop a build, check the selected operation, choose **Cancel build** and then **Confirm stop**. Wait for the history entry to show the outcome. An archive already in progress must finish. Closing the window alone does not request cancellation.
- After an interruption or cancellation, use **Inspect project again**. Review the current revision, lock and destination before retrying. Completed Nix outputs may be reused. An incomplete build step can start over. A partial export is unsafe to use.
- When the export is available, choose **Verify and open image**. If an optional archive failed, check the [image](IMAGES.md) and [component archive](CACHES.md) separately. A verified image can still be usable.

### Optional terminal controls

Use `nixflash jobs` to list recorded operations and `nixflash jobs JOB_ID` to inspect one. Replace `JOB_ID` with the full identifier. Only if you intend to stop that specific build, use `nixflash cancel JOB_ID`. Query it again to check the result. Keep the JSON private because it can contain paths and project details.

To start a new build with the installed CLI, use a trusted clone and an existing output folder outside it. Developers can substitute `bash scripts/pi.sh` for `nixflash pi` from the NixFlash checkout.

```bash
nixflash pi "$HOME/DEV/my-pi" --profile pi5 --output "$HOME" --eco --notify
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

1. **Preparation.** NixFlash checks launch conditions and, if requested, verifies power saver mode.
2. **Nix build.** An active component, simultaneous builds and ongoing substitutions are shown according to the events received. The completed / planned counter concerns Nix builds. The total may change. The substitution of a package from a cache, compile duration and image size cannot be inferred from this counter.
3. **Export.** NixFlash writes the raw bytes while calculating their SHA-256, with decompression if needed.
4. **Read-back.** The software reads the image back and compares its size and fingerprint with the manifest. Success applies only to these files. Any later handoff to Imager is separate.
5. **Protection and archiving.** These phases depend on the selected options. A retained system can keep many GiB in the Nix store. An encrypted archive also needs temporary space and a separate key backup.

Monitoring uses `internal-json` events emitted on Nix's standard error. This internal format may evolve. Missing or unknown events, an already populated cache, or a long stage with no new messages can leave the details empty. Elapsed time remains visible. **Estimated remaining** counts reported build steps. It gives no overall percentage or estimated finish time.

CPU load and RAM concern the entire local machine, even if computation is delegated to a remote builder. The first CPU calculation requires two readings. Temperature comes from a recognized processor or SoC sensor, notably Tctl on some AMD processors. AMDGPU watts correspond to the available GPU or APU sensor. They do not measure power at the wall. An unknown measurement remains unavailable. Monitoring does not set any thermal threshold.

<a id="mode-éco-et-notification"></a>

## Temporary power saver and notification

The profile is read using `powerprofilesctl get`. The power saver option uses a temporary hold through `powerprofilesctl launch --profile power-saver`. The profile affects the entire computer. NixFlash checks the active profile before launching Nix. If the service or profile is missing, the task is refused. Check the service or restart without this option. Manual intervention or a service restart may interrupt the hold. Monitoring reports this if reading no longer confirms power saver mode. No forced reactivation takes place.

When computation and verification end, NixFlash closes the channel of the holding program, including on error. The service then decides which profile to use based on other active requests. NixFlash never invokes `powerprofilesctl set`. The hold does not prevent suspension. To check behavior from a second Linux terminal, use `powerprofilesctl get` and `powerprofilesctl list-holds` before, during and after the test.

The notification uses `notify-send` if the desktop allows it. It contains neither a path, nor project profile, nor Nix log. Cancellation in the native window may also generate a notification. Abrupt termination of the process or Ctrl+C in the terminal guarantees neither notification nor cleanup of temporary files.

<a id="vérifier-sans-carte"></a>

## Verify without a card

- Run the [project checks](../README.md#contrôles) on Linux. Tests use fake Nix events, simulated sensors, temporary files and a fake profile service. The offline Nix build test is reserved for the disposable CI machine.
- With a test image, check states with no metrics and no total, then cancellation, restart and read-back. Do not select any device.
- Check the profile and absence of residual holds after both success and failure. Verify receipt of the notification on the desktop in use.
- Compare the exported JSON with the manifest. Machine measurements, logs and active component names are added neither to the manifest nor to the diagnostic report.
