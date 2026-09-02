use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CapabilityTier, CompositionCapabilities, CompositionFeature, GraphicsCapabilityProfile,
    GraphicsEncoding, InputCapabilities, InputEvent, InputParser, InputReplyKind,
    TerminalCapabilities, TerminalRouteCapabilities, TerminalTextGeometryCapabilities,
    TierEvidence, TransferCapabilities, TransferCapabilityObservation, TransferLimits,
    TransferMedia, TransferReplyExpectation, TransferRoute, TransferRouteEvidence,
    parse_kitty_reply,
};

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
    replacement_and_deletion: FixtureState,
    placeholder_and_relative: FixtureState,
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
            replacement_and_deletion: FixtureState::Unknown,
            placeholder_and_relative: FixtureState::Unknown,
            animation: FixtureState::Unknown,
            inline_media: FixtureState::Unknown,
        }
    }

    fn from_observations(
        build: &'static str,
        platform: &'static str,
        static_features: [FixtureState; 4],
        replacement_and_deletion: FixtureState,
        animation_frames: &[FixtureState],
        inline_media: FixtureState,
    ) -> Self {
        let [static_placement, z_order_and_text, crop_and_offset, placeholder_and_relative] =
            static_features;
        Self {
            identity_hint: "iTerm2",
            build: Some(build),
            platform: Some(platform),
            static_placement,
            z_order_and_text,
            crop_and_offset,
            replacement_and_deletion,
            placeholder_and_relative,
            animation: all(animation_frames),
            inline_media,
        }
    }

    fn composition(self, generation: u64) -> CompositionCapabilities {
        let mut composition = CompositionCapabilities::unknown(generation);
        let static_features = [
            self.static_placement,
            self.z_order_and_text,
            self.crop_and_offset,
            self.placeholder_and_relative,
        ];
        let _ = composition.record(
            CompositionFeature::StaticComposition,
            all(&static_features).evidence(),
            CapabilityEvidenceSource::LiveBehavior,
            CapabilityConfidence::Observed,
        );
        let _ = composition.record(
            CompositionFeature::InteractivePlacement,
            self.replacement_and_deletion.evidence(),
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

fn parse_operation_state(bytes: &[u8]) -> FixtureState {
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
    match record.event {
        InputEvent::Reply { kind: InputReplyKind::Apc, payload, .. } if payload == "OK" => {
            FixtureState::Supported
        }
        InputEvent::Reply { kind: InputReplyKind::Apc, .. } => FixtureState::Unsupported,
        _ => FixtureState::Unknown,
    }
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
    let fixture = Iterm2ProfileFixture::from_observations(
        "fixture",
        "synthetic",
        [
            parse_state(b"\x1b_Gi=31;OK\x1b\\"),
            parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"),
            parse_state(b"\x1b_Gi=31;OK\x1b\\"),
            parse_state(b"\x1b_Gi=31;OK\x1b\\"),
        ],
        parse_state(b"\x1b_Gi=31;EINVAL\x1b\\"),
        &[
            parse_state(b"\x1b_Gi=31;OK\x1b\\"),
            parse_state(b"\x1b_Gi=31;OK\x1b"),
            parse_state(b"\x1b_Gi=31;OK\x1b\\"),
        ],
        parse_state(b"\x1b_Gi=31;OK\x1b\\"),
    );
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
fn exact_build_profile_uses_only_observed_static_features() {
    let fixture = Iterm2ProfileFixture::from_observations(
        "3.6.11",
        "macOS-26.2-arm64",
        [
            parse_operation_state(b"\x1b_Gi=1,p=1;OK\x1b\\"),
            parse_operation_state(b"\x1b_Gi=1,p=1;OK\x1b\\"),
            parse_operation_state(b"\x1b_Gi=2,p=2;OK\x1b\\"),
            parse_operation_state(b"\x1b_Gi=1,p=4;OK\x1b\\"),
        ],
        parse_operation_state(b"\x1b_Gi=1,p=1;OK\x1b\\"),
        &[FixtureState::Unknown, FixtureState::Unknown, FixtureState::Unknown],
        FixtureState::Supported,
    );
    assert_eq!(fixture.build, Some("3.6.11"));
    assert_eq!(fixture.platform, Some("macOS-26.2-arm64"));
    assert_eq!(fixture.animation, FixtureState::Unknown);
    let composition = fixture.composition(7);
    assert!(composition.supports(CompositionFeature::StaticMedia));
    assert!(composition.supports(CompositionFeature::StaticComposition));
    assert!(composition.supports(CompositionFeature::InteractivePlacement));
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
