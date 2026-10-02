#![cfg(any(target_os = "macos", target_os = "linux"))]
#![allow(
    clippy::expect_used,
    reason = "Filesystem setup failures make the focused security test unusable."
)]

use std::fs::{self, File};
use std::io::{Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::thread;

use serde_json::json;
use sha2::{Digest, Sha256};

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

fn inventory_entries(root: &Path, prefix: &str, entries: &mut Vec<serde_json::Value>) {
    for entry in fs::read_dir(root).expect("read inventory directory") {
        let entry = entry.expect("read inventory entry");
        let name = entry.file_name().to_string_lossy().into_owned();
        let path = if prefix.is_empty() { name.clone() } else { format!("{prefix}/{name}") };
        let metadata = fs::symlink_metadata(entry.path()).expect("read inventory metadata");
        let identity = json!({
            "device": metadata.dev().to_string(),
            "inode": metadata.ino().to_string(),
        });
        if metadata.is_dir() {
            entries.push(json!({ "path": path, "kind": "directory", "identity": identity }));
            inventory_entries(&entry.path(), &path, entries);
        } else if metadata.is_file() {
            let bytes = fs::read(entry.path()).expect("read inventory file");
            let digest = Sha256::digest(&bytes);
            entries.push(json!({
                "path": path,
                "kind": "file",
                "identity": identity,
                "bytes": bytes.len(),
                "sha256": format!("{digest:x}"),
            }));
        } else {
            entries.push(json!({
                "path": path,
                "kind": "file",
                "identity": identity,
                "bytes": 0,
                "sha256": "0".repeat(64),
            }));
        }
    }
}

fn inventory_json(staging: &Path) -> String {
    let mut entries = Vec::new();
    inventory_entries(staging, "", &mut entries);
    serde_json::to_string(&json!({ "entries": entries })).expect("serialize expected inventory")
}

fn publisher_command(staging: &Path, destination: &Path, inventory: String) -> Command {
    use std::os::unix::fs::MetadataExt;

    let staging_metadata = fs::symlink_metadata(staging).expect("read staging identity");
    let parent = staging.parent().expect("staging parent");
    let parent_metadata = fs::symlink_metadata(parent).expect("read parent identity");
    let arguments = [
        "publish".to_owned(),
        staging.to_string_lossy().into_owned(),
        destination.to_string_lossy().into_owned(),
        staging_metadata.dev().to_string(),
        staging_metadata.ino().to_string(),
        parent_metadata.dev().to_string(),
        parent_metadata.ino().to_string(),
        inventory,
    ];
    let mut command = Command::new(env!("CARGO_BIN_EXE_sytui-secure-publish"));
    command.args(arguments);
    command.stderr(Stdio::piped());
    command
}

fn invoke_inventory(staging: &Path, destination: &Path, inventory: String) -> Output {
    publisher_command(staging, destination, inventory).output().expect("run secure publisher")
}

fn invoke(staging: &Path, destination: &Path) -> Output {
    invoke_inventory(staging, destination, inventory_json(staging))
}

fn write_large_payload(path: &Path) {
    let mut file = File::create(path).expect("create large payload");
    let block = [b'x'; 8 * 1024];
    for _ in 0..128 {
        file.write_all(&block).expect("write large payload");
    }
}

fn wait_for_entry(child: &mut Child, path: &Path) -> bool {
    for _ in 0..5_000_000 {
        if path.exists() {
            return true;
        }
        if child.try_wait().expect("check publisher process").is_some() {
            return false;
        }
        thread::yield_now();
    }
    let _ = child.kill();
    let _ = child.wait();
    false
}

#[test]
fn copies_descriptor_bound_tree_and_retains_staging_for_explicit_cleanup() {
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
    assert!(staging.exists(), "successful publication retains staging");
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn rejects_unicode_digest_without_panicking() {
    let root = case_directory();
    let staging = root.join("staging");
    let destination = root.join("destination");
    fs::create_dir(&staging).expect("create staging");
    fs::write(staging.join("manifest.json"), b"manifest\n").expect("write manifest");
    let mut inventory: serde_json::Value =
        serde_json::from_str(&inventory_json(&staging)).expect("parse inventory");
    let unicode_digest = format!("{}éa", "a".repeat(61));
    assert_eq!(unicode_digest.len(), 64);
    inventory["entries"][0]["sha256"] = json!(unicode_digest);

    let result = invoke_inventory(
        &staging,
        &destination,
        serde_json::to_string(&inventory).expect("serialize malformed inventory"),
    );
    assert!(!result.status.success());
    let stderr = String::from_utf8_lossy(&result.stderr);
    assert!(stderr.contains("publication refused: expected inventory digest is not hexadecimal"));
    assert!(!stderr.contains("panicked"));
    assert!(staging.exists());
    assert!(!destination.exists());
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn preserves_failed_private_stage_and_requires_manual_recovery_before_retrying() {
    let root = case_directory();
    let staging = root.join("staging");
    let destination = root.join("destination");
    let private_stage = root.join(".destination.sytui-secure-stage");
    fs::create_dir(&staging).expect("create staging");
    write_large_payload(&staging.join("payload"));

    let mut child = publisher_command(&staging, &destination, inventory_json(&staging))
        .spawn()
        .expect("spawn publisher");
    assert!(
        wait_for_entry(&mut child, &private_stage),
        "publisher did not create its private stage"
    );
    fs::create_dir(&destination).expect("race in destination before publication");
    let result = child.wait_with_output().expect("wait for publisher");

    assert!(!result.status.success(), "destination race must reject publication");
    assert!(destination.is_dir(), "the competing destination must survive");
    assert!(private_stage.is_dir(), "failed private stage must be retained");
    assert_eq!(
        fs::metadata(private_stage.join("payload")).expect("retained payload").len(),
        1024 * 1024
    );
    let stderr = String::from_utf8_lossy(&result.stderr);
    assert!(
        stderr.contains(private_stage.to_string_lossy().as_ref()),
        "recovery message {stderr:?} omitted stage {}",
        private_stage.display()
    );
    assert!(stderr.contains("the stage may be incomplete, moved, or replaced"));
    assert!(
        stderr
            .contains("remove only a confirmed failed publication stage manually before retrying")
    );
    assert!(stderr.contains("preserve any replacement or unknown entry"));
    fs::remove_dir(&destination).expect("remove competing destination");

    let blocked_retry = invoke(&staging, &destination);
    assert!(!blocked_retry.status.success(), "retained stage must block retry");
    assert!(private_stage.is_dir(), "blocked retry must preserve the stage");
    assert!(
        String::from_utf8_lossy(&blocked_retry.stderr)
            .contains(private_stage.to_string_lossy().as_ref())
    );

    fs::remove_dir_all(&private_stage).expect("manually recover confirmed test stage");
    let retry = invoke(&staging, &destination);
    assert!(retry.status.success(), "retry failed: {retry:?}");
    assert_eq!(
        fs::metadata(destination.join("payload")).expect("read published payload").len(),
        1024 * 1024
    );
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn preserves_replaced_private_stage_and_reports_recovery_path() {
    let root = case_directory();
    let staging = root.join("staging");
    let destination = root.join("destination");
    let private_stage = root.join(".destination.sytui-secure-stage");
    let detached_stage = root.join("detached-stage");
    fs::create_dir(&staging).expect("create staging");
    File::create(staging.join("payload"))
        .expect("create large payload")
        .set_len(16 * 1024 * 1024)
        .expect("size large payload");

    let mut child = publisher_command(&staging, &destination, inventory_json(&staging))
        .spawn()
        .expect("spawn publisher");
    assert!(
        wait_for_entry(&mut child, &private_stage.join("payload")),
        "publisher did not create its staged payload"
    );
    fs::rename(&private_stage, &detached_stage).expect("detach publisher stage");
    fs::create_dir(&private_stage).expect("replace publisher stage path");
    fs::write(private_stage.join("sentinel"), b"preserve").expect("write replacement marker");
    let result = child.wait_with_output().expect("wait for publisher");

    assert!(!result.status.success(), "replaced private stage must reject publication");
    assert_eq!(
        fs::read(private_stage.join("sentinel")).expect("read replacement marker"),
        b"preserve"
    );
    assert!(detached_stage.is_dir(), "detached original stage must not be path-deleted");
    assert_eq!(
        fs::metadata(detached_stage.join("payload")).expect("read detached payload").len(),
        16 * 1024 * 1024
    );
    assert!(!destination.exists());
    let stderr = String::from_utf8_lossy(&result.stderr);
    assert!(
        stderr.contains(private_stage.to_string_lossy().as_ref()),
        "recovery message {stderr:?} omitted stage {}",
        private_stage.display()
    );
    assert!(stderr.contains("the stage may be incomplete, moved, or replaced"));
    assert!(stderr.contains("inspect this path, its contents, and its parent"));
    assert!(stderr.contains("preserve any replacement or unknown entry"));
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

#[test]
fn retires_an_attested_entry_without_replacing_the_stage() {
    let root = case_directory();
    let source = root.join("source");
    let stage = root.join("stage");
    fs::create_dir(&source).expect("create source");
    fs::create_dir(&stage).expect("create stage");
    fs::create_dir(source.join("entry")).expect("create entry");
    let source_parent = File::open(&source).expect("open source parent");
    let stage_parent = File::open(&stage).expect("open stage parent");
    let entry = fs::symlink_metadata(source.join("entry")).expect("stat entry");
    let source_identity =
        sytui_secure_publish::ExpectedIdentity { device: entry.dev(), inode: entry.ino() };
    let source_parent_metadata = fs::metadata(&source).expect("stat source parent");
    let stage_parent_metadata = fs::metadata(&stage).expect("stat stage parent");
    let root_metadata = fs::metadata(&root).expect("stat authority root");
    let source_parent_path = authority_path(&source, source_parent.as_raw_fd());
    let stage_parent_path = authority_path(&stage, stage_parent.as_raw_fd());
    let outcome = sytui_secure_publish::retire(sytui_secure_publish::RetirementRequest {
        source_parent: sytui_secure_publish::RetirementAuthority {
            path: &source_parent_path,
            identity: sytui_secure_publish::ExpectedIdentity {
                device: source_parent_metadata.dev(),
                inode: source_parent_metadata.ino(),
            },
        },
        source_name: "entry",
        source_identity,
        stage_parent: sytui_secure_publish::RetirementAuthority {
            path: &stage_parent_path,
            identity: sytui_secure_publish::ExpectedIdentity {
                device: stage_parent_metadata.dev(),
                inode: stage_parent_metadata.ino(),
            },
        },
        stage_name: "retired",
        authority_root: sytui_secure_publish::RetirementAuthority {
            path: &root,
            identity: sytui_secure_publish::ExpectedIdentity {
                device: root_metadata.dev(),
                inode: root_metadata.ino(),
            },
        },
    });
    assert_eq!(
        outcome,
        sytui_secure_publish::RetirementOutcome::Retired {
            device: source_identity.device,
            inode: source_identity.inode,
        }
    );
    assert!(!source.join("entry").exists());
    assert!(stage.join("retired").is_dir());
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn preserves_a_replacement_when_the_attested_name_changed() {
    use std::os::unix::fs::MetadataExt;

    let root = case_directory();
    let parent = root.join("stage");
    fs::create_dir(&parent).expect("create parent");
    let entry = parent.join("entry");
    let saved = parent.join("saved-original");
    fs::write(&entry, b"attested").expect("write attested entry");
    let parent_descriptor = File::open(&parent).expect("open parent");
    let held_entry = File::open(&entry).expect("open attested entry");
    let entry_metadata = fs::symlink_metadata(&entry).expect("read entry identity");
    let parent_metadata = fs::metadata(&parent).expect("read parent identity");
    let root_metadata = fs::metadata(&root).expect("read root identity");
    let parent_authority = authority_path(&parent, parent_descriptor.as_raw_fd());
    let expected_identity = sytui_secure_publish::ExpectedIdentity {
        device: entry_metadata.dev(),
        inode: entry_metadata.ino(),
    };

    fs::rename(&entry, &saved).expect("retain attested identity");
    fs::write(&entry, b"replacement").expect("write raced replacement");
    let replacement_metadata = fs::symlink_metadata(&entry).expect("read replacement identity");
    assert_ne!(replacement_metadata.ino(), expected_identity.inode);

    let outcome = sytui_secure_publish::remove_attested_entry(
        &parent_authority,
        "entry",
        expected_identity,
        entry_metadata.nlink(),
        sytui_secure_publish::ExpectedIdentity {
            device: parent_metadata.dev(),
            inode: parent_metadata.ino(),
        },
        &root,
        sytui_secure_publish::ExpectedIdentity {
            device: root_metadata.dev(),
            inode: root_metadata.ino(),
        },
    );

    assert!(matches!(outcome, sytui_secure_publish::RetirementOutcome::Conflict { .. }));
    assert_eq!(fs::read(&entry).expect("replacement survives"), b"replacement");
    assert_eq!(fs::read(&saved).expect("attested entry survives"), b"attested");
    assert_eq!(held_entry.metadata().expect("read held entry").nlink(), 1);
    fs::remove_dir_all(root).expect("remove test directory");
}

#[test]
fn retains_a_matching_entry_when_posix_cannot_unlink_by_identity() {
    use std::os::unix::fs::MetadataExt;

    let root = case_directory();
    let parent = root.join("stage");
    fs::create_dir(&parent).expect("create parent");
    let entry = parent.join("entry");
    fs::write(&entry, b"attested").expect("write attested entry");
    let parent_descriptor = File::open(&parent).expect("open parent");
    let entry_metadata = fs::symlink_metadata(&entry).expect("read entry identity");
    let parent_metadata = fs::metadata(&parent).expect("read parent identity");
    let root_metadata = fs::metadata(&root).expect("read root identity");

    let outcome = sytui_secure_publish::remove_attested_entry(
        &authority_path(&parent, parent_descriptor.as_raw_fd()),
        "entry",
        sytui_secure_publish::ExpectedIdentity {
            device: entry_metadata.dev(),
            inode: entry_metadata.ino(),
        },
        entry_metadata.nlink(),
        sytui_secure_publish::ExpectedIdentity {
            device: parent_metadata.dev(),
            inode: parent_metadata.ino(),
        },
        &root,
        sytui_secure_publish::ExpectedIdentity {
            device: root_metadata.dev(),
            inode: root_metadata.ino(),
        },
    );

    assert_eq!(outcome, sytui_secure_publish::RetirementOutcome::Preserved);
    assert_eq!(fs::read(&entry).expect("attested entry remains"), b"attested");
    assert_eq!(fs::symlink_metadata(&entry).expect("entry remains").ino(), entry_metadata.ino());
    fs::remove_dir_all(root).expect("remove test directory");
}

fn authority_path(path: &Path, fd: std::os::fd::RawFd) -> PathBuf {
    if cfg!(target_os = "linux") {
        PathBuf::from(format!("/proc/self/fd/{fd}"))
    } else {
        path.to_path_buf()
    }
}
