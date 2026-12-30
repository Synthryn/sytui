use super::{
    GraphicsContentHash, GraphicsResourceError, GraphicsResourceErrorKind,
    GraphicsResourceGeneration, GraphicsResourceInput, GraphicsResourceLedger,
    GraphicsResourceLimit, GraphicsResourceLimits,
};
use crate::{GraphicsEncoding, GraphicsResourceId, GraphicsResourceKind};
use sytui_engine::GraphicsResourceContentHash;
use sytui_engine::SaturatingFrom;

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

/// The digest of `b"abcd"`, evaluated here from the digest's definition so that neither
/// implementation under test supplies its own expectation.
const ABCD_DIGEST: [u8; 32] = {
    let mut lanes = [
        0xcbf2_9ce4_8422_2325_u64,
        0x8422_2325_cbf2_9ce4_u64,
        0x9e37_79b1_85eb_ca87_u64,
        0xd6e8_feb8_6659_fd93_u64,
    ];
    let mut digest = [0; 32];
    let mut lane = 0;
    while lane < 4 {
        let mut byte = b'a';
        while byte <= b'd' {
            lanes[lane] = (lanes[lane] ^ byte as u64).wrapping_mul(0x0100_0000_01b3);
            byte += 1;
        }
        let bytes = lanes[lane].to_le_bytes();
        let mut index = 0;
        while index < 8 {
            digest[lane * 8 + index] = bytes[index];
            index += 1;
        }
        lane += 1;
    }
    digest
};

#[test]
fn a_digest_taken_in_strides_is_the_engine_digest() {
    assert_eq!(GraphicsContentHash::from_bytes(b"abcd").as_bytes(), ABCD_DIGEST);
    let bytes: Vec<u8> =
        (0..1000_u32).map(|index| u8::saturating_from(index * 7 + index / 13)).collect();
    for stride in [1, 3, 64, 999, 1000, 4096] {
        let mut asked = 0;
        let digest = GraphicsContentHash::from_bytes_until(&bytes, stride, &mut || {
            asked += 1;
            false
        });
        assert_eq!(digest, Some(GraphicsContentHash::from_bytes(&bytes)), "stride {stride}");
        assert_eq!(asked, bytes.len().div_ceil(stride), "one look per stride of {stride}");
    }
    assert_eq!(
        GraphicsContentHash::from_bytes_until(b"abcd", 2, &mut || false)
            .map(super::ids::GraphicsContentHash::as_bytes),
        Some(ABCD_DIGEST)
    );
    let mut asked = 0;
    let stopped = GraphicsContentHash::from_bytes_until(&bytes, 64, &mut || {
        asked += 1;
        asked == 3
    });
    assert_eq!((stopped, asked), (None, 3), "nothing is read after the stop");
}

#[test]
fn a_digest_computed_ahead_admits_the_resource_a_plain_admission_does() {
    let bytes = *b"abcd";
    let mut ahead = GraphicsResourceLedger::new();
    let mut plain = GraphicsResourceLedger::new();
    let supplied = Some(GraphicsContentHash::new(ABCD_DIGEST));
    let key = ahead.insert_hashed(&rgba(1, &bytes), supplied).expect("hashed insert");
    assert_eq!(key, plain.insert(&rgba(1, &bytes)).expect("insert"));
    assert_eq!(key.hash().as_bytes(), ABCD_DIGEST);
    let next = [5, 6, 7, 8];
    let supplied = GraphicsContentHash::from_bytes_until(&next, 3, &mut || false);
    let key = ahead.replace_hashed(&rgba(1, &next), supplied).expect("hashed replace");
    assert_eq!(key, plain.replace(&rgba(1, &next)).expect("replace"));
    assert_eq!(ahead.bytes(key).expect("bytes"), next);
}

// The check is a debug assertion: a release build trusts the digest it is handed.
#[cfg(debug_assertions)]
#[test]
#[should_panic(expected = "a digest computed ahead is not the digest of the admitted bytes")]
fn inserting_under_the_digest_of_other_bytes_is_caught() {
    let other = GraphicsContentHash::new(ABCD_DIGEST);
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = GraphicsResourceLedger::new().insert_hashed(&rgba(1, &[5, 6, 7, 8]), Some(other));
}

#[cfg(debug_assertions)]
#[test]
#[should_panic(expected = "a digest computed ahead is not the digest of the admitted bytes")]
fn replacing_under_the_digest_of_other_bytes_is_caught() {
    let mut ledger = GraphicsResourceLedger::new();
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = ledger.insert(&rgba(1, &[5, 6, 7, 8]));
    let stale = GraphicsContentHash::from_bytes(&[5, 6, 7, 8]);
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = ledger.replace_hashed(&rgba(1, &[9, 9, 9, 9]), Some(stale));
}

fn id(value: u64) -> GraphicsResourceId {
    GraphicsResourceId::new(value).expect("id")
}

fn rgba(value: u64, bytes: &[u8]) -> GraphicsResourceInput {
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
    let first = ledger.insert(&rgba(1, &source)).expect("first");
    source[0] = 9;
    assert_ne!(source, same, "the caller buffer changed after the first insert");
    let second = ledger.insert(&rgba(2, &same)).expect("second");

    assert_ne!(first.id(), second.id());
    assert_eq!(first.hash(), second.hash());
    assert_eq!(ledger.len(), 2);
    assert!(std::ptr::eq(
        ledger.bytes(first).expect("first bytes"),
        ledger.bytes(second).expect("second bytes")
    ));
    assert_eq!(ledger.resident_bytes(), same.len());
    assert_eq!(ledger.bytes(first).expect("bytes"), [1, 2, 3, 4]);
}

#[test]
fn replacement_fences_stale_generation_and_preserves_references() {
    let mut ledger = GraphicsResourceLedger::with_limits(
        GraphicsResourceLimits::with_bounds(2, 8, 8, 2, 2, 4).expect("limits"),
    )
    .expect("ledger");
    let old = ledger.insert(&rgba(1, &[1, 2, 3, 4])).expect("old");
    ledger.retain(old).expect("retain");
    let new = ledger.replace(&rgba(1, &[5, 6, 7, 8])).expect("new");

    assert_eq!(new.generation(), old.generation() + 1);
    assert!(matches!(ledger.lookup(old), Err(GraphicsResourceError::StaleGeneration { .. })));
    let metadata = ledger.lookup(new).expect("metadata");
    assert_eq!(metadata.references(), 2);
    assert_eq!(ledger.bytes(new).expect("bytes"), [5, 6, 7, 8]);
}

#[test]
fn release_and_clear_reclaim_only_ledger_owned_payloads() {
    let mut ledger = GraphicsResourceLedger::new();
    let first = ledger.insert(&rgba(1, &[1, 2, 3, 4])).expect("first");
    let second = ledger.insert(&rgba(2, &[1, 2, 3, 4])).expect("second");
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
    let first = ledger.insert(&rgba(1, &[1, 2, 3, 4])).expect("first");
    ledger.release(first).expect("release");
    let second = ledger.insert(&rgba(1, &[1, 2, 3, 4])).expect("second");
    assert!(second.generation() > first.generation());
    assert!(matches!(ledger.lookup(first), Err(GraphicsResourceError::StaleGeneration { .. })));
}

#[test]
fn hostile_bounds_and_identity_collisions_fail_closed() {
    let limits = GraphicsResourceLimits::with_bounds(1, 4, 4, 1, 1, 1).expect("limits");
    let mut ledger = GraphicsResourceLedger::with_limits(limits).expect("ledger");
    assert_eq!(
        ledger.insert(&rgba(1, &[1, 2, 3])).expect_err("raw length"),
        GraphicsResourceError::RawByteLengthMismatch { expected: 4, actual: 3 }
    );
    assert_eq!(ledger.len(), 0);
    ledger.insert(&rgba(1, &[1, 2, 3, 4])).expect("first");
    assert_eq!(
        ledger.insert(&rgba(1, &[5, 6, 7, 8])).expect_err("identity collision").kind(),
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
            .insert(&GraphicsResourceInput::new(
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
