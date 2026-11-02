use super::*;

fn id(value: u32) -> KittyQueryId {
    KittyQueryId::new(value).unwrap_or_default()
}

#[test]
fn query_vector_has_canonical_fields_and_terminator() {
    let command = KittyCommand::new(KittyAction::Query)
        .with_field(KittyField::Format(KittyFormat::Rgb))
        .with_field(KittyField::Height(1))
        .with_field(KittyField::ImageId(id(31)))
        .with_field(KittyField::Transmission(KittyTransmission::Direct))
        .with_field(KittyField::Width(1))
        .with_payload(b"AAAA")
        .unwrap_or_default();
    assert_eq!(command.encode(), Ok(b"\x1b_Ga=q,f=24,t=d,s=1,v=1,i=31;AAAA\x1b\\".to_vec()));
}

#[test]
fn field_order_is_independent_of_insertion_order() {
    let fields = [
        KittyField::ImageId(id(7)),
        KittyField::Rows(3),
        KittyField::Quiet(KittyQuiet::SuppressSuccess),
        KittyField::Columns(4),
        KittyField::Format(KittyFormat::Png),
    ];
    let first = KittyCommand::from_parts(KittyAction::Put, fields.to_vec(), Vec::new())
        .unwrap_or_default()
        .encode()
        .unwrap_or_default();
    let second = KittyCommand::from_parts(KittyAction::Put, fields.into_iter().rev(), Vec::new())
        .unwrap_or_default()
        .encode()
        .unwrap_or_default();
    assert_eq!(first, second);
    assert_eq!(first, b"\x1b_Ga=p,q=1,f=100,i=7,c=4,r=3\x1b\\");
}

#[test]
fn delete_vector_omits_payload_separator() {
    let command = KittyCommand::new(KittyAction::Delete)
        .with_field(KittyField::Delete(KittyDeleteTarget::Image))
        .with_field(KittyField::ImageId(id(9)))
        .with_field(KittyField::PlacementId(id(2)));
    assert_eq!(command.encode(), Ok(b"\x1b_Ga=d,i=9,p=2,d=i\x1b\\".to_vec()));
}

#[test]
fn custom_fields_cannot_spell_removed_protocol_features() {
    // File media, file offsets, virtual and relative placements, and broad
    // delete selectors are not part of SyTUI's Kitty vocabulary.
    for (key, value) in [
        (b't', "f"),
        (b't', "t"),
        (b't', "s"),
        (b'S', "4"),
        (b'O', "4"),
        (b'U', "1"),
        (b'P', "2"),
        (b'Q', "2"),
        (b'H', "1"),
        (b'V', "1"),
        (b'd', "a"),
        (b'd', "p"),
        (b'd', "z"),
    ] {
        let command = KittyCommand::new(KittyAction::Delete)
            .with_field(KittyField::custom(key, value.as_bytes()));
        assert_eq!(
            command.encode(),
            Err(KittyCommandError::InvalidField { key }),
            "{} = {value}",
            char::from(key)
        );
    }
}

#[test]
fn invalid_input_is_atomic() {
    let command = KittyCommand::new(KittyAction::Transmit)
        .with_field(KittyField::ImageId(id(1)))
        .with_field(KittyField::Width(0));
    let mut destination = b"prefix".to_vec();
    assert!(matches!(
        command.write_to(&mut destination),
        Err(KittyCommandError::ZeroInteger { key: b's' })
    ));
    assert_eq!(destination, b"prefix");
}

#[test]
fn integer_and_id_bounds_fail_before_encoding() {
    let overflow = KittyCommand::new(KittyAction::Put)
        .with_field(KittyField::Columns(u64::from(u32::MAX) + 1));
    assert!(matches!(overflow.encode(), Err(KittyCommandError::IntegerOverflow { key: b'c', .. })));
    assert!(KittyQueryId::new(0).is_err());
}

#[test]
fn envelope_and_payload_bounds_are_checked() {
    let payload = vec![b'x'; MAX_KITTY_PAYLOAD_BYTES + 1];
    let result = KittyCommand::new(KittyAction::Transmit).with_payload(payload);
    assert!(matches!(result, Err(KittyCommandError::PayloadTooLarge { .. })));
}

struct EndlessFields {
    yielded: usize,
}

impl Iterator for EndlessFields {
    type Item = KittyField;

    fn next(&mut self) -> Option<Self::Item> {
        assert!(self.yielded <= MAX_KITTY_COMMAND_FIELDS);
        self.yielded += 1;
        Some(KittyField::Width(1))
    }
}

#[test]
fn field_iterators_stop_at_the_bound() {
    let result = KittyCommand::from_parts(KittyAction::Transmit, EndlessFields { yielded: 0 }, b"");
    assert!(matches!(
        result,
        Err(KittyCommandError::TooManyFields {
            fields,
            maximum: MAX_KITTY_COMMAND_FIELDS,
        }) if fields == MAX_KITTY_COMMAND_FIELDS + 1
    ));

    let result = KittyCommand::new(KittyAction::Transmit).with_fields(EndlessFields { yielded: 0 });
    assert!(matches!(
        result,
        Err(KittyCommandError::TooManyFields {
            fields,
            maximum: MAX_KITTY_COMMAND_FIELDS,
        }) if fields == MAX_KITTY_COMMAND_FIELDS + 1
    ));
}

#[test]
fn oversized_payload_is_rejected_before_copying() {
    let payload = vec![b'x'; MAX_KITTY_PAYLOAD_BYTES + 1];
    let result = KittyCommand::new(KittyAction::Transmit).with_payload(&payload);
    assert!(matches!(result, Err(KittyCommandError::PayloadTooLarge { .. })));
}

#[test]
fn declaration_maps_only_supported_uncompressed_formats() {
    let declaration = GraphicsPayloadDeclaration::new(
        GraphicsEncoding::RawRgb,
        crate::GraphicsCompression::None,
        2,
        1,
        6,
    )
    .unwrap_or(GraphicsPayloadDeclaration {
        encoding: GraphicsEncoding::RawRgb,
        compression: crate::GraphicsCompression::None,
        dimensions: crate::GraphicsDimensions { width: 2, height: 1 },
        payload_bytes: 6,
    });
    let command = KittyCommand::new(KittyAction::Transmit)
        .with_payload_declaration(declaration)
        .unwrap_or_default();
    assert_eq!(command.encode(), Ok(b"\x1b_Ga=t,f=24,s=2,v=1\x1b\\".to_vec()));
}

#[test]
fn declaration_emits_zlib_only_for_raw_payloads() {
    let declaration = GraphicsPayloadDeclaration::new(
        GraphicsEncoding::RawRgb,
        GraphicsCompression::Zlib,
        2,
        1,
        5,
    )
    .expect("valid compressed declaration");
    let command = KittyCommand::new(KittyAction::Transmit)
        .with_payload_declaration(declaration)
        .expect("declaration fields");
    assert_eq!(command.encode(), Ok(b"\x1b_Ga=t,f=24,o=z,s=2,v=1\x1b\\".to_vec()));

    assert!(
        GraphicsPayloadDeclaration::new(GraphicsEncoding::Png, GraphicsCompression::Zlib, 1, 1, 5,)
            .is_err()
    );
}

#[test]
fn custom_unknown_and_non_printable_fields_fail_closed() {
    let unknown =
        KittyCommand::new(KittyAction::Put).with_field(KittyField::custom(b'!', b"1".to_vec()));
    assert!(matches!(unknown.encode(), Err(KittyCommandError::InvalidField { key: b'!' })));
    let control = KittyCommand::new(KittyAction::Put).with_field(KittyField::custom(b'x', vec![0]));
    assert!(matches!(control.encode(), Err(KittyCommandError::InvalidField { key: b'x' })));
}

#[test]
fn compression_and_reply_policy_have_canonical_wire_fields() {
    let command = KittyCommand::new(KittyAction::Transmit)
        .with_format(KittyFormat::Rgb)
        .with_compression(GraphicsCompression::Zlib)
        .expect("zlib field")
        .with_reply_policy(KittyReplyPolicy::Query);
    assert_eq!(command.encode(), Ok(b"\x1b_Ga=t,q=1,f=24,o=z\x1b\\".to_vec()));
    assert!(KittyReplyPolicy::Query.preserves_errors());
    assert!(!KittyReplyPolicy::Quiet.preserves_errors());
    assert_eq!(KittyQuiet::from_wire(0), Some(KittyQuiet::None));
    assert_eq!(KittyQuiet::from_wire(1), Some(KittyQuiet::SuppressSuccess));
    assert!(!KittyQuiet::None.suppresses_success());
    assert!(!KittyQuiet::None.suppresses_failures());
    assert!(KittyQuiet::SuppressSuccess.suppresses_success());
    assert!(!KittyQuiet::SuppressSuccess.suppresses_failures());
    assert_eq!(KittyReplyPolicy::Quiet.quiet(), KittyQuiet::SuppressFailure);
    assert_eq!(KittyQuiet::SILENT, KittyQuiet::SuppressFailure);
    assert_eq!(KittyQuiet::from_wire(2), Some(KittyQuiet::SuppressFailure));
    assert!(KittyQuiet::SuppressFailure.suppresses_success());
    assert!(KittyQuiet::SuppressFailure.suppresses_failures());
}

#[test]
fn png_compression_is_rejected_at_the_command_boundary() {
    let command = KittyCommand::new(KittyAction::Transmit)
        .with_format(KittyFormat::Png)
        .with_compression(GraphicsCompression::Zlib)
        .expect("zlib field");
    assert_eq!(command.encode(), Err(KittyCommandError::InvalidCompression));
    assert_eq!(
        KittyCommand::new(KittyAction::Transmit).with_compression(GraphicsCompression::Unknown),
        Err(KittyCommandError::InvalidCompression)
    );
}

#[test]
fn custom_format_and_compression_fields_cannot_bypass_png_policy() {
    let cases = [
        KittyCommand::new(KittyAction::Transmit)
            .with_field(KittyField::Format(KittyFormat::Png))
            .with_field(KittyField::custom(b'o', b"z".to_vec())),
        KittyCommand::new(KittyAction::Transmit)
            .with_field(KittyField::custom(b'f', b"100".to_vec()))
            .with_field(KittyField::Compression(GraphicsCompression::Zlib)),
        KittyCommand::new(KittyAction::Transmit)
            .with_field(KittyField::custom(b'f', b"100".to_vec()))
            .with_field(KittyField::custom(b'o', b"z".to_vec())),
        KittyCommand::new(KittyAction::Transmit)
            .with_field(KittyField::Format(KittyFormat::Rgb))
            .with_field(KittyField::custom(b'o', b"z".to_vec())),
    ];
    for command in cases {
        assert!(matches!(
            command.encode(),
            Err(KittyCommandError::InvalidField { key: b'f' | b'o' })
        ));
    }
}
