#!/usr/bin/env bash
# Disposable GRUB proof, no block device, no network in the guest, no OS installer.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
root=$PWD
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/nixflash-uefi.XXXXXXXX")
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT
(
  cd "$work"
  mkdir -p tree/boot tree/isolinux
  cat > grub.cfg <<'GRUB'
serial --unit=0 --speed=115200
terminal_output serial
echo NIXFLASH_UEFI_USB_OK
halt
GRUB
  grub-mkstandalone -O x86_64-efi --locales="" --fonts="" --modules="serial terminal echo halt" \
    -o BOOTX64.EFI 'boot/grub/grub.cfg=grub.cfg'
  truncate -s 32M tree/boot/efi.img
  mkfs.vfat -n NFTEST tree/boot/efi.img
  mmd -i tree/boot/efi.img ::/EFI ::/EFI/BOOT
  mcopy -i tree/boot/efi.img BOOTX64.EFI ::/EFI/BOOT/
  cp /usr/lib/ISOLINUX/isolinux.bin tree/isolinux/
  xorriso -as mkisofs -r -J -V NFTEST -o test.iso \
    -isohybrid-mbr /usr/lib/ISOLINUX/isohdpfx.bin \
    -b isolinux/isolinux.bin -no-emul-boot -boot-load-size 4 -boot-info-table \
    -eltorito-alt-boot -e boot/efi.img -no-emul-boot -isohybrid-gpt-basdat tree
)
NIXFLASH_TEST_UEFI_ISO="$work/test.iso" cargo test --locked -p nixflash-core \
  --test pc_installer real_uefi_iso -- --ignored
cd "$work"
python3 -IB - "$root/scripts" <<'PY'
import hashlib
import os
import sys
sys.path.insert(0, sys.argv[1])
import usb

fd = os.open("key.virtual", os.O_CREAT | os.O_EXCL | os.O_RDWR | os.O_SYNC | os.O_DIRECT, 0o600)
with open("test.iso", "rb") as source, os.fdopen(fd, "r+b", buffering=0) as target:
    digest = hashlib.file_digest(source, "sha256").hexdigest()
    source.seek(0)
    length = os.fstat(source.fileno()).st_size
    target.truncate(64 * 1024 * 1024)
    assert 0 < length < os.fstat(target.fileno()).st_size
    usb.copy_readback(source, target.fileno(), dict(bytes=length, sha256=digest), lambda *_: None)
    print("Verified synthetic ISO bytes", length, digest)
PY
cp /usr/share/OVMF/OVMF_VARS_4M.fd vars.fd
qemu-system-x86_64 -machine q35,accel=tcg -m 256 -no-user-config -nodefaults \
  -display none -nic none -no-reboot -serial file:boot.log \
  -drive if=pflash,format=raw,readonly=on,file=/usr/share/OVMF/OVMF_CODE_4M.fd \
  -drive if=pflash,format=raw,file=vars.fd \
  -device qemu-xhci,id=usb -drive if=none,id=stick,file=key.virtual,format=raw,readonly=on \
  -device usb-storage,bus=usb.0,drive=stick,bootindex=1,removable=on &
pid=$!
for i in {1..120}; do
  if grep -Fq NIXFLASH_UEFI_USB_OK boot.log 2>/dev/null; then
    echo 'PASS: OVMF reached the EFI loader on the read-back-verified virtual USB drive'
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
tail -c 2048 boot.log >&2
exit 1
