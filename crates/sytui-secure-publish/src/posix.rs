use std::collections::HashMap;
use std::ffi::{CStr, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use rustix::fd::OwnedFd;
use rustix::fs::{
    AtFlags, Dir, FileType, Mode, OFlags, RenameFlags, SeekFrom, fstat, mkdirat, openat,
    renameat_with, seek, statat, unlinkat,
};
use rustix::io::{Errno, read, write};
use serde::Deserialize;
use sha2::{Digest, Sha256};

static PRIVATE_CLEANUP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

fn directory_flags() -> OFlags {
    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW
}

fn file_read_flags() -> OFlags {
    OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW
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
    format!("{action} failed: {error}; retry after resolving the filesystem condition")
}

fn integrity(message: &str) -> String {
    format!("publication refused: {message}; staging was retained")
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

fn remember_created_entry(
    created: &mut HashMap<String, Identity>,
    path: &str,
    identity: Identity,
) -> Result<(), String> {
    if created.insert(path.to_owned(), identity).is_some() {
        return Err(integrity("publisher created a duplicate staging path"));
    }
    Ok(())
}

fn validate_private_stage(
    stage: &Directory,
    created: &HashMap<String, Identity>,
) -> Result<(), String> {
    let mut observed = HashMap::new();
    scan_directory(stage, "", &mut observed)?;
    if observed.len() != created.len()
        || created.iter().any(|(path, identity)| {
            observed.get(path).is_none_or(|entry| entry.identity != *identity)
        })
    {
        return Err(integrity("private staging differs from publisher-created entries"));
    }
    Ok(())
}

fn private_cleanup_name() -> Result<CString, String> {
    let sequence = PRIVATE_CLEANUP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    CString::new(format!(".sytui-publish-clean-{}-{sequence}", std::process::id()))
        .map_err(|_| integrity("private cleanup name is invalid"))
}

fn move_private_entry_to_cleanup_name(
    directory: &Directory,
    name: &CStr,
) -> Result<CString, String> {
    // ponytail: bounded name-collision retries; fail closed if all 16 names are occupied.
    for _ in 0..16 {
        let cleanup_name = private_cleanup_name()?;
        match renameat_with(
            directory.node.fd.as_ref(),
            name,
            directory.node.fd.as_ref(),
            &cleanup_name,
            RenameFlags::NOREPLACE,
        ) {
            Ok(()) => return Ok(cleanup_name),
            Err(Errno::EXIST) => continue,
            Err(error) => return Err(system("isolating private staging entry", error)),
        }
    }
    Err(integrity("private cleanup names are already in use"))
}

fn restore_private_entry(
    directory: &Directory,
    cleanup_name: &CStr,
    original_name: &CStr,
) -> Result<(), String> {
    renameat_with(
        directory.node.fd.as_ref(),
        cleanup_name,
        directory.node.fd.as_ref(),
        original_name,
        RenameFlags::NOREPLACE,
    )
    .map_err(|error| system("restoring private staging entry", error))
}

fn remove_private_entry(
    directory: &Directory,
    name: &CStr,
    expected: Identity,
    before_rename: impl FnOnce(),
) -> Result<(), String> {
    directory.assert_child(name, expected)?;
    before_rename();
    directory.ensure()?;
    let cleanup_name = move_private_entry_to_cleanup_name(directory, name)?;
    let cleanup_identity =
        match stat_entry(directory, &cleanup_name, "checking isolated staging entry") {
            Ok(stat) => Identity::from_stat(&stat),
            Err(error) => {
                return Err(cleanup_error(
                    error,
                    restore_private_entry(directory, &cleanup_name, name),
                ));
            }
        };
    if cleanup_identity != expected {
        return Err(cleanup_error(
            integrity("private staging entry changed during cleanup"),
            restore_private_entry(directory, &cleanup_name, name),
        ));
    }
    let flags =
        if expected.kind == FileType::Directory { AtFlags::REMOVEDIR } else { AtFlags::empty() };
    match unlinkat(directory.node.fd.as_ref(), &cleanup_name, flags) {
        Ok(()) => Ok(()),
        Err(error) => Err(cleanup_error(
            system("removing private staging entry", error),
            restore_private_entry(directory, &cleanup_name, name),
        )),
    }
}

fn remove_private_directory_contents(
    directory: &Directory,
    prefix: &str,
    created: &HashMap<String, Identity>,
) -> Result<(), String> {
    for name in read_entries(directory)? {
        directory.ensure()?;
        let relative = relative_name(prefix, &name)?;
        let identity = created
            .get(&relative)
            .copied()
            .ok_or_else(|| integrity("private staging contains an unknown entry"))?;
        directory.assert_child(&name, identity)?;
        if identity.kind == FileType::Directory {
            let child = directory.open_child(&name, "opening private staging directory")?;
            if child.node.identity != identity {
                return Err(integrity("private staging entry was replaced"));
            }
            remove_private_directory_contents(&child, &relative, created)?;
        }
        remove_private_entry(directory, &name, identity, || {})?;
    }
    directory.ensure()
}

fn remove_private_stage(
    parent: &Directory,
    name: &CStr,
    stage: &Directory,
    created: &HashMap<String, Identity>,
) -> Result<(), String> {
    parent.ensure()?;
    parent.assert_child(name, stage.node.identity)?;
    validate_private_stage(stage, created)?;
    remove_private_directory_contents(stage, "", created)?;
    stage.ensure()?;
    remove_private_entry(parent, name, stage.node.identity, || {})
}

fn cleanup_error(error: String, cleanup: Result<(), String>) -> String {
    match cleanup {
        Ok(()) => error,
        Err(cleanup_error) => {
            format!("{error}; private staging cleanup failed: {cleanup_error}")
        }
    }
}

fn entry_absent(directory: &Directory, name: &CStr, label: &str) -> Result<(), String> {
    match statat(directory.node.fd.as_ref(), name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(_) => Err(integrity(label)),
        Err(Errno::NOENT) => Ok(()),
        Err(error) => Err(system("checking destination entry", error)),
    }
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
    entry_absent(&parent, &private_name, "private staging sibling is already in use")?;
    mkdirat(parent.node.fd.as_ref(), &private_name, directory_mode())
        .map_err(|error| system("creating private destination staging", error))?;
    let private = parent.open_child(&private_name, "opening private destination staging")?;
    if let Err(error) = parent.assert_child(&private_name, private.node.identity) {
        return Err(cleanup_error(
            error,
            remove_private_stage(&parent, &private_name, &private, &HashMap::new()),
        ));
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
                let fd = openat(directory.node.fd.as_ref(), name, file_read_flags(), Mode::empty())
                    .map_err(|error| system("opening staging file", error))?;
                let opened = Identity::from_stat(&stat_fd(&fd, "checking staging file")?);
                if opened != identity {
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
    created: &mut HashMap<String, Identity>,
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
    let source_fd = openat(source.node.fd.as_ref(), name, file_read_flags(), Mode::empty())
        .map_err(|error| system("opening source file", error))?;
    let opened = Identity::from_stat(&stat_fd(&source_fd, "checking source file descriptor")?);
    if opened != expected.identity {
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
    remember_created_entry(created, relative, destination_identity)?;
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
    created: &mut HashMap<String, Identity>,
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
                remember_created_entry(created, &relative, child_destination.node.identity)?;
                destination.assert_child(name, child_destination.node.identity)?;
                copy_directory(&child_source, &child_destination, &relative, inventory, created)?;
                child_source.ensure()?;
                source.assert_child(name, child_source.node.identity)?;
            }
            ObservedKind::File => {
                copy_file(source, destination, name, &relative, inventory, created)?;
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
    let mut created = HashMap::new();
    let result = (|| {
        copy_directory(&source, &private, "", &observed, &mut created)?;
        verify_destination(&private, &expected)?;
        private.ensure()?;
        parent.ensure()?;
        parent.assert_child(&private_name, private.node.identity)?;
        verify_destination(&private, &expected)?;
        entry_absent(&parent, &destination_name, "destination was replaced before publication")?;
        renameat_with(
            parent.node.fd.as_ref(),
            &private_name,
            parent.node.fd.as_ref(),
            &destination_name,
            RenameFlags::NOREPLACE,
        )
        .map_err(|error| system("publishing final destination", error))
    })();
    match result {
        Ok(()) => Ok(()),
        Err(error) => Err(cleanup_error(
            error,
            remove_private_stage(&parent, &private_name, &private, &created),
        )),
    }
}

#[cfg(test)]
mod cleanup_tests {
    #![allow(
        clippy::expect_used,
        reason = "Filesystem setup failures make the focused cleanup security tests unusable."
    )]

    use super::*;
    use std::fs;
    use std::sync::atomic::AtomicU64;

    static TEST_CASE: AtomicU64 = AtomicU64::new(0);

    fn test_stage() -> (PathBuf, Directory, Directory, CString) {
        let root = fs::canonicalize(std::env::temp_dir())
            .expect("canonicalize test temp directory")
            .join(format!(
                "sytui-secure-publish-cleanup-test-{}-{}",
                std::process::id(),
                TEST_CASE.fetch_add(1, Ordering::Relaxed)
            ));
        fs::create_dir(&root).expect("create test root");
        let parent = open_directory(&root).expect("open test root");
        let name = CString::new("private-stage").expect("stage name is valid");
        let stage = parent.create_child(&name, "creating test stage").expect("create test stage");
        (root, parent, stage, name)
    }

    fn write_stage_file(stage: &Directory, name: &CStr, contents: &[u8]) -> Identity {
        let fd = openat(stage.node.fd.as_ref(), name, file_write_flags(), file_mode())
            .expect("create staged file");
        write_all(&fd, contents).expect("write staged file");
        Identity::from_stat(&stat_fd(&fd, "checking test file").expect("stat staged file"))
    }

    #[test]
    fn unknown_injected_child_aborts_cleanup_without_deleting_owned_entries() {
        let (root, parent, stage, stage_name) = test_stage();
        let owned_name = CString::new("owned").expect("owned name is valid");
        let owned_identity = write_stage_file(&stage, &owned_name, b"publisher-owned");
        let created = HashMap::from([("owned".to_owned(), owned_identity)]);
        fs::write(root.join("private-stage/foreign"), b"foreign-injected")
            .expect("inject foreign child");

        let result = remove_private_stage(&parent, &stage_name, &stage, &created);

        assert!(result.is_err(), "unknown child must prevent cleanup");
        assert!(root.join("private-stage").is_dir(), "the private stage must remain");
        assert_eq!(
            fs::read(root.join("private-stage/owned")).expect("read publisher file"),
            b"publisher-owned"
        );
        assert_eq!(
            fs::read(root.join("private-stage/foreign")).expect("read injected file"),
            b"foreign-injected"
        );
        drop(stage);
        drop(parent);
        fs::remove_dir_all(root).expect("remove test root");
    }

    #[test]
    fn replacement_after_identity_validation_survives_cleanup_isolation() {
        let (root, _parent, stage, _stage_name) = test_stage();
        let name = CString::new("owned").expect("owned name is valid");
        let identity = write_stage_file(&stage, &name, b"publisher-owned");
        let original_path = root.join("private-stage/owned");
        let detached_path = root.join("detached-owned");

        let result = remove_private_entry(&stage, &name, identity, || {
            fs::rename(&original_path, &detached_path).expect("detach publisher entry after check");
            fs::write(&original_path, b"foreign-replacement").expect("inject replacement");
        });

        assert!(result.is_err(), "replacement must reject cleanup");
        assert_eq!(
            fs::read(&detached_path).expect("read original publisher entry"),
            b"publisher-owned"
        );
        assert_eq!(
            fs::read(&original_path).expect("read foreign replacement"),
            b"foreign-replacement"
        );
        drop(stage);
        fs::remove_dir_all(root).expect("remove test root");
    }
}
