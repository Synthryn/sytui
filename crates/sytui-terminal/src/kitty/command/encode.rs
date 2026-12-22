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
        let field_bytes = field.value_len()?;
        let key = field.key();
        if !keys.insert(key) {
            return Err(KittyCommandError::DuplicateField { key });
        }
        bytes = bytes.checked_add(1).and_then(|length| length.checked_add(field_bytes)).ok_or(
            KittyCommandError::ControlTooLarge {
                bytes: usize::MAX,
                maximum: MAX_KITTY_CONTROL_BYTES,
            },
        )?;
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

fn validate_i32(key: u8, value: i64) -> Result<(), KittyCommandError> {
    if i32::try_from(value).is_ok() {
        Ok(())
    } else {
        Err(KittyCommandError::SignedIntegerOverflow { key, value })
    }
}

fn decimal_len(value: u64) -> usize {
    value.to_string().len()
}

fn append_u64(output: &mut Vec<u8>, value: u64) {
    output.extend_from_slice(value.to_string().as_bytes());
}
