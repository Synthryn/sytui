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
        KittyField::Format(KittyFormat::Rgba),
    ];
    let encode = |fields: Vec<KittyField>| {
        KittyCommand::new(KittyAction::Put)
            .with_fields(fields)
            .expect("valid fields")
            .encode()
            .expect("encode")
    };
    let first = encode(fields.to_vec());
    let second = encode(fields.into_iter().rev().collect());
    assert_eq!(first, second);
    assert_eq!(first, b"\x1b_Ga=p,q=1,f=32,i=7,c=4,r=3\x1b\\");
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
    KittyQueryId::new(0).unwrap_err();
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
fn compression_and_quiet_have_canonical_wire_fields() {
    let command = KittyCommand::new(KittyAction::Transmit)
        .with_field(KittyField::Format(KittyFormat::Rgb))
        .with_field(KittyField::Compression(GraphicsCompression::Zlib))
        .with_field(KittyField::Quiet(KittyReplyPolicy::Query.quiet()));
    assert_eq!(command.encode(), Ok(b"\x1b_Ga=t,q=1,f=24,o=z\x1b\\".to_vec()));
    assert_eq!(KittyQuiet::from_wire(0), Some(KittyQuiet::None));
    assert_eq!(KittyQuiet::from_wire(1), Some(KittyQuiet::SuppressSuccess));
    assert!(!KittyQuiet::None.suppresses_success());
    assert!(!KittyQuiet::None.suppresses_failures());
    assert!(KittyQuiet::SuppressSuccess.suppresses_success());
    assert!(!KittyQuiet::SuppressSuccess.suppresses_failures());
    assert_eq!(KittyReplyPolicy::Quiet.quiet(), KittyQuiet::SuppressFailure);
    assert_eq!(KittyQuiet::from_wire(2), Some(KittyQuiet::SuppressFailure));
    assert!(KittyQuiet::SuppressFailure.suppresses_success());
    assert!(KittyQuiet::SuppressFailure.suppresses_failures());
}

#[test]
fn unknown_compression_is_rejected_at_the_command_boundary() {
    let command = KittyCommand::new(KittyAction::Transmit)
        .with_field(KittyField::Compression(GraphicsCompression::Unknown));
    assert_eq!(command.encode(), Err(KittyCommandError::InvalidCompression));
}

#[test]
fn virtual_placement_is_encoded_after_the_cell_box() {
    let command = KittyCommand::new(KittyAction::Put)
        .with_field(KittyField::VirtualPlacement)
        .with_field(KittyField::ImageId(id(7)))
        .with_field(KittyField::Columns(2))
        .with_field(KittyField::Rows(3));
    assert_eq!(command.encode(), Ok(b"\x1b_Ga=p,i=7,c=2,r=3,U=1\x1b\\".to_vec()));
}
