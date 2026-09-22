#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::{FakeTerminalIo, FakeTerminalPlatform};
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceSource, GraphicsResourceId,
        GraphicsResourceInput, GraphicsResourceKind, ProbeGeneration,
        TransferCapabilityObservation, TransferLimits, TransferReplyExpectation,
    };

    fn evidence(generation: u64) -> CapabilityEvidenceRecord {
        CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
            generation,
            1,
        )
    }

    fn backend(generation: u64) -> Iterm2MediaBackend {
        let evidence = evidence(generation);
        let mut profile = GraphicsCapabilityProfile::unknown(generation);
        profile
            .merge_encoding(GraphicsEncoding::Iterm2Image, evidence)
            .unwrap_or_else(|_| panic!("iTerm2 evidence"));
        let route = crate::TransferRouteEvidence::new(TransferRoute::Local, evidence);
        let transfer = TransferCapabilities::from_observations(
            route,
            &[TransferCapabilityObservation::new(
                TransferMedia::Direct,
                evidence,
                TransferReplyExpectation::None,
                TransferLimits::default_for(TransferMedia::Direct),
            )],
        );
        Iterm2MediaBackend::from_capabilities(profile, transfer)
    }

    fn tiny_png() -> &'static [u8] {
        &[
            0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x04, 0x00, 0x00,
            0x00, 0xb5, 0x1c, 0x0c, 0x02, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78,
            0xda, 0x63, 0x64, 0xf8, 0x0f, 0x00, 0x01, 0x05, 0x01, 0x01, 0x27, 0x18, 0xe3, 0x66,
            0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
        ]
    }

    fn png_chunk(kind: [u8; 4], data: &[u8]) -> Vec<u8> {
        let mut chunk = Vec::with_capacity(data.len().saturating_add(12));
        let length = u32::try_from(data.len()).unwrap_or(u32::MAX);
        chunk.extend_from_slice(&length.to_be_bytes());
        chunk.extend_from_slice(&kind);
        chunk.extend_from_slice(data);
        chunk.extend_from_slice(&crc32(&kind, data).to_be_bytes());
        chunk
    }

    fn synthetic_png(width: u32, height: u32, metadata_bytes: usize) -> Vec<u8> {
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut header = [0_u8; 13];
        header[..4].copy_from_slice(&width.to_be_bytes());
        header[4..8].copy_from_slice(&height.to_be_bytes());
        header[8] = 8;
        header[9] = 6;
        png.extend_from_slice(&png_chunk(*b"IHDR", &header));
        if metadata_bytes > 0 {
            png.extend_from_slice(&png_chunk(*b"tEXt", &vec![b'x'; metadata_bytes]));
        }
        png.extend_from_slice(&png_chunk(*b"IDAT", b"\x78\x9c"));
        png.extend_from_slice(&png_chunk(*b"IEND", &[]));
        png
    }

    fn resource(
        payload: &[u8],
        width: u32,
        height: u32,
    ) -> (GraphicsResourceLedger, GraphicsResourceKey) {
        let mut ledger = GraphicsResourceLedger::new();
        let id = GraphicsResourceId::new(1).unwrap_or_else(|_| panic!("resource id"));
        let key = ledger
            .insert(GraphicsResourceInput::new(
                id,
                GraphicsResourceKind::Media,
                GraphicsEncoding::Png,
                width,
                height,
                payload,
            ))
            .unwrap_or_else(|_| panic!("resource insert"));
        (ledger, key)
    }

    #[test]
    fn exact_profile_vector_is_complete_and_bel_terminated() {
        let (ledger, key) = resource(tiny_png(), 1, 1);
        let frame = backend(7)
            .encode_resource(&ledger, key, 12, 4, "fixture.png")
            .unwrap_or_else(|_| panic!("valid frame"));
        assert_eq!(
            frame.as_bytes(),
            b"\x1b]1337;File=name=Zml4dHVyZS5wbmc=;width=12px;height=4px;preserveAspectRatio=0;inline=1:iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=\x07"
        );
    }

    #[test]
    fn missing_evidence_selects_deterministic_cell_fallback() {
        let (ledger, key) = resource(tiny_png(), 1, 1);
        let fallback = Iterm2CellFallback::new("[image unavailable]", 2, 3)
            .unwrap_or_else(|_| panic!("valid fallback"));
        let transfer = backend(7).transfer().unwrap_or_else(|| panic!("transfer witness"));
        let rendered = Iterm2MediaBackend::new(GraphicsCapabilityProfile::unknown(7), transfer)
            .render_resource(&ledger, key, 1, 1, "", fallback.clone())
            .unwrap_or_else(|_| panic!("fallback render"));
        assert_eq!(rendered, Iterm2MediaRender::Cell(fallback));
    }

    #[test]
    fn hostile_png_metadata_and_decoded_bounds_fail_closed() {
        let (ledger, key) = resource(&synthetic_png(4_096, 4_096, 0), 4_096, 4_096);
        assert!(matches!(
            backend(7).encode_resource(&ledger, key, 1, 1, ""),
            Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::DecodedTooLarge })
        ));
        let (ledger, key) = resource(&synthetic_png(1, 1, MAX_ITERM2_PNG_METADATA_BYTES + 1), 1, 1);
        assert!(matches!(
            backend(7).encode_resource(&ledger, key, 1, 1, ""),
            Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::MetadataTooLarge })
        ));
        let mut corrupt = tiny_png().to_vec();
        corrupt[29] ^= 1;
        let (ledger, key) = resource(&corrupt, 1, 1);
        assert!(matches!(
            backend(7).encode_resource(&ledger, key, 1, 1, ""),
            Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Checksum })
        ));
        assert!(matches!(
            validate_scanline_filters(&[5, 0, 0, 0, 0], 4, 1),
            Err(Iterm2MediaError::InvalidPng { kind: Iterm2PngErrorKind::Filter })
        ));
    }

    #[test]
    fn graphics_resource_is_borrowed_and_stale_keys_fail() {
        let (mut ledger, key) = resource(tiny_png(), 1, 1);
        {
            let image = resource_image(&ledger, key, "resource.png", 1, 1)
                .unwrap_or_else(|_| panic!("resource image"));
            assert_eq!(image.dimensions, GraphicsDimensions { width: 1, height: 1 });
        }
        let _ = ledger.replace(GraphicsResourceInput::new(
            key.id(),
            GraphicsResourceKind::Media,
            GraphicsEncoding::Png,
            1,
            1,
            &tiny_png()[..tiny_png().len() - 1],
        ));
        assert!(matches!(
            backend(7).encode_resource(&ledger, key, 1, 1, "stale.png"),
            Err(Iterm2MediaError::ResourceStale { .. })
        ));
    }

    #[test]
    fn reset_invalidates_witnesses_and_stale_session_writes_fail() {
        let (ledger, key) = resource(tiny_png(), 1, 1);
        let mut backend = backend(7);
        backend.reset();
        assert!(!backend.is_enabled());
        assert!(matches!(
            backend.encode_resource(&ledger, key, 1, 1, ""),
            Err(Iterm2MediaError::CapabilityUnavailable { .. })
        ));
    }

    #[test]
    fn stale_session_witness_rejects_direct_frame_write() {
        let (ledger, key) = resource(tiny_png(), 1, 1);
        let frame = backend(7)
            .encode_resource(&ledger, key, 1, 1, "")
            .unwrap_or_else(|_| panic!("valid frame"));
        let mut session = TerminalSession::open_headless(
            FakeTerminalIo::default(),
            FakeTerminalPlatform::default(),
        )
        .unwrap_or_else(|_| panic!("headless session"));
        assert!(matches!(
            frame.write_to(&mut session),
            Err(Iterm2MediaError::SessionGenerationMismatch { .. })
        ));
    }

    #[test]
    fn failed_terminator_cleanup_is_fenced_and_retryable() {
        let (ledger, key) = resource(tiny_png(), 1, 1);
        let frame = backend(7)
            .encode_resource(&ledger, key, 1, 1, "")
            .unwrap_or_else(|_| panic!("valid frame"));
        let mut io = FakeTerminalIo::default();
        io.queue_write_result(Ok(8));
        io.queue_write_result(Err(crate::TerminalIoError::Failed));
        io.queue_write_result(Err(crate::TerminalIoError::Failed));
        io.queue_write_result(Err(crate::TerminalIoError::Failed));
        io.queue_write_result(Ok(2));
        let mut session = TerminalSession::open_headless(io, FakeTerminalPlatform::default())
            .unwrap_or_else(|_| panic!("headless session"));
        session
            .reconnect_probes(
                ProbeGeneration::new(7, "iterm2").unwrap_or_else(|_| panic!("generation")),
                0,
            )
            .unwrap_or_else(|_| panic!("reconnect"));
        assert!(frame.write_to(&mut session).is_err());
        assert!(session.output_is_fenced());
        assert!(backend(7).cleanup(&mut session).is_err());
        assert!(session.output_is_fenced());
        assert!(backend(7).cleanup(&mut session).is_ok());
        assert!(!session.output_is_fenced());
        session.write_frame(b"later").unwrap_or_else(|_| panic!("retry output"));
    }
}
