use super::*;

#[test]
fn rgb_metadata_and_pixels_are_exact() {
    let payload = KittyTransferPayload::rgb(2, 1, [1, 2, 3, 4, 5, 6])
        .unwrap_or_else(|_| panic!("valid RGB payload"));
    assert_eq!(payload.format(), KittyFormat::Rgb);
    assert_eq!(payload.width(), 2);
    assert_eq!(payload.height(), 1);
    assert_eq!(payload.stride(), 6);
    assert_eq!(payload.bytes(), [1, 2, 3, 4, 5, 6]);
    assert_eq!(payload.encode_metadata(), Ok(b"\x1b_Ga=t,f=24,t=d,s=2,v=1\x1b\\".to_vec()));
    let command = payload.command().and_then(|command| command.with_payload(b"AAAA"));
    assert_eq!(
        command.and_then(|command| command.encode()),
        Ok(b"\x1b_Ga=t,f=24,t=d,s=2,v=1;AAAA\x1b\\".to_vec())
    );
}

#[test]
fn rgba_padding_is_removed_before_ownership() {
    let payload = KittyTransferPayload::rgba_with_stride(
        1,
        2,
        8,
        [1, 2, 3, 4, 9, 9, 9, 9, 5, 6, 7, 8, 0, 0, 0, 0],
    )
    .unwrap_or_else(|_| panic!("valid strided RGBA payload"));
    assert_eq!(payload.bytes(), [1, 2, 3, 4, 5, 6, 7, 8]);
    assert_eq!(payload.len(), 8);
    assert_eq!(payload.stride(), 4);
    assert_eq!(payload.encode_metadata(), Ok(b"\x1b_Ga=t,f=32,t=d,s=1,v=2\x1b\\".to_vec()));
}

#[test]
fn malformed_rows_fail_before_copying() {
    assert_eq!(
        KittyTransferPayload::rgb_with_stride(2, 1, 5, [0; 6]),
        Err(KittyPayloadError::StrideTooSmall { required: 6, actual: 5 })
    );
    assert_eq!(
        KittyTransferPayload::rgb_with_stride(2, 2, 8, [0; 15]),
        Err(KittyPayloadError::PayloadLengthMismatch { expected: 16, actual: 15 })
    );
}

#[test]
fn hostile_dimensions_and_payloads_are_bounded() {
    assert!(matches!(
        KittyTransferPayload::rgba(u32::MAX, u32::MAX, []),
        Err(KittyPayloadError::DimensionLimitExceeded { .. })
    ));
    assert!(matches!(
        KittyTransferPayload::rgba(4_096, 4_096, []),
        Err(KittyPayloadError::PayloadLimitExceeded { .. })
    ));
}

#[test]
fn admission_requires_format_evidence() {
    let payload =
        KittyTransferPayload::rgb(1, 1, [1, 2, 3]).unwrap_or_else(|_| panic!("valid payload"));
    assert!(payload.clone().admit(&GraphicsCapabilityProfile::unknown(0)).is_err());
    assert!(payload.admit(&GraphicsCapabilityProfile::partial(0)).is_ok());
}

#[test]
fn zlib_selection_is_beneficial_and_round_trips_exactly() {
    let original = vec![0; 64 * 64 * 4];
    let payload = KittyTransferPayload::rgba(64, 64, &original)
        .unwrap_or_else(|_| panic!("valid RGBA payload"));
    let compressed = payload
        .choose_compression(&GraphicsCapabilityProfile::partial(0))
        .unwrap_or_else(|_| panic!("compression selection"));
    assert_eq!(compressed.compression(), GraphicsCompression::Zlib);
    assert!(compressed.len() < payload.len());
    assert_eq!(compressed.decompress(), Ok(original));
    assert!(compressed.fields().contains(&KittyField::Compression(GraphicsCompression::Zlib)));
    assert!(compressed.clone().admit(&GraphicsCapabilityProfile::partial(0)).is_ok());
    let mut no_zlib = GraphicsCapabilityProfile::partial(0);
    no_zlib.zlib = crate::CapabilityEvidenceRecord::unknown(0);
    assert_eq!(
        compressed.admit(&no_zlib),
        Err(KittyPayloadError::CompressionUnavailable { compression: GraphicsCompression::Zlib })
    );
}

#[test]
fn zlib_selection_downgrades_when_not_beneficial() {
    let source = (0..=u8::MAX).cycle().take(192).collect::<Vec<_>>();
    let raw =
        KittyTransferPayload::rgb(64, 1, &source).unwrap_or_else(|_| panic!("valid RGB payload"));
    let selected = raw
        .choose_compression(&GraphicsCapabilityProfile::partial(0))
        .unwrap_or_else(|_| panic!("compression selection"));
    assert_eq!(selected.compression(), GraphicsCompression::None);
    assert_eq!(selected.bytes(), raw.bytes());
}

#[test]
fn malformed_zlib_is_rejected_before_unbounded_inflate() {
    let payload = KittyTransferPayload {
        metadata: KittyPayloadMetadata {
            format: KittyFormat::Rgb,
            width: 2,
            height: 1,
            stride: 6,
            payload_bytes: 3,
            compression: GraphicsCompression::Zlib,
        },
        bytes: vec![0xff, 0xff, 0xff],
    };
    assert_eq!(payload.decompress(), Err(KittyPayloadError::CompressionMalformed));
}
