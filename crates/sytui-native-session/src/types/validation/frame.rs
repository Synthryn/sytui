//! Conversion of composed frames to their native records, including compact style decoding.

use sytui_engine::{
    CellRole, CommittedFrame, CursorLocation, CursorShape, ScreenBuffer, ScreenCell, ScreenGlyph,
    UnicodeProfile,
};

use crate::error::{BindingError, BindingResult};

use super::super::{
    NativeCoveredSpan, NativeFrameCell, NativeFrameCursor, NativeFrameSnapshot, NativeFrameSpan,
};

const COMPACT_STYLE_MARKER: u64 = 1_u64 << 63;
const COMPACT_INDEXED_COLOR_MASK: u64 = 0x1ff;
const COMPACT_COLOR_FIELD_MASK: u64 = 0x1ff_ffff;
const COMPACT_TRUECOLOR_TAG: u64 = 1_u64 << 24;
const COMPACT_FOREGROUND_SHIFT: u32 = 8;
const COMPACT_BACKGROUND_SHIFT: u32 = 33;
const COMPACT_BACKGROUND_MASK: u64 = COMPACT_COLOR_FIELD_MASK << COMPACT_BACKGROUND_SHIFT;
const COMPACT_INDEXED_BACKGROUND_SHIFT: u32 = 17;
const COMPACT_INDEXED_BACKGROUND_MASK: u64 =
    COMPACT_INDEXED_COLOR_MASK << COMPACT_INDEXED_BACKGROUND_SHIFT;
const SELECTION_BACKGROUND_CODE: u64 = 5;

impl NativeFrameSnapshot {
    /// The frame identity and cursor of a committed frame, without its span and cell tables:
    /// those are built from the committed screen when something reads them.
    pub(crate) fn header_from_committed(
        frame: &CommittedFrame,
        profile: UnicodeProfile,
    ) -> BindingResult<Self> {
        Self::header(frame.screen(), frame.composite().cursor(), profile)
    }

    #[cfg(test)]
    pub(crate) fn from_screen(
        screen: &ScreenBuffer,
        cursor: Option<CursorLocation>,
    ) -> BindingResult<Self> {
        let (spans, cells) = Self::tables(screen)?;
        let header = Self::header(screen, cursor, sytui_engine::default_unicode_profile())?;
        Ok(Self { spans, cells, covered: Self::covered_spans(screen)?, ..header })
    }

    fn header(
        screen: &ScreenBuffer,
        cursor: Option<CursorLocation>,
        profile: UnicodeProfile,
    ) -> BindingResult<Self> {
        let columns = u32::try_from(screen.columns())
            .map_err(|_| BindingError::internal("native frame columns exceed Node-API range"))?;
        let rows = u32::try_from(screen.rows())
            .map_err(|_| BindingError::internal("native frame rows exceed Node-API range"))?;
        let cursor = cursor.map(native_frame_cursor).transpose()?;
        let frame_hash = native_frame_hash(screen, cursor.as_ref(), profile);
        Ok(Self {
            frame_hash: frame_hash.to_string(),
            unicode_profile: profile.id.to_string(),
            columns,
            rows,
            spans: Vec::new(),
            cells: Vec::new(),
            covered: Vec::new(),
            cursor,
        })
    }

    /// The span and cell tables of a screen, in row-major order.
    pub(crate) fn tables(
        screen: &ScreenBuffer,
    ) -> BindingResult<(Vec<NativeFrameSpan>, Vec<NativeFrameCell>)> {
        let mut spans = Vec::new();
        let mut span_ids: Vec<Option<String>> = vec![None; screen.cell_count()];
        let mut cells = Vec::with_capacity(screen.cell_count());
        for (index, cell) in screen.cells().iter().copied().enumerate() {
            let cell_value = native_frame_cell(screen, index, cell, &mut spans, &mut span_ids)?;
            cells.push(cell_value);
        }
        Ok((spans, cells))
    }

    /// The selectable graphemes of a screen that lie under something painted later.
    pub(crate) fn covered_spans(screen: &ScreenBuffer) -> BindingResult<Vec<NativeCoveredSpan>> {
        let position = |value: usize| {
            u32::try_from(value).map_err(|_| {
                BindingError::internal("native covered span position exceeds Node-API range")
            })
        };
        let convert = |covered: &sytui_engine::CoveredGlyph| {
            let glyph = covered.glyph();
            let (source_start, source_end) = native_source_range(glyph)?;
            Ok(NativeCoveredSpan {
                row: position(covered.row())?,
                column: position(covered.column())?,
                width: position(glyph.width())?,
                text: glyph.text().to_string(),
                source_start,
                source_end,
                source_node: glyph.source_owner().map(|owner| owner.to_string()),
                cover: covered.cover().map(|cover| cover.to_string()),
            })
        };
        screen.covered().iter().map(convert).collect()
    }

    /// The span of the grapheme covering one cell, as `tables` would report it but without an
    /// identifier: that is the span's position in the whole table.
    pub(crate) fn span_at(
        screen: &ScreenBuffer,
        row: usize,
        column: usize,
    ) -> BindingResult<Option<NativeFrameSpan>> {
        let head_column = match screen.cell(row, column).map(ScreenCell::role) {
            None | Some(CellRole::Empty) => return Ok(None),
            Some(CellRole::Head) => column,
            Some(CellRole::Continuation { head_column }) => head_column,
        };
        let head = screen.cell(row, head_column).ok_or_else(|| {
            BindingError::internal("native continuation cell has no preceding head grapheme")
        })?;
        native_frame_span(screen, row, head_column, head, String::new()).map(Some)
    }
}

fn native_frame_cell(
    screen: &ScreenBuffer,
    index: usize,
    cell: ScreenCell,
    spans: &mut Vec<NativeFrameSpan>,
    span_ids: &mut [Option<String>],
) -> BindingResult<NativeFrameCell> {
    let row = index / screen.columns();
    let column = index % screen.columns();
    match cell.role() {
        CellRole::Empty => Ok(NativeFrameCell {
            kind: String::from("empty"),
            span_id: None,
            head_offset: None,
            style_id: native_frame_style_id(cell),
            selectable: cell.selectable(),
            selected: cell.selected(),
            renderer_selected: cell.renderer_selected(),
        }),
        CellRole::Head => native_frame_head_cell(screen, index, row, column, cell, spans, span_ids),
        CellRole::Continuation { head_column } => {
            native_frame_continuation_cell(screen, row, column, head_column, cell, span_ids)
        }
    }
}

fn native_frame_head_cell(
    screen: &ScreenBuffer,
    index: usize,
    row: usize,
    column: usize,
    cell: ScreenCell,
    spans: &mut Vec<NativeFrameSpan>,
    span_ids: &mut [Option<String>],
) -> BindingResult<NativeFrameCell> {
    let id = spans.len().to_string();
    span_ids[index] = Some(id.clone());
    spans.push(native_frame_span(screen, row, column, cell, id.clone())?);
    Ok(NativeFrameCell {
        kind: String::from("head"),
        span_id: Some(id),
        head_offset: None,
        style_id: native_frame_style_id(cell),
        selectable: cell.selectable(),
        selected: cell.selected(),
        renderer_selected: cell.renderer_selected(),
    })
}

fn native_frame_span(
    screen: &ScreenBuffer,
    row: usize,
    column: usize,
    cell: ScreenCell,
    id: String,
) -> BindingResult<NativeFrameSpan> {
    let glyph_id = cell
        .glyph_id()
        .ok_or_else(|| BindingError::internal("native head cell has no retained glyph"))?;
    let glyph = screen
        .glyph(glyph_id)
        .ok_or_else(|| BindingError::internal("native head cell refers to a missing glyph"))?;
    let row = u32::try_from(row)
        .map_err(|_| BindingError::internal("native frame span row exceeds Node-API range"))?;
    let column = u32::try_from(column)
        .map_err(|_| BindingError::internal("native frame span column exceeds Node-API range"))?;
    let width = u32::try_from(glyph.width())
        .map_err(|_| BindingError::internal("native frame span width exceeds Node-API range"))?;
    if width == 0 || glyph.text().is_empty() {
        return Err(BindingError::internal("native head cell has an empty retained grapheme"));
    }
    let (source_start, source_end) = native_source_range(glyph)?;
    let source_node = glyph.source_owner().map(|owner| owner.to_string());
    Ok(NativeFrameSpan {
        id,
        row,
        column,
        width,
        rows: u32::from(cell.rows()),
        text: glyph.text().to_string(),
        style_id: native_frame_style_id(cell),
        source_start,
        source_end,
        source_node,
        selectable: glyph.selectable(),
        selected: cell.selected(),
        renderer_selected: cell.renderer_selected(),
    })
}

/// Where a grapheme is in the text of its node, in UTF-16 code units, when that is tracked.
fn native_source_range(glyph: &ScreenGlyph) -> BindingResult<(Option<u32>, Option<u32>)> {
    if !glyph.source_tracked() {
        return Ok((None, None));
    }
    let (start, end) = glyph.source_utf16_range();
    let start = u32::try_from(start).map_err(|_| {
        BindingError::internal("native frame span source start exceeds Node-API range")
    })?;
    let end = u32::try_from(end).map_err(|_| {
        BindingError::internal("native frame span source end exceeds Node-API range")
    })?;
    Ok((Some(start), Some(end)))
}

fn native_frame_continuation_cell(
    screen: &ScreenBuffer,
    row: usize,
    column: usize,
    head_column: usize,
    cell: ScreenCell,
    span_ids: &[Option<String>],
) -> BindingResult<NativeFrameCell> {
    let head_index = row
        .checked_mul(screen.columns())
        .and_then(|offset| offset.checked_add(head_column))
        .ok_or_else(|| BindingError::internal("native continuation cell index overflowed"))?;
    let span_id = span_ids.get(head_index).and_then(Clone::clone).ok_or_else(|| {
        BindingError::internal("native continuation cell has no preceding head grapheme")
    })?;
    let head_offset = u32::try_from(column.saturating_sub(head_column))
        .map_err(|_| BindingError::internal("native continuation offset exceeds Node-API range"))?;
    Ok(NativeFrameCell {
        kind: String::from("continuation"),
        span_id: Some(span_id),
        head_offset: Some(head_offset),
        style_id: native_frame_style_id(cell),
        selectable: cell.selectable(),
        selected: cell.selected(),
        renderer_selected: cell.renderer_selected(),
    })
}

fn native_frame_style_id(cell: sytui_engine::ScreenCell) -> String {
    let style = cell.style().id();
    if !cell.selected() {
        return style.to_string();
    }
    let selected = if style & COMPACT_BACKGROUND_MASK != 0
        || style & (COMPACT_TRUECOLOR_TAG << COMPACT_FOREGROUND_SHIFT) != 0
    {
        COMPACT_STYLE_MARKER
            | (style & 0x1f | (style & (COMPACT_COLOR_FIELD_MASK << COMPACT_FOREGROUND_SHIFT)))
            | (SELECTION_BACKGROUND_CODE << COMPACT_BACKGROUND_SHIFT)
    } else {
        let background_shift = if style & COMPACT_INDEXED_BACKGROUND_MASK != 0 {
            COMPACT_INDEXED_BACKGROUND_SHIFT
        } else {
            COMPACT_BACKGROUND_SHIFT
        };
        COMPACT_STYLE_MARKER
            | (style & 0x1f)
            | (style & (COMPACT_INDEXED_COLOR_MASK << COMPACT_FOREGROUND_SHIFT))
            | (SELECTION_BACKGROUND_CODE << background_shift)
    };
    selected.to_string()
}

fn native_frame_cursor(cursor: CursorLocation) -> BindingResult<NativeFrameCursor> {
    Ok(NativeFrameCursor {
        column: u32::try_from(cursor.column())
            .map_err(|_| BindingError::internal("native cursor column exceeds Node-API range"))?,
        row: u32::try_from(cursor.row())
            .map_err(|_| BindingError::internal("native cursor row exceeds Node-API range"))?,
        visible: cursor.visible(),
        shape: match cursor.shape() {
            CursorShape::Bar => String::from("bar"),
            CursorShape::Block => String::from("block"),
            CursorShape::Underline => String::from("underline"),
        },
    })
}

fn native_frame_hash(
    screen: &ScreenBuffer,
    cursor: Option<&NativeFrameCursor>,
    profile: UnicodeProfile,
) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    fingerprint_frame_u64(&mut hash, u64::try_from(screen.columns()).unwrap_or(u64::MAX));
    fingerprint_frame_u64(&mut hash, u64::try_from(screen.rows()).unwrap_or(u64::MAX));
    fingerprint_frame_bytes(&mut hash, profile.id.as_bytes());
    for cell in screen.cells() {
        fingerprint_frame_u64(&mut hash, cell.style().id());
        if cell.style().link() != 0 {
            fingerprint_frame_u64(&mut hash, u64::from(cell.style().link()));
        }
        match cell.role() {
            CellRole::Empty => fingerprint_frame_u64(&mut hash, 0),
            CellRole::Head => fingerprint_frame_u64(&mut hash, 1),
            CellRole::Continuation { head_column } => {
                fingerprint_frame_u64(&mut hash, 2);
                fingerprint_frame_u64(&mut hash, u64::try_from(head_column).unwrap_or(u64::MAX));
            }
        }
        fingerprint_frame_u64(&mut hash, u64::from(cell.selected()));
        fingerprint_frame_u64(&mut hash, u64::from(cell.renderer_selected()));
        fingerprint_frame_u64(&mut hash, u64::from(cell.selectable()));
        fingerprint_frame_u64(&mut hash, u64::from(cell.cursor()));
        if let Some(glyph_id) = cell.glyph_id() {
            fingerprint_frame_u64(&mut hash, glyph_id.value());
            if let Some(glyph) = screen.glyph(glyph_id) {
                fingerprint_frame_bytes(&mut hash, glyph.text().as_bytes());
                fingerprint_frame_u64(&mut hash, u64::try_from(glyph.width()).unwrap_or(u64::MAX));
                let (source_start, source_end) = glyph.source_utf16_range();
                fingerprint_frame_u64(&mut hash, u64::try_from(source_start).unwrap_or(u64::MAX));
                fingerprint_frame_u64(&mut hash, u64::try_from(source_end).unwrap_or(u64::MAX));
                fingerprint_frame_u64(&mut hash, u64::from(glyph.source_tracked()));
                if let Some(source_owner) = glyph.source_owner() {
                    fingerprint_frame_u64(&mut hash, 1);
                    fingerprint_frame_u64(&mut hash, source_owner);
                } else {
                    fingerprint_frame_u64(&mut hash, 0);
                }
            }
        } else {
            fingerprint_frame_u64(&mut hash, 0);
        }
    }
    for covered in screen.covered() {
        let glyph = covered.glyph();
        let (source_start, source_end) = glyph.source_utf16_range();
        for value in [covered.row(), covered.column(), glyph.width(), source_start, source_end] {
            fingerprint_frame_u64(&mut hash, u64::try_from(value).unwrap_or(u64::MAX));
        }
        fingerprint_frame_bytes(&mut hash, glyph.text().as_bytes());
        for node in [glyph.source_owner(), covered.cover()] {
            fingerprint_frame_u64(&mut hash, node.unwrap_or(0));
        }
    }
    if let Some(cursor) = cursor {
        fingerprint_frame_u64(&mut hash, u64::from(cursor.column));
        fingerprint_frame_u64(&mut hash, u64::from(cursor.row));
        fingerprint_frame_u64(&mut hash, u64::from(cursor.visible));
        fingerprint_frame_bytes(&mut hash, cursor.shape.as_bytes());
    }
    if hash == 0 { 1 } else { hash }
}

/// One multiply per word: a frame holds a word per cell field, and hashing each byte by byte
/// dominates the receipt header.
fn fingerprint_frame_u64(hash: &mut u64, value: u64) {
    let mixed = (*hash ^ value).wrapping_mul(0x9E37_79B9_7F4A_7C15);
    *hash = mixed ^ (mixed >> 32);
}

fn fingerprint_frame_bytes(hash: &mut u64, value: &[u8]) {
    fingerprint_frame_u64(hash, u64::try_from(value.len()).unwrap_or(u64::MAX));
    for byte in value {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}
