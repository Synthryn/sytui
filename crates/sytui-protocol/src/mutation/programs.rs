//! Codec of the official-program mutations (`register-programs` .. `remove-theme-scope`).
//!
//! Every length and count is checked against its bound before any owned storage is reserved.
//! A program record packet is opaque here beyond its magic and size: the engine decodes the
//! frozen `sytui.tailwind.records` layout and refuses malformed records atomically.
use alloc::vec::Vec;

use super::decoding::{read_handle, read_text, read_u32, scan_text, take};
use super::model::{
    MAX_PROGRAM_OPERATION_ITEMS, MAX_PROGRAM_PACKET_BYTES, MAX_THEME_SCOPE_OPERATION_VARIABLES,
    MUTATION_TAG_ATTACH_PROGRAMS, MUTATION_TAG_REGISTER_PROGRAMS, MUTATION_TAG_REMOVE_THEME_SCOPE,
    MUTATION_TAG_RETIRE_PROGRAMS, MUTATION_TAG_SET_THEME_SCOPE, Mutation, PROGRAM_PACKET_MAGIC,
};
use super::validation::usize_from_u32;
use crate::{BoundedText, CodecError, LimitError, LimitKind, ProtocolError};

fn invalid(tag: u8) -> ProtocolError {
    CodecError::InvalidOperation { tag }.into()
}

fn limit(kind: LimitKind, actual: usize, maximum: usize) -> ProtocolError {
    LimitError::Exceeded {
        kind,
        actual: u64::try_from(actual).unwrap_or(u64::MAX),
        maximum: u64::try_from(maximum).unwrap_or(u64::MAX),
    }
    .into()
}

fn item_count(
    bytes: &[u8],
    cursor: &mut usize,
    maximum: usize,
    tag: u8,
) -> Result<usize, ProtocolError> {
    let count = usize_from_u32(read_u32(bytes, cursor)?)?;
    if count > maximum {
        return Err(limit(LimitKind::Records, count, maximum));
    }
    if count == 0 && tag != MUTATION_TAG_ATTACH_PROGRAMS && tag != MUTATION_TAG_SET_THEME_SCOPE {
        return Err(invalid(tag));
    }
    Ok(count)
}

/// Validate one identity list without allocating it.
fn scan_ids(bytes: &[u8], cursor: &mut usize, tag: u8) -> Result<(), ProtocolError> {
    let count = item_count(bytes, cursor, MAX_PROGRAM_OPERATION_ITEMS, tag)?;
    let mut ids = [0_u32; MAX_PROGRAM_OPERATION_ITEMS];
    for slot in ids.iter_mut().take(count) {
        *slot = read_u32(bytes, cursor)?;
    }
    check_ids(&ids[..count], tag)
}

fn check_ids(ids: &[u32], tag: u8) -> Result<(), ProtocolError> {
    if ids.contains(&0) {
        return Err(invalid(tag));
    }
    let mut sorted = [0_u32; MAX_PROGRAM_OPERATION_ITEMS];
    let sorted = &mut sorted[..ids.len()];
    sorted.copy_from_slice(ids);
    sorted.sort_unstable();
    if sorted.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err(invalid(tag));
    }
    Ok(())
}

fn scan_packet(bytes: &[u8], cursor: &mut usize) -> Result<(), ProtocolError> {
    let length = usize_from_u32(read_u32(bytes, cursor)?)?;
    if length > MAX_PROGRAM_PACKET_BYTES {
        return Err(limit(LimitKind::Bytes, length, MAX_PROGRAM_PACKET_BYTES));
    }
    let packet = take(bytes, cursor, length)?;
    if !packet.starts_with(&PROGRAM_PACKET_MAGIC) {
        return Err(invalid(MUTATION_TAG_REGISTER_PROGRAMS));
    }
    Ok(())
}

/// Scan one program operation body; returns the text bytes it charges.
pub(super) fn scan(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    tag: u8,
) -> Result<usize, ProtocolError> {
    match tag {
        MUTATION_TAG_REGISTER_PROGRAMS => {
            let count = item_count(bytes, cursor, MAX_PROGRAM_OPERATION_ITEMS, tag)?;
            for _ in 0..count {
                scan_packet(bytes, cursor)?;
            }
            Ok(0)
        }
        MUTATION_TAG_ATTACH_PROGRAMS => {
            read_handle(bytes, cursor)?;
            scan_ids(bytes, cursor, tag)?;
            read_u32(bytes, cursor)?;
            Ok(0)
        }
        MUTATION_TAG_RETIRE_PROGRAMS => {
            scan_ids(bytes, cursor, tag)?;
            Ok(0)
        }
        MUTATION_TAG_SET_THEME_SCOPE => {
            let scope = read_u32(bytes, cursor)?;
            let parent = read_u32(bytes, cursor)?;
            if scope == 0 && parent != 0 {
                return Err(invalid(tag));
            }
            let count = item_count(bytes, cursor, MAX_THEME_SCOPE_OPERATION_VARIABLES, tag)?;
            let mut text = 0_usize;
            for _ in 0..count {
                let name = scan_text(bytes, cursor, maximum_text_bytes)?;
                if name == 0 {
                    return Err(invalid(tag));
                }
                let value = scan_text(bytes, cursor, maximum_text_bytes)?;
                text = text
                    .checked_add(name)
                    .and_then(|sum| sum.checked_add(value))
                    .ok_or(CodecError::LengthOverflow)?;
            }
            Ok(text)
        }
        MUTATION_TAG_REMOVE_THEME_SCOPE => {
            if read_u32(bytes, cursor)? == 0 {
                return Err(invalid(tag));
            }
            Ok(0)
        }
        _ => Err(CodecError::UnknownOperation { tag }.into()),
    }
}

fn read_ids(bytes: &[u8], cursor: &mut usize, tag: u8) -> Result<Vec<u32>, ProtocolError> {
    let count = item_count(bytes, cursor, MAX_PROGRAM_OPERATION_ITEMS, tag)?;
    let mut ids = Vec::with_capacity(count);
    for _ in 0..count {
        ids.push(read_u32(bytes, cursor)?);
    }
    check_ids(&ids, tag)?;
    Ok(ids)
}

/// Decode one already scanned program operation body.
pub(super) fn decode(
    bytes: &[u8],
    cursor: &mut usize,
    maximum_text_bytes: u32,
    tag: u8,
) -> Result<Mutation, ProtocolError> {
    Ok(match tag {
        MUTATION_TAG_REGISTER_PROGRAMS => {
            let count = item_count(bytes, cursor, MAX_PROGRAM_OPERATION_ITEMS, tag)?;
            let mut packets = Vec::with_capacity(count);
            for _ in 0..count {
                let length = usize_from_u32(read_u32(bytes, cursor)?)?;
                packets.push(take(bytes, cursor, length)?.to_vec());
            }
            Mutation::RegisterPrograms { packets }
        }
        MUTATION_TAG_ATTACH_PROGRAMS => Mutation::AttachPrograms {
            handle: read_handle(bytes, cursor)?,
            program_ids: read_ids(bytes, cursor, tag)?,
            theme_scope_id: read_u32(bytes, cursor)?,
        },
        MUTATION_TAG_RETIRE_PROGRAMS => {
            Mutation::RetirePrograms { program_ids: read_ids(bytes, cursor, tag)? }
        }
        MUTATION_TAG_SET_THEME_SCOPE => {
            let scope_id = read_u32(bytes, cursor)?;
            let parent_scope_id = read_u32(bytes, cursor)?;
            let count = item_count(bytes, cursor, MAX_THEME_SCOPE_OPERATION_VARIABLES, tag)?;
            let mut variables = Vec::with_capacity(count);
            for _ in 0..count {
                let name = read_text(bytes, cursor, maximum_text_bytes)?;
                let value = read_text(bytes, cursor, maximum_text_bytes)?;
                variables.push((name, value));
            }
            Mutation::SetThemeScope { scope_id, parent_scope_id, variables }
        }
        MUTATION_TAG_REMOVE_THEME_SCOPE => {
            Mutation::RemoveThemeScope { scope_id: read_u32(bytes, cursor)? }
        }
        _ => return Err(CodecError::UnknownOperation { tag }.into()),
    })
}

/// Semantic validation shared by the typed constructor and the encoder.
pub(super) fn validate(operation: &Mutation) -> Result<(), ProtocolError> {
    match operation {
        Mutation::RegisterPrograms { packets } => {
            if packets.is_empty() || packets.len() > MAX_PROGRAM_OPERATION_ITEMS {
                return Err(invalid(MUTATION_TAG_REGISTER_PROGRAMS));
            }
            if packets.iter().any(|packet| {
                packet.len() > MAX_PROGRAM_PACKET_BYTES
                    || !packet.starts_with(&PROGRAM_PACKET_MAGIC)
            }) {
                return Err(invalid(MUTATION_TAG_REGISTER_PROGRAMS));
            }
            Ok(())
        }
        Mutation::AttachPrograms { program_ids, .. } => {
            if program_ids.len() > MAX_PROGRAM_OPERATION_ITEMS {
                return Err(invalid(MUTATION_TAG_ATTACH_PROGRAMS));
            }
            check_ids(program_ids, MUTATION_TAG_ATTACH_PROGRAMS)
        }
        Mutation::RetirePrograms { program_ids } => {
            if program_ids.is_empty() || program_ids.len() > MAX_PROGRAM_OPERATION_ITEMS {
                return Err(invalid(MUTATION_TAG_RETIRE_PROGRAMS));
            }
            check_ids(program_ids, MUTATION_TAG_RETIRE_PROGRAMS)
        }
        Mutation::SetThemeScope { scope_id, parent_scope_id, variables } => {
            if (*scope_id == 0 && *parent_scope_id != 0)
                || variables.len() > MAX_THEME_SCOPE_OPERATION_VARIABLES
                || variables.iter().any(|(name, _)| name.is_empty())
            {
                return Err(invalid(MUTATION_TAG_SET_THEME_SCOPE));
            }
            Ok(())
        }
        Mutation::RemoveThemeScope { scope_id: 0 } => Err(invalid(MUTATION_TAG_REMOVE_THEME_SCOPE)),
        _ => Ok(()),
    }
}

/// Encoded size of one program operation, tag included.
pub(super) fn encoded_size(operation: &Mutation) -> usize {
    const U32: usize = 4;
    match operation {
        Mutation::RegisterPrograms { packets } => {
            1 + U32 + packets.iter().map(|packet| U32 + packet.len()).sum::<usize>()
        }
        Mutation::AttachPrograms { program_ids, .. } => {
            1 + 3 * super::model::U64_BYTES + U32 + U32 * program_ids.len() + U32
        }
        Mutation::RetirePrograms { program_ids } => 1 + U32 + U32 * program_ids.len(),
        Mutation::SetThemeScope { variables, .. } => {
            1 + 3 * U32
                + variables
                    .iter()
                    .map(|(name, value)| 2 * U32 + name.len() + value.len())
                    .sum::<usize>()
        }
        Mutation::RemoveThemeScope { .. } => 1 + U32,
        _ => 0,
    }
}

/// Text bytes a program operation charges against the batch text budget.
pub(super) fn text_bytes(operation: &Mutation) -> usize {
    match operation {
        Mutation::SetThemeScope { variables, .. } => {
            variables.iter().map(|(name, value)| name.len() + value.len()).sum()
        }
        _ => 0,
    }
}

fn put_u32(bytes: &mut Vec<u8>, value: u32) {
    bytes.extend_from_slice(&value.to_le_bytes());
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn put_len(bytes: &mut Vec<u8>, length: usize) -> Result<(), ProtocolError> {
    put_u32(bytes, u32::try_from(length).map_err(|_| CodecError::LengthOverflow)?);
    Ok(())
}

fn put_text(bytes: &mut Vec<u8>, text: &BoundedText) -> Result<(), ProtocolError> {
    put_len(bytes, text.len())?;
    bytes.extend_from_slice(text.as_str().as_bytes());
    Ok(())
}

/// Encode one program operation including its tag.
pub(super) fn encode(bytes: &mut Vec<u8>, operation: &Mutation) -> Result<(), ProtocolError> {
    match operation {
        Mutation::RegisterPrograms { packets } => {
            bytes.push(MUTATION_TAG_REGISTER_PROGRAMS);
            put_len(bytes, packets.len())?;
            for packet in packets {
                put_len(bytes, packet.len())?;
                bytes.extend_from_slice(packet);
            }
        }
        Mutation::AttachPrograms { handle, program_ids, theme_scope_id } => {
            bytes.push(MUTATION_TAG_ATTACH_PROGRAMS);
            super::encoding::put_handle(bytes, *handle);
            put_len(bytes, program_ids.len())?;
            for id in program_ids {
                put_u32(bytes, *id);
            }
            put_u32(bytes, *theme_scope_id);
        }
        Mutation::RetirePrograms { program_ids } => {
            bytes.push(MUTATION_TAG_RETIRE_PROGRAMS);
            put_len(bytes, program_ids.len())?;
            for id in program_ids {
                put_u32(bytes, *id);
            }
        }
        Mutation::SetThemeScope { scope_id, parent_scope_id, variables } => {
            bytes.push(MUTATION_TAG_SET_THEME_SCOPE);
            put_u32(bytes, *scope_id);
            put_u32(bytes, *parent_scope_id);
            put_len(bytes, variables.len())?;
            for (name, value) in variables {
                put_text(bytes, name)?;
                put_text(bytes, value)?;
            }
        }
        Mutation::RemoveThemeScope { scope_id } => {
            bytes.push(MUTATION_TAG_REMOVE_THEME_SCOPE);
            put_u32(bytes, *scope_id);
        }
        _ => return Err(CodecError::InvalidOperation { tag: 0 }.into()),
    }
    Ok(())
}
