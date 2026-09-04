//! Batched Ratatui cell-buffer capture at the SyTUI `CellFrame` boundary.
//!
//! Ratatui remains responsible for widgets, layout, and input. This crate
//! accepts one complete [`ratatui::buffer::Buffer`] (or retains the same
//! buffer behind [`RatatuiBackend`]) and produces a validated, cell-only
//! [`CellFrame`]. It never writes terminal or pixel commands.

use std::{
    collections::{HashMap, HashSet},
    fmt, io,
};

use ratatui::{
    backend::{Backend, ClearType, WindowSize},
    buffer::{Buffer, Cell},
    layout::{Position, Rect, Size},
    style::{Color, Modifier},
};
use sha2::{Digest, Sha256};
use sytui_protocol::{CellSurfaceError, CellSurfaceErrorKind};
use unicode_segmentation::UnicodeSegmentation;
use unicode_width::UnicodeWidthStr;

/// The `CellFrame` contract identifier.
pub const CELL_FRAME_CONTRACT_ID: &str = "CellFrame";
/// The `CellFrame` contract revision captured by this adapter.
pub const CELL_FRAME_REVISION: &str = "0.2";
/// Maximum number of row-major cells admitted by one frame.
pub const MAX_CELL_FRAME_CELLS: usize = 1_000_000;
/// Maximum UTF-8 bytes retained by one owner span.
pub const MAX_CELL_FRAME_SPAN_BYTES: usize = 1_048_576;
/// Owner used when Ratatui supplies no SyTUI semantic identity.
pub const EXTERNAL_OWNER_ID: &str = "0";

/// The five style attributes representable by the `CellFrame` contract.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum CellAttribute {
    /// Bold text.
    Bold,
    /// Dim text.
    Dim,
    /// Inverse foreground/background.
    Inverse,
    /// Italic text.
    Italic,
    /// Underlined text.
    Underline,
}

impl CellAttribute {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Bold => "bold",
            Self::Dim => "dim",
            Self::Inverse => "inverse",
            Self::Italic => "italic",
            Self::Underline => "underline",
        }
    }
}

/// One deduplicated style in a captured frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellStyleRecord {
    id: String,
    foreground: String,
    background: String,
    attributes: Vec<CellAttribute>,
}

impl CellStyleRecord {
    /// Return the canonical unsigned style identity.
    #[must_use]
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Return the CellFrame-safe foreground literal.
    #[must_use]
    pub fn foreground(&self) -> &str {
        &self.foreground
    }

    /// Return the CellFrame-safe background literal.
    #[must_use]
    pub fn background(&self) -> &str {
        &self.background
    }

    /// Return representable attributes in contract order.
    #[must_use]
    pub fn attributes(&self) -> &[CellAttribute] {
        &self.attributes
    }
}

/// One owner span in a captured frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OwnerSpan {
    id: String,
    row: usize,
    start_column: usize,
    width: usize,
    text: String,
    style_id: String,
    link_id: Option<String>,
    semantic_owner: String,
    hit_owner: Option<String>,
    source_start: Option<usize>,
    source_end: Option<usize>,
}

impl OwnerSpan {
    /// Return the span identity.
    #[must_use]
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Return the row containing the head cell.
    #[must_use]
    pub const fn row(&self) -> usize {
        self.row
    }

    /// Return the head-cell column.
    #[must_use]
    pub const fn start_column(&self) -> usize {
        self.start_column
    }

    /// Return the number of cells occupied by the grapheme.
    #[must_use]
    pub const fn width(&self) -> usize {
        self.width
    }

    /// Return the display grapheme.
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Return the referenced style identity.
    #[must_use]
    pub fn style_id(&self) -> &str {
        &self.style_id
    }

    /// Return the optional link identity.
    #[must_use]
    pub fn link_id(&self) -> Option<&str> {
        self.link_id.as_deref()
    }

    /// Return the semantic owner identity (`0` for external Ratatui content).
    #[must_use]
    pub fn semantic_owner(&self) -> &str {
        &self.semantic_owner
    }

    /// Return the optional hit-test owner.
    #[must_use]
    pub fn hit_owner(&self) -> Option<&str> {
        self.hit_owner.as_deref()
    }

    /// Return the optional source byte range start.
    #[must_use]
    pub const fn source_start(&self) -> Option<usize> {
        self.source_start
    }

    /// Return the optional source byte range end.
    #[must_use]
    pub const fn source_end(&self) -> Option<usize> {
        self.source_end
    }
}

/// One row-major `CellFrame` cell.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FrameCell {
    /// A cell with no owner and an independently retained style.
    Empty { style_id: String, link_id: Option<String> },
    /// The first cell occupied by an owner span.
    Head { span_id: String },
    /// A continuation cell belonging to a wide owner span.
    Continuation { span_id: String, head_offset: usize },
}

/// A `CellFrame` cursor position and visibility intent.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CursorIntent {
    column: u16,
    row: u16,
    visible: bool,
    shape: CursorShape,
}

impl CursorIntent {
    /// Construct a cursor intent.
    #[must_use]
    pub const fn new(column: u16, row: u16, visible: bool, shape: CursorShape) -> Self {
        Self { column, row, visible, shape }
    }

    /// Return the cursor column.
    #[must_use]
    pub const fn column(self) -> u16 {
        self.column
    }

    /// Return the cursor row.
    #[must_use]
    pub const fn row(self) -> u16 {
        self.row
    }

    /// Return whether the cursor should be visible.
    #[must_use]
    pub const fn visible(self) -> bool {
        self.visible
    }

    /// Return the cursor shape.
    #[must_use]
    pub const fn shape(self) -> CursorShape {
        self.shape
    }
}

/// Cursor shapes accepted by the `CellFrame` contract.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CursorShape {
    /// A one-cell vertical bar.
    Bar,
    /// A full-cell block.
    Block,
    /// A one-cell underline.
    Underline,
}

impl CursorShape {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Bar => "bar",
            Self::Block => "block",
            Self::Underline => "underline",
        }
    }
}

/// Optional identity and profile metadata attached to one captured frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellFrameMetadata {
    frame_id: u64,
    scene_revision: u64,
    unicode_profile_hash: [u8; 32],
    theme_profile_hash: [u8; 32],
}

impl CellFrameMetadata {
    /// Construct frame metadata from two SHA-256 profile digests.
    #[must_use]
    pub const fn new(
        frame_id: u64,
        scene_revision: u64,
        unicode_profile_hash: [u8; 32],
        theme_profile_hash: [u8; 32],
    ) -> Self {
        Self { frame_id, scene_revision, unicode_profile_hash, theme_profile_hash }
    }

    /// Return the frame identity.
    #[must_use]
    pub const fn frame_id(&self) -> u64 {
        self.frame_id
    }

    /// Return the scene revision.
    #[must_use]
    pub const fn scene_revision(&self) -> u64 {
        self.scene_revision
    }

    /// Return the Unicode profile digest bytes.
    #[must_use]
    pub const fn unicode_profile_hash(&self) -> [u8; 32] {
        self.unicode_profile_hash
    }

    /// Return the theme profile digest bytes.
    #[must_use]
    pub const fn theme_profile_hash(&self) -> [u8; 32] {
        self.theme_profile_hash
    }

    fn set_frame_id(&mut self, frame_id: u64) {
        self.frame_id = frame_id;
    }

    fn set_scene_revision(&mut self, scene_revision: u64) {
        self.scene_revision = scene_revision;
    }

    fn set_profile_hashes(&mut self, unicode_profile_hash: [u8; 32], theme_profile_hash: [u8; 32]) {
        self.unicode_profile_hash = unicode_profile_hash;
        self.theme_profile_hash = theme_profile_hash;
    }
}

impl Default for CellFrameMetadata {
    fn default() -> Self {
        Self::new(0, 0, [0; 32], [0; 32])
    }
}

/// A complete validated cell frame matching the SyTUI `CellFrame` shape.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellFrame {
    frame_id: String,
    scene_revision: String,
    columns: usize,
    rows: usize,
    unicode_profile_hash: String,
    theme_profile_hash: String,
    cursor: Option<CursorIntent>,
    styles: Vec<CellStyleRecord>,
    links: Vec<CellLinkRecord>,
    spans: Vec<OwnerSpan>,
    cells: Vec<FrameCell>,
    frame_hash: String,
}

impl CellFrame {
    /// Return the immutable contract identity.
    #[must_use]
    pub const fn spec(&self) -> (&'static str, &'static str) {
        (CELL_FRAME_CONTRACT_ID, CELL_FRAME_REVISION)
    }

    /// Return the frame identity as a canonical unsigned integer string.
    #[must_use]
    pub fn frame_id(&self) -> &str {
        &self.frame_id
    }

    /// Return the scene revision as a canonical unsigned integer string.
    #[must_use]
    pub fn scene_revision(&self) -> &str {
        &self.scene_revision
    }

    /// Return the frame width in cells.
    #[must_use]
    pub const fn columns(&self) -> usize {
        self.columns
    }

    /// Return the frame height in rows.
    #[must_use]
    pub const fn rows(&self) -> usize {
        self.rows
    }

    /// Return the Unicode profile SHA-256 digest in lowercase hexadecimal.
    #[must_use]
    pub fn unicode_profile_hash(&self) -> &str {
        &self.unicode_profile_hash
    }

    /// Return the theme profile SHA-256 digest in lowercase hexadecimal.
    #[must_use]
    pub fn theme_profile_hash(&self) -> &str {
        &self.theme_profile_hash
    }

    /// Return the optional cursor intent.
    #[must_use]
    pub const fn cursor(&self) -> Option<CursorIntent> {
        self.cursor
    }

    /// Return deduplicated styles in first-use row-major order.
    #[must_use]
    pub fn styles(&self) -> &[CellStyleRecord] {
        &self.styles
    }

    /// Return links (always empty for Ratatui cells).
    #[must_use]
    pub fn links(&self) -> &[CellLinkRecord] {
        &self.links
    }

    /// Return owner spans in first-use row-major order.
    #[must_use]
    pub fn spans(&self) -> &[OwnerSpan] {
        &self.spans
    }

    /// Return complete row-major cells.
    #[must_use]
    pub fn cells(&self) -> &[FrameCell] {
        &self.cells
    }

    /// Return the deterministic frame SHA-256 digest in lowercase hexadecimal.
    #[must_use]
    pub fn frame_hash(&self) -> &str {
        &self.frame_hash
    }

    /// Recheck all `CellFrame` cross-references and dimensions.
    ///
    /// # Errors
    ///
    /// Returns a structured error when a frame identity, table reference,
    /// dimension, or continuation invariant is invalid.
    pub fn validate(&self) -> Result<(), RatatuiAdapterError> {
        validate_frame(self)
    }
}

/// A `CellFrame` link record. Ratatui cells do not currently carry links, but
/// retaining the contract table keeps the output shape explicit.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellLinkRecord {
    id: String,
    uri: String,
}

impl CellLinkRecord {
    /// Return the link identity.
    #[must_use]
    pub fn id(&self) -> &str {
        &self.id
    }

    /// Return the link URI.
    #[must_use]
    pub fn uri(&self) -> &str {
        &self.uri
    }
}

/// A bounded adapter error with a stable `CellSurface` category.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RatatuiAdapterError {
    surface: CellSurfaceError,
    detail: &'static str,
}

impl RatatuiAdapterError {
    const fn new(kind: CellSurfaceErrorKind, detail: &'static str) -> Self {
        Self { surface: CellSurfaceError::new(kind), detail }
    }

    /// Return the stable category.
    #[must_use]
    pub const fn kind(self) -> CellSurfaceErrorKind {
        self.surface.kind()
    }

    /// Return the stable language-neutral error code.
    #[must_use]
    pub const fn code(self) -> &'static str {
        self.surface.code()
    }

    /// Return the bounded diagnostic detail.
    #[must_use]
    pub const fn detail(self) -> &'static str {
        self.detail
    }
}

impl fmt::Display for RatatuiAdapterError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{}: {}", self.code(), self.detail)
    }
}

impl std::error::Error for RatatuiAdapterError {}

fn io_error(error: RatatuiAdapterError) -> io::Error {
    io::Error::new(io::ErrorKind::Other, error)
}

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

    fn advance_frame_id(&mut self) -> Result<(), RatatuiAdapterError> {
        let next = self.metadata.frame_id().checked_add(1).ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::LimitExceeded,
                "CellFrame frame identity is exhausted",
            )
        })?;
        self.metadata.set_frame_id(next);
        Ok(())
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

    let translated = translate_cells(buffer, columns, rows, cell_count)?;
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
            let width = symbol.width();
            if width == 0 || width > columns.saturating_sub(column) {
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

/// A Ratatui backend that retains complete cell state for later `CellFrame`
/// capture. It intentionally has no terminal writer or pixel/backend command
/// channel.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RatatuiBackend {
    buffer: Buffer,
    adapter: RatatuiCellFrameAdapter,
    cursor_position: Option<Position>,
    cursor_visible: bool,
}

impl RatatuiBackend {
    /// Allocate a bounded capture backend.
    ///
    /// # Errors
    ///
    /// Returns a limit or arithmetic error when the requested viewport cannot
    /// be represented by the bounded `CellFrame` contract.
    pub fn new(columns: u16, rows: u16) -> Result<Self, RatatuiAdapterError> {
        let area = Rect::new(0, 0, columns, rows);
        let cell_count = usize::from(columns).checked_mul(usize::from(rows)).ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "backend cell count overflowed",
            )
        })?;
        if cell_count > MAX_CELL_FRAME_CELLS {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::LimitExceeded,
                "backend exceeds the CellFrame cell limit",
            ));
        }
        Ok(Self {
            buffer: Buffer::empty(area),
            adapter: RatatuiCellFrameAdapter::default(),
            cursor_position: None,
            cursor_visible: false,
        })
    }

    /// Return the retained complete buffer.
    #[must_use]
    pub const fn buffer(&self) -> &Buffer {
        &self.buffer
    }

    /// Return the metadata and fallback cursor configuration.
    #[must_use]
    pub const fn adapter(&self) -> &RatatuiCellFrameAdapter {
        &self.adapter
    }

    /// Set the frame identity used by the next capture.
    ///
    /// This is a caller-owned baseline. Successful backend state mutations
    /// allocate the next identity with checked arithmetic.
    pub fn set_frame_id(&mut self, frame_id: u64) {
        self.adapter.set_frame_id(frame_id);
    }

    /// Set the scene revision used by the next capture.
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the revision remains unchanged in that case.
    pub fn set_scene_revision(&mut self, scene_revision: u64) -> Result<(), RatatuiAdapterError> {
        self.adapter.set_scene_revision(scene_revision)
    }

    /// Set Unicode and theme profile digests used by the next capture.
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
        self.adapter.set_profile_hashes(unicode_profile_hash, theme_profile_hash)
    }

    /// Set the fallback cursor shape (Ratatui exposes position/visibility but
    /// no shape in its backend contract).
    ///
    /// # Errors
    ///
    /// Returns an error when the next checked frame identity is exhausted;
    /// the shape remains unchanged in that case.
    pub fn set_cursor_shape(&mut self, shape: CursorShape) -> Result<(), RatatuiAdapterError> {
        self.adapter.set_cursor_shape(shape)
    }

    /// Resize and clear the retained frame before a subsequent draw.
    ///
    /// # Errors
    ///
    /// Returns a limit or arithmetic error when the requested viewport cannot
    /// be represented by the bounded `CellFrame` contract. The existing buffer
    /// and cursor remain unchanged on error.
    pub fn resize(&mut self, columns: u16, rows: u16) -> Result<(), RatatuiAdapterError> {
        let cell_count = usize::from(columns).checked_mul(usize::from(rows)).ok_or_else(|| {
            RatatuiAdapterError::new(
                CellSurfaceErrorKind::ArithmeticOverflow,
                "backend cell count overflowed",
            )
        })?;
        if cell_count > MAX_CELL_FRAME_CELLS {
            return Err(RatatuiAdapterError::new(
                CellSurfaceErrorKind::LimitExceeded,
                "backend exceeds the CellFrame cell limit",
            ));
        }
        self.advance_frame_id()?;
        self.buffer.resize(Rect::new(0, 0, columns, rows));
        self.buffer.reset();
        self.cursor_position = None;
        self.cursor_visible = false;
        Ok(())
    }

    /// Capture the complete retained frame after a draw or clear.
    ///
    /// # Errors
    ///
    /// Returns a structured error when the retained buffer contains content
    /// that cannot be represented by the `CellFrame` contract.
    pub fn frame(&self) -> Result<CellFrame, RatatuiAdapterError> {
        let cursor = self.cursor_position.map(|position| {
            CursorIntent::new(
                position.x,
                position.y,
                self.cursor_visible,
                self.adapter.cursor_shape(),
            )
        });
        self.adapter.translate(&self.buffer, cursor)
    }

    fn advance_frame_id(&mut self) -> Result<(), RatatuiAdapterError> {
        self.adapter.advance_frame_id()
    }
}

impl Backend for RatatuiBackend {
    fn draw<'a, I>(&mut self, content: I) -> io::Result<()>
    where
        I: Iterator<Item = (u16, u16, &'a Cell)>,
    {
        let mut next = self.buffer.clone();
        for (column, row, cell) in content {
            if cell.skip {
                continue;
            }
            let width = cell.symbol().width();
            if width > usize::from(self.buffer.area.width).saturating_sub(usize::from(column)) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Ratatui wide cell exceeds the capture buffer",
                ));
            }
            if width > 1 {
                for offset in 0..width {
                    let target_column = usize::from(column)
                        .checked_add(offset)
                        .and_then(|value| u16::try_from(value).ok());
                    let Some(target_column) = target_column else {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidInput,
                            "Ratatui wide cell exceeds the capture buffer",
                        ));
                    };
                    let Some(target) = next.cell_mut((target_column, row)) else {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidInput,
                            "Ratatui wide cell exceeds the capture buffer",
                        ));
                    };
                    target.reset();
                }
            }
            let target = next.cell_mut((column, row)).ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Ratatui draw coordinate is outside the capture buffer",
                )
            })?;
            *target = cell.clone();
        }
        self.advance_frame_id().map_err(io_error)?;
        self.buffer = next;
        Ok(())
    }

    fn append_lines(&mut self, _n: u16) -> io::Result<()> {
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "append_lines is not representable by CellFrame",
        ))
    }

    fn hide_cursor(&mut self) -> io::Result<()> {
        self.advance_frame_id().map_err(io_error)?;
        self.cursor_visible = false;
        Ok(())
    }

    fn show_cursor(&mut self) -> io::Result<()> {
        self.advance_frame_id().map_err(io_error)?;
        self.cursor_visible = true;
        Ok(())
    }

    fn get_cursor_position(&mut self) -> io::Result<Position> {
        Ok(self.cursor_position.unwrap_or(Position { x: 0, y: 0 }))
    }

    fn set_cursor_position<P: Into<Position>>(&mut self, position: P) -> io::Result<()> {
        let position = position.into();
        if self.buffer.cell(position).is_none() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "cursor coordinate is outside the capture buffer",
            ));
        }
        self.advance_frame_id().map_err(io_error)?;
        self.cursor_position = Some(position);
        Ok(())
    }

    fn clear(&mut self) -> io::Result<()> {
        self.advance_frame_id().map_err(io_error)?;
        self.buffer.reset();
        Ok(())
    }

    fn clear_region(&mut self, clear_type: ClearType) -> io::Result<()> {
        match clear_type {
            ClearType::All => self.clear(),
            _ => Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "partial clear is not representable by CellFrame",
            )),
        }
    }

    fn size(&self) -> io::Result<Size> {
        Ok(Size::new(self.buffer.area.width, self.buffer.area.height))
    }

    fn window_size(&mut self) -> io::Result<WindowSize> {
        Ok(WindowSize {
            columns_rows: Size::new(self.buffer.area.width, self.buffer.area.height),
            pixels: Size::new(0, 0),
        })
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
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

fn validate_symbol(symbol: &str) -> Result<(), RatatuiAdapterError> {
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

fn validate_cursor(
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

fn validate_frame(frame: &CellFrame) -> Result<(), RatatuiAdapterError> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use ratatui::{
        Terminal,
        backend::Backend,
        buffer::Buffer,
        layout::Rect,
        style::{Color, Modifier, Style},
        widgets::{Block, Borders, Paragraph, Widget},
    };

    fn adapter() -> RatatuiCellFrameAdapter {
        RatatuiCellFrameAdapter::new(CellFrameMetadata::new(7, 9, [0xaa; 32], [0xbb; 32]))
    }

    #[test]
    fn adapter_metadata_mutations_get_fresh_checked_frame_ids() {
        let mut adapter = adapter();
        adapter.set_scene_revision(10).expect("scene revision");
        assert_eq!(adapter.metadata().frame_id(), 8);
        assert_eq!(adapter.metadata().scene_revision(), 10);
        adapter.set_profile_hashes([0xcc; 32], [0xdd; 32]).expect("profile hashes");
        assert_eq!(adapter.metadata().frame_id(), 9);
        assert_eq!(adapter.metadata().unicode_profile_hash(), [0xcc; 32]);
        assert_eq!(adapter.metadata().theme_profile_hash(), [0xdd; 32]);
        adapter.set_cursor_shape(CursorShape::Bar).expect("cursor shape");
        assert_eq!(adapter.metadata().frame_id(), 10);
        assert_eq!(adapter.cursor_shape(), CursorShape::Bar);
    }

    #[test]
    fn representative_widget_buffer_matches_cell_golden() {
        let area = Rect::new(0, 0, 12, 3);
        let mut buffer = Buffer::empty(area);
        Block::default().borders(Borders::ALL).title("Go").render(area, &mut buffer);
        Paragraph::new("hi")
            .style(Style::new().fg(Color::Red).add_modifier(Modifier::BOLD))
            .render(Rect::new(1, 1, 10, 1), &mut buffer);

        let frame = adapter().translate(&buffer, None).expect("frame");
        assert_eq!((frame.columns(), frame.rows()), (12, 3));
        assert_eq!(frame.frame_id(), "7");
        assert_eq!(frame.scene_revision(), "9");
        assert_eq!(frame.unicode_profile_hash(), &"aa".repeat(32));
        assert_eq!(
            frame
                .styles()
                .iter()
                .find(|style| style.foreground() == "red")
                .map(CellStyleRecord::attributes),
            Some(&[CellAttribute::Bold][..])
        );
        assert_eq!(
            frame.spans().iter().find(|span| span.text() == "h").map(OwnerSpan::semantic_owner),
            Some("0")
        );
        assert_eq!(frame.cells().len(), 36);
        assert!(frame.validate().is_ok());
    }

    #[test]
    fn wide_grapheme_has_one_head_and_continuation_cells() {
        let mut buffer = Buffer::empty(Rect::new(0, 0, 4, 1));
        buffer.set_string(0, 0, "界", Style::default());
        let frame = adapter().translate(&buffer, None).expect("wide frame");
        assert_eq!(frame.spans()[0].text(), "界");
        assert_eq!(frame.spans()[0].width(), 2);
        assert_eq!(frame.cells()[0], FrameCell::Head { span_id: String::from("1") });
        assert_eq!(
            frame.cells()[1],
            FrameCell::Continuation { span_id: String::from("1"), head_offset: 1 }
        );
    }

    #[test]
    fn terminal_draw_captures_one_complete_frame() {
        let backend = RatatuiBackend::new(12, 2).expect("backend");
        let mut terminal = Terminal::new(backend).expect("terminal");
        terminal
            .draw(|frame| {
                frame.render_widget(Paragraph::new("hello"), frame.area());
                frame.set_cursor_position((4, 0));
            })
            .expect("draw");
        let frame = terminal.backend().frame().expect("captured frame");
        assert_eq!(frame.frame_id(), "3");
        assert_eq!(
            frame.spans().iter().map(OwnerSpan::text).collect::<Vec<_>>()[..5],
            ["h", "e", "l", "l", "o"]
        );
        assert_eq!(frame.cursor().map(CursorIntent::column), Some(4));
    }

    #[test]
    fn terminal_diff_replaces_a_wide_grapheme_without_stale_continuation() {
        let backend = RatatuiBackend::new(4, 1).expect("backend");
        let mut terminal = Terminal::new(backend).expect("terminal");
        terminal
            .draw(|frame| frame.render_widget(Paragraph::new("界"), frame.area()))
            .expect("wide draw");
        terminal
            .draw(|frame| frame.render_widget(Paragraph::new("x"), frame.area()))
            .expect("narrow draw");
        let frame = terminal.backend().frame().expect("captured frame");
        assert_eq!(frame.spans()[0].text(), "x");
        assert!(matches!(frame.cells()[1], FrameCell::Empty { .. }));
    }

    #[test]
    fn terminal_diff_replaces_narrow_cells_before_installing_a_wide_grapheme() {
        let backend = RatatuiBackend::new(4, 1).expect("backend");
        let mut terminal = Terminal::new(backend).expect("terminal");
        terminal
            .draw(|frame| frame.render_widget(Paragraph::new("ab"), frame.area()))
            .expect("narrow draw");
        terminal
            .draw(|frame| frame.render_widget(Paragraph::new("界"), frame.area()))
            .expect("wide draw");
        let frame = terminal.backend().frame().expect("captured frame");
        assert_eq!(frame.spans()[0].text(), "界");
        assert_eq!(frame.spans()[0].width(), 2);
        assert!(matches!(frame.cells()[1], FrameCell::Continuation { .. }));
        assert!(frame.validate().is_ok());
    }

    #[test]
    fn resize_replaces_buffer_and_preserves_complete_shape() {
        let mut backend = RatatuiBackend::new(4, 2).expect("backend");
        let cell = Cell::new("o");
        backend.draw(std::iter::once((0, 0, &cell))).expect("draw");
        backend.resize(2, 1).expect("resize");
        let frame = backend.frame().expect("resized frame");
        assert_eq!((frame.columns(), frame.rows()), (2, 1));
        assert!(frame.spans().is_empty());
        assert!(frame.cells().iter().all(|cell| matches!(cell, FrameCell::Empty { .. })));
    }

    #[test]
    fn cursor_visibility_position_and_shape_round_trip() {
        let mut backend = RatatuiBackend::new(4, 2).expect("backend");
        backend.set_cursor_shape(CursorShape::Underline).expect("shape");
        backend.show_cursor().expect("show");
        backend.set_cursor_position(Position { x: 3, y: 1 }).expect("position");
        let frame = backend.frame().expect("cursor frame");
        assert_eq!(frame.cursor(), Some(CursorIntent::new(3, 1, true, CursorShape::Underline)));
        backend.hide_cursor().expect("hide");
        assert_eq!(
            backend.frame().expect("hidden cursor frame").cursor().map(CursorIntent::visible),
            Some(false)
        );
    }

    #[test]
    fn every_successful_backend_state_mutation_gets_a_fresh_frame_id() {
        let mut backend = RatatuiBackend::new(4, 2).expect("backend");
        assert_eq!(backend.frame().expect("initial frame").frame_id(), "0");
        backend.draw(std::iter::empty()).expect("draw");
        assert_eq!(backend.frame().expect("draw frame").frame_id(), "1");
        backend.clear().expect("clear");
        assert_eq!(backend.frame().expect("clear frame").frame_id(), "2");
        backend.show_cursor().expect("show");
        assert_eq!(backend.frame().expect("show frame").frame_id(), "3");
        backend.set_cursor_position(Position { x: 1, y: 1 }).expect("position");
        assert_eq!(backend.frame().expect("position frame").frame_id(), "4");
        backend.hide_cursor().expect("hide");
        assert_eq!(backend.frame().expect("hide frame").frame_id(), "5");
        backend.resize(2, 1).expect("resize");
        assert_eq!(backend.frame().expect("resize frame").frame_id(), "6");
    }

    #[test]
    fn backend_metadata_mutations_get_fresh_checked_frame_ids() {
        let mut backend = RatatuiBackend::new(2, 1).expect("backend");
        backend.set_scene_revision(4).expect("scene revision");
        let frame = backend.frame().expect("scene frame");
        assert_eq!(frame.frame_id(), "1");
        assert_eq!(frame.scene_revision(), "4");
        backend.set_profile_hashes([0xcc; 32], [0xdd; 32]).expect("profile hashes");
        let frame = backend.frame().expect("profile frame");
        assert_eq!(frame.frame_id(), "2");
        assert_eq!(frame.unicode_profile_hash(), &"cc".repeat(32));
        assert_eq!(frame.theme_profile_hash(), &"dd".repeat(32));
        backend.set_cursor_shape(CursorShape::Underline).expect("cursor shape");
        assert_eq!(backend.frame().expect("shape frame").frame_id(), "3");
    }

    #[test]
    fn frame_id_exhaustion_rolls_back_the_requested_mutation() {
        let mut backend = RatatuiBackend::new(1, 1).expect("backend");
        backend.set_frame_id(u64::MAX);
        let before = backend.frame().expect("baseline");
        let cell = Cell::new("x");
        let error = backend
            .draw(std::iter::once((0, 0, &cell)))
            .expect_err("exhausted frame IDs must fail");
        assert_eq!(error.kind(), io::ErrorKind::Other);
        assert_eq!(backend.frame().expect("rollback frame"), before);
    }

    #[test]
    fn metadata_mutation_id_exhaustion_rolls_back_every_public_setter() {
        let mut backend = RatatuiBackend::new(1, 1).expect("backend");
        backend.set_frame_id(u64::MAX);
        let before = backend.frame().expect("baseline");
        assert!(backend.set_scene_revision(3).is_err());
        assert_eq!(backend.frame().expect("scene rollback"), before);
        assert!(backend.set_profile_hashes([0xcc; 32], [0xdd; 32]).is_err());
        assert_eq!(backend.frame().expect("profile rollback"), before);
        assert!(backend.set_cursor_shape(CursorShape::Bar).is_err());
        assert_eq!(backend.frame().expect("shape rollback"), before);
    }

    #[test]
    fn rejected_wide_draw_rolls_back_covered_cells_and_frame_identity() {
        let mut backend = RatatuiBackend::new(2, 1).expect("backend");
        let narrow = Cell::new("a");
        backend.draw(std::iter::once((0, 0, &narrow))).expect("narrow draw");
        let before = backend.frame().expect("baseline");
        let wide = Cell::new("界");
        let error = backend
            .draw(std::iter::once((1, 0, &wide)))
            .expect_err("wide draw must fit before installation");
        assert_eq!(error.kind(), io::ErrorKind::InvalidInput);
        assert_eq!(backend.frame().expect("rollback frame"), before);
    }

    #[test]
    fn unsupported_style_and_backend_operations_fail_closed() {
        let mut buffer = Buffer::empty(Rect::new(0, 0, 1, 1));
        buffer[(0, 0)].set_style(Modifier::SLOW_BLINK);
        let error = adapter().translate(&buffer, None).expect_err("unsupported modifier");
        assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidStyle);

        let mut backend = RatatuiBackend::new(1, 1).expect("backend");
        assert_eq!(
            backend.append_lines(1).expect_err("unsupported append").kind(),
            io::ErrorKind::Unsupported
        );
        assert_eq!(
            backend
                .clear_region(ClearType::CurrentLine)
                .expect_err("unsupported partial clear")
                .kind(),
            io::ErrorKind::Unsupported
        );
    }

    #[test]
    fn malformed_buffer_is_rejected_before_translation() {
        let mut buffer = Buffer::empty(Rect::new(0, 0, 1, 1));
        buffer.content.clear();
        let error = adapter().translate(&buffer, None).expect_err("shape");
        assert_eq!(error.kind(), CellSurfaceErrorKind::InvalidShape);
    }
}
