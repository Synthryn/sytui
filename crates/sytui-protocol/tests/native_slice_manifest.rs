#![expect(
    clippy::expect_used,
    reason = "The manifest fixture is a checked-in test contract and malformed fixtures must fail immediately."
)]

use serde_json::{Value, json};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, CURRENT_SPEC_REVISION, CodecError, CustomPaintCellFallback,
    CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue, CustomPaintPathCommand,
    CustomPaintPayload, CustomPaintPoint, CustomPaintSemanticRole, CustomPaintSemantics,
    EVENT_HEADER_BYTES, EVENT_MAGIC, EVENT_TAG_COMMAND, EVENT_TAG_DIAGNOSTIC, EVENT_TAG_FOCUS,
    EVENT_TAG_KEY, EVENT_TAG_LIFECYCLE, EVENT_TAG_POINTER, EVENT_TAG_RESIZE, EventBatch,
    EventSequence, KeyPhase, MAX_BATCH_BYTES, MAX_DIAGNOSTIC_BYTES, MAX_EVENT_BYTES,
    MAX_MEDIA_BATCH_BYTES, MAX_MEDIA_BYTES, MAX_PENDING_COMMITS, MAX_PROGRAM_OPERATION_ITEMS,
    MAX_PROGRAM_PACKET_BYTES, MAX_RECORDS, MAX_TEXT_BYTES, MAX_THEME_SCOPE_OPERATION_VARIABLES,
    MUTATION_HEADER_BYTES, MUTATION_MAGIC, MUTATION_TAG_APPEND, MUTATION_TAG_ATTACH_PROGRAMS,
    MUTATION_TAG_CALLBACK_TOKEN, MUTATION_TAG_COMMIT, MUTATION_TAG_CREATE_ROOT,
    MUTATION_TAG_CREATE_TEXT, MUTATION_TAG_CREATE_VIEW, MUTATION_TAG_DELETE,
    MUTATION_TAG_DELETE_TEXT, MUTATION_TAG_INSERT_BEFORE, MUTATION_TAG_INSERT_TEXT,
    MUTATION_TAG_REGISTER_PROGRAMS, MUTATION_TAG_REMOVE, MUTATION_TAG_REMOVE_PROPERTY,
    MUTATION_TAG_REMOVE_STYLE, MUTATION_TAG_REMOVE_THEME_SCOPE, MUTATION_TAG_RETIRE_PROGRAMS,
    MUTATION_TAG_SET_CUSTOM_PAINT, MUTATION_TAG_SET_PROPERTY, MUTATION_TAG_SET_STYLE,
    MUTATION_TAG_SET_STYLE_AUTHORING, MUTATION_TAG_SET_STYLE_AUTHORING_THEME,
    MUTATION_TAG_SET_STYLE_CLASSES, MUTATION_TAG_SET_STYLE_PARAMETER, MUTATION_TAG_SET_TEXT,
    MUTATION_TAG_SET_THEME_SCOPE, Modifiers, Mutation, MutationBatch, PROGRAM_PACKET_MAGIC,
    ProtocolError, SemanticEvent, StyleParameterId, StyleParameterValue, TransactionId, ValueError,
    ValueKind,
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

fn mutation_vector() -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") }],
    )
    .expect("mutation")
    .encode()
    .expect("mutation bytes")
}

fn event_vector() -> Vec<u8> {
    EventBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![SemanticEvent::Resize {
            sequence: EventSequence::new(1).expect("sequence"),
            columns: 80,
            rows: 24,
        }],
    )
    .expect("event")
    .encode()
    .expect("event bytes")
}

fn key_super_hyper_vector() -> Vec<u8> {
    EventBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![SemanticEvent::Key {
            sequence: EventSequence::new(1).expect("sequence"),
            target: None,
            token: None,
            key: sytui_protocol::BoundedText::try_from_str("a", MAX_TEXT_BYTES).expect("key"),
            text: None,
            modifiers: Modifiers::new(Modifiers::SUPER | Modifiers::HYPER).expect("modifiers"),
            phase: KeyPhase::Press,
        }],
    )
    .expect("event")
    .encode()
    .expect("event bytes")
}

fn style_parameter_vector() -> Vec<u8> {
    let parameter = StyleParameterId::new(1, 2, 0, 0).expect("parameter");
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetStyleParameter {
                parameter,
                value: StyleParameterValue::Color { red: 1, green: 2, blue: 3, alpha: 255 },
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("style parameter mutation")
    .encode()
    .expect("style parameter bytes")
}

fn style_classes_vector() -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetStyleClasses {
                handle: sytui_protocol::HostHandle::new(
                    sytui_protocol::SessionId::new(1).expect("session"),
                    sytui_protocol::NodeId::new(2).expect("node"),
                    sytui_protocol::NodeGeneration::new(1).expect("generation"),
                ),
                source: sytui_protocol::BoundedText::try_from_str(
                    "row gap-2",
                    sytui_protocol::MAX_TEXT_BYTES,
                )
                .expect("source"),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("style classes mutation")
    .encode()
    .expect("style classes bytes")
}

fn custom_paint_vector() -> Vec<u8> {
    let text = |value: &str| {
        sytui_protocol::BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES)
            .expect("text")
    };
    let color = CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 };
    let value = CustomPaintNodeValue::new(
        text("charts.sparkline"),
        sytui_protocol::CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(CustomPaintPoint { x: 0, y: 1 }),
                CustomPaintPathCommand::LineTo(CustomPaintPoint { x: 3, y: 0 }),
            ],
            fill: color,
        },
        sytui_protocol::ClipRect::new(0, 0, 4, 2),
        Some(sytui_protocol::ClipRect::new(0, 0, 4, 2)),
        sytui_protocol::ClipRect::new(0, 0, 4, 2),
        CustomPaintSemantics {
            role: CustomPaintSemanticRole::Graphic,
            label: text("sparkline"),
            value: Some(text("42")),
            description: None,
        },
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color })),
    )
    .expect("custom paint value");
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetCustomPaint {
                handle: sytui_protocol::HostHandle::new(
                    sytui_protocol::SessionId::new(1).expect("session"),
                    sytui_protocol::NodeId::new(2).expect("node"),
                    sytui_protocol::NodeGeneration::new(1).expect("generation"),
                ),
                value: Some(value),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("custom paint mutation")
    .encode()
    .expect("custom paint bytes")
}

fn set_u16(bytes: &mut [u8], offset: usize, value: u16) {
    bytes[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
}

/// The mutation and event tags and the size limits.
fn assert_tags_and_limits(manifest: &Value) {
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
            "setStyleParameter": MUTATION_TAG_SET_STYLE_PARAMETER,
            "setStyleClasses": MUTATION_TAG_SET_STYLE_CLASSES,
            "setCustomPaint": MUTATION_TAG_SET_CUSTOM_PAINT,
            "setStyleAuthoring": MUTATION_TAG_SET_STYLE_AUTHORING,
            "setStyleAuthoringTheme": MUTATION_TAG_SET_STYLE_AUTHORING_THEME,
            "registerPrograms": MUTATION_TAG_REGISTER_PROGRAMS,
            "attachPrograms": MUTATION_TAG_ATTACH_PROGRAMS,
            "retirePrograms": MUTATION_TAG_RETIRE_PROGRAMS,
            "setThemeScope": MUTATION_TAG_SET_THEME_SCOPE,
            "removeThemeScope": MUTATION_TAG_REMOVE_THEME_SCOPE,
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
            "maxMediaBytes": MAX_MEDIA_BYTES,
            "maxMediaBatchBytes": MAX_MEDIA_BATCH_BYTES,
            "maxEventBytes": MAX_EVENT_BYTES,
            "maxDiagnosticBytes": MAX_DIAGNOSTIC_BYTES,
            "maxPendingCommits": MAX_PENDING_COMMITS,
        })
    );
}

/// The program packet contract and the delta contract.
fn assert_program_and_delta_contracts(manifest: &Value) {
    assert_eq!(manifest["programContract"]["source"]["magic"], hex(&PROGRAM_PACKET_MAGIC));
    assert_eq!(
        manifest["programContract"]["source"]["maximumPacketBytes"],
        MAX_PROGRAM_PACKET_BYTES
    );
    assert_eq!(
        manifest["programContract"]["limits"]["maxOperationItems"],
        MAX_PROGRAM_OPERATION_ITEMS
    );
    assert_eq!(
        manifest["programContract"]["limits"]["maxThemeScopeOperationVariables"],
        MAX_THEME_SCOPE_OPERATION_VARIABLES
    );

    let delta = &manifest["deltaContract"];
    assert_eq!(delta["minimumProtocolRevision"], manifest["protocolRevision"]);
    for section in ["commitContext", "geometry"] {
        for field in ["field", "base", "apply", "failure"] {
            assert!(delta[section][field].is_string(), "deltaContract.{section}.{field}");
        }
    }
}

#[test]
fn every_manifest_field_matches_protocol_exports_and_vectors() {
    let manifest = manifest();
    assert_eq!(manifest["contractId"], "sytui.native.slice");
    assert_eq!(manifest["revision"], "0.20");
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
    assert_tags_and_limits(&manifest);

    assert_program_and_delta_contracts(&manifest);

    let mutation = mutation_vector();
    let event = event_vector();
    let key_super_hyper = key_super_hyper_vector();
    let style_parameter = style_parameter_vector();
    let style_classes = style_classes_vector();
    let custom_paint = custom_paint_vector();
    assert_eq!(mutation.len(), MUTATION_HEADER_BYTES + 1 + core::mem::size_of::<u64>());
    assert_eq!(event.len(), EVENT_HEADER_BYTES + 1 + core::mem::size_of::<u64>() + 2 * 2);
    assert_eq!(vector_hex(&manifest, "mutation-commit"), hex(&mutation));
    assert_eq!(vector_hex(&manifest, "event-resize"), hex(&event));
    assert_eq!(vector_hex(&manifest, "event-key-super-hyper"), hex(&key_super_hyper));
    assert_eq!(vector_hex(&manifest, "mutation-style-parameter"), hex(&style_parameter));
    assert_eq!(vector_hex(&manifest, "mutation-style-classes"), hex(&style_classes));
    assert_eq!(vector_hex(&manifest, "mutation-custom-paint"), hex(&custom_paint));

    let seeds = manifest["fuzzSeeds"].as_array().expect("manifest fuzz seeds are an array");
    assert_eq!(
        seeds,
        &[
            Value::from("mutation-commit"),
            Value::from("event-resize"),
            Value::from("operation-sequence-0"),
            Value::from("wake-close-0"),
            Value::from("style-parameter-update"),
            Value::from("custom-paint-update"),
        ]
    );
}

#[test]
fn protocol_vectors_reject_future_revisions_and_malformed_values() {
    let mut mutation = mutation_vector();
    set_u16(&mut mutation, 6, CURRENT_PROTOCOL_REVISION.minor() + 1);
    assert!(matches!(MutationBatch::decode(&mutation), Err(ProtocolError::Revision(_))));

    let mut mutation = mutation_vector();
    set_u16(&mut mutation, 4, 1);
    assert!(matches!(MutationBatch::decode(&mutation), Err(ProtocolError::Revision(_))));

    let mut mutation = mutation_vector();
    mutation[10] = 0xff;
    assert!(matches!(
        MutationBatch::decode(&mutation),
        Err(ProtocolError::Codec(CodecError::UnknownOperation { tag: 0xff }))
    ));

    let mut mutation = mutation_vector();
    mutation[11..19].fill(0);
    assert!(matches!(
        MutationBatch::decode(&mutation),
        Err(ProtocolError::Value(ValueError::Zero { kind: ValueKind::TransactionId }))
    ));

    let mut event = event_vector();
    set_u16(&mut event, 6, CURRENT_PROTOCOL_REVISION.minor() + 1);
    assert!(matches!(EventBatch::decode(&event), Err(ProtocolError::Revision(_))));

    let extended = key_super_hyper_vector();
    EventBatch::decode(&extended).unwrap();
    let mut legacy_extended = extended;
    set_u16(&mut legacy_extended, 6, 4);
    assert!(matches!(
        EventBatch::decode(&legacy_extended),
        Err(ProtocolError::Value(ValueError::OutOfRange { kind: ValueKind::Modifiers, .. }))
    ));

    let mut event = event_vector();
    set_u16(&mut event, 4, 1);
    assert!(matches!(EventBatch::decode(&event), Err(ProtocolError::Revision(_))));

    let mut event = event_vector();
    event[10] = 0xff;
    assert!(matches!(
        EventBatch::decode(&event),
        Err(ProtocolError::Codec(CodecError::UnknownEvent { tag: 0xff }))
    ));

    let mut event = event_vector();
    set_u16(&mut event, EVENT_HEADER_BYTES + 1 + 8, 0);
    assert!(matches!(
        EventBatch::decode(&event),
        Err(ProtocolError::Value(ValueError::Zero { kind: ValueKind::Viewport }))
    ));

    let mut trailing = event_vector();
    trailing.push(0);
    assert!(matches!(
        EventBatch::decode(&trailing),
        Err(ProtocolError::Codec(CodecError::TrailingBytes { .. }))
    ));
}

#[test]
fn style_class_operations_require_protocol_revision_three() {
    let operation = Mutation::SetStyleClasses {
        handle: sytui_protocol::HostHandle::new(
            sytui_protocol::SessionId::new(1).expect("session"),
            sytui_protocol::NodeId::new(2).expect("node"),
            sytui_protocol::NodeGeneration::new(1).expect("generation"),
        ),
        source: sytui_protocol::BoundedText::try_from_str("row", sytui_protocol::MAX_TEXT_BYTES)
            .expect("source"),
    };
    assert!(matches!(
        MutationBatch::new(
            sytui_protocol::Revision::new(0, 2),
            vec![
                operation.clone(),
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ]
        ),
        Err(ProtocolError::Revision(_))
    ));
    let mut encoded = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            operation,
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("current batch")
    .encode()
    .expect("current bytes");
    set_u16(&mut encoded, 6, 2);
    assert!(matches!(MutationBatch::decode(&encoded), Err(ProtocolError::Revision(_))));
}
