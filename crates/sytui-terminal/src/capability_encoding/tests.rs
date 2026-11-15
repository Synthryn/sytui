use super::*;

const SOURCE: CapabilityEvidenceSource = CapabilityEvidenceSource::ProbeReply;
const CONFIDENCE: CapabilityConfidence = CapabilityConfidence::Confirmed;

#[test]
fn supported_fixture_admits_each_encoding_and_zlib_independently() {
    let profile = GraphicsCapabilityProfile::supported(3);
    for encoding in [GraphicsEncoding::RawRgb, GraphicsEncoding::RawRgba] {
        let payload_bytes = encoding.bytes_per_pixel().unwrap_or(1);
        assert!(
            GraphicsPayloadDeclaration::new(
                encoding,
                GraphicsCompression::None,
                1,
                1,
                payload_bytes,
            )
            .is_ok_and(|payload| payload.admit(&profile).is_ok())
        );
    }
    assert!(
        GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            GraphicsCompression::Zlib,
            1,
            1,
            2,
        )
        .is_ok_and(|payload| payload.admit(&profile).is_ok())
    );
}

#[test]
fn contradictory_equal_strength_observations_resolve_to_unknown() {
    let mut profile = GraphicsCapabilityProfile::unknown(3);
    assert!(
        profile
            .observe_encoding(
                GraphicsEncoding::RawRgb,
                CapabilityEvidence::Supported,
                SOURCE,
                CONFIDENCE
            )
            .is_ok_and(CapabilityEvidenceRecord::enables)
    );
    let contradictory = profile.observe_encoding(
        GraphicsEncoding::RawRgb,
        CapabilityEvidence::Unsupported,
        SOURCE,
        CONFIDENCE,
    );
    assert_eq!(contradictory.map(|record| record.state), Ok(CapabilityEvidence::Unknown));
    assert!(!profile.supports_encoding(GraphicsEncoding::RawRgb));
}

#[test]
fn malformed_dimensions_payload_and_combinations_fail_closed() {
    assert!(matches!(
        GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            GraphicsCompression::None,
            0,
            1,
            0
        ),
        Err(GraphicsPayloadError::ZeroDimension { axis: DimensionAxis::Width })
    ));
    assert!(matches!(
        GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            GraphicsCompression::None,
            1,
            1,
            MAX_GRAPHICS_PAYLOAD_BYTES + 1,
        ),
        Err(GraphicsPayloadError::PayloadLimitExceeded { .. })
    ));
    assert!(matches!(
        GraphicsPayloadDeclaration::new(
            GraphicsEncoding::Unknown,
            GraphicsCompression::None,
            1,
            1,
            1
        ),
        Err(GraphicsPayloadError::UnknownEncoding)
    ));

    let malformed = GraphicsPayloadDeclaration {
        encoding: GraphicsEncoding::RawRgb,
        compression: GraphicsCompression::None,
        dimensions: GraphicsDimensions { width: 0, height: 1 },
        payload_bytes: 3,
    };
    assert!(matches!(
        malformed.admit(&GraphicsCapabilityProfile::supported(3)),
        Err(GraphicsPayloadError::ZeroDimension { axis: DimensionAxis::Width })
    ));
}

#[test]
fn raw_payload_must_match_dimensions_unless_compressed() {
    assert!(matches!(
        GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            GraphicsCompression::None,
            2,
            1,
            3
        ),
        Err(GraphicsPayloadError::RawPayloadMismatch { expected: 6, actual: 3 })
    ));
    assert!(
        GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            GraphicsCompression::Zlib,
            2,
            1,
            1,
        )
        .is_ok()
    );
    assert!(matches!(
        GraphicsPayloadDeclaration::new(
            GraphicsEncoding::RawRgb,
            GraphicsCompression::Zlib,
            2,
            1,
            6,
        ),
        Err(GraphicsPayloadError::CompressionNotBeneficial { .. })
    ));
}

#[test]
fn stale_and_unknown_evidence_never_enables_a_method() {
    let mut profile = GraphicsCapabilityProfile::unknown(3);
    let stale =
        CapabilityEvidenceRecord::new(CapabilityEvidence::Supported, SOURCE, CONFIDENCE, 2, 1);
    assert!(matches!(
        profile.merge_encoding(GraphicsEncoding::RawRgb, stale),
        Err(GraphicsCapabilityError::StaleEvidence { expected: 3, actual: 2 })
    ));
    assert!(!profile.supports_encoding(GraphicsEncoding::RawRgb));
    assert!(!profile.supports_encoding(GraphicsEncoding::Unknown));
    assert!(!profile.supports_compression(GraphicsCompression::Unknown));
}
