#![expect(clippy::expect_used, reason = "a broken seed must fail the test immediately")]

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

#[test]
fn decoders_never_panic_on_generated_or_corrupted_bytes() {
    let mutation = mutation_seed();
    let event = event_seed();
    MutationBatch::decode(&mutation).expect("seed decodes");
    EventBatch::decode(&event).expect("seed decodes");

    for round in 0..256_u64 {
        let round_index = usize::try_from(round).unwrap_or(usize::MAX);
        let round_byte = u8::try_from(round).unwrap_or(u8::MAX);

        drop(MutationBatch::decode(&generated_bytes(
            0x51_59_54_4d ^ round,
            round_index * 17 % 257,
        )));
        drop(EventBatch::decode(&generated_bytes(0x51_59_54_45 ^ round, round_index * 31 % 257)));

        let mut corrupted = mutation.clone();
        let index = round_index * 7 % corrupted.len();
        corrupted[index] ^= round_byte.wrapping_add(1);
        drop(MutationBatch::decode(&corrupted));

        let mut corrupted = event.clone();
        let index = round_index * 11 % corrupted.len();
        corrupted[index] ^= round_byte.wrapping_mul(3).wrapping_add(1);
        drop(EventBatch::decode(&corrupted));
    }
}
