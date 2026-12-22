use alloc::{vec, vec::Vec};

use crate::{
    BoundedText, ClipRect, LimitError, LimitKind, MUTATION_TAG_SET_CUSTOM_PAINT, Revision,
    ValueError, ValueKind,
};

use super::*;

const FILL: CustomPaintColor = CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 };

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_CUSTOM_PAINT_TEXT_BYTES).expect("text")
}

const fn point(x: i32, y: i32) -> CustomPaintPoint {
    CustomPaintPoint { x, y }
}

fn value() -> CustomPaintNodeValue {
    CustomPaintNodeValue::new(
        text("charts.sparkline"),
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(point(0, 1)),
                CustomPaintPathCommand::LineTo(point(3, 0)),
            ],
            fill: FILL,
        },
        ClipRect::new(0, 0, 4, 2),
        Some(ClipRect::new(0, 0, 4, 2)),
        ClipRect::new(0, 0, 4, 2),
        CustomPaintSemantics {
            role: CustomPaintSemanticRole::Graphic,
            label: text("sparkline"),
            value: None,
            description: None,
        },
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color: FILL })),
    )
    .expect("value")
}

#[test]
fn custom_value_round_trips_without_losing_fields() {
    let value = value();
    let mut bytes = Vec::new();
    encode_value(&mut bytes, &value).expect("encode");
    let mut cursor = 0;
    assert_eq!(decode_value(&bytes, &mut cursor, crate::MAX_TEXT_BYTES).expect("decode"), value);
    assert_eq!(cursor, bytes.len());
    let mut cursor = 0;
    assert_eq!(
        scan_value(&bytes, &mut cursor, crate::MAX_TEXT_BYTES).expect("scan"),
        value.text_bytes()
    );
    assert_eq!(cursor, bytes.len());
}

#[test]
fn malformed_shapes_and_identity_use_stable_invalid_operation_errors() {
    let invalid = Err(ProtocolError::Codec(CodecError::InvalidOperation {
        tag: MUTATION_TAG_SET_CUSTOM_PAINT,
    }));

    let mut missing_fallback = value();
    missing_fallback.fallback = None;
    assert_eq!(missing_fallback.validate(), invalid);

    let mut empty_path = value();
    empty_path.payload = CustomPaintPayload::Path { commands: Vec::new(), fill: FILL };
    assert_eq!(empty_path.validate(), invalid);

    let mut move_only = value();
    move_only.payload = CustomPaintPayload::Path {
        commands: vec![CustomPaintPathCommand::MoveTo(point(0, 0))],
        fill: FILL,
    };
    assert_eq!(move_only.validate(), invalid);

    let mut outside = value();
    outside.payload = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(point(0, 0)),
            CustomPaintPathCommand::LineTo(point(5, 0)),
        ],
        fill: FILL,
    };
    assert_eq!(outside.validate(), invalid);

    let mut forbidden_id = value();
    forbidden_id.id = text("charts+sparkline");
    assert_eq!(forbidden_id.validate(), invalid);
}

#[test]
fn invalid_coordinates_use_value_errors() {
    let mut bounds = value();
    bounds.bounds =
        ClipRect::new(i32::try_from(MAX_CUSTOM_PAINT_DIMENSION).expect("dimension") + 1, 0, 4, 2);
    assert_eq!(
        bounds.validate(),
        Err(ProtocolError::Value(ValueError::OutOfRange {
            kind: ValueKind::Coordinate,
            actual: i64::from(MAX_CUSTOM_PAINT_DIMENSION) + 1,
        }))
    );

    let mut outside = value();
    outside.payload = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(point(
                i32::try_from(MAX_CUSTOM_PAINT_DIMENSION).expect("dimension") + 1,
                0,
            )),
            CustomPaintPathCommand::LineTo(point(1, 0)),
        ],
        fill: FILL,
    };
    assert_eq!(
        outside.validate(),
        Err(ProtocolError::Value(ValueError::OutOfRange {
            kind: ValueKind::Coordinate,
            actual: i64::from(MAX_CUSTOM_PAINT_DIMENSION) + 1,
        }))
    );
}

#[test]
fn identity_and_path_count_limits_report_actual_values() {
    let mut oversized_id = value();
    let identity = "i".repeat(usize_from_u32(MAX_CUSTOM_PAINT_ID_BYTES).expect("id bound") + 1);
    oversized_id.id = text(&identity);
    assert_eq!(
        oversized_id.validate(),
        Err(ProtocolError::Limit(LimitError::Exceeded {
            kind: LimitKind::Bytes,
            actual: u64::from(MAX_CUSTOM_PAINT_ID_BYTES) + 1,
            maximum: u64::from(MAX_CUSTOM_PAINT_ID_BYTES),
        }))
    );

    let mut oversized_path = value();
    let commands = vec![
        CustomPaintPathCommand::MoveTo(point(0, 0));
        usize_from_u32(MAX_CUSTOM_PAINT_PATH_COMMANDS).expect("path bound") + 1
    ];
    oversized_path.payload = CustomPaintPayload::Path { commands, fill: FILL };
    assert_eq!(
        oversized_path.validate(),
        Err(ProtocolError::Limit(LimitError::Exceeded {
            kind: LimitKind::Records,
            actual: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS) + 1,
            maximum: u64::from(MAX_CUSTOM_PAINT_PATH_COMMANDS),
        }))
    );
}

#[test]
fn inexact_revisions_and_c1_controls_are_rejected() {
    let mut older = value();
    older.revision = Revision::new(0, 0);
    assert!(older.validate().is_err());

    let mut future = value();
    future.revision = Revision::new(0, 2);
    assert!(future.validate().is_err());

    let mut c1 = value();
    c1.semantics.label = text("sparkline\u{0085}");
    assert!(c1.validate().is_err());
}

#[test]
fn scan_rejects_malformed_nested_semantics_geometry_and_paths() {
    let mut original = Vec::new();
    encode_value(&mut original, &value()).expect("valid seed");
    // Fixed field offsets from the revision-0.1 path wire grammar.
    for (name, offset, replacement) in [
        ("role", 100, vec![255]),
        ("revision", 22, vec![2, 0]),
        ("identity", 4, vec![b'+']),
        ("line without cursor", 29, vec![1]),
        ("path outside bounds", 39, 5_i32.to_le_bytes().to_vec()),
        ("coordinate overflow", 30, 32_769_i32.to_le_bytes().to_vec()),
        ("clip coordinate", 68, 32_769_i32.to_le_bytes().to_vec()),
        ("insufficient damage", 92, 1_u32.to_le_bytes().to_vec()),
        ("semantic control", 105, vec![b'\n']),
    ] {
        let mut bytes = original.clone();
        bytes[offset..offset + replacement.len()].copy_from_slice(&replacement);
        assert!(decode_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES).is_err(), "owned {name}");
        assert!(scan_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES).is_err(), "borrowed {name}");
    }
    let mut no_fallback = original;
    no_fallback[116] = 0;
    no_fallback.truncate(117);
    decode_value(&no_fallback, &mut 0, crate::MAX_TEXT_BYTES).unwrap_err();
    scan_value(&no_fallback, &mut 0, crate::MAX_TEXT_BYTES).unwrap_err();
}

#[test]
fn borrowed_path_validation_preserves_curves_subpaths_and_control_bounds() {
    let mut candidate = value();
    candidate.payload = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(point(0, 0)),
            CustomPaintPathCommand::QuadTo { control: point(4, 2), to: point(1, 1) },
            CustomPaintPathCommand::Close,
            CustomPaintPathCommand::MoveTo(point(2, 1)),
            CustomPaintPathCommand::CubicTo {
                control_a: point(0, 2),
                control_b: point(4, 0),
                to: point(2, 1),
            },
        ],
        fill: FILL,
    };
    let mut bytes = Vec::new();
    encode_value(&mut bytes, &candidate).expect("valid curve and reopened subpath");
    let mut cursor = 0;
    scan_value(&bytes, &mut cursor, crate::MAX_TEXT_BYTES).expect("borrowed curves");
    assert_eq!(cursor, bytes.len());
    assert_eq!(
        decode_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES).expect("owned curves"),
        candidate
    );
    // The quadratic endpoint remains inside; only its control point is outside.
    bytes[39..43].copy_from_slice(&5_i32.to_le_bytes());
    scan_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES).unwrap_err();
    decode_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES).unwrap_err();
}

#[test]
fn empty_text_is_refused() {
    let empty = Err(ProtocolError::Value(ValueError::Empty { kind: ValueKind::Text }));

    let mut payload = value();
    payload.payload = CustomPaintPayload::Text { text: text("") };
    assert_eq!(payload.validate(), empty);

    let mut fallback = value();
    fallback.fallback = Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
        text: text(""),
        foreground: FILL,
        background: FILL,
    }));
    assert_eq!(fallback.validate(), empty);

    let mut label = value();
    label.semantics.label = text("");
    assert_eq!(label.validate(), empty);

    // The wire scan has its own check: blank the label inside an otherwise valid packet.
    let mut bytes = Vec::new();
    encode_value(&mut bytes, &value()).expect("encode");
    let needle = b"\x09\0\0\0sparkline";
    let start = bytes.windows(needle.len()).position(|window| window == needle).expect("label");
    bytes.splice(start..start + needle.len(), [0_u8; 4]);
    assert_eq!(
        scan_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES),
        Err(ProtocolError::Value(ValueError::Empty { kind: ValueKind::Text }))
    );
}
