use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, EventBatch, EventSequence, Mutation, MutationBatch, SemanticEvent,
    TransactionId,
};

const MANIFEST: &str = include_str!("../../../spec/sytui/native-slice-manifest.json");

fn hex(bytes: &[u8]) -> String {
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write;

        write!(&mut output, "{byte:02x}").expect("writing to a string");
    }
    output
}

#[test]
fn canonical_vectors_match_the_revisioned_manifest() {
    let mutation = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") }],
    )
    .expect("mutation")
    .encode()
    .expect("mutation bytes");
    let event = EventBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![SemanticEvent::Resize {
            sequence: EventSequence::new(1).expect("sequence"),
            columns: 80,
            rows: 24,
        }],
    )
    .expect("event")
    .encode()
    .expect("event bytes");

    assert!(MANIFEST.contains(&hex(&mutation)));
    assert!(MANIFEST.contains(&hex(&event)));
    assert!(MANIFEST.contains("\"revision\": \"0.1\""));
    assert!(MANIFEST.contains("\"specRevision\": \"0.8\""));
}
