<a id="profils-de-référence--gabarits-non-qualifiés"></a>

# Reference profiles — unqualified templates

These files declare the three MVP targets: Pi 5 HDMI, Pi 5 TFT and the UEFI PC installer. They do not constitute a compatibility claim. The ILI9486/ADS7846 TFT/touch module, Plasma/Labwc and the installer's offline contents remain to be implemented and qualified.

Nix is absent from the development environment: no valid `flake.lock` has been produced and no build is claimed. On an authorized Linux workstation, examine the code and then generate the lock with `nix flake lock` before any use. Automated workflows exclusively use synthetic test images, explicitly marked `NOT BOOTABLE`.
