use std::{mem::MaybeUninit, slice};

use sytui_engine::{CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, Engine, UnicodeProfile};
use sytui_frontend::HostHandle;
use sytui_protocol::{semantic_property_bool, semantic_role};
use unicode_segmentation::UnicodeSegmentation;

use crate::{
    Failure, SYTUI_C_ABI_MAJOR, SYTUI_C_ABI_MIN_MINOR, SYTUI_C_ABI_MINOR, SYTUI_C_ABI_VERSION,
    SYTUI_MAX_BATCH_BYTES, SYTUI_STATUS_INCOMPATIBLE_VERSION, SYTUI_STATUS_INTERNAL_ERROR,
    SYTUI_STATUS_INVALID_ARGUMENT, SYTUI_STATUS_INVALID_BUFFER, SYTUI_STATUS_PROTOCOL_ERROR,
    SytuiVersion,
};

/// Return writable output storage without requiring its bytes to be initialized.
///
/// # Safety
/// If non-null, `pointer` must be aligned and valid for exclusive writes to a
/// `T` for the lifetime of the returned reference.
pub(crate) unsafe fn output_slot<'a, T>(
    pointer: *mut T,
) -> Result<&'a mut MaybeUninit<T>, Failure> {
    if pointer.is_null() {
        return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
    }
    // SAFETY: MaybeUninit<T> accepts uninitialized bytes, and the caller
    // guarantees aligned, exclusive writable storage for the returned lifetime.
    Ok(unsafe { &mut *pointer.cast::<MaybeUninit<T>>() })
}

pub(crate) fn checked_usize(value: u64) -> Result<usize, Failure> {
    usize::try_from(value)
        .map_err(|_| Failure::with_values(SYTUI_STATUS_INVALID_ARGUMENT, usize::MAX as u64, value))
}

/// Borrow one bounded C input buffer for the duration chosen by the caller.
///
/// # Safety
/// If `length` is nonzero and within the accepted limit, `pointer` must address
/// that many readable bytes for the returned reference's lifetime. The bytes
/// must not be mutated while the reference is live. A null pointer is accepted
/// when the effective length is zero.
pub(crate) unsafe fn input_bytes<'a>(pointer: *const u8, length: u64) -> Result<&'a [u8], Failure> {
    if length > SYTUI_MAX_BATCH_BYTES {
        return Err(Failure::with_values(
            SYTUI_STATUS_INVALID_BUFFER,
            SYTUI_MAX_BATCH_BYTES,
            length,
        ));
    }
    if length > isize::MAX as u64 {
        return Err(Failure::with_values(SYTUI_STATUS_INVALID_BUFFER, isize::MAX as u64, length));
    }
    let length = checked_usize(length)?;
    if length == 0 {
        return Ok(&[]);
    }
    if pointer.is_null() {
        return Err(Failure::with_values(SYTUI_STATUS_INVALID_BUFFER, 1, 0));
    }
    // SAFETY: The caller guarantees the buffer is readable and remains
    // immutable for the returned lifetime.
    Ok(unsafe { slice::from_raw_parts(pointer, length) })
}

pub(crate) const CELL_FRAME_MAGIC: &[u8; 4] = b"SYTC";
pub(crate) const CELL_FRAME_REVISION_MAJOR: u16 = 0;
pub(crate) const CELL_FRAME_REVISION_MINOR: u16 = 2;
pub(crate) const CELL_FRAME_PROFILE_HASH_BYTES: usize = 64;
pub(crate) const CELL_FRAME_HEADER_BYTES: usize = 40 + CELL_FRAME_PROFILE_HASH_BYTES;
pub(crate) const MAX_CELL_FRAME_CELLS: u32 = 1_000_000;
pub(crate) const MAX_CELL_FRAME_TEXT_BYTES: usize = sytui_protocol::MAX_TEXT_BYTES as usize;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct CellFrameHeader {
    pub(crate) transaction: u64,
    pub(crate) scene_revision: u64,
    pub(crate) columns: u16,
    pub(crate) rows: u16,
    pub(crate) profile: UnicodeProfile,
}

fn read_cell_frame_bytes<'a>(
    bytes: &'a [u8],
    offset: &mut usize,
    length: usize,
) -> Result<&'a [u8], Failure> {
    let end =
        offset.checked_add(length).ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
    let value = bytes.get(*offset..end).ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
    *offset = end;
    Ok(value)
}

fn read_cell_frame_u16(bytes: &[u8], offset: &mut usize) -> Result<u16, Failure> {
    let value = read_cell_frame_bytes(bytes, offset, 2)?;
    Ok(u16::from_le_bytes([value[0], value[1]]))
}

fn read_cell_frame_u32(bytes: &[u8], offset: &mut usize) -> Result<u32, Failure> {
    let value = read_cell_frame_bytes(bytes, offset, 4)?;
    Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
}

fn read_cell_frame_u64(bytes: &[u8], offset: &mut usize) -> Result<u64, Failure> {
    let value = read_cell_frame_bytes(bytes, offset, 8)?;
    Ok(u64::from_le_bytes([
        value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
    ]))
}

fn cell_frame_profile(hash: &[u8]) -> Result<UnicodeProfile, Failure> {
    if hash == DEFAULT_UNICODE_PROFILE.hash.as_bytes() {
        Ok(DEFAULT_UNICODE_PROFILE)
    } else if hash == CJK_WIDE_UNICODE_PROFILE.hash.as_bytes() {
        Ok(CJK_WIDE_UNICODE_PROFILE)
    } else {
        Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))
    }
}

fn validate_cell_frame_grapheme(
    text: &str,
    width: u8,
    profile: UnicodeProfile,
) -> Result<(), Failure> {
    let mut graphemes = text.graphemes(true);
    let Some(grapheme) = graphemes.next() else {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    };
    if graphemes.next().is_some()
        || is_hard_break(grapheme)
        || grapheme.chars().all(|character| character.is_control() || is_bidi_control(character))
        || profile.cell_width(grapheme).max(1) != usize::from(width)
    {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    Ok(())
}

fn is_hard_break(grapheme: &str) -> bool {
    matches!(
        grapheme,
        "\r\n" | "\r" | "\n" | "\u{0085}" | "\u{2028}" | "\u{2029}" | "\u{000b}" | "\u{000c}"
    )
}

fn is_bidi_control(character: char) -> bool {
    matches!(
        character,
        '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}'
    )
}

pub(crate) fn validate_cell_frame(bytes: &[u8]) -> Result<CellFrameHeader, Failure> {
    if bytes.len() < CELL_FRAME_HEADER_BYTES {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    if bytes.get(..4) != Some(CELL_FRAME_MAGIC.as_slice()) {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    let mut offset = 4;
    let major = read_cell_frame_u16(bytes, &mut offset)?;
    let minor = read_cell_frame_u16(bytes, &mut offset)?;
    if major != CELL_FRAME_REVISION_MAJOR || minor != CELL_FRAME_REVISION_MINOR {
        return Err(Failure::with_values(
            SYTUI_STATUS_PROTOCOL_ERROR,
            u64::from(CELL_FRAME_REVISION_MINOR),
            u64::from(minor),
        ));
    }
    let transaction = read_cell_frame_u64(bytes, &mut offset)?;
    let scene_revision = read_cell_frame_u64(bytes, &mut offset)?;
    let columns = read_cell_frame_u16(bytes, &mut offset)?;
    let rows = read_cell_frame_u16(bytes, &mut offset)?;
    let cursor = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let cursor_column = read_cell_frame_u16(bytes, &mut offset)?;
    let cursor_row = read_cell_frame_u16(bytes, &mut offset)?;
    let cursor_visible = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let cursor_shape = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let reserved = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
    let profile_hash = read_cell_frame_bytes(bytes, &mut offset, CELL_FRAME_PROFILE_HASH_BYTES)?;
    let cell_count = read_cell_frame_u32(bytes, &mut offset)?;
    if transaction == 0 || columns == 0 || rows == 0 || reserved != 0 {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    if cursor > 1 || cursor_visible > 1 || cursor_shape > 2 {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    if cursor == 1 && (cursor_column >= columns || cursor_row >= rows) {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    let profile = cell_frame_profile(profile_hash)?;
    let expected = u32::from(columns)
        .checked_mul(u32::from(rows))
        .ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
    if expected != cell_count || cell_count > MAX_CELL_FRAME_CELLS {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }

    let mut text_bytes = 0usize;
    let mut continuation = false;
    for index in 0..cell_count {
        let kind = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
        let width = read_cell_frame_bytes(bytes, &mut offset, 1)?[0];
        let _foreground = read_cell_frame_u64(bytes, &mut offset)?;
        let _background = read_cell_frame_u64(bytes, &mut offset)?;
        let _attributes = read_cell_frame_u64(bytes, &mut offset)?;
        let text_length = usize::try_from(read_cell_frame_u32(bytes, &mut offset)?)
            .map_err(|_| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
        let text = read_cell_frame_bytes(bytes, &mut offset, text_length)?;
        text_bytes = text_bytes
            .checked_add(text_length)
            .ok_or_else(|| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
        if text_bytes > MAX_CELL_FRAME_TEXT_BYTES {
            return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
        }
        let text =
            std::str::from_utf8(text).map_err(|_| Failure::new(SYTUI_STATUS_PROTOCOL_ERROR))?;
        if text.chars().any(char::is_control) {
            return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
        }
        let column = index % u32::from(columns);
        if column == 0 && continuation {
            return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
        }
        match kind {
            0 if width == 1 && (text.is_empty() || text == " ") && !continuation => {}
            1 if !continuation && (width == 1 || width == 2) && !text.is_empty() => {
                validate_cell_frame_grapheme(text, width, profile)?;
                if width == 2 {
                    if column + 1 >= u32::from(columns) {
                        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
                    }
                    continuation = true;
                }
            }
            2 if width == 0 && text.is_empty() && continuation => continuation = false,
            _ => return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR)),
        }
    }
    if offset != bytes.len() || continuation {
        return Err(Failure::new(SYTUI_STATUS_PROTOCOL_ERROR));
    }
    Ok(CellFrameHeader { transaction, scene_revision, columns, rows, profile })
}

pub(crate) fn compatible(requested: SytuiVersion) -> bool {
    requested.major == SYTUI_C_ABI_MAJOR
        && (SYTUI_C_ABI_MIN_MINOR..=SYTUI_C_ABI_MINOR).contains(&requested.minor)
}

pub(crate) fn packed_version(version: SytuiVersion) -> u64 {
    (u64::from(version.major) << 16) | u64::from(version.minor)
}

pub(crate) fn check_version(requested: SytuiVersion) -> Result<(), Failure> {
    if compatible(requested) {
        return Ok(());
    }
    Err(Failure {
        status: SYTUI_STATUS_INCOMPATIBLE_VERSION,
        detail: packed_version(requested),
        expected: packed_version(SYTUI_C_ABI_VERSION),
        actual: 0,
    })
}

pub(crate) fn collect_scene_handles(
    engine: &Engine,
    handle: HostHandle,
    output: &mut Vec<HostHandle>,
) -> Result<(), Failure> {
    output.push(handle);
    let node = engine.node(handle).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    for child in node.children() {
        collect_scene_handles(engine, *child, output)?;
    }
    Ok(())
}

pub(crate) fn validate_focus_target(engine: &Engine, target: HostHandle) -> Result<(), Failure> {
    let node = engine.node(target).map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
    if !semantic_property_bool(node.styles(), "focusable")
        || semantic_property_bool(node.styles(), "disabled")
        || semantic_role(node.properties()).is_none()
    {
        return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
    }
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles)?;
    }
    if !handles.contains(&target) {
        return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
    }
    Ok(())
}
