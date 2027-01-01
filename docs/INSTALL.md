# Install NixFlash on NixOS

This is a test package for a normal Linux desktop account. The primary target is x86-64 NixOS with KDE Plasma. An ARM64 host output is also defined. A package for a given host does not provide emulation or a remote builder for another architecture. Physical media, Pi boot, ARM64 host operation, Plasma grouping and Wayland remain separate qualification items.

## Try the desktop before installation

Build the reviewed revision with a separate output link. Choose an unused link name and leave existing builds alone.

```bash
trial=$(mktemp -d)
nix build --no-update-lock-file --out-link "$trial/app" .#nixflash
"$trial/app/bin/nixflash-trial" --plasma-icon
```

The trial launcher creates a private home under the account's cache directory in `nixflash-trials`. It keeps the current display and desktop session. This separates preferences and history. It does not sandbox file, hardware or network access. Select **Project → Try sample data** and use only virtual devices.

The optional `--plasma-icon` flag exposes a temporary hidden desktop entry to the running desktop so it can resolve the icon before installation. It never replaces a user entry and removes its own link on normal exit. Close the trial before installing or pinning. An abrupt termination can leave the link behind. Inspect its target before any manual cleanup. The trial directory remains available for diagnostics. Omit the flag for a trial without registration.

## Install once

Use a trusted checkout of the NixFlash revision you reviewed, separate from the configuration you plan to build. Run this once in the NixFlash checkout. The first installation may download dependencies and compile the application. Leave an existing image build and its files alone. On a busy machine, wait for the other build to finish before installing.

```bash
nix --extra-experimental-features 'nix-command flakes' profile add --no-update-lock-file .#nixflash
```

Recent Nix versions use `profile add`. On older versions use `profile install`. If you already manage the default profile with `nix-env`, use the declarative route below or a separate profile. Never delete an existing profile to install this application.

For a declarative installation, add the following input to your own system flake, replacing `REVISION` with the full reviewed Git commit. Pass the input to your module through your usual flake arguments. Keep the NixFlash input lock intact.

```nix
inputs.nixflash.url = "github:Ge-LAG/NixFlash/REVISION";
```

In a module that receives `inputs` and `pkgs`, add the package to the existing list.

```nix
environment.systemPackages = [
  inputs.nixflash.packages.${pkgs.stdenv.hostPlatform.system}.nixflash
];
```

Review your configuration diff, then apply it using the normal NixOS deployment process. Use a single installation route to avoid duplicate menu entries. No NixFlash system service is required.

## Open on Plasma

1. Search for **NixFlash** in the application launcher. After adding a package to a new profile, you may need to sign out and in to refresh the session's search paths.
2. Right-click that menu entry to add it to the desktop or pin it to the task manager. If prompted to trust a shortcut, check that it launches `nixflash`. Use the same entry for both actions.
3. You can also launch the installed `bin/nixflash-desktop` executable, or run `nixflash`. The GTK application ID and icon are `org.nixflash.desktop`. Linux adds a second `.desktop` as the file extension. GTK uses the same program name for Wayland. The X11 startup class is `Org.nixflash.desktop`. The launcher leaves the session's choice of Wayland or X11 intact.
4. Opening the window uses the embedded interface. It does not need the checkout, npm, Cargo, a development server or a network connection. Updating a clone, planning an image and building can still need network access.

Minimize to leave the window running. When closing during a build, follow the choices shown by the application. A new window can only follow operations recorded by the shared worker. A CLI build started with an older release must finish independently. Closing an external Imager window provides no evidence of a write or of verification.

The command `nixflash --help` lists the Rust commands. `nixflash-cli` directly invokes that CLI. `nixflash cache --help` exposes the installed Python cache commands. Use [the Pi guide](PI.md) and [the cache guide](CACHES.md) for the corresponding operations. The source scripts remain developer entry points.

## USB installer prerequisites

Use the installed package on Linux. It carries the Python D-Bus binding used by the isolated worker. The desktop must provide UDisks2, polkit and an interactive authentication agent. On NixOS verify `services.udisks2.enable` and `security.polkit.enable` if access is unavailable. Leave the program unprivileged. Development launches may lack the binding. The [USB guide](USB.md) explains the hardware checks. Normal builds, exports and Raspberry Pi images do not require a USB drive.

## Updates and removal

For a modern profile installation, first inspect `nix profile list`. The commands below assume the installed name is `nixflash` and the Nix command and flakes features are enabled. Substitute the exact listed name if it differs.

- For an installation from a local Git checkout, check out a reviewed update in that same NixFlash checkout, preserving uncommitted changes. Then run `nix profile upgrade nixflash`. Verify the installed revision in `nix profile list`. If the source was pinned to a commit, review and add the new revision explicitly.
- To remove the application, run `nix profile remove nixflash`. Unpin shortcuts separately.
- For a declarative installation, change or remove the input and package in your own configuration, review the lock change, then apply the system configuration. For recovery, use your previous NixOS generation.

Wait for active jobs to finish before changing versions. Removing the program leaves exported images, manifests, archives, local operation history, keys and protection roots in place. Keep your backups. Do not remove Nix roots as a routine uninstall step.

## Packaging and validation

The [flake](../flake.nix) locks Nixpkgs. The [package](../packaging/package.nix) resolves the frontend tarballs from `package-lock.json` with `importNpmLock`, vendors the Rust registry dependencies from `Cargo.lock` and compiles Tauri with `custom-protocol`. It builds the frontend once, rasterizes [the scalable mark](../public/nixflash.svg) for Tauri and nine sizes of the Linux icon theme, and installs the Rust CLI and cache worker. The wrappers supply the GTK/WebKit environment, Nix, Git, SSH, compression, encryption, notification client, KDialog, desktop utilities and Raspberry Pi Imager. The desktop notification service, a working Nix store, optional power management and any privileged authorization service belong to the host. The package does not configure those services or trust any key.

To test a reviewed tree without installing it in a profile, use an unused output link name in a temporary directory. These commands build NixFlash only.

```bash
sample=$(mktemp -d)
nix flake check --no-build --no-update-lock-file
nix build --no-update-lock-file --out-link "$sample/app" .#nixflash
nix hash path "$(readlink -f "$sample/app")"
"$sample/app/bin/nixflash" --version
"$sample/app/bin/nixflash" cache --help
```

Record the source revision, host architecture, store path and output hash with test results. A lock file alone does not demonstrate bit-for-bit reproducibility. Compare results from independent clean builds before making that claim.

A maintainer can request the package check on a feature branch with `[test-package]` in the push's head commit message. Pull requests and the integrated branch already run it.

The package install check runs the synthetic, virtual-only demo without the checkout on the runtime path. The CI package job builds on an ephemeral x86-64 runner and attempts a non-root X11 launch from the installed desktop entry in an isolated network namespace. A headless Wayland test checks the actual app ID, temporary desktop file, icon path and normal cleanup. Verify grouping visually on Plasma. The full and compact empty-session screenshots are retained for seven days as workflow artifacts. Small previews of the disposable session are also available in the CI log. The smoke check checks the required capabilities with `nixflash doctor` and runs the installed image and activity commands with no checkout or network. A mapped, non-blank window does not establish keyboard usability or correct KDE pinning. Test the following separately in each supported Plasma session.

| Check | Expected observation |
| --- | --- |
| Sign in offline, launch from the menu and minimize | One grouped task, no terminal or dependency installation |
| Pin, close, reopen from the pin and from the desktop | Same icon and application, no extra task group |
| Change scale to 150% and shrink the window | Controls remain reachable by keyboard, both languages remain readable |
| Open a synthetic project from a folder with spaces and accents | Selection alone does not evaluate Nix |
| Open the application after updating | Existing data remains available and old approvals are not reused |

If the launcher is missing, verify the profile's `share/applications` directory is visible to Plasma and its `bin` directory is on the session path. If only one display backend fails, record the Plasma session type, GPU driver and WebKit version. Avoid disabling the WebKit sandbox. A portable AppImage would still depend on a working Nix installation, host permissions, graphics stack and desktop services. It remains unevaluated on target machines and is not distributed here.
