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

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn parse_digest(value: &str) -> Result<[u8; 32], String> {
    let bytes = value.as_bytes();
    if bytes.len() != 64 {
        return Err(integrity("expected inventory digest is not SHA-256"));
    }
    let mut digest = [0_u8; 32];
    for (slot, pair) in digest.iter_mut().zip(bytes.chunks_exact(2)) {
        let high = hex_nibble(pair[0])
            .ok_or_else(|| integrity("expected inventory digest is not hexadecimal"))?;
        let low = hex_nibble(pair[1])
            .ok_or_else(|| integrity("expected inventory digest is not hexadecimal"))?;
        *slot = (high << 4) | low;
    }
    Ok(digest)
}

fn parse_entry_identity(value: &ExpectedEntryIdentity) -> Result<(u64, u64), String> {
    let device = value
        .device
        .parse::<u64>()
        .map_err(|_| integrity("expected inventory device identity is invalid"))?;
    let inode = value
        .inode
        .parse::<u64>()
        .map_err(|_| integrity("expected inventory inode identity is invalid"))?;
    Ok((device, inode))
}

fn parse_inventory(value: &str) -> Result<HashMap<String, ExpectedEntry>, String> {
    let inventory: ExpectedInventory =
        serde_json::from_str(value).map_err(|_| integrity("expected inventory is invalid"))?;
    if inventory.entries.is_empty() {
        return Err(integrity("expected inventory is empty"));
    }
    let mut expected = HashMap::new();
    for entry in inventory.entries {
        let _ = parse_entry_identity(&entry.identity)?;
        if entry.path.is_empty()
            || entry.path.starts_with('/')
            || entry.path.ends_with('/')
            || entry.path.split('/').any(|part| part.is_empty() || part == "." || part == "..")
        {
            return Err(integrity("expected inventory contains an invalid path"));
        }
        match entry.kind {
            ExpectedKind::Directory if entry.bytes.is_some() || entry.sha256.is_some() => {
                return Err(integrity("expected directory inventory entry has file metadata"));
            }
            ExpectedKind::File => {
                let bytes = entry
                    .bytes
                    .ok_or_else(|| integrity("expected file inventory entry has no size"))?;
                let digest = entry
                    .sha256
                    .as_deref()
                    .ok_or_else(|| integrity("expected file inventory entry has no digest"))?;
                parse_digest(digest)?;
                if bytes > i64::MAX as u64 {
                    return Err(integrity("expected file inventory size is too large"));
                }
            }
            ExpectedKind::Directory => {}
        }
        if expected.insert(entry.path.clone(), entry).is_some() {
            return Err(integrity("expected inventory contains a duplicate path"));
        }
    }
    Ok(expected)
}

fn observed_kind(kind: FileType) -> Result<ObservedKind, String> {
    match kind {
        FileType::Directory => Ok(ObservedKind::Directory),
        FileType::RegularFile => Ok(ObservedKind::File),
        FileType::Symlink => Err(integrity("staging contains a symlink")),
        _ => Err(integrity("staging contains an unsupported filesystem entry")),
    }
}

fn scan_directory(
    directory: &Directory,
    prefix: &str,
    observed: &mut HashMap<String, ObservedEntry>,
) -> Result<(), String> {
    let entries = read_entries(directory)?;
    let before_names = sorted_names(&entries);
    for name in &entries {
        directory.ensure()?;
        let relative = relative_name(prefix, name)?;
        let stat = stat_entry(directory, name, "validating staging entry")?;
        let identity = Identity::from_stat(&stat);
        match observed_kind(identity.kind)? {
            ObservedKind::Directory => {
                let child = directory.open_child(name, "opening staging directory")?;
                if child.node.identity != identity {
                    return Err(integrity("staging directory descriptor identity changed"));
                }
                if observed
                    .insert(
                        relative.clone(),
                        ObservedEntry {
                            kind: ObservedKind::Directory,
                            identity,
                            bytes: 0,
                            digest: [0; 32],
                        },
                    )
                    .is_some()
                {
                    return Err(integrity("staging inventory contains a duplicate path"));
                }
                scan_directory(&child, &relative, observed)?;
                child.ensure()?;
                directory.assert_child(name, child.node.identity)?;
            }
            ObservedKind::File => {
                #[cfg(test)]
                run_after_file_stat_hook();
                let fd = openat(directory.node.fd.as_ref(), name, file_read_flags(), Mode::empty())
                    .map_err(|error| system("opening staging file", error))?;
                let opened = Identity::from_stat(&stat_fd(&fd, "checking staging file")?);
                if opened.kind != FileType::RegularFile || opened != identity {
                    return Err(integrity("staging file was replaced while opening"));
                }
                let (digest, bytes) = hash_fd(&fd, "hashing staging file")?;
                let after = Identity::from_stat(&stat_fd(&fd, "checking staging file after hash")?);
                if after != opened {
                    return Err(integrity("staging file was replaced while hashing"));
                }
                directory.assert_child(name, opened)?;
                if observed
                    .insert(
                        relative,
                        ObservedEntry { kind: ObservedKind::File, identity: opened, bytes, digest },
                    )
                    .is_some()
                {
                    return Err(integrity("staging inventory contains a duplicate path"));
                }
            }
        }
    }
    directory.ensure()?;
    if sorted_names(&read_entries(directory)?) != before_names {
        return Err(integrity("staging inventory changed during validation"));
    }
    Ok(())
}

fn compare_inventory(
    observed: &HashMap<String, ObservedEntry>,
    expected: &HashMap<String, ExpectedEntry>,
    compare_identity: bool,
) -> Result<(), String> {
    if observed.len() != expected.len() {
        return Err(integrity("staging inventory differs from the validated closure"));
    }
    for (path, expected_entry) in expected {
        let Some(actual) = observed.get(path) else {
            return Err(integrity("staging inventory is missing a validated entry"));
        };
        if compare_identity {
            let (device, inode) = parse_entry_identity(&expected_entry.identity)?;
            if actual.identity.device != device || actual.identity.inode != inode {
                return Err(integrity(
                    "staging inventory entry identity differs from the validated closure",
                ));
            }
        }
        match (&expected_entry.kind, actual.kind) {
            (ExpectedKind::Directory, ObservedKind::Directory) => {}
            (ExpectedKind::File, ObservedKind::File) => {
                let bytes =
                    expected_entry.bytes.ok_or_else(|| integrity("expected file size missing"))?;
                let digest = parse_digest(
                    expected_entry
                        .sha256
                        .as_deref()
                        .ok_or_else(|| integrity("expected file digest missing"))?,
                )?;
                if actual.bytes != bytes || actual.digest != digest {
                    return Err(integrity("staging file bytes differ from the validated closure"));
                }
            }
            _ => return Err(integrity("staging inventory entry changed type")),
        }
    }
    Ok(())
}

fn direct_child_count(inventory: &HashMap<String, ObservedEntry>, prefix: &str) -> usize {
    inventory
        .keys()
        .filter(|path| {
            let parent = path.rsplit_once('/').map_or("", |(parent, _)| parent);
            parent == prefix
        })
        .count()
}

fn assert_directory_children(
    directory: &Directory,
    prefix: &str,
    inventory: &HashMap<String, ObservedEntry>,
) -> Result<Vec<CString>, String> {
    let entries = read_entries(directory)?;
    if entries.len() != direct_child_count(inventory, prefix) {
        return Err(integrity("staging directory gained or lost an entry"));
    }
    for name in &entries {
        let relative = relative_name(prefix, name)?;
        let Some(expected) = inventory.get(&relative) else {
            return Err(integrity("staging directory gained an unvalidated entry"));
        };
        let stat = stat_entry(directory, name, "checking staging inventory entry")?;
        let actual = Identity::from_stat(&stat);
        if actual != expected.identity {
            return Err(integrity("staging inventory entry was replaced after validation"));
        }
    }
    Ok(entries)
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
mod tests {
    #![allow(
        clippy::expect_used,
        clippy::unwrap_used,
        reason = "focused filesystem race tests require concise setup assertions"
    )]

    use std::fs;
    use std::os::unix::fs::{FileTypeExt, MetadataExt};
    use std::path::{Path, PathBuf};
    use std::process::{Child, Command, Stdio};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::{Duration, Instant};

    use sha2::{Digest, Sha256};

    use super::*;

    const TEST_CHILD_ENV: &str = "SYTUI_1904_POSIX_FIFO_CHILD";
    static CASE: AtomicUsize = AtomicUsize::new(0);

    struct Case(PathBuf);

    impl Case {
        fn try_create(root: PathBuf) -> std::io::Result<Self> {
            fs::create_dir(&root)?;
            Ok(Self(root))
        }

        fn new() -> Self {
            let temp = fs::canonicalize(std::env::temp_dir()).expect("canonicalize temp directory");
            let root = temp.join(format!(
                "sytui-1904-publisher-{}-{}",
                std::process::id(),
                CASE.fetch_add(1, Ordering::Relaxed)
            ));
            Self::try_create(root).expect("create publisher test directory")
        }
    }

    impl Drop for Case {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[derive(Debug, Eq, PartialEq)]
    enum ChildResult {
        Completed(bool),
        TimedOut,
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "The supervisor deadline bounds only a test child that can block on a FIFO."
    )]
    fn wait_for_child(child: &mut Child) -> ChildResult {
        let deadline = Instant::now() + Duration::from_millis(1_500);
        loop {
            if let Some(status) = child.try_wait().expect("check FIFO test child") {
                return ChildResult::Completed(status.success());
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                return ChildResult::TimedOut;
            }
            std::thread::yield_now();
        }
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "A private environment selector keeps the FIFO regression running only in its supervised child."
    )]
    fn run_fifo_test(test_name: &str, stat_number: usize) {
        if let Some(root) = std::env::var_os(TEST_CHILD_ENV) {
            run_fifo_replacement(Path::new(&root), stat_number);
            return;
        }
        let case = Case::new();
        let mut child = Command::new(std::env::current_exe().expect("current test executable"))
            .args(["--exact", test_name, "--nocapture"])
            .env(TEST_CHILD_ENV, &case.0)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn FIFO test child");
        assert_eq!(wait_for_child(&mut child), ChildResult::Completed(true));
    }

    fn create_fifo(path: &Path) {
        let status =
            Command::new("/usr/bin/mkfifo").arg(path).status().expect("create FIFO fixture");
        assert!(status.success(), "mkfifo failed for {path:?}");
    }

    fn replace_with_fifo(path: &Path, saved: &Path) {
        fs::rename(path, saved).expect("preserve original staged file");
        create_fifo(path);
    }

    fn run_fifo_replacement(root: &Path, stat_number: usize) {
        let staging = root.join("staging");
        let file = staging.join("payload");
        let saved = staging.join("payload.saved");
        let destination = root.join("destination");
        fs::create_dir(&staging).expect("create staging directory");
        fs::write(&file, b"validated payload").expect("write staged file");

        let metadata = fs::symlink_metadata(&file).expect("stat staged file");
        let bytes = fs::read(&file).expect("read staged fixture");
        let digest = Sha256::digest(&bytes);
        let inventory = serde_json::json!({
            "entries": [{
                "path": "payload",
                "kind": "file",
                "identity": {
                    "device": metadata.dev().to_string(),
                    "inode": metadata.ino().to_string(),
                },
                "bytes": bytes.len(),
                "sha256": format!("{digest:x}"),
            }]
        })
        .to_string();

        let hook_file = file.clone();
        let hook_saved = saved.clone();
        after_nth_file_stat(stat_number, move || replace_with_fifo(&hook_file, &hook_saved));
        let result = publish(
            staging.to_str().expect("staging path"),
            destination.to_str().expect("destination path"),
            None,
            None,
            &inventory,
        );

        assert!(result.is_err(), "publication accepted a FIFO replacement");
        assert_eq!(fs::read(saved).expect("read preserved original"), b"validated payload");
        assert!(fs::symlink_metadata(file).expect("stat FIFO replacement").file_type().is_fifo());
        assert!(!destination.exists());
        assert!(staging.exists());
    }

    #[test]
    fn scan_directory_refuses_fifo_replacement_after_stat() {
        run_fifo_test("posix::tests::scan_directory_refuses_fifo_replacement_after_stat", 1);
    }

    #[test]
    fn copy_file_refuses_fifo_replacement_after_stat() {
        run_fifo_test("posix::tests::copy_file_refuses_fifo_replacement_after_stat", 2);
    }

    #[test]
    fn commit_rejects_a_stage_swapped_after_the_last_verification() {
        let case = Case::new();
        let staging = case.0.join("staging");
        let destination = case.0.join("destination");
        let stage = case.0.join(".destination.sytui-secure-stage");
        let detached = case.0.join("detached-stage");
        fs::create_dir(&staging).expect("create staging directory");
        fs::write(staging.join("payload"), b"validated payload").expect("write staged file");
        let metadata = fs::symlink_metadata(staging.join("payload")).expect("stat staged file");
        let digest = Sha256::digest(b"validated payload");
        let inventory = serde_json::json!({
            "entries": [{
                "path": "payload",
                "kind": "file",
                "identity": {
                    "device": metadata.dev().to_string(),
                    "inode": metadata.ino().to_string(),
                },
                "bytes": 17,
                "sha256": format!("{digest:x}"),
            }]
        })
        .to_string();

        let (hook_stage, hook_detached) = (stage, detached.clone());
        before_commit_rename(move || {
            fs::rename(&hook_stage, &hook_detached).expect("detach verified stage");
            std::os::unix::fs::symlink("/", &hook_stage).expect("plant symlink at stage name");
        });
        let result = publish(
            staging.to_str().expect("staging path"),
            destination.to_str().expect("destination path"),
            None,
            None,
            &inventory,
        );

        let error = result.expect_err("publication accepted a swapped stage");
        assert!(error.contains("not the validated stage"), "unexpected error {error}");
        assert!(error.contains("untrusted"), "unexpected error {error}");
        assert_eq!(
            fs::read(detached.join("payload")).expect("read detached original"),
            b"validated payload"
        );
    }

    #[test]
    fn case_creation_preserves_an_existing_directory() {
        let temp = fs::canonicalize(std::env::temp_dir()).expect("canonicalize temp directory");
        let root = loop {
            let candidate = temp.join(format!(
                "sytui-1904-case-collision-{}-{}",
                std::process::id(),
                CASE.fetch_add(1, Ordering::Relaxed)
            ));
            match fs::create_dir(&candidate) {
                Ok(()) => break candidate,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => assert_eq!(
                    error.kind(),
                    std::io::ErrorKind::AlreadyExists,
                    "create collision fixture"
                ),
            }
        };
        let marker = root.join("owner-marker");
        fs::write(&marker, b"keep").expect("write collision marker");

        let result = Case::try_create(root.clone());
        let refused = matches!(
            &result,
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists
        );
        drop(result);
        let preserved = fs::read(&marker).ok().as_deref() == Some(b"keep");
        let _ = fs::remove_dir_all(&root);

        assert!(refused, "case creation accepted an existing directory");
        assert!(preserved, "case creation removed the existing directory");
    }
}
