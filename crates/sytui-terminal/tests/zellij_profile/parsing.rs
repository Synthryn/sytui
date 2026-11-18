use super::*;

pub(super) fn parse_record(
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

pub(super) fn required<'a>(fields: &'a BTreeMap<&str, &str>, key: &str) -> Result<&'a str, String> {
    fields.get(key).copied().ok_or_else(|| format!("capture field {key:?} is missing"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_u16(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u16, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u16"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_u32(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u32, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u32"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_u64(fields: &BTreeMap<&str, &str>, key: &str) -> Result<u64, String> {
    required(fields, key)?.parse().map_err(|_| format!("capture field {key:?} is not u64"))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_hex(value: &str) -> Result<Vec<u8>, String> {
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

pub(super) fn current(record: &CaptureRecord, generation: &ProbeGeneration) -> bool {
    record.generation == generation.session() && record.route == generation.route()
}

pub(super) fn parse_reply_state(bytes: &[u8]) -> FixtureState {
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

pub(super) fn state_record(
    state: FixtureState,
    generation: u64,
    source: CapabilityEvidenceSource,
) -> CapabilityEvidenceRecord {
    match state {
        FixtureState::Supported => CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            source,
            CapabilityConfidence::Observed,
            generation,
            1,
        ),
        FixtureState::Unsupported => CapabilityEvidenceRecord::new(
            CapabilityEvidence::Unsupported,
            source,
            CapabilityConfidence::Observed,
            generation,
            1,
        ),
        FixtureState::Unknown => CapabilityEvidenceRecord::unknown(generation),
    }
}

pub(super) fn outer_route(capture: &Capture) -> TerminalRouteCapabilities {
    capture.observed_route(CapabilityEvidenceSource::Capture)
}

pub(super) fn mediated_route(capture: &Capture) -> TerminalRouteCapabilities {
    capture.observed_route(CapabilityEvidenceSource::RouteObservation)
}

pub(super) fn disabled_graphics() -> KittyGraphicsCapabilities {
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
