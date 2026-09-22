use std::collections::{HashMap, HashSet};

use sytui_protocol::CellSurfaceErrorKind;
use unicode_segmentation::UnicodeSegmentation;

use crate::model::{
    CellFrame, CellLinkRecord, CellStyleRecord, CursorIntent, FrameCell, MAX_CELL_FRAME_CELLS,
    MAX_CELL_FRAME_SPAN_BYTES, RatatuiAdapterError,
};

pub(super) fn validate_symbol(symbol: &str) -> Result<(), RatatuiAdapterError> {
    if symbol.len() > MAX_CELL_FRAME_SPAN_BYTES {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::LimitExceeded,
            "Ratatui cell symbol exceeds the CellFrame span limit",
        ));
    }
    let mut graphemes = symbol.graphemes(true);
    if graphemes.next().is_none() || graphemes.next().is_some() {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::InvalidShape,
            "Ratatui cell symbol must contain exactly one grapheme",
        ));
    }
    if symbol.chars().any(char::is_control) {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::InvalidShape,
            "Ratatui cell symbol contains a control character",
        ));
    }
    Ok(())
}

pub(super) fn validate_cursor(
    cursor: Option<CursorIntent>,
    columns: usize,
    rows: usize,
) -> Result<(), RatatuiAdapterError> {
    if let Some(cursor) = cursor {
        if usize::from(cursor.column) >= columns || usize::from(cursor.row) >= rows {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::InvalidCursor,
                "cursor coordinate is outside the frame",
            ));
        }
    }
    Ok(())
}

pub(super) fn validate_frame(frame: &CellFrame) -> Result<(), RatatuiAdapterError> {
    let cell_count = frame.columns.checked_mul(frame.rows).ok_or_else(|| {
        RatatuiAdapterError::new(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "frame cell count overflowed",
        )
    })?;
    if cell_count > MAX_CELL_FRAME_CELLS || frame.cells.len() != cell_count {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::InvalidShape,
            "frame cells do not match the declared viewport",
        ));
    }
    if !is_uint64(&frame.frame_id)
        || !is_uint64(&frame.scene_revision)
        || !is_digest(&frame.unicode_profile_hash)
        || !is_digest(&frame.theme_profile_hash)
        || !is_digest(&frame.frame_hash)
    {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::InvalidShape,
            "frame identity or digest is not canonical",
        ));
    }
    let style_ids = unique_style_ids(&frame.styles)?;
    let link_ids = unique_link_ids(&frame.links)?;
    let mut span_ids = HashMap::new();
    let mut occupied = vec![false; cell_count];
    for (span_index, span) in frame.spans.iter().enumerate() {
        if !is_uint64(&span.id)
            || span_ids.insert(span.id.clone(), span_index).is_some()
            || span.width == 0
            || span.row >= frame.rows
            || span.start_column >= frame.columns
            || span.width > frame.columns - span.start_column
            || span.text.is_empty()
            || span.text.len() > MAX_CELL_FRAME_SPAN_BYTES
            || !style_ids.contains(&span.style_id)
            || span.link_id.as_ref().is_some_and(|id| !link_ids.contains(id))
            || (span.source_start.is_some() != span.source_end.is_some())
            || span.source_start.zip(span.source_end).is_some_and(|(start, end)| start > end)
        {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::InvalidBounds,
                "owner span is outside the validated frame shape",
            ));
        }
        let head = span.row * frame.columns + span.start_column;
        for offset in 0..span.width {
            let index = head + offset;
            if occupied[index] {
                return Err(RatatuiAdapterError::new(
                    CellSurfaceErrorKind::InvalidContinuation,
                    "owner spans overlap",
                ));
            }
            occupied[index] = true;
            match (&frame.cells[index], offset) {
                (FrameCell::Head { span_id }, 0) if span_id == &span.id => {}
                (FrameCell::Continuation { span_id, head_offset }, offset)
                    if span_id == &span.id && *head_offset == offset => {}
                _ => {
                    return Err(RatatuiAdapterError::new(
                        CellSurfaceErrorKind::InvalidContinuation,
                        "owner span cells do not match their boundaries",
                    ));
                }
            }
        }
    }
    for (index, cell) in frame.cells.iter().enumerate() {
        match (occupied[index], cell) {
            (false, FrameCell::Empty { style_id, link_id })
                if style_ids.contains(style_id)
                    && link_id.as_ref().is_none_or(|id| link_ids.contains(id)) => {}
            (true, FrameCell::Head { span_id } | FrameCell::Continuation { span_id, .. })
                if span_ids.contains_key(span_id) => {}
            _ => {
                return Err(RatatuiAdapterError::new(
                    CellSurfaceErrorKind::InvalidContinuation,
                    "frame cell does not match its owner table",
                ));
            }
        }
    }
    validate_cursor(frame.cursor, frame.columns, frame.rows)
}

fn unique_style_ids(styles: &[CellStyleRecord]) -> Result<HashSet<String>, RatatuiAdapterError> {
    let mut ids = HashSet::new();
    for style in styles {
        if !is_uint64(&style.id)
            || style.foreground.is_empty()
            || style.background.is_empty()
            || !ids.insert(style.id.clone())
        {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::InvalidStyle,
                "style table contains an invalid or duplicate record",
            ));
        }
    }
    Ok(ids)
}

fn unique_link_ids(links: &[CellLinkRecord]) -> Result<HashSet<String>, RatatuiAdapterError> {
    let mut ids = HashSet::new();
    for link in links {
        if !is_uint64(&link.id) || link.uri.is_empty() || !ids.insert(link.id.clone()) {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::InvalidShape,
                "link table contains an invalid or duplicate record",
            ));
        }
    }
    Ok(ids)
}

fn is_uint64(value: &str) -> bool {
    !value.is_empty()
        && (value == "0"
            || (value.as_bytes()[0] != b'0' && value.bytes().all(|byte| byte.is_ascii_digit())))
        && value.parse::<u64>().is_ok()
}

fn is_digest(value: &str) -> bool {
    value.len() == 64
        && value.bytes().all(|byte| byte.is_ascii_hexdigit() && !byte.is_ascii_uppercase())
}
