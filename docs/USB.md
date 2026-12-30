# Prepare a UEFI USB installer

Use NixFlash Desktop on a Linux workstation with UDisks2 and a polkit agent. The PC must support x86-64 UEFI. The target project determines the live software, network requirements, Secure Boot compatibility and installation steps. Do not assume that software in a live session will be installed on the internal disk.

## From project to ISO

Use a clean local Git checkout. Review its committed `flake.nix`, `flake.lock`, modules and `nixflash.toml` before granting build consent. A minimal profile looks like this.

```toml
schema_version = 1

[[profiles]]
id = "studio"
name = "Studio USB"
description = "UEFI installer for a PC"
architecture = "x86_64"
kind = "installer"
encoding = "raw"
target_attribute = "packages.x86_64-linux.installer"
```

The [project declaration](PROFILES.md) supplies the ID, display name and output. For example, another repository can choose `packages.x86_64-linux.rescue.live` instead. Expose `config.system.build.isoImage` as the selected package. Import the NixOS installation CD module, enable both `isoImage.makeUsbBootable` and `isoImage.makeEfiBootable` and disable `isoImage.compressImage`. The output must provide a single regular `iso/*.iso` or a regular ISO output. Symlinks and ambiguous candidates are refused. Keep private keys, paid license files, local disk identifiers and personal data off the medium.

1. Select the reviewed project and the installer profile. Preview the build. NixFlash requests the installation image alone. Normal Nix store reuse applies. The Pi system protection and archive switches stay off.
2. Build to a private directory outside the clone. In **History**, choose **Verify and open image**, or open the ISO or corresponding JSON in **Images**. Retain the pair. For an export outside local history, check the exact SHA-256 with a trusted, independent record.
3. NixFlash checks the image against its manifest. Structural checks cover the ISO 9660 and El Torito records, a matching hybrid EFI partition and the x86-64 fallback loader in its FAT filesystem. These checks cover the NixOS layout, not every bootable ISO convention. They cannot establish origin, firmware acceptance or successful installation.

## Erasure requires a separate decision

**Writing destroys the selected drive's existing partition layout.** Use a disposable flash drive with enough capacity. Keep rescue media, Ventoy drives and backup disks disconnected. Never write to the only copy of your data.

1. Unmount every volume on the target without unplugging the drive. Open **Prepare USB drive**. Refresh the list if necessary. No device is preselected.
2. Compare the model, capacity, serial suffix and current Linux device name with the intended drive. Stop if uncertain. Select **Review selection** to verify the ISO and the target. An old plan becomes invalid after a new review.
3. Read the destructive warning. Enter the displayed phrase and confirm within five minutes. Respond to the system authorization prompt only for that drive. Never run NixFlash as root.
4. Keep the window open and the drive connected. The writer copies the ISO, synchronizes it and reads back the written byte range. A mismatch or interruption leaves an unverified drive that may be partially overwritten. Start again with a fresh review.
5. On **USB write and read-back verified**, eject the drive from the desktop. Test its UEFI boot on the destination machine. Check input devices, audio and networking from the live session. Back up the PC separately before choosing to install an OS.

## Scope of protection

- UDisks2 and Linux sysfs must agree on an identifiable, removable USB disk, all partitions and capacity. The current policy targets Linux SCSI-style USB flash drives with 512-byte logical sectors. It rejects fixed drives, mounted or busy volumes, protected and encrypted members, known Ventoy labels, unidentifiable drives and unsupported layouts. Firmware descriptions can be inaccurate. Always check the selected hardware.
- The worker serializes writes against builds and backup operations. The preview binds the source, manifest, disk identity, current boot and kernel disk sequence to a short-lived single-use plan. Selection uses an opaque identifier. The write request accepts no target path.
- The system bus opens a single read/write descriptor through UDisks2 Block.OpenDevice with exclusive access. After authorization the worker rechecks identities, capacity and sector size, then uses direct I/O on that descriptor for the whole copy and SHA-256 read-back. If direct I/O or disk sequence checks are unavailable, writing is refused.
- Only the ISO extent is written. This operation does not securely erase the rest of the medium. Read-back proves the observed bytes at that time. The machine's eventual boot and installation remain unobserved.
- Private state resides under `~/.local/share/nixflash/usb-v1`. The activity view records the outcome of an attempted write. Private previews and progress stay outside shareable reports. Refreshing progress never requests device access.

## Tests

Run `python3 -m unittest discover -s tests -p test_usb.py`, `npm test` and `cargo test --locked -p nixflash-core --test pc_installer`. The USB tests use fake inventory and temporary regular files. They cover changed media, swapped sources, expired and revoked consent, denied authorization, short writes, failed synchronization and read-back corruption.

The isolated D-Bus test runs with `dbus-run-session -- /usr/bin/python3 -IB tests/usb_bus.py` on a Linux host with python3-dbus and python3-gi. A test service returns a memory-only file descriptor. This verifies the actual binding, message signatures and handle lifetime without contacting the system service or requesting storage permissions.

The Linux CI script `bash tests/uefi_fixture.sh` builds a disposable hybrid ISO with xorriso and GRUB, passes it through the Rust export and verification path, then copies and reads back a regular file. OVMF boots only that file as read-only virtual USB storage. The GRUB marker establishes EFI loader execution. No physical target, private project, guest network, internal disk or operating system installation is involved.

For a separate NixOS image, use the following structural test with enough temporary space for an extra copy. It never writes to a device.

```bash
NIXFLASH_TEST_UEFI_ISO=/absolute/path/to/installer.iso \
  cargo test --locked -p nixflash-core --test pc_installer real_uefi_iso -- --ignored
```
