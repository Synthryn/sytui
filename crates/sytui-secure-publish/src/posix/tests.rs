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
    let status = Command::new("/usr/bin/mkfifo").arg(path).status().expect("create FIFO fixture");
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
