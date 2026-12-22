#![expect(
    clippy::expect_used,
    reason = "This fuzz corpus uses immediate-failure setup assertions in actual test helpers."
)]

mod handle_fixture;
use handle_fixture::handle;
use sytui_engine::Engine;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, TransactionId,
};

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("valid batch")
}

#[test]
fn each_subset_of_the_batches_accepts_only_what_the_tree_allows() {
    let root = handle(1);
    let child = handle(2);
    let root_batch = batch(1, vec![Mutation::CreateRoot { handle: root }]);
    let child_batch = batch(
        2,
        vec![
            Mutation::CreateText {
                handle: child,
                parent: root,
                text: BoundedText::try_from_str("fuzz", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("text"),
            },
            Mutation::Append { parent: root, child },
        ],
    );
    let view_batch = batch(3, vec![Mutation::CreateView { handle: child, parent: root }]);
    let batches = [root_batch, child_batch, view_batch];

    // Per subset, whether each selected batch is accepted, in order.
    let expected: [&[bool]; 8] = [
        &[],
        &[true],
        &[false],
        &[true, true],
        &[false],
        &[true, true],
        &[false, false],
        &[true, true, false],
    ];
    for (subset, expected) in expected.into_iter().enumerate() {
        let mut engine = Engine::new();
        let accepted: Vec<bool> = batches
            .iter()
            .enumerate()
            .filter(|(index, _)| subset & (1 << index) != 0)
            .map(|(_, candidate)| engine.apply_batch(candidate).is_ok())
            .collect();
        assert_eq!(accepted, expected, "subset {subset:03b}");
    }
}
