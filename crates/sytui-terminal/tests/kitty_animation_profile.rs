#![expect(
    clippy::expect_used,
    clippy::panic,
    reason = "The checked-in physical fixture must fail immediately when malformed."
)]

use serde_json::{Map, Value};
use sytui_terminal::{
    AnimationFrameCapabilityReason, CapabilityConfidence, CapabilityEvidence,
    CapabilityEvidenceRecord, CapabilityEvidenceSource, CompositionCapabilities,
    GraphicsCapabilityProfile, KittyAnimationCapabilityContext, KittyAnimationPhysicalCapture,
    KittyAnimationProfileIdentity, TerminalRouteCapabilities, TransferCapabilities, TransferLimits,
    TransferMedia, TransferRoute, TransferRouteEvidence,
};

const MANIFEST: &str = include_str!("fixtures/kitty-animation-physical.json");
const TRANSCRIPT: &[u8] = include_bytes!("fixtures/kitty-animation-physical.transcript");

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

fn context(capture: KittyAnimationPhysicalCapture) -> KittyAnimationCapabilityContext {
    let generation = capture.generation().clone();
    let profile = KittyAnimationProfileIdentity::new(capture.profile().as_str())
        .expect("captured profile identity");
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
fn physical_manifest_contains_only_bounded_non_sensitive_provenance() {
    let root: Value = serde_json::from_str(MANIFEST).expect("valid fixture JSON");
    assert_eq!(
        root.get("schema").and_then(Value::as_str),
        Some("sytui.kitty-animation-physical.v1")
    );
    let provenance = root.get("provenance").and_then(Value::as_object).expect("provenance object");
    assert_eq!(string(provenance, "source"), "physical");
    assert_eq!(string(provenance, "kitty_version"), "0.48.1");
    assert_eq!(string(provenance, "platform"), "macos-arm64");
    assert_eq!(string(provenance, "profile"), "kitty-0.48.1-macos-arm64");
    assert_eq!(string(provenance, "route"), "kitty-reference");
    assert_eq!(number(provenance, "capture_id"), 1);
    assert_eq!(number(provenance, "protocol_image_id"), 257);
    assert_eq!(provenance.get("physical_complete").and_then(Value::as_bool), Some(true));
    assert_eq!(provenance.get("cleaned_up").and_then(Value::as_bool), Some(true));
    assert_eq!(string(provenance, "visual_capture"), "not_claimed");
    assert_eq!(
        string(provenance, "official_release"),
        "https://github.com/kovidgoyal/kitty/releases/tag/v0.48.1"
    );
    assert_eq!(
        string(provenance, "official_dmg_sha256"),
        "6d4e683945815e9d5ca42eac9480a3692258cf6145c823b92623f54b5dfa4b36"
    );
    assert_eq!(
        string(provenance, "official_signature"),
        "https://github.com/kovidgoyal/kitty/releases/download/v0.48.1/kitty-0.48.1.dmg.sig"
    );
    assert_eq!(
        string(provenance, "gpg_key_fingerprint"),
        "3CE1780F78DD88DF45194FD706BC317B515ACE7C"
    );
    assert_eq!(string(provenance, "gpg_signature"), "good");
    assert_eq!(string(provenance, "mounted_app_codesign"), "valid");
    assert_eq!(
        string(provenance, "mounted_executable_sha256"),
        "cd7bbe79dcaa6b9e904b9c84006b5b2a01b34ed47c5c0b4a3fac677ac16f1f6a"
    );
    assert_eq!(
        string(provenance, "capture_json_sha256"),
        "de5f05f63ed8609719a57e76e21120dddd21d6636ba6c1bb990952b8c94e506a"
    );
    assert_eq!(
        string(provenance, "raw_sha256"),
        "f7f94c9c1db431b89606e195a6a5e05591fd92212de275c6e953d9b91ec5e601"
    );
    assert_eq!(
        string(provenance, "profile_sidecar_sha256"),
        "a9eac16c97e4733c7bc54d30c19664a9f4eba83e0845682083a3daf240bf31df"
    );
    let transcript = root.get("transcript").and_then(Value::as_object).expect("transcript object");
    assert_eq!(number(transcript, "bytes"), TRANSCRIPT.len() as u64);
    assert_eq!(
        string(transcript, "sha256"),
        "8d71ab9f38bd809a4118709f63b56c36e02ebe1012039e0e066a0f45a9c4aac6"
    );
    assert!(!MANIFEST.contains("localhost"));
    assert!(!MANIFEST.contains("/dev/ttys"));
}

#[test]
fn bound_transcript_authorizes_only_the_exact_current_kitty_context() {
    let capture = KittyAnimationPhysicalCapture::from_transcript(TRANSCRIPT)
        .expect("canonical physical transcript");
    let context = context(capture.clone());
    assert_eq!(CompositionCapabilities::media_only(7).animation_frame_decision(&context), Ok(()));
    assert_eq!(capture.capture_id(), 1);
    assert_eq!(capture.image_id(), 257);
    assert_eq!(capture.generation().session(), 7);
    assert_eq!(capture.generation().route(), "kitty-reference");
    assert_eq!(capture.profile().as_str(), "kitty-0.48.1-macos-arm64");
}

#[test]
fn transcript_missing_extra_or_tampered_fields_fail_without_a_skip() {
    let mut tampered = TRANSCRIPT.to_vec();
    tampered[0] ^= 1;
    assert_eq!(
        KittyAnimationPhysicalCapture::from_transcript(&tampered),
        Err(AnimationFrameCapabilityReason::RawMismatch)
    );
    let missing_start = TRANSCRIPT
        .windows(b"record order=8".len())
        .position(|window| window == b"record order=8")
        .expect("compose reply record");
    let missing_end = TRANSCRIPT[missing_start..]
        .iter()
        .position(|byte| *byte == b'\n')
        .map(|offset| missing_start + offset + 1)
        .expect("compose reply line ending");
    let mut missing = TRANSCRIPT.to_vec();
    missing.drain(missing_start..missing_end);
    assert_eq!(
        KittyAnimationPhysicalCapture::from_transcript(&missing),
        Err(AnimationFrameCapabilityReason::RawMismatch)
    );
    let mut extra = TRANSCRIPT.to_vec();
    extra.extend_from_slice(b"extra=field\n");
    assert_eq!(
        KittyAnimationPhysicalCapture::from_transcript(&extra),
        Err(AnimationFrameCapabilityReason::RawMismatch)
    );
    let capture = KittyAnimationPhysicalCapture::from_transcript(TRANSCRIPT)
        .expect("canonical physical transcript");
    assert_eq!(
        capture.validate_for(
            &sytui_terminal::ProbeGeneration::new(7, "other-route").expect("generation"),
            capture.profile(),
        ),
        Err(AnimationFrameCapabilityReason::GenerationMismatch)
    );
    let swapped_profile = KittyAnimationProfileIdentity::new("kitty-swapped").expect("profile");
    assert_eq!(
        capture.validate_for(capture.generation(), &swapped_profile),
        Err(AnimationFrameCapabilityReason::ProfileMismatch)
    );
}
