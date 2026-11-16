#[cfg(test)]
use std::cell::RefCell;
use std::collections::HashMap;
use std::ffi::{CStr, CString, OsStr};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use rustix::fd::OwnedFd;
use rustix::fs::{
    AtFlags, Dir, FileType, Mode, OFlags, RenameFlags, SeekFrom, fstat, mkdirat, openat,
    renameat_with, seek, statat,
};
use rustix::io::{Errno, read, write};
use serde::Deserialize;
use sha2::{Digest, Sha256};

mod inventory;
use inventory::*;

fn directory_flags() -> OFlags {
    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW
}

fn file_read_flags() -> OFlags {
    OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK
}

fn file_write_flags() -> OFlags {
    OFlags::RDWR | OFlags::CREATE | OFlags::EXCL | OFlags::CLOEXEC | OFlags::NOFOLLOW
}

fn directory_mode() -> Mode {
    Mode::RWXU
}

fn file_mode() -> Mode {
    Mode::RUSR | Mode::WUSR
}

#[derive(Debug)]
struct PathNode {
    parent: Option<Arc<PathNode>>,
    name: Option<CString>,
    fd: Arc<OwnedFd>,
    identity: Identity,
}

#[derive(Clone, Debug)]
struct Directory {
    node: Arc<PathNode>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct Identity {
    device: u64,
    inode: u64,
    kind: FileType,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct ExpectedIdentity {
    pub(crate) device: u64,
    pub(crate) inode: u64,
}

impl Identity {
    #[allow(
        clippy::cast_sign_loss,
        clippy::unnecessary_cast,
        reason = "rustix exposes platform-native stat integer types; identity comparison needs a stable unsigned form."
    )]
    fn from_stat(stat: &rustix::fs::Stat) -> Self {
        Self {
            device: stat.st_dev as u64,
            inode: stat.st_ino as u64,
            kind: FileType::from_raw_mode(stat.st_mode),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ExpectedKind {
    Directory,
    File,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExpectedInventory {
    entries: Vec<ExpectedEntry>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExpectedEntry {
    path: String,
    kind: ExpectedKind,
    identity: ExpectedEntryIdentity,
    bytes: Option<u64>,
    sha256: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct ExpectedEntryIdentity {
    device: String,
    inode: String,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ObservedKind {
    Directory,
    File,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ObservedEntry {
    kind: ObservedKind,
    identity: Identity,
    bytes: u64,
    digest: [u8; 32],
}

fn system(action: &str, error: Errno) -> String {
    format!("{action} failed: {error}")
}

fn integrity(message: &str) -> String {
    format!("publication refused: {message}; staging was retained")
}

#[cfg(test)]
type AfterFileStatHook = (usize, Box<dyn FnOnce()>);

#[cfg(test)]
thread_local! {
    static AFTER_FILE_STAT: RefCell<Option<AfterFileStatHook>> = const { RefCell::new(None) };
}

#[cfg(test)]
fn after_nth_file_stat(nth: usize, action: impl FnOnce() + 'static) {
    AFTER_FILE_STAT.with(|hook| hook.replace(Some((nth, Box::new(action)))));
}

#[cfg(test)]
thread_local! {
    static BEFORE_COMMIT: RefCell<Option<Box<dyn FnOnce()>>> = const { RefCell::new(None) };
}

#[cfg(test)]
fn before_commit_rename(action: impl FnOnce() + 'static) {
    BEFORE_COMMIT.with(|hook| hook.replace(Some(Box::new(action))));
}

#[cfg(test)]
fn run_before_commit_hook() {
    if let Some(action) = BEFORE_COMMIT.with(|hook| hook.borrow_mut().take()) {
        action();
    }
}

#[cfg(test)]
fn run_after_file_stat_hook() {
    let action = AFTER_FILE_STAT.with(|hook| {
        let mut hook = hook.borrow_mut();
        let (remaining, action) = hook.take()?;
        if remaining == 1 {
            Some(action)
        } else {
            *hook = Some((remaining - 1, action));
            None
        }
    });
    if let Some(action) = action {
        action();
    }
}

fn stat_fd(fd: &OwnedFd, action: &str) -> Result<rustix::fs::Stat, String> {
    fstat(fd).map_err(|error| system(action, error))
}

fn stat_entry(
    directory: &Directory,
    name: &CStr,
    action: &str,
) -> Result<rustix::fs::Stat, String> {
    statat(directory.node.fd.as_ref(), name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| system(action, error))
}

fn assert_identity(actual: &rustix::fs::Stat, expected: Identity) -> Result<(), String> {
    if Identity::from_stat(actual) == expected {
        Ok(())
    } else {
        Err(integrity("a retained path was replaced"))
    }
}

fn assert_expected_identity(
    actual: Identity,
    expected: ExpectedIdentity,
    label: &str,
) -> Result<(), String> {
    if actual.device == expected.device && actual.inode == expected.inode {
        Ok(())
    } else {
        Err(integrity(label))
    }
}

impl Directory {
    fn from_node(node: Arc<PathNode>) -> Self {
        Self { node }
    }

    fn ensure(&self) -> Result<(), String> {
        let mut chain = Vec::new();
        let mut current = Some(Arc::clone(&self.node));
        while let Some(node) = current {
            current = node.parent.as_ref().map(Arc::clone);
            chain.push(node);
        }
        for node in chain.iter().rev() {
            let Some(parent) = node.parent.as_ref() else {
                continue;
            };
            let Some(name) = node.name.as_ref() else {
                return Err(integrity("a retained path has no component name"));
            };
            let stat = statat(parent.fd.as_ref(), name, AtFlags::SYMLINK_NOFOLLOW)
                .map_err(|error| system("rechecking retained path", error))?;
            assert_identity(&stat, node.identity)?;
        }
        let stat = stat_fd(self.node.fd.as_ref(), "checking retained directory")?;
        assert_identity(&stat, self.node.identity)
    }

    fn open_child(&self, name: &CStr, action: &str) -> Result<Self, String> {
        self.ensure()?;
        let fd = openat(self.node.fd.as_ref(), name, directory_flags(), Mode::empty())
            .map_err(|error| system(action, error))?;
        let identity = Identity::from_stat(&stat_fd(&fd, action)?);
        if identity.kind != FileType::Directory {
            return Err(integrity("a directory entry changed type"));
        }
        Ok(Self::from_node(Arc::new(PathNode {
            parent: Some(Arc::clone(&self.node)),
            name: Some(name.to_owned()),
            fd: Arc::new(fd),
            identity,
        })))
    }

    fn create_child(&self, name: &CStr, action: &str) -> Result<Self, String> {
        self.ensure()?;
        mkdirat(self.node.fd.as_ref(), name, directory_mode())
            .map_err(|error| system(action, error))?;
        self.open_child(name, action)
    }

    fn assert_child(&self, name: &CStr, expected: Identity) -> Result<(), String> {
        self.ensure()?;
        let stat = stat_entry(self, name, "checking copied entry")?;
        assert_identity(&stat, expected)
    }
}

fn open_directory(path: &Path) -> Result<Directory, String> {
    if !path.is_absolute() {
        return Err(integrity("publisher paths must be absolute"));
    }
    let root_fd = rustix::fs::open(Path::new("/"), directory_flags(), Mode::empty())
        .map_err(|error| system("opening filesystem root", error))?;
    let root_identity = Identity::from_stat(&stat_fd(&root_fd, "checking filesystem root")?);
    let root = Directory::from_node(Arc::new(PathNode {
        parent: None,
        name: None,
        fd: Arc::new(root_fd),
        identity: root_identity,
    }));

    let mut current = root;
    for component in path.components() {
        let Component::Normal(name) = component else {
            if component == Component::RootDir {
                continue;
            }
            return Err(integrity("publisher paths cannot contain dot components"));
        };
        let name = CString::new(name.as_bytes())
            .map_err(|_| integrity("publisher paths cannot contain NUL bytes"))?;
        current = current.open_child(
            &name,
            &format!("opening retained directory component {}", name.to_string_lossy()),
        )?;
    }
    Ok(current)
}

fn split_parent(path: &Path) -> Result<(PathBuf, CString), String> {
    let name = path
        .file_name()
        .ok_or_else(|| integrity("publisher path has no final component"))?
        .as_bytes();
    let name =
        CString::new(name).map_err(|_| integrity("publisher paths cannot contain NUL bytes"))?;
    let parent = path
        .parent()
        .ok_or_else(|| integrity("publisher path has no parent directory"))?
        .to_path_buf();
    Ok((parent, name))
}

fn open_source(
    path: &Path,
    expected: Option<ExpectedIdentity>,
) -> Result<(Directory, Directory, CString), String> {
    let (parent_path, name) = split_parent(path)?;
    let parent = open_directory(&parent_path)?;
    let source = parent.open_child(&name, "opening staging directory")?;
    if let Some(expected) = expected {
        assert_expected_identity(
            source.node.identity,
            expected,
            "staging was replaced after validation",
        )?;
    }
    Ok((source, parent, name))
}

fn stage_name(destination_name: &CStr) -> Result<CString, String> {
    let mut bytes = Vec::with_capacity(destination_name.to_bytes().len() + 32);
    bytes.extend_from_slice(b".");
    bytes.extend_from_slice(destination_name.to_bytes());
    bytes.extend_from_slice(b".sytui-secure-stage");
    CString::new(bytes).map_err(|_| integrity("private staging name contains NUL bytes"))
}

fn private_stage_path(destination: &Path, name: &CStr) -> PathBuf {
    destination.with_file_name(OsStr::from_bytes(name.to_bytes()))
}

fn stage_recovery_error(error: &str, path: &Path) -> String {
    format!(
        "{error}; recovery path: {path:?}; the stage may be incomplete, moved, or replaced; inspect this path, its contents, and its parent; remove only a confirmed failed publication stage manually before retrying, and preserve any replacement or unknown entry"
    )
}

fn entry_absent(directory: &Directory, name: &CStr, label: &str) -> Result<(), String> {
    match statat(directory.node.fd.as_ref(), name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(_) => Err(integrity(label)),
        Err(Errno::NOENT) => Ok(()),
        Err(error) => Err(system("checking destination entry", error)),
    }
}

/// The rename moves whatever the private name resolved to at commit time, so a
/// writer in the destination parent could have swapped the verified stage for
/// another entry. Success requires the final name to be the retained, verified
/// directory object.
fn verify_committed_destination(
    parent: &Directory,
    name: &CStr,
    expected: Identity,
) -> Result<(), String> {
    let stat = statat(parent.node.fd.as_ref(), name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| system("verifying committed destination", error))?;
    if Identity::from_stat(&stat) != expected {
        return Err("publication committed an entry that is not the validated stage".to_owned());
    }
    Ok(())
}

fn prepare_destination(
    path: &Path,
    expected_parent: Option<ExpectedIdentity>,
) -> Result<(Directory, Directory, CString, CString), String> {
    let (parent_path, destination_name) = split_parent(path)?;
    let parent = open_directory(&parent_path)?;
    if let Some(expected) = expected_parent {
        assert_expected_identity(
            parent.node.identity,
            expected,
            "destination parent was replaced after validation",
        )?;
    }
    parent.ensure()?;
    entry_absent(&parent, &destination_name, "destination already exists")?;
    let private_name = stage_name(&destination_name)?;
    let recovery_path = private_stage_path(path, &private_name);
    entry_absent(&parent, &private_name, "private staging sibling is already in use")
        .map_err(|error| stage_recovery_error(&error, &recovery_path))?;
    mkdirat(parent.node.fd.as_ref(), &private_name, directory_mode()).map_err(|error| {
        stage_recovery_error(&system("creating private destination staging", error), &recovery_path)
    })?;
    let private = parent
        .open_child(&private_name, "opening private destination staging")
        .map_err(|error| stage_recovery_error(&error, &recovery_path))?;
    if let Err(error) = parent.assert_child(&private_name, private.node.identity) {
        return Err(stage_recovery_error(&error, &recovery_path));
    }
    Ok((private, parent, destination_name, private_name))
}

fn read_entries(directory: &Directory) -> Result<Vec<CString>, String> {
    directory.ensure()?;
    let mut stream = Dir::read_from(directory.node.fd.as_ref())
        .map_err(|error| system("reading directory", error))?;
    let mut entries = Vec::new();
    while let Some(entry) = stream.read() {
        let entry = entry.map_err(|error| system("reading directory entry", error))?;
        let name = entry.file_name();
        if name.to_bytes() == b"." || name.to_bytes() == b".." {
            continue;
        }
        entries.push(name.to_owned());
    }
    Ok(entries)
}

fn sorted_names(entries: &[CString]) -> Vec<Vec<u8>> {
    let mut names = entries.iter().map(|entry| entry.to_bytes().to_vec()).collect::<Vec<_>>();
    names.sort_unstable();
    names
}

fn relative_name(prefix: &str, name: &CStr) -> Result<String, String> {
    let name = name.to_str().map_err(|_| integrity("staging contains a non-UTF-8 entry name"))?;
    if name.is_empty() || name == "." || name == ".." || name.contains('/') {
        return Err(integrity("staging contains an invalid entry name"));
    }
    if prefix.is_empty() { Ok(name.to_owned()) } else { Ok(format!("{prefix}/{name}")) }
}

fn write_all(fd: &OwnedFd, mut bytes: &[u8]) -> Result<(), String> {
    while !bytes.is_empty() {
        let written = write(fd, bytes).map_err(|error| system("writing published file", error))?;
        if written == 0 {
            return Err(integrity("published file write made no progress"));
        }
        bytes = &bytes[written..];
    }
    Ok(())
}

fn hash_fd(fd: &OwnedFd, action: &str) -> Result<([u8; 32], u64), String> {
    seek(fd, SeekFrom::Start(0)).map_err(|error| system(action, error))?;
    let mut hasher = Sha256::new();
    let mut bytes_read = 0_u64;
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let count = read(fd, &mut buffer[..]).map_err(|error| system(action, error))?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
        bytes_read = bytes_read
            .checked_add(u64::try_from(count).map_err(|_| integrity("file size overflow"))?)
            .ok_or_else(|| integrity("file size overflow"))?;
    }
    Ok((hasher.finalize().into(), bytes_read))
}

fn copy_file(
    source: &Directory,
    destination: &Directory,
    name: &CStr,
    relative: &str,
    inventory: &HashMap<String, ObservedEntry>,
) -> Result<(), String> {
    source.ensure()?;
    destination.ensure()?;
    let expected = inventory
        .get(relative)
        .ok_or_else(|| integrity("staging file was added after validation"))?;
    if expected.kind != ObservedKind::File {
        return Err(integrity("staging file changed type after validation"));
    }
    let source_stat = stat_entry(source, name, "checking source file")?;
    let source_identity = Identity::from_stat(&source_stat);
    if source_identity != expected.identity {
        return Err(integrity("source file was replaced after validation"));
    }
    #[cfg(test)]
    run_after_file_stat_hook();
    let source_fd = openat(source.node.fd.as_ref(), name, file_read_flags(), Mode::empty())
        .map_err(|error| system("opening source file", error))?;
    let opened = Identity::from_stat(&stat_fd(&source_fd, "checking source file descriptor")?);
    if opened.kind != FileType::RegularFile || opened != expected.identity {
        return Err(integrity("source file descriptor identity changed"));
    }
    let (digest, bytes) = hash_fd(&source_fd, "hashing source file before copy")?;
    if digest != expected.digest || bytes != expected.bytes {
        return Err(integrity("source file bytes changed after validation"));
    }
    let destination_fd =
        openat(destination.node.fd.as_ref(), name, file_write_flags(), file_mode())
            .map_err(|error| system("creating private published file", error))?;
    let destination_identity =
        Identity::from_stat(&stat_fd(&destination_fd, "checking private destination file")?);
    if destination_identity.kind != FileType::RegularFile {
        return Err(integrity("private destination file changed type"));
    }
    seek(&source_fd, SeekFrom::Start(0)).map_err(|error| system("rewinding source file", error))?;
    let mut buffer = vec![0_u8; 64 * 1024];
    loop {
        let count = read(&source_fd, &mut buffer[..])
            .map_err(|error| system("copying source file", error))?;
        if count == 0 {
            break;
        }
        write_all(&destination_fd, &buffer[..count])?;
    }
    let after = Identity::from_stat(&stat_fd(&source_fd, "checking source file after copy")?);
    if after != expected.identity {
        return Err(integrity("source file was replaced during copy"));
    }
    source.assert_child(name, after)?;
    let (after_digest, after_bytes) = hash_fd(&source_fd, "rechecking source file after copy")?;
    if after_digest != expected.digest || after_bytes != expected.bytes {
        return Err(integrity("source file bytes changed during copy"));
    }
    let (destination_digest, destination_bytes) =
        hash_fd(&destination_fd, "checking private published file")?;
    if destination_digest != expected.digest || destination_bytes != expected.bytes {
        return Err(integrity("private published file bytes differ from source"));
    }
    Ok(())
}

fn copy_directory(
    source: &Directory,
    destination: &Directory,
    prefix: &str,
    inventory: &HashMap<String, ObservedEntry>,
) -> Result<(), String> {
    let entries = assert_directory_children(source, prefix, inventory)?;
    for name in &entries {
        source.ensure()?;
        destination.ensure()?;
        let relative = relative_name(prefix, name)?;
        let expected = inventory
            .get(&relative)
            .ok_or_else(|| integrity("staging directory gained an unvalidated entry"))?;
        match expected.kind {
            ObservedKind::Directory => {
                let child_source = source.open_child(name, "opening source directory")?;
                if child_source.node.identity != expected.identity {
                    return Err(integrity("source directory descriptor identity changed"));
                }
                let child_destination =
                    destination.create_child(name, "creating private destination directory")?;
                destination.assert_child(name, child_destination.node.identity)?;
                copy_directory(&child_source, &child_destination, &relative, inventory)?;
                child_source.ensure()?;
                source.assert_child(name, child_source.node.identity)?;
            }
            ObservedKind::File => {
                copy_file(source, destination, name, &relative, inventory)?;
            }
        }
    }
    assert_directory_children(source, prefix, inventory)?;
    source.ensure()?;
    destination.ensure()
}

fn verify_destination(
    destination: &Directory,
    expected: &HashMap<String, ExpectedEntry>,
) -> Result<(), String> {
    let mut observed = HashMap::new();
    scan_directory(destination, "", &mut observed)?;
    compare_inventory(&observed, expected, false)
}

pub(crate) fn publish(
    staging_path: &str,
    destination_path: &str,
    expected_staging: Option<ExpectedIdentity>,
    expected_parent: Option<ExpectedIdentity>,
    expected_inventory_json: &str,
) -> Result<(), String> {
    let expected = parse_inventory(expected_inventory_json)?;
    let staging = Path::new(staging_path);
    let destination = Path::new(destination_path);
    let (source, _source_parent, _source_name) = open_source(staging, expected_staging)?;
    let mut observed = HashMap::new();
    scan_directory(&source, "", &mut observed)?;
    compare_inventory(&observed, &expected, true)?;
    let (private, parent, destination_name, private_name) =
        prepare_destination(destination, expected_parent)?;
    let recovery_path = private_stage_path(destination, &private_name);
    let result = (|| {
        copy_directory(&source, &private, "", &observed)?;
        verify_destination(&private, &expected)?;
        private.ensure()?;
        parent.ensure()?;
        parent.assert_child(&private_name, private.node.identity)?;
        verify_destination(&private, &expected)?;
        entry_absent(&parent, &destination_name, "destination was replaced before publication")?;
        #[cfg(test)]
        run_before_commit_hook();
        renameat_with(
            parent.node.fd.as_ref(),
            &private_name,
            parent.node.fd.as_ref(),
            &destination_name,
            RenameFlags::NOREPLACE,
        )
        .map_err(|error| system("publishing final destination", error))?;
        verify_committed_destination(&parent, &destination_name, private.node.identity)
            .map_err(|error| format!("{error}; the final path {destination:?} is untrusted"))
    })();
    match result {
        Ok(()) => Ok(()),
        Err(error) => Err(stage_recovery_error(&error, &recovery_path)),
    }
}

#[cfg(test)]
mod tests;
