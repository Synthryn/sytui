use std::ffi::{CStr, CString};
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use rustix::fd::OwnedFd;
use rustix::fs::{
    AtFlags, Dir, FileType, Mode, OFlags, SeekFrom, fstat, mkdirat, openat, renameat, seek, statat,
    unlinkat,
};
use rustix::io::{Errno, read, write};
use sha2::{Digest, Sha256};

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

fn claim_destination(
    path: &Path,
    expected_parent: Option<ExpectedIdentity>,
) -> Result<(Directory, Directory, CString), String> {
    let (parent_path, name) = split_parent(path)?;
    let parent = open_directory(&parent_path)?;
    if let Some(expected) = expected_parent {
        assert_expected_identity(
            parent.node.identity,
            expected,
            "destination parent was replaced after validation",
        )?;
    }
    parent.ensure()?;
    if statat(parent.node.fd.as_ref(), &name, AtFlags::SYMLINK_NOFOLLOW).is_ok() {
        return Err(integrity("destination already exists"));
    }
    mkdirat(parent.node.fd.as_ref(), &name, directory_mode())
        .map_err(|error| system("claiming destination directory", error))?;
    let destination = parent.open_child(&name, "opening destination directory")?;
    Ok((destination, parent, name))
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

fn copy_file(source: &Directory, destination: &Directory, name: &CStr) -> Result<(), String> {
    source.ensure()?;
    destination.ensure()?;
    let expected_source = Identity::from_stat(&stat_entry(source, name, "validating source file")?);
    if expected_source.kind != FileType::RegularFile {
        return Err(integrity("staging contains a non-regular entry"));
    }
    let source_fd = openat(source.node.fd.as_ref(), name, file_read_flags(), Mode::empty())
        .map_err(|error| system("opening source file", error))?;
    let source_identity = Identity::from_stat(&stat_fd(&source_fd, "checking source file")?);
    if source_identity != expected_source {
        return Err(integrity("source file was replaced while opening"));
    }
    source.assert_child(name, source_identity)?;

    let destination_fd =
        openat(destination.node.fd.as_ref(), name, file_write_flags(), file_mode())
            .map_err(|error| system("creating published file", error))?;
    let (source_hash, source_size) = hash_fd(&source_fd, "reading source file")?;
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

    let source_after =
        Identity::from_stat(&stat_fd(&source_fd, "checking source file after copy")?);
    if source_after != source_identity {
        return Err(integrity("source file was replaced during publication"));
    }
    source.assert_child(name, source_identity)?;
    let (source_recheck_hash, source_recheck_size) = hash_fd(&source_fd, "rechecking source file")?;
    if source_recheck_hash != source_hash || source_recheck_size != source_size {
        return Err(integrity("source file bytes changed during publication"));
    }

    let (destination_hash, destination_size) = hash_fd(&destination_fd, "checking published file")?;
    if destination_hash != source_hash || destination_size != source_size {
        return Err(integrity("published file bytes differ from the source"));
    }
    let destination_identity =
        Identity::from_stat(&stat_fd(&destination_fd, "checking published file")?);
    destination.assert_child(name, destination_identity)?;
    Ok(())
}

fn copy_directory(source: &Directory, destination: &Directory) -> Result<(), String> {
    let entries = read_entries(source)?;
    for name in entries {
        source.ensure()?;
        destination.ensure()?;
        let source_stat = stat_entry(source, &name, "validating staging entry")?;
        let source_identity = Identity::from_stat(&source_stat);
        match source_identity.kind {
            FileType::Directory => {
                let source_child = source.open_child(&name, "opening staging child directory")?;
                let destination_child =
                    destination.create_child(&name, "creating destination child directory")?;
                copy_directory(&source_child, &destination_child)?;
                source_child.ensure()?;
                source.assert_child(&name, source_child.node.identity)?;
                destination_child.ensure()?;
                destination.assert_child(&name, destination_child.node.identity)?;
            }
            FileType::RegularFile => copy_file(source, destination, &name)?,
            FileType::Symlink => return Err(integrity("staging contains a symlink")),
            _ => return Err(integrity("staging contains an unsupported filesystem entry")),
        }
    }
    source.ensure()?;
    destination.ensure()
}

fn remove_directory_contents(directory: &Directory) -> Result<(), String> {
    let entries = read_entries(directory)?;
    for name in entries {
        directory.ensure()?;
        let stat = stat_entry(directory, &name, "validating staging cleanup entry")?;
        let identity = Identity::from_stat(&stat);
        match identity.kind {
            FileType::Directory => {
                let child = directory.open_child(&name, "opening staging cleanup directory")?;
                remove_directory_contents(&child)?;
                child.ensure()?;
                directory.assert_child(&name, child.node.identity)?;
                unlinkat(directory.node.fd.as_ref(), &name, AtFlags::REMOVEDIR)
                    .map_err(|error| system("removing staging directory", error))?;
            }
            FileType::RegularFile => {
                let fd =
                    openat(directory.node.fd.as_ref(), &name, file_read_flags(), Mode::empty())
                        .map_err(|error| system("opening staging cleanup file", error))?;
                let fd_identity =
                    Identity::from_stat(&stat_fd(&fd, "checking staging cleanup file")?);
                if fd_identity != identity {
                    return Err(integrity("staging cleanup file was replaced while opening"));
                }
                directory.assert_child(&name, fd_identity)?;
                unlinkat(directory.node.fd.as_ref(), &name, AtFlags::empty())
                    .map_err(|error| system("removing staging file", error))?;
            }
            FileType::Symlink => return Err(integrity("staging cleanup found a symlink")),
            _ => return Err(integrity("staging cleanup found an unsupported entry")),
        }
    }
    directory.ensure()
}

pub(crate) fn publish(
    staging_path: &str,
    destination_path: &str,
    expected_staging: Option<ExpectedIdentity>,
    expected_parent: Option<ExpectedIdentity>,
) -> Result<(), String> {
    let staging = Path::new(staging_path);
    let destination = Path::new(destination_path);
    let (source, source_parent, source_name) = open_source(staging, expected_staging)?;
    let (destination_root, destination_parent, destination_name) =
        claim_destination(destination, expected_parent)?;
    copy_directory(&source, &destination_root)?;
    destination_root.ensure()?;
    destination_parent.ensure()?;
    destination_parent.assert_child(&destination_name, destination_root.node.identity)?;

    remove_directory_contents(&source)?;
    source.ensure()?;
    source_parent.ensure()?;
    source_parent.assert_child(&source_name, source.node.identity)?;
    let cleanup_name_bytes =
        [vec![b'.'], source_name.to_bytes().to_vec(), b".sytui-secure-cleanup".to_vec()].concat();
    let cleanup_name = CString::new(cleanup_name_bytes)
        .map_err(|_| integrity("staging cleanup name contains NUL bytes"))?;
    if statat(source_parent.node.fd.as_ref(), &cleanup_name, AtFlags::SYMLINK_NOFOLLOW).is_ok() {
        return Err(integrity("staging cleanup name is already in use"));
    }
    renameat(
        source_parent.node.fd.as_ref(),
        &source_name,
        source_parent.node.fd.as_ref(),
        &cleanup_name,
    )
    .map_err(|error| system("detaching staging directory for cleanup", error))?;
    unlinkat(source_parent.node.fd.as_ref(), &cleanup_name, AtFlags::REMOVEDIR)
        .map_err(|error| system("removing staging directory", error))?;
    Ok(())
}
