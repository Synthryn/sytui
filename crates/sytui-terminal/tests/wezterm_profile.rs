use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CellDimensions, CompositionCapabilities, CompositionFeature,
    GeometryConfidence, GraphicsCapabilityProfile, InputCapabilities, InputEvent, InputParser,
    KeyboardCapabilities, KittyFrameBridge, KittyFrameGeometry, KittyFramePlacement,
    KittyFramePlan, KittyFrameResource, KittyGraphicsCapabilities, KittyStackingBounds,
    KittyStackingEntry, KittyStackingKind, MouseCapabilities, ProbeGeneration,
    TerminalCapabilities, TerminalColorDepth, TerminalRouteCapabilities, TerminalSize,
    TerminalTextGeometryCapabilities, TierEvidence, TierPolicy, TransferCapabilities,
    TransferCapabilityObservation, TransferLimits, TransferMedia, TransferReplyExpectation,
    TransferRoute, TransferRouteEvidence, WindowPixels, lower_kitty_stacking, parse_kitty_reply,
};

const WEZTERM_PLATFORM: &str = "macos-arm64";
const WEZTERM_ROUTE: &str = "wezterm-20240203-110809-5046fc22-macos-arm64";
const WEZTERM_VERSION: Option<&str> = Some("20240203-110809-5046fc22");
const WEZTERM_FEATURE_COUNT: usize = 15;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum WezTermCertification {
    PhysicalUnavailable,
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
enum WezTermFeature {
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

impl WezTermFeature {
    const ALL: [Self; WEZTERM_FEATURE_COUNT] = [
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
struct WezTermProfileFixture {
    identity_hint: &'static str,
    version: Option<&'static str>,
    platform: &'static str,
    certification: WezTermCertification,
    generation: u64,
    features: [FixtureState; WEZTERM_FEATURE_COUNT],
}

impl WezTermProfileFixture {
    fn uncertified(generation: u64) -> Self {
        Self {
            identity_hint: "WezTerm",
            version: WEZTERM_VERSION,
            platform: WEZTERM_PLATFORM,
            certification: WezTermCertification::PhysicalUnavailable,
            generation,
            features: [FixtureState::Unknown; WEZTERM_FEATURE_COUNT],
        }
    }

    fn state(&self, feature: WezTermFeature) -> FixtureState {
        self.features[feature.index()]
    }

    fn with_feature(mut self, feature: WezTermFeature, state: FixtureState) -> Self {
        self.features[feature.index()] = state;
        self
    }

    fn composition(&self) -> CompositionCapabilities {
        let generation = self.generation;
        let mut composition = CompositionCapabilities::unknown(generation);
        let _ = composition.record(
            CompositionFeature::StaticMedia,
            self.static_media_state().evidence(),
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
        let _ = composition.record(
            CompositionFeature::StaticComposition,
            self.static_composition_state().evidence(),
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
        let _ = composition.record(
            CompositionFeature::InteractivePlacement,
            self.state(WezTermFeature::PlacementUpdate).evidence(),
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
        composition
    }

    fn static_media_state(&self) -> FixtureState {
        all(&[
            self.state(WezTermFeature::DirectTransfer),
            self.state(WezTermFeature::ResourceIdentity),
        ])
    }

    fn static_composition_state(&self) -> FixtureState {
        all(&[
            self.static_media_state(),
            self.state(WezTermFeature::PlacementIdentity),
            self.state(WezTermFeature::SourceCrop),
            self.state(WezTermFeature::PixelOffset),
            self.state(WezTermFeature::SignedZOrder),
            self.state(WezTermFeature::TextCoexistence),
            self.state(WezTermFeature::UnicodePlaceholder),
            self.state(WezTermFeature::RelativePlacement),
        ])
    }

    fn graphics(&self) -> KittyGraphicsCapabilities {
        let generation = ProbeGeneration::new(self.generation, WEZTERM_ROUTE)
            .unwrap_or_else(|_| unreachable!("bounded WezTerm route"));
        KittyGraphicsCapabilities::disabled(
            generation,
            TransferRouteEvidence::new(
                TransferRoute::Unknown,
                CapabilityEvidenceRecord::unknown(self.generation),
            ),
        )
    }

    fn tier_evidence(&self, route_images: bool) -> TierEvidence {
        let generation = self.generation;
        let mut route = TerminalRouteCapabilities::from_terminal_for(
            generation,
            TerminalCapabilities::supported(),
        );
        let (transfer_route, route_evidence) = if route_images {
            let evidence = observed(generation);
            route.graphics.images = evidence;
            (TransferRoute::Local, evidence)
        } else {
            (TransferRoute::Unknown, CapabilityEvidenceRecord::unknown(generation))
        };
        let transfer_evidence = TransferCapabilityObservation::new(
            TransferMedia::Direct,
            route_evidence,
            TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        );
        let transfer = if route_images {
            TransferCapabilities::from_observations(
                TransferRouteEvidence::new(transfer_route, route_evidence),
                &[transfer_evidence],
            )
        } else {
            TransferCapabilities::from_observations(
                TransferRouteEvidence::new(transfer_route, route_evidence),
                &[],
            )
        };
        TierEvidence::new(
            full_input(generation),
            full_geometry(generation),
            if route_images {
                GraphicsCapabilityProfile::partial(generation)
            } else {
                GraphicsCapabilityProfile::unknown(generation)
            },
            transfer,
            self.composition(),
            route,
        )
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

fn captured(generation: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::Capture,
        CapabilityConfidence::Observed,
        generation,
        2,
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
    geometry.observe_window_pixels(WindowPixels::new(160, 64));
    assert_eq!(
        geometry.reconcile_with_size(TerminalSize::new(20, 4)),
        GeometryConfidence::Observed
    );
    assert!(geometry.observe_native_text_alignment(1, captured(generation)));
    geometry
}

fn admitted_graphics() -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
    let geometry = full_geometry(7);
    let generation = ProbeGeneration::new(7, WEZTERM_ROUTE)
        .unwrap_or_else(|_| unreachable!("bounded WezTerm route"));
    let evidence = observed(7);
    let mut graphics = KittyGraphicsCapabilities::supported(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    graphics.composition.static_composition = evidence;
    (geometry, graphics)
}

fn static_poc_fixture() -> WezTermProfileFixture {
    let supported = parse_state(b"\x1b_Gi=31;OK\x1b\\");
    WezTermProfileFixture::uncertified(7)
        .with_feature(WezTermFeature::DirectTransfer, supported)
        .with_feature(WezTermFeature::ResourceIdentity, supported)
        .with_feature(WezTermFeature::PlacementIdentity, supported)
        .with_feature(WezTermFeature::SourceCrop, supported)
        .with_feature(WezTermFeature::PixelOffset, supported)
        .with_feature(WezTermFeature::SignedZOrder, supported)
        .with_feature(WezTermFeature::TextCoexistence, supported)
        .with_feature(WezTermFeature::UnicodePlaceholder, supported)
        .with_feature(WezTermFeature::RelativePlacement, supported)
}

fn wezterm_plan() -> KittyFramePlan {
    KittyFramePlan {
        geometry: KittyFrameGeometry {
            session_generation: 7,
            route_generation: String::from(WEZTERM_ROUTE),
            resize_generation: 1,
            columns: 20,
            rows: 4,
            cell_width: 8,
            cell_height: 16,
            window_width: 160,
            window_height: 64,
        },
        resources: vec![
            KittyFrameResource { id: 1, generation: 1, width: 4, height: 4, rgba: vec![255; 64] },
            KittyFrameResource { id: 2, generation: 1, width: 2, height: 2, rgba: vec![128; 16] },
        ],
        placements: vec![
            KittyFramePlacement {
                id: 1,
                resource_id: 1,
                resource_generation: 1,
                destination: ClipRect::new(8, 16, 16, 16),
                visible_destination: Some(ClipRect::new(8, 16, 16, 16)),
                crop: Some(sytui_terminal::CropRect::new(1, 1, 2, 2)),
                z_index: 1,
                source_order: 0,
                alpha: u8::MAX,
                text_layer: sytui_terminal::PlacementTextLayer::AboveText,
            },
            KittyFramePlacement {
                id: 2,
                resource_id: 2,
                resource_generation: 1,
                destination: ClipRect::new(24, 0, 8, 16),
                visible_destination: Some(ClipRect::new(24, 0, 8, 16)),
                crop: None,
                z_index: 2,
                source_order: 1,
                alpha: u8::MAX,
                text_layer: sytui_terminal::PlacementTextLayer::AboveText,
            },
        ],
    }
}

#[test]
fn wezterm_fixture_pins_profile_without_identity_inference() {
    let fixture = WezTermProfileFixture::uncertified(7);
    assert_eq!(fixture.identity_hint, "WezTerm");
    assert_eq!(fixture.version, WEZTERM_VERSION);
    assert_eq!(fixture.platform, WEZTERM_PLATFORM);
    assert_eq!(fixture.certification, WezTermCertification::PhysicalUnavailable);
    assert_eq!(WezTermFeature::ALL.len(), WEZTERM_FEATURE_COUNT);
    for feature in WezTermFeature::ALL {
        assert_eq!(fixture.state(feature), FixtureState::Unknown);
    }
    let decision = TierPolicy::evaluate(&fixture.tier_evidence(false));
    assert_eq!(decision.tier, Some(CapabilityTier::EnhancedCell));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(sytui_terminal::DowngradeReasonCode::RouteImages)
    );
}

#[test]
fn split_kitty_replies_keep_static_cases_independent_from_animation_and_updates() {
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b\\"), FixtureState::Supported);
    assert_eq!(parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"), FixtureState::Unsupported);
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b"), FixtureState::Unknown);

    let fixture = static_poc_fixture();
    assert_eq!(fixture.static_composition_state(), FixtureState::Supported);
    assert_eq!(fixture.state(WezTermFeature::PlacementUpdate), FixtureState::Unknown);
    assert_eq!(fixture.state(WezTermFeature::Animation), FixtureState::Unknown);
    let composition = fixture.composition();
    assert!(composition.supports(CompositionFeature::StaticMedia));
    assert!(composition.supports(CompositionFeature::StaticComposition));
    assert!(!composition.supports(CompositionFeature::InteractivePlacement));

    let decision = TierPolicy::evaluate(&fixture.tier_evidence(true));
    assert_eq!(decision.tier, Some(CapabilityTier::CompositedMedia));
    assert_eq!(
        decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(sytui_terminal::DowngradeReasonCode::GraphicsInteractivePlacement)
    );
}

#[test]
fn static_frame_preserves_text_layers_crop_offsets_and_order() {
    let plan = wezterm_plan();
    let (geometry, graphics) = admitted_graphics();
    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&geometry), Some(&graphics))
        .expect("static compositor fixture frame");
    let bytes = frame.as_bytes();
    let first = bytes
        .windows(b"\x1b[2;2H".len())
        .position(|window| window == b"\x1b[2;2H")
        .expect("first text-layer placement");
    let above = bytes
        .windows(b"\x1b[1;4H".len())
        .position(|window| window == b"\x1b[1;4H")
        .expect("above-text placement");
    assert!(first < above);
    assert!(bytes.windows(3).any(|window| window == b"z=1"));
    assert!(bytes.windows(3).any(|window| window == b"z=2"));
    assert!(bytes.windows(15).any(|window| window == b"x=1,y=1,w=2,h=2"));
    assert!(bytes.windows(4).filter(|window| *window == b"a=t,").count() == 2);
    assert!(bytes.ends_with(b"cells"));
}

#[test]
fn unknown_profile_downgrades_below_text_instead_of_reordering() {
    let plan = lower_kitty_stacking([
        KittyStackingEntry::from_stacking(
            1,
            KittyStackingKind::Image,
            -1,
            0,
            0,
            u8::MAX,
            KittyStackingBounds::new(0, 0, 1, 1),
        )
        .below_text(),
        KittyStackingEntry::from_stacking(
            2,
            KittyStackingKind::Image,
            1,
            1,
            1,
            u8::MAX,
            KittyStackingBounds::new(1, 0, 1, 1),
        )
        .above_text(),
    ])
    .expect("bounded stacking fixture");

    assert_eq!(plan.entries().iter().map(|entry| entry.identity).collect::<Vec<_>>(), vec![2]);
    assert_eq!(plan.promoted_image_ids().collect::<Vec<_>>(), vec![1]);
    assert!(plan.requires_cell_fallback());
}

#[test]
fn profile_downgrade_cleans_admitted_graphics_before_cell_fallback() {
    let plan = wezterm_plan();
    let (geometry, graphics) = admitted_graphics();
    let (bridge, rich) = KittyFrameBridge::new()
        .prepare(b"rich", &plan, Some(&geometry), Some(&graphics))
        .expect("admitted static frame");
    assert!(rich.has_graphics());
    assert!(bridge.has_state());

    let profile = WezTermProfileFixture::uncertified(7);
    let (_, fallback) = bridge
        .prepare(b"cells", &plan, Some(&geometry), Some(&profile.graphics()))
        .expect("profile downgrade keeps cells");
    assert_eq!(fallback.as_bytes(), b"cells");

    let generation = ProbeGeneration::new(7, WEZTERM_ROUTE)
        .unwrap_or_else(|_| unreachable!("bounded WezTerm route"));
    let (clean, cleanup) = bridge
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("cleanup after profile downgrade");
    let cleanup_bytes = cleanup.as_bytes();
    assert!(cleanup_bytes.windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup_bytes.windows(3).any(|window| window == b"d=I"));
    assert!(cleanup_bytes.ends_with(b"cells"));
    assert!(!clean.has_state());

    let (clean, idle) = clean
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("cleanup is idempotent");
    assert!(idle.is_empty());
    assert!(!clean.has_state());
}
