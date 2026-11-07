#![allow(
    clippy::expect_used,
    clippy::unwrap_used,
    reason = "focused filesystem contract tests require concise setup assertions"
)]

use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt, symlink};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use rustix::fs::{Mode, OFlags, open};
use rustix::io::{FdFlags, fcntl_getfd};
use rustix::process::geteuid;
use sha2::{Digest, Sha256};

use super::{encoding::*, model::*, persistence::*, validation::*};
use crate::ExpectedIdentity;

static CASE: AtomicUsize = AtomicUsize::new(0);
static TEST_MUTEX: Mutex<()> = Mutex::new(());

#[derive(serde::Deserialize, serde::Serialize)]
struct V1LiveStage {
    kind: CleanupStageKind,
    relative_path: String,
    device: u64,
    inode: u64,
    directory: bool,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct V1JournalPayload {
    schema: String,
    version: u32,
    generation: u64,
    root: RootIdentity,
    reserved: Vec<CleanupStageKind>,
    live: Vec<V1LiveStage>,
    cursor: Option<CleanupCursor>,
}

#[derive(serde::Deserialize, serde::Serialize)]
struct V1JournalEnvelope {
    payload: V1JournalPayload,
    checksum: String,
}

fn v1_payload_checksum(payload: &V1JournalPayload) -> String {
    format!("{:x}", Sha256::digest(serde_json::to_vec(payload).expect("serialize v1 payload")))
}

fn test_root_identity(root: &Path) -> RootIdentity {
    let metadata = fs::metadata(root).expect("read test root identity");
    RootIdentity { device: metadata.dev(), inode: metadata.ino(), uid: geteuid().as_raw() }
}

fn write_journal_slot(root: &Path, payload: JournalPayload) {
    let slot = usize::try_from(payload.generation % JOURNAL_SLOT_COUNT as u64)
        .expect("convert journal slot");
    let envelope = JournalEnvelope {
        checksum: payload_checksum(&payload).expect("checksum journal payload"),
        preservation_checksum: preservation_checksum(&payload).expect("preservation checksum"),
        payload,
    };
    let mut bytes = serde_json::to_vec(&envelope).expect("serialize journal envelope");
    bytes.push(b'\n');
    let path = root.join(journal_slot_name(slot));
    fs::write(&path, bytes).expect("write journal slot");
    fs::set_permissions(path, fs::Permissions::from_mode(0o600)).expect("secure journal slot");
}

fn read_journal_slot(root: &Path, slot: usize) -> JournalPayload {
    serde_json::from_slice::<JournalEnvelope>(
        &fs::read(root.join(journal_slot_name(slot))).expect("read journal slot"),
    )
    .expect("parse journal slot")
    .payload
}

fn mark_legacy_lock(root: &Path) {
    let path = root.join(LOCK_FILE);
    fs::write(&path, lock_header(test_root_identity(root))).expect("write legacy v1 lock header");
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).expect("secure legacy lock");
    let metadata = fs::symlink_metadata(path).expect("read legacy lock metadata");
    assert!(metadata.is_file());
    assert_eq!(metadata.uid(), geteuid().as_raw());
    assert_eq!(metadata.mode() & 0o777, 0o600);
    assert_eq!(metadata.nlink(), 1);
}

fn lock_state_byte_at(path: &Path) -> u8 {
    let bytes = fs::read(path).expect("read lock marker");
    bytes[LOCK_V2_HEADER.len() + b"\nstate=".len()]
}

fn lock_state_byte(root: &Path) -> u8 {
    lock_state_byte_at(&root.join(LOCK_FILE))
}

fn leave_pending_initial_pair(root: &Path) {
    fail_next_journal_io_at(JournalIoFailurePoint::ReadyWrite);
    assert_eq!(
        begin_cleanup_journal(root).err(),
        Some(CleanupJournalOutcome::Unknown),
        "stop after durable initial slots but before ready marker"
    );
    assert_eq!(lock_state_byte(root), LOCK_V2_PENDING);
}

struct Case {
    _guard: MutexGuard<'static, ()>,
    root: PathBuf,
}

impl Case {
    fn try_create(root: PathBuf) -> std::io::Result<Self> {
        let guard = TEST_MUTEX.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        fs::create_dir(&root)?;
        if let Err(error) = fs::set_permissions(&root, fs::Permissions::from_mode(0o700)) {
            let _ = fs::remove_dir(&root);
            return Err(error);
        }
        Ok(Self { _guard: guard, root })
    }

    fn new(label: &str) -> Self {
        let root = std::env::temp_dir().join(format!(
            "sytui-cleanup-journal-{label}-{}-{}",
            std::process::id(),
            CASE.fetch_add(1, Ordering::Relaxed)
        ));
        Self::try_create(root).expect("create case root")
    }

    fn remove_stage(&self, suffix: &str) -> PathBuf {
        create_remove_stage(&self.root, suffix)
    }
}

fn create_remove_stage(root: &Path, suffix: &str) -> PathBuf {
    let stage = root.join(format!("{REMOVE_PREFIX}{suffix}"));
    fs::create_dir(&stage).expect("create removal stage");
    let entry = stage.join("entry");
    fs::create_dir(&entry).expect("create removal entry");
    let identity = fs::metadata(&entry).expect("removal entry identity");
    fs::write(stage.join(REMOVE_RECORD), terminal_remove_record(&identity))
        .expect("write removal record");
    stage
}

fn terminal_remove_record(identity: &fs::Metadata) -> String {
    format!(
        "{REMOVE_RECORD_HEADER}\nstate=moved\nowner-pid=1\nowner-start=test\nparent-dev=1\nparent-ino=1\nsource-name=source\nsource-dev={}\nsource-ino={}\nsource-owner=detached\nsource-lock=none\n",
        identity.dev(),
        identity.ino()
    )
}

impl Drop for Case {
    fn drop(&mut self) {
        clear_journal_io_failure();
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn spawn_helper(mode: &str, root: &Path) -> (Child, BufReader<std::process::ChildStdout>) {
    let mut child = Command::new(std::env::current_exe().expect("current test executable"))
        .args(["--exact", "cleanup_journal::tests::subprocess_lock_helper", "--nocapture"])
        .env("SYTUI_CLEANUP_JOURNAL_HELPER", mode)
        .env("SYTUI_CLEANUP_JOURNAL_ROOT", root)
        .stdout(Stdio::piped())
        .spawn()
        .expect("spawn cleanup journal helper");
    let stdout = child.stdout.take().expect("helper stdout");
    (child, BufReader::new(stdout))
}

fn read_marker(reader: &mut impl BufRead, marker: &str) {
    let mut line = String::new();
    for _ in 0..16 {
        line.clear();
        let count = reader.read_line(&mut line).expect("read helper output");
        assert_ne!(count, 0, "helper exited before marker {marker}");
        if line.contains(marker) {
            return;
        }
    }
    panic!("helper did not emit marker {marker}");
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
fn wait_for_fifo_child(child: &mut Child) -> ChildResult {
    let deadline = Instant::now() + Duration::from_millis(1_500);
    loop {
        if let Some(status) = child.try_wait().expect("check journal FIFO child") {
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

fn create_fifo(path: &Path) {
    let status =
        Command::new("/usr/bin/mkfifo").arg(path).status().expect("create journal FIFO fixture");
    assert!(status.success(), "mkfifo failed for {path:?}");
}

#[expect(
    clippy::disallowed_methods,
    reason = "A private environment selector keeps FIFO race coverage in its supervised child."
)]
fn supervise_validation_test(test_name: &str, fixture_label: &str, run: impl FnOnce(&Path)) {
    const CHILD_ENV: &str = "SYTUI_1904_VALIDATION_FIFO_CHILD";

    if let Some(root) = std::env::var_os(CHILD_ENV) {
        run(Path::new(&root));
        return;
    }
    let case = Case::new(fixture_label);
    let mut child = Command::new(std::env::current_exe().expect("current test executable"))
        .args(["--exact", test_name, "--nocapture"])
        .env(CHILD_ENV, &case.root)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn validation FIFO child");
    assert_eq!(wait_for_fifo_child(&mut child), ChildResult::Completed(true));
}

fn replace_file_with_fifo(path: &Path, saved: &Path) {
    fs::rename(path, saved).expect("preserve original file");
    create_fifo(path);
}

#[test]
fn preplanted_journal_fifo_refuses_without_writer() {
    const CHILD_ENV: &str = "SYTUI_1904_JOURNAL_FIFO_ROOT";

    let case = Case::new("fifo-slot");
    let slot = case.root.join(journal_slot_name(0));
    create_fifo(&slot);
    fs::set_permissions(&slot, fs::Permissions::from_mode(0o600)).expect("set journal FIFO mode");
    let mut child = Command::new(std::env::current_exe().expect("current test executable"))
        .args(["--exact", "cleanup_journal::tests::subprocess_journal_fifo_helper", "--nocapture"])
        .env(CHILD_ENV, &case.root)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn journal FIFO child");
    assert_eq!(wait_for_fifo_child(&mut child), ChildResult::Completed(true));
}

#[test]
fn remove_record_fifo_replacement_after_stat_is_refused() {
    supervise_validation_test(
        "cleanup_journal::tests::remove_record_fifo_replacement_after_stat_is_refused",
        "record-fifo-race",
        |root| {
            let stage = create_remove_stage(root, "race");
            let record = stage.join(REMOVE_RECORD);
            let saved = stage.join("record.saved");
            let before = fs::read(&record).expect("read original record");
            let hook_record = record.clone();
            let hook_saved = saved.clone();
            after_file_stat_for_test(move || replace_file_with_fifo(&hook_record, &hook_saved));

            assert_eq!(
                validate_remove_stage(&stage, &CleanupBudget::new()),
                Err(CleanupJournalOutcome::Unknown)
            );
            assert_eq!(fs::read(saved).expect("read preserved record"), before);
            assert!(fs::symlink_metadata(record).expect("stat FIFO").file_type().is_fifo());
        },
    );
}

#[test]
fn receipt_fifo_replacement_after_stat_is_refused() {
    supervise_validation_test(
        "cleanup_journal::tests::receipt_fifo_replacement_after_stat_is_refused",
        "receipt-fifo-race",
        |root| {
            let receipt = root.join("receipt");
            let saved = root.join("receipt.saved");
            fs::write(&receipt, format!("{TRASH_RECEIPT_HEADER}\n")).expect("write receipt");
            let before = fs::read(&receipt).expect("read original receipt");
            let hook_receipt = receipt.clone();
            let hook_saved = saved.clone();
            after_file_stat_for_test(move || replace_file_with_fifo(&hook_receipt, &hook_saved));

            assert_eq!(validate_receipt_file(&receipt), Err(CleanupJournalOutcome::Unknown));
            assert_eq!(fs::read(saved).expect("read preserved receipt"), before);
            assert!(fs::symlink_metadata(receipt).expect("stat FIFO").file_type().is_fifo());
        },
    );
}

#[test]
fn receipt_reader_keeps_valid_regular_and_empty_receipts() {
    let case = Case::new("receipt-valid");
    let receipt = case.root.join("receipt");
    fs::write(&receipt, format!("{TRASH_RECEIPT_HEADER}\n")).expect("write receipt");
    assert_eq!(validate_receipt_file(&receipt), Ok(()));
    fs::write(&receipt, []).expect("empty receipt");
    assert_eq!(validate_receipt_file(&receipt), Ok(()));
}

#[test]
fn case_creation_preserves_an_existing_directory() {
    let root = loop {
        let candidate = std::env::temp_dir().join(format!(
            "sytui-cleanup-journal-case-collision-{}-{}",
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

#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "the subprocess isolates hostile environment values without mutating parallel tests"
)]
fn production_roots_ignore_node_env_test() {
    const PROBE: &str = "SYTUI_CLEANUP_ENVIRONMENT_PROBE";
    if let Some(parent) = std::env::var_os(PROBE) {
        let parent = PathBuf::from(parent);
        assert_eq!(
            private_runtime_journal_root().expect("production runtime root"),
            fs::canonicalize(&parent)
                .expect("canonical temporary parent")
                .join(format!("sytui-private-runtime-{}", geteuid().as_raw()))
        );
        let cursor = parent.join(".sytui");
        let identity = fs::metadata(&cursor).expect("cursor identity");
        let transaction = begin_scavenge_cursor_cleanup_journal(ExpectedIdentity {
            device: identity.dev(),
            inode: identity.ino(),
        })
        .expect("production cursor transaction");
        assert_eq!(transaction.root(), cursor);
        return;
    }
    let case = Case::new("hostile-node-env");
    fs::create_dir(case.root.join(".sytui")).expect("create cursor directory");
    fs::set_permissions(case.root.join(".sytui"), fs::Permissions::from_mode(0o700))
        .expect("secure cursor mode");
    for mode in ["production", "test"] {
        let output = Command::new(std::env::current_exe().expect("test binary"))
            .args(["--exact", "cleanup_journal::tests::production_roots_ignore_node_env_test"])
            .env(PROBE, &case.root)
            .env("HOME", &case.root)
            .env("TMPDIR", &case.root)
            .env("NODE_ENV", mode)
            .env("SYTUI_TEST_PRIVATE_RUNTIME_ROOT", case.root.join("attacker-selected"))
            .output()
            .expect("run isolated production-root probe");
        assert!(
            output.status.success(),
            "root probe failed for {mode}: {}{}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
}

#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "The child test reads its fixture root from a private test-only environment variable."
)]
fn subprocess_journal_fifo_helper() {
    let Some(root) = std::env::var_os("SYTUI_1904_JOURNAL_FIFO_ROOT") else {
        return;
    };
    assert_eq!(
        begin_cleanup_journal(&PathBuf::from(root)).err(),
        Some(CleanupJournalOutcome::Unknown)
    );
}

#[test]
#[expect(
    clippy::disallowed_methods,
    reason = "the subprocess fixture must publish synchronization markers"
)]
fn subprocess_lock_helper() {
    let Some(mode) = std::env::var_os("SYTUI_CLEANUP_JOURNAL_HELPER") else {
        return;
    };
    let root = PathBuf::from(std::env::var_os("SYTUI_CLEANUP_JOURNAL_ROOT").expect("helper root"));
    if mode == "try" {
        let outcome =
            begin_cleanup_journal(&root).err().map_or("acquired", CleanupJournalOutcome::as_str);
        println!("OUTCOME:{outcome}");
        return;
    }
    let transaction = begin_cleanup_journal(&root).expect("helper transaction");
    if mode == "exec" {
        println!("EXEC");
        std::io::stdout().flush().expect("flush exec marker");
        let error = Command::new("/bin/sleep").arg("2").exec();
        panic!("exec failed: {error}");
    }
    println!("HELD");
    std::io::stdout().flush().expect("flush held marker");
    std::thread::sleep(Duration::from_secs(30));
    drop(transaction);
}

#[test]
fn same_process_transaction_is_nonblocking_and_reopens_after_drop() {
    let case = Case::new("same-process");
    let first = begin_cleanup_journal(&case.root).expect("open first transaction");
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Busy));
    drop(first);
    let reopened = begin_cleanup_journal(&case.root).expect("reopen transaction");
    assert_eq!(reopened.journal.generation, 1);
}

#[test]
fn two_and_three_process_contention_releases_after_crash() {
    let case = Case::new("processes");
    let (mut holder, mut holder_output) = spawn_helper("hold", &case.root);
    read_marker(&mut holder_output, "HELD");
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Busy));
    let (mut contender, mut contender_output) = spawn_helper("try", &case.root);
    read_marker(&mut contender_output, "OUTCOME:busy");
    assert!(contender.wait().expect("wait contender").success());
    holder.kill().expect("crash lock holder");
    let _ = holder.wait().expect("wait crashed holder");
    let reopened = begin_cleanup_journal(&case.root).expect("lock released after crash");
    drop(reopened);
}

#[test]
fn close_on_exec_prevents_child_lock_inheritance() {
    let case = Case::new("cloexec");
    let (mut child, mut output) = spawn_helper("exec", &case.root);
    read_marker(&mut output, "EXEC");
    let mut acquired = None;
    for _ in 0..100_000 {
        match begin_cleanup_journal(&case.root) {
            Ok(transaction) => {
                acquired = Some(transaction);
                break;
            }
            Err(CleanupJournalOutcome::Busy) => {
                std::thread::yield_now();
            }
            Err(outcome) => panic!("unexpected exec contention outcome: {outcome:?}"),
        }
    }
    assert!(acquired.is_some(), "exec child inherited the cleanup lock");
    drop(acquired);
    assert!(child.wait().expect("wait exec child").success());
}

#[test]
fn read_descriptor_duplicate_is_close_on_exec() {
    let case = Case::new("read-descriptor-cloexec");
    let path = case.root.join("journal");
    fs::write(&path, b"journal-data").expect("write journal");
    let fd = open(&path, OFlags::RDONLY | OFlags::CLOEXEC, Mode::empty())
        .expect("open close-on-exec journal");
    assert!(fcntl_getfd(&fd).expect("read journal descriptor flags").contains(FdFlags::CLOEXEC));

    let cloned = duplicate_read_descriptor(&fd).expect("duplicate journal descriptor");
    assert!(
        fcntl_getfd(&cloned)
            .expect("read duplicated journal descriptor flags")
            .contains(FdFlags::CLOEXEC)
    );
    assert_eq!(read_descriptor(&fd, 7).expect("read journal descriptor"), b"journal");
}

#[test]
fn reserve_commit_and_finalize_are_durable() {
    let case = Case::new("lifecycle");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Retained
    );
    let stage = case.remove_stage("lifecycle");
    let identity = fs::metadata(&stage).expect("stage metadata");
    assert_eq!(
        transaction.commit(CleanupStageKind::Remove, identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Retained
    );
    assert_eq!(
        transaction.finalize(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Retained
    );
    fs::remove_dir(stage.join("entry")).expect("family finalizer removes entry");
    fs::remove_file(stage.join(REMOVE_RECORD)).expect("family finalizer removes record");
    fs::remove_dir(&stage).expect("family finalizer removes stage");
    assert_eq!(
        transaction.finalize(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Disposed
    );
    assert!(!stage.exists());
    drop(transaction);
    let mut reopened = begin_cleanup_journal(&case.root).expect("reopen transaction");
    assert_eq!(reopened.reconcile().outcome, CleanupJournalOutcome::Disposed);
    assert_eq!(reopened.journal.live.len(), 0);
}

fn assert_invalidated_operations(transaction: &mut CleanupJournalTransaction) {
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Unknown
    );
    assert_eq!(
        transaction.commit(CleanupStageKind::Remove, 0, 0).outcome,
        CleanupJournalOutcome::Unknown
    );
    assert_eq!(transaction.finalize(0, 0).outcome, CleanupJournalOutcome::Unknown);
    assert_eq!(transaction.preserve(0, 0).outcome, CleanupJournalOutcome::Unknown);
    assert_eq!(transaction.attest_preserved(0, 0).outcome, CleanupJournalOutcome::Unknown);
}

#[test]
fn publication_failures_fail_closed_and_reopen_without_generation_gaps() {
    for (point, label, generation, reserved) in [
        (JournalIoFailurePoint::TemporaryOpen, "publish-open", 1, 0),
        (JournalIoFailurePoint::Write, "publish-write", 1, 0),
        (JournalIoFailurePoint::FileSync, "publish-file-sync", 1, 0),
        (JournalIoFailurePoint::Rename, "publish-rename", 1, 0),
        (JournalIoFailurePoint::PublishRootSync, "publish-root-sync", 2, 1),
    ] {
        let case = Case::new(label);
        let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
        fail_next_journal_io_at(point);
        assert_eq!(
            transaction.reserve(CleanupStageKind::Remove).outcome,
            CleanupJournalOutcome::Unknown,
            "failure at {point:?}"
        );
        assert!(transaction.invalidated, "failure at {point:?}");
        assert_invalidated_operations(&mut transaction);
        drop(transaction);

        let reopened = begin_cleanup_journal(&case.root).expect("reopen transaction");
        assert_eq!(reopened.journal.generation, generation, "failure at {point:?}");
        assert_eq!(reopened.journal.reserved.len(), reserved, "failure at {point:?}");
        assert!(reopened.journal.live.is_empty(), "failure at {point:?}");
        if matches!(
            point,
            JournalIoFailurePoint::Write
                | JournalIoFailurePoint::FileSync
                | JournalIoFailurePoint::Rename
        ) {
            let residue = fs::read_dir(&case.root)
                .expect("list failed-publication residue")
                .filter_map(Result::ok)
                .filter(|entry| {
                    entry.file_name().to_string_lossy().starts_with(JOURNAL_TEMP_PREFIX)
                })
                .count();
            assert_eq!(residue, 1, "failure at {point:?} must preserve its temp");
        }
    }
}

#[test]
fn failed_commit_is_not_loaded_as_live_and_reconciles_after_reopen() {
    let case = Case::new("commit-failure");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Retained
    );
    let stage = case.remove_stage("commitfailure");
    let identity = fs::metadata(&stage).expect("stage identity");

    fail_next_journal_io_at(JournalIoFailurePoint::FileSync);
    assert_eq!(
        transaction.commit(CleanupStageKind::Remove, identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Unknown
    );
    assert!(transaction.invalidated);
    assert_invalidated_operations(&mut transaction);
    drop(transaction);

    let mut reopened = begin_cleanup_journal(&case.root).expect("reopen transaction");
    assert_eq!(reopened.journal.generation, 2);
    assert_eq!(reopened.journal.reserved.len(), 1);
    assert!(reopened.journal.live.is_empty());
    assert_eq!(reopened.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(reopened.journal.reserved.len(), 1);
    assert!(reopened.journal.live.is_empty());
    assert_eq!(
        fs::read_dir(&case.root)
            .expect("list preserved publication residue")
            .filter_map(Result::ok)
            .filter(|entry| {
                entry.file_name().to_string_lossy().starts_with(JOURNAL_TEMP_PREFIX)
            })
            .count(),
        1,
        "manual recovery is required before reconciliation can continue"
    );
}

fn assert_reopen_sync_fails(case: &Case) {
    fail_next_journal_io_at(JournalIoFailurePoint::BeginRootSync);
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
}

#[test]
fn post_rename_commit_requires_durable_reopen_before_idempotent_success() {
    let case = Case::new("commit-root-sync-failure");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Retained
    );
    let stage = case.remove_stage("commitrootsync");
    let identity = fs::metadata(&stage).expect("stage identity");

    fail_next_journal_io_at(JournalIoFailurePoint::PublishRootSync);
    assert_eq!(
        transaction.commit(CleanupStageKind::Remove, identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Unknown
    );
    assert!(transaction.invalidated);
    assert_invalidated_operations(&mut transaction);
    drop(transaction);

    assert_reopen_sync_fails(&case);
    assert_reopen_sync_fails(&case);
    let mut reopened = begin_cleanup_journal(&case.root).expect("durably reopen transaction");
    assert_eq!(reopened.journal.generation, 3);
    assert!(reopened.journal.reserved.is_empty());
    assert_eq!(reopened.journal.live.len(), 1);
    assert_eq!(
        reopened.commit(CleanupStageKind::Remove, identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Retained
    );
    assert_eq!(reopened.reconcile().outcome, CleanupJournalOutcome::Retained);
}

#[test]
fn failed_preserve_cannot_be_acknowledged_until_reopen() {
    let case = Case::new("preserve-failure");
    let stage = case.remove_stage("preservefailure");
    let identity = fs::metadata(&stage).expect("stage identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);

    fail_next_journal_io_at(JournalIoFailurePoint::FileSync);
    assert_eq!(
        transaction.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Unknown
    );
    assert!(transaction.invalidated);
    assert_invalidated_operations(&mut transaction);
    drop(transaction);

    let mut reopened = begin_cleanup_journal(&case.root).expect("reopen transaction");
    assert_eq!(reopened.journal.generation, 2);
    assert!(!reopened.journal.live[0].preserved);
    assert_eq!(
        reopened.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    assert_eq!(
        reopened.attest_preserved(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
}

#[test]
fn post_rename_preserve_requires_durable_reopen_before_idempotent_success() {
    let case = Case::new("preserve-root-sync-failure");
    let stage = case.remove_stage("preserverootsync");
    let identity = fs::metadata(&stage).expect("stage identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);

    fail_next_journal_io_at(JournalIoFailurePoint::PublishRootSync);
    assert_eq!(
        transaction.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Unknown
    );
    assert!(transaction.invalidated);
    assert_invalidated_operations(&mut transaction);
    drop(transaction);

    assert_reopen_sync_fails(&case);
    let mut reopened = begin_cleanup_journal(&case.root).expect("durably reopen transaction");
    assert_eq!(reopened.journal.generation, 3);
    assert!(reopened.journal.live[0].preserved);
    assert_eq!(
        reopened.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    assert_eq!(
        reopened.attest_preserved(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    assert_eq!(reopened.reconcile().outcome, CleanupJournalOutcome::Preserved);
}

#[test]
fn preserved_stage_is_durable_nonblocking_and_clears_after_manual_removal() {
    let case = Case::new("preserved");
    let stage = case.remove_stage("preserved");
    let identity = fs::metadata(&stage).expect("stage identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(
        transaction.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    assert_eq!(
        transaction.attest_preserved(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    drop(transaction);

    let mut resumed = begin_cleanup_journal(&case.root).expect("reopen preserved transaction");
    assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Preserved);
    assert_eq!(resumed.journal.live.len(), 1);
    assert_eq!(
        resumed.attest_preserved(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    assert_eq!(
        resumed.reserve(CleanupStageKind::OwnerBackup).outcome,
        CleanupJournalOutcome::Retained
    );
    fs::remove_dir_all(&stage).expect("manual recovery removes preserved stage");
    assert_eq!(
        resumed.finalize(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Disposed
    );
    assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Disposed);
    assert!(resumed.journal.live.is_empty());
    assert!(resumed.journal.reserved.is_empty());
}

#[test]
fn preserved_journal_round_trips_through_v1_reader_for_downgrade_recovery() {
    let case = Case::new("preserved-v1-downgrade");
    let stage = case.remove_stage("preservedv1");
    let identity = fs::metadata(&stage).expect("stage identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(
        transaction.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    drop(transaction);

    let slots = [0, 1].map(|slot| {
        let path = case.root.join(journal_slot_name(slot));
        let bytes = fs::read(&path).expect("read preserved journal slot");
        let legacy: V1JournalEnvelope =
            serde_json::from_slice(&bytes).expect("v1 reader ignores preservation fields");
        assert_eq!(v1_payload_checksum(&legacy.payload), legacy.checksum);
        (legacy.payload.generation, path, legacy)
    });
    let (_, latest_path, latest) = slots
        .into_iter()
        .max_by_key(|(generation, _, _)| *generation)
        .expect("select latest v1-readable journal slot");
    assert_eq!(latest.payload.version, JOURNAL_VERSION);
    assert_eq!(latest.payload.live.len(), 1);
    assert_eq!(latest.payload.live[0].relative_path, stage.file_name().unwrap().to_string_lossy());
    assert!(stage.exists());

    // A v1 reader drops `preserved` and its additive checksum when it writes back.
    let downgraded = serde_json::to_vec(&latest).expect("serialize v1 journal envelope");
    fs::write(&latest_path, downgraded).expect("persist v1-compatible journal slot");
    let mut resumed = begin_cleanup_journal(&case.root).expect("v1 journal permits startup");
    assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert!(stage.join("entry").exists());

    fs::remove_dir_all(&stage).expect("manual recovery removes preserved stage");
    assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Disposed);
    assert!(resumed.journal.live.is_empty());
    assert!(resumed.journal.reserved.is_empty());
}

#[test]
fn rejects_a_tampered_preserved_stage_marker() {
    let case = Case::new("preserved-checksum");
    let stage = case.remove_stage("preservedchecksum");
    let identity = fs::metadata(&stage).expect("stage identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(
        transaction.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    let latest_slot = usize::try_from(transaction.journal.generation % JOURNAL_SLOT_COUNT as u64)
        .expect("slot index");
    drop(transaction);

    let path = case.root.join(journal_slot_name(latest_slot));
    let bytes = fs::read(&path).expect("read preserved journal slot");
    let mut envelope: JournalEnvelope =
        serde_json::from_slice(&bytes).expect("parse preserved journal envelope");
    assert!(envelope.preservation_checksum.is_some());
    envelope.payload.live[0].preserved = false;
    fs::write(&path, serde_json::to_vec(&envelope).expect("serialize tampered journal"))
        .expect("write tampered journal");
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
}

#[test]
fn preserved_stage_path_replacement_is_conflict_and_is_not_skipped() {
    let case = Case::new("preserved-replacement");
    let stage = case.remove_stage("preserved");
    let identity = fs::metadata(&stage).expect("stage identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(
        transaction.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );

    let saved = case.root.join("attested-stage");
    fs::rename(&stage, &saved).expect("retain attested stage");
    fs::create_dir(&stage).expect("replace preserved path");
    fs::write(stage.join("foreign"), b"foreign stage").expect("write foreign marker");

    assert_eq!(
        transaction.attest_preserved(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Conflict
    );
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Conflict);
    assert_eq!(fs::read(stage.join("foreign")).expect("foreign stage survives"), b"foreign stage");
    assert!(saved.join("entry").exists());
    assert_eq!(transaction.journal.live.len(), 1);
}

#[test]
fn cannot_publish_preserved_marker_for_a_replaced_stage_path() {
    let case = Case::new("preserve-replacement");
    let stage = case.remove_stage("preserved");
    let identity = fs::metadata(&stage).expect("stage identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    let saved = case.root.join("attested-stage");
    fs::rename(&stage, &saved).expect("retain attested stage");
    fs::create_dir(&stage).expect("replace stage path");

    assert_eq!(
        transaction.preserve(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Conflict
    );
    assert_eq!(
        transaction.attest_preserved(identity.dev(), identity.ino()).outcome,
        CleanupJournalOutcome::Retained
    );
    assert!(saved.join("entry").exists());
    assert!(stage.exists());
}

#[test]
fn migrates_one_recognized_stage_per_durable_pass() {
    let case = Case::new("migration");
    let first = case.remove_stage("first");
    let second = case.remove_stage("second");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Budget);
    assert_eq!(transaction.journal.live.len(), 1);
    drop(transaction);
    fs::remove_dir_all(&first).expect("first family finalizer");
    fs::remove_dir_all(&second).expect("second family finalizer");
    for _ in 0..4 {
        let mut pass = begin_cleanup_journal(&case.root).expect("resume transaction");
        let outcome = pass.reconcile().outcome;
        drop(pass);
        if outcome == CleanupJournalOutcome::Disposed {
            break;
        }
    }
    assert!(!first.exists());
    assert!(!second.exists());
}

#[test]
fn rejects_malformed_or_foreign_entries_without_mutation() {
    let case = Case::new("foreign");
    let malformed = case.root.join(format!("{REMOVE_PREFIX}bad-name"));
    fs::create_dir(&malformed).expect("create malformed stage");
    fs::write(case.root.join("foreign"), b"preserve").expect("write foreign entry");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
    assert!(malformed.exists());
    assert!(case.root.join("foreign").exists());
}

#[test]
fn leaves_stage_shaped_content_outside_exact_legacy_locations_untouched() {
    let case = Case::new("nested-malicious");
    let nested = case
        .root
        .join("sytui-node-worker-2000000000-runtime")
        .join("payload")
        .join("user")
        .join(format!("{REMOVE_PREFIX}malicious"));
    fs::create_dir_all(&nested).expect("create nested stage-shaped content");
    fs::write(nested.join("marker"), b"preserve").expect("write nested marker");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Disposed);
    assert_eq!(fs::read(nested.join("marker")).expect("read nested marker"), b"preserve");
}

#[test]
fn rejects_symlinked_stage_entries_without_following_them() {
    let case = Case::new("symlink-stage");
    let target = case.root.join("target");
    fs::create_dir(&target).expect("create symlink target");
    let target_identity = fs::metadata(&target).expect("target identity");
    let stage = case.root.join(format!("{REMOVE_PREFIX}symlink"));
    fs::create_dir(&stage).expect("create symlink stage");
    symlink(&target, stage.join("entry")).expect("create staged symlink");
    fs::write(stage.join(REMOVE_RECORD), terminal_remove_record(&target_identity))
        .expect("write symlink record");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
    assert!(
        stage.join("entry").symlink_metadata().expect("symlink metadata").file_type().is_symlink()
    );
    assert!(target.exists());
}

#[test]
fn rejects_malformed_temporary_and_unterminated_records() {
    let malformed = Case::new("malformed-temp");
    let stage = malformed.remove_stage("temporary");
    fs::write(stage.join(format!("{REMOVE_RECORD_TEMP_PREFIX}bad")), b"residue")
        .expect("write malformed temporary");
    let mut transaction = begin_cleanup_journal(&malformed.root).expect("open transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
    drop(transaction);
    drop(malformed);

    let unterminated = Case::new("unterminated-record");
    let stage = unterminated.remove_stage("unterminated");
    let record = fs::read_to_string(stage.join(REMOVE_RECORD)).expect("read record");
    fs::write(stage.join(REMOVE_RECORD), record.trim_end()).expect("truncate record newline");
    let mut transaction =
        begin_cleanup_journal(&unterminated.root).expect("open unterminated transaction");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
}

#[test]
fn resumes_nested_ownerless_removal_before_finalizing_its_container() {
    let case = Case::new("ownerless-crash");
    let source = case.root.join("source");
    fs::create_dir(&source).expect("create ownerless source");
    let source_identity = fs::metadata(&source).expect("ownerless source identity");
    let ownerless = case.root.join(format!(
        "{OWNERLESS_PREFIX}{}-{}-crash",
        source_identity.dev(),
        source_identity.ino()
    ));
    let mut ownerless_transaction =
        begin_cleanup_journal(&case.root).expect("open ownerless transaction");
    assert_eq!(
        ownerless_transaction.reserve(CleanupStageKind::Ownerless).outcome,
        CleanupJournalOutcome::Retained
    );
    fs::create_dir(&ownerless).expect("create ownerless stage");
    fs::rename(&source, ownerless.join("directory")).expect("stage ownerless directory");
    let ownerless_identity = fs::metadata(&ownerless).expect("ownerless stage identity");
    assert_eq!(
            ownerless_transaction
                .commit(
                    CleanupStageKind::Ownerless,
                    ownerless_identity.dev(),
                    ownerless_identity.ino(),
                )
                .outcome,
            CleanupJournalOutcome::Retained
        );
    drop(ownerless_transaction);

    let mut removal_transaction =
        begin_cleanup_journal(&case.root).expect("open nested removal transaction");
    assert_eq!(
        removal_transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Retained
    );
    let nested = ownerless.join("directory").join(format!("{REMOVE_PREFIX}nested"));
    fs::create_dir(&nested).expect("create nested removal stage");
    let nested_entry = nested.join("entry");
    fs::create_dir(&nested_entry).expect("create nested removal entry");
    let nested_source = fs::metadata(&nested_entry).expect("nested source identity");
    fs::write(nested.join(REMOVE_RECORD), terminal_remove_record(&nested_source))
        .expect("write nested removal record");
    let nested_identity = fs::metadata(&nested).expect("nested stage identity");
    assert_eq!(
        removal_transaction
            .commit(CleanupStageKind::Remove, nested_identity.dev(), nested_identity.ino(),)
            .outcome,
        CleanupJournalOutcome::Retained
    );
    drop(removal_transaction);

    let mut resumed = begin_cleanup_journal(&case.root).expect("resume crashed transaction");
    assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(
        resumed.journal.cursor,
        Some(CleanupCursor { device: nested_identity.dev(), inode: nested_identity.ino() })
    );
    fs::remove_dir(&nested_entry).expect("finalize nested entry");
    fs::remove_file(nested.join(REMOVE_RECORD)).expect("finalize nested record");
    fs::remove_dir(&nested).expect("finalize nested stage");
    assert_eq!(
        resumed.finalize(nested_identity.dev(), nested_identity.ino()).outcome,
        CleanupJournalOutcome::Disposed
    );
    fs::remove_dir(ownerless.join("directory")).expect("finalize ownerless payload");
    fs::remove_dir(&ownerless).expect("finalize ownerless container");
    assert_eq!(
        resumed.finalize(ownerless_identity.dev(), ownerless_identity.ino()).outcome,
        CleanupJournalOutcome::Disposed
    );
}

#[test]
fn preserves_a_replaced_owner_backup_stage_after_crash_recovery() {
    let case = Case::new("owner-backup-crash");
    let quarantine = case.root.join(format!("{QUARANTINE_PREFIX}{}-crash", std::process::id()));
    fs::create_dir(&quarantine).expect("create quarantine");
    let source = quarantine.join(OWNER_BACKUP_FILE);
    fs::write(&source, b"attested owner backup").expect("write owner backup");
    let source_identity = fs::metadata(&source).expect("owner backup identity");
    let stage = quarantine.join(format!(
        "{OWNER_BACKUP_PREFIX}{}-{}-crash",
        source_identity.dev(),
        source_identity.ino()
    ));
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(
        transaction.reserve(CleanupStageKind::OwnerBackup).outcome,
        CleanupJournalOutcome::Retained
    );
    fs::create_dir(&stage).expect("create owner-backup stage");
    fs::rename(&source, stage.join("entry")).expect("retire owner backup");
    File::open(stage.join("entry")).expect("open staged backup").sync_all().expect("sync backup");
    File::open(&stage).expect("open stage").sync_all().expect("sync stage");
    File::open(&quarantine).expect("open quarantine").sync_all().expect("sync quarantine");
    let stage_identity = fs::metadata(&stage).expect("stage identity");
    assert_eq!(
        transaction
            .commit(CleanupStageKind::OwnerBackup, stage_identity.dev(), stage_identity.ino(),)
            .outcome,
        CleanupJournalOutcome::Retained
    );
    let saved = quarantine.join("attested-owner-backup");
    fs::rename(stage.join("entry"), &saved).expect("retain attested backup");
    fs::write(stage.join("entry"), b"foreign replacement").expect("write replacement");
    drop(transaction);

    let mut resumed = begin_cleanup_journal(&case.root).expect("resume crashed transaction");
    assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Conflict);
    assert_eq!(
        fs::read(stage.join("entry")).expect("staged backup survives"),
        b"foreign replacement"
    );
    assert_eq!(fs::read(saved).expect("attested backup survives"), b"attested owner backup");
    assert_eq!(resumed.journal.live.len(), 1);
}

#[test]
fn resumes_a_journal_larger_than_one_operation_budget() {
    let case = Case::new("budget");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    transaction.journal.live = (0..(MAX_CLEANUP_OPERATIONS + 32))
        .map(|index| LiveStage {
            kind: CleanupStageKind::Remove,
            relative_path: format!("{REMOVE_PREFIX}missing{index}"),
            device: index as u64 + 1,
            inode: index as u64 + 1,
            directory: true,
            preserved: false,
        })
        .collect();
    transaction.publish().expect("publish oversized journal");
    drop(transaction);
    let mut outcome = CleanupJournalOutcome::Budget;
    for _ in 0..4 {
        let mut resumed = begin_cleanup_journal(&case.root).expect("resume transaction");
        outcome = resumed.reconcile().outcome;
        drop(resumed);
        if outcome == CleanupJournalOutcome::Disposed {
            break;
        }
    }
    assert_eq!(outcome, CleanupJournalOutcome::Disposed);
}

#[test]
fn rejects_any_existing_corrupt_generation() {
    let case = Case::new("corruption");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    transaction.journal.reserved.push(CleanupStageKind::Remove);
    transaction.publish().expect("publish second generation");
    let newest = transaction.journal.generation;
    drop(transaction);
    mark_legacy_lock(&case.root);
    fs::write(case.root.join(journal_slot_name((newest % 2) as usize)), b"corrupt\n")
        .expect("corrupt newest slot");
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
}

#[test]
fn accepts_a_new_dual_slot_bootstrap_on_reopen() {
    let case = Case::new("dual-slot-bootstrap");
    let transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
    assert!(case.root.join(journal_slot_name(0)).exists());
    assert!(case.root.join(journal_slot_name(1)).exists());
    drop(transaction);
    let reopened = begin_cleanup_journal(&case.root).expect("reopen dual-slot bootstrap");
    assert_eq!(reopened.journal.generation, 1);
}

#[test]
fn resumes_pending_lock_published_before_first_flock_on_same_inode() {
    let case = Case::new("pending-before-flock");
    fail_next_journal_io_at(JournalIoFailurePoint::LockPublished);
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
    assert!(!case.root.join(journal_slot_name(0)).exists());
    assert!(!case.root.join(journal_slot_name(1)).exists());
    assert_eq!(lock_state_byte(&case.root), LOCK_V2_PENDING);
    let inode = fs::metadata(case.root.join(LOCK_FILE)).expect("lock metadata").ino();

    let transaction = begin_cleanup_journal(&case.root).expect("resume pending lock");
    assert_eq!(transaction.journal.generation, 1);
    assert_eq!(lock_state_byte(&case.root), LOCK_V2_READY);
    assert_eq!(
        fs::metadata(case.root.join(LOCK_FILE)).expect("resumed lock metadata").ino(),
        inode
    );
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Busy));
}

#[test]
fn resumes_pending_generation_zero_without_rewriting_it() {
    let case = Case::new("pending-generation-zero");
    fail_next_journal_io_at(JournalIoFailurePoint::BootstrapGenerationZero);
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
    assert_eq!(lock_state_byte(&case.root), LOCK_V2_PENDING);
    assert_eq!(read_journal_slot(&case.root, 0).generation, 0);
    assert!(!case.root.join(journal_slot_name(1)).exists());
    let slot_zero = fs::read(case.root.join(journal_slot_name(0))).expect("save generation zero");

    let transaction = begin_cleanup_journal(&case.root).expect("resume generation zero");
    assert_eq!(transaction.journal.generation, 1);
    assert_eq!(lock_state_byte(&case.root), LOCK_V2_READY);
    assert_eq!(
        fs::read(case.root.join(journal_slot_name(0))).expect("read generation zero"),
        slot_zero
    );
}

#[test]
fn pending_ready_write_and_sync_failures_never_admit_unready_state() {
    let write_case = Case::new("ready-write-failure");
    leave_pending_initial_pair(&write_case.root);
    let pending_marker = fs::read(write_case.root.join(LOCK_FILE)).expect("save pending marker");
    let slots = [
        fs::read(write_case.root.join(journal_slot_name(0))).expect("save slot zero"),
        fs::read(write_case.root.join(journal_slot_name(1))).expect("save slot one"),
    ];
    let transaction = begin_cleanup_journal(&write_case.root).expect("retry ready write");
    assert_eq!(transaction.journal.generation, 1);
    assert_eq!(lock_state_byte(&write_case.root), LOCK_V2_READY);
    assert_eq!(
        fs::read(write_case.root.join(journal_slot_name(0))).expect("read slot zero"),
        slots[0]
    );
    assert_eq!(
        fs::read(write_case.root.join(journal_slot_name(1))).expect("read slot one"),
        slots[1]
    );
    assert_ne!(
        fs::read(write_case.root.join(LOCK_FILE)).expect("read ready marker"),
        pending_marker
    );
    drop(transaction);
    drop(write_case);

    let sync_case = Case::new("ready-sync-failure");
    fail_next_journal_io_at(JournalIoFailurePoint::ReadyFileSync);
    assert_eq!(begin_cleanup_journal(&sync_case.root).err(), Some(CleanupJournalOutcome::Unknown));
    assert_eq!(lock_state_byte(&sync_case.root), LOCK_V2_READY);
    fail_next_journal_io_at(JournalIoFailurePoint::ReadyReopenSync);
    assert_eq!(begin_cleanup_journal(&sync_case.root).err(), Some(CleanupJournalOutcome::Unknown));
    assert_eq!(lock_state_byte(&sync_case.root), LOCK_V2_READY);
    let reopened = begin_cleanup_journal(&sync_case.root).expect("durably reopen ready marker");
    assert_eq!(reopened.journal.generation, 1);
}

#[test]
fn lock_publication_file_and_directory_sync_failures_do_not_admit() {
    let file_sync_case = Case::new("lock-file-sync-failure");
    fail_next_journal_io_at(JournalIoFailurePoint::LockPublishFileSync);
    assert_eq!(
        begin_cleanup_journal(&file_sync_case.root).err(),
        Some(CleanupJournalOutcome::Unknown)
    );
    assert!(!file_sync_case.root.join(LOCK_FILE).exists());
    assert!(!file_sync_case.root.join(journal_slot_name(0)).exists());
    drop(file_sync_case);

    let directory_sync_case = Case::new("lock-directory-sync-failure");
    fail_next_journal_io_at(JournalIoFailurePoint::LockPublishRootSync);
    assert_eq!(
        begin_cleanup_journal(&directory_sync_case.root).err(),
        Some(CleanupJournalOutcome::Unknown)
    );
    assert_eq!(lock_state_byte(&directory_sync_case.root), LOCK_V2_PENDING);
    assert!(!directory_sync_case.root.join(journal_slot_name(0)).exists());
    let resumed = begin_cleanup_journal(&directory_sync_case.root)
        .expect("resume after directory sync failure");
    assert_eq!(resumed.journal.generation, 1);
}

#[test]
fn pending_capacity_returns_cap_without_mutation() {
    let case = Case::new("pending-capacity");
    leave_pending_initial_pair(&case.root);
    let mut over_capacity = read_journal_slot(&case.root, 1);
    over_capacity.reserved = vec![CleanupStageKind::Remove; MAX_STAGE_TRANSACTIONS + 1];
    write_journal_slot(&case.root, over_capacity);
    let marker = fs::read(case.root.join(LOCK_FILE)).expect("save pending marker");
    let slots = [
        fs::read(case.root.join(journal_slot_name(0))).expect("save slot zero"),
        fs::read(case.root.join(journal_slot_name(1))).expect("save slot one"),
    ];

    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Cap));
    assert_eq!(fs::read(case.root.join(LOCK_FILE)).expect("read pending marker"), marker);
    assert_eq!(fs::read(case.root.join(journal_slot_name(0))).expect("read slot zero"), slots[0]);
    assert_eq!(fs::read(case.root.join(journal_slot_name(1))).expect("read slot one"), slots[1]);
}

#[test]
fn pending_bootstrap_rejects_noninitial_or_foreign_history_without_mutation() {
    for scenario in ["newer", "nonempty", "slot-one-only", "gapped", "root-mismatch", "corrupt"] {
        let case = Case::new(&format!("pending-invalid-{scenario}"));
        leave_pending_initial_pair(&case.root);
        match scenario {
            "newer" => {
                let mut payload = read_journal_slot(&case.root, 1);
                payload.version = JOURNAL_VERSION + 1;
                write_journal_slot(&case.root, payload);
            }
            "nonempty" => {
                let mut payload = read_journal_slot(&case.root, 1);
                payload.reserved.push(CleanupStageKind::Remove);
                write_journal_slot(&case.root, payload);
            }
            "slot-one-only" => {
                fs::remove_file(case.root.join(journal_slot_name(0))).expect("remove slot zero");
            }
            "gapped" => {
                let mut payload = read_journal_slot(&case.root, 0);
                payload.generation = 2;
                write_journal_slot(&case.root, payload);
            }
            "root-mismatch" => {
                let mut payload = read_journal_slot(&case.root, 0);
                payload.root.inode = payload.root.inode.checked_add(1).expect("increment inode");
                write_journal_slot(&case.root, payload);
            }
            "corrupt" => fs::write(case.root.join(journal_slot_name(0)), b"corrupt\n")
                .expect("corrupt pending slot"),
            _ => unreachable!(),
        }
        let marker = fs::read(case.root.join(LOCK_FILE)).expect("save pending marker");
        let zero_path = case.root.join(journal_slot_name(0));
        let one_path = case.root.join(journal_slot_name(1));
        let zero = zero_path.exists().then(|| fs::read(&zero_path).expect("save slot zero"));
        let one = one_path.exists().then(|| fs::read(&one_path).expect("save slot one"));

        assert_eq!(
            begin_cleanup_journal(&case.root).err(),
            Some(CleanupJournalOutcome::Unknown),
            "pending history {scenario}"
        );
        assert_eq!(fs::read(case.root.join(LOCK_FILE)).expect("read pending marker"), marker);
        assert_eq!(zero_path.exists(), zero.is_some());
        assert_eq!(one_path.exists(), one.is_some());
        if let Some(zero) = zero {
            assert_eq!(fs::read(zero_path).expect("read slot zero"), zero);
        }
        if let Some(one) = one {
            assert_eq!(fs::read(one_path).expect("read slot one"), one);
        }
    }
}

#[test]
fn preflock_pending_observation_does_not_override_fresh_ready_state() {
    let case = Case::new("fresh-ready-after-flock");
    let root = case.root.clone();
    journal_io_hook_at(JournalIoFailurePoint::BeforeFlock, move || {
        let (mut child, mut output) = spawn_helper("try", &root);
        read_marker(&mut output, "OUTCOME:acquired");
        assert!(child.wait().expect("wait competing bootstrap").success());
    });

    let transaction = begin_cleanup_journal(&case.root).expect("open using fresh ready state");
    assert_eq!(transaction.journal.generation, 1);
    assert_eq!(lock_state_byte(&case.root), LOCK_V2_READY);
}

#[test]
fn ready_transition_revalidates_root_authority_at_write_and_sync() {
    for point in [JournalIoFailurePoint::ReadyWrite, JournalIoFailurePoint::ReadyFileSync] {
        let case = Case::new(&format!("ready-authority-{point:?}"));
        let root = case.root.join("active");
        fs::create_dir(&root).expect("create active root");
        fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).expect("secure active root");
        leave_pending_initial_pair(&root);
        let moved = case.root.join("moved");
        let foreign = case.root.join("foreign");
        fs::create_dir(&foreign).expect("create foreign root");
        fs::set_permissions(&foreign, fs::Permissions::from_mode(0o700))
            .expect("secure foreign root");
        let foreign_lock = foreign.join(LOCK_FILE);
        fs::write(&foreign_lock, b"foreign lock").expect("write foreign lock");
        let hook_root = root.clone();
        let hook_moved = moved.clone();
        let hook_foreign = foreign.clone();
        journal_io_hook_at(point, move || {
            fs::rename(&hook_root, &hook_moved).expect("move retained root");
            symlink(&hook_foreign, &hook_root).expect("rebind root path");
        });

        assert_eq!(begin_cleanup_journal(&root).err(), Some(CleanupJournalOutcome::Unknown));
        assert_eq!(fs::read(&foreign_lock).expect("read foreign lock"), b"foreign lock");
        assert_eq!(
            lock_state_byte(&moved),
            if point == JournalIoFailurePoint::ReadyWrite {
                LOCK_V2_PENDING
            } else {
                LOCK_V2_READY
            }
        );
    }
}

#[test]
fn ready_transition_revalidates_lock_pathname_at_write_and_sync() {
    for point in [JournalIoFailurePoint::ReadyWrite, JournalIoFailurePoint::ReadyFileSync] {
        let case = Case::new(&format!("ready-lock-path-{point:?}"));
        leave_pending_initial_pair(&case.root);
        let lock_path = case.root.join(LOCK_FILE);
        let retained_path = case.root.join("retained-lock-inode");
        let lock_inode = fs::metadata(&lock_path).expect("lock metadata").ino();
        let replacement = b"replacement lock";
        let hook_lock = lock_path.clone();
        let hook_retained = retained_path.clone();
        journal_io_hook_at(point, move || {
            fs::rename(&hook_lock, &hook_retained).expect("retain original lock inode");
            fs::write(&hook_lock, replacement).expect("replace lock pathname");
            fs::set_permissions(&hook_lock, fs::Permissions::from_mode(0o600))
                .expect("secure replacement lock");
        });

        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
        assert_eq!(fs::metadata(&retained_path).expect("retained lock metadata").ino(), lock_inode);
        assert_ne!(fs::metadata(&lock_path).expect("replacement metadata").ino(), lock_inode);
        assert_eq!(fs::read(&lock_path).expect("read replacement lock"), replacement);
        assert_eq!(
            lock_state_byte_at(&retained_path),
            if point == JournalIoFailurePoint::ReadyWrite {
                LOCK_V2_PENDING
            } else {
                LOCK_V2_READY
            }
        );
    }
}

#[test]
fn invalid_new_lock_markers_fail_closed_without_rewrite() {
    for scenario in ["invalid-state", "truncated", "trailing"] {
        let case = Case::new(&format!("invalid-lock-marker-{scenario}"));
        let transaction = begin_cleanup_journal(&case.root).expect("bootstrap journal");
        drop(transaction);
        let lock_path = case.root.join(LOCK_FILE);
        let mut bytes = fs::read(&lock_path).expect("read ready marker");
        match scenario {
            "invalid-state" => bytes[LOCK_V2_HEADER.len() + b"\nstate=".len()] = b'X',
            "truncated" => {
                bytes.pop();
            }
            "trailing" => bytes.push(b'X'),
            _ => unreachable!(),
        }
        fs::write(&lock_path, &bytes).expect("write invalid marker");

        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
        assert_eq!(fs::read(lock_path).expect("read preserved invalid marker"), bytes);
    }
}

#[test]
fn legacy_v1_lock_keeps_intact_dual_slot_history_and_rejects_empty_history() {
    let valid_case = Case::new("legacy-valid");
    let transaction = begin_cleanup_journal(&valid_case.root).expect("bootstrap journal");
    drop(transaction);
    let slots = [
        fs::read(valid_case.root.join(journal_slot_name(0))).expect("save slot zero"),
        fs::read(valid_case.root.join(journal_slot_name(1))).expect("save slot one"),
    ];
    mark_legacy_lock(&valid_case.root);
    let legacy = fs::read(valid_case.root.join(LOCK_FILE)).expect("save legacy header");
    let reopened = begin_cleanup_journal(&valid_case.root).expect("reopen legacy dual slots");
    assert_eq!(reopened.journal.generation, 1);
    assert_eq!(fs::read(valid_case.root.join(LOCK_FILE)).expect("read legacy lock"), legacy);
    assert_eq!(
        fs::read(valid_case.root.join(journal_slot_name(0))).expect("read slot zero"),
        slots[0]
    );
    assert_eq!(
        fs::read(valid_case.root.join(journal_slot_name(1))).expect("read slot one"),
        slots[1]
    );
    drop(reopened);
    drop(valid_case);

    let empty_case = Case::new("legacy-empty");
    mark_legacy_lock(&empty_case.root);
    let legacy = fs::read(empty_case.root.join(LOCK_FILE)).expect("save empty legacy header");
    assert_eq!(begin_cleanup_journal(&empty_case.root).err(), Some(CleanupJournalOutcome::Unknown));
    assert_eq!(fs::read(empty_case.root.join(LOCK_FILE)).expect("read legacy header"), legacy);
}

#[test]
fn missing_lock_never_promotes_existing_ready_or_legacy_slots_to_pending() {
    for legacy in [false, true] {
        let case = Case::new(if legacy { "missing-legacy-lock" } else { "missing-ready-lock" });
        let transaction = begin_cleanup_journal(&case.root).expect("bootstrap journal");
        drop(transaction);
        if legacy {
            mark_legacy_lock(&case.root);
        }
        let slots = [
            fs::read(case.root.join(journal_slot_name(0))).expect("save slot zero"),
            fs::read(case.root.join(journal_slot_name(1))).expect("save slot one"),
        ];
        fs::remove_file(case.root.join(LOCK_FILE)).expect("remove lock fixture");

        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
        assert!(!case.root.join(LOCK_FILE).exists());
        assert_eq!(
            fs::read(case.root.join(journal_slot_name(0))).expect("read slot zero"),
            slots[0]
        );
        assert_eq!(
            fs::read(case.root.join(journal_slot_name(1))).expect("read slot one"),
            slots[1]
        );
    }
}

#[test]
fn rejects_legacy_nonconsecutive_and_root_mismatched_histories() {
    let gap_case = Case::new("legacy-gap");
    let mut transaction = begin_cleanup_journal(&gap_case.root).expect("bootstrap journal");
    transaction.publish().expect("publish generation two");
    let mut gap = read_journal_slot(&gap_case.root, 0);
    gap.generation = 4;
    write_journal_slot(&gap_case.root, gap);
    drop(transaction);
    mark_legacy_lock(&gap_case.root);
    assert_eq!(begin_cleanup_journal(&gap_case.root).err(), Some(CleanupJournalOutcome::Unknown));
    drop(gap_case);

    let mismatch_case = Case::new("legacy-root-mismatch");
    let transaction = begin_cleanup_journal(&mismatch_case.root).expect("bootstrap journal");
    let mut mismatch = read_journal_slot(&mismatch_case.root, 0);
    mismatch.root.inode = mismatch.root.inode.checked_add(1).expect("increment inode");
    write_journal_slot(&mismatch_case.root, mismatch);
    drop(transaction);
    mark_legacy_lock(&mismatch_case.root);
    assert_eq!(
        begin_cleanup_journal(&mismatch_case.root).err(),
        Some(CleanupJournalOutcome::Unknown)
    );
}

#[test]
fn rejects_either_missing_slot_after_second_generation() {
    for slot in 0..JOURNAL_SLOT_COUNT {
        let case = Case::new(&format!("missing-slot-after-second-{slot}"));
        let mut transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
        transaction.publish().expect("publish second generation");
        assert_eq!(transaction.journal.generation, 2);
        drop(transaction);

        fs::remove_file(case.root.join(journal_slot_name(slot))).expect("remove journal slot");
        assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
    }
}

#[test]
fn rejects_a_legacy_sole_generation_one_slot() {
    let case = Case::new("legacy-sole-generation-one");
    let transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
    drop(transaction);
    mark_legacy_lock(&case.root);
    fs::remove_file(case.root.join(journal_slot_name(0))).expect("remove bootstrap slot");
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
}

#[test]
fn rejects_newer_schema_and_root_mismatch() {
    let case = Case::new("schema");
    let transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    let mut newer = transaction.journal.clone();
    newer.version = JOURNAL_VERSION + 1;
    let envelope = JournalEnvelope {
        checksum: payload_checksum(&newer).expect("checksum newer journal"),
        preservation_checksum: preservation_checksum(&newer).expect("preservation checksum"),
        payload: newer,
    };
    let newer_path = case.root.join(journal_slot_name(0));
    fs::write(&newer_path, serde_json::to_vec(&envelope).expect("serialize newer journal"))
        .expect("write newer journal");
    fs::set_permissions(&newer_path, fs::Permissions::from_mode(0o600))
        .expect("set newer journal mode");
    drop(transaction);
    mark_legacy_lock(&case.root);
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
}

#[test]
fn enforces_checked_reserved_and_live_capacity() {
    let case = Case::new("capacity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    transaction.journal.reserved = vec![CleanupStageKind::Remove; MAX_STAGE_TRANSACTIONS - 1];
    assert_eq!(validate_journal(&transaction.journal), Ok(()));
    transaction.journal.reserved.push(CleanupStageKind::Ownerless);
    assert_eq!(validate_journal(&transaction.journal), Ok(()));
    transaction.journal.reserved.push(CleanupStageKind::OwnerBackup);
    assert_eq!(validate_journal(&transaction.journal), Err(SlotProblem::Cap));
}

#[test]
fn lock_and_journal_files_have_fixed_private_modes() {
    let case = Case::new("modes");
    let transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    let lock = fs::symlink_metadata(case.root.join(LOCK_FILE)).expect("lock metadata");
    let slot =
        fs::symlink_metadata(case.root.join(journal_slot_name(1))).expect("journal metadata");
    assert_eq!(lock.mode() & 0o777, 0o600);
    assert_eq!(lock.nlink(), 1);
    assert_eq!(slot.mode() & 0o777, 0o600);
    assert_eq!(slot.nlink(), 1);
    assert_eq!(lock.uid(), geteuid().as_raw());
    drop(transaction);
}

#[test]
fn preserves_bounded_bootstrap_temps_after_lock_acquisition() {
    let case = Case::new("bootstrap-temp");
    let temporary = case.root.join(format!("{LOCK_TEMP_PREFIX}999-1"));
    fs::write(&temporary, b"interrupted bootstrap").expect("write bootstrap temp");
    fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))
        .expect("set bootstrap temp mode");
    let mut transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
    assert!(temporary.exists(), "begin must not mutate residue before reconcile");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(
        fs::read(&temporary).expect("read preserved bootstrap temp"),
        b"interrupted bootstrap"
    );
}

#[test]
fn publication_rename_stays_bound_to_retained_root_after_path_rebind() {
    let case = Case::new("root-rebind-rename");
    let root = case.root.join("active");
    fs::create_dir(&root).expect("create journal root");
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).expect("secure journal root");
    let moved = case.root.join("moved");
    let foreign = case.root.join("foreign");
    fs::create_dir(&foreign).expect("create replacement target");
    fs::set_permissions(&foreign, fs::Permissions::from_mode(0o700))
        .expect("secure replacement target");
    let foreign_slot = foreign.join(journal_slot_name(0));
    let foreign_lock = foreign.join(LOCK_FILE);
    fs::write(&foreign_slot, b"foreign slot").expect("create colliding slot");
    fs::write(&foreign_lock, b"foreign lock").expect("create colliding lock");

    let mut transaction = begin_cleanup_journal(&root).expect("open journal transaction");
    let hook_root = root;
    let hook_moved = moved.clone();
    let hook_foreign = foreign;
    journal_io_hook_at(JournalIoFailurePoint::Rename, move || {
        fs::rename(&hook_root, &hook_moved).expect("move retained journal root");
        symlink(&hook_foreign, &hook_root).expect("rebind journal root as symlink");
    });

    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Unknown
    );
    assert!(transaction.invalidated);
    assert_eq!(fs::read(&foreign_slot).expect("read colliding slot"), b"foreign slot");
    assert_eq!(fs::read(&foreign_lock).expect("read colliding lock"), b"foreign lock");
    assert_ne!(
        fs::read(moved.join(journal_slot_name(0))).expect("read retained-root publication"),
        b"foreign slot",
        "publication remains bound to the descriptor-retained root"
    );
}

#[test]
fn temporary_cleanup_stays_bound_to_retained_root_after_path_rebind() {
    let case = Case::new("root-rebind-cleanup");
    let root = case.root.join("active");
    fs::create_dir(&root).expect("create journal root");
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).expect("secure journal root");
    let moved = case.root.join("moved");
    let foreign = case.root.join("foreign");
    fs::create_dir(&foreign).expect("create replacement target");
    fs::set_permissions(&foreign, fs::Permissions::from_mode(0o700))
        .expect("secure replacement target");
    let journal_temp_name = format!("{JOURNAL_TEMP_PREFIX}999-1");
    let lock_temp_name = format!("{LOCK_TEMP_PREFIX}999-1");
    let retained_temp = root.join(&journal_temp_name);
    let foreign_journal_temp = foreign.join(&journal_temp_name);
    let foreign_lock_temp = foreign.join(&lock_temp_name);
    fs::write(&retained_temp, b"retained journal temp").expect("create retained temp");
    fs::write(&foreign_journal_temp, b"foreign journal temp").expect("create colliding temp");
    fs::write(&foreign_lock_temp, b"foreign lock temp").expect("create colliding lock temp");

    let mut transaction = begin_cleanup_journal(&root).expect("open journal transaction");
    let hook_root = root;
    let hook_moved = moved.clone();
    let hook_foreign = foreign;
    journal_io_hook_at(JournalIoFailurePoint::CleanupScan, move || {
        fs::rename(&hook_root, &hook_moved).expect("move retained journal root");
        symlink(&hook_foreign, &hook_root).expect("rebind journal root as symlink");
    });

    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Unknown);
    assert_eq!(
        fs::read(moved.join(&journal_temp_name)).expect("read retained temp"),
        b"retained journal temp"
    );
    assert_eq!(
        fs::read(&foreign_journal_temp).expect("read colliding journal temp"),
        b"foreign journal temp"
    );
    assert_eq!(
        fs::read(&foreign_lock_temp).expect("read colliding lock temp"),
        b"foreign lock temp"
    );
}

#[test]
fn temporary_replacement_after_metadata_check_is_preserved() {
    let case = Case::new("temporary-replacement");
    let root = case.root.join("active");
    fs::create_dir(&root).expect("create journal root");
    fs::set_permissions(&root, fs::Permissions::from_mode(0o700)).expect("secure journal root");
    let temporary = root.join(format!("{JOURNAL_TEMP_PREFIX}999-1"));
    let original = root.join("saved-original-temp");
    fs::write(&temporary, b"original temp").expect("create journal temp");
    fs::set_permissions(&temporary, fs::Permissions::from_mode(0o600))
        .expect("secure journal temp");
    let mut transaction = begin_cleanup_journal(&root).expect("open journal transaction");
    let hook_temporary = temporary.clone();
    let hook_original = original.clone();
    journal_io_hook_at(JournalIoFailurePoint::TemporaryCleanupAfterCheck, move || {
        fs::rename(&hook_temporary, &hook_original).expect("retain original temp");
        fs::write(&hook_temporary, b"replacement temp").expect("replace journal temp");
    });

    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(fs::read(&original).expect("read original temp"), b"original temp");
    assert_eq!(fs::read(&temporary).expect("read replacement temp"), b"replacement temp");
}

#[test]
fn never_reinitializes_an_existing_lock_after_both_slots_disappear() {
    let case = Case::new("missing-slots");
    let transaction = begin_cleanup_journal(&case.root).expect("bootstrap transaction");
    drop(transaction);
    for slot in 0..JOURNAL_SLOT_COUNT {
        let path = case.root.join(journal_slot_name(slot));
        if path.exists() {
            fs::remove_file(path).expect("remove journal slot");
        }
    }
    assert_eq!(begin_cleanup_journal(&case.root).err(), Some(CleanupJournalOutcome::Unknown));
}

#[path = "removal_namespace_tests.rs"]
mod removal_namespace_tests;

#[path = "cursor_tests.rs"]
mod cursor_tests;
