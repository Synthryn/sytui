use std::collections::BTreeMap;

use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CellDimensions, CompositionCapabilities, GeometryConfidence,
    GraphicsCapabilityProfile, InputCapabilities, InputEvent, InputParser, KeyboardCapabilities,
    KittyFrameBridge, KittyFrameGeometry, KittyFramePlacement, KittyFramePlan, KittyFrameResource,
    KittyGraphicsCapabilities, KittyProbeReply, MouseCapabilities, ProbeGeneration,
    TerminalColorDepth, TerminalRouteCapabilities, TerminalRouteHop, TerminalRouteStack,
    TerminalSize, TerminalTextGeometryCapabilities, TierEvidence, TierFailureCode, TierPolicy,
    TransferCapabilities, TransferCapabilityObservation, TransferLimits, TransferMedia,
    TransferReplyExpectation, TransferRoute, TransferRouteEvidence, WindowPixels,
    parse_kitty_reply,
};

const PHYSICAL_CAPTURE: &str =
    include_str!("fixtures/zellij-0.45.1-over-kitty-0.48.1-macos-arm64.txt");
const ZELLIJ_VERSION: &str = "0.45.1";
const KITTY_VERSION: &str = "0.48.1";
const PLATFORM: &str = "macos-arm64";
const ROUTE: &str = "zellij-v0.45.1-over-kitty-v0.48.1-macos-arm64";
const SESSION_GENERATION: u64 = 1;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CaptureSource {
    Physical,
    Unavailable,
}

impl CaptureSource {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "physical" => Ok(Self::Physical),
            "unavailable" => Ok(Self::Unavailable),
            other => Err(format!("unknown capture source {other:?}")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum FixtureState {
    Supported,
    Unsupported,
    Unknown,
}

impl FixtureState {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "supported" | "received" => Ok(Self::Supported),
            "unsupported" | "rejected" => Ok(Self::Unsupported),
            "unknown" | "quiet" | "not-exercised" | "not-observed" => Ok(Self::Unknown),
            other => Err(format!("unknown capture result {other:?}")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Feature {
    Placement,
    ForcedCell,
    PaneCreate,
    PaneScroll,
    PaneMove,
    PaneResize,
    PaneStack,
    PaneTeardown,
    PlacementTeardown,
    ImageTeardown,
}

impl Feature {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "placement" => Ok(Self::Placement),
            "forced-cell" => Ok(Self::ForcedCell),
            "pane-create" => Ok(Self::PaneCreate),
            "pane-scroll" => Ok(Self::PaneScroll),
            "pane-move" => Ok(Self::PaneMove),
            "pane-resize" => Ok(Self::PaneResize),
            "pane-stack" => Ok(Self::PaneStack),
            "pane-teardown" => Ok(Self::PaneTeardown),
            "placement-teardown" => Ok(Self::PlacementTeardown),
            "image-teardown" => Ok(Self::ImageTeardown),
            other => Err(format!("unknown capture feature {other:?}")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RecordKind {
    Query,
    Operation,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CaptureRecord {
    kind: RecordKind,
    feature: Option<Feature>,
    id: String,
    generation: u64,
    route: String,
    request: Vec<u8>,
    reply: Vec<u8>,
    state: FixtureState,
    details: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct TraceRecord {
    step: String,
    generation: u64,
    route: String,
    state: FixtureState,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum VisualState {
    Observed,
    NotObserved,
    Unknown,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct Capture {
    source: CaptureSource,
    profile: String,
    version: String,
    platform: String,
    outer_profile: String,
    outer_version: String,
    route: String,
    generation: u64,
    pty_rows: u16,
    pty_columns: u16,
    window_width: u32,
    window_height: u32,
    dpi: u16,
    traces: Vec<TraceRecord>,
    records: Vec<CaptureRecord>,
    visual: VisualState,
    text_marker: Option<String>,
}

impl Capture {
    fn parse(input: &str) -> Result<Self, String> {
        let mut source = None;
        let mut profile = None;
        let mut version = None;
        let mut platform = None;
        let mut outer_profile = None;
        let mut outer_version = None;
        let mut route = None;
        let mut generation = None;
        let mut pty_rows = None;
        let mut pty_columns = None;
        let mut window_width = None;
        let mut window_height = None;
        let mut dpi = None;
        let mut traces = Vec::new();
        let mut records = Vec::new();
        let mut visual = VisualState::Unknown;
        let mut text_marker = None;

        for (line_number, line) in input.lines().enumerate() {
            if line.trim().is_empty() {
                continue;
            }
            let mut words = line.split_whitespace();
            let record_type =
                words.next().ok_or_else(|| format!("capture line {} is empty", line_number + 1))?;
            let fields = words
                .map(|field| {
                    field.split_once('=').ok_or_else(|| {
                        format!("capture line {} has malformed field {field:?}", line_number + 1)
                    })
                })
                .collect::<Result<BTreeMap<_, _>, _>>()?;

            match record_type {
                "capture" => {
                    source = Some(CaptureSource::parse(required(&fields, "source")?)?);
                    profile = Some(required(&fields, "profile")?.to_owned());
                    version = Some(required(&fields, "version")?.to_owned());
                    platform = Some(required(&fields, "platform")?.to_owned());
                    outer_profile = Some(required(&fields, "outer_profile")?.to_owned());
                    outer_version = Some(required(&fields, "outer_version")?.to_owned());
                    route = Some(required(&fields, "route")?.to_owned());
                    generation = Some(parse_u64(&fields, "generation")?);
                    pty_rows = Some(parse_u16(&fields, "pty_rows")?);
                    pty_columns = Some(parse_u16(&fields, "pty_columns")?);
                    window_width = Some(parse_u32(&fields, "window_width")?);
                    window_height = Some(parse_u32(&fields, "window_height")?);
                    dpi = Some(parse_u16(&fields, "dpi")?);
                }
                "trace" => traces.push(TraceRecord {
                    step: required(&fields, "step")?.to_owned(),
                    generation: parse_u64(&fields, "generation")?,
                    route: required(&fields, "route")?.to_owned(),
                    state: fields
                        .get("result")
                        .map_or(Ok(FixtureState::Supported), |value| FixtureState::parse(value))?,
                }),
                "query" => records.push(parse_record(&fields, RecordKind::Query, None)?),
                "operation" => records.push(parse_record(
                    &fields,
                    RecordKind::Operation,
                    Some(Feature::parse(required(&fields, "feature")?)?),
                )?),
                "visual" => {
                    visual = match required(&fields, "result")? {
                        "observed" => VisualState::Observed,
                        "not-observed" => VisualState::NotObserved,
                        _ => VisualState::Unknown,
                    };
                }
                "text" => {
                    if required(&fields, "result")? == "observed" {
                        text_marker = fields.get("marker").copied().map(str::to_owned);
                    }
                }
                other => return Err(format!("unknown capture record type {other:?}")),
            }
        }

        Ok(Self {
            source: source.ok_or_else(|| "capture source is missing".to_owned())?,
            profile: profile.ok_or_else(|| "capture profile is missing".to_owned())?,
            version: version.ok_or_else(|| "capture version is missing".to_owned())?,
            platform: platform.ok_or_else(|| "capture platform is missing".to_owned())?,
            outer_profile: outer_profile
                .ok_or_else(|| "outer capture profile is missing".to_owned())?,
            outer_version: outer_version
                .ok_or_else(|| "outer capture version is missing".to_owned())?,
            route: route.ok_or_else(|| "capture route is missing".to_owned())?,
            generation: generation.ok_or_else(|| "capture generation is missing".to_owned())?,
            pty_rows: pty_rows.ok_or_else(|| "capture rows are missing".to_owned())?,
            pty_columns: pty_columns.ok_or_else(|| "capture columns are missing".to_owned())?,
            window_width: window_width.ok_or_else(|| "capture width is missing".to_owned())?,
            window_height: window_height.ok_or_else(|| "capture height is missing".to_owned())?,
            dpi: dpi.ok_or_else(|| "capture dpi is missing".to_owned())?,
            traces,
            records,
            visual,
            text_marker,
        })
    }

    fn generation(&self) -> ProbeGeneration {
        ProbeGeneration::new(self.generation, self.route.clone())
            .unwrap_or_else(|_| unreachable!("fixture route is bounded"))
    }

    fn query(&self) -> Option<&CaptureRecord> {
        if self.source != CaptureSource::Physical {
            return None;
        }
        let generation = self.generation();
        self.records.iter().find(|record| {
            record.kind == RecordKind::Query && record.id == "17" && current(record, &generation)
        })
    }

    fn operation(&self, feature: Feature, id: &str) -> Option<&CaptureRecord> {
        if self.source != CaptureSource::Physical {
            return None;
        }
        let generation = self.generation();
        self.records.iter().find(|record| {
            record.kind == RecordKind::Operation
                && record.feature == Some(feature)
                && record.id == id
                && current(record, &generation)
        })
    }

    fn query_state(&self) -> FixtureState {
        self.query().map_or(FixtureState::Unknown, |record| parse_reply_state(&record.reply))
    }

    fn operation_state(&self, feature: Feature, id: &str) -> FixtureState {
        self.operation(feature, id).map_or(FixtureState::Unknown, |record| record.state)
    }

    fn placement_outcome(&self) -> PlacementOutcome {
        match self.operation_state(Feature::Placement, "1") {
            FixtureState::Supported => PlacementOutcome::Survived,
            FixtureState::Unsupported => PlacementOutcome::Downgraded,
            FixtureState::Unknown => PlacementOutcome::Unknown,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum PlacementOutcome {
    Survived,
    Downgraded,
    Unknown,
}

fn parse_record(
    fields: &BTreeMap<&str, &str>,
    kind: RecordKind,
    feature: Option<Feature>,
) -> Result<CaptureRecord, String> {
    let details = fields
        .iter()
        .filter(|(key, _)| {
            !matches!(
                **key,
                "kind" | "feature" | "id" | "generation" | "route" | "request" | "reply" | "result"
            )
        })
        .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
        .collect();
    Ok(CaptureRecord {
        kind,
        feature,
        id: required(fields, "id")?.to_owned(),
        generation: parse_u64(fields, "generation")?,
        route: required(fields, "route")?.to_owned(),
        request: parse_hex(fields.get("request").copied().unwrap_or_default())?,
        reply: parse_hex(fields.get("reply").copied().unwrap_or_default())?,
        state: FixtureState::parse(required(fields, "result")?)?,
        details,
    })
}

fn required<'a>(fields: &'a BTreeMap<&str, &str>, key: &str) -> Result<&'a str, String> {
    fields.get(key).copied().ok_or_else(|| format!("capture field {key:?} is missing"))
}

fn parse_u16(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u16, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u16"))
}

fn parse_u32(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u32, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u32"))
}

fn parse_u64(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u64, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u64"))
}

fn parse_hex(value: &str) -> Result<Vec<u8>, String> {
    if value.len() % 2 != 0 {
        return Err(format!("hex value {value:?} has odd length"));
    }
    (0..value.len())
        .step_by(2)
        .map(|index| {
            u8::from_str_radix(&value[index..index + 2], 16)
                .map_err(|_| format!("hex value {value:?} has invalid byte"))
        })
        .collect()
}

fn current(record: &CaptureRecord, generation: &ProbeGeneration) -> bool {
    record.generation == generation.session() && record.route == generation.route()
}

fn parse_reply_state(bytes: &[u8]) -> FixtureState {
    if bytes.windows(b"ENOTSUPPORTED".len()).any(|window| window == b"ENOTSUPPORTED") {
        return FixtureState::Unsupported;
    }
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

fn observed(generation: u64, source: CapabilityEvidenceSource) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        source,
        CapabilityConfidence::Confirmed,
        generation,
        1,
    )
}

fn outer_route() -> TerminalRouteCapabilities {
    let mut route = TerminalRouteCapabilities::supported_for(SESSION_GENERATION);
    route.graphics.images = observed(SESSION_GENERATION, CapabilityEvidenceSource::Capture);
    route
}

fn mediated_route() -> TerminalRouteCapabilities {
    let mut route = TerminalRouteCapabilities::supported_for(SESSION_GENERATION);
    route.graphics.images =
        observed(SESSION_GENERATION, CapabilityEvidenceSource::RouteObservation);
    route
}

fn route_stack() -> TerminalRouteStack {
    TerminalRouteStack::new(
        SESSION_GENERATION,
        vec![
            TerminalRouteHop::terminal("kitty", outer_route()),
            TerminalRouteHop::zellij(
                ZELLIJ_VERSION,
                vec![String::from("pane_frames"), String::from("kitty_graphics")],
                mediated_route(),
            ),
        ],
    )
    .unwrap_or_else(|_| unreachable!("physical Zellij route"))
}

fn full_input(generation: u64) -> InputCapabilities {
    let evidence = observed(generation, CapabilityEvidenceSource::ProbeReply);
    let keyboard = KeyboardCapabilities::kitty_for_session(generation)
        .with_trusted_route()
        .with_modifier_evidence(evidence)
        .unwrap_or_else(|_| unreachable!("keyboard evidence generation"));
    let mouse = MouseCapabilities::pixel_for_session(generation)
        .with_motion_evidence(evidence)
        .unwrap_or_else(|_| unreachable!("mouse evidence generation"));
    InputCapabilities::classic_for_session(generation)
        .with_keyboard(keyboard)
        .and_then(|input| input.with_focus(evidence))
        .and_then(|input| input.with_bracketed_paste(evidence))
        .and_then(|input| input.with_mouse(mouse))
        .unwrap_or_else(|_| unreachable!("input evidence generation"))
}

fn full_geometry(generation: u64) -> TerminalTextGeometryCapabilities {
    let mut geometry = TerminalTextGeometryCapabilities::new(generation);
    geometry.declare_color_depth(TerminalColorDepth::TrueColor);
    geometry.declare_synchronized_output(true);
    geometry.observe_cell_dimensions(CellDimensions::new(17, 37));
    geometry.observe_window_pixels(WindowPixels::new(374, 1_924));
    assert_eq!(
        geometry.reconcile_with_size(TerminalSize::new(22, 52)),
        GeometryConfidence::Observed
    );
    assert!(
        geometry.observe_native_text_alignment(
            1,
            observed(generation, CapabilityEvidenceSource::Capture),
        )
    );
    geometry
}

fn full_transfer(generation: u64) -> TransferCapabilities {
    let evidence = observed(generation, CapabilityEvidenceSource::ProbeReply);
    let route = TransferRouteEvidence::new(TransferRoute::Multiplexer, evidence);
    let observations = TransferMedia::ALL.map(|media| {
        TransferCapabilityObservation::new(
            media,
            evidence,
            match media {
                TransferMedia::Direct => TransferReplyExpectation::None,
                TransferMedia::Chunked => TransferReplyExpectation::Ack,
                TransferMedia::File | TransferMedia::TemporaryFile => {
                    TransferReplyExpectation::Completion
                }
                TransferMedia::SharedMemory => TransferReplyExpectation::Release,
            },
            TransferLimits::default_for(media),
        )
    });
    TransferCapabilities::from_observations(route, &observations)
}

fn tier_evidence(route: TerminalRouteCapabilities) -> TierEvidence {
    TierEvidence::new(
        full_input(SESSION_GENERATION),
        full_geometry(SESSION_GENERATION),
        GraphicsCapabilityProfile::partial(SESSION_GENERATION),
        full_transfer(SESSION_GENERATION),
        CompositionCapabilities::supported(SESSION_GENERATION),
        route,
    )
}

fn disabled_graphics() -> KittyGraphicsCapabilities {
    let generation = ProbeGeneration::new(SESSION_GENERATION, ROUTE)
        .unwrap_or_else(|_| unreachable!("route generation"));
    KittyGraphicsCapabilities::disabled(
        generation,
        TransferRouteEvidence::new(
            TransferRoute::Unknown,
            CapabilityEvidenceRecord::unknown(SESSION_GENERATION),
        ),
    )
}

fn forced_cell_plan() -> KittyFramePlan {
    KittyFramePlan {
        geometry: KittyFrameGeometry {
            session_generation: SESSION_GENERATION,
            route_generation: String::from(ROUTE),
            resize_generation: 1,
            columns: 1,
            rows: 1,
            cell_width: 8,
            cell_height: 16,
            window_width: 8,
            window_height: 16,
        },
        resources: vec![KittyFrameResource {
            id: 17,
            generation: 1,
            width: 1,
            height: 1,
            rgba: vec![255; 4],
        }],
        placements: vec![KittyFramePlacement {
            id: 1,
            resource_id: 17,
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

#[test]
fn physical_capture_pins_zellij_route_and_trace() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    assert_eq!(capture.source, CaptureSource::Physical);
    assert_eq!(capture.profile, "Zellij");
    assert_eq!(capture.version, ZELLIJ_VERSION);
    assert_eq!(capture.platform, PLATFORM);
    assert_eq!(capture.outer_profile, "Kitty");
    assert_eq!(capture.outer_version, KITTY_VERSION);
    assert_eq!(capture.route, ROUTE);
    assert_eq!(capture.generation, SESSION_GENERATION);
    assert_eq!(capture.pty_rows, 52);
    assert_eq!(capture.pty_columns, 22);
    assert_eq!(capture.window_width, 374);
    assert_eq!(capture.window_height, 1_924);
    assert_eq!(capture.dpi, 144);
    assert_eq!(capture.visual, VisualState::NotObserved);
    assert_eq!(capture.text_marker.as_deref(), Some("forced-cell"));
    assert_eq!(capture.query_state(), FixtureState::Supported);
    assert_eq!(
        capture.traces.iter().map(|trace| trace.step.as_str()).collect::<Vec<_>>(),
        vec![
            "route-start",
            "graphics-transfer",
            "placement",
            "forced-cell",
            "pane-create",
            "pane-scroll",
            "pane-move",
            "pane-resize",
            "pane-stack",
            "pane-teardown",
            "graphics-teardown",
            "route-end",
        ]
    );
    assert!(
        capture
            .traces
            .iter()
            .all(|trace| { trace.generation == SESSION_GENERATION && trace.route == ROUTE })
    );
    assert_eq!(
        capture.traces.iter().find(|trace| trace.step == "placement").map(|trace| trace.state),
        Some(FixtureState::Unsupported)
    );
    assert!(
        capture
            .traces
            .iter()
            .filter(|trace| trace.step != "placement")
            .all(|trace| trace.state == FixtureState::Supported)
    );
}

#[test]
fn pane_trace_preserves_identity_geometry_stack_and_teardown() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    for feature in [
        Feature::PaneCreate,
        Feature::PaneScroll,
        Feature::PaneMove,
        Feature::PaneResize,
        Feature::PaneStack,
        Feature::PaneTeardown,
    ] {
        let id = match feature {
            Feature::PaneScroll => "terminal_0",
            Feature::PaneCreate
            | Feature::PaneMove
            | Feature::PaneResize
            | Feature::PaneTeardown => "terminal_1",
            Feature::PaneStack => "terminal_0,terminal_1",
            _ => unreachable!("not a pane feature"),
        };
        assert_eq!(capture.operation_state(feature, id), FixtureState::Supported);
    }

    let moved = capture.operation(Feature::PaneMove, "terminal_1").expect("move trace");
    assert_eq!(moved.details.get("before").map(String::as_str), Some("0,1"));
    assert_eq!(moved.details.get("after").map(String::as_str), Some("1,0"));
    let resized = capture.operation(Feature::PaneResize, "terminal_1").expect("resize trace");
    assert_eq!(resized.details.get("before").map(String::as_str), Some("11x50"));
    assert_eq!(resized.details.get("after").map(String::as_str), Some("12x50"));
    let stacked =
        capture.operation(Feature::PaneStack, "terminal_0,terminal_1").expect("stack trace");
    assert_eq!(stacked.details.get("stacked").map(String::as_str), Some("true"));
    let teardown = capture.operation(Feature::PaneTeardown, "terminal_1").expect("teardown trace");
    assert_eq!(teardown.details.get("remaining").map(String::as_str), Some("terminal_0"));
}

#[test]
fn stale_or_unavailable_route_evidence_cannot_upgrade_zellij() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    let stale = PHYSICAL_CAPTURE.replace(
        "operation feature=placement id=1 generation=1 route=",
        "operation feature=placement id=1 generation=1 route=stale-",
    );
    let stale_capture = Capture::parse(&stale).expect("stale fixture");
    assert_eq!(stale_capture.operation_state(Feature::Placement, "1"), FixtureState::Unknown);

    let unavailable = PHYSICAL_CAPTURE.replacen("source=physical", "source=unavailable", 1);
    let unavailable_capture = Capture::parse(&unavailable).expect("unavailable fixture");
    assert_eq!(unavailable_capture.query_state(), FixtureState::Unknown);
    assert_eq!(
        unavailable_capture.operation_state(Feature::PaneScroll, "terminal_0"),
        FixtureState::Unknown
    );
    assert_eq!(capture.placement_outcome(), PlacementOutcome::Downgraded);
}

#[test]
fn zellij_never_exceeds_outer_kitty_and_host_downgrades_placements() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    let mut route = route_stack();
    let outer = route.hops()[0].capabilities.clone();
    let effective = route.safe_intersection();
    for capability in [
        "raw-mode",
        "alternate-screen",
        "cursor",
        "unicode",
        "keyboard",
        "color",
        "synchronized-output",
        "mouse",
        "images",
    ] {
        assert!(!effective.supports(capability) || outer.supports(capability), "{capability}");
    }
    assert!(effective.supports("images"));
    assert!(route.hops()[1].is_mediator());
    assert_eq!(route.hops()[1].version.as_deref(), Some(ZELLIJ_VERSION));

    let outer_decision = TierPolicy::evaluate(&tier_evidence(outer));
    let mut mediated = tier_evidence(effective);
    if capture.placement_outcome() == PlacementOutcome::Downgraded {
        mediated.composition = CompositionCapabilities::media_only(SESSION_GENERATION);
    }
    let mediated_decision = TierPolicy::evaluate(&mediated);
    assert_eq!(outer_decision.tier, Some(CapabilityTier::InteractiveGraphics));
    assert_eq!(mediated_decision.tier, Some(CapabilityTier::Media));
    assert!(mediated_decision.tier < outer_decision.tier);
    assert_eq!(
        mediated_decision.reason.map(sytui_terminal::DowngradeReason::code),
        Some(TierFailureCode::GraphicsStaticComposition)
    );

    let witness = route.admit_placement();
    match capture.placement_outcome() {
        PlacementOutcome::Survived => assert!(witness.is_current(SESSION_GENERATION)),
        PlacementOutcome::Downgraded => {
            route.invalidate_placements();
            assert!(route.placement_residency().is_none());
        }
        PlacementOutcome::Unknown => panic!("placement outcome must be explicit"),
    }
}

#[test]
fn forced_cell_path_keeps_text_when_zellij_rejects_placement() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    assert_eq!(capture.operation_state(Feature::ForcedCell, "1"), FixtureState::Supported);
    assert_eq!(capture.text_marker.as_deref(), Some("forced-cell"));
    assert_eq!(capture.placement_outcome(), PlacementOutcome::Downgraded);

    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"forced-cell", &forced_cell_plan(), None, Some(&disabled_graphics()))
        .expect("forced cell frame");
    assert_eq!(frame.as_bytes(), b"forced-cell");
    assert!(!frame.has_graphics());
}

#[test]
fn physical_kgp_replies_are_correlated_and_cleanup_is_explicit() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    let query = capture.query().expect("KGP query");
    assert_eq!(
        query.request,
        hex("1b5f47613d742c663d32342c733d312c763d312c693d31373b415149441b5c")
    );
    assert_eq!(query.reply, hex("1b5f47693d31373b4f4b1b5c"));

    let placement = capture.operation(Feature::Placement, "1").expect("placement operation");
    assert_eq!(parse_reply_state(&placement.reply), FixtureState::Unsupported);
    assert_eq!(placement.details.get("reason").map(String::as_str), Some("cell-size-unknown"));
    let placement_cleanup =
        capture.operation(Feature::PlacementTeardown, "1").expect("placement cleanup");
    assert_eq!(placement_cleanup.state, FixtureState::Supported);
    assert!(placement_cleanup.reply.windows(2).any(|window| window == b"OK"));
    let image_cleanup = capture.operation(Feature::ImageTeardown, "17").expect("image cleanup");
    assert_eq!(image_cleanup.state, FixtureState::Supported);
    assert!(image_cleanup.reply.is_empty());
}

fn hex(value: &str) -> Vec<u8> {
    parse_hex(value).unwrap_or_else(|_| unreachable!("fixture hex is valid"))
}
