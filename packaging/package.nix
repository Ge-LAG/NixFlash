{ pkgs }:
let
  inherit (pkgs) lib;
  src = lib.cleanSource ../.;
  version = (lib.importJSON ../package.json).version;
  appId = "org.nixflash.desktop";

  # Only these fixed store paths extend the engine's scrubbed PATH.
  dbusSite = "${pkgs.python3Packages.dbus-python}/${pkgs.python3.sitePackages}";
  enginePath = lib.makeBinPath (with pkgs; [
    git openssh nix coreutils util-linux age zstd restic
  ]);
  tools = enginePath + ":" + lib.makeBinPath (with pkgs; [
    python3 libnotify glib kdePackages.kdialog xdg-utils rpi-imager
  ]);
  frontend = pkgs.buildNpmPackage {
    pname = "nixflash-frontend";
    inherit version src;
    npmDeps = pkgs.importNpmLock { npmRoot = ../.; };
    npmConfigHook = pkgs.importNpmLock.npmConfigHook;
    installPhase = ''
      runHook preInstall
      test -s dist/index.html
      cp -r dist "$out"
      runHook postInstall
    '';
  };
in
pkgs.rustPlatform.buildRustPackage {
  pname = "nixflash";
  inherit version src;
  cargoLock.lockFile = ../Cargo.lock;
  cargoBuildFlags = [ "--locked" "--bins" "-p" "nixflash-cli" "-p" "nixflash-desktop" ];
  buildFeatures = [ "nixflash-desktop/custom-protocol" ];

  nativeBuildInputs = with pkgs; [
    pkg-config wrapGAppsHook3 makeShellWrapper librsvg desktop-file-utils python3
    writableTmpDirAsHomeHook
  ];
  buildInputs = with pkgs; [
    gtk3 glib glib-networking webkitgtk_4_1 libsoup_3 openssl librsvg
    gsettings-desktop-schemas shared-mime-info hicolor-icon-theme
  ];

  postPatch = ''
    # The helper uses python -I. Pin the extension and ignore ambient PYTHONPATH.
    substituteInPlace scripts/usb.py --replace-fail '@dbusSite@' '${dbusSite}'
    substituteInPlace crates/core/src/project.rs scripts/cache.py \
      --replace-fail '"/run/current-system/sw/bin:' '"${enginePath}:/run/current-system/sw/bin:'
  '';

  preBuild = ''
    cp -R ${frontend} dist
    mkdir -p src-tauri/gen
    rsvg-convert -w 128 -h 128 public/nixflash.svg -o src-tauri/gen/icon.png
  '';

  # Workspace, integration and native feature tests run separately in CI.
  checkPhase = ''
    runHook preCheck
    desktop-file-validate packaging/${appId}.desktop
    ${pkgs.python3}/bin/python3 -IB -c 'import sys; sys.path.insert(0, "${dbusSite}"); import dbus; assert dbus.SystemBus'
    python3 -IB tests/test_packaging.py
    runHook postCheck
  '';

  postInstall = ''
    mv "$out/bin/nixflash" "$out/bin/nixflash-cli"
    install -Dm644 scripts/cache.py "$out/libexec/nixflash/cache.py"
    substitute packaging/launcher.sh "$out/bin/nixflash" \
      --replace-fail '@shell@' '${pkgs.runtimeShell}' \
      --replace-fail '@tools@' '${tools}' \
      --replace-fail '@python@' '${pkgs.python3}/bin/python3' \
      --replace-fail '@out@' "$out"
    chmod 755 "$out/bin/nixflash"

    substitute packaging/trial.sh "$out/bin/nixflash-trial" \
      --replace-fail '@shell@' '${pkgs.runtimeShell}' \
      --replace-fail '@coreutils@' '${pkgs.coreutils}/bin' \
      --replace-fail '@appId@' '${appId}' \
      --replace-fail '@out@' "$out"
    chmod 755 "$out/bin/nixflash-trial"

    entry="$out/share/applications/${appId}.desktop"
    install -Dm644 packaging/${appId}.desktop "$entry"
    # Both Exec and TryExec must work even when Plasma has an older PATH.
    substituteInPlace "$entry" --replace-fail 'Exec=nixflash' "Exec=$out/bin/nixflash"
    desktop-file-validate "$entry"
    icons="$out/share/icons/hicolor"
    install -Dm644 public/nixflash.svg "$icons/scalable/apps/${appId}.svg"
    for size in 16 24 32 48 64 96 128 256 512; do
      dir="$icons/''${size}x$size/apps"
      mkdir -p "$dir"
      rsvg-convert -w "$size" -h "$size" public/nixflash.svg -o "$dir/${appId}.png"
    done
  '';

  # GTK 3 derives the Wayland app ID from argv[0]. X11 capitalizes the
  # first letter for WM_CLASS. Keep the Tauri data identifier unchanged.
  dontWrapGApps = true;
  postFixup = ''
    # The binary wrapper in wrapGAppsHook3 does not support --run.
    wrapProgramShell "$out/bin/nixflash-cli" --prefix PATH : '${tools}' --run 'umask 077'
    wrapProgramShell "$out/bin/nixflash-desktop" "''${gappsWrapperArgs[@]}" \
      --argv0 '${appId}' --prefix PATH : '${tools}' --run 'umask 077' \
      --prefix XDG_DATA_DIRS : "$out/share:${pkgs.shared-mime-info}/share:${pkgs.hicolor-icon-theme}/share"
  '';

  doInstallCheck = true;
  installCheckPhase = ''
    runHook preInstallCheck
    (
      export HOME="$(mktemp -d)"
      cd "$HOME"
      mkdir "Préparation test"
      # No source checkout, developer PATH, network or disk device.
      PATH=/missing "$out/bin/nixflash" --version
      PATH=/missing "$out/bin/nixflash" cache --help
      PATH=/missing "$out/bin/nixflash" demo "Préparation test"
      test -s "Préparation test/copy.virtual"
    )
    runHook postInstallCheck
  '';

  meta = {
    description = "Build and verify NixOS images from a local Git project";
    homepage = "https://github.com/Ge-LAG/NixFlash";
    mainProgram = "nixflash";
    platforms = [ "x86_64-linux" "aarch64-linux" ];
  };
}
