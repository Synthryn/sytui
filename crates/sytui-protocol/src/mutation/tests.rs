use super::decoding::{scan_operation, scan_style_parameter_value};
use super::encoding::{U32_BYTES, handle_size, style_parameter_id_size};
use crate::*;

use alloc::vec;

use super::*;

fn handle(node: u64, generation: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(generation).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, crate::MAX_TEXT_BYTES).expect("text")
}

fn bytes(value: &[u8]) -> BoundedBytes {
    BoundedBytes::try_from_slice(value, crate::MAX_TEXT_BYTES).expect("bytes")
}

fn custom_paint_value() -> CustomPaintNodeValue {
    CustomPaintNodeValue::new(
        text("charts.sparkline"),
        crate::CURRENT_CUSTOM_PAINT_REVISION,
        crate::CustomPaintPayload::Path {
            commands: vec![
                crate::CustomPaintPathCommand::MoveTo(crate::CustomPaintPoint { x: 0, y: 1 }),
                crate::CustomPaintPathCommand::LineTo(crate::CustomPaintPoint { x: 3, y: 0 }),
            ],
            fill: crate::CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
        },
        crate::ClipRect::new(0, 0, 4, 2),
        Some(crate::ClipRect::new(0, 0, 4, 2)),
        crate::ClipRect::new(0, 0, 4, 2),
        crate::CustomPaintSemantics {
            role: crate::CustomPaintSemanticRole::Graphic,
            label: text("sparkline"),
            value: Some(text("42")),
            description: None,
        },
        Some(crate::CustomPaintFallback::Cell(crate::CustomPaintCellFallback::Solid {
            color: crate::CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
        })),
    )
    .expect("custom paint value")
}

#[test]
fn first_frame_round_trips() {
    let root = handle(1, 1);
    let view = handle(2, 1);
    let text_node = handle(3, 1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: view, parent: root },
            Mutation::CreateText { handle: text_node, parent: view, text: text("ready") },
            Mutation::Append { parent: view, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("valid first frame");

    let encoded = batch.encode().expect("encode");
    assert_eq!(MutationBatch::decode(&encoded).expect("decode"), batch);
}

#[test]
fn second_frame_updates_text_and_callback() {
    let view = handle(2, 1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: view, text: text("updated") },
            Mutation::CallbackToken {
                handle: view,
                token: CallbackToken::new(9).expect("callback token"),
            },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("valid second frame");
    assert_eq!(MutationBatch::decode(&batch.encode().expect("encode")).expect("decode"), batch);
}

#[test]
fn complete_mutation_schema_round_trips_canonical_operations() {
    let root = handle(1, 1);
    let view = handle(2, 1);
    let text_node = handle(3, 1);
    let sibling = handle(4, 1);
    let operations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: view, parent: root },
        Mutation::CreateText { handle: text_node, parent: view, text: text("hello") },
        Mutation::Append { parent: view, child: text_node },
        Mutation::InsertBefore { parent: view, child: text_node, before: sibling },
        Mutation::Remove { parent: view, child: text_node },
        Mutation::Delete { handle: sibling },
        Mutation::SetProperty {
            handle: view,
            name: text("enabled"),
            value: PropertyValue::Bool(true),
        },
        Mutation::RemoveProperty { handle: view, name: text("enabled") },
        Mutation::SetStyle {
            handle: view,
            name: text("foreground"),
            value: PropertyValue::Integer(0x0000_ff00),
        },
        Mutation::RemoveStyle { handle: view, name: text("foreground") },
        Mutation::InsertText { handle: text_node, offset: 2, text: text("i") },
        Mutation::DeleteText { handle: text_node, offset: 3, length: 1 },
        Mutation::SetProperty {
            handle: view,
            name: text("payload"),
            value: PropertyValue::Bytes(bytes(&[1, 2, 3])),
        },
        Mutation::SetStyle {
            handle: view,
            name: text("label"),
            value: PropertyValue::Text(text("primary")),
        },
        Mutation::Commit { transaction: TransactionId::new(9).expect("transaction") },
    ];
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let encoded = batch.encode().expect("encode");

    assert_eq!(encoded[0..4], MUTATION_MAGIC);
    assert_eq!(MutationBatch::decode(&encoded).expect("decode"), batch);
}

#[test]
fn custom_paint_attach_replace_and_remove_round_trip() {
    let target = handle(2, 1);
    let value = custom_paint_value();
    let operations = vec![
        Mutation::SetCustomPaint { handle: target, value: Some(value.clone()) },
        Mutation::SetCustomPaint { handle: target, value: Some(value) },
        Mutation::SetCustomPaint { handle: target, value: None },
        Mutation::Commit { transaction: TransactionId::new(9).expect("transaction") },
    ];
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    assert_eq!(MutationBatch::decode(&batch.encode().expect("encode")).expect("decode"), batch);
}

#[test]
fn custom_paint_operations_require_protocol_revision_four() {
    let operation =
        Mutation::SetCustomPaint { handle: handle(2, 1), value: Some(custom_paint_value()) };
    assert!(matches!(
        MutationBatch::new(
            Revision::new(0, 3),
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
    encoded[6..8].copy_from_slice(&3_u16.to_le_bytes());
    assert!(matches!(MutationBatch::decode(&encoded), Err(ProtocolError::Revision(_))));
}

#[test]
fn custom_paint_scanner_rejects_old_revision_before_payload_fields() {
    let mut bytes = vec![MUTATION_TAG_SET_CUSTOM_PAINT];
    bytes.extend_from_slice(&u64::MAX.to_le_bytes());
    let mut cursor = 0;
    assert!(matches!(
        scan_operation(&bytes, &mut cursor, crate::MAX_TEXT_BYTES, Revision::new(0, 3)),
        Err(ProtocolError::Revision(_))
    ));
    assert_eq!(cursor, 1);
}

#[test]
fn style_parameter_update_round_trips_every_typed_value_kind() {
    let parameter = StyleParameterId::new(9, 11, 2, 3).expect("parameter identity");
    let text = |value: &str| {
        BoundedText::try_from_str(value, crate::MAX_STYLE_PARAMETER_VALUE_BYTES)
            .expect("parameter text")
    };
    let bytes = |value: &[u8]| {
        BoundedBytes::try_from_slice(value, crate::MAX_STYLE_PARAMETER_VALUE_BYTES)
            .expect("parameter bytes")
    };
    let values = vec![
        StyleParameterValue::Bool(true),
        StyleParameterValue::Integer(-7),
        StyleParameterValue::FixedPoint { raw: 500, scale: 3 },
        StyleParameterValue::Fraction { numerator: 16, denominator: 9 },
        StyleParameterValue::Length(StyleParameterLength::Auto),
        StyleParameterValue::Length(StyleParameterLength::Fixed(4)),
        StyleParameterValue::Length(StyleParameterLength::Percent(2_500)),
        StyleParameterValue::Length(StyleParameterLength::Flex { grow: 2, shrink: 1 }),
        StyleParameterValue::Color { red: 1, green: 2, blue: 3, alpha: 4 },
        StyleParameterValue::SemanticColor(StyleParameterSemanticColor::TerminalDefault),
        StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Token(text("accent"))),
        StyleParameterValue::Text(text("")),
        StyleParameterValue::Text(text("label")),
        StyleParameterValue::Bytes(bytes(&[1, 2, 3])),
        StyleParameterValue::Enum(text("center")),
    ];
    let operations = values
        .iter()
        .cloned()
        .map(|value| Mutation::SetStyleParameter { parameter, value })
        .chain(core::iter::once(Mutation::Commit {
            transaction: TransactionId::new(1).expect("transaction"),
        }))
        .collect();
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let encoded = batch.encode().expect("encode");
    assert!(encoded.contains(&MUTATION_TAG_SET_STYLE_PARAMETER));
    assert_eq!(MutationBatch::decode(&encoded).expect("decode"), batch);
}

#[test]
fn style_parameter_length_scanner_rejects_out_of_range_values_before_decode() {
    let maximum_dimension = crate::MAX_STYLE_PARAMETER_DIMENSION;
    let maximum_percent = crate::MAX_STYLE_PARAMETER_PERCENT_BASIS_POINTS;
    let maximum_flex = crate::MAX_STYLE_PARAMETER_FLEX_WEIGHT;
    let cases = [
        (
            StyleParameterLength::Fixed(maximum_dimension),
            StyleParameterLength::Fixed(maximum_dimension + 1),
            2,
            maximum_dimension + 1,
        ),
        (
            StyleParameterLength::Percent(maximum_percent),
            StyleParameterLength::Percent(maximum_percent + 1),
            2,
            maximum_percent + 1,
        ),
        (
            StyleParameterLength::Flex { grow: maximum_flex, shrink: 0 },
            StyleParameterLength::Flex { grow: maximum_flex + 1, shrink: 0 },
            2,
            maximum_flex + 1,
        ),
        (
            StyleParameterLength::Flex { grow: 0, shrink: maximum_flex },
            StyleParameterLength::Flex { grow: 0, shrink: maximum_flex + 1 },
            2 + U32_BYTES,
            maximum_flex + 1,
        ),
    ];
    let parameter = StyleParameterId::new(1, 2, 0, 0).expect("parameter identity");
    let value_offset = MUTATION_HEADER_BYTES + 1 + style_parameter_id_size();

    for (accepted, invalid, field_offset, invalid_number) in cases {
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetStyleParameter {
                    parameter,
                    value: StyleParameterValue::Length(accepted),
                },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("maximum style length");
        let mut encoded = batch.encode().expect("encode maximum style length");
        assert_eq!(MutationBatch::decode(&encoded).expect("decode maximum"), batch);

        let truncated_value = &encoded[value_offset..value_offset + field_offset];
        let mut cursor = 0;
        assert!(matches!(
            scan_style_parameter_value(
                truncated_value,
                &mut cursor,
                crate::MAX_STYLE_PARAMETER_VALUE_BYTES,
                CURRENT_PROTOCOL_REVISION,
            ),
            Err(ProtocolError::Codec(CodecError::Truncated { .. }))
        ));
        assert!(matches!(
            MutationBatch::decode(&encoded[..value_offset + field_offset]),
            Err(ProtocolError::Codec(CodecError::Truncated { .. }))
        ));

        encoded[value_offset + field_offset..value_offset + field_offset + U32_BYTES]
            .copy_from_slice(&invalid_number.to_le_bytes());
        let expected =
            StyleParameterValue::Length(invalid).validate().expect_err("over-maximum style length");
        assert_eq!(
            MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::SetStyleParameter {
                        parameter,
                        value: StyleParameterValue::Length(invalid),
                    },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            ),
            Err(expected),
        );
        let mut cursor = 0;
        assert_eq!(
            scan_style_parameter_value(
                &encoded[value_offset..],
                &mut cursor,
                crate::MAX_STYLE_PARAMETER_VALUE_BYTES,
                CURRENT_PROTOCOL_REVISION,
            ),
            Err(expected),
        );
        assert_eq!(MutationBatch::decode(&encoded), Err(expected));
    }
}

#[test]
fn style_parameter_empty_text_vector_rejects_empty_enum_and_token() {
    let parameter = StyleParameterId::new(1, 2, 0, 0).expect("parameter identity");
    let empty_text =
        BoundedText::try_from_str("", crate::MAX_STYLE_PARAMETER_VALUE_BYTES).expect("empty text");
    assert!(StyleParameterValue::Text(empty_text.clone()).validate().is_ok());
    assert_eq!(
        StyleParameterValue::Enum(empty_text.clone()).validate(),
        Err(ProtocolError::Value(crate::ValueError::Empty { kind: crate::ValueKind::Text }))
    );
    assert_eq!(
        StyleParameterValue::SemanticColor(StyleParameterSemanticColor::Token(empty_text.clone()))
            .validate(),
        Err(ProtocolError::Value(crate::ValueError::Empty {
            kind: crate::ValueKind::StyleParameterToken,
        }))
    );
    let batch = MutationBatch::new(
        Revision::new(0, 5),
        vec![
            Mutation::SetStyleParameter { parameter, value: StyleParameterValue::Text(empty_text) },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("empty text batch");
    let text_vector = batch.encode().expect("empty text bytes");
    assert_eq!(
        text_vector,
        vec![
            0x53, 0x59, 0x54, 0x4d, 0x00, 0x00, 0x05, 0x00, 0x02, 0x00, 0x11, 0x01, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x07, 0x00, 0x00, 0x00, 0x00, 0x07, 0x01,
            0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
        ]
    );
    assert_eq!(MutationBatch::decode(&text_vector).expect("decode empty text"), batch);

    let value_offset = MUTATION_HEADER_BYTES + 1 + style_parameter_id_size();
    let mut enum_vector = text_vector.clone();
    enum_vector[value_offset] = crate::STYLE_PARAMETER_VALUE_TAG_ENUM;
    assert_eq!(
        MutationBatch::decode(&enum_vector),
        Err(ProtocolError::Value(crate::ValueError::Empty { kind: crate::ValueKind::Text }))
    );
    let mut cursor = 0;
    assert_eq!(
        scan_style_parameter_value(
            &enum_vector[value_offset..value_offset + 5],
            &mut cursor,
            crate::MAX_STYLE_PARAMETER_VALUE_BYTES,
            CURRENT_PROTOCOL_REVISION,
        ),
        Err(ProtocolError::Value(crate::ValueError::Empty { kind: crate::ValueKind::Text }))
    );

    let mut token_vector = text_vector;
    token_vector[value_offset] = crate::STYLE_PARAMETER_VALUE_TAG_SEMANTIC_COLOR;
    token_vector.insert(value_offset + 1, crate::STYLE_PARAMETER_SEMANTIC_COLOR_TAG_TOKEN);
    assert_eq!(
        MutationBatch::decode(&token_vector),
        Err(ProtocolError::Value(crate::ValueError::Empty {
            kind: crate::ValueKind::StyleParameterToken,
        }))
    );
    let mut cursor = 0;
    assert_eq!(
        scan_style_parameter_value(
            &token_vector[value_offset..value_offset + 6],
            &mut cursor,
            crate::MAX_STYLE_PARAMETER_VALUE_BYTES,
            CURRENT_PROTOCOL_REVISION,
        ),
        Err(ProtocolError::Value(crate::ValueError::Empty {
            kind: crate::ValueKind::StyleParameterToken,
        }))
    );
}

#[test]
fn style_parameter_operations_require_protocol_revision_two() {
    let operation = Mutation::SetStyleParameter {
        parameter: StyleParameterId::new(9, 11, 2, 3).expect("parameter identity"),
        value: StyleParameterValue::Bool(true),
    };
    let commit = Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") };
    assert!(matches!(
        MutationBatch::new(Revision::new(0, 1), vec![operation.clone(), commit.clone()]),
        Err(ProtocolError::Revision(_))
    ));

    for revision in [Revision::new(0, 2), CURRENT_PROTOCOL_REVISION] {
        let batch = MutationBatch::new(revision, vec![operation.clone(), commit.clone()])
            .expect("compatible style parameter revision");
        assert_eq!(MutationBatch::decode(&batch.encode().expect("encode")).expect("decode"), batch);
    }

    let mut encoded = MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![operation, commit])
        .expect("current batch")
        .encode()
        .expect("current bytes");
    encoded[6..8].copy_from_slice(&1_u16.to_le_bytes());
    assert!(matches!(MutationBatch::decode(&encoded), Err(ProtocolError::Revision(_))));
}

#[test]
fn style_parameter_scanner_rejects_old_revision_before_payload_fields() {
    let mut bytes = vec![MUTATION_TAG_SET_STYLE_PARAMETER];
    bytes.extend_from_slice(&u64::MAX.to_le_bytes());
    let mut cursor = 0;
    assert!(matches!(
        scan_operation(&bytes, &mut cursor, crate::MAX_TEXT_BYTES, Revision::new(0, 1)),
        Err(ProtocolError::Revision(_))
    ));
    assert_eq!(cursor, 1);
}

#[test]
fn invalid_operation_combinations_are_rejected_before_batch_creation() {
    let node = handle(1, 1);
    let commit = Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") };
    for operation in [
        Mutation::Append { parent: node, child: node },
        Mutation::InsertBefore { parent: node, child: node, before: handle(2, 1) },
        Mutation::SetProperty { handle: node, name: text(""), value: PropertyValue::Bool(true) },
        Mutation::RemoveStyle { handle: node, name: text("") },
        Mutation::InsertText { handle: node, offset: 0, text: text("") },
        Mutation::DeleteText { handle: node, offset: 0, length: 0 },
    ] {
        let result = MutationBatch::new(CURRENT_PROTOCOL_REVISION, vec![operation, commit.clone()]);
        assert!(matches!(result, Err(ProtocolError::Codec(CodecError::InvalidOperation { .. }))));
    }
}

#[test]
fn complete_schema_obeys_aggregate_text_and_record_limits() {
    let node = handle(1, 1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetProperty {
                handle: node,
                name: text("name"),
                value: PropertyValue::Text(text("value")),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let limits = Limits::new(crate::MAX_BATCH_BYTES, 2, 1, 8, 1, 1, 1).expect("limits");
    assert!(matches!(batch.encode_with_limits(limits), Err(ProtocolError::Limit(_))));

    let too_many = (0..3)
        .map(|index| Mutation::Delete { handle: handle(index + 1, 1) })
        .chain(core::iter::once(Mutation::Commit {
            transaction: TransactionId::new(1).expect("transaction"),
        }))
        .collect();
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, too_many).expect("batch");
    let limits = Limits::new(crate::MAX_BATCH_BYTES, 2, 1, 8, 1, 1, 1).expect("limits");
    assert!(matches!(batch.encode_with_limits(limits), Err(ProtocolError::Limit(_))));
}

#[test]
fn malformed_batches_fail_closed() {
    assert_eq!(
        MutationBatch::decode(b"bad"),
        Err(CodecError::Truncated { offset: 0, needed: MUTATION_HEADER_BYTES, remaining: 3 }.into())
    );
    let mut bytes = vec![0; MUTATION_HEADER_BYTES];
    bytes[..4].copy_from_slice(&MUTATION_MAGIC);
    assert!(matches!(
        MutationBatch::decode(&bytes),
        Err(ProtocolError::Codec(CodecError::EmptyBatch))
    ));
    bytes[8..10].copy_from_slice(&1_u16.to_le_bytes());
    assert!(matches!(
        MutationBatch::decode(&bytes),
        Err(ProtocolError::Codec(CodecError::Truncated { .. }))
    ));
}

#[test]
fn future_and_major_revisions_are_rejected() {
    let mut bytes = vec![0; MUTATION_HEADER_BYTES];
    bytes[..4].copy_from_slice(&MUTATION_MAGIC);
    bytes[4..6].copy_from_slice(&0_u16.to_le_bytes());
    bytes[6..8].copy_from_slice(&(CURRENT_PROTOCOL_REVISION.minor() + 1).to_le_bytes());
    assert!(matches!(MutationBatch::decode(&bytes), Err(ProtocolError::Revision(_))));
    bytes[4..6].copy_from_slice(&1_u16.to_le_bytes());
    bytes[6..8].copy_from_slice(&0_u16.to_le_bytes());
    assert!(matches!(MutationBatch::decode(&bytes), Err(ProtocolError::Revision(_))));
}

#[test]
fn text_limit_is_checked_before_allocation() {
    let root = handle(1, 1);
    let operation =
        Mutation::CreateText { handle: handle(2, 1), parent: root, text: text("too-long") };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            operation,
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let limits = Limits::new(crate::MAX_BATCH_BYTES, MAX_RECORDS, 64, 2, 1, 1, 1).expect("limits");
    assert!(matches!(batch.encode_with_limits(limits), Err(ProtocolError::Limit(_))));
}

#[test]
fn mutation_codec_rejects_every_truncated_prefix() {
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(1, 1), text: text("updated") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("batch");
    let encoded = batch.encode().expect("encode");

    for end in 0..encoded.len() {
        assert!(MutationBatch::decode(&encoded[..end]).is_err(), "accepted prefix {end}");
    }
}

#[test]
fn mutation_codec_checks_little_endian_fields() {
    let encoded = MutationBatch::new(
        Revision::new(0, 1),
        vec![
            Mutation::CreateRoot { handle: handle(0x0102, 0x0304) },
            Mutation::Commit { transaction: TransactionId::new(0x0506).expect("transaction") },
        ],
    )
    .expect("batch")
    .encode()
    .expect("encode");

    assert_eq!(&encoded[4..10], &[0, 0, 1, 0, 2, 0]);
    assert_eq!(encoded[10], MUTATION_TAG_CREATE_ROOT);
    assert_eq!(&encoded[11..19], &1_u64.to_le_bytes());
    assert_eq!(&encoded[19..27], &0x0102_u64.to_le_bytes());
    assert_eq!(&encoded[27..35], &0x0304_u64.to_le_bytes());
    assert_eq!(encoded[35], MUTATION_TAG_COMMIT);
    assert_eq!(&encoded[36..44], &0x0506_u64.to_le_bytes());
    assert_eq!(MutationBatch::decode(&encoded).expect("decode").operations().len(), 2);
}

#[test]
fn mutation_codec_rejects_unknown_tags_property_kinds_and_lengths() {
    let mut unknown = vec![0; MUTATION_HEADER_BYTES + 1];
    unknown[..MUTATION_MAGIC.len()].copy_from_slice(&MUTATION_MAGIC);
    unknown[4..6].copy_from_slice(&0_u16.to_le_bytes());
    unknown[6..8].copy_from_slice(&1_u16.to_le_bytes());
    unknown[8..10].copy_from_slice(&1_u16.to_le_bytes());
    unknown[10] = 0xff;
    assert!(matches!(
        MutationBatch::decode(&unknown),
        Err(ProtocolError::Codec(CodecError::UnknownOperation { tag: 0xff }))
    ));

    let node = handle(1, 1);
    let mut property = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetProperty {
                handle: node,
                name: text("enabled"),
                value: PropertyValue::Bool(true),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch")
    .encode()
    .expect("encode");
    let property_kind = MUTATION_HEADER_BYTES + 1 + handle_size() + U32_BYTES + "enabled".len();
    property[property_kind] = 0xff;
    assert!(matches!(
        MutationBatch::decode(&property),
        Err(ProtocolError::Codec(CodecError::InvalidOperation { .. }))
    ));

    let mut text_batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateText { handle: node, parent: node, text: text("bounded") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch")
    .encode()
    .expect("encode");
    let text_length = MUTATION_HEADER_BYTES + 1 + 2 * handle_size();
    text_batch[text_length..text_length + U32_BYTES].copy_from_slice(&u32::MAX.to_le_bytes());
    assert!(matches!(
        MutationBatch::decode(&text_batch),
        Err(ProtocolError::Limit(crate::LimitError::Exceeded {
            kind: crate::LimitKind::TextBytes,
            ..
        }))
    ));
}

#[test]
fn borrowed_scan_bounds_charge_before_decoding_and_refuses_trailing_data() {
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1, 1) },
            Mutation::SetText { handle: handle(1, 1), text: text("ready") },
            Mutation::Commit { transaction: TransactionId::new(7).expect("transaction") },
        ],
    )
    .expect("valid batch");
    let mut bytes = batch.encode().expect("encode");
    let scan = MutationBatch::scan_with_limits(&bytes, Limits::default()).expect("scan");
    // Header + root handle + text handle/length/payload + commit transaction.
    assert_eq!(scan.legacy_queue_bytes(), 10 + 25 + 34 + 9 + 3 * core::mem::size_of::<Mutation>());
    assert_eq!(scan.decode().expect("decode admitted bytes"), batch);
    bytes.push(0);
    assert!(matches!(
        MutationBatch::scan_with_limits(&bytes, Limits::default()),
        Err(ProtocolError::Codec(CodecError::TrailingBytes { .. }))
    ));
    bytes.truncate(bytes.len() - 2);
    assert!(matches!(
        MutationBatch::scan_with_limits(&bytes, Limits::default()),
        Err(ProtocolError::Codec(CodecError::Truncated { .. }))
    ));
}
