use std::{fs, io, path::Path};

#[path = "../file_identity.rs"]
mod file_identity;

use file_identity::same_file_identity;
#[cfg(windows)]
pub(super) use file_identity::windows_file_identity;
pub(super) use file_identity::{open_directory_nofollow, open_file_nofollow};
#[cfg(all(test, windows))]
pub(super) use file_identity::{
    windows_file_identity_with_extended_query, windows_legacy_file_identity,
    windows_legacy_file_index,
};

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

pub(super) fn read_directory(path: &Path, _handle: &fs::File) -> io::Result<fs::ReadDir> {
    fs::read_dir(path)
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
