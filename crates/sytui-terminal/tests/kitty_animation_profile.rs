#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "The checked-in physical fixture must fail immediately when malformed."
)]

use serde_json::{Map, Value};
use sytui_terminal::{
    AnimationFrameCapabilityReason, CapabilityConfidence, CapabilityEvidence,
    CapabilityEvidenceRecord, CapabilityEvidenceSource, CompositionCapabilities,
    GraphicsCapabilityProfile, KittyAnimationCapabilityContext, KittyAnimationFrameCapture,
    KittyAnimationOperation, KittyAnimationOperationCapture, KittyAnimationPhysicalCapture,
    KittyAnimationProfileIdentity, KittyAnimationWireEvidence, TerminalRouteCapabilities,
    TransferCapabilities, TransferLimits, TransferMedia, TransferRoute, TransferRouteEvidence,
};

const FIXTURE: &str = include_str!("fixtures/kitty-animation-physical.json");
const RAW_CAPTURE: &str = "/tmp/sytui-257-physical/kitty-bytes.bin";

fn object<'a>(value: &'a Value, name: &str) -> &'a Map<String, Value> {
    value
        .get(name)
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("fixture field {name} is not an object"))
}

fn string<'a>(value: &'a Map<String, Value>, name: &str) -> &'a str {
    value
        .get(name)
        .and_then(Value::as_str)
        .unwrap_or_else(|| panic!("fixture field {name} is not text"))
}

fn number(value: &Map<String, Value>, name: &str) -> u64 {
    value
        .get(name)
        .and_then(Value::as_u64)
        .unwrap_or_else(|| panic!("fixture field {name} is not an integer"))
}

fn decode_hex(value: &str) -> Vec<u8> {
    value
        .as_bytes()
        .chunks_exact(2)
        .map(|pair| {
            u8::from_str_radix(std::str::from_utf8(pair).expect("ASCII hex"), 16).expect("hex byte")
        })
        .collect()
}

fn generation(value: &Map<String, Value>) -> sytui_terminal::ProbeGeneration {
    let generation = value
        .get("generation")
        .and_then(Value::as_object)
        .unwrap_or_else(|| panic!("fixture generation is not an object"));
    sytui_terminal::ProbeGeneration::new(number(generation, "session"), string(generation, "route"))
        .expect("bounded fixture generation")
}

fn operation<'a>(root: &'a Value, kind: &str) -> &'a Map<String, Value> {
    root.get("operations")
        .and_then(Value::as_array)
        .and_then(|operations| {
            operations.iter().find_map(|operation| {
                let operation = operation.as_object()?;
                (string(operation, "kind") == kind).then_some(operation)
            })
        })
        .unwrap_or_else(|| panic!("missing {kind} operation"))
}

fn operation_capture(
    operation: &Map<String, Value>,
    kind: KittyAnimationOperation,
) -> KittyAnimationOperationCapture {
    let profile = KittyAnimationProfileIdentity::new(string(operation, "profile"))
        .expect("bounded profile identity");
    let wire = KittyAnimationWireEvidence::new(
        string(operation, "control"),
        u32::try_from(number(operation, "payload_bytes")).expect("payload bound"),
        string(operation, "payload_sha256"),
        usize::try_from(number(operation, "sent_bytes")).expect("sent bound"),
        string(operation, "sent_sha256"),
        decode_hex(string(operation, "reply_hex")),
    )
    .expect("bounded wire evidence");
    KittyAnimationOperationCapture::new(
        kind,
        generation(operation),
        profile,
        number(operation, "capture_id"),
        u32::try_from(number(operation, "protocol_image_id")).expect("image id bound"),
    )
    .expect("capture identity")
    .with_wire(wire)
}

fn context(
    generation: sytui_terminal::ProbeGeneration,
    profile: KittyAnimationProfileIdentity,
    capture: KittyAnimationPhysicalCapture,
) -> KittyAnimationCapabilityContext {
    let session_generation = generation.session();
    let route_evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::RouteObservation,
        CapabilityConfidence::Observed,
        session_generation,
        1,
    );
    let mut route = TerminalRouteCapabilities::unavailable_for(session_generation);
    route.graphics.images = route_evidence;
    let transfer_evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        session_generation,
        1,
    );
    let transfer = TransferCapabilities::from_observations(
        TransferRouteEvidence::new(TransferRoute::Local, route_evidence),
        &[sytui_terminal::TransferCapabilityObservation::new(
            TransferMedia::Direct,
            transfer_evidence,
            sytui_terminal::TransferReplyExpectation::None,
            TransferLimits::default_for(TransferMedia::Direct),
        )],
    );
    KittyAnimationCapabilityContext::new(
        generation,
        profile,
        GraphicsCapabilityProfile::partial(session_generation),
        route,
        transfer,
        Some(capture),
    )
    .expect("complete Kitty animation context")
}

#[test]
fn physical_fixture_pins_provenance_and_exact_animation_vectors() {
    let root: Value = serde_json::from_str(FIXTURE).expect("valid fixture JSON");
    assert_eq!(
        root.get("schema").and_then(Value::as_str),
        Some("sytui.kitty-animation-physical.v1")
    );
    let provenance = object(&root, "provenance");
    assert_eq!(string(provenance, "source"), "physical");
    assert_eq!(string(provenance, "kitty_version"), "0.48.1");
    assert_eq!(string(provenance, "platform"), "macos-arm64");
    assert_eq!(string(provenance, "profile"), "kitty-0.48.1-macos-arm64");
    assert_eq!(string(provenance, "route"), "kitty-reference");
    assert_eq!(number(provenance, "capture_id"), 1);
    assert_eq!(number(provenance, "protocol_image_id"), 257);
    assert_eq!(provenance.get("physical_complete").and_then(Value::as_bool), Some(true));
    assert_eq!(provenance.get("cleaned_up").and_then(Value::as_bool), Some(true));
    assert_eq!(
        string(provenance, "raw_sha256"),
        "f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601"
    );
    assert_eq!(
        string(provenance, "capture_json_sha256"),
        "de5f05f63ed8609719a57e76e21120dddd21d6636ba6c1bb990952b8c94e506a"
    );
    assert_eq!(
        string(provenance, "profile_sidecar_sha256"),
        "a9eac16c97e4733c7bc54d30c19664a9f4eba83e0845682083a3daf240bf31df"
    );
    assert_eq!(string(provenance, "visual_capture"), "not_claimed");
    let raw = object(&root, "raw");
    assert_eq!(number(raw, "bytes"), 22_173);
    assert_eq!(
        string(raw, "sha256"),
        "f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601"
    );
    let marker_order = raw.get("marker_order").and_then(Value::as_array).expect("raw marker order");
    assert_eq!(marker_order.len(), 2);
    assert_eq!(marker_order[0].as_str(), Some("frame-load"));
    assert_eq!(marker_order[1].as_str(), Some("frame-compose"));
    assert_eq!(string(raw, "capture_marker"), "AUTHENTIC FRAME LOAD + COMPOSE COMPLETE");
    assert_eq!(
        string(operation(&root, "frame-load"), "control"),
        "a=f,i=257,f=32,t=d,s=64,v=32,c=1,z=80,q=0"
    );
    assert_eq!(
        string(operation(&root, "frame-compose"), "control"),
        "a=c,i=257,r=2,c=1,x=0,y=0,w=16,h=16,X=32,Y=16,C=1,q=0"
    );
    assert_eq!(
        operation(&root, "frame-load").get("reply_received").and_then(Value::as_bool),
        Some(true)
    );
    assert_eq!(
        operation(&root, "frame-compose").get("reply_received").and_then(Value::as_bool),
        Some(true)
    );
}

#[test]
fn authentic_physical_capture_authorizes_only_when_the_raw_reference_is_available() {
    let Ok(raw) = std::fs::read(RAW_CAPTURE) else { return };
    let root: Value = serde_json::from_str(FIXTURE).expect("valid fixture JSON");
    let load =
        operation_capture(operation(&root, "frame-load"), KittyAnimationOperation::FrameLoad);
    let compose =
        operation_capture(operation(&root, "frame-compose"), KittyAnimationOperation::FrameCompose);
    let profile = KittyAnimationProfileIdentity::new("kitty-0.48.1-macos-arm64").expect("profile");
    let generation =
        sytui_terminal::ProbeGeneration::new(7, "kitty-reference").expect("generation");
    let candidate = KittyAnimationFrameCapture::from_operations(
        generation.clone(),
        profile.clone(),
        Some(load),
        Some(compose),
    )
    .expect("correlated operations");
    let capture = candidate
        .clone()
        .into_physical(
            root.get("provenance")
                .and_then(Value::as_object)
                .map(|provenance| string(provenance, "raw_sha256"))
                .expect("raw digest"),
            &raw,
        )
        .expect("authentic physical capture");
    let mut tampered_raw = raw;
    tampered_raw[0] ^= 1;
    assert_eq!(
        candidate.into_physical(
            "f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601",
            &tampered_raw,
        ),
        Err(AnimationFrameCapabilityReason::RawMismatch)
    );
    assert_eq!(
        capture.validate_for(
            &sytui_terminal::ProbeGeneration::new(8, "kitty-reference").expect("generation"),
            capture.profile(),
        ),
        Err(AnimationFrameCapabilityReason::GenerationMismatch)
    );
    let swapped_profile = KittyAnimationProfileIdentity::new("kitty-swapped").expect("profile");
    assert_eq!(
        capture.validate_for(&generation, &swapped_profile),
        Err(AnimationFrameCapabilityReason::ProfileMismatch)
    );
    let context = context(generation, profile, capture);
    assert_eq!(CompositionCapabilities::media_only(7).animation_frame_decision(&context), Ok(()));
}
