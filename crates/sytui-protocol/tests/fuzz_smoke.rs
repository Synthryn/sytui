#![expect(
    clippy::expect_used,
    reason = "This fuzz corpus uses immediate-failure setup assertions in actual test helpers."
)]

use std::panic::{AssertUnwindSafe, catch_unwind};

use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, EventBatch, EventSequence, Mutation, MutationBatch, SemanticEvent,
    TransactionId,
};

fn mutation_seed() -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") }],
    )
    .expect("valid mutation")
    .encode()
    .expect("encoded mutation")
}

fn event_seed() -> Vec<u8> {
    EventBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![SemanticEvent::Resize {
            sequence: EventSequence::new(1).expect("sequence"),
            columns: 80,
            rows: 24,
        }],
    )
    .expect("valid event")
    .encode()
    .expect("encoded event")
}

fn generated_bytes(seed: u64, length: usize) -> Vec<u8> {
    let mut state = seed;
    let mut bytes = Vec::with_capacity(length);
    for _ in 0..length {
        state = state.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        bytes.push(u8::try_from((state >> 32) & u64::from(u8::MAX)).unwrap_or(0));
    }
    bytes
}

fn assert_no_panic<F>(decode: F)
where
    F: FnOnce(),
{
    assert!(matches!(catch_unwind(AssertUnwindSafe(decode)), Ok(())), "decoder panicked");
}

#[test]
fn mutation_and_event_corpus_is_fail_closed_without_panics() {
    let mutation = mutation_seed();
    let event = event_seed();

    assert_no_panic(|| {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the fuzz smoke accepts any outcome except a panic"
        )]
        let _ = MutationBatch::decode(&mutation);
    });
    assert_no_panic(|| {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the fuzz smoke accepts any outcome except a panic"
        )]
        let _ = EventBatch::decode(&event);
    });

    for round in 0..256_u64 {
        let round_index = usize::try_from(round).unwrap_or(usize::MAX);
        let mutation_length = (round_index * 17) % 257;
        let event_length = (round_index * 31) % 257;
        let mutation_bytes = generated_bytes(0x51_59_54_4d ^ round, mutation_length);
        let event_bytes = generated_bytes(0x51_59_54_45 ^ round, event_length);
        assert_no_panic(|| {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the fuzz smoke accepts any outcome except a panic"
            )]
            let _ = MutationBatch::decode(&mutation_bytes);
        });
        assert_no_panic(|| {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the fuzz smoke accepts any outcome except a panic"
            )]
            let _ = EventBatch::decode(&event_bytes);
        });

        let mut mutated_mutation = mutation.clone();
        let mutation_index = (round_index * 7) % mutated_mutation.len();
        let round_byte = u8::try_from(round).unwrap_or(u8::MAX);
        mutated_mutation[mutation_index] ^= round_byte.wrapping_add(1);
        assert_no_panic(|| {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the fuzz smoke accepts any outcome except a panic"
            )]
            let _ = MutationBatch::decode(&mutated_mutation);
        });

        let mut mutated_event = event.clone();
        let event_index = (round_index * 11) % mutated_event.len();
        mutated_event[event_index] ^= round_byte.wrapping_mul(3).wrapping_add(1);
        assert_no_panic(|| {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the fuzz smoke accepts any outcome except a panic"
            )]
            let _ = EventBatch::decode(&mutated_event);
        });
    }
}
