use std::fmt;

use sytui_protocol::{CellSurfaceError, CellSurfaceErrorKind};

use crate::validation::validate_frame;

pub(super) const DEFAULT_UNICODE_PROFILE_HASH_BYTES: [u8; 32] = [
    0xcd, 0x00, 0x6b, 0xbe, 0x3a, 0x24, 0xd5, 0x83, 0x46, 0x34, 0xe9, 0x3e, 0x0d, 0xd6, 0x79, 0xd8,
    0xf0, 0x4f, 0x05, 0x03, 0x71, 0xd7, 0xaa, 0x8f, 0x07, 0xe5, 0x53, 0x64, 0x2d, 0x8a, 0x9a, 0x47,
];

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
    pub(super) const fn as_str(self) -> &'static str {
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
    pub(super) id: String,
    pub(super) foreground: String,
    pub(super) background: String,
    pub(super) attributes: Vec<CellAttribute>,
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
    pub(super) id: String,
    pub(super) row: usize,
    pub(super) start_column: usize,
    pub(super) width: usize,
    pub(super) text: String,
    pub(super) style_id: String,
    pub(super) link_id: Option<String>,
    pub(super) semantic_owner: String,
    pub(super) hit_owner: Option<String>,
    pub(super) source_start: Option<usize>,
    pub(super) source_end: Option<usize>,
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
    pub(super) column: u16,
    pub(super) row: u16,
    pub(super) visible: bool,
    pub(super) shape: CursorShape,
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
    pub(super) const fn as_str(self) -> &'static str {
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
    pub(super) frame_id: u64,
    pub(super) scene_revision: u64,
    pub(super) unicode_profile_hash: [u8; 32],
    pub(super) theme_profile_hash: [u8; 32],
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

    pub(super) fn set_frame_id(&mut self, frame_id: u64) {
        self.frame_id = frame_id;
    }

    pub(super) fn set_scene_revision(&mut self, scene_revision: u64) {
        self.scene_revision = scene_revision;
    }

    pub(super) fn set_profile_hashes(
        &mut self,
        unicode_profile_hash: [u8; 32],
        theme_profile_hash: [u8; 32],
    ) {
        self.unicode_profile_hash = unicode_profile_hash;
        self.theme_profile_hash = theme_profile_hash;
    }
}

impl Default for CellFrameMetadata {
    fn default() -> Self {
        Self::new(0, 0, DEFAULT_UNICODE_PROFILE_HASH_BYTES, [0; 32])
    }
}

/// A complete validated cell frame matching the SyTUI `CellFrame` shape.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellFrame {
    pub(super) frame_id: String,
    pub(super) scene_revision: String,
    pub(super) columns: usize,
    pub(super) rows: usize,
    pub(super) unicode_profile_hash: String,
    pub(super) theme_profile_hash: String,
    pub(super) cursor: Option<CursorIntent>,
    pub(super) styles: Vec<CellStyleRecord>,
    pub(super) links: Vec<CellLinkRecord>,
    pub(super) spans: Vec<OwnerSpan>,
    pub(super) cells: Vec<FrameCell>,
    pub(super) frame_hash: String,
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
    pub(super) id: String,
    pub(super) uri: String,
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
    pub(super) const fn new(kind: CellSurfaceErrorKind, detail: &'static str) -> Self {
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
