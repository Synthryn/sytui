use std::{fs, io, path::Path};

pub(super) fn validate_opened_path(
    root: &Path,
    path: &Path,
    root_is_file: bool,
    expected: &fs::Metadata,
    opened: &fs::Metadata,
    opened_handle: &fs::File,
) -> io::Result<()> {
    #[cfg(windows)]
    let identity_matches = same_file_identity(path, expected, opened, opened_handle)?;
    #[cfg(not(windows))]
    let identity_matches = {
        let _ = opened_handle;
        same_file_identity(expected, opened)
    };
    if !identity_matches {
        return Err(io::Error::other("source path changed while scanning"));
    }
    let canonical = fs::canonicalize(path)?;
    if (root_is_file && canonical != root) || (!root_is_file && !canonical.starts_with(root)) {
        return Err(io::Error::other("source path escaped scan root"));
    }
    Ok(())
}

#[cfg(unix)]
pub(super) fn open_file_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    fs::OpenOptions::new().read(true).custom_flags(unix_no_follow_flag()).open(path)
}

#[cfg(windows)]
pub(super) fn open_file_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;

    fs::OpenOptions::new().read(true).custom_flags(FILE_FLAG_OPEN_REPARSE_POINT).open(path)
}

#[cfg(all(not(unix), not(windows)))]
pub(super) fn open_file_nofollow(path: &Path) -> io::Result<fs::File> {
    fs::File::open(path)
}

#[cfg(unix)]
pub(super) fn open_directory_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    fs::OpenOptions::new().read(true).custom_flags(unix_no_follow_flag()).open(path)
}

#[cfg(windows)]
pub(super) fn open_directory_nofollow(path: &Path) -> io::Result<fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
    };

    fs::OpenOptions::new()
        .read(true)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
        .open(path)
}

#[cfg(all(not(unix), not(windows)))]
pub(super) fn open_directory_nofollow(path: &Path) -> io::Result<fs::File> {
    fs::File::open(path)
}

pub(super) fn read_directory(path: &Path, _handle: &fs::File) -> io::Result<fs::ReadDir> {
    fs::read_dir(path)
}

#[cfg(unix)]
const fn unix_no_follow_flag() -> i32 {
    #[cfg(any(target_os = "linux", target_os = "android"))]
    {
        0x20000
    }
    #[cfg(any(
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly"
    ))]
    {
        0x100
    }
    #[cfg(not(any(
        target_os = "linux",
        target_os = "android",
        target_os = "macos",
        target_os = "ios",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "dragonfly"
    )))]
    {
        0
    }
}

#[cfg(unix)]
pub(super) fn same_file_identity(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;

    left.dev() == right.dev() && left.ino() == right.ino()
}

#[cfg(windows)]
pub(super) fn same_file_identity(
    path: &Path,
    expected: &fs::Metadata,
    opened: &fs::Metadata,
    opened_handle: &fs::File,
) -> io::Result<bool> {
    if expected.file_type() != opened.file_type() || expected.file_type().is_symlink() {
        return Ok(false);
    }
    let current_handle =
        if opened.is_dir() { open_directory_nofollow(path)? } else { open_file_nofollow(path)? };
    Ok(windows_file_identity(opened_handle)? == windows_file_identity(&current_handle)?)
}

#[cfg(windows)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum WindowsFileIdentity {
    Extended { volume_serial_number: u64, file_id: [u8; 16] },
    Legacy { volume_serial_number: u32, file_index: u64 },
}

#[cfg(windows)]
pub(super) fn validate_windows_pre_open_identity(
    baseline_metadata: &fs::Metadata,
    baseline: &fs::File,
    opened_metadata: &fs::Metadata,
    opened: &fs::File,
) -> io::Result<()> {
    if baseline_metadata.file_type() != opened_metadata.file_type()
        || windows_file_identity(baseline)? != windows_file_identity(opened)?
    {
        return Err(io::Error::other("source path changed while scanning"));
    }
    Ok(())
}

#[cfg(windows)]
pub(super) fn windows_file_identity(file: &fs::File) -> io::Result<WindowsFileIdentity> {
    windows_file_identity_with_extended_query(file, windows_extended_file_identity)
}

#[cfg(windows)]
pub(super) fn windows_file_identity_with_extended_query(
    file: &fs::File,
    query_extended: impl FnOnce(&fs::File) -> io::Result<WindowsFileIdentity>,
) -> io::Result<WindowsFileIdentity> {
    match query_extended(file) {
        Ok(identity) => Ok(identity),
        Err(error) if windows_extended_identity_is_unsupported(&error) => {
            windows_legacy_file_identity(file)
        }
        Err(error) => Err(error),
    }
}

#[cfg(windows)]
pub(super) fn windows_extended_identity_is_unsupported(error: &io::Error) -> bool {
    use windows_sys::Win32::Foundation::{ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED};

    error
        .raw_os_error()
        .and_then(|code| u32::try_from(code).ok())
        .is_some_and(|code| matches!(code, ERROR_NOT_SUPPORTED | ERROR_INVALID_PARAMETER))
}

#[cfg(windows)]
#[expect(
    unsafe_code,
    reason = "GetFileInformationByHandleEx is the stable Windows file-identity boundary."
)]
pub(super) fn windows_extended_file_identity(file: &fs::File) -> io::Result<WindowsFileIdentity> {
    use std::{mem::size_of, os::windows::io::AsRawHandle};
    use windows_sys::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{FILE_ID_INFO, FileIdInfo, GetFileInformationByHandleEx},
    };

    let mut information = FILE_ID_INFO::default();
    let information_size = u32::try_from(size_of::<FILE_ID_INFO>())
        .map_err(|_| io::Error::other("Windows file identity buffer exceeds its API limit"))?;
    // SAFETY: `file` owns a live handle for this call, and `information` is a
    // correctly sized, writable FILE_ID_INFO destination.
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle() as HANDLE,
            FileIdInfo,
            std::ptr::from_mut(&mut information).cast(),
            information_size,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }

    Ok(WindowsFileIdentity::Extended {
        volume_serial_number: information.VolumeSerialNumber,
        file_id: information.FileId.Identifier,
    })
}

#[cfg(windows)]
#[expect(
    unsafe_code,
    reason = "GetFileInformationByHandle is the compatibility Windows file-identity boundary."
)]
pub(super) fn windows_legacy_file_identity(file: &fs::File) -> io::Result<WindowsFileIdentity> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle},
    };

    let mut information = BY_HANDLE_FILE_INFORMATION::default();
    // SAFETY: `file` owns a live handle for this call, and `information` is a
    // correctly sized, writable BY_HANDLE_FILE_INFORMATION destination.
    if unsafe {
        GetFileInformationByHandle(
            file.as_raw_handle() as HANDLE,
            std::ptr::from_mut(&mut information),
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }

    Ok(WindowsFileIdentity::Legacy {
        volume_serial_number: information.dwVolumeSerialNumber,
        file_index: windows_legacy_file_index(
            information.nFileIndexHigh,
            information.nFileIndexLow,
        ),
    })
}

#[cfg(windows)]
pub(super) fn windows_legacy_file_index(high: u32, low: u32) -> u64 {
    (u64::from(high) << 32) | u64::from(low)
}

#[cfg(all(not(unix), not(windows)))]
pub(super) fn same_file_identity(left: &fs::Metadata, right: &fs::Metadata) -> bool {
    left.file_type() == right.file_type() && left.len() == right.len()
}
