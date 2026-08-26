#![expect(
    clippy::expect_used,
    reason = "The manifest fixture is a checked-in test contract and malformed fixtures must fail immediately."
)]

use serde_json::{Value, json};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, CURRENT_SPEC_REVISION, EVENT_MAGIC, EVENT_TAG_COMMAND,
    EVENT_TAG_DIAGNOSTIC, EVENT_TAG_FOCUS, EVENT_TAG_KEY, EVENT_TAG_LIFECYCLE, EVENT_TAG_POINTER,
    EVENT_TAG_RESIZE, EventBatch, EventSequence, MAX_BATCH_BYTES, MAX_DIAGNOSTIC_BYTES,
    MAX_EVENT_BYTES, MAX_PENDING_COMMITS, MAX_RECORDS, MAX_TEXT_BYTES, MUTATION_MAGIC,
    MUTATION_TAG_APPEND, MUTATION_TAG_CALLBACK_TOKEN, MUTATION_TAG_COMMIT,
    MUTATION_TAG_CREATE_ROOT, MUTATION_TAG_CREATE_TEXT, MUTATION_TAG_CREATE_VIEW,
    MUTATION_TAG_DELETE, MUTATION_TAG_DELETE_TEXT, MUTATION_TAG_INSERT_BEFORE,
    MUTATION_TAG_INSERT_TEXT, MUTATION_TAG_REMOVE, MUTATION_TAG_REMOVE_PROPERTY,
    MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE,
    MUTATION_TAG_SET_TEXT, Mutation, MutationBatch, SemanticEvent, TransactionId,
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

fn manifest() -> Value {
    serde_json::from_str(MANIFEST).expect("native slice manifest is valid JSON")
}

fn vector_hex<'a>(manifest: &'a Value, id: &str) -> &'a str {
    manifest["vectors"]
        .as_array()
        .expect("manifest vectors are an array")
        .iter()
        .find(|vector| vector["id"] == id)
        .and_then(|vector| vector["hex"].as_str())
        .expect("manifest vector has an id and hex payload")
}

#[test]
fn every_manifest_field_matches_protocol_exports_and_vectors() {
    let manifest = manifest();
    assert_eq!(manifest["contractId"], "sytui.native.slice");
    assert_eq!(manifest["revision"], "0.1");
    assert_eq!(manifest["specRevision"], CURRENT_SPEC_REVISION.to_string());
    assert_eq!(
        manifest["protocolRevision"],
        json!({
            "major": CURRENT_PROTOCOL_REVISION.major(),
            "minor": CURRENT_PROTOCOL_REVISION.minor(),
        })
    );
    assert_eq!(manifest["hashAlgorithm"], "sha256");
    assert_eq!(manifest["mutationMagic"], hex(&MUTATION_MAGIC));
    assert_eq!(manifest["eventMagic"], hex(&EVENT_MAGIC));
    assert_eq!(
        manifest["mutationTags"],
        json!({
            "createRoot": MUTATION_TAG_CREATE_ROOT,
            "createView": MUTATION_TAG_CREATE_VIEW,
            "createText": MUTATION_TAG_CREATE_TEXT,
            "setText": MUTATION_TAG_SET_TEXT,
            "append": MUTATION_TAG_APPEND,
            "callbackToken": MUTATION_TAG_CALLBACK_TOKEN,
            "commit": MUTATION_TAG_COMMIT,
            "remove": MUTATION_TAG_REMOVE,
            "delete": MUTATION_TAG_DELETE,
            "insertBefore": MUTATION_TAG_INSERT_BEFORE,
            "setProperty": MUTATION_TAG_SET_PROPERTY,
            "removeProperty": MUTATION_TAG_REMOVE_PROPERTY,
            "setStyle": MUTATION_TAG_SET_STYLE,
            "removeStyle": MUTATION_TAG_REMOVE_STYLE,
            "insertText": MUTATION_TAG_INSERT_TEXT,
            "deleteText": MUTATION_TAG_DELETE_TEXT,
        })
    );
    assert_eq!(
        manifest["eventTags"],
        json!({
            "key": EVENT_TAG_KEY,
            "pointer": EVENT_TAG_POINTER,
            "resize": EVENT_TAG_RESIZE,
            "focus": EVENT_TAG_FOCUS,
            "command": EVENT_TAG_COMMAND,
            "diagnostic": EVENT_TAG_DIAGNOSTIC,
            "lifecycle": EVENT_TAG_LIFECYCLE,
        })
    );
    assert_eq!(
        manifest["limits"],
        json!({
            "maxBatchBytes": MAX_BATCH_BYTES,
            "maxRecords": MAX_RECORDS,
            "maxTextBytes": MAX_TEXT_BYTES,
            "maxEventBytes": MAX_EVENT_BYTES,
            "maxDiagnosticBytes": MAX_DIAGNOSTIC_BYTES,
            "maxPendingCommits": MAX_PENDING_COMMITS,
        })
    );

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
    assert_eq!(vector_hex(&manifest, "mutation-commit"), hex(&mutation));
    assert_eq!(vector_hex(&manifest, "event-resize"), hex(&event));

    let seeds = manifest["fuzzSeeds"].as_array().expect("manifest fuzz seeds are an array");
    assert_eq!(
        seeds,
        &[
            Value::from("mutation-commit"),
            Value::from("event-resize"),
            Value::from("operation-sequence-0"),
            Value::from("wake-close-0"),
        ]
    );
}
