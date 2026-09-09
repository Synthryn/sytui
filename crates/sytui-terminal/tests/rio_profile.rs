use serde_json::{Map, Value};
use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CellDimensions, CompositionCapabilities, CompositionFeature,
    GraphicsCapabilityProfile, GraphicsEncoding, InputCapabilities, InputEvent, InputParser,
    KeyboardCapabilities, KittyFrameBridge, KittyFrameGeometry, KittyFramePlacement,
    KittyFramePlan, KittyFrameResource, KittyGraphicsCapabilities, KittyStaticFeature,
    KittyStaticProfile, MouseCapabilities, ProbeGeneration, TerminalCapabilities,
    TerminalColorDepth, TerminalRouteCapabilities, TerminalTextGeometryCapabilities, TierEvidence,
    TierPolicy, TransferCapabilities, TransferCapabilityObservation, TransferLimits, TransferMedia,
    TransferReplyExpectation, TransferRoute, TransferRouteEvidence, WindowPixels,
    parse_kitty_reply,
};

const RIO_VERSION: &str = "0.5.27";
const RIO_BUILD: &str = "0.5.27.20260830191917";
const RIO_PLATFORM: &str = "macos-arm64";
const RIO_ROUTE: &str = "rio-v0.5.27-macos-arm64";
const RIO_TAG_COMMIT: &str = "932c1a7d9e07b4db5924f7a0dd689e823c3a1442";
const RIO_FEATURE_COUNT: usize = 15;
const RIO_PHYSICAL_FIXTURE: &str = include_str!("fixtures/rio_v0_5_27_macos_arm64.json");
const RIO_GENERAL_CAPTURE_SHA256: &str =
    "9f70f375bdd22dc65691a3e502279a845251738fec7e757ef556341213eb40c3";
const RIO_CROP_CAPTURE_SHA256: &str =
    "726cf9e01cd9ddacbcde56cb1b72af52b755e84bbbb58fc5772d079261b90c82";
const RIO_OFFSET_CAPTURE_SHA256: &str =
    "fa5449d1ce87399252e4211e9764b5d0c087d30e7ea3b8eeee1346f9552cf27a";
const RIO_Z_CAPTURE_SHA256: &str =
    "b96e3250d7c8232c1c37269d75ffaa4248cb9fcb318445e40914ce0fd7d92929";
const RIO_PLACEHOLDER_CAPTURE_SHA256: &str =
    "79e9f5ddcb75f925b6eaed85e9e70b4baffa46486534c434f295f20d48ae5496";
const RIO_REPLACEMENT_CAPTURE_SHA256: &str =
    "4a77fc8dcb25f2b3bab76ae9fa43758a886240711aea663719ec21cfa1e65843";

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

    const fn name(self) -> &'static str {
        match self {
            Self::DirectTransfer => "direct-transfer",
            Self::ResourceIdentity => "resource-identity",
            Self::PlacementIdentity => "placement-identity",
            Self::PlacementUpdate => "placement-update",
            Self::SourceCrop => "source-crop",
            Self::PixelOffset => "pixel-offset",
            Self::SignedZOrder => "signed-z-order",
            Self::TextCoexistence => "text-coexistence",
            Self::UnicodePlaceholder => "unicode-placeholder",
            Self::RelativePlacement => "relative-placement",
            Self::Resize => "resize",
            Self::Scroll => "scroll",
            Self::Replacement => "replacement",
            Self::Deletion => "deletion",
            Self::Animation => "animation",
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
            features: rio_physical_fixture_states(),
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

fn rio_physical_fixture() -> Option<Value> {
    serde_json::from_str(RIO_PHYSICAL_FIXTURE).ok()
}

fn rio_fixture_feature(fixture: &Value, feature: RioFeature) -> Option<&Map<String, Value>> {
    fixture.get("features").and_then(Value::as_array).and_then(|features| {
        features.iter().find_map(|entry| {
            (entry.get("name").and_then(Value::as_str) == Some(feature.name()))
                .then(|| entry.as_object())
                .flatten()
        })
    })
}

fn fixture_state(value: &Value, feature: RioFeature) -> Option<FixtureState> {
    match rio_fixture_feature(value, feature)?.get("state").and_then(Value::as_str) {
        Some("supported") => Some(FixtureState::Supported),
        Some("unsupported") => Some(FixtureState::Unsupported),
        Some("unknown") => Some(FixtureState::Unknown),
        Some(_) | None => None,
    }
}

fn rio_physical_fixture_states() -> [FixtureState; RIO_FEATURE_COUNT] {
    let Some(fixture) = rio_physical_fixture() else {
        return [FixtureState::Unknown; RIO_FEATURE_COUNT];
    };
    RioFeature::ALL.map(|feature| fixture_state(&fixture, feature).unwrap_or(FixtureState::Unknown))
}

const fn rio_visual_capture_hash(feature: RioFeature) -> &'static str {
    match feature {
        RioFeature::SourceCrop => RIO_CROP_CAPTURE_SHA256,
        RioFeature::PixelOffset => RIO_OFFSET_CAPTURE_SHA256,
        RioFeature::SignedZOrder => RIO_Z_CAPTURE_SHA256,
        RioFeature::UnicodePlaceholder => RIO_PLACEHOLDER_CAPTURE_SHA256,
        RioFeature::Replacement => RIO_REPLACEMENT_CAPTURE_SHA256,
        RioFeature::DirectTransfer
        | RioFeature::ResourceIdentity
        | RioFeature::PlacementIdentity
        | RioFeature::PlacementUpdate
        | RioFeature::TextCoexistence
        | RioFeature::RelativePlacement
        | RioFeature::Resize
        | RioFeature::Scroll
        | RioFeature::Deletion
        | RioFeature::Animation => RIO_GENERAL_CAPTURE_SHA256,
    }
}

const fn rio_visual_session_id(feature: RioFeature) -> &'static str {
    match feature {
        RioFeature::SourceCrop => "rio-0.5.27-macos-arm64-visual-crop-83821",
        RioFeature::PixelOffset => "rio-0.5.27-macos-arm64-visual-offset-85261",
        RioFeature::SignedZOrder => "rio-0.5.27-macos-arm64-visual-z-85453",
        RioFeature::UnicodePlaceholder => "rio-0.5.27-macos-arm64-visual-placeholder-86153",
        RioFeature::Replacement => "rio-0.5.27-macos-arm64-visual-replacement-2258",
        RioFeature::DirectTransfer
        | RioFeature::ResourceIdentity
        | RioFeature::PlacementIdentity
        | RioFeature::PlacementUpdate
        | RioFeature::TextCoexistence
        | RioFeature::RelativePlacement
        | RioFeature::Resize
        | RioFeature::Scroll
        | RioFeature::Deletion
        | RioFeature::Animation => "rio-0.5.27-macos-arm64-visual-general-66057",
    }
}

const fn rio_visual_capture_is_conclusive(feature: RioFeature) -> bool {
    matches!(feature, RioFeature::SourceCrop | RioFeature::PixelOffset)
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
    let evidence = observed(7);
    let mut graphics = KittyGraphicsCapabilities::supported(
        generation.clone(),
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    graphics.encoding = GraphicsCapabilityProfile::partial(7);
    graphics.static_profile = KittyStaticFeature::ALL
        .into_iter()
        .fold(KittyStaticProfile::unknown(generation), |profile, feature| {
            profile.with_evidence(feature, evidence)
        });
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

fn assert_rio_terminal_fixture(fixture: &Value) {
    let Some(terminal) = fixture.get("terminal").and_then(Value::as_object) else {
        assert!(fixture.get("terminal").is_some(), "Rio fixture terminal identity is missing");
        return;
    };
    let Some(executable) = terminal.get("executable").and_then(Value::as_object) else {
        assert!(terminal.get("executable").is_some(), "Rio fixture executable identity is missing");
        return;
    };
    assert_eq!(fixture.get("schema").and_then(Value::as_str), Some("sytui.rio.pty-evidence.v1"));
    assert_eq!(terminal.get("version").and_then(Value::as_str), Some(RIO_VERSION));
    assert_eq!(terminal.get("bundle_build").and_then(Value::as_str), Some(RIO_BUILD));
    assert_eq!(terminal.get("platform").and_then(Value::as_str), Some(RIO_PLATFORM));
    assert_eq!(terminal.get("route").and_then(Value::as_str), Some(RIO_ROUTE));
    assert_eq!(terminal.get("darwin_release").and_then(Value::as_str), Some("25.2.0"));
    assert_eq!(terminal.get("source_tag").and_then(Value::as_str), Some("v0.5.27"));
    assert_eq!(terminal.get("source_commit").and_then(Value::as_str), Some(RIO_TAG_COMMIT));
    assert_eq!(
        executable.get("path").and_then(Value::as_str),
        Some("/Applications/rio.app/Contents/MacOS/rio")
    );
    assert_eq!(executable.get("cli_path").and_then(Value::as_str), Some("/opt/homebrew/bin/rio"));
    assert_eq!(
        executable.get("sha256").and_then(Value::as_str),
        Some("951c9b510141b3ce33bcedb55de27bde4317c84df429a10d72a9c66811bfa6f2")
    );
}

fn assert_rio_session_fixture(fixture: &Value) {
    let Some(session) = fixture.get("session").and_then(Value::as_object) else {
        assert!(fixture.get("session").is_some(), "Rio fixture session identity is missing");
        return;
    };
    assert_eq!(session.get("id").and_then(Value::as_str), Some("rio-0.5.27-macos-arm64-pty-7"));
    assert_eq!(session.get("generation").and_then(Value::as_u64), Some(7));
    assert_eq!(session.get("term").and_then(Value::as_str), Some("xterm-rio"));
    assert_eq!(session.get("term_program").and_then(Value::as_str), Some("rio"));
    assert_eq!(session.get("term_program_version").and_then(Value::as_str), Some(RIO_VERSION));
    assert_eq!(
        session.get("trace_sha256").and_then(Value::as_str),
        Some("cc4bb4018e467a47e8bb494732136a37ccb194043c76490906fbb4c913d83988")
    );
    assert_eq!(session["geometry"]["columns"].as_u64(), Some(99));
    assert_eq!(session["geometry"]["rows"].as_u64(), Some(26));
    assert_eq!(session["geometry_after_resize"]["columns"].as_u64(), Some(72));
    assert_eq!(session["geometry_after_resize"]["rows"].as_u64(), Some(18));
}

fn assert_rio_visual_witnesses(fixture: &Value) {
    let Some(witnesses) = fixture.get("visual_witnesses").and_then(Value::as_object) else {
        assert!(fixture.get("visual_witnesses").is_some(), "Rio visual witnesses are missing");
        return;
    };
    for (name, file, hash, session_id, conclusive) in [
        (
            "general",
            "rio-visual-capture9-window.png",
            RIO_GENERAL_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-general-66057",
            false,
        ),
        (
            "crop",
            "rio-feature-crop.png",
            RIO_CROP_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-crop-83821",
            true,
        ),
        (
            "offset",
            "rio-feature-offset.png",
            RIO_OFFSET_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-offset-85261",
            true,
        ),
        (
            "z",
            "rio-feature-z.png",
            RIO_Z_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-z-85453",
            false,
        ),
        (
            "placeholder",
            "rio-feature-placeholder.png",
            RIO_PLACEHOLDER_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-placeholder-86153",
            false,
        ),
        (
            "replacement",
            "rio-feature-replacement3b.png",
            RIO_REPLACEMENT_CAPTURE_SHA256,
            "rio-0.5.27-macos-arm64-visual-replacement-2258",
            false,
        ),
    ] {
        let witness = witnesses.get(name).and_then(Value::as_object);
        assert!(witness.is_some(), "missing Rio visual witness {name}");
        if let Some(witness) = witness {
            assert_eq!(witness.get("file").and_then(Value::as_str), Some(file));
            assert_eq!(witness.get("sha256").and_then(Value::as_str), Some(hash));
            assert_eq!(witness.get("session_id").and_then(Value::as_str), Some(session_id));
            assert_eq!(witness.get("conclusive").and_then(Value::as_bool), Some(conclusive));
            assert!(witness.get("observation").and_then(Value::as_str).is_some());
        }
    }
}

fn assert_rio_feature_fixture(fixture: &Value) {
    let Some(features) = fixture.get("features").and_then(Value::as_array) else {
        assert!(fixture.get("features").is_some(), "Rio feature vector is missing");
        return;
    };
    assert_eq!(features.len(), RIO_FEATURE_COUNT);
    let observed = RioProfileFixture::observed(7);
    for (index, feature) in RioFeature::ALL.into_iter().enumerate() {
        assert_eq!(features[index].get("name").and_then(Value::as_str), Some(feature.name()));
        let entry = rio_fixture_feature(fixture, feature);
        assert!(entry.is_some(), "missing Rio feature {}", feature.name());
        let Some(entry) = entry else { continue };
        assert_eq!(entry.get("name").and_then(Value::as_str), Some(feature.name()));
        assert_eq!(
            entry.get("protocol_session_id").and_then(Value::as_str),
            Some("rio-0.5.27-macos-arm64-pty-7")
        );
        assert_eq!(
            entry.get("visual_session_id").and_then(Value::as_str),
            Some(rio_visual_session_id(feature))
        );
        assert_eq!(entry.get("session_id").and_then(Value::as_str), None);
        assert_eq!(fixture_state(fixture, feature), Some(observed.state(feature)));
        let requests = entry.get("requests").and_then(Value::as_array);
        assert!(requests.is_some(), "{} has no request vector", feature.name());
        if let Some(requests) = requests {
            assert!(!requests.is_empty(), "{} has no protocol witness", feature.name());
            for request in requests {
                assert!(request.get("control").and_then(Value::as_str).is_some());
                assert!(request.get("response").and_then(Value::as_str).is_some());
                assert!(request.get("state").and_then(Value::as_str).is_some());
                assert!(request.get("payload").is_none(), "raw payload leaked into fixture");
            }
        }
        let visual = entry.get("visual").and_then(Value::as_object);
        assert!(visual.is_some(), "{} has no visual witness", feature.name());
        if let Some(visual) = visual {
            let hash = visual.get("capture_sha256").and_then(Value::as_str);
            assert_eq!(hash, Some(rio_visual_capture_hash(feature)));
            if let Some(hash) = hash {
                assert_eq!(hash.len(), 64);
                assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
            }
            assert!(visual.get("observation").and_then(Value::as_str).is_some());
            assert_eq!(
                visual.get("conclusive").and_then(Value::as_bool),
                Some(rio_visual_capture_is_conclusive(feature))
            );
        }
        if feature == RioFeature::RelativePlacement {
            let source = entry.get("source").and_then(Value::as_object);
            assert!(source.is_some(), "relative placement source witness is missing");
            if let Some(source) = source {
                assert_eq!(source.get("commit").and_then(Value::as_str), Some(RIO_TAG_COMMIT));
                assert_eq!(
                    source.get("path").and_then(Value::as_str),
                    Some("rio-vt/src/ansi/graphics.rs")
                );
                assert!(source.get("observation").and_then(Value::as_str).is_some());
            }
        }
        if feature == RioFeature::Deletion {
            assert_rio_deletion_fixture(entry);
        }
    }
}

fn assert_rio_cleanup_fixture(fixture: &Value) {
    let Some(cleanup) = fixture.get("cleanup").and_then(Value::as_object) else {
        assert!(fixture.get("cleanup").is_some(), "Rio cleanup witness is missing");
        return;
    };
    assert_eq!(
        cleanup.get("trace_sha256").and_then(Value::as_str),
        Some("cc4bb4018e467a47e8bb494732136a37ccb194043c76490906fbb4c913d83988")
    );
    assert_eq!(cleanup["post_state"]["marker"].as_str(), Some("RIO-CLEANUP-COMPLETE"));
    assert_eq!(cleanup["post_state"]["stale_graphics"].as_bool(), Some(false));
    assert_eq!(cleanup["requests"][0]["control"].as_str(), Some("ESC[2J ESC[H"));
}

fn assert_rio_deletion_fixture(feature: &Map<String, Value>) {
    assert_eq!(feature.get("state").and_then(Value::as_str), Some("unknown"));
    let requests = feature["requests"].as_array();
    assert!(requests.is_some(), "Rio deletion requests are missing");
    let Some(requests) = requests else { return };
    let mut saw_image_free = false;
    let mut saw_placement_delete = false;
    for request in requests {
        let control = request["control"].as_str();
        assert!(control.is_some(), "Rio deletion control is missing");
        let Some(control) = control else { return };
        if control.contains(",d=I") {
            saw_image_free = true;
            continue;
        }
        if control.starts_with("a=d,") {
            saw_placement_delete = true;
            assert!(control.contains("i=101"));
            assert!(control.contains("p="));
            assert!(control.ends_with(",d=i"));
            assert_eq!(request["state"].as_str(), Some("not-applicable"));
        }
    }
    assert!(saw_placement_delete);
    assert!(saw_image_free);
    let visual = feature["visual"].as_object();
    assert!(visual.is_some(), "Rio deletion visual witness is missing");
    let Some(visual) = visual else { return };
    assert_eq!(visual.get("conclusive").and_then(Value::as_bool), Some(false));
}

#[test]
fn rio_physical_fixture_is_bound_to_exact_runtime_and_witnesses() {
    let fixture = rio_physical_fixture();
    assert!(fixture.is_some(), "the checked-in Rio physical evidence fixture is invalid JSON");
    if let Some(fixture) = fixture {
        assert_rio_terminal_fixture(&fixture);
        assert_rio_session_fixture(&fixture);
        assert_rio_visual_witnesses(&fixture);
        assert_rio_feature_fixture(&fixture);
        assert_rio_cleanup_fixture(&fixture);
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
    assert_eq!(fixture.state(RioFeature::SignedZOrder), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::TextCoexistence), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::UnicodePlaceholder), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::RelativePlacement), FixtureState::Unsupported);
    assert_eq!(fixture.state(RioFeature::Resize), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::Scroll), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::Replacement), FixtureState::Unknown);
    assert_eq!(fixture.state(RioFeature::Deletion), FixtureState::Unknown);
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
    assert!(!evidence.composition.supports(CompositionFeature::InteractivePlacement));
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
