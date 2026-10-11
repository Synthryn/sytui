use std::collections::HashMap;

use ratatui::{
    buffer::{Buffer, Cell},
    style::{Color, Modifier},
};
use sha2::{Digest, Sha256};
use sytui_engine::{CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, UnicodeProfile};
use sytui_protocol::CellSurfaceErrorKind;

use crate::{
    model::{
        CellAttribute, CellFrame, CellFrameMetadata, CellStyleRecord, CursorIntent, CursorShape,
        EXTERNAL_OWNER_ID, FrameCell, MAX_CELL_FRAME_CELLS, OwnerSpan, RatatuiAdapterError,
    },
    validation::{validate_cursor, validate_symbol},
};

/// A stateless complete-buffer translator with caller-supplied frame metadata.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RatatuiCellFrameAdapter {
    metadata: CellFrameMetadata,
    cursor_shape: CursorShape,
}

impl RatatuiCellFrameAdapter {
    /// Construct an adapter with explicit metadata and a block cursor shape.
    #[must_use]
    pub const fn new(metadata: CellFrameMetadata) -> Self {
        Self { metadata, cursor_shape: CursorShape::Block }
    }

    /// Return the current metadata.
    #[must_use]
    pub const fn metadata(&self) -> &CellFrameMetadata {
        &self.metadata
    }

    /// Return the fallback shape used when a Ratatui backend only reports a
    /// cursor position and visibility.
    #[must_use]
    pub const fn cursor_shape(&self) -> CursorShape {
        self.cursor_shape
    }

    /// Set the fallback cursor shape.
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the shape remains unchanged in that case.
    pub fn set_cursor_shape(&mut self, shape: CursorShape) -> Result<(), RatatuiAdapterError> {
        self.advance_frame_id()?;
        self.cursor_shape = shape;
        Ok(())
    }

    /// Override the caller-owned frame-ID baseline.
    ///
    /// This explicit baseline override does not allocate a fresh identity;
    /// subsequent captured-state mutations use checked allocation from it.
    pub fn set_frame_id(&mut self, frame_id: u64) {
        self.metadata.set_frame_id(frame_id);
    }

    /// Update the scene revision.
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the revision remains unchanged in that case.
    pub fn set_scene_revision(&mut self, scene_revision: u64) -> Result<(), RatatuiAdapterError> {
        self.advance_frame_id()?;
        self.metadata.set_scene_revision(scene_revision);
        Ok(())
    }

    /// Update Unicode and theme profile digests.
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the profile digests remain unchanged in that case.
    pub fn set_profile_hashes(
        &mut self,
        unicode_profile_hash: [u8; 32],
        theme_profile_hash: [u8; 32],
    ) -> Result<(), RatatuiAdapterError> {
        self.advance_frame_id()?;
        self.metadata.set_profile_hashes(unicode_profile_hash, theme_profile_hash);
        Ok(())
    }

    pub(super) fn advance_frame_id(&mut self) -> Result<(), RatatuiAdapterError> {
        let next = self.metadata.frame_id().checked_add(1).ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::LimitExceeded,
                "CellFrame frame identity is exhausted",
            )
        })?;
        self.metadata.set_frame_id(next);
        Ok(())
    }

    pub(super) fn unicode_profile(&self) -> Result<UnicodeProfile, RatatuiAdapterError> {
        resolve_unicode_profile(self.metadata.unicode_profile_hash)
    }

    /// Translate one complete Ratatui buffer in one batch.
    ///
    /// # Errors
    ///
    /// Returns a structured error when the buffer shape, cell style, Unicode
    /// graphemes, continuation cells, or cursor is not representable.
    pub fn translate(
        &self,
        buffer: &Buffer,
        cursor: Option<CursorIntent>,
    ) -> Result<CellFrame, RatatuiAdapterError> {
        translate_buffer(buffer, &self.metadata, cursor)
    }
}

impl Default for RatatuiCellFrameAdapter {
    fn default() -> Self {
        Self::new(CellFrameMetadata::default())
    }
}

/// Translate a complete Ratatui buffer without retaining any backend state.
///
/// # Errors
///
/// Returns a structured error when the buffer shape, cell style, Unicode
/// graphemes, continuation cells, or cursor is not representable.
pub fn translate_buffer(
    buffer: &Buffer,
    metadata: &CellFrameMetadata,
    cursor: Option<CursorIntent>,
) -> Result<CellFrame, RatatuiAdapterError> {
    let area = *buffer.area();
    let columns = usize::from(area.width);
    let rows = usize::from(area.height);
    let cell_count = columns.checked_mul(rows).ok_or_else(|| {
        RatatuiAdapterError::new(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "buffer cell count overflowed",
        )
    })?;
    if cell_count > MAX_CELL_FRAME_CELLS {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::LimitExceeded,
            "buffer exceeds the CellFrame cell limit",
        ));
    }
    if buffer.content().len() != cell_count {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::InvalidShape,
            "buffer content does not match its declared rectangle",
        ));
    }
    validate_cursor(cursor, columns, rows)?;

    let profile = resolve_unicode_profile(metadata.unicode_profile_hash)?;
    let translated = translate_cells(buffer, columns, rows, cell_count, profile)?;
    let mut frame = CellFrame {
        frame_id: metadata.frame_id.to_string(),
        scene_revision: metadata.scene_revision.to_string(),
        columns,
        rows,
        unicode_profile_hash: hex_digest(&metadata.unicode_profile_hash),
        theme_profile_hash: hex_digest(&metadata.theme_profile_hash),
        cursor,
        styles: translated.styles,
        links: Vec::new(),
        spans: translated.spans,
        cells: translated.cells,
        frame_hash: String::new(),
    };
    frame.frame_hash = frame_digest(&frame);
    frame.validate()?;
    Ok(frame)
}

struct TranslatedCells {
    styles: Vec<CellStyleRecord>,
    spans: Vec<OwnerSpan>,
    cells: Vec<FrameCell>,
}

fn translate_cells(
    buffer: &Buffer,
    columns: usize,
    rows: usize,
    cell_count: usize,
    profile: UnicodeProfile,
) -> Result<TranslatedCells, RatatuiAdapterError> {
    let mut styles = Vec::new();
    let mut style_ids = HashMap::new();
    let mut spans = Vec::new();
    let mut cells = Vec::with_capacity(cell_count);
    let mut occupied = vec![false; cell_count];
    for row in 0..rows {
        let mut column = 0usize;
        while column < columns {
            let index = row * columns + column;
            if occupied[index] {
                column = column.saturating_add(1);
                continue;
            }
            let cell = buffer.content().get(index).ok_or_else(|| {
                RatatuiAdapterError::new(
                    CellSurfaceErrorKind::InvalidShape,
                    "buffer cell is missing",
                )
            })?;
            if cell.skip {
                return Err(RatatuiAdapterError::new(
                    CellSurfaceErrorKind::InvalidStyle,
                    "skipped Ratatui cells cannot be represented by CellFrame",
                ));
            }
            let style_id = intern_style(cell, &mut styles, &mut style_ids)?;
            let symbol = cell.symbol();
            if symbol == " " {
                cells.push(FrameCell::Empty { style_id, link_id: None });
                column = column.saturating_add(1);
                continue;
            }
            validate_symbol(symbol)?;
            let width = profile.cell_width(symbol).max(1);
            if width > 2 || width > columns.saturating_sub(column) {
                return Err(RatatuiAdapterError::new(
                    CellSurfaceErrorKind::InvalidBounds,
                    "cell grapheme does not fit the frame row",
                ));
            }
            validate_continuations(buffer, index, width)?;
            for offset in 1..width {
                occupied[index + offset] = true;
            }
            let span_id = (spans.len().saturating_add(1)).to_string();
            spans.push(OwnerSpan {
                id: span_id.clone(),
                row,
                start_column: column,
                width,
                text: symbol.to_owned(),
                style_id: style_id.clone(),
                link_id: None,
                semantic_owner: String::from(EXTERNAL_OWNER_ID),
                hit_owner: None,
                source_start: None,
                source_end: None,
            });
            cells.push(FrameCell::Head { span_id: span_id.clone() });
            for offset in 1..width {
                cells.push(FrameCell::Continuation {
                    span_id: span_id.clone(),
                    head_offset: offset,
                });
            }
            occupied[index] = true;
            column = column.saturating_add(width);
        }
    }
    if cells.len() != cell_count {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::InvalidShape,
            "translated cells do not cover the complete frame",
        ));
    }
    Ok(TranslatedCells { styles, spans, cells })
}

pub(super) fn resolve_unicode_profile(
    unicode_profile_hash: [u8; 32],
) -> Result<UnicodeProfile, RatatuiAdapterError> {
    let hash = hex_digest(&unicode_profile_hash);
    [DEFAULT_UNICODE_PROFILE, CJK_WIDE_UNICODE_PROFILE]
        .into_iter()
        .find(|profile| profile.hash == hash)
        .ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::InvalidShape,
                "Unicode profile hash is not supported by the Ratatui adapter",
            )
        })
}

fn validate_continuations(
    buffer: &Buffer,
    index: usize,
    width: usize,
) -> Result<(), RatatuiAdapterError> {
    for offset in 1..width {
        let continuation = buffer.content().get(index + offset).ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::InvalidContinuation,
                "wide cell continuation is missing",
            )
        })?;
        if continuation.skip || continuation.symbol() != " " {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::InvalidContinuation,
                "wide cell continuation is not blank",
            ));
        }
    }
    Ok(())
}

fn intern_style(
    cell: &Cell,
    styles: &mut Vec<CellStyleRecord>,
    style_ids: &mut HashMap<StyleKey, String>,
) -> Result<String, RatatuiAdapterError> {
    let unsupported = cell.modifier
        & !(Modifier::BOLD
            | Modifier::DIM
            | Modifier::ITALIC
            | Modifier::UNDERLINED
            | Modifier::REVERSED);
    if !unsupported.is_empty() {
        return Err(RatatuiAdapterError::new(
            CellSurfaceErrorKind::InvalidStyle,
            "Ratatui modifier is not representable by CellFrame",
        ));
    }
    let key = StyleKey { foreground: cell.fg, background: cell.bg, modifier: cell.modifier };
    if let Some(id) = style_ids.get(&key) {
        return Ok(id.clone());
    }
    let id = (styles.len().saturating_add(1)).to_string();
    styles.push(CellStyleRecord {
        id: id.clone(),
        foreground: color_literal(cell.fg),
        background: color_literal(cell.bg),
        attributes: style_attributes(cell.modifier),
    });
    style_ids.insert(key, id.clone());
    Ok(id)
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
struct StyleKey {
    foreground: Color,
    background: Color,
    modifier: Modifier,
}

fn style_attributes(modifier: Modifier) -> Vec<CellAttribute> {
    [
        (Modifier::BOLD, CellAttribute::Bold),
        (Modifier::DIM, CellAttribute::Dim),
        (Modifier::REVERSED, CellAttribute::Inverse),
        (Modifier::ITALIC, CellAttribute::Italic),
        (Modifier::UNDERLINED, CellAttribute::Underline),
    ]
    .into_iter()
    .filter_map(|(flag, attribute)| modifier.contains(flag).then_some(attribute))
    .collect()
}

fn color_literal(color: Color) -> String {
    match color {
        Color::Reset => String::from("default"),
        Color::Black => String::from("black"),
        Color::Red => String::from("red"),
        Color::Green => String::from("green"),
        Color::Yellow => String::from("yellow"),
        Color::Blue => String::from("blue"),
        Color::Magenta => String::from("magenta"),
        Color::Cyan => String::from("cyan"),
        Color::Gray => String::from("white"),
        Color::DarkGray => String::from("bright-black"),
        Color::LightRed => String::from("bright-red"),
        Color::LightGreen => String::from("bright-green"),
        Color::LightYellow => String::from("bright-yellow"),
        Color::LightBlue => String::from("bright-blue"),
        Color::LightMagenta => String::from("bright-magenta"),
        Color::LightCyan => String::from("bright-cyan"),
        Color::White => String::from("bright-white"),
        Color::Rgb(red, green, blue) => format!("truecolor:{red:02x}{green:02x}{blue:02x}"),
        Color::Indexed(index) => format!("ansi256:{index}"),
    }
}

fn frame_digest(frame: &CellFrame) -> String {
    let mut digest = Sha256::new();
    digest.update(b"SyTUI/CellFrame/0.2\0");
    hash_text(&mut digest, &frame.frame_id);
    hash_text(&mut digest, &frame.scene_revision);
    digest.update((frame.columns as u64).to_le_bytes());
    digest.update((frame.rows as u64).to_le_bytes());
    hash_text(&mut digest, &frame.unicode_profile_hash);
    hash_text(&mut digest, &frame.theme_profile_hash);
    if let Some(cursor) = frame.cursor {
        digest.update([1]);
        digest.update(u64::from(cursor.column).to_le_bytes());
        digest.update(u64::from(cursor.row).to_le_bytes());
        digest.update([u8::from(cursor.visible)]);
        hash_text(&mut digest, cursor.shape.as_str());
    } else {
        digest.update([0]);
    }
    for style in &frame.styles {
        hash_text(&mut digest, &style.id);
        hash_text(&mut digest, &style.foreground);
        hash_text(&mut digest, &style.background);
        for attribute in &style.attributes {
            hash_text(&mut digest, attribute.as_str());
        }
        digest.update([0xff]);
    }
    for span in &frame.spans {
        hash_text(&mut digest, &span.id);
        digest.update((span.row as u64).to_le_bytes());
        digest.update((span.start_column as u64).to_le_bytes());
        digest.update((span.width as u64).to_le_bytes());
        hash_text(&mut digest, &span.text);
        hash_text(&mut digest, &span.style_id);
    }
    for cell in &frame.cells {
        match cell {
            FrameCell::Empty { style_id, link_id } => {
                digest.update([0]);
                hash_text(&mut digest, style_id);
                hash_optional_text(&mut digest, link_id.as_deref());
            }
            FrameCell::Head { span_id } => {
                digest.update([1]);
                hash_text(&mut digest, span_id);
            }
            FrameCell::Continuation { span_id, head_offset } => {
                digest.update([2]);
                hash_text(&mut digest, span_id);
                digest.update((*head_offset as u64).to_le_bytes());
            }
        }
    }
    let bytes = digest.finalize();
    hex_digest(&bytes)
}

fn hash_text(digest: &mut Sha256, value: &str) {
    digest.update((value.len() as u64).to_le_bytes());
    digest.update(value.as_bytes());
}

fn hash_optional_text(digest: &mut Sha256, value: Option<&str>) {
    match value {
        Some(value) => {
            digest.update([1]);
            hash_text(digest, value);
        }
        None => digest.update([0]),
    }
}

fn hex_digest(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        output.push(char::from(HEX[usize::from(byte >> 4)]));
        output.push(char::from(HEX[usize::from(byte & 0x0f)]));
    }
    output
}
