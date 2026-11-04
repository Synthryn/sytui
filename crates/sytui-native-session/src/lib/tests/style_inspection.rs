use super::{prelude::*, support::*};
use crate::{NativeInputTarget, NativeStyleInspectionQuery, NativeStyleInspectionRead};

fn wire(transaction: u64, mut operations: Vec<Mutation>) -> Vec<u8> {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode()
        .assert_value("wire")
}

fn classes(node: u64, source: &str) -> Mutation {
    Mutation::SetStyleClasses {
        handle: handle(node),
        source: BoundedText::try_from_str(source, MAX_TEXT_BYTES).assert_value("classes"),
    }
}

fn target(node: u64, generation: u64) -> NativeInputTarget {
    NativeInputTarget {
        session: String::from("1"),
        node: node.to_string(),
        generation: generation.to_string(),
    }
}

/// Root 1 with child view 2.
fn session() -> NativeSession {
    let session = NativeSession::with_event_limit(8);
    session
        .commit_handle(&wire(
            1,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::Append { parent: handle(1), child: handle(2) },
            ],
        ))
        .assert_value("scene");
    drain_ready_events(&session, 1);
    session
}

fn commit(session: &NativeSession, transaction: u64, operations: Vec<Mutation>) {
    session.commit_handle(&wire(transaction, operations)).assert_value("commit");
    drain_ready_events(session, 1);
}

fn query_for(session: &NativeSession, node: u64) -> NativeStyleInspectionQuery {
    let applied = session
        .last_applied_commit_handle()
        .assert_value("applied")
        .assert_value("current applied commit");
    NativeStyleInspectionQuery {
        target: target(node, 1),
        transaction: applied.transaction,
        session_generation: applied.session_generation,
        scene_revision: applied.scene_revision,
        root_epoch: applied.root_epoch,
    }
}

fn read(session: &NativeSession, node: u64) -> NativeStyleInspectionRead {
    session.read_style_inspection_handle(&query_for(session, node)).assert_value("read")
}

fn refusal(read: &NativeStyleInspectionRead) -> &str {
    assert_eq!(read.status, "refused");
    assert!(read.classes.is_none() && read.assignments.is_none());
    read.refusal.as_deref().assert_value("refusal code")
}

#[test]
fn inspection_is_opt_in_and_not_retroactive() {
    let session = session();
    commit(&session, 2, vec![classes(2, "gap-2 bg-red")]);
    assert_eq!(refusal(&read(&session, 2)), "unselected");

    session.select_style_inspection_handle(Some(&target(2, 1))).assert_value("select");
    assert_eq!(refusal(&read(&session, 2)), "unpublished", "selecting never captures the past");

    commit(&session, 3, vec![classes(2, "gap-2 bg-red")]);
    let published = read(&session, 2);
    assert_eq!(published.status, "available");
    assert_eq!(published.witness.as_ref().assert_value("witness").transaction, "3");
}

#[test]
fn available_read_publishes_winners_assignments_merge_and_variants() {
    let session = session();
    session.select_style_inspection_handle(Some(&target(2, 1))).assert_value("select");
    commit(&session, 2, vec![classes(2, "gap-2 hover:bg-red bg-blue")]);
    let published = read(&session, 2);
    assert_eq!(published.status, "available");
    assert!(published.refusal.is_none());

    let class = published.classes.as_ref().assert_value("class winners");
    assert_eq!(class.producer.transaction, "2");
    let gap = class.properties.iter().find(|item| item.name == "gap").assert_value("gap winner");
    assert_eq!(gap.winner.origin.as_deref(), Some("local"));
    assert_eq!(gap.winner.program_source.as_ref().assert_value("source").kind, "local");
    assert!(gap.winner.declaration_index.is_some());
    assert_eq!((gap.value.kind.as_str(), gap.value.redacted), ("length", false));

    let assignments = published.assignments.as_ref().assert_value("assignments");
    let gap_assignment =
        assignments.entries.iter().find(|entry| entry.target == "gap").assert_value("gap entry");
    assert!(gap_assignment.known);
    assert_eq!(gap_assignment.contributors, vec![gap.property]);

    let variants = published.variants.as_ref().assert_value("variants");
    assert_eq!(variants.tokens.len(), 3);
    assert!(variants.tokens[0].active);
    assert!(!variants.tokens[1].active, "hover was never observed");
    assert!(published.merge.is_some() && published.merge_refusal.is_none());

    let debug = format!("{published:?}");
    assert!(!debug.contains("bg-red"), "class text must never be published: {debug}");
}

#[test]
fn inline_only_commits_advance_the_witness_but_keep_the_inner_producer_identity() {
    let session = session();
    session.select_style_inspection_handle(Some(&target(2, 1))).assert_value("select");
    commit(&session, 2, vec![classes(2, "gap-2")]);
    let first_query = query_for(&session, 2);
    let first = read(&session, 2);

    commit(
        &session,
        3,
        vec![Mutation::SetStyle {
            handle: handle(2),
            name: BoundedText::try_from_str("background", MAX_TEXT_BYTES).assert_value("name"),
            value: PropertyValue::Text(
                BoundedText::try_from_str("truecolor:010203", MAX_TEXT_BYTES).assert_value("text"),
            ),
        }],
    );
    // The old publication witness is stale; the new one is current.
    let stale = session.read_style_inspection_handle(&first_query).assert_value("stale read");
    assert_eq!(refusal(&stale), "stale-witness");
    let second = read(&session, 2);
    assert_eq!(second.witness.as_ref().assert_value("witness").transaction, "3");
    assert_eq!(
        second.classes.as_ref().assert_value("class").producer,
        first.classes.as_ref().assert_value("class").producer,
        "the class producer did not run again"
    );
    let merge = second.merge.as_ref().assert_value("merge");
    assert!(
        merge.entries.iter().any(|entry| entry.name == "background" && entry.source == "inline")
    );
}

#[test]
fn target_mismatches_refuse_explicitly_without_mutation() {
    let session = session();
    session.select_style_inspection_handle(Some(&target(2, 1))).assert_value("select");
    commit(&session, 2, vec![classes(2, "gap-2")]);
    let before = format!("{:?}", read(&session, 2));
    for (candidate, expected) in [
        (NativeInputTarget { session: String::from("9"), ..target(2, 1) }, "foreign-target"),
        (target(2, 7), "stale-target"),
        (target(1, 1), "unknown-target"),
    ] {
        let mut query = query_for(&session, 2);
        query.target = candidate;
        let result = session.read_style_inspection_handle(&query).assert_value("read");
        assert_eq!(refusal(&result), expected);
    }
    assert_eq!(format!("{:?}", read(&session, 2)), before, "refusals do not mutate");
}

#[test]
fn malformed_identifiers_are_errors_and_disposal_closes_reads() {
    let session = session();
    let mut query = query_for(&session, 2);
    query.transaction = String::from("01");
    session.read_style_inspection_handle(&query).assert_error("non-canonical transaction");
    session
        .select_style_inspection_handle(Some(&NativeInputTarget {
            node: String::from("x"),
            ..target(2, 1)
        }))
        .assert_error("malformed selection");

    session.select_style_inspection_handle(Some(&target(2, 1))).assert_value("select");
    commit(&session, 2, vec![classes(2, "gap-2")]);
    let live = query_for(&session, 2);
    session.dispose_handle().assert_value("dispose");
    assert_eq!(
        refusal(&session.read_style_inspection_handle(&live).assert_value("closed read")),
        "closed"
    );
    session.select_style_inspection_handle(None).assert_error("selecting after disposal");
}

#[test]
fn switching_or_disabling_the_selection_discards_the_published_record() {
    let session = session();
    session.select_style_inspection_handle(Some(&target(2, 1))).assert_value("select");
    commit(&session, 2, vec![classes(2, "gap-2")]);
    assert_eq!(read(&session, 2).status, "available");

    session.select_style_inspection_handle(Some(&target(1, 1))).assert_value("switch");
    assert_eq!(refusal(&read(&session, 2)), "unknown-target");
    assert_eq!(refusal(&read(&session, 1)), "unpublished");
    session.select_style_inspection_handle(None).assert_value("disable");
    assert_eq!(refusal(&read(&session, 1)), "unselected");
}

#[test]
fn a_selected_node_that_is_deleted_stops_publishing() {
    let session = session();
    session.select_style_inspection_handle(Some(&target(2, 1))).assert_value("select");
    commit(&session, 2, vec![classes(2, "gap-2")]);
    commit(
        &session,
        3,
        vec![
            Mutation::Remove { parent: handle(1), child: handle(2) },
            Mutation::Delete { handle: handle(2) },
        ],
    );
    assert_eq!(refusal(&read(&session, 2)), "unpublished");
}
