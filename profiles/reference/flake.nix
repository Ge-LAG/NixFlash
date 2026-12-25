{
  description = "Gabarit NixFlash non qualifié — générer flake.lock avant usage";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.05";
    nixos-hardware.url = "github:NixOS/nixos-hardware/master";
  };

  outputs = { nixpkgs, nixos-hardware, ... }:
    let
      piProfile = display: nixpkgs.lib.nixosSystem {
        system = "aarch64-linux";
        modules = [
          nixos-hardware.nixosModules.raspberry-pi-5
          (nixpkgs.outPath + "/nixos/modules/installer/sd-card/sd-image.nix")
          ({ ... }: {
            system.stateVersion = "25.05";
            networking.hostName = "nixflash-" + display;
          })
        ];
      };
      pcInstaller = nixpkgs.lib.nixosSystem {
        system = "x86_64-linux";
        modules = [
          (nixpkgs.outPath + "/nixos/modules/installer/cd-dvd/installation-cd-minimal.nix")
          ({ ... }: { system.stateVersion = "25.05"; })
        ];
      };
    in {
      packages.aarch64-linux.sd-hdmi = (piProfile "hdmi").config.system.build.sdImage;
      packages.aarch64-linux.sd-tft = (piProfile "tft").config.system.build.sdImage;
      packages.x86_64-linux.installer = pcInstaller.config.system.build.isoImage;
    };
}
