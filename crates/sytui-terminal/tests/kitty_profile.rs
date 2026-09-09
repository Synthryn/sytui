use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CellDimensions, CompositionCapabilities, CompositionFeature,
    GeometryConfidence, GraphicsCapabilityProfile, GraphicsCompression, GraphicsEncoding,
    InputCapabilities, InputEvent, InputParser, KittyFormat, KittyFrameBridge, KittyFrameGeometry,
    KittyFramePlacement, KittyFramePlan, KittyFrameResource, KittyGraphicsCapabilities,
    KittyGraphicsProbe, KittyProbeIdAllocator, KittyProbeReply, KittyQueryId, KittyStackingBounds,
    KittyStackingEntry, KittyStackingKind, KittyStaticFeature, KittyStaticProfile,
    KittyTransferFramer, KittyTransferPayload, ProbeGeneration, TerminalColorDepth,
    TerminalRouteCapabilities, TerminalSize, TerminalTextGeometryCapabilities, TierEvidence,
    TierFailureCode, TierPolicy, TransferCapabilityObservation, TransferLimits, TransferMedia,
    TransferReplyExpectation, TransferRoute, TransferRouteEvidence, WindowPixels,
    lower_kitty_stacking, parse_kitty_reply, parse_kitty_reply_payload,
};

const KITTY_VERSION: &str = "0.48.1";
const KITTY_PLATFORM: &str = "macos-arm64";
const KITTY_ROUTE: &str = "kitty-v0.48.1-macos-arm64";
const KITTY_SESSION: u64 = 1;
const KITTY_FEATURE_COUNT: usize = 14;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KittyCertification {
    PhysicalCaptured,
    PhysicalUnavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FixtureState {
    Supported,
    Unsupported,
    Unknown,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum KittyFeature {
    Query,
    Da1,
    Formats,
    Zlib,
    Chunking,
    Ids,
    Placements,
    Crop,
    Offset,
    Alpha,
    SignedZ,
    Cleanup,
    Resize,
    Movement,
}

impl KittyFeature {
    const ALL: [Self; KITTY_FEATURE_COUNT] = [
        Self::Query,
        Self::Da1,
        Self::Formats,
        Self::Zlib,
        Self::Chunking,
        Self::Ids,
        Self::Placements,
        Self::Crop,
        Self::Offset,
        Self::Alpha,
        Self::SignedZ,
        Self::Cleanup,
        Self::Resize,
        Self::Movement,
    ];
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CaptureBinding {
    active_pty: bool,
    capture_id: u64,
    session_generation: u64,
    version: &'static str,
    platform: &'static str,
    route: &'static str,
    columns: u16,
    rows: u16,
    cell: CellDimensions,
    window: WindowPixels,
}

impl CaptureBinding {
    fn captured() -> Self {
        Self {
            active_pty: true,
            capture_id: 1,
            session_generation: KITTY_SESSION,
            version: KITTY_VERSION,
            platform: KITTY_PLATFORM,
            route: KITTY_ROUTE,
            columns: 22,
            rows: 52,
            cell: CellDimensions::new(17, 37),
            window: WindowPixels::new(374, 1_924),
        }
    }

    fn is_valid(&self) -> bool {
        self.active_pty
            && self.capture_id != 0
            && self.session_generation == KITTY_SESSION
            && self.version == KITTY_VERSION
            && self.platform == KITTY_PLATFORM
            && self.route == KITTY_ROUTE
            && self.columns != 0
            && self.rows != 0
            && self.cell.is_valid()
            && self.window.is_valid()
            && u32::from(self.columns).checked_mul(self.cell.width) == Some(self.window.width)
            && u32::from(self.rows).checked_mul(self.cell.height) == Some(self.window.height)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CorrelatedObservation {
    session_generation: u64,
    route: &'static str,
    state: FixtureState,
}

impl CorrelatedObservation {
    const fn supported() -> Self {
        Self {
            session_generation: KITTY_SESSION,
            route: KITTY_ROUTE,
            state: FixtureState::Supported,
        }
    }

    fn resolve(self, binding: &CaptureBinding) -> FixtureState {
        if !binding.is_valid()
            || self.session_generation != binding.session_generation
            || self.route != binding.route
        {
            FixtureState::Unknown
        } else {
            self.state
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct ReplyObservation {
    evidence: CorrelatedObservation,
    expected_id: u32,
    response_id: u32,
}

impl ReplyObservation {
    fn resolve(self, binding: &CaptureBinding) -> FixtureState {
        if self.expected_id == self.response_id {
            self.evidence.resolve(binding)
        } else {
            FixtureState::Unknown
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct FormatObservation {
    reply: ReplyObservation,
    format: KittyFormat,
}

impl FormatObservation {
    fn resolve(self, binding: &CaptureBinding, expected: KittyFormat) -> FixtureState {
        if self.format == expected { self.reply.resolve(binding) } else { FixtureState::Unknown }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct CommandObservation {
    evidence: CorrelatedObservation,
    kind: CommandKind,
    image_id: Option<u32>,
    placement_id: Option<u32>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CommandKind {
    Transmit,
    Put,
    ScopedDelete,
    FreeImage,
}

/// Sanitized physical observations; feature states are derived below rather
/// than stored as an independently promotable capability mask.
#[derive(Clone, Debug, Eq, PartialEq)]
struct KittyCaptureArtifact {
    binding: CaptureBinding,
    query: ReplyObservation,
    da1: CorrelatedObservation,
    da1_payload: &'static str,
    formats: [FormatObservation; 3],
    zlib: ReplyObservation,
    zlib_compression: GraphicsCompression,
    chunking: ReplyObservation,
    chunk_count: usize,
    chunk_markers: bool,
    commands: Vec<CommandObservation>,
    placement: CorrelatedObservation,
    placement_ids: [u32; 2],
    crop: sytui_terminal::CropRect,
    crop_evidence: CorrelatedObservation,
    offset: (u32, u32),
    offset_evidence: CorrelatedObservation,
    alpha: [u8; 3],
    alpha_evidence: CorrelatedObservation,
    signed_z: [i32; 2],
    signed_z_evidence: CorrelatedObservation,
    resize_evidence: CorrelatedObservation,
    resize_before: WindowPixels,
    resize_after: WindowPixels,
    movement: CorrelatedObservation,
    movement_destination: sytui_protocol::ClipRect,
    cleanup: CorrelatedObservation,
    cleanup_scope: [(u32, u32); 2],
    cleanup_image: u32,
}

impl KittyCaptureArtifact {
    fn captured() -> Self {
        Self {
            binding: CaptureBinding::captured(),
            query: ReplyObservation {
                evidence: CorrelatedObservation::supported(),
                expected_id: 31,
                response_id: 31,
            },
            da1: CorrelatedObservation::supported(),
            da1_payload: "62;52;",
            formats: [
                FormatObservation {
                    reply: ReplyObservation {
                        evidence: CorrelatedObservation::supported(),
                        expected_id: 101,
                        response_id: 101,
                    },
                    format: KittyFormat::Rgb,
                },
                FormatObservation {
                    reply: ReplyObservation {
                        evidence: CorrelatedObservation::supported(),
                        expected_id: 102,
                        response_id: 102,
                    },
                    format: KittyFormat::Rgba,
                },
                FormatObservation {
                    reply: ReplyObservation {
                        evidence: CorrelatedObservation::supported(),
                        expected_id: 103,
                        response_id: 103,
                    },
                    format: KittyFormat::Png,
                },
            ],
            zlib: ReplyObservation {
                evidence: CorrelatedObservation::supported(),
                expected_id: 105,
                response_id: 105,
            },
            zlib_compression: GraphicsCompression::Zlib,
            chunking: ReplyObservation {
                evidence: CorrelatedObservation::supported(),
                expected_id: 104,
                response_id: 104,
            },
            chunk_count: 32,
            chunk_markers: true,
            commands: vec![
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
            ],
            placement: CorrelatedObservation::supported(),
            placement_ids: [1, 2],
            crop: sytui_terminal::CropRect::new(2, 1, 10, 6),
            crop_evidence: CorrelatedObservation::supported(),
            offset: (3, 2),
            offset_evidence: CorrelatedObservation::supported(),
            alpha: [0, 128, 255],
            alpha_evidence: CorrelatedObservation::supported(),
            signed_z: [-1, 1],
            signed_z_evidence: CorrelatedObservation::supported(),
            resize_evidence: CorrelatedObservation::supported(),
            resize_before: WindowPixels::new(374, 1_924),
            resize_after: WindowPixels::new(459, 1_924),
            movement: CorrelatedObservation::supported(),
            movement_destination: sytui_protocol::ClipRect::new(100, 200, 13, 9),
            cleanup: CorrelatedObservation::supported(),
            cleanup_scope: [(1, 1), (1, 2)],
            cleanup_image: 1,
        }
    }

    fn without_feature(mut self, feature: KittyFeature) -> Self {
        match feature {
            KittyFeature::Query => self.query.evidence.state = FixtureState::Unknown,
            KittyFeature::Da1 => {
                self.da1.state = FixtureState::Unknown;
                self.da1_payload = "";
            }
            KittyFeature::Formats => {
                for format in &mut self.formats {
                    format.reply.evidence.state = FixtureState::Unknown;
                }
            }
            KittyFeature::Zlib => {
                self.zlib.evidence.state = FixtureState::Unknown;
                self.zlib_compression = GraphicsCompression::Unknown;
            }
            KittyFeature::Chunking => {
                self.chunking.evidence.state = FixtureState::Unknown;
                self.chunk_markers = false;
            }
            KittyFeature::Ids => self.commands.clear(),
            KittyFeature::Placements => self.placement.state = FixtureState::Unknown,
            KittyFeature::Crop => {
                self.crop = sytui_terminal::CropRect::new(0, 0, 0, 0);
                self.crop_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Offset => {
                self.offset = (0, 0);
                self.offset_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Alpha => {
                self.alpha = [0, 0, 0];
                self.alpha_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::SignedZ => {
                self.signed_z = [0, 0];
                self.signed_z_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Cleanup => {
                self.cleanup.state = FixtureState::Unknown;
                self.cleanup_scope = [(0, 0), (0, 0)];
            }
            KittyFeature::Resize => {
                self.resize_after = self.resize_before;
                self.resize_evidence.state = FixtureState::Unknown;
            }
            KittyFeature::Movement => {
                self.movement.state = FixtureState::Unknown;
                self.movement_destination = sytui_protocol::ClipRect::new(0, 0, 0, 0);
            }
        }
        self
    }

    #[expect(clippy::too_many_lines, reason = "each capture feature has an explicit predicate")]
    fn state(&self, feature: KittyFeature) -> FixtureState {
        if !self.binding.is_valid() {
            return FixtureState::Unknown;
        }
        match feature {
            KittyFeature::Query => self.query.resolve(&self.binding),
            KittyFeature::Da1 => {
                if self.da1_payload == "62;52;" {
                    self.da1.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Formats => {
                let states = self
                    .formats
                    .iter()
                    .zip([KittyFormat::Rgb, KittyFormat::Rgba, KittyFormat::Png])
                    .map(|(format, expected)| format.resolve(&self.binding, expected))
                    .collect::<Vec<_>>();
                all_states(&states)
            }
            KittyFeature::Zlib => {
                if self.zlib_compression == GraphicsCompression::Zlib {
                    self.zlib.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Chunking => {
                if self.chunk_count > 1 && self.chunk_markers {
                    self.chunking.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Ids => {
                if command_trace_valid(&self.commands, &self.binding) {
                    FixtureState::Supported
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Placements => {
                if self.placement_ids == [1, 2] {
                    self.placement.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Crop => {
                if self.crop == sytui_terminal::CropRect::new(2, 1, 10, 6) {
                    self.crop_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Offset => {
                if self.offset == (3, 2) {
                    self.offset_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Alpha => {
                if self.alpha == [0, 128, 255]
                    && self.formats[1].resolve(&self.binding, KittyFormat::Rgba)
                        == FixtureState::Supported
                {
                    self.alpha_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::SignedZ => {
                if self.signed_z == [-1, 1] {
                    self.signed_z_evidence.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Cleanup => {
                if self.cleanup_scope == [(1, 1), (1, 2)]
                    && self.cleanup_image == 1
                    && cleanup_trace_valid(&self.commands, &self.binding)
                {
                    self.cleanup.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Resize => {
                if self.resize_before == self.binding.window
                    && self.resize_before != self.resize_after
                    && self.resize_after.is_valid()
                    && self.resize_after.height == self.resize_before.height
                    && self.resize_evidence.resolve(&self.binding) == FixtureState::Supported
                {
                    FixtureState::Supported
                } else {
                    FixtureState::Unknown
                }
            }
            KittyFeature::Movement => {
                if command_trace_valid(&self.commands, &self.binding)
                    && self
                        .commands
                        .iter()
                        .filter(|command| command.kind == CommandKind::Put)
                        .count()
                        >= 3
                    && self.movement_destination == sytui_protocol::ClipRect::new(100, 200, 13, 9)
                {
                    self.movement.resolve(&self.binding)
                } else {
                    FixtureState::Unknown
                }
            }
        }
    }

    fn certification(&self) -> KittyCertification {
        if KittyFeature::ALL.iter().all(|feature| self.state(*feature) == FixtureState::Supported) {
            KittyCertification::PhysicalCaptured
        } else {
            KittyCertification::PhysicalUnavailable
        }
    }
}

impl CommandObservation {
    const fn transmit(image_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::Transmit,
            image_id: Some(image_id),
            placement_id: None,
        }
    }

    const fn put(image_id: u32, placement_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::Put,
            image_id: Some(image_id),
            placement_id: Some(placement_id),
        }
    }

    const fn scoped_delete(image_id: u32, placement_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::ScopedDelete,
            image_id: Some(image_id),
            placement_id: Some(placement_id),
        }
    }

    const fn free_image(image_id: u32) -> Self {
        Self {
            evidence: CorrelatedObservation::supported(),
            kind: CommandKind::FreeImage,
            image_id: Some(image_id),
            placement_id: None,
        }
    }
}

fn all_states(states: &[FixtureState]) -> FixtureState {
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

fn command_trace_valid(commands: &[CommandObservation], binding: &CaptureBinding) -> bool {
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

fn cleanup_trace_valid(commands: &[CommandObservation], binding: &CaptureBinding) -> bool {
    commands.iter().all(|command| command.evidence.resolve(binding) == FixtureState::Supported)
        && commands.ends_with(&[
            CommandObservation::scoped_delete(1, 1),
            CommandObservation::scoped_delete(1, 2),
            CommandObservation::free_image(1),
        ])
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct KittyProfileFixture {
    capture: KittyCaptureArtifact,
}

impl KittyProfileFixture {
    fn captured() -> Self {
        Self { capture: KittyCaptureArtifact::captured() }
    }

    fn uncertified() -> Self {
        let mut capture = KittyCaptureArtifact::captured();
        capture.binding.active_pty = false;
        Self { capture }
    }

    fn state(&self, feature: KittyFeature) -> FixtureState {
        self.capture.state(feature)
    }

    fn certification(&self) -> KittyCertification {
        self.capture.certification()
    }

    fn without_feature(self, feature: KittyFeature) -> Self {
        Self { capture: self.capture.without_feature(feature) }
    }

    fn tamper_binding(mut self, route: bool, geometry: bool) -> Self {
        if route {
            self.capture.binding.route = "tampered-route";
        }
        if geometry {
            self.capture.binding.window.width = self.capture.binding.window.width.saturating_add(1);
        }
        self
    }
}

fn observed(generation: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        generation,
        1,
    )
}

fn complete_static_profile(generation: ProbeGeneration) -> KittyStaticProfile {
    let evidence = observed(generation.session());
    KittyStaticFeature::ALL
        .into_iter()
        .fold(KittyStaticProfile::unknown(generation), |profile, feature| {
            profile.with_evidence(feature, evidence)
        })
}

fn parse_state(bytes: &[u8]) -> FixtureState {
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

fn geometry(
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

fn geometry_capabilities(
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

fn graphics_capabilities(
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

fn state_record(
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

fn observed_input(capture: &KittyCaptureArtifact) -> InputCapabilities {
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

fn observed_route(capture: &KittyCaptureArtifact) -> TerminalRouteCapabilities {
    let generation = capture.binding.session_generation;
    let mut route = TerminalRouteCapabilities::unavailable_for(generation);
    let state = if capture.binding.is_valid() {
        CapabilityEvidence::Supported
    } else {
        CapabilityEvidence::Unknown
    };
    for capability in ["raw-mode", "alternate-screen", "cursor", "unicode", "keyboard"] {
        let _ = route.terminal.observe(
            capability,
            state,
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
    }
    route.graphics.images = state_record(
        capture.state(KittyFeature::Placements),
        generation,
        CapabilityEvidenceSource::LiveBehavior,
    );
    route
}

fn observed_encoding(capture: &KittyCaptureArtifact) -> GraphicsCapabilityProfile {
    let generation = capture.binding.session_generation;
    let mut profile = GraphicsCapabilityProfile::unknown(generation);
    for (encoding, feature) in [
        (GraphicsEncoding::RawRgb, KittyFeature::Formats),
        (GraphicsEncoding::RawRgba, KittyFeature::Formats),
        (GraphicsEncoding::Png, KittyFeature::Formats),
    ] {
        let state = capture.state(feature);
        if !matches!(state, FixtureState::Unknown) {
            let _ = profile.observe_encoding(
                encoding,
                state_record(state, generation, CapabilityEvidenceSource::ProbeReply).state,
                CapabilityEvidenceSource::ProbeReply,
                CapabilityConfidence::Observed,
            );
        }
    }
    if !matches!(capture.state(KittyFeature::Zlib), FixtureState::Unknown) {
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

fn observed_transfer(capture: &KittyCaptureArtifact) -> sytui_terminal::TransferCapabilities {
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

fn observed_composition(capture: &KittyCaptureArtifact) -> CompositionCapabilities {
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

fn tier_evidence(capture: &KittyCaptureArtifact) -> TierEvidence {
    let generation = capture.binding.session_generation;
    let mut geometry = TerminalTextGeometryCapabilities::new(generation);
    geometry.observe_cell_dimensions(capture.binding.cell);
    geometry.observe_window_pixels(capture.binding.window);
    assert_eq!(
        geometry
            .reconcile_with_size(TerminalSize::new(capture.binding.columns, capture.binding.rows,)),
        GeometryConfidence::Observed
    );
    TierEvidence::new(
        observed_input(capture),
        geometry,
        observed_encoding(capture),
        observed_transfer(capture),
        observed_composition(capture),
        observed_route(capture),
    )
}

fn frame_plan(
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

fn contains(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|window| window == needle)
}

#[test]
fn kitty_fixture_pins_build_platform_and_records_physical_capture() {
    let fixture = KittyProfileFixture::captured();
    assert_eq!(fixture.capture.binding.version, KITTY_VERSION);
    assert_eq!(fixture.capture.binding.platform, KITTY_PLATFORM);
    assert_eq!(fixture.capture.binding.route, KITTY_ROUTE);
    assert_eq!(fixture.capture.binding.session_generation, KITTY_SESSION);
    assert!(fixture.capture.binding.is_valid());
    assert_eq!(fixture.certification(), KittyCertification::PhysicalCaptured);
    assert_eq!(KittyFeature::ALL.len(), KITTY_FEATURE_COUNT);
    for feature in KittyFeature::ALL {
        assert_eq!(fixture.state(feature), FixtureState::Supported);
    }
}

#[test]
fn static_kitty_profile_is_independent_and_generation_scoped() {
    let generation = ProbeGeneration::new(KITTY_SESSION, KITTY_ROUTE).expect("generation");
    let profile = complete_static_profile(generation.clone());
    for feature in KittyStaticFeature::ALL {
        assert!(profile.supports(feature, &generation), "{}", feature.as_str());
        let unknown = profile
            .clone()
            .with_evidence(feature, CapabilityEvidenceRecord::unknown(KITTY_SESSION));
        assert!(!unknown.supports(feature, &generation), "{}", feature.as_str());
        let rejected = profile.clone().with_evidence(
            feature,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Unsupported,
                CapabilityEvidenceSource::LiveBehavior,
                CapabilityConfidence::Observed,
                KITTY_SESSION,
                2,
            ),
        );
        assert!(!rejected.supports(feature, &generation), "{}", feature.as_str());
    }

    let stale = complete_static_profile(
        ProbeGeneration::new(KITTY_SESSION + 1, KITTY_ROUTE).expect("stale generation"),
    );
    assert!(!stale.supports(KittyStaticFeature::Placement, &generation));
    let foreign_route = complete_static_profile(
        ProbeGeneration::new(KITTY_SESSION, "other-route").expect("foreign route"),
    );
    assert!(!foreign_route.supports(KittyStaticFeature::Placement, &generation));
}

#[test]
fn static_kitty_lowering_falls_back_when_any_required_feature_is_missing() {
    let geometry = geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let complete = graphics_capabilities(7, true, true);

    for feature in KittyStaticFeature::ALL {
        let capabilities = complete.clone().with_static_profile(
            complete
                .static_profile
                .clone()
                .with_evidence(feature, CapabilityEvidenceRecord::unknown(7)),
        );
        let (bridge, frame) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&geometry), Some(&capabilities))
            .expect("missing static evidence must be a safe cell fallback");
        assert_eq!(frame.as_bytes(), b"cells", "{}", feature.as_str());
        assert!(!frame.has_graphics(), "{}", feature.as_str());
        assert!(!bridge.has_state(), "{}", feature.as_str());
    }

    let generation = ProbeGeneration::new(7, KITTY_ROUTE).expect("generation");
    let generic_query = KittyGraphicsCapabilities::supported(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, observed(7)),
    );
    let (bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&generic_query))
        .expect("generic KGP evidence must remain fail-closed");
    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
    assert!(!bridge.has_state());

    for profile in [
        complete_static_profile(
            ProbeGeneration::new(8, KITTY_ROUTE).expect("stale profile generation"),
        ),
        complete_static_profile(
            ProbeGeneration::new(7, "foreign-route").expect("foreign profile route"),
        ),
    ] {
        let capabilities = complete.clone().with_static_profile(profile);
        let (bridge, frame) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&geometry), Some(&capabilities))
            .expect("stale profile must be a safe cell fallback");
        assert_eq!(frame.as_bytes(), b"cells");
        assert!(!frame.has_graphics());
        assert!(!bridge.has_state());
    }
}

#[test]
fn kitty_capture_requires_an_intact_binding_and_each_independent_observation() {
    let captured = KittyProfileFixture::captured();
    for feature in KittyFeature::ALL {
        let missing = captured.clone().without_feature(feature);
        assert_eq!(missing.state(feature), FixtureState::Unknown);
        assert_eq!(missing.certification(), KittyCertification::PhysicalUnavailable);
    }

    for tampered in
        [captured.clone().tamper_binding(true, false), captured.tamper_binding(false, true)]
    {
        assert_eq!(tampered.certification(), KittyCertification::PhysicalUnavailable);
        assert!(
            KittyFeature::ALL
                .iter()
                .all(|feature| tampered.state(*feature) == FixtureState::Unknown)
        );
    }

    for tampered in [
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.version = "kitty-unknown";
            value
        },
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.platform = "unknown-platform";
            value
        },
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.session_generation = KITTY_SESSION + 1;
            value
        },
        {
            let mut value = KittyProfileFixture::captured();
            value.capture.binding.capture_id = 0;
            value
        },
    ] {
        assert_eq!(tampered.certification(), KittyCertification::PhysicalUnavailable);
        assert!(
            KittyFeature::ALL
                .iter()
                .all(|feature| tampered.state(*feature) == FixtureState::Unknown)
        );
    }

    let mut mismatched_reply = KittyProfileFixture::captured();
    mismatched_reply.capture.query.response_id = 32;
    assert_eq!(mismatched_reply.state(KittyFeature::Query), FixtureState::Unknown);
    assert_eq!(mismatched_reply.certification(), KittyCertification::PhysicalUnavailable);

    let mut stale_reply = KittyProfileFixture::captured();
    stale_reply.capture.query.evidence.session_generation = KITTY_SESSION + 1;
    assert_eq!(stale_reply.state(KittyFeature::Query), FixtureState::Unknown);
    assert_eq!(stale_reply.certification(), KittyCertification::PhysicalUnavailable);

    let mut stale_command = KittyProfileFixture::captured();
    stale_command.capture.commands[0].evidence.route = "stale-route";
    assert_eq!(stale_command.state(KittyFeature::Ids), FixtureState::Unknown);
    assert_eq!(stale_command.certification(), KittyCertification::PhysicalUnavailable);
}

#[test]
fn kitty_capture_keeps_correlated_query_ids_ordered_commands_and_scoped_cleanup() {
    let capture = KittyProfileFixture::captured().capture;
    assert_eq!(capture.query.expected_id, 31);
    assert_eq!(capture.query.response_id, 31);
    assert_eq!(capture.query.evidence.session_generation, KITTY_SESSION);
    assert_eq!(capture.query.evidence.route, KITTY_ROUTE);
    assert_eq!(capture.da1_payload, "62;52;");
    assert_eq!(
        capture.formats.map(|format| (format.format, format.reply.expected_id)),
        [(KittyFormat::Rgb, 101), (KittyFormat::Rgba, 102), (KittyFormat::Png, 103),]
    );
    assert_eq!(capture.zlib_compression, GraphicsCompression::Zlib);
    assert_eq!(capture.zlib.expected_id, 105);
    assert_eq!(capture.chunking.expected_id, 104);
    assert_eq!(capture.chunk_count, 32);
    assert!(capture.chunk_markers);
    assert!(command_trace_valid(&capture.commands, &capture.binding));
    assert!(cleanup_trace_valid(&capture.commands, &capture.binding));
    assert_eq!(capture.cleanup_scope, [(1, 1), (1, 2)]);
    assert_eq!(capture.cleanup_image, 1);
    assert!(
        capture
            .commands
            .iter()
            .filter(|command| command.kind == CommandKind::ScopedDelete)
            .all(|command| command.image_id == Some(1) && command.placement_id.is_some())
    );
}

#[test]
fn kitty_query_formats_chunking_and_ids_use_bounded_protocol_vectors() {
    let fixture = KittyProfileFixture::uncertified();
    assert_eq!(KittyGraphicsProbe::query(), b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c");
    assert_eq!(
        KittyGraphicsProbe::encode_query(KittyQueryId::new(42).expect("positive id")),
        b"\x1b_Gi=42,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\\x1b[c"
    );
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b\\"), FixtureState::Supported);
    assert_eq!(parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"), FixtureState::Unsupported);
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b"), FixtureState::Unknown);
    assert!(
        parse_kitty_reply_payload(KittyQueryId::new(31).expect("positive id"), "OK")
            .expect("valid reply")
            .is_success()
    );

    let rgb = KittyTransferPayload::rgb(2, 1, [1, 2, 3, 4, 5, 6]).expect("RGB payload");
    let rgba = KittyTransferPayload::rgba(1, 1, [1, 2, 3, 4]).expect("RGBA payload");
    let png = KittyTransferPayload::png([0x89, b'P', b'N', b'G']).expect("PNG payload");
    assert_eq!(rgb.format(), KittyFormat::Rgb);
    assert_eq!(rgb.encode_metadata().expect("RGB metadata"), b"\x1b_Ga=t,f=24,t=d,s=2,v=1\x1b\\");
    assert_eq!(rgba.format(), KittyFormat::Rgba);
    assert_eq!(rgba.encode_metadata().expect("RGBA metadata"), b"\x1b_Ga=t,f=32,t=d,s=1,v=1\x1b\\");
    assert_eq!(png.format(), KittyFormat::Png);
    assert_eq!(png.encode_metadata().expect("PNG metadata"), b"\x1b_Ga=t,f=100,t=d\x1b\\");

    let compressed = KittyTransferPayload::rgba(8, 8, vec![0; 8 * 8 * 4])
        .expect("compressible RGBA")
        .choose_compression(&GraphicsCapabilityProfile::partial(7))
        .expect("compression admission");
    assert_eq!(compressed.compression(), GraphicsCompression::Zlib);
    assert_eq!(compressed.decompress().expect("decompress"), vec![0; 8 * 8 * 4]);

    let chunked = KittyTransferFramer::new(TransferLimits::new(32, 256))
        .frame(&KittyTransferPayload::png(vec![0xab; 128]).expect("chunked payload"))
        .expect("chunked transfer");
    assert!(chunked.chunk_count() > 1);
    let chunks = chunked.chunks().collect::<Vec<_>>();
    assert!(contains(chunks[0], b"m=1"));
    assert!(contains(chunks[chunks.len() - 1], b"m=0"));
    let identified = chunked
        .with_image_id(KittyQueryId::new(99).expect("positive image id"))
        .expect("image identity");
    assert!(contains(identified.chunks().next().expect("first chunk"), b"i=99"));

    let mut allocator = KittyProbeIdAllocator::new(u32::MAX - 1).expect("allocator");
    assert_eq!(allocator.allocate().expect("first id").get(), u32::MAX - 1);
    assert_eq!(allocator.allocate().expect("second id").get(), u32::MAX);
    assert!(allocator.allocate().is_err());

    let captured = KittyProfileFixture::captured();
    for feature in [
        KittyFeature::Query,
        KittyFeature::Da1,
        KittyFeature::Formats,
        KittyFeature::Zlib,
        KittyFeature::Chunking,
        KittyFeature::Ids,
    ] {
        assert_eq!(captured.state(feature), FixtureState::Supported);
    }
    assert_eq!(fixture.certification(), KittyCertification::PhysicalUnavailable);
}

#[test]
fn kitty_placement_harness_exercises_crop_offset_alpha_and_signed_z() {
    let plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let geometry = geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let graphics = graphics_capabilities(7, true, false);
    let (mut bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&graphics))
        .expect("supported Kitty frame");
    assert!(frame.has_graphics());
    assert!(frame.as_bytes().ends_with(b"cells"));
    assert!(contains(frame.as_bytes(), b"i=1"));
    assert!(contains(frame.as_bytes(), b"p=1"));
    assert!(contains(frame.as_bytes(), b"p=2"));
    assert!(contains(frame.as_bytes(), b"x=2,y=1,w=10,h=6"));
    assert!(contains(frame.as_bytes(), b"X=3,Y=2"));
    assert!(contains(frame.as_bytes(), b"z=1"));
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(bridge.placement_count(), 2);

    let stacking = lower_kitty_stacking([
        KittyStackingEntry::from_stacking(
            1,
            KittyStackingKind::Image,
            -1,
            0,
            0,
            0,
            KittyStackingBounds::new(0, 0, 2, 1),
        ),
        KittyStackingEntry::from_stacking(
            2,
            KittyStackingKind::NativeText,
            0,
            1,
            1,
            u8::MAX,
            KittyStackingBounds::new(0, 0, 2, 1),
        ),
        KittyStackingEntry::from_stacking(
            3,
            KittyStackingKind::Image,
            1,
            2,
            2,
            u8::MAX,
            KittyStackingBounds::new(0, 0, 2, 1),
        ),
    ])
    .expect("stacking plan");
    assert!(stacking.promoted_text_ids().eq([2]));
    assert!(stacking.entries().iter().any(|entry| entry.identity == 1));
    assert!(!stacking.entries().iter().any(|entry| entry.identity == 2));

    let observed_fixture = KittyProfileFixture::captured();
    assert_eq!(observed_fixture.state(KittyFeature::Placements), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Crop), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Offset), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Alpha), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::SignedZ), FixtureState::Supported);
}

#[test]
fn kitty_cleanup_resize_and_movement_keep_fallbacks_bounded() {
    let initial_plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let initial_geometry =
        geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let interactive = graphics_capabilities(7, true, true);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial_plan, Some(&initial_geometry), Some(&interactive))
        .expect("initial frame");

    let moved_plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(11, 18, 13, 9));
    let (mut moved_bridge, moved) = bridge
        .prepare(b"cells", &moved_plan, Some(&initial_geometry), Some(&interactive))
        .expect("movement frame");
    assert!(moved.has_graphics());
    assert!(contains(moved.as_bytes(), b"a=p"));
    assert!(!contains(moved.as_bytes(), b"a=d"));
    assert_eq!(moved_bridge.placement_count(), 2);

    let mut resized_geometry = initial_geometry;
    resized_geometry.resize();
    resized_geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
    resized_geometry.observe_window_pixels(WindowPixels::new(64, 64));
    assert_eq!(
        resized_geometry.reconcile_with_size(TerminalSize::new(8, 4)),
        GeometryConfidence::Observed
    );
    let resized_plan = frame_plan(2, 8, 4, 64, 64, ClipRect::new(1, 1, 8, 16));
    let (mut resized_bridge, resized) = moved_bridge
        .prepare(b"resized", &resized_plan, Some(&resized_geometry), Some(&interactive))
        .expect("resize frame");
    assert!(resized.has_graphics());
    assert!(contains(resized.as_bytes(), b"a=p"));
    assert_eq!(resized_bridge.placement_count(), 2);

    let disabled = KittyGraphicsCapabilities::disabled(
        ProbeGeneration::new(7, KITTY_ROUTE).expect("generation"),
        TransferRouteEvidence::new(TransferRoute::Unknown, CapabilityEvidenceRecord::unknown(7)),
    );
    let (_, fallback) = resized_bridge
        .prepare(b"fallback", &resized_plan, Some(&resized_geometry), Some(&disabled))
        .expect("unknown Kitty proof keeps cell output");
    assert_eq!(fallback.as_bytes(), b"fallback");
    assert!(!fallback.has_graphics());

    let generation = ProbeGeneration::new(7, KITTY_ROUTE).expect("generation");
    let (clean, cleanup) = resized_bridge
        .prepare_cleanup_for_generation(b"fallback", usize::MAX, &generation)
        .expect("fallback cleanup");
    assert!(!clean.has_state());
    assert!(contains(cleanup.as_bytes(), b"a=d"));
    assert!(cleanup.as_bytes().ends_with(b"fallback"));
    let (_, idle) = clean
        .prepare_cleanup_for_generation(b"fallback", usize::MAX, &generation)
        .expect("idempotent cleanup");
    assert!(idle.is_empty());

    let observed_fixture = KittyProfileFixture::captured();
    assert_eq!(observed_fixture.state(KittyFeature::Cleanup), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Resize), FixtureState::Supported);
    assert_eq!(observed_fixture.state(KittyFeature::Movement), FixtureState::Supported);
}

#[test]
fn kitty_tier_predicates_use_observed_evidence_and_unknown_optional_features_fail_closed() {
    let media_only = KittyGraphicsCapabilities::supported(
        ProbeGeneration::new(7, KITTY_ROUTE).expect("generation"),
        TransferRouteEvidence::new(TransferRoute::Local, observed(7)),
    );
    assert!(media_only.supports_rgb());
    assert!(media_only.supports_direct_transfer());
    assert!(media_only.supports_media());
    assert!(!media_only.encoding.supports_encoding(GraphicsEncoding::RawRgba));
    assert!(!media_only.encoding.supports_encoding(GraphicsEncoding::Png));
    assert!(!media_only.encoding.supports_compression(GraphicsCompression::Zlib));
    assert!(!media_only.transfer.supports(TransferMedia::Chunked));
    assert!(!media_only.composition.supports(CompositionFeature::StaticComposition));
    assert!(!media_only.composition.supports(CompositionFeature::InteractivePlacement));

    let fixture = KittyProfileFixture::captured();
    let evidence = tier_evidence(&fixture.capture);
    assert!(evidence.input.keyboard.protocol_evidence.enables());
    assert!(evidence.input.keyboard.phases.repeat.state.is_unknown());
    assert!(evidence.input.keyboard.phases.release.state.is_unknown());
    assert!(evidence.input.focus.state.is_unknown());
    assert!(evidence.input.bracketed_paste.state.is_unknown());
    assert!(evidence.input.mouse.motion.state.is_unknown());
    assert!(evidence.input.mouse.pixel.state.is_unknown());
    assert!(evidence.geometry.color_depth().is_none());
    assert!(evidence.geometry.synchronized_output().is_none());
    assert!(evidence.geometry.supports_compositing());
    assert!(evidence.encoding.supports_encoding(GraphicsEncoding::RawRgb));
    assert!(evidence.encoding.supports_encoding(GraphicsEncoding::RawRgba));
    assert!(evidence.encoding.supports_encoding(GraphicsEncoding::Png));
    assert!(evidence.encoding.supports_compression(GraphicsCompression::Zlib));
    assert!(evidence.transfer.supports(TransferMedia::Direct));
    assert!(evidence.transfer.supports(TransferMedia::Chunked));
    assert!(evidence.composition.supports(CompositionFeature::StaticMedia));
    assert!(evidence.composition.static_composition.state.is_unknown());
    assert!(evidence.composition.interactive_placement.state.is_unknown());
    for media in [TransferMedia::File, TransferMedia::TemporaryFile, TransferMedia::SharedMemory] {
        assert!(!evidence.transfer.supports(media));
        assert!(evidence.transfer.get(media).evidence.state.is_unknown());
    }

    let evaluations = TierPolicy::evaluate_all(&evidence);
    assert!(evaluations[0].is_supported());
    assert_eq!(
        evaluations[1].reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::RouteColor)
    );
    assert!(evaluations[2].is_supported());
    assert_eq!(
        evaluations[3].reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::RouteColor)
    );
    assert_eq!(
        evaluations[4].reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::RouteColor)
    );
    assert_eq!(TierPolicy::evaluate(&evidence).tier, Some(CapabilityTier::Media));

    let uncertified = KittyProfileFixture::uncertified();
    assert_eq!(uncertified.certification(), KittyCertification::PhysicalUnavailable);
    assert!(
        KittyFeature::ALL
            .iter()
            .all(|feature| uncertified.state(*feature) == FixtureState::Unknown)
    );
}

#[test]
fn kitty_tier_predicate_removal_downgrades_without_guessing() {
    let capture = KittyProfileFixture::captured().capture;
    let mut no_images = tier_evidence(&capture);
    no_images.route.graphics.images = CapabilityEvidenceRecord::unknown(KITTY_SESSION);
    let decision = CapabilityTier::Media.resolve(&no_images);
    assert_eq!(decision.tier, Some(CapabilityTier::Cell));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::RouteImages)
    );

    let mut no_raw_mode = tier_evidence(&capture);
    assert!(no_raw_mode.route.terminal.clear("raw-mode"));
    let decision = CapabilityTier::Cell.resolve(&no_raw_mode);
    assert_eq!(decision.tier, None);
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::RouteRawMode)
    );

    let mut no_encoding = tier_evidence(&capture);
    no_encoding.encoding = GraphicsCapabilityProfile::unknown(KITTY_SESSION);
    let decision = CapabilityTier::Media.resolve(&no_encoding);
    assert_eq!(decision.tier, Some(CapabilityTier::Cell));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::GraphicsEncoding)
    );

    let mut no_transfer = tier_evidence(&capture);
    no_transfer.transfer = sytui_terminal::TransferCapabilities::from_observations(
        TransferRouteEvidence::new(
            TransferRoute::Unknown,
            CapabilityEvidenceRecord::unknown(KITTY_SESSION),
        ),
        &[],
    );
    let decision = CapabilityTier::Media.resolve(&no_transfer);
    assert_eq!(decision.tier, Some(CapabilityTier::Cell));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::GraphicsTransfer)
    );

    let mut no_media = tier_evidence(&capture);
    no_media.composition = CompositionCapabilities::unknown(KITTY_SESSION);
    let decision = CapabilityTier::Media.resolve(&no_media);
    assert_eq!(decision.tier, Some(CapabilityTier::Cell));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::GraphicsStaticMedia)
    );
}

#[test]
fn static_profile_keeps_generic_kgp_and_optional_operations_independent() {
    let generation = ProbeGeneration::new(7, KITTY_ROUTE).expect("generation");
    let route = TransferRouteEvidence::new(TransferRoute::Local, observed(7));
    let generic = KittyGraphicsCapabilities::supported(generation.clone(), route);
    assert!(generic.supports_media());
    assert!(
        KittyStaticFeature::ALL
            .into_iter()
            .all(|feature| !generic.supports_static_feature(feature))
    );

    let static_graphics = KittyGraphicsCapabilities::supported(generation.clone(), route)
        .with_static_profile(complete_static_profile(generation.clone()));
    assert!(
        KittyStaticFeature::ALL
            .into_iter()
            .all(|feature| static_graphics.supports_static_feature(feature))
    );

    let missing_crop = complete_static_profile(generation.clone())
        .with_evidence(KittyStaticFeature::Crop, CapabilityEvidenceRecord::unknown(7));
    let partial = static_graphics.with_static_profile(missing_crop);
    assert!(!partial.supports_static_feature(KittyStaticFeature::Crop));
    assert!(partial.supports_static_feature(KittyStaticFeature::Placement));
    assert_eq!(partial.generation, generation);
}

#[test]
fn missing_crop_proof_keeps_the_complete_cell_fallback() {
    let plan = frame_plan(1, 10, 5, 80, 80, ClipRect::new(3, 2, 13, 9));
    let geometry = geometry_capabilities(7, TerminalSize::new(10, 5), WindowPixels::new(80, 80));
    let mut graphics = graphics_capabilities(7, true, false);
    graphics.static_profile = graphics
        .static_profile
        .clone()
        .with_evidence(KittyStaticFeature::Crop, CapabilityEvidenceRecord::unknown(7));
    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&graphics))
        .expect("missing crop proof must fall back to cells");

    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
}
