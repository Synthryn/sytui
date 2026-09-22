use std::ffi::{CStr, CString};
#[cfg(target_os = "linux")]
use std::fs::read_link;
use std::os::unix::ffi::OsStrExt;
use std::path::{Component, Path};
use std::sync::Arc;

use rustix::fd::OwnedFd;
use rustix::fs::{
    AtFlags, FileType, Mode, OFlags, RenameFlags, fstat, openat, renameat_with, statat,
};
use rustix::io::Errno;

use crate::{ExpectedIdentity, RetirementOutcome};

fn directory_flags() -> OFlags {
    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC | OFlags::NOFOLLOW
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

struct RetireRequest<'a> {
    source_parent: &'a Path,
    source_name: &'a str,
    source_identity: ExpectedIdentity,
    stage_parent: &'a Path,
    stage_name: &'a str,
    parent_identity: ExpectedIdentity,
    stage_identity: ExpectedIdentity,
    authority_root: &'a Path,
    root_identity: ExpectedIdentity,
}

struct RemoveRequest<'a> {
    parent_path: &'a Path,
    name: &'a str,
    expected_identity: ExpectedIdentity,
    expected_links: u64,
    parent_identity: ExpectedIdentity,
    authority_root: &'a Path,
    root_identity: ExpectedIdentity,
}

impl Identity {
    #[expect(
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

impl Directory {
    fn from_node(node: Arc<PathNode>) -> Self {
        Self { node }
    }

    fn ensure(&self) -> Result<(), ()> {
        let mut chain = Vec::new();
        let mut current = Some(Arc::clone(&self.node));
        while let Some(node) = current {
            current = node.parent.as_ref().map(Arc::clone);
            chain.push(node);
        }
        for node in chain.iter().rev() {
            let Some(parent) = node.parent.as_ref() else { continue };
            let Some(name) = node.name.as_ref() else { return Err(()) };
            let stat =
                statat(parent.fd.as_ref(), name, AtFlags::SYMLINK_NOFOLLOW).map_err(|_| ())?;
            if Identity::from_stat(&stat) != node.identity {
                return Err(());
            }
        }
        let stat = fstat(self.node.fd.as_ref()).map_err(|_| ())?;
        if Identity::from_stat(&stat) == self.node.identity { Ok(()) } else { Err(()) }
    }

    fn open_child(&self, name: &CStr) -> Result<Self, ()> {
        self.ensure()?;
        let fd = openat(self.node.fd.as_ref(), name, directory_flags(), Mode::empty())
            .map_err(|_| ())?;
        let identity = Identity::from_stat(&fstat(&fd).map_err(|_| ())?);
        if identity.kind != FileType::Directory {
            return Err(());
        }
        Ok(Self::from_node(Arc::new(PathNode {
            parent: Some(Arc::clone(&self.node)),
            name: Some(name.to_owned()),
            fd: Arc::new(fd),
            identity,
        })))
    }
}

fn open_directory(path: &Path) -> Result<Directory, ()> {
    if !path.is_absolute() {
        return Err(());
    }
    let root_fd =
        rustix::fs::open(Path::new("/"), directory_flags(), Mode::empty()).map_err(|_| ())?;
    let root_identity = Identity::from_stat(&fstat(&root_fd).map_err(|_| ())?);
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
            return Err(());
        };
        let name = CString::new(name.as_bytes()).map_err(|_| ())?;
        current = current.open_child(&name)?;
    }
    Ok(current)
}

#[cfg(target_os = "linux")]
fn descriptor_authority_path(path: &Path) -> bool {
    let mut components = path.components();
    let root = components.next();
    let first = components.next();
    let second = components.next();
    let third = components.next();
    let descriptor = components.next();
    root == Some(Component::RootDir)
        && first == Some(Component::Normal(std::ffi::OsStr::new("proc")))
        && second == Some(Component::Normal(std::ffi::OsStr::new("self")))
        && third == Some(Component::Normal(std::ffi::OsStr::new("fd")))
        && descriptor
            .and_then(|component| match component {
                Component::Normal(value) => value.to_str(),
                _ => None,
            })
            .is_some_and(|value| {
                !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
            })
        && components.next().is_none()
}

fn open_retained_directory(
    path: &Path,
    expected: ExpectedIdentity,
) -> Result<Directory, RetirementOutcome> {
    #[cfg(target_os = "linux")]
    let directory = {
        if !descriptor_authority_path(path) {
            return Err(RetirementOutcome::Unsupported);
        }
        let fd = rustix::fs::open(
            path,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|error| classify_retirement_error(error, None))?;
        let identity = Identity::from_stat(
            &fstat(&fd).map_err(|error| classify_retirement_error(error, None))?,
        );
        Directory::from_node(Arc::new(PathNode {
            parent: None,
            name: None,
            fd: Arc::new(fd),
            identity,
        }))
    };
    #[cfg(target_os = "macos")]
    let directory = open_directory(path).map_err(|()| RetirementOutcome::Retryable)?;
    directory.ensure().map_err(|()| RetirementOutcome::Retryable)?;
    let identity = directory.node.identity;
    if identity.kind != FileType::Directory {
        return Err(RetirementOutcome::Conflict {
            device: Some(identity.device),
            inode: Some(identity.inode),
        });
    }
    if identity.device != expected.device || identity.inode != expected.inode {
        return Err(RetirementOutcome::Conflict {
            device: Some(identity.device),
            inode: Some(identity.inode),
        });
    }
    Ok(directory)
}

fn open_authority_root(
    path: &Path,
    expected: ExpectedIdentity,
) -> Result<Directory, RetirementOutcome> {
    #[cfg(target_os = "linux")]
    if !descriptor_authority_path(path) {
        let directory = open_directory(path).map_err(|_| RetirementOutcome::Unsupported)?;
        directory.ensure().map_err(|_| RetirementOutcome::Retryable)?;
        let identity = directory.node.identity;
        if identity.kind != FileType::Directory
            || identity.device != expected.device
            || identity.inode != expected.inode
        {
            return Err(RetirementOutcome::Conflict {
                device: Some(identity.device),
                inode: Some(identity.inode),
            });
        }
        return Ok(directory);
    }
    open_retained_directory(path, expected)
}

fn authority_target(path: &Path) -> Result<std::path::PathBuf, RetirementOutcome> {
    #[cfg(target_os = "linux")]
    if descriptor_authority_path(path) {
        return read_link(path).map_err(|_| RetirementOutcome::Unsupported);
    }
    if path.is_absolute()
        && path
            .components()
            .all(|component| !matches!(component, Component::CurDir | Component::ParentDir))
    {
        return Ok(path.to_path_buf());
    }
    Err(RetirementOutcome::Unsupported)
}

fn authority_is_below(root: &Path, candidate: &Path) -> bool {
    candidate == root || candidate.starts_with(root)
}

fn classify_retirement_error(error: Errno, identity: Option<Identity>) -> RetirementOutcome {
    if error == Errno::NOENT {
        return RetirementOutcome::Missing;
    }
    if error == Errno::EXIST {
        return RetirementOutcome::Conflict {
            device: identity.map(|value| value.device),
            inode: identity.map(|value| value.inode),
        };
    }
    if error == Errno::NOTSUP || error == Errno::OPNOTSUPP || error == Errno::NOSYS {
        return RetirementOutcome::Unsupported;
    }
    RetirementOutcome::Retryable
}

#[expect(
    clippy::too_many_arguments,
    reason = "The private descriptor seam carries both directory authorities and entry identities."
)]
pub(crate) fn retire(
    source_parent: &Path,
    source_name: &str,
    source_identity: ExpectedIdentity,
    stage_parent: &Path,
    stage_name: &str,
    parent_identity: ExpectedIdentity,
    stage_identity: ExpectedIdentity,
    authority_root: &Path,
    root_identity: ExpectedIdentity,
) -> RetirementOutcome {
    retire_with_rename(
        &RetireRequest {
            source_parent,
            source_name,
            source_identity,
            stage_parent,
            stage_name,
            parent_identity,
            stage_identity,
            authority_root,
            root_identity,
        },
        |source_parent, source_name, stage_parent, stage_name| {
            renameat_with(
                source_parent,
                source_name,
                stage_parent,
                stage_name,
                RenameFlags::NOREPLACE,
            )
        },
    )
}

fn retire_with_rename<F>(request: &RetireRequest<'_>, rename: F) -> RetirementOutcome
where
    F: FnOnce(&OwnedFd, &CStr, &OwnedFd, &CStr) -> Result<(), Errno>,
{
    let RetireRequest {
        source_parent,
        source_name,
        source_identity,
        stage_parent,
        stage_name,
        parent_identity,
        stage_identity,
        authority_root,
        root_identity,
    } = *request;
    let source_name = match CString::new(source_name) {
        Ok(name) if !name.as_bytes().is_empty() && !name.as_bytes().contains(&b'/') => name,
        _ => return RetirementOutcome::Unsupported,
    };
    let stage_name = match CString::new(stage_name) {
        Ok(name) if !name.as_bytes().is_empty() && !name.as_bytes().contains(&b'/') => name,
        _ => return RetirementOutcome::Unsupported,
    };
    let root = match open_authority_root(authority_root, root_identity) {
        Ok(root) => root,
        Err(outcome) => return outcome,
    };
    let root_target = match authority_target(authority_root) {
        Ok(target) => target,
        Err(outcome) => return outcome,
    };
    let source_target = match authority_target(source_parent) {
        Ok(target) => target,
        Err(outcome) => return outcome,
    };
    let stage_target = match authority_target(stage_parent) {
        Ok(target) => target,
        Err(outcome) => return outcome,
    };
    if !authority_is_below(&root_target, &source_target)
        || !authority_is_below(&root_target, &stage_target)
    {
        return RetirementOutcome::Unsupported;
    }
    if root.ensure().is_err() {
        return RetirementOutcome::Retryable;
    }
    let source_parent = match open_retained_directory(source_parent, parent_identity) {
        Ok(parent) => parent,
        Err(outcome) => return outcome,
    };
    let stage_parent = match open_retained_directory(stage_parent, stage_identity) {
        Ok(parent) => parent,
        Err(outcome) => return outcome,
    };
    let source_stat =
        match statat(source_parent.node.fd.as_ref(), &source_name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => stat,
            Err(error) => return classify_retirement_error(error, None),
        };
    let source = Identity::from_stat(&source_stat);
    if source.device != source_identity.device || source.inode != source_identity.inode {
        return RetirementOutcome::Conflict {
            device: Some(source.device),
            inode: Some(source.inode),
        };
    }
    if let Ok(stat) = statat(stage_parent.node.fd.as_ref(), &stage_name, AtFlags::SYMLINK_NOFOLLOW)
    {
        let destination = Identity::from_stat(&stat);
        return RetirementOutcome::Conflict {
            device: Some(destination.device),
            inode: Some(destination.inode),
        };
    }
    match rename(
        source_parent.node.fd.as_ref(),
        &source_name,
        stage_parent.node.fd.as_ref(),
        &stage_name,
    ) {
        Ok(()) => {
            match statat(stage_parent.node.fd.as_ref(), &stage_name, AtFlags::SYMLINK_NOFOLLOW) {
                Ok(stat) => {
                    let retired = Identity::from_stat(&stat);
                    if retired.device == source_identity.device
                        && retired.inode == source_identity.inode
                    {
                        RetirementOutcome::Retired { device: retired.device, inode: retired.inode }
                    } else {
                        RetirementOutcome::Conflict {
                            device: Some(retired.device),
                            inode: Some(retired.inode),
                        }
                    }
                }
                Err(error) => classify_retirement_error(error, Some(source)),
            }
        }
        Err(error) => classify_retirement_error(error, Some(source)),
    }
}

pub(crate) fn remove_attested_entry(
    parent_path: &Path,
    name: &str,
    expected_identity: ExpectedIdentity,
    expected_links: u64,
    parent_identity: ExpectedIdentity,
    authority_root: &Path,
    root_identity: ExpectedIdentity,
) -> RetirementOutcome {
    remove_attested_entry_after_check(
        &RemoveRequest {
            parent_path,
            name,
            expected_identity,
            expected_links,
            parent_identity,
            authority_root,
            root_identity,
        },
        || {},
    )
}

fn remove_attested_entry_after_check<F>(
    request: &RemoveRequest<'_>,
    after_final_check: F,
) -> RetirementOutcome
where
    F: FnOnce(),
{
    let RemoveRequest {
        parent_path,
        name,
        expected_identity,
        expected_links,
        parent_identity,
        authority_root,
        root_identity,
    } = *request;
    let name = match CString::new(name) {
        Ok(name) if !name.as_bytes().is_empty() && !name.as_bytes().contains(&b'/') => name,
        _ => return RetirementOutcome::Unsupported,
    };
    if expected_links == 0 {
        return RetirementOutcome::Unsupported;
    }
    let root = match open_authority_root(authority_root, root_identity) {
        Ok(root) => root,
        Err(outcome) => return outcome,
    };
    let root_target = match authority_target(authority_root) {
        Ok(target) => target,
        Err(outcome) => return outcome,
    };
    let parent_target = match authority_target(parent_path) {
        Ok(target) => target,
        Err(outcome) => return outcome,
    };
    if !authority_is_below(&root_target, &parent_target) {
        return RetirementOutcome::Unsupported;
    }
    if root.ensure().is_err() {
        return RetirementOutcome::Retryable;
    }
    let parent = match open_retained_directory(parent_path, parent_identity) {
        Ok(parent) => parent,
        Err(outcome) => return outcome,
    };
    let before = match statat(parent.node.fd.as_ref(), &name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat) => stat,
        Err(error) => return classify_retirement_error(error, None),
    };
    let before_identity = Identity::from_stat(&before);
    if before_identity.kind != FileType::RegularFile
        || before_identity.device != expected_identity.device
        || before_identity.inode != expected_identity.inode
        || u64::from(before.st_nlink) != expected_links
    {
        return RetirementOutcome::Conflict {
            device: Some(before_identity.device),
            inode: Some(before_identity.inode),
        };
    }
    let entry = match openat(
        parent.node.fd.as_ref(),
        &name,
        OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK,
        Mode::empty(),
    ) {
        Ok(entry) => entry,
        Err(error) => return classify_retirement_error(error, Some(before_identity)),
    };
    let opened = match fstat(&entry) {
        Ok(stat) => stat,
        Err(error) => return classify_retirement_error(error, Some(before_identity)),
    };
    let opened_identity = Identity::from_stat(&opened);
    if opened_identity.kind != FileType::RegularFile
        || opened_identity.device != expected_identity.device
        || opened_identity.inode != expected_identity.inode
        || u64::from(opened.st_nlink) != expected_links
    {
        return RetirementOutcome::Conflict {
            device: Some(opened_identity.device),
            inode: Some(opened_identity.inode),
        };
    }
    let current = match statat(parent.node.fd.as_ref(), &name, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(stat) => stat,
        Err(error) => return classify_retirement_error(error, Some(opened_identity)),
    };
    let current_identity = Identity::from_stat(&current);
    if current_identity != opened_identity || u64::from(current.st_nlink) != expected_links {
        return RetirementOutcome::Conflict {
            device: Some(current_identity.device),
            inode: Some(current_identity.inode),
        };
    }
    // POSIX has no unlink-by-inode operation. Same-EUID writers can replace
    // this mutable name after the final check, so retain the journaled entry.
    after_final_check();
    RetirementOutcome::Retryable
}

#[cfg(test)]
mod tests {
    #![allow(
        clippy::expect_used,
        clippy::unwrap_used,
        reason = "focused filesystem security tests require concise setup assertions"
    )]

    use std::fs::{self, File};
    use std::os::fd::{AsRawFd, RawFd};
    use std::os::unix::fs::MetadataExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};

    use super::*;

    static CASE: AtomicUsize = AtomicUsize::new(0);

    struct Case {
        root: PathBuf,
        source: PathBuf,
        stage: PathBuf,
        source_parent: File,
        stage_parent: File,
    }

    impl Case {
        fn new(label: &str) -> Self {
            let root = fs::canonicalize(std::env::temp_dir())
                .expect("canonical temp directory")
                .join(format!(
                    "sytui-retirement-{label}-{}-{}",
                    std::process::id(),
                    CASE.fetch_add(1, Ordering::Relaxed)
                ));
            let source = root.join("source");
            let stage = root.join("stage");
            fs::create_dir(&root).expect("create root");
            fs::create_dir(&source).expect("create source parent");
            fs::create_dir(&stage).expect("create stage parent");
            let source_parent = File::open(&source).expect("open source parent");
            let stage_parent = File::open(&stage).expect("open stage parent");
            Self { root, source, stage, source_parent, stage_parent }
        }

        fn source_authority(&self) -> PathBuf {
            authority_path(&self.source, self.source_parent.as_raw_fd())
        }

        fn stage_authority(&self) -> PathBuf {
            authority_path(&self.stage, self.stage_parent.as_raw_fd())
        }

        fn identities(
            &self,
            entry: &Path,
        ) -> (ExpectedIdentity, ExpectedIdentity, ExpectedIdentity) {
            let source_parent = fs::metadata(&self.source).expect("source parent identity");
            let root = fs::metadata(&self.root).expect("root identity");
            let entry = fs::symlink_metadata(entry).expect("source identity");
            (
                ExpectedIdentity { device: entry.dev(), inode: entry.ino() },
                ExpectedIdentity { device: source_parent.dev(), inode: source_parent.ino() },
                ExpectedIdentity { device: root.dev(), inode: root.ino() },
            )
        }

        fn retire_with(
            &self,
            identity: ExpectedIdentity,
            root_identity: ExpectedIdentity,
            rename: impl FnOnce(&OwnedFd, &CStr, &OwnedFd, &CStr) -> Result<(), Errno>,
        ) -> RetirementOutcome {
            retire_with_rename(
                &RetireRequest {
                    source_parent: &self.source_authority(),
                    source_name: "entry",
                    source_identity: identity,
                    stage_parent: &self.stage_authority(),
                    stage_name: "retired",
                    parent_identity: self.identities(&self.source.join("entry")).1,
                    stage_identity: {
                        let metadata = fs::metadata(&self.stage).expect("stage parent identity");
                        ExpectedIdentity { device: metadata.dev(), inode: metadata.ino() }
                    },
                    authority_root: &self.root,
                    root_identity,
                },
                rename,
            )
        }
    }

    impl Drop for Case {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn authority_path(path: &Path, descriptor: RawFd) -> PathBuf {
        if cfg!(target_os = "linux") {
            PathBuf::from(format!("/proc/self/fd/{descriptor}"))
        } else {
            path.to_path_buf()
        }
    }

    fn identity(path: &Path) -> ExpectedIdentity {
        let metadata = fs::symlink_metadata(path).expect("entry identity");
        ExpectedIdentity { device: metadata.dev(), inode: metadata.ino() }
    }

    #[test]
    fn preserves_a_replacement_raced_after_the_final_removal_check() {
        let case = Case::new("post-check-replacement");
        let entry = case.source.join("entry");
        let saved = case.source.join("attested-original");
        fs::write(&entry, b"attested").expect("write attested entry");
        let metadata = fs::symlink_metadata(&entry).expect("attested metadata");
        let parent_metadata = fs::metadata(&case.source).expect("parent metadata");
        let root_metadata = fs::metadata(&case.root).expect("root metadata");

        let outcome = remove_attested_entry_after_check(
            &RemoveRequest {
                parent_path: &case.source_authority(),
                name: "entry",
                expected_identity: identity(&entry),
                expected_links: metadata.nlink(),
                parent_identity: ExpectedIdentity {
                    device: parent_metadata.dev(),
                    inode: parent_metadata.ino(),
                },
                authority_root: &case.root,
                root_identity: ExpectedIdentity {
                    device: root_metadata.dev(),
                    inode: root_metadata.ino(),
                },
            },
            || {
                fs::rename(&entry, &saved).expect("retain attested entry");
                fs::write(&entry, b"foreign replacement").expect("write replacement");
            },
        );

        assert_eq!(outcome, RetirementOutcome::Retryable);
        assert_eq!(fs::read(&entry).expect("replacement survives"), b"foreign replacement");
        assert_eq!(fs::read(&saved).expect("attested entry survives"), b"attested");
    }

    #[test]
    fn preserves_source_and_collision_created_after_the_stage_check() {
        let case = Case::new("stage-collision");
        let source = case.source.join("entry");
        let destination = case.stage.join("retired");
        fs::write(&source, b"source").expect("write source");
        let (source_identity, _, root_identity) = case.identities(&source);

        let outcome = case.retire_with(
            source_identity,
            root_identity,
            |source_parent, source_name, stage_parent, stage_name| {
                fs::write(&destination, b"foreign collision").expect("create collision");
                renameat_with(
                    source_parent,
                    source_name,
                    stage_parent,
                    stage_name,
                    RenameFlags::NOREPLACE,
                )
            },
        );

        assert!(matches!(outcome, RetirementOutcome::Conflict { .. }));
        assert_eq!(fs::read(&source).expect("source survives"), b"source");
        assert_eq!(fs::read(&destination).expect("collision survives"), b"foreign collision");
    }

    #[test]
    fn preserves_a_source_replacement_raced_after_the_identity_check() {
        let case = Case::new("source-replacement");
        let source = case.source.join("entry");
        let saved = case.source.join("attested-original");
        let destination = case.stage.join("retired");
        fs::write(&source, b"attested").expect("write source");
        let (source_identity, _, root_identity) = case.identities(&source);

        let outcome = case.retire_with(
            source_identity,
            root_identity,
            |source_parent, source_name, stage_parent, stage_name| {
                fs::rename(&source, &saved).expect("retain attested source");
                fs::write(&source, b"foreign replacement").expect("write replacement");
                renameat_with(
                    source_parent,
                    source_name,
                    stage_parent,
                    stage_name,
                    RenameFlags::NOREPLACE,
                )
            },
        );

        assert!(matches!(outcome, RetirementOutcome::Conflict { .. }));
        assert_eq!(fs::read(&saved).expect("attested source survives"), b"attested");
        assert_eq!(
            fs::read(&destination).expect("replacement remains staged"),
            b"foreign replacement"
        );
        assert!(!source.exists());
    }

    #[test]
    fn unsupported_no_replace_rename_preserves_source_and_stage() {
        let case = Case::new("unsupported-no-replace");
        let source = case.source.join("entry");
        let destination = case.stage.join("retired");
        fs::write(&source, b"source").expect("write source");
        let (source_identity, _, root_identity) = case.identities(&source);

        let outcome =
            case.retire_with(source_identity, root_identity, |_, _, _, _| Err(Errno::NOSYS));

        assert_eq!(outcome, RetirementOutcome::Unsupported);
        assert_eq!(fs::read(&source).expect("source survives"), b"source");
        assert!(!destination.exists());
    }
}
