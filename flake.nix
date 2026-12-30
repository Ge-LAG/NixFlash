{
  description = "NixFlash desktop and command line for Linux";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      forLinux = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ];
    in {
      packages = forLinux (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          nixflash = import ./packaging/package.nix { inherit pkgs; };
        in {
          inherit nixflash;
          default = nixflash;
        });
      checks = forLinux (system: {
        inherit (self.packages.${system}) nixflash;
      });
    };
}
