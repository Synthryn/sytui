use sytui_protocol::{StyleGradientStop, StyleGradientValue, StylePaintColor, StyleShadowValue};

#[test]
fn gradients_preserve_single_duplicate_and_endpoint_stops() {
    let single = StyleGradientStop::new(0, StylePaintColor::TerminalDefault).unwrap();
    let gradient = StyleGradientValue::new(vec![single]).unwrap();
    assert_eq!(gradient.stops(), &[single]);
    let end = StyleGradientStop::new(10_000, StylePaintColor::Ansi256(255)).unwrap();
    let stops = vec![single, single, end];
    let gradient = StyleGradientValue::new(stops).unwrap();
    assert_eq!(gradient.stops(), &[single, single, end]);
    assert_eq!(gradient.stops()[2].color(), StylePaintColor::Ansi256(255));
}

#[test]
fn gradients_refuse_invalid_positions_order_and_storage() {
    let start = StyleGradientStop::new(0, StylePaintColor::Ansi16(15)).unwrap();
    let end = StyleGradientStop::new(10_000, StylePaintColor::TerminalDefault).unwrap();
    StyleGradientStop::new(10_001, StylePaintColor::TerminalDefault).unwrap_err();
    StyleGradientStop::new(0, StylePaintColor::Ansi16(16)).unwrap_err();
    StyleGradientValue::new(vec![]).unwrap_err();
    StyleGradientValue::new(vec![end, start]).unwrap_err();
    StyleGradientValue::new(vec![start; 257]).unwrap_err();
    let maximal = StyleGradientValue::new(vec![start; 256]).unwrap();
    assert_eq!(maximal.stops(), &[start; 256]);
    assert_eq!(maximal.owned_capacity_bytes(), 256 * core::mem::size_of::<StyleGradientStop>());
    let mut excess_capacity = Vec::with_capacity(257);
    excess_capacity.push(start);
    StyleGradientValue::new(excess_capacity).unwrap_err();
}

#[test]
fn shadows_preserve_signed_geometry_and_terminal_identity() {
    let shadow =
        StyleShadowValue::new(-32_768, 32_768, 32_768, 32_768, StylePaintColor::Ansi16(12))
            .unwrap();
    assert_eq!((shadow.offset_x(), shadow.offset_y()), (-32_768, 32_768));
    assert_eq!((shadow.blur_radius(), shadow.spread()), (32_768, 32_768));
    assert_eq!(shadow.color(), StylePaintColor::Ansi16(12));
    for (x, y, blur, spread) in
        [(-32_769, 0, 0, 0), (0, 32_769, 0, 0), (0, 0, 32_769, 0), (0, 0, 0, 32_769)]
    {
        StyleShadowValue::new(x, y, blur, spread, StylePaintColor::TerminalDefault).unwrap_err();
    }
    StyleShadowValue::new(0, 0, 0, 0, StylePaintColor::Ansi16(255)).unwrap_err();
    let transparent = StylePaintColor::Rgba { red: 0, green: 0, blue: 0, alpha: 0 };
    assert_ne!(
        StyleShadowValue::new(0, 0, 0, 0, transparent).unwrap(),
        StyleShadowValue::new(0, 0, 0, 0, StylePaintColor::TerminalDefault).unwrap()
    );
}

fn gradient_wire() -> Vec<u8> {
    let mut bytes = b"SYTM\0\0\x07\0\x02\0".to_vec();
    bytes.push(13);
    for _ in 0..3 {
        bytes.extend_from_slice(&1_u64.to_le_bytes());
    }
    bytes.extend_from_slice(&8_u32.to_le_bytes());
    bytes.extend_from_slice(b"gradient");
    bytes.extend_from_slice(&[4, 1, 2, 0, 0, 0, 1, 12, 0x10, 0x27, 2, 200]);
    bytes.push(7);
    bytes.extend_from_slice(&1_u64.to_le_bytes());
    bytes
}

#[test]
fn rich_mutation_vector_preserves_identity_and_separates_resident_charge() {
    use sytui_protocol::{Limits, Mutation, MutationBatch, PropertyValue};
    let bytes = gradient_wire();
    let scan = MutationBatch::scan_with_limits(&bytes, Limits::default()).unwrap();
    assert_eq!(scan.rich_queue_bytes(), 2 * core::mem::size_of::<StyleGradientStop>());
    assert_eq!(scan.legacy_queue_bytes(), 56 + 2 * core::mem::size_of::<Mutation>());
    let batch = scan.decode().unwrap();
    let Mutation::SetStyle { value: PropertyValue::Gradient(Some(gradient)), .. } =
        &batch.operations()[0]
    else {
        panic!("typed gradient");
    };
    assert_eq!(gradient.stops()[0].color(), StylePaintColor::Ansi16(12));
    assert_eq!(gradient.stops()[1].color(), StylePaintColor::Ansi256(200));
    assert_eq!(gradient.stops()[1].position(), 10_000);
    assert_eq!(batch.encode().unwrap(), bytes);
}

#[test]
fn rich_mutation_scan_rejects_old_revisions_invalid_stops_and_property_abuse() {
    use sytui_protocol::{Limits, MutationBatch};
    let original = gradient_wire();
    for (offset, replacement) in [
        (6, vec![5]),
        (10, vec![11]),
        (49, vec![1, 1]),
        (49, vec![0, 0]),
        (54, vec![16]),
        (55, vec![0, 0]),
    ] {
        let mut bytes = original.clone();
        // The descending case retains a valid first position above the last.
        if offset == 55 {
            bytes[51..53].copy_from_slice(&1_u16.to_le_bytes());
        }
        bytes[offset..offset + replacement.len()].copy_from_slice(&replacement);
        assert!(
            MutationBatch::scan_with_limits(&bytes, Limits::default()).is_err(),
            "offset {offset}"
        );
    }
    for end in 0..original.len() {
        MutationBatch::scan_with_limits(&original[..end], Limits::default()).unwrap_err();
    }
}

#[test]
fn rich_none_and_shadow_reject_older_revisions_and_round_trip() {
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch,
        NodeGeneration, NodeId, PropertyValue, Revision, SessionId, TransactionId,
    };
    let handle = HostHandle::new(
        SessionId::new(1).unwrap(),
        NodeId::new(1).unwrap(),
        NodeGeneration::new(1).unwrap(),
    );
    let shadow = StyleShadowValue::new(
        -1,
        2,
        3,
        4,
        StylePaintColor::Rgba { red: 1, green: 2, blue: 3, alpha: 4 },
    )
    .unwrap();
    for (name, value) in [
        ("gradient", PropertyValue::Gradient(None)),
        ("shadow", PropertyValue::Shadow(None)),
        ("shadow", PropertyValue::Shadow(Some(shadow))),
    ] {
        let operations = vec![
            Mutation::SetStyle {
                handle,
                name: BoundedText::try_from_str(name, 100).unwrap(),
                value,
            },
            Mutation::Commit { transaction: TransactionId::new(1).unwrap() },
        ];
        MutationBatch::new(Revision::new(0, 5), operations.clone()).unwrap_err();
        MutationBatch::new(Revision::new(0, 6), operations.clone()).unwrap_err();
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).unwrap();
        assert_eq!(MutationBatch::decode(&batch.encode().unwrap()).unwrap(), batch);
    }
}

#[test]
fn parameter_palette_tags_are_independent_identities_that_reject_older_revisions() {
    use sytui_protocol::{
        CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, Revision, StyleParameterId,
        StyleParameterSemanticColor, StyleParameterValue, TransactionId,
    };
    for (color, tag, index) in [
        (StyleParameterSemanticColor::Ansi16(12), 2, 12),
        (StyleParameterSemanticColor::Ansi256(200), 3, 200),
    ] {
        let operations = vec![
            Mutation::SetStyleParameter {
                parameter: StyleParameterId::new(1, 2, 0, 0).unwrap(),
                value: StyleParameterValue::SemanticColor(color),
            },
            Mutation::Commit { transaction: TransactionId::new(1).unwrap() },
        ];
        MutationBatch::new(Revision::new(0, 5), operations.clone()).unwrap_err();
        MutationBatch::new(Revision::new(0, 6), operations.clone()).unwrap_err();
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).unwrap();
        let mut bytes = batch.encode().unwrap();
        assert_eq!(&bytes[35..38], &[6, tag, index]);
        assert_eq!(MutationBatch::decode(&bytes).unwrap(), batch);
        bytes[6] = 5;
        MutationBatch::decode(&bytes).unwrap_err();
        if tag == 2 {
            bytes[6] = 7;
            bytes[37] = 16;
            MutationBatch::decode(&bytes).unwrap_err();
        }
    }
}
