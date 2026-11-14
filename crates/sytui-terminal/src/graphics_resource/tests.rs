use super::{
    GraphicsContentHash, GraphicsResourceError, GraphicsResourceErrorKind,
    GraphicsResourceGeneration, GraphicsResourceInput, GraphicsResourceLedger,
    GraphicsResourceLimit, GraphicsResourceLimits,
};
use crate::{GraphicsEncoding, GraphicsResourceId, GraphicsResourceKind};
use sytui_engine::GraphicsResourceContentHash;

const CONTENT_HASH_VECTORS: &[&[u8]] = &[b"", b"abc", &[1, 2, 3, 4]];

#[test]
fn content_hash_matches_engine_vectors() {
    for bytes in CONTENT_HASH_VECTORS {
        assert_eq!(
            GraphicsContentHash::from_bytes(bytes).as_bytes(),
            GraphicsResourceContentHash::from_bytes(bytes).as_bytes()
        );
    }
}

#[test]
fn a_digest_computed_ahead_is_the_digest_of_the_admitted_resource() {
    let bytes = [1, 2, 3, 4];
    let hash = GraphicsContentHash::from_bytes(&bytes);
    let mut ahead = GraphicsResourceLedger::new();
    let mut plain = GraphicsResourceLedger::new();
    let key = ahead.insert_hashed(rgba(1, &bytes), Some(hash)).expect("hashed insert");
    assert_eq!(key, plain.insert(rgba(1, &bytes)).expect("insert"));
    let next = [5, 6, 7, 8];
    let hash = GraphicsContentHash::from_bytes(&next);
    let key = ahead.replace_hashed(rgba(1, &next), Some(hash)).expect("hashed replace");
    assert_eq!(key, plain.replace(rgba(1, &next)).expect("replace"));
    assert_eq!(ahead.bytes(key).expect("bytes"), next);
}

fn id(value: u64) -> GraphicsResourceId {
    GraphicsResourceId::new(value).expect("id")
}

fn rgba(value: u64, bytes: &[u8]) -> GraphicsResourceInput<'_> {
    GraphicsResourceInput::new(
        id(value),
        GraphicsResourceKind::Media,
        GraphicsEncoding::RawRgba,
        1,
        1,
        bytes,
    )
}

#[test]
fn identical_content_deduplicates_without_terminal_identity() {
    let mut ledger = GraphicsResourceLedger::new();
    let mut source = [1, 2, 3, 4];
    let same = source;
    let first = ledger.insert(rgba(1, &source)).expect("first");
    source[0] = 9;
    let second = ledger.insert(rgba(2, &same)).expect("second");

    assert_ne!(first.id(), second.id());
    assert_eq!(first.hash(), second.hash());
    assert_eq!(ledger.len(), 2);
    assert_eq!(ledger.stats().unique_content, 1);
    assert_eq!(ledger.resident_bytes(), same.len());
    assert_eq!(ledger.bytes(first).expect("bytes"), [1, 2, 3, 4]);
}

#[test]
fn replacement_fences_stale_generation_and_preserves_metadata() {
    let mut ledger = GraphicsResourceLedger::with_limits(
        GraphicsResourceLimits::with_bounds(2, 8, 8, 2, 2, 4).expect("limits"),
    )
    .expect("ledger");
    let old = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("old");
    ledger.set_visible(old, true).expect("visible");
    ledger.retain(old).expect("retain");
    let new = ledger.replace(rgba(1, &[5, 6, 7, 8])).expect("new");

    assert_eq!(new.generation(), old.generation() + 1);
    assert!(matches!(ledger.lookup(old), Err(GraphicsResourceError::StaleGeneration { .. })));
    let metadata = ledger.lookup(new).expect("metadata");
    assert_eq!(metadata.references(), 2);
    assert!(metadata.is_visible());
    assert_eq!(ledger.bytes(new).expect("bytes"), [5, 6, 7, 8]);
}

#[test]
fn release_and_clear_reclaim_only_ledger_owned_payloads() {
    let mut ledger = GraphicsResourceLedger::new();
    let first = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
    let second = ledger.insert(rgba(2, &[1, 2, 3, 4])).expect("second");
    ledger.release(first).expect("release first");
    assert_eq!(ledger.resident_bytes(), 4);
    assert_eq!(ledger.bytes(second).expect("shared bytes"), [1, 2, 3, 4]);
    ledger.clear();
    assert!(ledger.is_empty());
    assert_eq!(ledger.resident_bytes(), 0);
    assert!(matches!(ledger.lookup(second), Err(GraphicsResourceError::Missing { .. })));
}

#[test]
fn remove_then_reinsert_never_reuses_generation() {
    let mut ledger = GraphicsResourceLedger::new();
    let first = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
    ledger.release(first).expect("release");
    let second = ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("second");
    assert!(second.generation() > first.generation());
    assert!(matches!(ledger.lookup(first), Err(GraphicsResourceError::StaleGeneration { .. })));
}

#[test]
fn hostile_bounds_and_identity_collisions_fail_closed() {
    let limits = GraphicsResourceLimits::with_bounds(1, 4, 4, 1, 1, 1).expect("limits");
    let mut ledger = GraphicsResourceLedger::with_limits(limits).expect("ledger");
    assert_eq!(
        ledger.insert(rgba(1, &[1, 2, 3])).expect_err("raw length"),
        GraphicsResourceError::RawByteLengthMismatch { expected: 4, actual: 3 }
    );
    assert_eq!(ledger.len(), 0);
    ledger.insert(rgba(1, &[1, 2, 3, 4])).expect("first");
    assert_eq!(
        ledger.insert(rgba(1, &[5, 6, 7, 8])).expect_err("identity collision").kind(),
        GraphicsResourceErrorKind::IdentityCollision
    );
    assert_eq!(ledger.len(), 1);
}

#[test]
fn generation_and_dimension_inputs_fail_before_retention() {
    assert_eq!(
        GraphicsResourceGeneration::new(0).expect_err("zero generation"),
        GraphicsResourceError::InvalidGeneration
    );
    let limits = GraphicsResourceLimits::with_bounds(1, 4, 4, 1, 1, 1).expect("limits");
    let mut ledger = GraphicsResourceLedger::with_limits(limits).expect("ledger");
    assert_eq!(
        ledger
            .insert(GraphicsResourceInput::new(
                id(1),
                GraphicsResourceKind::Media,
                GraphicsEncoding::RawRgba,
                2,
                1,
                &[1],
            ))
            .expect_err("dimension"),
        GraphicsResourceError::DimensionLimitExceeded {
            limit: GraphicsResourceLimit::Width,
            actual: 2,
            maximum: 1,
        }
    );
    assert!(ledger.is_empty());
}
