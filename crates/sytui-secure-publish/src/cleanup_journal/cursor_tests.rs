use super::*;
use crate::ExpectedIdentity;

fn cursor_identity(root: &Path) -> ExpectedIdentity {
    let identity = fs::metadata(root).expect("cursor identity");
    ExpectedIdentity { device: identity.dev(), inode: identity.ino() }
}

fn open_cursor(root: &Path) -> CleanupJournalTransaction {
    begin_journal_posix(root, Some(cursor_identity(root))).expect("open cursor journal")
}

#[test]
fn cursor_root_identity_mismatch_and_contention_allocate_nothing() {
    let case = Case::new("cursor-authority");
    let identity = cursor_identity(&case.root);
    assert!(matches!(
        begin_journal_posix(
            &case.root,
            Some(ExpectedIdentity { inode: identity.inode + 1, ..identity })
        ),
        Err(BeginError::Outcome(CleanupJournalOutcome::Conflict))
    ));
    assert_eq!(fs::read_dir(&case.root).expect("read root").count(), 0);
    let held = open_cursor(&case.root);
    let before = fs::read_dir(&case.root).expect("read held root").count();
    assert!(matches!(
        begin_journal_posix(&case.root, Some(identity)),
        Err(BeginError::Outcome(CleanupJournalOutcome::Busy))
    ));
    assert_eq!(fs::read_dir(&case.root).expect("read root again").count(), before);
    drop(held);
}

#[test]
fn cursor_moved_stage_preserves_exact_identity_and_reopens_without_growth() {
    let case = Case::new("cursor-moved");
    let source = case.root.join(".sytui-scavenge-cursor-retired-1-test");
    fs::create_dir(&source).expect("create original cursor stage");
    fs::write(source.join(".sytui-scavenge-cursor"), "old cursor").expect("write cursor");
    let original = fs::metadata(&source).expect("original identity");
    let foreign = case.root.join(".sytui-ownerless-reclaim-foreign");
    fs::write(&foreign, "unrelated").expect("write unrelated entry");
    let mut transaction = open_cursor(&case.root);
    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Retained
    );
    let stage = case.root.join(".sytui-remove-cursor");
    fs::create_dir(&stage).expect("create container");
    fs::rename(&source, stage.join("entry")).expect("model completed no-replace move");
    fs::write(stage.join(REMOVE_RECORD), terminal_remove_record(&original)).expect("moved record");
    let container = fs::metadata(&stage).expect("container identity");
    // Reopening before commit models a crash after the durable moved record.
    drop(transaction);
    let mut transaction = open_cursor(&case.root);
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert_eq!(
        transaction.attest_preserved(container.dev(), container.ino()).outcome,
        CleanupJournalOutcome::Preserved
    );
    let generation = transaction.journal.generation;
    drop(transaction);
    for _ in 0..3 {
        let mut reopened = open_cursor(&case.root);
        assert_eq!(reopened.reconcile().outcome, CleanupJournalOutcome::Preserved);
        assert_eq!(reopened.journal.generation, generation);
        assert_eq!(reopened.journal.reserved.len(), 0);
        assert_eq!(reopened.journal.live.len(), 1);
        assert_eq!(reopened.journal.live[0].kind, CleanupStageKind::Remove);
        assert!(reopened.journal.live[0].preserved);
        assert_eq!(reopened.journal.version, 1);
    }
    assert!(!source.exists());
    let retained = fs::metadata(stage.join("entry")).expect("retained directory");
    assert_eq!((retained.dev(), retained.ino()), (original.dev(), original.ino()));
    assert_eq!(
        fs::read_to_string(stage.join("entry/.sytui-scavenge-cursor")).expect("retained cursor"),
        "old cursor"
    );
    assert_eq!(fs::read_to_string(foreign).expect("unrelated entry"), "unrelated");
}

#[test]
fn cursor_prepared_or_empty_interruption_retains_reservation_without_new_allocation() {
    for state in ["empty", "prepared", "prepared-after-move"] {
        let case = Case::new(state);
        let mut transaction = open_cursor(&case.root);
        assert_eq!(
            transaction.reserve(CleanupStageKind::Remove).outcome,
            CleanupJournalOutcome::Retained
        );
        let source = case.root.join(".sytui-scavenge-cursor-retired-1-test");
        fs::create_dir(&source).expect("create original stage");
        let identity = fs::metadata(&source).expect("source identity");
        let stage = case.root.join(".sytui-remove-cursor");
        fs::create_dir(&stage).expect("create container");
        if state != "empty" {
            fs::write(
                stage.join(REMOVE_RECORD),
                terminal_remove_record(&identity).replace("state=moved", "state=prepared"),
            )
            .expect("prepared record");
        }
        if state == "prepared-after-move" {
            fs::rename(&source, stage.join("entry")).expect("model move before moved record");
        }
        let generation = transaction.journal.generation;
        drop(transaction);
        let count = fs::read_dir(&case.root).expect("root entries").count();
        for _ in 0..3 {
            let mut reopened = open_cursor(&case.root);
            assert_eq!(reopened.reconcile().outcome, CleanupJournalOutcome::Unknown);
            assert_eq!(
                reopened.reserve(CleanupStageKind::Remove).outcome,
                CleanupJournalOutcome::Unknown
            );
            assert_eq!(reopened.journal.generation, generation);
            assert_eq!(reopened.journal.reserved, vec![CleanupStageKind::Remove]);
            assert!(reopened.journal.live.is_empty());
            assert_eq!(fs::read_dir(&case.root).expect("unchanged entries").count(), count);
        }
        let retained = if source.exists() { source } else { stage.join("entry") };
        let retained = fs::metadata(retained).expect("source survives interruption");
        assert_eq!((retained.dev(), retained.ino()), (identity.dev(), identity.ino()));
    }
}

#[test]
fn cursor_rejects_other_families_and_replaced_or_linked_containers() {
    let case = Case::new("cursor-conflicts");
    let mut transaction = open_cursor(&case.root);
    assert_eq!(
        transaction.reserve(CleanupStageKind::Ownerless).outcome,
        CleanupJournalOutcome::Conflict
    );
    let stage = case.remove_stage("cursor");
    let container = fs::metadata(&stage).expect("container identity");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Retained);
    let parked = case.root.join("parked");
    fs::rename(&stage, &parked).expect("park preserved stage");
    symlink(&parked, &stage).expect("replace container with link");
    assert_eq!(transaction.reconcile().outcome, CleanupJournalOutcome::Conflict);
    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Conflict
    );
    assert!(fs::symlink_metadata(&stage).expect("preserved link").file_type().is_symlink());
    assert_eq!(fs::metadata(parked).expect("parked original").ino(), container.ino());
}
