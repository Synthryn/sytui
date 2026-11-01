use alloc::{vec, vec::Vec};

use crate::{
    BoundedText, ClipRect, LimitError, LimitKind, MUTATION_TAG_SET_CUSTOM_PAINT, Revision,
    ValueError, ValueKind,
};

use super::*;

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_CUSTOM_PAINT_TEXT_BYTES).expect("text")
}

fn value() -> CustomPaintNodeValue {
    CustomPaintNodeValue::new(
        text("charts.sparkline"),
        CURRENT_CUSTOM_PAINT_REVISION,
        CustomPaintPayload::Path {
            commands: vec![
                CustomPaintPathCommand::MoveTo(CustomPaintPoint { x: 0, y: 1 }),
                CustomPaintPathCommand::LineTo(CustomPaintPoint { x: 3, y: 0 }),
            ],
            fill: CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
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
        Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid {
            color: CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
        })),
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
fn missing_fallback_and_out_of_bounds_path_are_rejected() {
    let mut missing = value();
    missing.fallback = None;
    assert!(missing.validate().is_err());
    let mut outside = value();
    outside.payload = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(CustomPaintPoint { x: 0, y: 0 }),
            CustomPaintPathCommand::LineTo(CustomPaintPoint { x: 5, y: 0 }),
        ],
        fill: CustomPaintColor { red: 1, green: 2, blue: 3, alpha: 255 },
    };
    assert!(outside.validate().is_err());
}

#[test]
fn malformed_shapes_and_identity_use_stable_invalid_operation_errors() {
    let mut empty_path = value();
    empty_path.payload =
        CustomPaintPayload::Path { commands: Vec::new(), fill: CustomPaintColor::rgb(1, 2, 3) };
    assert_eq!(
        empty_path.validate(),
        Err(ProtocolError::Codec(CodecError::InvalidOperation {
            tag: MUTATION_TAG_SET_CUSTOM_PAINT,
        }))
    );

    let mut move_only = value();
    move_only.payload = CustomPaintPayload::Path {
        commands: vec![CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(0, 0))],
        fill: CustomPaintColor::rgb(1, 2, 3),
    };
    assert_eq!(
        move_only.validate(),
        Err(ProtocolError::Codec(CodecError::InvalidOperation {
            tag: MUTATION_TAG_SET_CUSTOM_PAINT,
        }))
    );

    let mut outside = value();
    outside.payload = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(0, 0)),
            CustomPaintPathCommand::LineTo(CustomPaintPoint::new(5, 0)),
        ],
        fill: CustomPaintColor::rgb(1, 2, 3),
    };
    assert_eq!(
        outside.validate(),
        Err(ProtocolError::Codec(CodecError::InvalidOperation {
            tag: MUTATION_TAG_SET_CUSTOM_PAINT,
        }))
    );

    let mut forbidden_id = value();
    forbidden_id.id = text("charts+sparkline");
    assert_eq!(
        forbidden_id.validate(),
        Err(ProtocolError::Codec(CodecError::InvalidOperation {
            tag: MUTATION_TAG_SET_CUSTOM_PAINT,
        }))
    );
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

    let mut point = value();
    point.payload = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(
                i32::try_from(MAX_CUSTOM_PAINT_DIMENSION).expect("dimension") + 1,
                0,
            )),
            CustomPaintPathCommand::LineTo(CustomPaintPoint::new(1, 0)),
        ],
        fill: CustomPaintColor::rgb(1, 2, 3),
    };
    assert_eq!(
        point.validate(),
        Err(ProtocolError::Value(ValueError::OutOfRange {
            kind: ValueKind::Coordinate,
            actual: i64::from(MAX_CUSTOM_PAINT_DIMENSION) + 1,
        }))
    );
}

#[test]
fn genuine_identity_and_path_count_limits_report_actual_values() {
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
        CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(0, 0));
        usize_from_u32(MAX_CUSTOM_PAINT_PATH_COMMANDS).expect("path bound") + 1
    ];
    oversized_path.payload =
        CustomPaintPayload::Path { commands, fill: CustomPaintColor::rgb(1, 2, 3) };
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
fn identity_controls_and_compatible_revisions_match_the_engine_contract() {
    let mut older = value();
    older.revision = Revision::new(0, 0);
    assert!(older.validate().is_ok());

    let mut future = value();
    future.revision = Revision::new(0, 2);
    assert!(future.validate().is_err());

    let mut forbidden = value();
    forbidden.id = text("charts+sparkline");
    assert!(forbidden.validate().is_err());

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
    assert!(decode_value(&no_fallback, &mut 0, crate::MAX_TEXT_BYTES).is_err());
    assert!(scan_value(&no_fallback, &mut 0, crate::MAX_TEXT_BYTES).is_err());
}

#[test]
fn borrowed_path_validation_preserves_curves_subpaths_and_control_bounds() {
    let mut candidate = value();
    candidate.payload = CustomPaintPayload::Path {
        commands: vec![
            CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(0, 0)),
            CustomPaintPathCommand::QuadTo {
                control: CustomPaintPoint::new(4, 2),
                to: CustomPaintPoint::new(1, 1),
            },
            CustomPaintPathCommand::Close,
            CustomPaintPathCommand::MoveTo(CustomPaintPoint::new(2, 1)),
            CustomPaintPathCommand::CubicTo {
                control_a: CustomPaintPoint::new(0, 2),
                control_b: CustomPaintPoint::new(4, 0),
                to: CustomPaintPoint::new(2, 1),
            },
        ],
        fill: CustomPaintColor::rgb(1, 2, 3),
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
    assert!(scan_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES).is_err());
    assert!(decode_value(&bytes, &mut 0, crate::MAX_TEXT_BYTES).is_err());
}
