use super::{prelude::*, rich_residency::settled, support::*};

const CLASS_LISTS: [&str; 6] = [
    "shadow-md",
    "shadow-md",
    "bg-gradient-to-r from-[#ff0000] via-[#00ff00] to-[#0000ff]",
    "shadow-lg bg-gradient-to-b from-[#112233] to-[#445566]",
    "shadow-lg bg-gradient-to-b from-[#112233] to-[#445566]",
    "p-1",
];

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("text")
}

fn size(name: &str, value: i64) -> Mutation {
    Mutation::SetStyle { handle: handle(1), name: text(name), value: PropertyValue::Integer(value) }
}

fn wire(transaction: u64, mut operations: Vec<Mutation>) -> Vec<u8> {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).assert_value("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
        .assert_value("batch")
        .encode()
        .assert_value("wire")
}

fn classes(transaction: u64, source: &str) -> Vec<u8> {
    let set = Mutation::SetStyleClasses { handle: handle(1), source: text(source) };
    if transaction == 1 {
        wire(
            1,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                size("width", 8),
                size("height", 4),
                set,
            ],
        )
    } else {
        wire(transaction, vec![set])
    }
}

/// Rich bytes the shared resident ledger holds for retained engines.
fn rich_resident(session: &NativeSession) -> usize {
    let state = session.state.lock().assert_value("state");
    state.rich_presented_bytes + state.rich_discarded_bytes
}

#[test]
fn repeated_class_commits_hold_native_rich_residency_flat() {
    const COMMITS: u64 = 500;
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let mut samples = Vec::new();
    for transaction in 1..=COMMITS {
        let index = usize::try_from(transaction).assert_value("index") % CLASS_LISTS.len();
        session
            .commit_handle(&classes(transaction, CLASS_LISTS[index]))
            .assert_value("class commit admitted");
        let events = drain_ready_events(&session, 1);
        assert_eq!(events[0].transaction, transaction.to_string());
        session.drain_output_handle(u32::MAX).assert_value("terminal output");
        settled(&session);
        samples.push(rich_resident(&session));
    }
    let warm = samples.len() / 5;
    let early = samples[..warm].iter().copied().max().assert_value("early");
    let late = samples[warm..].iter().copied().max().assert_value("late");
    assert!(late <= early, "rich residency grew from {early} to {late} over {COMMITS} commits");
    session.drain_output_handle(u32::MAX).assert_value("final output");
    session.dispose_handle().assert_value("dispose");
}
