#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "The checked-in physical fixture must fail immediately when malformed or tampered."
)]

use std::collections::BTreeSet;

use serde_json::{Map, Value};

use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CompositionCapabilities, CompositionFeature, GraphicsCapabilityProfile,
    GraphicsContentHash, GraphicsEncoding, InputCapabilities, InputEvent, InputParser,
    TerminalCapabilities, TerminalRouteCapabilities, TerminalTextGeometryCapabilities,
    TierEvidence, TransferCapabilities, TransferCapabilityObservation, TransferLimits,
    TransferMedia, TransferReplyExpectation, TransferRoute, TransferRouteEvidence,
    parse_kitty_reply,
};

const PROFILE_FIXTURE: &str = include_str!("fixtures/iterm2-3.6.11-profile.json");
const PROFILE_FIXTURE_DIGEST: &str =
    "95618c37f382a4b93e4e4343ffc45a5b8f2ae148e6fca1c59b2f7d215286d6ad";
const OPERATION_NAMES: [&str; 15] = [
    "query-rgb-direct",
    "transmit-rgba-direct",
    "place-negative-z",
    "replace-placement",
    "transmit-crop-source",
    "place-crop-offset",
    "place-positive-z-text",
    "place-placeholder",
    "place-relative",
    "delete-placement",
    "delete-image",
    "iterm2-inline-media",
    "animation-frame-load",
    "animation-frame-compose",
    "animation-control",
];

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
struct Iterm2ProfileFixture {
    identity_hint: &'static str,
    build: Option<&'static str>,
    platform: Option<&'static str>,
    static_placement: FixtureState,
    z_order_and_text: FixtureState,
    crop_and_offset: FixtureState,
    replacement: FixtureState,
    deletion: FixtureState,
    placeholder: FixtureState,
    relative_placement: FixtureState,
    animation: FixtureState,
    inline_media: FixtureState,
}

impl Iterm2ProfileFixture {
    const fn uncertified() -> Self {
        Self {
            identity_hint: "iTerm2",
            build: None,
            platform: None,
            static_placement: FixtureState::Unknown,
            z_order_and_text: FixtureState::Unknown,
            crop_and_offset: FixtureState::Unknown,
            replacement: FixtureState::Unknown,
            deletion: FixtureState::Unknown,
            placeholder: FixtureState::Unknown,
            relative_placement: FixtureState::Unknown,
            animation: FixtureState::Unknown,
            inline_media: FixtureState::Unknown,
        }
    }

    fn synthetic_failure() -> Self {
        Self {
            identity_hint: "iTerm2",
            build: Some("fixture"),
            platform: Some("synthetic"),
            static_placement: FixtureState::Supported,
            z_order_and_text: FixtureState::Unsupported,
            crop_and_offset: FixtureState::Supported,
            replacement: FixtureState::Unsupported,
            deletion: FixtureState::Unsupported,
            placeholder: FixtureState::Supported,
            relative_placement: FixtureState::Supported,
            animation: FixtureState::Unknown,
            inline_media: FixtureState::Supported,
        }
    }

    fn composition(self, generation: u64) -> CompositionCapabilities {
        let mut composition = CompositionCapabilities::unknown(generation);
        let static_features = [
            self.static_placement,
            self.z_order_and_text,
            self.crop_and_offset,
            self.placeholder,
            self.relative_placement,
        ];
        let _ = composition.record(
            CompositionFeature::StaticComposition,
            all(&static_features).evidence(),
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
        let _ = composition.record(
            CompositionFeature::InteractivePlacement,
            self.replacement.evidence(),
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
        let _ = composition.record(
            CompositionFeature::StaticMedia,
            self.inline_media.evidence(),
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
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

fn fixture_value() -> Value {
    serde_json::from_str(PROFILE_FIXTURE).expect("valid exact-build profile fixture")
}

fn object_field<'a>(object: &'a Map<String, Value>, key: &str) -> &'a Map<String, Value> {
    object
        .get(key)
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("fixture field {key} is not an object"))
}

fn field<'a>(object: &'a Map<String, Value>, key: &str) -> &'a Value {
    object.get(key).unwrap_or_else(|| panic!("fixture field {key} is missing"))
}

fn text_field<'a>(object: &'a Map<String, Value>, key: &str) -> &'a str {
    field(object, key).as_str().unwrap_or_else(|| panic!("fixture field {key} is not text"))
}

fn number_field(object: &Map<String, Value>, key: &str) -> u64 {
    field(object, key).as_u64().unwrap_or_else(|| panic!("fixture field {key} is not an integer"))
}

fn fixture_state(value: &str) -> FixtureState {
    match value {
        "supported" => FixtureState::Supported,
        "unsupported" => FixtureState::Unsupported,
        "unknown" => FixtureState::Unknown,
        other => panic!("unknown fixture state {other}"),
    }
}

fn fixture_digest_input(fixture: &str) -> Vec<u8> {
    fixture
        .lines()
        .filter(|line| !line.trim_start().starts_with("\"fixtureDigest\":"))
        .flat_map(|line| line.as_bytes().iter().copied().chain([b'\n']))
        .collect()
}

fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut result = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        result.push(DIGITS[(byte >> 4) as usize] as char);
        result.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    result
}

fn decode_hex(value: &str) -> Vec<u8> {
    assert_eq!(value.len() % 2, 0, "fixture hex has odd length");
    value
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            let pair = std::str::from_utf8(pair).expect("fixture hex is ASCII");
            u8::from_str_radix(pair, 16).expect("fixture hex digit")
        })
        .collect()
}

fn apc_parts(bytes: &[u8]) -> (&[u8], &[u8]) {
    assert!(bytes.starts_with(b"\x1b_G") && bytes.ends_with(b"\x1b\\"));
    assert!(bytes.len() >= 5, "APC reply is too short");
    let body = &bytes[3..bytes.len() - 2];
    let separator = body.iter().position(|byte| *byte == b';').unwrap_or(body.len());
    (&body[..separator], &body[separator.saturating_add(1)..])
}

fn controls(bytes: &[u8]) -> std::collections::BTreeMap<String, String> {
    String::from_utf8(apc_parts(bytes).0.to_vec())
        .expect("ASCII APC controls")
        .split(',')
        .filter_map(|field| field.split_once('='))
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect()
}

fn operation<'a>(root: &'a Map<String, Value>, name: &str) -> &'a Map<String, Value> {
    field(root, "operations")
        .as_array()
        .and_then(|operations| {
            operations.iter().find(|candidate| {
                candidate.as_object().is_some_and(|candidate| text_field(candidate, "name") == name)
            })
        })
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("operation {name} is missing"))
}

fn operation_state(root: &Map<String, Value>, name: &str) -> FixtureState {
    let candidate = operation(root, name);
    if let Some(response) = field(candidate, "response").as_object() {
        return if text_field(response, "payload") == "OK" {
            FixtureState::Supported
        } else {
            FixtureState::Unsupported
        };
    }
    if name.starts_with("animation-") {
        FixtureState::Unknown
    } else if field(candidate, "witness").as_str().is_some() {
        FixtureState::Supported
    } else {
        FixtureState::Unknown
    }
}

fn profile_from_fixture(root: &Map<String, Value>) -> Iterm2ProfileFixture {
    let profile = object_field(root, "profile");
    assert_eq!(text_field(root, "identityHint"), "iTerm2");
    assert_eq!(text_field(root, "build"), "3.6.11");
    assert_eq!(text_field(root, "platform"), "macOS-26.2-arm64");
    Iterm2ProfileFixture {
        identity_hint: "iTerm2",
        build: Some("3.6.11"),
        platform: Some("macOS-26.2-arm64"),
        static_placement: fixture_state(text_field(profile, "staticPlacement")),
        z_order_and_text: fixture_state(text_field(profile, "zOrderText")),
        crop_and_offset: fixture_state(text_field(profile, "cropOffset")),
        replacement: fixture_state(text_field(profile, "replacement")),
        deletion: fixture_state(text_field(profile, "deletion")),
        placeholder: fixture_state(text_field(profile, "placeholder")),
        relative_placement: fixture_state(text_field(profile, "relativePlacement")),
        animation: fixture_state(text_field(profile, "animation")),
        inline_media: fixture_state(text_field(profile, "inlineMedia")),
    }
}

fn fixture_digest(fixture: &str) -> String {
    hex(&GraphicsContentHash::from_bytes(&fixture_digest_input(fixture)).as_bytes())
}

fn capture<'a>(root: &'a Map<String, Value>, id: &str) -> &'a Map<String, Value> {
    field(root, "captures")
        .as_array()
        .and_then(|captures| {
            captures.iter().find(|candidate| {
                candidate.as_object().is_some_and(|candidate| text_field(candidate, "id") == id)
            })
        })
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("capture {id} is missing"))
}

fn expected_ids(name: &str) -> (Option<&str>, Option<&str>, Option<&str>) {
    match name {
        "query-rgb-direct" => (Some("31"), None, None),
        "transmit-rgba-direct" => (Some("1"), None, None),
        "place-negative-z" | "replace-placement" => (Some("1"), Some("1"), Some("static")),
        "transmit-crop-source" => (Some("2"), None, None),
        "place-crop-offset" => (Some("2"), Some("2"), Some("static")),
        "place-positive-z-text" => (Some("2"), Some("5"), Some("static")),
        "place-placeholder" => (Some("1"), Some("4"), Some("static")),
        "place-relative" => (Some("2"), Some("3"), Some("static")),
        "delete-placement" => (Some("1"), Some("4"), Some("post-delete")),
        "delete-image" => (Some("1"), None, Some("post-delete")),
        "iterm2-inline-media" => (None, None, Some("media")),
        "animation-frame-load" | "animation-frame-compose" | "animation-control" => {
            (Some("1"), None, Some("animation"))
        }
        other => panic!("unknown operation {other}"),
    }
}

fn assert_operation(root: &Map<String, Value>, operation: &Map<String, Value>) {
    let name = text_field(operation, "name");
    assert_eq!(text_field(operation, "generation"), text_field(root, "routeGeneration"));
    let (image_id, placement_id, witness) = expected_ids(name);
    let request = decode_hex(text_field(operation, "requestHex"));
    let response = field(operation, "response");
    let response_expected = !matches!(
        name,
        "delete-placement"
            | "delete-image"
            | "iterm2-inline-media"
            | "animation-frame-load"
            | "animation-frame-compose"
            | "animation-control"
    );
    if name == "iterm2-inline-media" {
        assert!(request.starts_with(b"\x1b]1337;"));
        assert!(request.ends_with(b"\x07"));
    } else {
        assert!(request.starts_with(b"\x1b_G"));
        assert!(request.ends_with(b"\x1b\\"));
        let request_controls = controls(&request);
        assert_eq!(request_controls.get("i").map(String::as_str), image_id);
        assert_eq!(request_controls.get("p").map(String::as_str), placement_id);
    }
    if let Some(response) = response.as_object() {
        let response_bytes = decode_hex(text_field(response, "hex"));
        let response_controls = controls(&response_bytes);
        let expected_controls = controls_from_text(text_field(response, "controls"));
        assert_eq!(response_controls, expected_controls);
        assert_eq!(
            String::from_utf8(apc_parts(&response_bytes).1.to_vec()).expect("ASCII reply payload"),
            text_field(response, "payload")
        );
        assert_eq!(text_field(response, "payload"), "OK");
        assert_eq!(response_controls.get("i").map(String::as_str), image_id);
        assert_eq!(response_controls.get("p").map(String::as_str), placement_id);
    } else {
        assert!(response.is_null());
    }
    assert_eq!(response.is_object(), response_expected, "response presence for {name}");
    match witness {
        Some(id) => {
            let evidence = capture(root, id);
            assert_eq!(text_field(operation, "witness"), id);
            let hash = text_field(evidence, "sha256");
            assert_eq!(hash.len(), 64);
            assert!(
                hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
            );
            assert!(number_field(evidence, "width") > 0);
            assert!(number_field(evidence, "height") > 0);
        }
        None => assert!(field(operation, "witness").is_null()),
    }
    let observed = operation_state(root, name);
    assert_eq!(fixture_state(text_field(operation, "state")), observed);
}

fn controls_from_text(value: &str) -> std::collections::BTreeMap<String, String> {
    value
        .split(',')
        .filter_map(|field| field.split_once('='))
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect()
}

#[test]
fn exact_profile_fixture_binds_build_session_operations_and_witnesses() {
    let root = fixture_value();
    let root = root.as_object().expect("fixture object");
    assert_eq!(text_field(root, "schema"), "sytui.iterm2-profile");
    assert_eq!(text_field(root, "revision"), "0.2");
    assert_eq!(text_field(root, "identityHint"), "iTerm2");
    assert_eq!(text_field(root, "build"), "3.6.11");
    assert_eq!(text_field(root, "platform"), "macOS-26.2-arm64");
    let executable = object_field(root, "executable");
    assert_eq!(text_field(executable, "path"), "/Applications/iTerm.app/Contents/MacOS/iTerm2");
    assert_eq!(number_field(executable, "bytes"), 93_211_792);
    assert_eq!(
        text_field(executable, "sha256"),
        "42824bb06b3106f5cdc8a831848a0fd0cd58da8938435035a053bcab5a83d240"
    );
    assert_eq!(text_field(root, "pty"), "/dev/ttys054");
    assert_eq!(number_field(root, "sessionId"), 96_395);
    assert_eq!(number_field(root, "probePid"), 96_397);
    assert_eq!(number_field(root, "sessionGeneration"), 0);
    assert_eq!(text_field(root, "routeGeneration"), "iterm2-3.6.11-physical-1");
    assert_eq!(text_field(root, "fixtureDigestAlgorithm"), "sytui.graphics-content-v1");
    assert_eq!(text_field(root, "fixtureDigest"), PROFILE_FIXTURE_DIGEST);
    assert_eq!(fixture_digest(PROFILE_FIXTURE), text_field(root, "fixtureDigest"));

    let captures = field(root, "captures").as_array().expect("capture array");
    assert_eq!(captures.len(), 4);
    let mut capture_ids = BTreeSet::new();
    for capture in captures {
        let capture = capture.as_object().expect("capture object");
        assert!(capture_ids.insert(text_field(capture, "id")));
        let hash = text_field(capture, "sha256");
        assert_eq!(hash.len(), 64);
        assert!(hash.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)));
        assert_eq!(number_field(capture, "width"), 1_276);
        assert_eq!(number_field(capture, "height"), 1_060);
        assert!(!text_field(capture, "observation").is_empty());
    }
    for id in ["static", "post-delete", "media", "animation"] {
        assert!(capture_ids.contains(id), "missing capture {id}");
    }

    let operations = field(root, "operations").as_array().expect("operation array");
    assert_eq!(operations.len(), OPERATION_NAMES.len());
    let mut names = BTreeSet::new();
    for candidate in operations {
        let operation = candidate.as_object().expect("operation object");
        let name = text_field(operation, "name");
        assert!(names.insert(name));
        assert_operation(root, operation);
    }
    for name in OPERATION_NAMES {
        assert!(names.contains(name), "missing operation {name}");
    }

    let profile = object_field(root, "profile");
    let derived = [
        ("staticPlacement", operation_state(root, "place-negative-z")),
        ("zOrderText", operation_state(root, "place-positive-z-text")),
        ("cropOffset", operation_state(root, "place-crop-offset")),
        ("replacement", operation_state(root, "replace-placement")),
        ("deletion", operation_state(root, "delete-image")),
        ("placeholder", operation_state(root, "place-placeholder")),
        ("relativePlacement", operation_state(root, "place-relative")),
        ("inlineMedia", operation_state(root, "iterm2-inline-media")),
        (
            "animation",
            all(&[
                operation_state(root, "animation-frame-load"),
                operation_state(root, "animation-frame-compose"),
                operation_state(root, "animation-control"),
            ]),
        ),
    ];
    for (feature, state) in derived {
        assert_eq!(fixture_state(text_field(profile, feature)), state, "feature {feature}");
    }
    let fixture = profile_from_fixture(root);
    assert_eq!(fixture.build, Some("3.6.11"));
    assert_eq!(fixture.platform, Some("macOS-26.2-arm64"));
    assert_eq!(fixture.deletion, FixtureState::Supported);
    assert_eq!(fixture.animation, FixtureState::Unknown);
    let composition = fixture.composition(0);
    assert!(composition.supports(CompositionFeature::StaticMedia));
    assert!(composition.supports(CompositionFeature::StaticComposition));
    assert!(composition.supports(CompositionFeature::InteractivePlacement));
    assert_eq!(media_tier(0, fixture), Some(CapabilityTier::Media));
}

#[test]
fn exact_profile_fixture_digest_rejects_tampering() {
    let root = fixture_value();
    let root = root.as_object().expect("fixture object");
    let tampered = PROFILE_FIXTURE.replacen("\"build\": \"3.6.11\"", "\"build\": \"3.6.12\"", 1);
    assert_ne!(fixture_digest(&tampered), text_field(root, "fixtureDigest"));
}

fn record(generation: u64, state: CapabilityEvidence) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        state,
        CapabilityEvidenceSource::LiveBehavior,
        CapabilityConfidence::Observed,
        generation,
        1,
    )
}

fn media_tier(generation: u64, fixture: Iterm2ProfileFixture) -> Option<CapabilityTier> {
    let media = record(generation, fixture.inline_media.evidence());
    let mut encoding = GraphicsCapabilityProfile::unknown(generation);
    let _ = encoding.merge_encoding(GraphicsEncoding::Iterm2Image, media);
    let route = TransferRouteEvidence::new(TransferRoute::Local, media);
    let transfer = TransferCapabilities::from_observations(
        route,
        &[TransferCapabilityObservation::new(
            TransferMedia::Direct,
            media,
            TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        )],
    );
    let mut route_capabilities =
        TerminalRouteCapabilities::from_terminal_for(generation, TerminalCapabilities::supported());
    route_capabilities.graphics.images = media;
    let evidence = TierEvidence::new(
        InputCapabilities::classic_for_session(generation),
        TerminalTextGeometryCapabilities::new(generation),
        encoding,
        transfer,
        fixture.composition(generation),
        route_capabilities,
    );
    CapabilityTier::Media.resolve(&evidence).tier
}

#[test]
fn split_kitty_replies_are_profile_fixture_evidence() {
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b\\"), FixtureState::Supported);
    assert_eq!(parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"), FixtureState::Unsupported);
    assert_eq!(parse_state(b"\x1b_Gi=31;OK\x1b"), FixtureState::Unknown);
}

#[test]
fn animation_requires_every_exercised_operation() {
    assert_eq!(
        all(&[FixtureState::Supported, FixtureState::Supported, FixtureState::Supported,]),
        FixtureState::Supported
    );
    assert_eq!(
        all(&[FixtureState::Supported, FixtureState::Unsupported]),
        FixtureState::Unsupported
    );
    assert_eq!(all(&[FixtureState::Supported, FixtureState::Unknown]), FixtureState::Unknown);
    assert_eq!(all(&[]), FixtureState::Unknown);
}

#[test]
fn independent_inline_media_survives_kitty_compositor_failure() {
    let fixture = Iterm2ProfileFixture::synthetic_failure();
    assert_eq!(fixture.build, Some("fixture"));
    assert_eq!(fixture.animation, FixtureState::Unknown);
    assert_eq!(media_tier(7, fixture), Some(CapabilityTier::Media));

    let mut encoding = GraphicsCapabilityProfile::unknown(7);
    let _ = encoding.observe_encoding(
        GraphicsEncoding::Iterm2Image,
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::LiveBehavior,
        CapabilityConfidence::Observed,
    );
    assert!(encoding.supports_encoding(GraphicsEncoding::Iterm2Image));
    assert!(!fixture.composition(7).supports(CompositionFeature::StaticComposition));
}

#[test]
fn missing_physical_build_does_not_infer_from_product_identity() {
    let fixture = Iterm2ProfileFixture::uncertified();
    assert_eq!(fixture.identity_hint, "iTerm2");
    assert_eq!(fixture.build, None);
    assert_eq!(fixture.animation, FixtureState::Unknown);
    assert_eq!(fixture.inline_media, FixtureState::Unknown);
    assert_eq!(media_tier(7, fixture), Some(CapabilityTier::Cell));
}
