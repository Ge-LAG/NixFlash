mod error;
mod inventory;
mod plan;
mod types;
mod virtual_disk;

pub use error::DeviceError;
pub use inventory::{scan_linux, InventoryProvider, SyntheticInventory};
pub use plan::{
    confirm_plan, confirmation_phrase, create_plan, evaluate_device, invalidate_plan, validate_plan,
};
pub use types::*;
pub use virtual_disk::{
    flash_virtual, flash_virtual_with_hook, inspect_virtual, CopyHook, NoHook, VirtualDisk,
    HEADER_SIZE,
};
