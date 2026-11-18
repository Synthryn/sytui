use alloc::vec::Vec;

use super::model::{EVENT_MAGIC, EventBatch, SemanticEvent};
use super::validation::validate_events;
use crate::{BoundedText, CallbackToken, CodecError, HostHandle, Limits, ProtocolError};

impl EventBatch {
    /// Encode all semantic events with little-endian fixed-width values and
    /// length-prefixed UTF-8 text.
    ///
    /// # Errors
    ///
    /// Returns an error when an event violates the protocol limits.
    pub fn encode(&self) -> Result<Vec<u8>, ProtocolError> {
        self.encode_with_limits(Limits::default())
    }

    /// Encode all semantic events using explicit protocol limits.
    ///
    /// # Errors
    ///
    /// Returns an error when an event violates `limits` or the encoded size overflows.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn encode_with_limits(&self, limits: Limits) -> Result<Vec<u8>, ProtocolError> {
        let encoded_size = validate_events(self.revision, &self.events, limits)?;
        let count = u16::try_from(self.events.len()).map_err(|_| CodecError::LengthOverflow)?;
        let mut bytes = Vec::with_capacity(encoded_size);
        bytes.extend_from_slice(&EVENT_MAGIC);
        put_u16(&mut bytes, self.revision.major());
        put_u16(&mut bytes, self.revision.minor());
        put_u16(&mut bytes, count);
        for event in &self.events {
            encode_event(&mut bytes, event)?;
        }
        Ok(bytes)
    }
}

fn encode_event(bytes: &mut Vec<u8>, event: &SemanticEvent) -> Result<(), ProtocolError> {
    bytes.push(event.kind().tag());
    put_u64(bytes, event.sequence().get());
    match event {
        SemanticEvent::Key { target, token, key, text, modifiers, phase, .. } => {
            put_optional_handle(bytes, *target);
            put_optional_token(bytes, *token);
            put_text(bytes, key)?;
            put_optional_text(bytes, text.as_ref())?;
            put_u16(bytes, modifiers.bits());
            bytes.push(phase.tag());
        }
        SemanticEvent::Pointer {
            target,
            pointer,
            phase,
            button,
            column,
            row,
            delta_column,
            delta_row,
            modifiers,
            ..
        } => {
            put_optional_handle(bytes, *target);
            put_u64(bytes, pointer.get());
            bytes.push(phase.tag());
            bytes.push(button.tag());
            put_i32(bytes, *column);
            put_i32(bytes, *row);
            put_i32(bytes, *delta_column);
            put_i32(bytes, *delta_row);
            put_u16(bytes, modifiers.bits());
        }
        SemanticEvent::Resize { columns, rows, .. } => {
            put_u16(bytes, *columns);
            put_u16(bytes, *rows);
        }
        SemanticEvent::Focus { target, focused, .. } => {
            put_optional_handle(bytes, *target);
            bytes.push(u8::from(*focused));
        }
        SemanticEvent::Command { target, token, command, outcome, .. } => {
            put_optional_handle(bytes, *target);
            put_u64(bytes, token.get());
            put_text(bytes, command)?;
            bytes.push(outcome.tag());
        }
        SemanticEvent::Diagnostic { target, severity, code, detail, .. } => {
            put_optional_handle(bytes, *target);
            bytes.push(severity.tag());
            put_text(bytes, code)?;
            put_text(bytes, detail)?;
        }
        SemanticEvent::Lifecycle { session, outcome, detail, .. } => {
            put_u64(bytes, session.get());
            bytes.push(outcome.tag());
            put_optional_text(bytes, detail.as_ref())?;
        }
    }
    Ok(())
}

fn put_optional_handle(bytes: &mut Vec<u8>, handle: Option<HostHandle>) {
    match handle {
        None => bytes.push(0),
        Some(handle) => {
            bytes.push(1);
            put_handle(bytes, handle);
        }
    }
}

fn put_optional_token(bytes: &mut Vec<u8>, token: Option<CallbackToken>) {
    match token {
        None => bytes.push(0),
        Some(token) => {
            bytes.push(1);
            put_u64(bytes, token.get());
        }
    }
}

fn put_optional_text(bytes: &mut Vec<u8>, text: Option<&BoundedText>) -> Result<(), ProtocolError> {
    match text {
        None => bytes.push(0),
        Some(text) => {
            bytes.push(1);
            put_text(bytes, text)?;
        }
    }
    Ok(())
}

fn put_handle(bytes: &mut Vec<u8>, handle: HostHandle) {
    put_u64(bytes, handle.session().get());
    put_u64(bytes, handle.node().get());
    put_u64(bytes, handle.generation().get());
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    let payload = text.as_bytes();
    let length = u32::try_from(payload.len()).map_err(|_| CodecError::LengthOverflow)?;
    put_u32(bytes, length);
    bytes.extend_from_slice(payload);
    Ok(())
}

fn put_u16(bytes: &mut Vec<u8>, value: u16) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_i32(bytes: &mut Vec<u8>, value: i32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

fn put_u64(bytes: &mut Vec<u8>, value: u64) {
    bytes.extend_from_slice(&value.to_le_bytes());
}
