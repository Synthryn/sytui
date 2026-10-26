use std::{
    fs,
    io::{self, Read},
    path::Path,
};

use super::{
    ByteSpan, DEFAULT_SOURCE_GLOBS, ScanState, SourceDiagnostic, SourceDiagnosticKind, SourceFile,
    SourceScannerError, SourceScannerOptions,
    candidates::scan_file_source,
    filesystem_security::{
        open_directory_nofollow, open_file_nofollow, read_directory, validate_opened_path,
    },
    glob::{
        is_default_ignored, is_default_ignored_directory, matches_any, normalize_relative_path,
    },
    source_digest,
};

#[cfg(windows)]
use super::filesystem_security::validate_windows_pre_open_identity;

pub(super) fn scan_file_path(
    path: &Path,
    root: &Path,
    root_is_file: bool,
    identity: &str,
    options: &SourceScannerOptions,
    state: &mut ScanState,
) -> Result<(), SourceScannerError> {
    if state.stopped() {
        return Ok(());
    }
    if state.scanned_files >= options.max_files {
        state.scan_limit();
        return Ok(());
    }
    let expected = fs::symlink_metadata(path)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    if !expected.is_file() || expected.file_type().is_symlink() {
        return Ok(());
    }
    state.scanned_files += 1;
    #[cfg(windows)]
    let (baseline, baseline_metadata) = {
        let baseline = open_file_nofollow(path)
            .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
        let metadata = baseline
            .metadata()
            .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
        validate_opened_path(root, path, root_is_file, &expected, &metadata, &baseline)
            .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
        (baseline, metadata)
    };
    let file = open_file_nofollow(path)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    let opened = file
        .metadata()
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    #[cfg(windows)]
    validate_windows_pre_open_identity(&baseline_metadata, &baseline, &opened, &file)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    validate_opened_path(root, path, root_is_file, &expected, &opened, &file)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    let file_size = usize::try_from(opened.len()).unwrap_or(usize::MAX);
    // Rejected files have no retained source range.
    if file_size > options.max_file_bytes {
        if let Some(selected) = state.selected.as_mut() {
            selected.rejected_files.push((identity.to_owned(), opened.len(), 0, "file-too-large"));
        }
        state.diagnostic(SourceDiagnostic::new(
            Some(identity.to_owned()),
            None,
            SourceDiagnosticKind::FileTooLarge,
        ));
        return Ok(());
    }
    if !state.source_bytes(file_size) {
        return Ok(());
    }
    let bytes = read_file_bounded(&file, options.max_file_bytes)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    let current = fs::symlink_metadata(path)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    validate_opened_path(root, path, root_is_file, &current, &opened, &file)
        .map_err(|source| SourceScannerError::Io { path: path.to_owned(), source })?;
    if bytes.len() < file_size {
        if let Some(selected) = state.selected.as_mut() {
            selected.source_bytes -= file_size - bytes.len();
        }
    }
    if bytes.len() > file_size && !state.source_bytes(bytes.len() - file_size) {
        return Ok(());
    }
    if bytes.len() > options.max_file_bytes {
        if let Some(selected) = state.selected.as_mut() {
            selected.rejected_files.push((
                identity.to_owned(),
                opened.len(),
                bytes.len(),
                "file-too-large",
            ));
        }
        state.diagnostic(SourceDiagnostic::new(
            Some(identity.to_owned()),
            None,
            SourceDiagnosticKind::FileTooLarge,
        ));
        return Ok(());
    }
    scan_file_bytes(identity, opened.len(), &bytes, options, state);
    Ok(())
}

fn scan_file_bytes(
    identity: &str,
    observed_bytes: u64,
    bytes: &[u8],
    options: &SourceScannerOptions,
    state: &mut ScanState,
) {
    let source = match std::str::from_utf8(bytes) {
        Ok(source) => source,
        Err(error) => {
            if let Some(selected) = state.selected.as_mut() {
                selected.rejected_files.push((
                    identity.to_owned(),
                    observed_bytes,
                    bytes.len(),
                    "invalid-utf8",
                ));
            }
            let end = error
                .error_len()
                .and_then(|length| error.valid_up_to().checked_add(length))
                .unwrap_or(bytes.len());
            state.diagnostic(SourceDiagnostic::new(
                Some(identity.to_owned()),
                ByteSpan::new(error.valid_up_to(), end),
                SourceDiagnosticKind::InvalidUtf8,
            ));
            return;
        }
    };
    state.files.push(SourceFile::new(identity.to_owned(), bytes.len(), source_digest(bytes)));
    scan_file_source(identity, source, options, state);
}

pub(super) fn read_file_bounded(file: &fs::File, max_file_bytes: usize) -> io::Result<Vec<u8>> {
    let read_limit = u64::try_from(max_file_bytes).unwrap_or(u64::MAX).saturating_add(1);
    let mut bytes = Vec::with_capacity(max_file_bytes.min(64 * 1024));
    file.take(read_limit).read_to_end(&mut bytes)?;
    Ok(bytes)
}

pub(super) fn collect_files(
    root: &Path,
    root_canonical: &Path,
    directory: &Path,
    options: &SourceScannerOptions,
    state: &mut ScanState,
    depth: usize,
) -> Result<(), SourceScannerError> {
    if state.stopped() {
        return Ok(());
    }
    let expected = fs::symlink_metadata(directory)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    if expected.file_type().is_symlink() || !expected.is_dir() {
        return Err(SourceScannerError::Io {
            path: directory.to_owned(),
            source: io::Error::other("source directory was replaced while scanning"),
        });
    }
    #[cfg(windows)]
    let (baseline, baseline_metadata) = {
        let baseline = open_directory_nofollow(directory)
            .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
        let metadata = baseline
            .metadata()
            .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
        validate_opened_path(root_canonical, directory, false, &expected, &metadata, &baseline)
            .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
        (baseline, metadata)
    };
    let handle = open_directory_nofollow(directory)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    let opened = handle
        .metadata()
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    #[cfg(windows)]
    validate_windows_pre_open_identity(&baseline_metadata, &baseline, &opened, &handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    validate_opened_path(root_canonical, directory, false, &expected, &opened, &handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;

    let Some(mut entries) = collect_directory_entries(directory, &handle, options, state)? else {
        return Ok(());
    };
    let current = fs::symlink_metadata(directory)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    validate_opened_path(root_canonical, directory, false, &current, &opened, &handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    entries.sort_by_key(std::fs::DirEntry::file_name);
    for entry in entries {
        if state.stopped() {
            return Ok(());
        }
        let file_type = entry.file_type().map_err(|source| SourceScannerError::Io {
            path: directory.join(entry.file_name()),
            source,
        })?;
        if file_type.is_symlink() {
            continue;
        }
        let path = directory.join(entry.file_name());
        let relative = path
            .strip_prefix(root)
            .map_err(|_| SourceScannerError::InvalidRoot(root.to_owned()))?;
        let identity = match normalize_relative_path(relative, options.max_path_bytes) {
            Ok(Some(identity)) => identity,
            Ok(None) => {
                if state.selected.is_some() {
                    state.scan_limit();
                    return Ok(());
                }
                continue;
            }
            Err(()) => {
                state.scan_limit();
                return Ok(());
            }
        };
        if file_type.is_dir() {
            if is_default_ignored_directory(&identity)
                || matches_any(options.ignore_globs.iter(), &identity)
            {
                continue;
            }
            if depth >= options.max_directory_depth {
                state.scan_limit();
                return Ok(());
            }
            collect_files(root, root_canonical, &path, options, state, depth + 1)?;
        } else if file_type.is_file()
            && !is_default_ignored(&identity)
            && !matches_any(options.ignore_globs.iter(), &identity)
            && matches_source_globs(options, &identity)
        {
            scan_file_path(&path, root_canonical, false, &identity, options, state)?;
        }
    }
    Ok(())
}

fn collect_directory_entries(
    directory: &Path,
    handle: &fs::File,
    options: &SourceScannerOptions,
    state: &mut ScanState,
) -> Result<Option<Vec<fs::DirEntry>>, SourceScannerError> {
    let mut entries = Vec::new();
    let iterator = read_directory(directory, handle)
        .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?;
    for entry in iterator {
        if !state.visited_entry() {
            return Ok(None);
        }
        if entries.len() >= options.max_directory_entries {
            state.scan_limit();
            return Ok(None);
        }
        entries.push(
            entry
                .map_err(|source| SourceScannerError::Io { path: directory.to_owned(), source })?,
        );
    }
    Ok(Some(entries))
}

pub(super) fn matches_source_globs(options: &SourceScannerOptions, identity: &str) -> bool {
    if options.source_globs.is_empty() {
        matches_any(DEFAULT_SOURCE_GLOBS.iter().copied(), identity)
    } else {
        matches_any(options.source_globs.iter(), identity)
    }
}

pub(crate) fn implementation_identity() -> Result<u64, SourceScannerError> {
    use std::sync::OnceLock;
    static IDENTITY: OnceLock<Result<u64, (bool, String)>> = OnceLock::new();
    IDENTITY
        .get_or_init(|| {
            hash_implementation().map_err(|error| {
                (
                    matches!(&error, SourceScannerError::Admission { limit: true, .. }),
                    error.to_string(),
                )
            })
        })
        .clone()
        .map_err(|(limit, message)| SourceScannerError::Admission { limit, message })
}

fn hash_implementation() -> Result<u64, SourceScannerError> {
    let path = std::env::current_exe()
        .map_err(|source| SourceScannerError::Io { path: std::path::PathBuf::new(), source })?;
    let failure = |source| SourceScannerError::Io { path: path.clone(), source };
    let root = fs::canonicalize(&path).map_err(failure)?;
    let expected = fs::symlink_metadata(&path).map_err(failure)?;
    #[cfg(windows)]
    let (baseline, baseline_metadata) = {
        let file = open_file_nofollow(&path).map_err(failure)?;
        let metadata = file.metadata().map_err(failure)?;
        validate_opened_path(&root, &path, true, &expected, &metadata, &file).map_err(failure)?;
        (file, metadata)
    };
    let mut file = open_file_nofollow(&path).map_err(failure)?;
    let opened = file.metadata().map_err(failure)?;
    #[cfg(windows)]
    validate_windows_pre_open_identity(&baseline_metadata, &baseline, &opened, &file)
        .map_err(failure)?;
    validate_opened_path(&root, &path, true, &expected, &opened, &file).map_err(failure)?;
    if !opened.is_file() || expected.file_type().is_symlink() {
        return Err(failure(io::Error::other(
            "style scanner implementation is not a regular file",
        )));
    }
    if opened.len() > 134_217_728 {
        return Err(SourceScannerError::Admission {
            limit: true,
            message: "style scanner implementation exceeds its identity byte limit".to_owned(),
        });
    }
    let modified = opened.modified().map_err(failure)?;
    let mut reader = (&mut file).take(134_217_729);
    let mut buffer = [0_u8; 8192];
    let mut bytes = 0_usize;
    let mut digest = super::SOURCE_SCAN_HASH_OFFSET;
    loop {
        let count = reader.read(&mut buffer).map_err(failure)?;
        if count == 0 {
            break;
        }
        bytes =
            bytes.checked_add(count).filter(|bytes| *bytes <= 134_217_728).ok_or_else(|| {
                SourceScannerError::Admission {
                    limit: true,
                    message: "style scanner implementation exceeds its identity byte limit"
                        .to_owned(),
                }
            })?;
        digest = super::update_scan_digest(digest, &buffer[..count]);
    }
    let current = fs::symlink_metadata(&path).map_err(failure)?;
    validate_opened_path(&root, &path, true, &current, &opened, &file).map_err(failure)?;
    if u64::try_from(bytes).ok() != Some(opened.len())
        || current.len() != opened.len()
        || current.modified().map_err(failure)? != modified
    {
        return Err(failure(io::Error::other(
            "style scanner implementation changed while hashing",
        )));
    }
    Ok(if digest == 0 { 1 } else { digest })
}
