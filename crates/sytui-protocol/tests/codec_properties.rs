//! Property tests for the wire codec: any bytes are decoded or refused without a panic, and
//! whatever decodes encodes back to the same value.

use proptest::prelude::*;
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, EventBatch, EventSequence, Mutation, MutationBatch, SemanticEvent,
    TransactionId, decode_style_authoring, decode_stylesheet_syntax,
};

fn check(bytes: &[u8]) -> Result<(), TestCaseError> {
    if let Ok(batch) = MutationBatch::decode(bytes) {
        if let Ok(encoded) = batch.encode() {
            prop_assert_eq!(MutationBatch::decode(&encoded), Ok(batch));
        }
    }
    if let Ok(batch) = EventBatch::decode(bytes) {
        if let Ok(encoded) = batch.encode() {
            prop_assert_eq!(encoded.len(), batch.encoded_size());
            prop_assert_eq!(EventBatch::decode(&encoded), Ok(batch));
        }
    }
    let _ = decode_style_authoring(bytes);
    let _ = decode_stylesheet_syntax(bytes);
    Ok(())
}

/// One valid batch of each kind, so that damage reaches past the header checks.
fn seeds() -> Vec<Vec<u8>> {
    let mutation = TransactionId::new(1).ok().and_then(|transaction| {
        let batch =
            MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![Mutation::Commit { transaction }]);
        batch.ok()?.encode().ok()
    });
    let event = EventSequence::new(1).ok().and_then(|sequence| {
        let resize = SemanticEvent::Resize { sequence, columns: 80, rows: 24 };
        EventBatch::new(CURRENT_PROTOCOL_REVISION, vec![resize]).ok()?.encode().ok()
    });
    let seeds: Vec<_> = [mutation, event].into_iter().flatten().collect();
    assert_eq!(seeds.len(), 2, "a seed batch no longer encodes");
    seeds
}

proptest! {
    #![proptest_config(ProptestConfig {
        cases: 2048,
        failure_persistence: None,
        ..ProptestConfig::default()
    })]

    #[test]
    fn arbitrary_bytes(bytes in prop::collection::vec(any::<u8>(), 0..512)) {
        check(&bytes)?;
    }

    #[test]
    fn damaged_batches(
        seed in prop::sample::select(seeds()),
        damage in prop::collection::vec((any::<prop::sample::Index>(), any::<u8>()), 1..8),
        tail in prop::collection::vec(any::<u8>(), 0..32),
    ) {
        let mut bytes = seed;
        for (at, value) in damage {
            let at = at.index(bytes.len());
            bytes[at] = value;
        }
        bytes.extend(tail);
        check(&bytes)?;
    }
}
