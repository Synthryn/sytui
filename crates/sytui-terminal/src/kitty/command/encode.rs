/// Encode one checked KGP command into a complete APC envelope.
///
/// # Errors
///
/// Returns the command's validation error before any bytes are allocated for
/// the envelope.
pub fn encode_kitty_command(command: &KittyCommand) -> Result<Vec<u8>, KittyCommandError> {
    command.encode()
}

fn collect_fields(
    fields: impl IntoIterator<Item = KittyField>,
) -> Result<Vec<KittyField>, KittyCommandError> {
    let mut collected = Vec::new();
    for field in fields {
        if collected.len() >= MAX_KITTY_COMMAND_FIELDS {
            return Err(KittyCommandError::TooManyFields {
                fields: collected.len().saturating_add(1),
                maximum: MAX_KITTY_COMMAND_FIELDS,
            });
        }
        validate_field(&field)?;
        collected.push(field);
    }
    Ok(collected)
}

fn validate_field(field: &KittyField) -> Result<(), KittyCommandError> {
    let key = field.key();
    if key == b'a' || !is_known_key(key) {
        return Err(KittyCommandError::InvalidField { key });
    }
    field.value_len().map(|_| ())
}

fn control_bytes(fields: &[KittyField]) -> Result<usize, KittyCommandError> {
    if fields.len() > MAX_KITTY_COMMAND_FIELDS {
        return Err(KittyCommandError::TooManyFields {
            fields: fields.len(),
            maximum: MAX_KITTY_COMMAND_FIELDS,
        });
    }
    let mut keys = BTreeSet::new();
    let mut bytes = 3usize;
    for field in fields {
        validate_field(field)?;
        let key = field.key();
        if !keys.insert(key) {
            return Err(KittyCommandError::DuplicateField { key });
        }
        let field_bytes = field.value_len()?;
        bytes = bytes.checked_add(1).and_then(|length| length.checked_add(field_bytes)).ok_or(
            KittyCommandError::ControlTooLarge {
                bytes: usize::MAX,
                maximum: MAX_KITTY_CONTROL_BYTES,
            },
        )?;
    }
    if keys.contains(&b'i') && keys.contains(&b'I') {
        return Err(KittyCommandError::ConflictingIds);
    }
    if bytes > MAX_KITTY_CONTROL_BYTES {
        return Err(KittyCommandError::ControlTooLarge { bytes, maximum: MAX_KITTY_CONTROL_BYTES });
    }
    Ok(bytes)
}

fn validate_complete(
    action: KittyAction,
    fields: &[KittyField],
    payload: &[u8],
) -> Result<(), KittyCommandError> {
    let control_bytes = control_bytes(fields)?;
    let format = fields.iter().find_map(|field| match field {
        KittyField::Format(format) => Some(*format),
        _ => None,
    });
    if fields
        .iter()
        .any(|field| matches!(field, KittyField::Compression(GraphicsCompression::Zlib)))
        && matches!(format, Some(KittyFormat::Png))
    {
        return Err(KittyCommandError::InvalidCompression);
    }
    if payload.len() > MAX_KITTY_PAYLOAD_BYTES {
        return Err(KittyCommandError::PayloadTooLarge {
            bytes: payload.len(),
            maximum: MAX_KITTY_PAYLOAD_BYTES,
        });
    }
    if let Some((index, byte)) =
        payload.iter().copied().enumerate().find(|(_, byte)| !(0x20..=0x7e).contains(byte))
    {
        return Err(KittyCommandError::InvalidPayloadByte { index, byte });
    }
    if action == KittyAction::Delete && !payload.is_empty() {
        return Err(KittyCommandError::PayloadNotAllowed { action });
    }

    let payload_bytes = usize::from(!payload.is_empty()).checked_add(payload.len()).ok_or(
        KittyCommandError::EnvelopeTooLarge {
            bytes: usize::MAX,
            maximum: MAX_KITTY_ENVELOPE_BYTES,
        },
    )?;
    let envelope_bytes = KITTY_APC_PREFIX
        .len()
        .checked_add(control_bytes)
        .and_then(|bytes| bytes.checked_add(payload_bytes))
        .and_then(|bytes| bytes.checked_add(KITTY_APC_TERMINATOR.len()))
        .ok_or(KittyCommandError::EnvelopeTooLarge {
            bytes: usize::MAX,
            maximum: MAX_KITTY_ENVELOPE_BYTES,
        })?;
    if envelope_bytes > MAX_KITTY_ENVELOPE_BYTES {
        return Err(KittyCommandError::EnvelopeTooLarge {
            bytes: envelope_bytes,
            maximum: MAX_KITTY_ENVELOPE_BYTES,
        });
    }
    Ok(())
}

fn validate_positive(key: u8, value: u64) -> Result<(), KittyCommandError> {
    if value == 0 {
        return Err(KittyCommandError::ZeroInteger { key });
    }
    validate_u32(key, value)
}

fn validate_u32(key: u8, value: u64) -> Result<(), KittyCommandError> {
    if value > u64::from(u32::MAX) {
        Err(KittyCommandError::IntegerOverflow { key, value })
    } else {
        Ok(())
    }
}

fn validate_nonnegative(key: u8, value: u64) -> Result<(), KittyCommandError> {
    validate_u32(key, value)
}

fn validate_i32(key: u8, value: i64) -> Result<(), KittyCommandError> {
    if i32::try_from(value).is_ok() {
        Ok(())
    } else {
        Err(KittyCommandError::SignedIntegerOverflow { key, value })
    }
}

fn is_known_key(key: u8) -> bool {
    matches!(
        key,
        b'q' | b'f'
            | b't'
            | b'o'
            | b'm'
            | b's'
            | b'v'
            | b'S'
            | b'O'
            | b'i'
            | b'I'
            | b'p'
            | b'N'
            | b'x'
            | b'y'
            | b'w'
            | b'h'
            | b'X'
            | b'Y'
            | b'c'
            | b'r'
            | b'C'
            | b'U'
            | b'z'
            | b'P'
            | b'Q'
            | b'H'
            | b'V'
            | b'd'
    )
}

fn validate_custom(key: u8, value: &[u8]) -> Result<(), KittyCommandError> {
    // Format and compression are typed fields.  Keeping their custom spellings
    // out prevents typed/custom mixtures from bypassing cross-field checks.
    if matches!(key, b'f' | b'o')
        || !is_known_key(key)
        || value.is_empty()
        || !value
            .iter()
            .all(|byte| (0x20..=0x7e).contains(byte) && !matches!(*byte, b',' | b'=' | b';'))
    {
        return Err(KittyCommandError::InvalidField { key });
    }
    let text = core::str::from_utf8(value).map_err(|_| KittyCommandError::InvalidField { key })?;
    match key {
        b'q' => match text {
            "0" | "1" | "2" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'o' if text == "z" => Ok(()),
        b'f' => match text {
            "24" | "32" | "100" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b't' => match text {
            "d" | "f" | "t" | "s" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'm' => match text {
            "0" | "1" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'i' | b'I' | b'p' | b'P' | b'Q' => validate_custom_id(key, text),
        b's' | b'v' | b'S' | b'w' | b'h' | b'c' | b'r' => text
            .parse::<u64>()
            .map_err(|_| KittyCommandError::InvalidField { key })
            .and_then(|number| validate_positive(key, number)),
        b'O' | b'x' | b'y' | b'X' | b'Y' | b'N' => text
            .parse::<u64>()
            .map_err(|_| KittyCommandError::InvalidField { key })
            .and_then(|number| validate_u32(key, number)),
        b'C' | b'U' => match text {
            "0" | "1" => Ok(()),
            _ => Err(KittyCommandError::InvalidField { key }),
        },
        b'z' | b'H' | b'V' => text
            .parse::<i64>()
            .map_err(|_| KittyCommandError::InvalidField { key })
            .and_then(|number| validate_i32(key, number)),
        b'd' if text.len() == 1 && b"aAcCinNpPqQrRfFxXyYzZ".contains(&text.as_bytes()[0]) => Ok(()),
        _ => Err(KittyCommandError::InvalidField { key }),
    }
}

fn validate_custom_id(key: u8, text: &str) -> Result<(), KittyCommandError> {
    let value = text.parse::<u64>().map_err(|_| KittyCommandError::InvalidField { key })?;
    if value == 0 {
        return Err(KittyCommandError::InvalidId);
    }
    validate_u32(key, value)
}

fn decimal_len(value: u64) -> usize {
    value.to_string().len()
}

fn append_u64(output: &mut Vec<u8>, value: u64) {
    output.extend_from_slice(value.to_string().as_bytes());
}
