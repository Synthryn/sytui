use super::*;

pub(super) fn decode_hex(value: &str) -> Result<Vec<u8>, Box<dyn Error>> {
    if !value.len().is_multiple_of(2) {
        return Err(std::io::Error::other("hex fixture has odd length").into());
    }
    let mut bytes = Vec::with_capacity(value.len() / 2);
    for pair in value.as_bytes().as_chunks::<2>().0 {
        let text = std::str::from_utf8(pair)?;
        bytes.push(u8::from_str_radix(text, 16)?);
    }
    Ok(bytes)
}

pub(super) const MAX_KITTY_APC_COMMANDS: usize = 64;
pub(super) const MAX_KITTY_APC_COMMAND_BYTES: usize = 16 * 1024;

#[derive(Clone, Debug)]
pub(super) struct ParsedKittyApc {
    pub(super) control: Vec<u8>,
    pub(super) payload: Vec<u8>,
    pub(super) payload_range: Option<Range<usize>>,
}

impl ParsedKittyApc {
    pub(super) fn field<'a>(&'a self, key: &[u8]) -> Result<Option<&'a [u8]>, String> {
        let mut found = None;
        for part in self.control.split(|byte| *byte == b',') {
            let Some(separator) = part.iter().position(|byte| *byte == b'=') else {
                return Err(format!("Kitty APC control field is missing '=': {:?}", self.control));
            };
            let name = &part[..separator];
            let value = &part[separator + 1..];
            if name.is_empty() || value.is_empty() {
                return Err(format!("Kitty APC control field is empty: {:?}", self.control));
            }
            if name == key {
                if found.is_some() {
                    return Err(format!("Kitty APC control field is duplicated: {key:?}"));
                }
                found = Some(value);
            }
        }
        Ok(found)
    }
}

pub(super) fn parse_kitty_apc_commands(stream: &[u8]) -> Result<Vec<ParsedKittyApc>, String> {
    let mut commands = Vec::new();
    let mut offset = 0;
    while offset < stream.len() {
        if !stream[offset..].starts_with(b"\x1b_G") {
            offset = offset.saturating_add(1);
            continue;
        }
        let body_start = offset.saturating_add(3);
        let Some(relative_end) =
            stream[body_start..].windows(2).position(|window| window == b"\x1b\\")
        else {
            return Err(format!("unterminated Kitty APC at byte {offset}"));
        };
        let body_end = body_start.saturating_add(relative_end);
        if body_end.saturating_sub(offset) > MAX_KITTY_APC_COMMAND_BYTES {
            return Err(format!("Kitty APC exceeds {MAX_KITTY_APC_COMMAND_BYTES} bytes"));
        }
        if commands.len() >= MAX_KITTY_APC_COMMANDS {
            return Err(format!("more than {MAX_KITTY_APC_COMMANDS} Kitty APC commands"));
        }
        let body = &stream[body_start..body_end];
        let (control, payload, payload_range) = match body.iter().position(|byte| *byte == b';') {
            Some(separator) => (
                body[..separator].to_vec(),
                body[separator + 1..].to_vec(),
                Some(body_start.saturating_add(separator).saturating_add(1)..body_end),
            ),
            None => (body.to_vec(), Vec::new(), None),
        };
        if control.is_empty() {
            return Err(format!("Kitty APC has no control data at byte {offset}"));
        }
        let command = ParsedKittyApc { control, payload, payload_range };
        command.field(b"a")?;
        commands.push(command);
        offset = body_end.saturating_add(2);
    }
    Ok(commands)
}

pub(super) fn base64_value(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

pub(super) fn decode_base64(value: &[u8]) -> Result<Vec<u8>, String> {
    if !value.len().is_multiple_of(4) {
        return Err(format!("base64 payload has length {}", value.len()));
    }
    let mut decoded = Vec::with_capacity(value.len().saturating_mul(3) / 4);
    for (index, quartet) in value.as_chunks::<4>().0.iter().enumerate() {
        let last = index.saturating_add(1) == value.len() / 4;
        let first = base64_value(quartet[0])
            .ok_or_else(|| format!("invalid base64 byte 0x{:02x}", quartet[0]))?;
        let second = base64_value(quartet[1])
            .ok_or_else(|| format!("invalid base64 byte 0x{:02x}", quartet[1]))?;
        decoded.push((first << 2) | (second >> 4));
        match (quartet[2], quartet[3]) {
            (b'=', b'=') => {
                if !last || second & 0x0f != 0 {
                    return Err("non-canonical base64 padding".to_owned());
                }
            }
            (third, b'=') => {
                if !last {
                    return Err("base64 padding appears before the final quartet".to_owned());
                }
                let third = base64_value(third)
                    .ok_or_else(|| format!("invalid base64 byte 0x{third:02x}"))?;
                if third & 0x03 != 0 {
                    return Err("non-canonical base64 padding".to_owned());
                }
                decoded.push((second << 4) | (third >> 2));
            }
            (third, fourth) => {
                let third = base64_value(third)
                    .ok_or_else(|| format!("invalid base64 byte 0x{third:02x}"))?;
                let fourth = base64_value(fourth)
                    .ok_or_else(|| format!("invalid base64 byte 0x{fourth:02x}"))?;
                decoded.push((second << 4) | (third >> 2));
                decoded.push((third << 6) | fourth);
            }
        }
    }
    Ok(decoded)
}

pub(super) fn kitty_usize(command: &ParsedKittyApc, key: &[u8]) -> Result<usize, String> {
    let value = command.field(key)?.ok_or_else(|| format!("Kitty APC is missing {key:?}"))?;
    let text = std::str::from_utf8(value)
        .map_err(|error| format!("invalid Kitty APC integer: {error}"))?;
    text.parse::<usize>().map_err(|error| format!("invalid Kitty APC integer {text:?}: {error}"))
}

#[derive(Debug, Default, Eq, PartialEq)]
pub(super) struct PhysicalActionCounts {
    pub(super) direct_frames: usize,
    pub(super) chunked_frames: usize,
    pub(super) placements: usize,
    pub(super) deletes: usize,
    pub(super) probes: usize,
}

#[derive(Debug)]
pub(super) struct PendingKittyTransfer {
    pub(super) width: usize,
    pub(super) height: usize,
    pub(super) encoded: Vec<u8>,
}

pub(super) fn finish_kitty_transfer(
    transfer: &PendingKittyTransfer,
    expected_payload_bytes: usize,
    expected_payload_sha256: &str,
) -> Result<(), String> {
    let decoded = decode_base64(&transfer.encoded)?;
    let declared_bytes = transfer
        .width
        .checked_mul(transfer.height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| "Kitty transfer dimensions overflow".to_owned())?;
    if declared_bytes != expected_payload_bytes {
        return Err(format!(
            "Kitty transfer declares {declared_bytes} bytes, fixture declares {expected_payload_bytes}"
        ));
    }
    if decoded.len() != declared_bytes {
        return Err(format!(
            "Kitty transfer reassembled {} bytes, declared {declared_bytes}",
            decoded.len()
        ));
    }
    let digest = sha256_hex(&decoded);
    if digest != expected_payload_sha256 {
        return Err(format!("Kitty transfer digest {digest} != {expected_payload_sha256}"));
    }
    Ok(())
}

fn sha256_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(bytes) {
        hex.push(char::from(DIGITS[usize::from(byte >> 4)]));
        hex.push(char::from(DIGITS[usize::from(byte & 15)]));
    }
    hex
}

pub(super) fn parse_physical_capture(
    stream: &[u8],
    expected_payload_bytes: usize,
    expected_payload_sha256: &str,
) -> Result<PhysicalActionCounts, String> {
    let commands = parse_kitty_apc_commands(stream)?;
    let mut counts = PhysicalActionCounts::default();
    let mut placements = BTreeSet::new();
    let mut pending = None;
    for command in &commands {
        let action = command.field(b"a")?;
        if pending.is_some() && !(action.is_none() && command.control.as_slice() == b"m=0") {
            return Err("Kitty transfer is missing its final chunk".to_owned());
        }
        match action {
            Some(action) if action == b"q" => {
                if command.field(b"t")? != Some(b"d".as_slice())
                    || command.field(b"f")? != Some(b"24".as_slice())
                {
                    return Err("Kitty probe is not an RGB direct query".to_owned());
                }
                if decode_base64(&command.payload)?.len() != 3 {
                    return Err("Kitty probe payload is not one RGB pixel".to_owned());
                }
                counts.probes = counts.probes.saturating_add(1);
            }
            Some(action) if action == b"t" => {
                if command.field(b"t")? != Some(b"d".as_slice())
                    || command.field(b"f")? != Some(b"32".as_slice())
                {
                    return Err("Kitty transfer is not an RGBA direct transfer".to_owned());
                }
                let width = kitty_usize(command, b"s")?;
                let height = kitty_usize(command, b"v")?;
                if width == 0 || height == 0 || kitty_usize(command, b"i")? == 0 {
                    return Err("Kitty transfer has an invalid identity or size".to_owned());
                }
                match command.field(b"m")? {
                    Some(more) if more == b"1" => {
                        counts.chunked_frames = counts.chunked_frames.saturating_add(1);
                        pending = Some(PendingKittyTransfer {
                            width,
                            height,
                            encoded: command.payload.clone(),
                        });
                    }
                    Some(more) if more == b"0" => {
                        counts.direct_frames = counts.direct_frames.saturating_add(1);
                        finish_kitty_transfer(
                            &PendingKittyTransfer {
                                width,
                                height,
                                encoded: command.payload.clone(),
                            },
                            expected_payload_bytes,
                            expected_payload_sha256,
                        )?;
                    }
                    Some(more) => return Err(format!("unsupported Kitty transfer m={more:?}")),
                    None => return Err("Kitty transfer is missing m".to_owned()),
                }
            }
            Some(action) if action == b"p" => {
                if !command.payload.is_empty() {
                    return Err("Kitty placement unexpectedly carries a payload".to_owned());
                }
                let image = kitty_usize(command, b"i")?;
                let placement = kitty_usize(command, b"p")?;
                if image == 0 || placement == 0 {
                    return Err("Kitty placement has a zero identity".to_owned());
                }
                // A resize replay reuses (image, placement); count logical identities.
                placements.insert((image, placement));
            }
            Some(action) if action == b"d" => {
                if !command.payload.is_empty()
                    || kitty_usize(command, b"i")? == 0
                    || command.field(b"d")?.is_none()
                {
                    return Err("Kitty delete is malformed".to_owned());
                }
                counts.deletes = counts.deletes.saturating_add(1);
            }
            Some(action) => return Err(format!("unsupported Kitty action {action:?}")),
            None if command.control.as_slice() == b"m=0" => {
                let transfer = pending
                    .take()
                    .ok_or_else(|| "Kitty continuation has no transfer".to_owned())?;
                let mut transfer = transfer;
                transfer.encoded.extend_from_slice(&command.payload);
                finish_kitty_transfer(&transfer, expected_payload_bytes, expected_payload_sha256)?;
            }
            None => return Err(format!("unsupported Kitty control {:?}", command.control)),
        }
    }
    if pending.is_some() {
        return Err("Kitty transfer ended without a final chunk".to_owned());
    }
    counts.placements = placements.len();
    Ok(counts)
}

pub(super) fn metadata_usize(metadata: &serde_json::Value, key: &str) -> usize {
    let value = metadata.get(key).and_then(serde_json::Value::as_u64);
    assert!(value.is_some(), "physical SSH metadata field {key:?} is not a usize");
    value.and_then(|value| usize::try_from(value).ok()).unwrap_or_default()
}

pub(super) fn count_bytes(haystack: &[u8], needle: &[u8]) -> usize {
    haystack.windows(needle.len()).filter(|window| *window == needle).count()
}

pub(super) fn ordered_markers(bytes: &[u8], markers: &[&[u8]]) -> bool {
    let mut offset = 0;
    for marker in markers {
        let Some(relative) =
            bytes[offset..].windows(marker.len()).position(|window| window == *marker)
        else {
            return false;
        };
        offset = offset.saturating_add(relative).saturating_add(marker.len());
    }
    true
}
