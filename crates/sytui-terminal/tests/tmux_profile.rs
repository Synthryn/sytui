#![expect(
    clippy::expect_used,
    reason = "The checked-in physical fixture must fail immediately when its contract is malformed."
)]

use serde_json::{Value, json};
use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CellDimensions, CompositionCapabilities, GraphicsCapabilityProfile,
    GraphicsContentHash, GraphicsEncoding, InputCapabilities, KittyFrameBridge, KittyFrameGeometry,
    KittyFramePlacement, KittyFramePlan, KittyFrameResource, KittyGraphicsCapabilities,
    KittyStaticFeature, KittyStaticProfile, ProbeGeneration, TerminalRouteCapabilities,
    TerminalRouteHop, TerminalRouteStack, TerminalSize, TerminalTextGeometryCapabilities,
    TierEvidence, TierPolicy, TransferCapabilities, TransferCapabilityObservation, TransferLimits,
    TransferMedia, TransferReplyExpectation, TransferRoute, TransferRouteEvidence, WindowPixels,
};

const PHYSICAL_FIXTURE: &str = include_str!("fixtures/tmux-3.7c-kitty-macos-arm64.json");
const DEFAULT_TRACE: &str = include_str!("fixtures/tmux-3.7c-kitty-macos-arm64-default.hex");
const ALLOW_TRACE: &str = include_str!("fixtures/tmux-3.7c-kitty-macos-arm64-allow.hex");
const SESSION_GENERATION: u64 = 7;
const ROUTE: &str = "tmux-3.7c-kitty-macos-arm64";
const KGP_QUERY: &[u8] = b"\x1b_Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA\x1b\\";

fn fixture() -> Value {
    serde_json::from_str(PHYSICAL_FIXTURE).expect("tmux physical fixture is valid JSON")
}

fn decode_hex(input: &str) -> Vec<u8> {
    let input = input.trim();
    assert!(input.len() % 2 == 0, "tmux trace has complete bytes");
    input
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            let text = std::str::from_utf8(pair).expect("tmux trace is ASCII hex");
            u8::from_str_radix(text, 16).expect("tmux trace contains valid hex")
        })
        .collect()
}

fn digest(bytes: &[u8]) -> String {
    hex(&GraphicsContentHash::from_bytes(bytes).as_bytes())
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        output.push(char::from(DIGITS[usize::from(byte >> 4)]));
        output.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    output
}

fn assert_contains(bytes: &[u8], needle: &[u8]) {
    assert!(
        bytes.windows(needle.len()).any(|window| window == needle),
        "trace is missing {:?}",
        String::from_utf8_lossy(needle)
    );
}

fn assert_not_contains(bytes: &[u8], needle: &[u8]) {
    assert!(
        !bytes.windows(needle.len()).any(|window| window == needle),
        "trace unexpectedly contains {:?}",
        String::from_utf8_lossy(needle)
    );
}

fn assert_order(bytes: &[u8], needles: &[&[u8]]) {
    let mut offset = 0;
    for needle in needles {
        let relative = bytes[offset..].windows(needle.len()).position(|window| window == *needle);
        assert!(relative.is_some(), "ordered tmux trace marker is missing");
        let relative = relative.unwrap_or(0);
        offset = offset.saturating_add(relative).saturating_add(needle.len());
    }
}

fn conservative_tmux_route(allow_passthrough: bool) -> TerminalRouteStack {
    let generation = SESSION_GENERATION;
    let terminal = TerminalRouteCapabilities::supported_for(generation);
    let mut tmux = terminal.clone().without_graphics();
    for capability in ["mouse", "bracketed-paste", "synchronized-output"] {
        let _ = tmux.terminal.observe(
            capability,
            CapabilityEvidence::Unsupported,
            CapabilityEvidenceSource::Configuration,
            CapabilityConfidence::Confirmed,
        );
    }
    let options =
        if allow_passthrough { vec![String::from("allow-passthrough=on")] } else { Vec::new() };
    TerminalRouteStack::new(
        generation,
        vec![
            TerminalRouteHop::terminal("kitty", terminal.clone()),
            TerminalRouteHop::tmux("3.7c", options, tmux),
            TerminalRouteHop::local_pty(terminal),
        ],
    )
    .expect("bounded tmux route")
}

fn public_tier(route: &TerminalRouteStack) -> CapabilityTier {
    let generation = route.session_generation();
    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        generation,
        1,
    );
    let mut encoding = GraphicsCapabilityProfile::unknown(generation);
    let _ = encoding.merge_encoding(GraphicsEncoding::RawRgb, evidence);
    let transfer = TransferCapabilities::from_observations(
        TransferRouteEvidence::new(TransferRoute::Multiplexer, evidence),
        &[TransferCapabilityObservation::new(
            TransferMedia::Direct,
            evidence,
            TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        )],
    );
    let decision = TierPolicy::evaluate(&TierEvidence::new(
        InputCapabilities::classic_for_session(generation),
        TerminalTextGeometryCapabilities::new(generation),
        encoding,
        transfer,
        CompositionCapabilities::supported(generation),
        route.safe_intersection(),
    ));
    decision.tier.expect("tmux route retains the cell floor")
}

fn bridge_geometry(generation: &ProbeGeneration) -> TerminalTextGeometryCapabilities {
    let mut geometry = TerminalTextGeometryCapabilities::new(generation.session());
    geometry.observe_cell_dimensions(CellDimensions::new(8, 16));
    geometry.observe_window_pixels(WindowPixels::new(80, 80));
    assert_eq!(
        geometry.reconcile_with_size(TerminalSize::new(10, 5)),
        sytui_terminal::GeometryConfidence::Observed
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
fn physical_fixture_pins_tmux_and_kitty_without_release_inference() {
    let fixture = fixture();
    assert_eq!(fixture["schema"], "sytui.tmux-kitty-passthrough.v1");
    assert_eq!(
        fixture["capture"],
        json!({
            "source": "physical",
            "terminal": "kitty",
            "terminal_version": "0.48.1",
            "multiplexer": "tmux",
            "multiplexer_version": "3.7c",
            "platform": "macos-arm64",
            "pty": "posix",
            "session": "sytui88",
            "generation": 7,
            "viewport": { "columns": 80, "rows": 24 },
        })
    );
    assert_eq!(
        fixture["upstream"],
        json!({
            "reference": "tmux#5445",
            "state": "open-not-release-evidence",
        })
    );
    assert_eq!(
        fixture["configurations"],
        json!([
            {
                "name": "default",
                "allow_passthrough": "off",
                "config_lines": ["set -g status off", "set -g history-limit 20"],
                "trace": "tmux-3.7c-kitty-macos-arm64-default.hex",
                "trace_bytes": 1123,
                "trace_digest": "d06ec932fe68022f6f4dda8007ec7170c6787d71abb603ad3ae804435792696c",
                "graphics": "suppressed",
                "public_tier": "cell",
            },
            {
                "name": "allow-passthrough",
                "allow_passthrough": "on",
                "config_lines": [
                    "set -g status off",
                    "set -g history-limit 20",
                    "set -g allow-passthrough on"
                ],
                "trace": "tmux-3.7c-kitty-macos-arm64-allow.hex",
                "trace_bytes": 1237,
                "trace_digest": "7bfcf0d63df9d143bcbeab2c42c4dd8e19910ea649f52a043d3db520a4c92dee",
                "graphics": "experimental-forwarding",
                "public_tier": "cell",
            }
        ])
    );
}

#[test]
fn default_tmux_passthrough_capture_is_cell_only_and_restores_the_pty() {
    let output = decode_hex(DEFAULT_TRACE);
    assert_eq!(output.len(), 1123);
    assert_eq!(digest(&output), "d06ec932fe68022f6f4dda8007ec7170c6787d71abb603ad3ae804435792696c");
    assert_contains(&output, b"tmux-cells-default");
    for marker in [KGP_QUERY, b"\x1b_G", b"\x1bPtmux;", b"\x1b]1337;File="] {
        assert_not_contains(&output, marker);
    }
    assert_order(&output, &[b"\x1b[?1049h", b"tmux-cells-default", b"\x1b[?1049l", b"[exited]"]);
}

#[test]
fn allow_passthrough_capture_is_explicitly_experimental_and_not_a_public_upgrade() {
    let output = decode_hex(ALLOW_TRACE);
    assert_eq!(output.len(), 1237);
    assert_eq!(digest(&output), "7bfcf0d63df9d143bcbeab2c42c4dd8e19910ea649f52a043d3db520a4c92dee");
    assert_eq!(output.windows(KGP_QUERY.len()).filter(|window| *window == KGP_QUERY).count(), 1);
    assert_contains(&output, b"tmux-cells-allow");
    assert_not_contains(&output, b"\x1bPtmux;");
    assert_not_contains(&output, b"\x1b]1337;File=");
    assert_order(&output, &[b"\x1b[?1049h", KGP_QUERY, b"tmux-cells-allow", b"\x1b[?1049l"]);

    for allow_passthrough in [false, true] {
        assert_eq!(public_tier(&conservative_tmux_route(allow_passthrough)), CapabilityTier::Cell);
    }
}

#[test]
fn unsupported_tmux_graphics_keep_cells_and_cleanup_idempotent() {
    let generation = ProbeGeneration::new(SESSION_GENERATION, ROUTE).expect("bounded route");
    let geometry = bridge_geometry(&generation);
    let plan = bridge_plan(&generation);
    let disabled = KittyGraphicsCapabilities::disabled(
        generation.clone(),
        TransferRouteEvidence::new(
            TransferRoute::Multiplexer,
            CapabilityEvidenceRecord::unknown(SESSION_GENERATION),
        ),
    );
    let (_empty, cells) = KittyFrameBridge::new()
        .prepare(b"tmux-cells\n", &plan, Some(&geometry), Some(&disabled))
        .expect("unsupported graphics keep cells");
    assert_eq!(cells.as_bytes(), b"tmux-cells\n");
    assert!(!cells.has_graphics());
    assert_not_contains(cells.as_bytes(), b"\x1b_G");

    let (admitted, rich) = KittyFrameBridge::new()
        .prepare(b"rich\n", &plan, Some(&geometry), Some(&admitted_graphics(&generation)))
        .expect("experimental frame remains independently testable");
    assert!(rich.has_graphics());
    assert!(admitted.has_state());

    let (held, fallback) = admitted
        .prepare(b"tmux-cells\n", &plan, Some(&geometry), Some(&disabled))
        .expect("downgrade retains cell output");
    assert_eq!(fallback.as_bytes(), b"tmux-cells\n");
    assert!(!fallback.has_graphics());
    assert!(held.has_state());

    let (clean, cleanup) = admitted
        .prepare_cleanup_for_generation(b"tmux-cells\n", usize::MAX, &generation)
        .expect("same-route cleanup");
    assert_contains(cleanup.as_bytes(), b"a=d,");
    assert!(cleanup.as_bytes().ends_with(b"tmux-cells\n"));
    assert!(!clean.has_state());
    let (_, second) = clean
        .prepare_cleanup_for_generation(b"tmux-cells\n", usize::MAX, &generation)
        .expect("cleanup remains idempotent");
    assert!(second.is_empty());
}
