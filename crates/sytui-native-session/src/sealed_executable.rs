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
use rustix::io::Errno;
use rustix::system::uname;
use sytui_terminal::sha256_hex;

const REQUIRED_SEALS: SealFlags =
    SealFlags::SEAL.union(SealFlags::SHRINK).union(SealFlags::GROW).union(SealFlags::WRITE);

/// A sealed, executable Linux file descriptor containing one complete image.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSealedExecutable {
    /// The descriptor remains open for the caller to transfer to a child.
    pub fd: i64,
    /// Length of the sealed image in bytes.
    pub size: u32,
    /// Lowercase hex SHA-256 of the sealed image.
    pub sha256: String,
    /// The kernel seals observed after the operation completed.
    pub seals: u32,
}

/// Copy bytes into an anonymous memfd, hash them, and seal the resulting inode.
///
/// The descriptor is intentionally transferred to JavaScript after all writes,
/// hashing, and seal verification have completed. The caller owns closing it.
///
/// # Errors
///
/// Returns an error when the image exceeds the Node-API size range, or when
/// creating, writing, hashing or sealing the memfd fails.
pub fn create_sealed_executable(bytes: Buffer) -> napi::Result<NativeSealedExecutable> {
    let bytes: Vec<u8> = bytes.into();
    let size = u32::try_from(bytes.len()).map_err(|error| {
        BindingError::invalid_input(format!(
            "sealed executable exceeds Node-API size range: {error}"
        ))
    })?;
    let policy = memfd_noexec_policy().map_err(|error| {
        BindingError::internal(format!("sealed executable policy read failed: {error}"))
    })?;
    let kernel = uname();
    let release = kernel.release().to_bytes();
    let file = create_memfd_with_exec_fallback(
        |flags| memfd_create("sytui-node-worker", flags),
        release,
        policy,
    )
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

fn create_memfd_with_exec_fallback<Create>(
    mut create: Create,
    kernel_release: &[u8],
    memfd_noexec: Option<u8>,
) -> rustix::io::Result<std::os::fd::OwnedFd>
where
    Create: FnMut(MemfdFlags) -> rustix::io::Result<std::os::fd::OwnedFd>,
{
    let common = MemfdFlags::CLOEXEC | MemfdFlags::ALLOW_SEALING;
    match create(common | MemfdFlags::EXEC) {
        Ok(file) => Ok(file),
        Err(error) if should_retry_without_exec(error, kernel_release, memfd_noexec) => {
            create(common)
        }
        Err(error) => Err(error),
    }
}

fn should_retry_without_exec(
    error: Errno,
    kernel_release: &[u8],
    memfd_noexec: Option<u8>,
) -> bool {
    // MFD_EXEC was added in Linux 6.3; on older kernels EINVAL identifies the
    // unknown flag. Never reinterpret a modern policy or another errno.
    error == Errno::INVAL
        && memfd_noexec != Some(2)
        && kernel_release_before_memfd_exec(kernel_release)
}

fn kernel_release_before_memfd_exec(release: &[u8]) -> bool {
    let mut components = release
        .split(|byte| *byte == b'.' || !byte.is_ascii_digit())
        .filter(|component| !component.is_empty());
    let Some(major) = components.next().and_then(parse_kernel_component) else {
        return false;
    };
    let Some(minor) = components.next().and_then(parse_kernel_component) else {
        return false;
    };
    major < 6 || (major == 6 && minor < 3)
}

fn parse_kernel_component(component: &[u8]) -> Option<u32> {
    if component.iter().any(|byte| !byte.is_ascii_digit()) {
        return None;
    }
    component
        .iter()
        .try_fold(0_u32, |value, byte| value.checked_mul(10)?.checked_add(u32::from(byte - b'0')))
}

fn memfd_noexec_policy() -> std::io::Result<Option<u8>> {
    match std::fs::read_to_string("/proc/sys/vm/memfd_noexec") {
        Ok(value) => value
            .trim()
            .parse::<u8>()
            .ok()
            .filter(|value| *value <= 2)
            .map(Some)
            .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::InvalidData)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

#[cfg(test)]
mod tests {
    use rustix::fs::{MemfdFlags, fcntl_get_seals, ftruncate};
    use rustix::io::Errno;
    use std::fs::File;
    use std::io::{Read, Seek, SeekFrom, Write};

    use super::REQUIRED_SEALS;

    #[test]
    fn required_seal_mask_contains_all_mutation_guards() {
        assert_eq!(REQUIRED_SEALS.bits(), 0x0f);
    }

    #[test]
    fn primary_memfd_create_requests_exec() {
        let mut attempts = Vec::new();
        let file = super::create_memfd_with_exec_fallback(
            |flags| {
                attempts.push(flags);
                rustix::fs::memfd_create(
                    "sytui-sealed-test",
                    MemfdFlags::CLOEXEC | MemfdFlags::ALLOW_SEALING,
                )
            },
            b"6.6.0",
            Some(0),
        )
        .expect("memfd");
        assert_eq!(attempts.len(), 1);
        assert!(attempts[0].contains(MemfdFlags::EXEC));
        drop(file);
    }

    #[test]
    fn unknown_exec_flag_einval_retries_only_on_an_old_kernel() {
        let mut attempts = Vec::new();
        let file = super::create_memfd_with_exec_fallback(
            |flags| {
                attempts.push(flags);
                if attempts.len() == 1 {
                    Err(Errno::INVAL)
                } else {
                    rustix::fs::memfd_create("sytui-sealed-test", flags)
                }
            },
            b"5.15.0",
            None,
        )
        .expect("old-kernel fallback");
        assert_eq!(attempts.len(), 2);
        assert!(attempts[0].contains(MemfdFlags::EXEC));
        assert!(!attempts[1].contains(MemfdFlags::EXEC));
        drop(file);
    }

    #[test]
    fn e_inval_on_a_new_kernel_does_not_retry() {
        let mut attempts = Vec::new();
        let result = super::create_memfd_with_exec_fallback(
            |flags| {
                attempts.push(flags);
                Err(Errno::INVAL)
            },
            b"6.3.0",
            Some(0),
        );
        assert!(matches!(result, Err(Errno::INVAL)));
        assert_eq!(attempts.len(), 1);
    }

    #[test]
    fn non_einval_errors_do_not_retry() {
        let mut attempts = Vec::new();
        let result = super::create_memfd_with_exec_fallback(
            |flags| {
                attempts.push(flags);
                Err(Errno::PERM)
            },
            b"5.15.0",
            None,
        );
        assert!(matches!(result, Err(Errno::PERM)));
        assert_eq!(attempts.len(), 1);
    }

    #[test]
    fn policy_two_does_not_allow_exec_flag_fallback() {
        let mut attempts = Vec::new();
        let result = super::create_memfd_with_exec_fallback(
            |flags| {
                attempts.push(flags);
                Err(Errno::INVAL)
            },
            b"5.15.0",
            Some(2),
        );
        assert!(matches!(result, Err(Errno::INVAL)));
        assert_eq!(attempts.len(), 1);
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
