use std::collections::BTreeSet;

use sytui_terminal::{KittyFrameEnvelope, KittyQuiet};

use super::runtime::{RuntimeKittyOperation, RuntimeKittyReplyExpectation};
use super::{MAX_RUNTIME_KITTY_COMMAND_BYTES, MAX_RUNTIME_KITTY_REPLIES};
use crate::{BindingError, BindingResult};

pub(super) fn collect_runtime_kitty_cleanup_commands(
    envelope: &KittyFrameEnvelope,
    seen: &mut BTreeSet<Vec<u8>>,
    placement_commands: &mut Vec<Vec<u8>>,
    image_commands: &mut Vec<Vec<u8>>,
) -> BindingResult<()> {
    let bytes = envelope.as_bytes();
    let mut offset = 0;
    while let Some(relative) = bytes[offset..]
        .windows(sytui_terminal::KITTY_APC_PREFIX.len())
        .position(|window| window == sytui_terminal::KITTY_APC_PREFIX)
    {
        let start = offset + relative + sytui_terminal::KITTY_APC_PREFIX.len();
        let Some(terminator) = bytes[start..]
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
        else {
            return Err(BindingError::invalid_state(
                "native Kitty cleanup has an unterminated APC command",
            ));
        };
        let end = start + terminator + sytui_terminal::KITTY_APC_TERMINATOR.len();
        let body = &bytes[start..start + terminator];
        let command_end = body.iter().position(|byte| *byte == b';').unwrap_or(body.len());
        if command_end > MAX_RUNTIME_KITTY_COMMAND_BYTES {
            return Err(BindingError::invalid_state(
                "native Kitty cleanup command exceeds the reply correlation bound",
            ));
        }
        let command = std::str::from_utf8(&body[..command_end]).map_err(|cause| {
            BindingError::invalid_state("native Kitty cleanup command is not valid UTF-8")
                .with_source(&cause)
        })?;
        let mut action = None;
        let mut has_placement = false;
        for field in command.split(',') {
            let Some((key, value)) = field.split_once('=') else { continue };
            match key {
                "a" => action = value.as_bytes().first().copied(),
                "p" => has_placement = true,
                _ => {}
            }
        }
        if action == Some(b'd') {
            let command = bytes[start - sytui_terminal::KITTY_APC_PREFIX.len()..end].to_vec();
            if seen.insert(command.clone()) {
                if has_placement {
                    placement_commands.push(command);
                } else {
                    image_commands.push(command);
                }
            }
        }
        offset = end;
    }
    Ok(())
}

pub(super) fn runtime_kitty_reply_expectations(
    bytes: &[u8],
) -> BindingResult<Vec<RuntimeKittyReplyExpectation>> {
    let mut expectations = Vec::new();
    let mut offset = 0;
    while let Some(relative) = bytes[offset..]
        .windows(sytui_terminal::KITTY_APC_PREFIX.len())
        .position(|window| window == sytui_terminal::KITTY_APC_PREFIX)
    {
        let start = offset + relative + sytui_terminal::KITTY_APC_PREFIX.len();
        let Some(terminator) = bytes[start..]
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
        else {
            return Err(BindingError::invalid_state(
                "native Kitty frame has an unterminated APC command",
            ));
        };
        let body = &bytes[start..start + terminator];
        let command_end = body.iter().position(|byte| *byte == b';').unwrap_or(body.len());
        if command_end > MAX_RUNTIME_KITTY_COMMAND_BYTES {
            return Err(BindingError::invalid_state(
                "native Kitty frame command exceeds the reply correlation bound",
            ));
        }
        if let Ok(command) = std::str::from_utf8(&body[..command_end]) {
            let mut action = None;
            let mut image = None;
            let mut placement = None;
            let mut quiet = None;
            for field in command.split(',') {
                let Some((key, value)) = field.split_once('=') else { continue };
                match key {
                    "a" => action = value.as_bytes().first().copied(),
                    "i" => image = parse_runtime_kitty_id(value),
                    "p" => placement = parse_runtime_kitty_id(value),
                    "q" => quiet = value.parse::<u8>().ok().and_then(KittyQuiet::from_wire),
                    _ => {}
                }
            }
            let operation = match action {
                Some(b't' | b'T') => Some(RuntimeKittyOperation::Upload),
                Some(b'p') if image.is_some() && placement.is_some() => {
                    Some(RuntimeKittyOperation::Placement)
                }
                Some(b'd') if image.is_some() => Some(RuntimeKittyOperation::Delete),
                _ => None,
            };
            if let (Some(operation), Some(image)) = (operation, image) {
                let mut reply = format!("Gi={image}");
                if matches!(operation, RuntimeKittyOperation::Placement)
                    || (matches!(operation, RuntimeKittyOperation::Delete) && placement.is_some())
                {
                    if let Some(placement) = placement {
                        reply.push_str(&format!(",p={placement}"));
                    }
                }
                if !quiet.is_some_and(KittyQuiet::suppresses_failures) {
                    expectations.push(RuntimeKittyReplyExpectation {
                        command: reply,
                        operation,
                        requires_success: !matches!(operation, RuntimeKittyOperation::Delete)
                            && !quiet.is_some_and(KittyQuiet::suppresses_success),
                    });
                    if expectations.len() > MAX_RUNTIME_KITTY_REPLIES {
                        return Err(BindingError::invalid_state(
                            "native Kitty frame reply count exceeds the correlation bound",
                        ));
                    }
                }
            }
        }
        offset = start + terminator + sytui_terminal::KITTY_APC_TERMINATOR.len();
    }
    Ok(expectations)
}

fn parse_runtime_kitty_id(value: &str) -> Option<u32> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value = value.parse::<u32>().ok()?;
    (value > 0).then_some(value)
}
