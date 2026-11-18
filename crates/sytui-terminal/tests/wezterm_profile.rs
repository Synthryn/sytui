use std::{collections::BTreeMap, fmt::Write};

use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CellDimensions, CompositionFeature, GeometryConfidence, GraphicsCapabilityProfile, InputEvent,
    InputParser, KITTY_DEVICE_ATTRIBUTES_QUERY, KITTY_GRAPHICS_QUERY, KittyFrameBridge,
    KittyFrameGeometry, KittyFramePlacement, KittyFramePlan, KittyFrameResource,
    KittyGraphicsCapabilities, KittyStackingBounds, KittyStackingEntry, KittyStackingKind,
    KittyStaticFeature, KittyStaticProfile, ProbeGeneration, TerminalSize,
    TerminalTextGeometryCapabilities, TransferRoute, TransferRouteEvidence, WindowPixels,
    lower_kitty_stacking, parse_kitty_reply,
};

const PHYSICAL_CAPTURE: &str =
    include_str!("fixtures/wezterm-20240203-110809-5046fc22-macos-arm64.txt");
const WEZTERM_VERSION: &str = "20240203-110809-5046fc22";
const WEZTERM_PLATFORM: &str = "macos-arm64";
const WEZTERM_ROUTE: &str = "wezterm-20240203-110809-5046fc22-macos-arm64";
const SESSION_GENERATION: u64 = 7;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum CaptureSource {
    Physical,
    Unavailable,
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
    StaticMedia,
    StaticComposition,
    ResourceIdentity,
    PlacementIdentity,
    SourceCrop,
    PixelOffset,
    SignedZOrder,
    TextCoexistence,
    UnicodePlaceholder,
    RelativePlacement,
    PlacementUpdate,
    Animation,
}

impl Feature {
    const ALL: [Self; 12] = [
        Self::StaticMedia,
        Self::StaticComposition,
        Self::ResourceIdentity,
        Self::PlacementIdentity,
        Self::SourceCrop,
        Self::PixelOffset,
        Self::SignedZOrder,
        Self::TextCoexistence,
        Self::UnicodePlaceholder,
        Self::RelativePlacement,
        Self::PlacementUpdate,
        Self::Animation,
    ];

    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "static-composition" => Ok(Self::StaticComposition),
            "resource-identity" => Ok(Self::ResourceIdentity),
            "placement-identity" => Ok(Self::PlacementIdentity),
            "source-crop" => Ok(Self::SourceCrop),
            "pixel-offset" => Ok(Self::PixelOffset),
            "signed-z-order" => Ok(Self::SignedZOrder),
            "text-coexistence" => Ok(Self::TextCoexistence),
            "unicode-placeholder" => Ok(Self::UnicodePlaceholder),
            "relative-placement" => Ok(Self::RelativePlacement),
            "placement-update" => Ok(Self::PlacementUpdate),
            "animation" => Ok(Self::Animation),
            other => Err(format!("unknown capture feature {other:?}")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RecordKind {
    Kgp,
    Da1,
    Operation(Feature),
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct CaptureRecord {
    kind: RecordKind,
    id: u32,
    generation: u64,
    route: String,
    request: Vec<u8>,
    reply: Vec<u8>,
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
    route: String,
    generation: u64,
    pty_rows: u16,
    pty_columns: u16,
    window_width: u32,
    window_height: u32,
    dpi: u16,
    visual: VisualState,
    text_observed: bool,
    records: Vec<CaptureRecord>,
}

impl Capture {
    fn parse(input: &str) -> Result<Self, String> {
        let mut source = None;
        let mut profile = None;
        let mut version = None;
        let mut platform = None;
        let mut route = None;
        let mut generation = None;
        let mut pty_rows = None;
        let mut pty_columns = None;
        let mut window_width = None;
        let mut window_height = None;
        let mut dpi = None;
        let mut visual = VisualState::Unknown;
        let mut text_observed = false;
        let mut records = Vec::new();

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
                    source = Some(parse_source(required(&fields, "source")?)?);
                    profile = Some(required(&fields, "profile")?.to_owned());
                    version = Some(required(&fields, "version")?.to_owned());
                    platform = Some(required(&fields, "platform")?.to_owned());
                    route = Some(required(&fields, "route")?.to_owned());
                    generation = Some(parse_u64(&fields, "generation")?);
                    pty_rows = Some(parse_u16(&fields, "pty_rows")?);
                    pty_columns = Some(parse_u16(&fields, "pty_columns")?);
                    window_width = Some(parse_u32(&fields, "window_width")?);
                    window_height = Some(parse_u32(&fields, "window_height")?);
                    dpi = Some(parse_u16(&fields, "dpi")?);
                }
                "query" => records.push(parse_query(&fields)?),
                "operation" => records.push(parse_operation(&fields)?),
                "visual" => {
                    visual = match required(&fields, "result")? {
                        "observed" => VisualState::Observed,
                        "not-observed" => VisualState::NotObserved,
                        _ => VisualState::Unknown,
                    };
                }
                "text" => {
                    text_observed = matches!(required(&fields, "result")?, "observed");
                }
                other => return Err(format!("unknown capture record type {other:?}")),
            }
        }

        Ok(Self {
            source: source.ok_or_else(|| "capture header is missing".to_owned())?,
            profile: profile.ok_or_else(|| "capture profile is missing".to_owned())?,
            version: version.ok_or_else(|| "capture version is missing".to_owned())?,
            platform: platform.ok_or_else(|| "capture platform is missing".to_owned())?,
            route: route.ok_or_else(|| "capture route is missing".to_owned())?,
            generation: generation.ok_or_else(|| "capture generation is missing".to_owned())?,
            pty_rows: pty_rows.ok_or_else(|| "capture rows are missing".to_owned())?,
            pty_columns: pty_columns.ok_or_else(|| "capture columns are missing".to_owned())?,
            window_width: window_width.ok_or_else(|| "capture width is missing".to_owned())?,
            window_height: window_height.ok_or_else(|| "capture height is missing".to_owned())?,
            dpi: dpi.ok_or_else(|| "capture dpi is missing".to_owned())?,
            visual,
            text_observed,
            records,
        })
    }

    fn generation(&self) -> ProbeGeneration {
        ProbeGeneration::new(self.generation, self.route.clone())
            .unwrap_or_else(|_| unreachable!("fixture route is bounded"))
    }

    fn kgp_state(&self, generation: &ProbeGeneration, expected_id: u32) -> FixtureState {
        if self.source != CaptureSource::Physical {
            return FixtureState::Unknown;
        }
        let Some(record) = self.records.iter().find(|record| {
            record.kind == RecordKind::Kgp
                && record.id == expected_id
                && current(record, generation)
                && record.request == KITTY_GRAPHICS_QUERY
        }) else {
            return FixtureState::Unknown;
        };
        parse_reply_state(&record.reply)
    }

    fn da1_reply(&self, generation: &ProbeGeneration) -> Option<&[u8]> {
        if self.source != CaptureSource::Physical {
            return None;
        }
        self.records
            .iter()
            .find(|record| {
                record.kind == RecordKind::Da1
                    && record.id == 0
                    && current(record, generation)
                    && record.request == KITTY_DEVICE_ATTRIBUTES_QUERY
            })
            .map(|record| record.reply.as_slice())
    }

    fn feature_state(
        &self,
        feature: Feature,
        generation: &ProbeGeneration,
        expected_id: u32,
    ) -> FixtureState {
        if feature == Feature::StaticMedia {
            return self.kgp_state(generation, expected_id);
        }
        if self.source != CaptureSource::Physical {
            return FixtureState::Unknown;
        }
        self.records
            .iter()
            .find(|record| {
                record.kind == RecordKind::Operation(feature)
                    && record.id == expected_id
                    && current(record, generation)
            })
            .map_or(FixtureState::Unknown, |record| record.state)
    }

    fn disabled_graphics(generation: &ProbeGeneration) -> KittyGraphicsCapabilities {
        KittyGraphicsCapabilities::disabled(
            generation.clone(),
            TransferRouteEvidence::new(
                TransferRoute::Unknown,
                CapabilityEvidenceRecord::unknown(generation.session()),
            ),
        )
    }
}

fn required<'a>(fields: &'a BTreeMap<&str, &str>, key: &str) -> Result<&'a str, String> {
    fields.get(key).copied().ok_or_else(|| format!("capture field {key:?} is missing"))
}

fn parse_source(value: &str) -> Result<CaptureSource, String> {
    match value {
        "physical" => Ok(CaptureSource::Physical),
        "unavailable" => Ok(CaptureSource::Unavailable),
        other => Err(format!("unknown capture source {other:?}")),
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn parse_u16(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u16, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u16"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn parse_u32(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u32, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u32"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn parse_u64(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u64, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u64"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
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

fn parse_query(fields: &BTreeMap<&str, &str>) -> Result<CaptureRecord, String> {
    let kind = match required(fields, "kind")? {
        "kgp" => RecordKind::Kgp,
        "da1" => RecordKind::Da1,
        other => return Err(format!("unknown query kind {other:?}")),
    };
    Ok(CaptureRecord {
        kind,
        id: parse_u32(fields, "id")?,
        generation: parse_u64(fields, "generation")?,
        route: required(fields, "route")?.to_owned(),
        request: parse_hex(required(fields, "request")?)?,
        reply: parse_hex(required(fields, "reply")?)?,
        state: FixtureState::parse(required(fields, "result")?)?,
    })
}

fn parse_operation(fields: &BTreeMap<&str, &str>) -> Result<CaptureRecord, String> {
    Ok(CaptureRecord {
        kind: RecordKind::Operation(Feature::parse(required(fields, "feature")?)?),
        id: parse_u32(fields, "id")?,
        generation: parse_u64(fields, "generation")?,
        route: required(fields, "route")?.to_owned(),
        request: Vec::new(),
        reply: Vec::new(),
        state: FixtureState::parse(required(fields, "result")?)?,
    })
}

fn current(record: &CaptureRecord, generation: &ProbeGeneration) -> bool {
    record.generation == generation.session() && record.route == generation.route()
}

fn parse_reply_state(bytes: &[u8]) -> FixtureState {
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

fn bridge_geometry(generation: &ProbeGeneration) -> TerminalTextGeometryCapabilities {
    let mut geometry = TerminalTextGeometryCapabilities::new(generation.session());
    geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
    geometry.observe_window_pixels(WindowPixels::new(80, 80));
    assert_eq!(
        geometry.reconcile_with_size(TerminalSize::new(10, 5)),
        GeometryConfidence::Observed
    );
    geometry
}

fn bridge_plan(generation: &ProbeGeneration) -> KittyFramePlan {
    KittyFramePlan {
        geometry: KittyFrameGeometry {
            session_generation: generation.session(),
            route_generation: generation.route().to_owned(),
            resize_generation: 1,
            columns: 10,
            rows: 5,
            cell_width: 8,
            cell_height: 16,
            window_width: 80,
            window_height: 80,
        },
        resources: vec![KittyFrameResource {
            id: 41,
            generation: 1,
            width: 1,
            height: 1,
            rgba: vec![255; 4],
        }],
        placements: vec![KittyFramePlacement {
            id: 41,
            resource_id: 41,
            resource_generation: 1,
            destination: ClipRect::new(0, 0, 8, 16),
            visible_destination: Some(ClipRect::new(0, 0, 8, 16)),
            crop: None,
            z_index: 0,
            source_order: 0,
            alpha: u8::MAX,
            text_layer: sytui_terminal::PlacementTextLayer::AboveText,
        }],
    }
}

fn admitted_graphics(generation: &ProbeGeneration) -> KittyGraphicsCapabilities {
    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        generation.session(),
        1,
    );
    let mut graphics = KittyGraphicsCapabilities::supported(
        generation.clone(),
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    graphics.encoding = GraphicsCapabilityProfile::partial(generation.session());
    graphics.static_profile = KittyStaticFeature::ALL
        .into_iter()
        .fold(KittyStaticProfile::unknown(generation.clone()), |profile, feature| {
            profile.with_evidence(feature, evidence)
        });
    graphics
}

#[test]
fn physical_capture_pins_profile_and_exact_query_bytes() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    let generation = capture.generation();
    assert_eq!(capture.source, CaptureSource::Physical);
    assert_eq!(capture.generation, SESSION_GENERATION);
    assert_eq!(capture.profile, "WezTerm");
    assert_eq!(capture.version, WEZTERM_VERSION);
    assert_eq!(capture.platform, WEZTERM_PLATFORM);
    assert_eq!(capture.route, WEZTERM_ROUTE);
    assert_eq!(capture.pty_rows, 24);
    assert_eq!(capture.pty_columns, 80);
    assert_eq!(capture.window_width, 1120);
    assert_eq!(capture.window_height, 768);
    assert_eq!(capture.dpi, 144);
    assert_eq!(capture.kgp_state(&generation, 31), FixtureState::Supported);
    assert_eq!(capture.da1_reply(&generation), Some(b"\x1b[?65;4;6;18;22c".as_slice()));
    assert_eq!(capture.visual, VisualState::NotObserved);
    assert!(capture.text_observed);
}

#[test]
fn generic_kgp_only_proves_graphics_media_and_quiet_stays_unknown() {
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    let generation = capture.generation();
    assert_eq!(capture.kgp_state(&generation, 31), FixtureState::Supported);
    let graphics = admitted_graphics(&generation);
    assert!(graphics.supports_media());
    assert!(graphics.supports_rgb());
    assert!(graphics.supports_direct_transfer());
    assert!(!graphics.composition.supports(CompositionFeature::StaticComposition));
    assert!(!graphics.composition.supports(CompositionFeature::InteractivePlacement));

    for feature in Feature::ALL {
        let expected = if feature == Feature::StaticMedia {
            FixtureState::Supported
        } else {
            FixtureState::Unknown
        };
        let expected_id = if feature == Feature::StaticMedia { 31 } else { 41 };
        assert_eq!(
            capture.feature_state(feature, &generation, expected_id),
            expected,
            "{feature:?}"
        );
    }
}

#[test]
fn query_correlation_ignores_interleaved_stale_and_silent_records() {
    let query = hex(KITTY_GRAPHICS_QUERY);
    let capture = Capture::parse(&format!(
        "capture source=physical profile=WezTerm version={WEZTERM_VERSION} platform={WEZTERM_PLATFORM} route={WEZTERM_ROUTE} generation=7 pty_rows=24 pty_columns=80 window_width=1120 window_height=768 dpi=144\nquery kind=kgp id=99 generation=7 route={WEZTERM_ROUTE} request={query} reply=1b5f47693d33313b4f4b1b5c result=received\nquery kind=kgp id=31 generation=6 route={WEZTERM_ROUTE} request={query} reply=1b5f47693d33313b4f4b1b5c result=received\nquery kind=kgp id=31 generation=7 route=other-route request={query} reply=1b5f47693d33313b4f4b1b5c result=received\nquery kind=kgp id=31 generation=7 route={WEZTERM_ROUTE} request={query} reply= result=quiet\noperation feature=source-crop id=41 generation=6 route={WEZTERM_ROUTE} result=received\noperation feature=source-crop id=41 generation=7 route={WEZTERM_ROUTE} result=quiet\n",
    ))
    .expect("correlation fixture");
    let generation = capture.generation();
    assert_eq!(capture.kgp_state(&generation, 31), FixtureState::Unknown);
    assert_eq!(capture.feature_state(Feature::SourceCrop, &generation, 41), FixtureState::Unknown);
}

#[test]
fn unavailable_capture_never_upgrades_from_identity_or_stale_bytes() {
    let unavailable = PHYSICAL_CAPTURE.replacen("source=physical", "source=unavailable", 1);
    let capture = Capture::parse(&unavailable).expect("unavailable fixture");
    let generation = capture.generation();
    assert_eq!(capture.source, CaptureSource::Unavailable);
    assert_eq!(capture.kgp_state(&generation, 31), FixtureState::Unknown);
    assert_eq!(capture.da1_reply(&generation), None);
    for feature in Feature::ALL {
        assert_eq!(capture.feature_state(feature, &generation, 41), FixtureState::Unknown);
    }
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
    let capture = Capture::parse(PHYSICAL_CAPTURE).expect("physical fixture");
    let generation = capture.generation();
    let geometry = bridge_geometry(&generation);
    let plan = bridge_plan(&generation);
    let graphics = admitted_graphics(&generation);
    let (bridge, rich) = KittyFrameBridge::new()
        .prepare(b"rich", &plan, Some(&geometry), Some(&graphics))
        .expect("admitted static frame");
    assert!(rich.has_graphics());
    assert!(bridge.has_state());

    let disabled = Capture::disabled_graphics(&generation);
    let (_, fallback) = bridge
        .prepare(b"cells", &plan, Some(&geometry), Some(&disabled))
        .expect("profile downgrade keeps cells");
    assert_eq!(fallback.as_bytes(), b"cells");

    let (clean, cleanup) = bridge
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("cleanup after profile downgrade");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().windows(3).any(|window| window == b"d=I"));
    assert!(cleanup.as_bytes().ends_with(b"cells"));
    assert!(!clean.has_state());
}

fn hex(bytes: &[u8]) -> String {
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        write!(result, "{byte:02x}").expect("writing to a String cannot fail");
    }
    result
}
