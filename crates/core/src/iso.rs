//! Structural checks for NixOS hybrid x86-64 media. These are deliberately
//! bounded reads of the xorriso/mtools layout, never a mount or an executable
//! boot test. Matching headers are not evidence of trust or a successful boot.
use crate::{
    Architecture, BuilderKind, CoreError, ImageEncoding, ImageManifest, Profile, ProfileKind,
};
use std::fs::File;
use std::os::unix::fs::FileExt;

const BLOCK: u64 = 2048;
const SECTOR: u64 = 512;

fn installer(kind: ProfileKind, arch: Architecture, encoding: ImageEncoding, target: &str) -> bool {
    kind == ProfileKind::Installer
        && arch == Architecture::X86_64
        && encoding == ImageEncoding::Raw
        && target.starts_with("packages.x86_64-linux.")
        && crate::project::valid_target(target)
}

impl Profile {
    pub fn is_pc_installer(&self) -> bool {
        installer(
            self.kind,
            self.architecture,
            self.encoding,
            &self.target_attribute,
        )
    }
}

impl ImageManifest {
    /// Metadata eligibility only. Verify the .iso and its sidecar before use.
    pub fn is_pc_installer(&self) -> bool {
        self.builder == BuilderKind::Nix
            && installer(
                self.profile_kind,
                self.architecture,
                self.encoding,
                &self.target_attribute,
            )
    }
}

// Callers always supply fixed-sized records and constant field offsets.
fn word(record: &[u8], offset: usize) -> u64 {
    u64::from(u16::from_le_bytes([record[offset], record[offset + 1]]))
}

fn dword(record: &[u8], offset: usize) -> u64 {
    word(record, offset) | (word(record, offset + 2) << 16)
}

fn efi_entry(catalog: &[u8; 2048]) -> Option<&[u8]> {
    let validation = &catalog[..32];
    let sum: u64 = validation.chunks_exact(2).map(|p| word(p, 0)).sum();
    if validation[0] != 1 || validation[30..] != [0x55, 0xaa] || sum & 0xffff != 0 {
        return None;
    }
    let bootable = |entry: &[u8]| entry[0] == 0x88 && entry[1] == 0;
    let default = &catalog[32..64];
    if validation[1] == 0xef && bootable(default) {
        return Some(default);
    }

    // Hybrid NixOS images have a BIOS default entry followed by an EFI section.
    let mut records = catalog[64..].chunks_exact(32);
    loop {
        let header = records.next()?;
        if !matches!(header[0], 0x90 | 0x91) {
            return None;
        }
        let count = word(header, 2) as usize;
        if count == 0 || count > records.len() {
            return None;
        }
        for entry in records.by_ref().take(count) {
            if header[1] == 0xef && bootable(entry) {
                return Some(entry);
            }
        }
        if header[0] == 0x91 {
            return None;
        }
    }
}

// NixOS creates a fresh FAT volume with EFI/BOOT and the fallback loader
// first. Inspect the first directory sectors only, without following arbitrary
// FAT chains. Every offset is relative to the bounded EFI partition.
fn x64_loader(file: &File, start: u64, sectors: u64) -> Option<()> {
    let read = |relative: u64| {
        if relative >= sectors {
            return None;
        }
        let mut sector = [0; 512];
        file.read_exact_at(&mut sector, (start + relative) * SECTOR)
            .ok()?;
        Some(sector)
    };
    let boot = read(0)?;
    let stride = u64::from(boot[13]);
    if boot[510..] != [0x55, 0xaa] || word(&boot, 11) != SECTOR || !stride.is_power_of_two() {
        return None;
    }
    let root_entries = word(&boot, 17);
    let fat = if root_entries == 0 {
        dword(&boot, 36)
    } else {
        word(&boot, 22)
    };
    let root = word(&boot, 14) + u64::from(boot[16]) * fat;
    let data = root + (root_entries * 32).div_ceil(SECTOR);
    let cluster = |n: u64| Some(data + n.checked_sub(2)? * stride);
    let mut sector = if root_entries == 0 {
        cluster(dword(&boot, 44))?
    } else {
        root
    };
    for name in [b"EFI        ", b"BOOT       ", b"BOOTX64 EFI"] {
        let entries = read(sector)?;
        let record = entries
            .chunks_exact(32)
            .take_while(|r| r[0] != 0)
            .find(|r| r[..11] == name[..] && r[11] & 8 == 0)?;
        if (record[11] & 0x10 == 0) != (name == b"BOOTX64 EFI") {
            return None;
        }
        sector = cluster((word(record, 20) << 16) | word(record, 26))?;
    }
    let loader = read(sector)?;
    let pe = dword(&loader, 60) as usize;
    if !loader.starts_with(b"MZ") || !loader.get(pe..)?.starts_with(b"PE\0\0\x64\x86") {
        return None;
    }
    Some(())
}

fn inspect(file: &File) -> Option<()> {
    let size = file.metadata().ok()?.len();
    let block = |lba: u64| {
        let mut bytes = [0; 2048];
        file.read_exact_at(&mut bytes, lba * BLOCK).ok()?;
        Some(bytes)
    };
    let mbr = block(0)?;
    let primary = block(16)?;
    let boot = block(17)?;
    let volume_size = dword(&primary, 80) * BLOCK;
    if mbr[510..512] != [0x55, 0xaa]
        || !primary.starts_with(b"\x01CD001\x01")
        || word(&primary, 128) != BLOCK
        || volume_size > size
        || !boot.starts_with(b"\0CD001\x01EL TORITO SPECIFICATION")
    {
        return None;
    }
    let lba = dword(&boot, 71);
    if lba < 18 || (lba + 1) * BLOCK > volume_size {
        return None;
    }
    let catalog = block(lba)?;
    let efi = efi_entry(&catalog)?;
    let start = dword(efi, 8) * (BLOCK / SECTOR);

    // -isohybrid-gpt-basdat mirrors the EFI image as MBR partition 0xef.
    // The optical and USB paths must refer to the same EFI system partition.
    let partition = mbr[446..510]
        .chunks_exact(16)
        .find(|p| p[4] == 0xef && dword(p, 8) == start)?;
    let sectors = dword(partition, 12);
    if start < 18 * (BLOCK / SECTOR) || sectors < word(efi, 6) || (start + sectors) * SECTOR > size
    {
        return None;
    }
    x64_loader(file, start, sectors)
}

pub(crate) fn check(file: &File) -> Result<(), CoreError> {
    let message = "ISO hybride NixOS UEFI x86_64 attendue";
    inspect(file).ok_or_else(|| CoreError::InvalidStream(message.into()))
}
