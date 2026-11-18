use super::*;

pub(super) fn all_states(states: &[FixtureState]) -> FixtureState {
    if states.is_empty() {
        FixtureState::Unknown
    } else if states.iter().any(|state| *state == FixtureState::Unsupported) {
        FixtureState::Unsupported
    } else if states.iter().all(|state| *state == FixtureState::Supported) {
        FixtureState::Supported
    } else {
        FixtureState::Unknown
    }
}

pub(super) fn command_trace_valid(
    commands: &[CommandObservation],
    binding: &CaptureBinding,
) -> bool {
    commands.iter().all(|command| command.evidence.resolve(binding) == FixtureState::Supported)
        && commands
            == [
                CommandObservation::transmit(101),
                CommandObservation::transmit(102),
                CommandObservation::transmit(103),
                CommandObservation::transmit(105),
                CommandObservation::transmit(104),
                CommandObservation::transmit(1),
                CommandObservation::put(1, 1),
                CommandObservation::put(1, 2),
                CommandObservation::put(1, 1),
                CommandObservation::scoped_delete(1, 1),
                CommandObservation::scoped_delete(1, 2),
                CommandObservation::free_image(1),
            ]
}

pub(super) fn cleanup_trace_valid(
    commands: &[CommandObservation],
    binding: &CaptureBinding,
) -> bool {
    commands.iter().all(|command| command.evidence.resolve(binding) == FixtureState::Supported)
        && commands.ends_with(&[
            CommandObservation::scoped_delete(1, 1),
            CommandObservation::scoped_delete(1, 2),
            CommandObservation::free_image(1),
        ])
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct KittyProfileFixture {
    pub(super) capture: KittyCaptureArtifact,
}

impl KittyProfileFixture {
    pub(super) fn captured() -> Self {
        Self { capture: KittyCaptureArtifact::captured() }
    }

    pub(super) fn uncertified() -> Self {
        let mut capture = KittyCaptureArtifact::captured();
        capture.binding.active_pty = false;
        Self { capture }
    }

    pub(super) fn state(&self, feature: KittyFeature) -> FixtureState {
        self.capture.state(feature)
    }

    pub(super) fn certification(&self) -> KittyCertification {
        self.capture.certification()
    }

    pub(super) fn without_feature(self, feature: KittyFeature) -> Self {
        Self { capture: self.capture.without_feature(feature) }
    }

    pub(super) fn tamper_binding(mut self, route: bool, geometry: bool) -> Self {
        if route {
            self.capture.binding.route = "tampered-route";
        }
        if geometry {
            self.capture.binding.window.width = self.capture.binding.window.width.saturating_add(1);
        }
        self
    }
}

pub(super) fn observed(generation: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        generation,
        1,
    )
}

pub(super) fn complete_static_profile(generation: ProbeGeneration) -> KittyStaticProfile {
    let evidence = observed(generation.session());
    KittyStaticFeature::ALL
        .into_iter()
        .fold(KittyStaticProfile::unknown(generation), |profile, feature| {
            profile.with_evidence(feature, evidence)
        })
}

pub(super) fn parse_state(bytes: &[u8]) -> FixtureState {
    let mut parser = InputParser::default();
    let mut reply = None;
    for chunk in bytes.chunks(3) {
        let result = parser.feed(chunk, 0);
        for event in result.events {
            if matches!(event.event, InputEvent::Reply { .. }) {
                reply = Some(event);
            }
        }
    }
    let Some(record) = reply else {
        return FixtureState::Unknown;
    };
    match parse_kitty_reply(&record) {
        Ok(KittyProbeReply::Success { .. }) => FixtureState::Supported,
        Ok(KittyProbeReply::Error { .. }) => FixtureState::Unsupported,
        Err(_) => FixtureState::Unknown,
    }
}

pub(super) fn geometry(
    session_generation: u64,
    resize_generation: u64,
    columns: u16,
    rows: u16,
    window_width: u32,
    window_height: u32,
) -> KittyFrameGeometry {
    KittyFrameGeometry {
        session_generation,
        route_generation: String::from(KITTY_ROUTE),
        resize_generation,
        columns,
        rows,
        cell_width: 8,
        cell_height: 16,
        window_width,
        window_height,
    }
}

pub(super) fn geometry_capabilities(
    generation: u64,
    size: TerminalSize,
    window: WindowPixels,
) -> TerminalTextGeometryCapabilities {
    let mut capabilities = TerminalTextGeometryCapabilities::new(generation);
    capabilities.observe_color_depth(TerminalColorDepth::TrueColor);
    capabilities.observe_synchronized_output(true);
    capabilities.observe_cell_dimensions(CellDimensions::new(8, 16));
    capabilities.observe_window_pixels(window);
    assert_eq!(capabilities.reconcile_with_size(size), GeometryConfidence::Observed);
    capabilities
}

pub(super) fn graphics_capabilities(
    generation: u64,
    static_composition: bool,
    interactive_placement: bool,
) -> KittyGraphicsCapabilities {
    let generation = ProbeGeneration::new(generation, KITTY_ROUTE)
        .unwrap_or_else(|_| unreachable!("the pinned Kitty route is bounded"));
    let evidence = observed(generation.session());
    let mut graphics = KittyGraphicsCapabilities::supported(
        generation.clone(),
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    graphics.encoding = GraphicsCapabilityProfile::partial(evidence.session_generation);
    graphics.static_profile = KittyStaticFeature::ALL
        .into_iter()
        .fold(KittyStaticProfile::unknown(generation), |profile, feature| {
            profile.with_evidence(feature, evidence)
        });
    if static_composition {
        graphics.composition.static_composition = evidence;
    }
    if interactive_placement {
        graphics.composition.interactive_placement = evidence;
    }
    graphics
}

pub(super) fn state_record(
    state: FixtureState,
    generation: u64,
    source: CapabilityEvidenceSource,
) -> CapabilityEvidenceRecord {
    match state {
        FixtureState::Supported => CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            source,
            CapabilityConfidence::Observed,
            generation,
            1,
        ),
        FixtureState::Unsupported => CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            source,
            CapabilityConfidence::Observed,
            generation,
            1,
        ),
        FixtureState::Unknown => CapabilityEvidenceRecord::unknown(generation),
    }
}

pub(super) fn observed_input(capture: &KittyCaptureArtifact) -> InputCapabilities {
    let generation = capture.binding.session_generation;
    let mut input = InputCapabilities::classic_for_session(generation);
    let evidence = state_record(
        if capture.binding.is_valid() { FixtureState::Supported } else { FixtureState::Unknown },
        generation,
        CapabilityEvidenceSource::LiveBehavior,
    );
    input.keyboard.protocol_evidence = evidence;
    input.keyboard.phases.press = evidence;
    input.mouse.classic = evidence;
    input
}

pub(super) fn observed_encoding(capture: &KittyCaptureArtifact) -> GraphicsCapabilityProfile {
    let generation = capture.binding.session_generation;
    let mut profile = GraphicsCapabilityProfile::unknown(generation);
    for (encoding, feature) in [
        (GraphicsEncoding::RawRgb, KittyFeature::Formats),
        (GraphicsEncoding::RawRgba, KittyFeature::Formats),
    ] {
        let state = capture.state(feature);
        if !matches!(state, FixtureState::Unknown) {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the test asserts the resulting state, not the call result"
            )]
            let _ = profile.observe_encoding(
                encoding,
                state_record(state, generation, CapabilityEvidenceSource::ProbeReply).state,
                CapabilityEvidenceSource::ProbeReply,
                CapabilityConfidence::Observed,
            );
        }
    }
    if !matches!(capture.state(KittyFeature::Zlib), FixtureState::Unknown) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the test asserts the resulting state, not the call result"
        )]
        let _ = profile.observe_compression(
            GraphicsCompression::Zlib,
            state_record(
                capture.state(KittyFeature::Zlib),
                generation,
                CapabilityEvidenceSource::ProbeReply,
            )
            .state,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Observed,
        );
    }
    profile
}

pub(super) fn observed_transfer(
    capture: &KittyCaptureArtifact,
) -> sytui_terminal::TransferCapabilities {
    let generation = capture.binding.session_generation;
    let route_record = state_record(
        capture.state(KittyFeature::Placements),
        generation,
        CapabilityEvidenceSource::LiveBehavior,
    );
    let observations = [
        TransferCapabilityObservation::new(
            TransferMedia::Direct,
            state_record(
                capture.state(KittyFeature::Formats),
                generation,
                CapabilityEvidenceSource::ProbeReply,
            ),
            TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        ),
        TransferCapabilityObservation::new(
            TransferMedia::Chunked,
            state_record(
                capture.state(KittyFeature::Chunking),
                generation,
                CapabilityEvidenceSource::ProbeReply,
            ),
            TransferReplyExpectation::Ack,
            TransferLimits::default_for(TransferMedia::Chunked),
        ),
    ];
    sytui_terminal::TransferCapabilities::from_observations(
        TransferRouteEvidence::new(TransferRoute::Local, route_record),
        &observations,
    )
}

pub(super) fn observed_composition(capture: &KittyCaptureArtifact) -> CompositionCapabilities {
    let generation = capture.binding.session_generation;
    let mut composition = CompositionCapabilities::unknown(generation);
    if capture.state(KittyFeature::Placements) == FixtureState::Supported {
        let _ = composition.record(
            CompositionFeature::StaticMedia,
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
    }
    composition
}

/// The capabilities one Kitty capture proves, grouped for assertions.
pub(super) struct ObservedCapabilities {
    pub(super) input: sytui_terminal::InputCapabilities,
    pub(super) geometry: TerminalTextGeometryCapabilities,
    pub(super) encoding: GraphicsCapabilityProfile,
    pub(super) transfer: sytui_terminal::TransferCapabilities,
    pub(super) composition: CompositionCapabilities,
}

pub(super) fn observed_capabilities(capture: &KittyCaptureArtifact) -> ObservedCapabilities {
    let generation = capture.binding.session_generation;
    let mut geometry = TerminalTextGeometryCapabilities::new(generation);
    geometry.observe_cell_dimensions(capture.binding.cell);
    geometry.observe_window_pixels(capture.binding.window);
    assert_eq!(
        geometry
            .reconcile_with_size(TerminalSize::new(capture.binding.columns, capture.binding.rows,)),
        GeometryConfidence::Observed
    );
    ObservedCapabilities {
        input: observed_input(capture),
        geometry,
        encoding: observed_encoding(capture),
        transfer: observed_transfer(capture),
        composition: observed_composition(capture),
    }
}

pub(super) fn frame_plan(
    resize_generation: u64,
    columns: u16,
    rows: u16,
    window_width: u32,
    window_height: u32,
    first_destination: ClipRect,
) -> KittyFramePlan {
    KittyFramePlan {
        geometry: geometry(7, resize_generation, columns, rows, window_width, window_height),
        resources: vec![KittyFrameResource {
            id: 9,
            generation: 1,
            width: 16,
            height: 8,
            rgba: vec![255; 16 * 8 * 4],
        }],
        placements: vec![
            KittyFramePlacement {
                id: 1,
                resource_id: 9,
                resource_generation: 1,
                destination: first_destination,
                visible_destination: Some(first_destination),
                crop: Some(sytui_terminal::CropRect::new(2, 1, 10, 6)),
                z_index: 0,
                source_order: 0,
                alpha: 128,
                text_layer: sytui_terminal::PlacementTextLayer::BelowText,
            },
            KittyFramePlacement {
                id: 2,
                resource_id: 9,
                resource_generation: 1,
                destination: ClipRect::new(16, 16, 8, 16),
                visible_destination: Some(ClipRect::new(16, 16, 8, 16)),
                crop: None,
                z_index: 1,
                source_order: 1,
                alpha: u8::MAX,
                text_layer: sytui_terminal::PlacementTextLayer::AboveText,
            },
        ],
    }
}

pub(super) fn contains(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|window| window == needle)
}
