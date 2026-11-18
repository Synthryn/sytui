use alloc::vec::Vec;

use super::decoding::{read_u32, read_u64, take};
use super::validation::usize_from_u32;
use crate::{
    CodecError, OwnedStyleAuthoring, ProtocolError, StyleAuthoringKind, decode_style_authoring,
};

pub(super) fn encoded_size(source: Option<&OwnedStyleAuthoring>) -> usize {
    1 + source.map_or(0, |source| 4 + source.as_bytes().len())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn encode(
    bytes: &mut Vec<u8>,
    source: Option<&OwnedStyleAuthoring>,
) -> Result<(), ProtocolError> {
    let Some(source) = source else {
        bytes.push(0);
        return Ok(());
    };
    let source = source.as_bytes();
    let length = u32::try_from(source.len()).map_err(|_| CodecError::LengthOverflow)?;
    bytes.push(1);
    bytes.extend_from_slice(&length.to_le_bytes());
    bytes.extend_from_slice(source);
    Ok(())
}

pub(super) fn scan(
    bytes: &[u8],
    cursor: &mut usize,
    expected: StyleAuthoringKind,
    tag: u8,
) -> Result<(usize, usize), ProtocolError> {
    let Some(packet) = packet_bytes(bytes, cursor, tag)? else {
        return Ok((0, 0));
    };
    let source = decode_style_authoring(packet)?;
    if source.kind() != expected {
        return Err(CodecError::InvalidOperation { tag }.into());
    }
    let owned = OwnedStyleAuthoring::allocation_bytes_for(packet.len())
        .ok_or(CodecError::LengthOverflow)?;
    Ok((owned, packet.len()))
}

pub(super) fn decode(
    bytes: &[u8],
    cursor: &mut usize,
    tag: u8,
) -> Result<Option<OwnedStyleAuthoring>, ProtocolError> {
    packet_bytes(bytes, cursor, tag)?
        .map(OwnedStyleAuthoring::try_from_bytes)
        .transpose()
        .map_err(ProtocolError::from)
}

pub(super) fn decode_theme(
    bytes: &[u8],
    cursor: &mut usize,
    tag: u8,
) -> Result<crate::Mutation, ProtocolError> {
    let session = crate::SessionId::new(read_u64(bytes, cursor)?)?;
    let flags = take(bytes, cursor, 1)?[0];
    if flags > 3 {
        return Err(CodecError::InvalidOperation { tag }.into());
    }
    let source = decode(bytes, cursor, tag)?;
    if source.is_none() && flags != 0 {
        return Err(CodecError::InvalidOperation { tag }.into());
    }
    Ok(crate::Mutation::SetStyleAuthoringTheme {
        session,
        source,
        light: flags & 1 != 0,
        ascii: flags & 2 != 0,
    })
}

pub(super) fn validate_kind(
    source: Option<&OwnedStyleAuthoring>,
    expected: StyleAuthoringKind,
    tag: u8,
) -> Result<(), ProtocolError> {
    if source.is_some_and(|source| source.kind() != expected) {
        return Err(CodecError::InvalidOperation { tag }.into());
    }
    Ok(())
}

fn packet_bytes<'a>(
    bytes: &'a [u8],
    cursor: &mut usize,
    tag: u8,
) -> Result<Option<&'a [u8]>, ProtocolError> {
    match take(bytes, cursor, 1)?[0] {
        0 => Ok(None),
        1 => {
            let length = usize_from_u32(read_u32(bytes, cursor)?)?;
            Ok(Some(take(bytes, cursor, length)?))
        }
        _ => Err(CodecError::InvalidOperation { tag }.into()),
    }
}
