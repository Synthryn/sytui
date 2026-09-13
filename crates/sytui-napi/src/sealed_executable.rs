//! Linux-only creation of sealed executable file descriptors.

use std::fs::File;
use std::io::{Seek, SeekFrom, Write};
use std::os::fd::IntoRawFd;

use crate::BindingError;
use napi::bindgen_prelude::Buffer;
use napi_derive::napi;
use rustix::fs::{
    MemfdFlags, Mode, SealFlags, fchmod, fcntl_add_seals, fcntl_get_seals, memfd_create,
};
use sytui_terminal::sha256_hex;

const REQUIRED_SEALS: SealFlags =
    SealFlags::SEAL.union(SealFlags::SHRINK).union(SealFlags::GROW).union(SealFlags::WRITE);

/// A sealed, executable Linux file descriptor containing one complete image.
#[derive(Debug)]
#[napi(object)]
pub struct NativeSealedExecutable {
    /// The descriptor remains open for the caller to transfer to a child.
    pub fd: i64,
    pub size: u32,
    pub sha256: String,
    /// The kernel seals observed after the operation completed.
    pub seals: u32,
}

/// Copy bytes into an anonymous memfd, hash them, and seal the resulting inode.
///
/// The descriptor is intentionally transferred to JavaScript after all writes,
/// hashing, and seal verification have completed. The caller owns closing it.
#[napi]
pub fn create_sealed_executable(bytes: Buffer) -> napi::Result<NativeSealedExecutable> {
    let bytes: Vec<u8> = bytes.into();
    let size = u32::try_from(bytes.len()).map_err(|_| {
        BindingError::invalid_input("sealed executable exceeds Node-API size range")
    })?;
    let file = memfd_create("sytui-node-worker", MemfdFlags::CLOEXEC | MemfdFlags::ALLOW_SEALING)
        .map_err(|error| {
        BindingError::unsupported(format!("sealed executable memfd failed: {error}"))
    })?;
    let mut file = File::from(file);
    for chunk in bytes.chunks(64 * 1024) {
        file.write_all(chunk).map_err(|error| {
            BindingError::internal(format!("sealed executable write failed: {error}"))
        })?;
    }
    fchmod(&file, Mode::from_raw_mode(0o500)).map_err(|error| {
        BindingError::internal(format!("sealed executable mode failed: {error}"))
    })?;
    file.seek(SeekFrom::Start(0)).map_err(|error| {
        BindingError::internal(format!("sealed executable rewind failed: {error}"))
    })?;
    fcntl_add_seals(&file, REQUIRED_SEALS).map_err(|error| {
        BindingError::internal(format!("sealed executable seal failed: {error}"))
    })?;
    let seals = fcntl_get_seals(&file).map_err(|error| {
        BindingError::internal(format!("sealed executable seal readback failed: {error}"))
    })?;
    if !seals.contains(REQUIRED_SEALS) {
        return Err(
            BindingError::internal("sealed executable did not retain all required seals").into()
        );
    }
    let fd = i64::from(file.into_raw_fd());
    Ok(NativeSealedExecutable { fd, size, sha256: sha256_hex(&bytes), seals: seals.bits() })
}

#[cfg(test)]
mod tests {
    use rustix::fs::{fcntl_get_seals, ftruncate};
    use std::fs::File;
    use std::io::{Read, Seek, SeekFrom, Write};

    use super::REQUIRED_SEALS;

    #[test]
    fn required_seal_mask_contains_all_mutation_guards() {
        assert_eq!(REQUIRED_SEALS.bits(), 0x0f);
    }

    #[test]
    fn sealed_descriptor_rejects_truncation_and_writes() {
        let fd = rustix::fs::memfd_create(
            "sytui-sealed-test",
            rustix::fs::MemfdFlags::CLOEXEC | rustix::fs::MemfdFlags::ALLOW_SEALING,
        )
        .expect("memfd");
        let mut file = File::from(fd);
        file.write_all(b"payload").expect("write");
        rustix::fs::fcntl_add_seals(&file, REQUIRED_SEALS).expect("seal");
        assert!(fcntl_get_seals(&file).expect("read seals").contains(REQUIRED_SEALS));
        assert!(ftruncate(&file, 0).is_err());
        assert!(file.write_all(b"changed").is_err());
        file.seek(SeekFrom::Start(0)).expect("rewind");
        let mut contents = Vec::new();
        file.read_to_end(&mut contents).expect("read");
        assert_eq!(contents, b"payload");
    }
}
