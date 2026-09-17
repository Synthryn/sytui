#![cfg(any(target_os = "macos", target_os = "linux"))]
#![allow(
    clippy::expect_used,
    reason = "Filesystem setup failures make the focused security test unusable."
)]

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};

static CASE: AtomicUsize = AtomicUsize::new(0);

fn case_directory() -> PathBuf {
    let parent = fs::canonicalize(std::env::temp_dir()).expect("canonical temp directory");
    let directory = parent.join(format!(
        "sytui-secure-publish-test-{id}-{case}",
        id = std::process::id(),
        case = CASE.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&directory).expect("create test directory");
    directory
}

fn invoke(staging: &Path, destination: &Path) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_sytui-secure-publish"))
        .args(["publish", &staging.to_string_lossy(), &destination.to_string_lossy()])
        .output()
        .expect("run secure publisher")
}

#[test]
fn copies_descriptor_bound_tree_and_removes_staging() {
    let root = case_directory();
    let staging = root.join("staging");
    let destination = root.join("destination");
    fs::create_dir_all(staging.join("packages/nested")).expect("create staging tree");
    fs::write(staging.join("packages/nested/archive.tgz"), b"archive").expect("write archive");
    fs::write(staging.join("manifest.json"), b"manifest\n").expect("write manifest");

    let result = invoke(&staging, &destination);
    assert!(result.status.success(), "publisher failed: {result:?}");
    assert_eq!(
        fs::read(destination.join("packages/nested/archive.tgz")).expect("read destination"),
        b"archive"
    );
    assert!(!staging.exists(), "successful cleanup must remove staging");
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn rejects_symlinks_and_retains_staging() {
    let root = case_directory();
    let staging = root.join("staging");
    let destination = root.join("destination");
    fs::create_dir(&staging).expect("create staging");
    fs::write(root.join("outside"), b"outside").expect("write outside file");
    std::os::unix::fs::symlink(root.join("outside"), staging.join("link"))
        .expect("create source symlink");

    let result = invoke(&staging, &destination);
    assert!(!result.status.success());
    assert!(staging.join("link").exists(), "rejected staging must remain");
    assert!(!destination.join("link").exists());
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn rejects_symlinked_ancestor_without_touching_source() {
    let root = case_directory();
    let real_parent = root.join("real-parent");
    let alias_parent = root.join("alias-parent");
    let staging = real_parent.join("staging");
    let destination = alias_parent.join("destination");
    fs::create_dir(&real_parent).expect("create real parent");
    fs::create_dir(&staging).expect("create staging");
    fs::write(staging.join("manifest.json"), b"manifest\n").expect("write manifest");
    std::os::unix::fs::symlink(&real_parent, &alias_parent).expect("create ancestor symlink");

    let result = invoke(&staging, &destination);
    assert!(!result.status.success());
    assert!(staging.exists(), "source must remain when ancestor is rejected");
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn existing_destination_is_untouched() {
    let root = case_directory();
    let staging = root.join("staging");
    let destination = root.join("destination");
    fs::create_dir(&staging).expect("create staging");
    fs::write(staging.join("manifest.json"), b"new\n").expect("write staging");
    fs::create_dir(&destination).expect("create destination");
    fs::write(destination.join("keep.txt"), b"keep\n").expect("write destination");

    let result = invoke(&staging, &destination);
    assert!(!result.status.success());
    let mut keep = String::new();
    File::open(destination.join("keep.txt"))
        .expect("open destination")
        .read_to_string(&mut keep)
        .expect("read destination");
    assert_eq!(keep, "keep\n");
    assert!(staging.exists(), "rejected staging must remain");
    fs::remove_dir_all(root).expect("remove test directory");
}
