use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CellDimensions, CompositionCapabilities, CompositionFeature,
    GraphicsCapabilityProfile, GraphicsEncoding, InputCapabilities, InputEvent, InputParser,
    KeyboardCapabilities, KittyFrameBridge, KittyFrameGeometry, KittyFramePlacement,
    KittyFramePlan, KittyFrameResource, KittyGraphicsCapabilities, MouseCapabilities,
    ProbeGeneration, TerminalCapabilities, TerminalColorDepth, TerminalRouteCapabilities,
    TerminalTextGeometryCapabilities, TierEvidence, TierPolicy, TransferCapabilities,
    TransferCapabilityObservation, TransferLimits, TransferMedia, TransferReplyExpectation,
    TransferRoute, TransferRouteEvidence, WindowPixels, parse_kitty_reply,
};

const RIO_VERSION: &str = "0.5.27";
const RIO_BUILD: &str = "0.5.27.20260830191917";
const RIO_PLATFORM: &str = "macos-arm64";
const RIO_ROUTE: &str = "rio-v0.5.27-macos-arm64";
const RIO_TAG_COMMIT: &str = "932c1a7d9e07b4db5924f7a0dd689e823c3a1442";
const RIO_FEATURE_COUNT: usize = 15;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RioCertification {
    PhysicalUnavailable,
    PhysicalPtyObserved,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FixtureState {
    Supported,
    Unsupported,
    Unknown,
}

impl FixtureState {
    const fn evidence(self) -> CapabilityEvidence {
        match self {
            Self::Supported => CapabilityEvidence::Supported,
            Self::Unsupported => CapabilityEvidence::Unsupported,
            Self::Unknown => CapabilityEvidence::Unknown,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RioFeature {
    DirectTransfer,
    ResourceIdentity,
    PlacementIdentity,
    PlacementUpdate,
    SourceCrop,
    PixelOffset,
    SignedZOrder,
    TextCoexistence,
    UnicodePlaceholder,
    RelativePlacement,
    Resize,
    Scroll,
    Replacement,
    Deletion,
    Animation,
}

impl RioFeature {
    const ALL: [Self; RIO_FEATURE_COUNT] = [
        Self::DirectTransfer,
        Self::ResourceIdentity,
        Self::PlacementIdentity,
        Self::PlacementUpdate,
        Self::SourceCrop,
        Self::PixelOffset,
        Self::SignedZOrder,
        Self::TextCoexistence,
        Self::UnicodePlaceholder,
        Self::RelativePlacement,
        Self::Resize,
        Self::Scroll,
        Self::Replacement,
        Self::Deletion,
        Self::Animation,
    ];

    const fn index(self) -> usize {
        match self {
            Self::DirectTransfer => 0,
            Self::ResourceIdentity => 1,
            Self::PlacementIdentity => 2,
            Self::PlacementUpdate => 3,
            Self::SourceCrop => 4,
            Self::PixelOffset => 5,
            Self::SignedZOrder => 6,
            Self::TextCoexistence => 7,
            Self::UnicodePlaceholder => 8,
            Self::RelativePlacement => 9,
            Self::Resize => 10,
            Self::Scroll => 11,
            Self::Replacement => 12,
            Self::Deletion => 13,
            Self::Animation => 14,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct RioProfileFixture {
    version: &'static str,
    build: Option<&'static str>,
    platform: &'static str,
    tag_commit: &'static str,
    certification: RioCertification,
    generation: u64,
    features: [FixtureState; RIO_FEATURE_COUNT],
}

impl RioProfileFixture {
    fn uncertified(generation: u64) -> Self {
        Self {
            version: RIO_VERSION,
            build: None,
            platform: RIO_PLATFORM,
            tag_commit: RIO_TAG_COMMIT,
            certification: RioCertification::PhysicalUnavailable,
            generation,
            features: [FixtureState::Unknown; RIO_FEATURE_COUNT],
        }
    }

    fn observed(generation: u64) -> Self {
        Self {
            version: RIO_VERSION,
            build: Some(RIO_BUILD),
            platform: RIO_PLATFORM,
            tag_commit: RIO_TAG_COMMIT,
            certification: RioCertification::PhysicalPtyObserved,
            generation,
            features: [
                FixtureState::Supported,   // direct transfer (RGB and RGBA)
                FixtureState::Supported,   // resource identity
                FixtureState::Supported,   // placement identity
                FixtureState::Supported,   // placement update
                FixtureState::Supported,   // source crop
                FixtureState::Supported,   // pixel offset
                FixtureState::Supported,   // signed z-order
                FixtureState::Unknown,     // text coexistence was not visually proven
                FixtureState::Supported,   // Unicode placeholder acknowledgement
                FixtureState::Unsupported, // relative fields are parsed but not retained
                FixtureState::Unknown,     // PTY resize is not a GUI resize witness
                FixtureState::Unknown,     // text scroll was emitted without a visual witness
                FixtureState::Supported,   // replacement
                FixtureState::Supported,   // placement and resource deletion
                FixtureState::Unsupported, // animation actions returned EINVAL
            ],
        }
    }

    fn state(&self, feature: RioFeature) -> FixtureState {
        self.features[feature.index()]
    }

    fn evidence(&self, feature: RioFeature) -> CapabilityEvidenceRecord {
        CapabilityEvidenceRecord::new(
            self.state(feature).evidence(),
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            self.generation,
            1,
        )
    }

    fn with_feature(mut self, feature: RioFeature, state: FixtureState) -> Self {
        self.features[feature.index()] = state;
        self
    }

    fn graphics(&self) -> KittyGraphicsCapabilities {
        let generation = ProbeGeneration::new(self.generation, RIO_ROUTE)
            .unwrap_or_else(|_| unreachable!("the pinned Rio route is bounded"));
        KittyGraphicsCapabilities::disabled(
            generation,
            TransferRouteEvidence::new(
                TransferRoute::Unknown,
                CapabilityEvidenceRecord::unknown(self.generation),
            ),
        )
    }

    fn encoding(&self) -> GraphicsCapabilityProfile {
        let mut encoding = GraphicsCapabilityProfile::unknown(self.generation);
        for format in [GraphicsEncoding::RawRgb, GraphicsEncoding::RawRgba] {
            let _ = encoding.merge_encoding(format, self.evidence(RioFeature::DirectTransfer));
        }
        encoding
    }

    fn transfer(&self) -> TransferCapabilities {
        let route = TransferRouteEvidence::new(
            TransferRoute::Local,
            self.evidence(RioFeature::DirectTransfer),
        );
        TransferCapabilities::from_observations(
            route,
            &[TransferCapabilityObservation::new(
                TransferMedia::Direct,
                self.evidence(RioFeature::DirectTransfer),
                TransferReplyExpectation::None,
                TransferLimits::default_for(TransferMedia::Direct),
            )],
        )
    }

    fn composition(&self) -> CompositionCapabilities {
        let mut composition = CompositionCapabilities::unknown(self.generation);
        let _ = composition.record(
            CompositionFeature::StaticMedia,
            all(&[
                self.state(RioFeature::DirectTransfer),
                self.state(RioFeature::ResourceIdentity),
                self.state(RioFeature::PlacementIdentity),
            ])
            .evidence(),
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        let _ = composition.record(
            CompositionFeature::StaticComposition,
            all(&[
                self.state(RioFeature::SourceCrop),
                self.state(RioFeature::PixelOffset),
                self.state(RioFeature::SignedZOrder),
                self.state(RioFeature::TextCoexistence),
                self.state(RioFeature::UnicodePlaceholder),
            ])
            .evidence(),
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        let _ = composition.record(
            CompositionFeature::InteractivePlacement,
            all(&[
                self.state(RioFeature::PlacementUpdate),
                self.state(RioFeature::Replacement),
                self.state(RioFeature::Deletion),
            ])
            .evidence(),
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
        );
        composition
    }
}

fn all(states: &[FixtureState]) -> FixtureState {
    if states.is_empty() {
        return FixtureState::Unknown;
    }
    if states.iter().any(|state| *state == FixtureState::Unsupported) {
        FixtureState::Unsupported
    } else if states.iter().all(|state| *state == FixtureState::Supported) {
        FixtureState::Supported
    } else {
        FixtureState::Unknown
    }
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
        Ok(reply) if reply.is_success() => FixtureState::Supported,
        Ok(_) => FixtureState::Unsupported,
        Err(_) => FixtureState::Unknown,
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

fn full_input(generation: u64) -> InputCapabilities {
    let evidence = observed(generation);
    let keyboard = KeyboardCapabilities::kitty_for_session(generation)
        .with_trusted_route()
        .with_modifier_evidence(evidence)
        .unwrap_or_else(|_| unreachable!("keyboard evidence generation"));
    let mouse = MouseCapabilities::pixel_for_session(generation)
        .with_motion_evidence(evidence)
        .unwrap_or_else(|_| unreachable!("mouse evidence generation"));
    InputCapabilities::classic_for_session(generation)
        .with_keyboard(keyboard)
        .unwrap_or_else(|_| unreachable!("keyboard generation"))
        .with_focus(evidence)
        .unwrap_or_else(|_| unreachable!("focus generation"))
        .with_bracketed_paste(evidence)
        .unwrap_or_else(|_| unreachable!("paste generation"))
        .with_mouse(mouse)
        .unwrap_or_else(|_| unreachable!("mouse generation"))
}

fn full_geometry(generation: u64) -> TerminalTextGeometryCapabilities {
    let mut geometry = TerminalTextGeometryCapabilities::new(generation);
    geometry.declare_color_depth(TerminalColorDepth::TrueColor);
    geometry.declare_synchronized_output(true);
    geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
    geometry.observe_window_pixels(WindowPixels::new(80, 80));
    geometry
}

fn rio_tier_evidence(generation: u64) -> TierEvidence {
    let route =
        TerminalRouteCapabilities::from_terminal_for(generation, TerminalCapabilities::supported());
    let transfer = TransferCapabilities::from_observations(
        TransferRouteEvidence::new(
            TransferRoute::Unknown,
            CapabilityEvidenceRecord::unknown(generation),
        ),
        &[],
    );
    TierEvidence::new(
        full_input(generation),
        full_geometry(generation),
        GraphicsCapabilityProfile::unknown(generation),
        transfer,
        CompositionCapabilities::unknown(generation),
        route,
    )
}

fn observed_rio_tier_evidence(fixture: &RioProfileFixture) -> TierEvidence {
    let mut route = TerminalRouteCapabilities::from_terminal_for(
        fixture.generation,
        TerminalCapabilities::supported(),
    );
    route.graphics.images = fixture.evidence(RioFeature::DirectTransfer);
    TierEvidence::new(
        full_input(fixture.generation),
        full_geometry(fixture.generation),
        fixture.encoding(),
        fixture.transfer(),
        fixture.composition(),
        route,
    )
}

fn rio_geometry() -> KittyFrameGeometry {
    KittyFrameGeometry {
        session_generation: 7,
        route_generation: String::from(RIO_ROUTE),
        resize_generation: 1,
        columns: 1,
        rows: 1,
        cell_width: 8,
        cell_height: 16,
        window_width: 80,
        window_height: 80,
    }
}

fn rio_plan() -> KittyFramePlan {
    KittyFramePlan {
        geometry: rio_geometry(),
        resources: vec![KittyFrameResource {
            id: 1,
            generation: 1,
            width: 1,
            height: 1,
            rgba: vec![255; 4],
        }],
        placements: vec![KittyFramePlacement {
            id: 1,
            resource_id: 1,
            resource_generation: 1,
            destination: ClipRect::new(0, 0, 8, 16),
            visible_destination: Some(ClipRect::new(0, 0, 8, 16)),
            crop: None,
            z_index: 0,
            source_order: 0,
            alpha: u8::MAX,
            text_layer: sytui_terminal::PlacementTextLayer::BelowText,
        }],
    }
}

fn admitted_graphics() -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
    let geometry = full_geometry(7);
    let generation = ProbeGeneration::new(7, RIO_ROUTE)
        .unwrap_or_else(|_| unreachable!("pinned route generation"));
    let graphics = KittyGraphicsCapabilities::supported(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, observed(7)),
    );
    (geometry, graphics)
}

#[test]
fn rio_fixture_pins_build_platform_and_keeps_each_feature_uncertified() {
    let fixture = RioProfileFixture::uncertified(7);
    assert_eq!(fixture.version, RIO_VERSION);
    assert_eq!(fixture.build, None);
    assert_eq!(fixture.platform, RIO_PLATFORM);
    assert_eq!(fixture.tag_commit, RIO_TAG_COMMIT);
    assert_eq!(fixture.certification, RioCertification::PhysicalUnavailable);
    assert_eq!(RioFeature::ALL.len(), RIO_FEATURE_COUNT);
    for feature in RioFeature::ALL {
        assert_eq!(fixture.state(feature), FixtureState::Unknown);
    }
}

#[test]
fn rio_physical_pty_probe_classifies_each_pinned_subfeature() {
    let fixture = RioProfileFixture::observed(7);

    assert_eq!(fixture.version, RIO_VERSION);
    assert_eq!(fixture.build, Some(RIO_BUILD));
    assert_eq!(fixture.platform, RIO_PLATFORM);
    assert_eq!(fixture.tag_commit, RIO_TAG_COMMIT);
    assert_eq!(fixture.certification, RioCertification::PhysicalPtyObserved);
    assert_eq!(fixture.state(RioFeature::DirectTransfer), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::ResourceIdentity), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::PlacementIdentity), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::PlacementUpdate), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::SourceCrop), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::PixelOffset), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::SignedZOrder), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::TextCoexistence), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::UnicodePlaceholder), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::RelativePlacement), FixtureState::Unsupported);
    assert_eq!(fixture.state(RioFeature::Resize), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::Scroll), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::Replacement), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::Deletion), FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::Animation), FixtureState::Unsupported);
}

#[test]
fn rio_physical_profile_selects_media_until_capture_correlates_text_alignment() {
    let fixture = RioProfileFixture::observed(7);
    let evidence = observed_rio_tier_evidence(&fixture);
    let decision = TierPolicy::evaluate(&evidence);

    assert_eq!(decision.tier, Some(CapabilityTier::Media));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(sytui_terminal::DowngradeReasonCode::GeometryTextAlignment)
    );
    assert!(evidence.encoding.supports_encoding(GraphicsEncoding::RawRgb));
    assert!(evidence.encoding.supports_encoding(GraphicsEncoding::RawRgba));
    assert!(evidence.transfer.supports(TransferMedia::Direct));
    assert!(evidence.composition.supports(CompositionFeature::StaticMedia));
    assert!(evidence.composition.supports(CompositionFeature::InteractivePlacement));
    assert!(!evidence.composition.supports(CompositionFeature::StaticComposition));
}

#[test]
fn rio_feature_observations_do_not_infer_sibling_features() {
    let fixture = RioProfileFixture::uncertified(7)
        .with_feature(RioFeature::DirectTransfer, FixtureState::Supported);
    assert_eq!(fixture.state(RioFeature::DirectTransfer), FixtureState::Supported);
    for feature in RioFeature::ALL {
        if feature != RioFeature::DirectTransfer {
            assert_eq!(fixture.state(feature), FixtureState::Unknown);
        }
    }
}

#[test]
fn split_kitty_replies_and_animation_operations_stay_independently_classified() {
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b\\"), FixtureState::Supported);
    assert_eq!(parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"), FixtureState::Unsupported);
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b"), FixtureState::Unknown);
    assert_eq!(
        all(&[
            parse_state(b"\x1b_Gi=31;OK\x1b\\"),
            parse_state(b"\x1b_Gi=31;OK\x1b"),
            parse_state(b"\x1b_Gi=31;OK\x1b\\"),
        ]),
        FixtureState::Unknown
    );
    assert_eq!(
        all(&[parse_state(b"\x1b_Gi=31;OK\x1b\\"), parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"),]),
        FixtureState::Unsupported
    );
}

#[test]
fn uncertified_rio_profile_selects_only_the_strongest_complete_fallback_tier() {
    let fixture = RioProfileFixture::uncertified(7);
    let evidence = rio_tier_evidence(fixture.generation);
    let decision = TierPolicy::evaluate(&evidence);

    assert_eq!(decision.tier, Some(CapabilityTier::EnhancedCell));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(sytui_terminal::DowngradeReasonCode::RouteImages)
    );
    assert!(decision.tier.is_none_or(|tier| tier < CapabilityTier::Media));
}

#[test]
fn uncertified_rio_downgrade_cleans_admitted_graphics_before_cell_output() {
    let plan = rio_plan();
    let (geometry, admitted) = admitted_graphics();
    let (bridge, rich_frame) = KittyFrameBridge::new()
        .prepare(b"rich", &plan, Some(&geometry), Some(&admitted))
        .expect("deterministic admitted frame");
    assert!(rich_frame.has_graphics());
    assert!(bridge.has_state());

    let fixture = RioProfileFixture::uncertified(7);
    let (_, fallback) = bridge
        .prepare(b"cells", &plan, Some(&geometry), Some(&fixture.graphics()))
        .expect("uncertified profile keeps cell output");
    assert_eq!(fallback.as_bytes(), b"cells");
    assert!(!fallback.has_graphics());

    let generation = ProbeGeneration::new(7, RIO_ROUTE)
        .unwrap_or_else(|_| unreachable!("pinned route generation"));
    let (clean, cleanup) = bridge
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("cleanup after downgrade");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"cells"));
    assert!(!clean.has_state());

    let (clean, idle) = clean
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("idempotent cleanup");
    assert!(idle.is_empty());
    assert!(!clean.has_state());
}
