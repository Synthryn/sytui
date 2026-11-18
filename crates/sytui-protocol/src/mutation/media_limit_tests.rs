use alloc::vec;
use alloc::vec::Vec;

use crate::*;

const MIB: usize = 1_048_576;

fn size(value: u32) -> usize {
    usize::try_from(value).expect("size")
}

fn wide_u64(value: usize) -> u64 {
    u64::try_from(value).expect("size")
}

fn narrow(value: usize) -> u32 {
    u32::try_from(value).expect("limit")
}

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn media(len: usize) -> PropertyValue {
    PropertyValue::Bytes(
        BoundedBytes::try_from_slice(&vec![0xA5; len], MAX_MEDIA_BYTES).expect("media"),
    )
}

fn source(node: u64, len: usize) -> Mutation {
    Mutation::SetProperty { handle: handle(node), name: text("image.source"), value: media(len) }
}

/// Limits wide enough to produce frames that the default limits must refuse.
fn wide_limits(media: usize, media_batch: usize) -> Limits {
    Limits::new(
        8 * MAX_BATCH_BYTES,
        MAX_RECORDS,
        MAX_NESTING_DEPTH,
        MAX_TEXT_BYTES,
        MAX_EVENT_BYTES,
        MAX_DIAGNOSTIC_BYTES,
        MAX_PENDING_COMMITS,
    )
    .and_then(|limits| limits.with_media_limits(narrow(media), narrow(media_batch)))
    .expect("wide limits")
}

fn batch(operations: Vec<Mutation>) -> MutationBatch {
    let mut operations = operations;
    operations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch")
}

#[test]
fn one_mebibyte_media_property_round_trips_at_the_default_limits() {
    let original = batch(vec![source(1, MIB)]);
    let wire = original.encode().expect("1 MiB media property is admitted");
    assert!(wire.len() > MIB, "the encoded batch must exceed the old 1 MiB batch cap");
    assert_eq!(MutationBatch::decode(&wire).expect("decode"), original);
}

#[test]
fn media_property_one_byte_over_the_limit_is_refused_everywhere() {
    let too_large = vec![0; MIB + 1];
    assert_eq!(
        BoundedBytes::try_from_slice(&too_large, MAX_MEDIA_BYTES),
        Err(LimitError::Exceeded {
            kind: LimitKind::Bytes,
            actual: wide_u64(MIB + 1),
            maximum: wide_u64(MIB),
        })
    );
    // The encoder refuses a value that was admitted under a wider caller-chosen maximum.
    let oversized =
        PropertyValue::Bytes(BoundedBytes::try_from_slice(&too_large, u32::MAX).expect("wide"));
    let wide_batch = batch(vec![Mutation::SetProperty {
        handle: handle(1),
        name: text("image.source"),
        value: oversized,
    }]);
    assert!(matches!(
        wide_batch.encode(),
        Err(ProtocolError::Limit(LimitError::Exceeded { kind: LimitKind::Bytes, .. }))
    ));
    // A frame built under wider limits is refused on decode by the default per-property limit.
    let wire = wide_batch.encode_with_limits(wide_limits(2 * MIB, 4 * MIB)).expect("wide encode");
    let narrowed_media = wide_limits(MIB, 4 * MIB);
    assert!(matches!(
        MutationBatch::decode_with_limits(&wire, narrowed_media),
        Err(ProtocolError::Limit(LimitError::Exceeded { kind: LimitKind::Bytes, .. }))
    ));
    assert!(matches!(MutationBatch::decode(&wire), Err(ProtocolError::Limit(_))));
}

#[test]
fn batch_media_budget_is_shared_across_properties() {
    let two = batch(vec![source(1, MIB), source(2, MIB)]);
    let wire = two.encode().expect("two full images fit the batch budget");
    assert_eq!(MutationBatch::decode(&wire).expect("decode"), two);

    let three = batch(vec![source(1, MIB), source(2, MIB), source(3, 1)]);
    assert_eq!(
        three.encode(),
        Err(ProtocolError::Limit(LimitError::Exceeded {
            kind: LimitKind::MediaBytes,
            actual: wide_u64(2 * MIB + 1),
            maximum: u64::from(MAX_MEDIA_BATCH_BYTES),
        }))
    );
    // Decode enforces the same budget on frames produced under a wider budget.
    let wire = three.encode_with_limits(wide_limits(MIB, 4 * MIB)).expect("wide encode");
    assert_eq!(
        MutationBatch::decode_with_limits(&wire, wide_limits(MIB, size(MAX_MEDIA_BATCH_BYTES))),
        Err(ProtocolError::Limit(LimitError::Exceeded {
            kind: LimitKind::MediaBytes,
            actual: wide_u64(2 * MIB + 1),
            maximum: u64::from(MAX_MEDIA_BATCH_BYTES),
        }))
    );
}

#[test]
fn media_bytes_do_not_consume_or_widen_the_text_budget() {
    // A full 64 KiB text value and a full media value coexist: media is budgeted separately.
    let full_text = "x".repeat(size(MAX_TEXT_BYTES) - "alt".len() - "image.source".len());
    let mixed = batch(vec![
        Mutation::SetProperty {
            handle: handle(1),
            name: text("alt"),
            value: PropertyValue::Text(text(&full_text)),
        },
        source(1, MIB),
    ]);
    let wire = mixed.encode().expect("text and media are budgeted separately");
    assert_eq!(MutationBatch::decode(&wire).expect("decode"), mixed);

    // Text keeps its original 64 KiB cap: one byte more is refused.
    assert!(matches!(
        BoundedText::try_from_str(&"x".repeat(size(MAX_TEXT_BYTES) + 1), MAX_TEXT_BYTES),
        Err(LimitError::Exceeded { kind: LimitKind::TextBytes, .. })
    ));
    let over = batch(vec![
        Mutation::SetText { handle: handle(1), text: text(&"x".repeat(size(MAX_TEXT_BYTES))) },
        Mutation::SetText { handle: handle(1), text: text("y") },
    ]);
    assert!(matches!(
        over.encode(),
        Err(ProtocolError::Limit(LimitError::Exceeded { kind: LimitKind::TextBytes, .. }))
    ));
}
