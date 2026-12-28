# NixOS host tools for the native frontend. The image uses its own flake.lock.
{ pkgs ? import <nixpkgs> {} }:
pkgs.mkShell {
  nativeBuildInputs = with pkgs; [
    cargo rustc pkg-config nodejs git libnotify python3 age
  ];
  buildInputs = with pkgs; [
    openssl glib gtk3 webkitgtk_4_1 libsoup_3 librsvg rpi-imager
    gsettings-desktop-schemas shared-mime-info hicolor-icon-theme
  ];
  shellHook = ''
    export XDG_DATA_DIRS="$GSETTINGS_SCHEMAS_PATH:$XDG_DATA_DIRS"
  '';
}
