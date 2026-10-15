use super::*;

#[test]
fn discovers_sibling_removal_after_ownerless_directory_is_moved() {
    let case = Case::new("ownerless-sibling-removal");
    let source = case.root.join("source");
    fs::create_dir(&source).expect("create source");
    let source_identity = fs::metadata(&source).expect("source identity");
    let ownerless = case.root.join(format!(
        "{OWNERLESS_PREFIX}{}-{}-crash",
        source_identity.dev(),
        source_identity.ino()
    ));
    fs::create_dir(&ownerless).expect("create ownerless stage");
    let sibling = ownerless.join(format!("{REMOVE_PREFIX}sibling"));
    fs::create_dir(&sibling).expect("create sibling removal");
    fs::rename(&source, sibling.join("entry")).expect("move ownerless directory");
    fs::write(sibling.join(REMOVE_RECORD), terminal_remove_record(&source_identity))
        .expect("write moved record");
    let sibling_identity = fs::metadata(&sibling).expect("sibling identity");
    let mut transaction = begin_cleanup_journal(&case.root).expect("open transaction");
    assert_eq!(
        transaction.reserve(CleanupStageKind::Remove).outcome,
        CleanupJournalOutcome::Retained
    );
    assert_eq!(
        transaction
            .commit(CleanupStageKind::Remove, sibling_identity.dev(), sibling_identity.ino())
            .outcome,
        CleanupJournalOutcome::Retained
    );
    drop(transaction);
    let mut resumed = begin_cleanup_journal(&case.root).expect("resume transaction");
    assert_eq!(resumed.reconcile().outcome, CleanupJournalOutcome::Retained);
    assert!(resumed.journal.live.iter().any(|stage| {
        stage.kind == CleanupStageKind::Remove
            && stage.device == sibling_identity.dev()
            && stage.inode == sibling_identity.ino()
    }));
    assert!(sibling.join("entry").is_dir());
}

#[test]
fn ownerless_sibling_removal_namespace_rejects_other_parents_and_contents() {
    assert!(valid_relative_stage_path(
        ".sytui-ownerless-reclaim-1-2-token/.sytui-remove-token",
        CleanupStageKind::Remove
    ));
    let case = Case::new("ownerless-sibling-foreign");
    let ownerless = case.root.join(format!("{OWNERLESS_PREFIX}1-2-token"));
    fs::create_dir(&ownerless).expect("create ownerless stage");
    fs::create_dir(ownerless.join("foreign")).expect("create foreign child");
    assert_eq!(
        validate_ownerless_stage(&ownerless, &CleanupBudget::new()),
        Err(CleanupJournalOutcome::Unknown)
    );
    assert!(!valid_relative_stage_path("foreign/.sytui-remove-token", CleanupStageKind::Remove));
}
