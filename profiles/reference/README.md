<a id="profils-de-référence--gabarits-non-qualifiés"></a>

# Reference profiles — unqualified templates

The examples illustrate two ARM64 SD profiles and an x86-64 UEFI installer. A [real project](../../docs/PROFILES.md) supplies its own profile list and IDs. NixFlash keeps the examples separate from connected projects.

The two Raspberry Pi 5 templates share a base module and differ only in their example hostnames. The display labels illustrate how to distinguish variants in the catalogue. Configure drivers, display modes and desktop sessions in the target project, check each image’s encoding and [test each variant](../../docs/VALIDATION.md#qualification-du-raspberry-pi-5). Keep machine identifiers and private settings out of public examples.

This example directory has no `flake.lock` or verified build. On an authorized Linux workstation, examine the code and then generate the lock with `nix flake lock` before any use. The [USB workflow](../../docs/USB.md) expects an uncompressed hybrid installation ISO. Automated checks include synthetic files marked `NOT BOOTABLE` and a separate minimal EFI loader that boots in an isolated virtual machine. Neither test deploys an OS.
