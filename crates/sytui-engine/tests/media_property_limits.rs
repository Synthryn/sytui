#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]
use sytui_engine::SaturatingFrom;
use sytui_engine::{Engine, rich_media::MAX_RETAINED_MEDIA_BYTES};
use sytui_protocol::{
    BoundedBytes, BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Limits, MAX_MEDIA_BYTES,
    MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId,
    TransactionId,
};

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

fn blob(node: u64, name: &str, len: usize) -> Mutation {
    Mutation::SetProperty {
        handle: handle(node),
        name: text(name),
        value: PropertyValue::Bytes(
            BoundedBytes::try_from_slice(&vec![7; len], MAX_MEDIA_BYTES).expect("bounded blob"),
        ),
    }
}

fn engine_with_views(count: u64) -> Engine {
    let mut engine = Engine::new();
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }];
    operations.extend(
        (2..2 + count).map(|id| Mutation::CreateView { handle: handle(id), parent: handle(1) }),
    );
    engine.apply_batch(&batch(1, operations)).expect("scene");
    engine
}

#[test]
fn engine_retains_a_one_mebibyte_property_that_would_exceed_the_text_limit() {
    let mut engine = engine_with_views(1);
    engine
        .apply_batch(&batch(2, vec![blob(2, "image.source", MAX_MEDIA_BYTES as usize)]))
        .expect("1 MiB media property is retained");
}

#[test]
fn text_properties_keep_the_original_limit_for_name_plus_value() {
    let mut engine = engine_with_views(1);
    let long = "x".repeat(MAX_TEXT_BYTES as usize);
    let rejected = batch(
        2,
        vec![Mutation::SetProperty {
            handle: handle(2),
            name: text("alt"),
            value: PropertyValue::Text(text(&long)),
        }],
    );
    assert!(engine.apply_batch(&rejected).is_err(), "name + value above 64 KiB stays refused");
}

#[test]
fn retained_media_across_nodes_is_bounded_and_refusal_is_atomic() {
    let full = MAX_MEDIA_BYTES as usize;
    let slots = (MAX_RETAINED_MEDIA_BYTES / full) as u64;
    let per_batch = u64::from(Limits::DEFAULT.max_media_batch_bytes() / MAX_MEDIA_BYTES);
    let mut engine = engine_with_views(slots + 1);
    let nodes = (2..2 + slots).collect::<Vec<_>>();
    for (index, chunk) in nodes.chunks(usize::saturating_from(per_batch)).enumerate() {
        let operations = chunk.iter().map(|node| blob(*node, "image.source", full)).collect();
        engine.apply_batch(&batch(2 + index as u64, operations)).expect("within residency");
    }
    let extra = 2 + slots;
    let over = batch(100, vec![blob(extra, "image.source", 1)]);
    assert!(engine.apply_batch(&over).is_err(), "one byte over the retained media bound");
    // Replacing a held payload frees its residency, proving the refusal left the tree usable.
    engine.apply_batch(&batch(101, vec![blob(2, "image.source", 1)])).expect("replacement");
    engine
        .apply_batch(&batch(102, vec![blob(extra, "image.source", full - 1)]))
        .expect("freed residency is reusable");
}
