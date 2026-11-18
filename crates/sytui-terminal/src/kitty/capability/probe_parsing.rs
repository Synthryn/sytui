/// Parse one input event as a strictly correlated KGP response.
///
/// Only an APC reply whose command is exactly `Gi=<id>` is accepted. A
/// printable payload other than the exact `OK` token is an explicit terminal
/// error; every other record is malformed and remains disabled.
///
/// # Errors
///
/// Returns [`KittyProbeError::MalformedReply`] when the record is not an APC
/// reply with a positive `Gi` id and bounded printable payload.
pub fn parse_kitty_reply(record: &TerminalInputEvent) -> Result<KittyProbeReply, KittyProbeError> {
    let InputEvent::Reply { kind, command, payload } = &record.event else {
        return Err(KittyProbeError::MalformedReply);
    };
    if *kind != InputReplyKind::Apc {
        return Err(KittyProbeError::MalformedReply);
    }
    let id = parse_command_id(command)?;
    parse_payload(id, payload)
}

/// Compatibility spelling for [`parse_kitty_reply`].
///
/// # Errors
///
/// Returns the same error as [`parse_kitty_reply`].
pub fn parse_kitty_graphics_reply(
    record: &TerminalInputEvent,
) -> Result<KittyProbeReply, KittyProbeError> {
    parse_kitty_reply(record)
}

/// Parse the bounded payload from an already-correlated KGP reply.
///
/// This is useful when [`crate::AsyncProbeCoordinator`] has already validated the
/// command and generation and returned only its payload in a completion event.
///
/// # Errors
///
/// Returns [`KittyProbeError::MalformedReply`] for an empty, non-printable, or
/// over-sized payload.
pub fn parse_kitty_reply_payload(
    id: KittyQueryId,
    payload: &str,
) -> Result<KittyProbeReply, KittyProbeError> {
    parse_payload(id, payload)
}

/// Parse a primary device-attributes input event.
///
/// # Errors
///
/// Returns [`KittyProbeError::MalformedDeviceAttributes`] when the record is
/// not a bounded CSI `c` reply with numeric fields.
#[expect(clippy::map_err_ignore, reason = "the discarded source adds nothing to the returned error")]
pub fn parse_device_attributes(
    record: &TerminalInputEvent,
) -> Result<KittyDeviceAttributes, KittyProbeError> {
    let InputEvent::Reply { kind, command, payload } = &record.event else {
        return Err(KittyProbeError::MalformedDeviceAttributes);
    };
    if *kind != InputReplyKind::Csi || command != "c" || payload.is_empty() {
        return Err(KittyProbeError::MalformedDeviceAttributes);
    }
    let mut parameters = Vec::new();
    for field in payload.split(';') {
        if parameters.len() >= MAX_KITTY_DA_FIELDS || field.is_empty() {
            return Err(KittyProbeError::MalformedDeviceAttributes);
        }
        if !field.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(KittyProbeError::MalformedDeviceAttributes);
        }
        let value = field.parse::<u32>().map_err(|_| KittyProbeError::MalformedDeviceAttributes)?;
        parameters.push(value);
    }
    Ok(KittyDeviceAttributes { parameters })
}

/// Return whether a record is a syntactically valid DA1 reply.
#[must_use]
pub fn is_device_attributes(record: &TerminalInputEvent) -> bool {
    parse_device_attributes(record).is_ok()
}

#[expect(clippy::map_err_ignore, reason = "the discarded source adds nothing to the returned error")]
fn parse_command_id(command: &str) -> Result<KittyQueryId, KittyProbeError> {
    let value = command.strip_prefix("Gi=").ok_or(KittyProbeError::MalformedReply)?;
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(KittyProbeError::MalformedReply);
    }
    let value = value.parse::<u32>().map_err(|_| KittyProbeError::InvalidId)?;
    KittyQueryId::new(value)
}

fn parse_payload(id: KittyQueryId, payload: &str) -> Result<KittyProbeReply, KittyProbeError> {
    if payload.len() > MAX_KITTY_REPLY_BYTES
        || !payload.bytes().all(|byte| (0x20..=0x7e).contains(&byte))
        || payload.is_empty()
    {
        return Err(KittyProbeError::MalformedReply);
    }
    if payload == "OK" {
        return Ok(KittyProbeReply::Success { id });
    }
    Ok(KittyProbeReply::Error { id, message: payload.to_owned() })
}
