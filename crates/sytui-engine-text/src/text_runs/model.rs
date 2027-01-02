//! Text run model: styles, runs, source maps, selections and cursors.

use std::num::NonZeroU64;

use super::validation::TextRunError;

mod cells;
pub use cells::{CellGrid, CellRole, CellSpan, CursorLocation, TextCell, TextFrame};

/// A renderer-owned style identity.
///
/// The identity is held as little-endian bytes next to the link so the
/// style is 12 bytes with 1-byte alignment and adds no padding to a cell.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct TextStyle {
    id: [u8; 8],
    link: [u8; 4],
}

impl Ord for TextStyle {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        (self.id(), self.link()).cmp(&(other.id(), other.link()))
    }
}

impl PartialOrd for TextStyle {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl TextStyle {
    /// Construct a style from a stable host-owned identity.
    #[must_use]
    pub const fn new(id: u64) -> Self {
        Self { id: id.to_le_bytes(), link: [0; 4] }
    }

    /// Return the same style carrying a different host-owned identity and the same link.
    #[must_use]
    pub const fn with_id(self, id: u64) -> Self {
        Self { id: id.to_le_bytes(), link: self.link }
    }

    /// Return the interned hyperlink target (see [`crate::intern_link`]); zero means none.
    #[must_use]
    pub const fn link(self) -> u32 {
        u32::from_le_bytes(self.link)
    }

    /// Return the same style linking to an interned target; zero removes the link.
    #[must_use]
    pub const fn with_link(self, link: u32) -> Self {
        Self { id: self.id, link: link.to_le_bytes() }
    }

    /// Return the stable style identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        u64::from_le_bytes(self.id)
    }
}

/// A shaped input run before Unicode segmentation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextRun {
    pub(super) text: Vec<u8>,
    pub(super) style: TextStyle,
    pub(super) selectable: bool,
    source: TextRunSource,
    pub(super) source_owner: Option<u64>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
enum TextRunSource {
    SelfText { tracked: bool, skipped: usize, breaks: Vec<(usize, usize)> },
    Mapped { text: Vec<u8>, ranges: Vec<SourceMapRange> },
}

/// A display-text replacement and its authoritative source range.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct SourceMapRange {
    /// Start of the replacement in display bytes.
    pub display_start: usize,
    /// End of the replacement in display bytes.
    pub display_end: usize,
    /// Start of the replaced range in source bytes.
    pub source_start: usize,
    /// End of the replaced range in source bytes.
    pub source_end: usize,
}

impl TextRun {
    /// Construct a bounded run from UTF-8 or arbitrary bytes.
    ///
    /// Invalid UTF-8 is admitted and receives the same one-byte replacement
    /// policy as [`crate::segment_utf8`].
    ///
    /// # Errors
    ///
    /// Returns an error when `text` exceeds the retained input bound.
    pub fn new<T: AsRef<[u8]>>(text: T, style: TextStyle) -> Result<Self, TextRunError> {
        Self::self_sourced(text.as_ref(), style, true)
    }

    /// Construct a run whose spans report no authored source range.
    ///
    /// # Errors
    ///
    /// Returns an error when `text` exceeds the retained input bound.
    pub fn new_untracked<T: AsRef<[u8]>>(text: T, style: TextStyle) -> Result<Self, TextRunError> {
        Self::self_sourced(text.as_ref(), style, false)
    }

    /// Construct a run whose displayed text replaces `ranges` of a different `source`.
    ///
    /// # Errors
    ///
    /// Returns an error when `text` or `source` exceeds the retained input bound.
    pub fn new_with_source_map<T: AsRef<[u8]>, S: AsRef<[u8]>>(
        text: T,
        source: S,
        ranges: Vec<SourceMapRange>,
        style: TextStyle,
    ) -> Result<Self, TextRunError> {
        let text = admit(text.as_ref())?;
        let source = TextRunSource::Mapped { text: admit(source.as_ref())?, ranges };
        Ok(Self { text, style, selectable: true, source, source_owner: None })
    }

    fn self_sourced(text: &[u8], style: TextStyle, tracked: bool) -> Result<Self, TextRunError> {
        Ok(Self {
            text: admit(text)?,
            style,
            selectable: true,
            source: TextRunSource::SelfText { tracked, skipped: 0, breaks: Vec::new() },
            source_owner: None,
        })
    }

    /// Name what laying out lines did to the blanks and the case of the source: how many UTF-16
    /// units it dropped before the text, and each character of the text that stands for other than
    /// its own length of the source (none for the break of a cut word, several for a collapsed run
    /// of blanks), by ascending byte offset. Source offsets then count the source, not the lines.
    #[must_use]
    pub fn with_source_blanks(mut self, before: usize, blanks: Vec<(usize, usize)>) -> Self {
        if let TextRunSource::SelfText { skipped, breaks, .. } = &mut self.source {
            *skipped = before;
            *breaks = blanks;
        }
        self
    }

    pub(super) fn source_blanks(&self) -> (usize, &[(usize, usize)]) {
        match &self.source {
            TextRunSource::SelfText { skipped, breaks, .. } => (*skipped, breaks),
            TextRunSource::Mapped { .. } => (0, &[]),
        }
    }

    /// Return the run with a caller-supplied source owner attached.
    #[must_use]
    pub fn with_source_owner(mut self, owner: u64) -> Self {
        self.source_owner = Some(owner);
        self
    }

    /// Return the original run bytes.
    #[must_use]
    pub fn bytes(&self) -> &[u8] {
        &self.text
    }

    /// Return the style identity retained by this run.
    #[must_use]
    pub const fn style(&self) -> TextStyle {
        self.style
    }

    /// Return whether this run participates in renderer text selection.
    #[must_use]
    pub const fn selectable(&self) -> bool {
        self.selectable
    }

    /// Mark this run as selectable or selection-excluded.
    #[must_use]
    pub const fn with_selectable(mut self, selectable: bool) -> Self {
        self.selectable = selectable;
        self
    }

    /// Return the source bytes the run maps back to.
    #[must_use]
    pub fn source_bytes(&self) -> &[u8] {
        match &self.source {
            TextRunSource::SelfText { .. } => &self.text,
            TextRunSource::Mapped { text, .. } => text,
        }
    }

    pub(super) fn source_utf16_length(&self) -> Result<usize, TextRunError> {
        match &self.source {
            TextRunSource::SelfText { skipped, breaks, .. } => {
                let text = crate::unicode::decode_utf8(&self.text).text;
                let drawn = text.encode_utf16().count();
                Ok(breaks.iter().fold(drawn.saturating_add(*skipped), |length, &(at, units)| {
                    let own = text.get(at..).and_then(|text| text.chars().next());
                    let own = own.map_or(0, char::len_utf16);
                    length.saturating_sub(own).saturating_add(units)
                }))
            }
            TextRunSource::Mapped { text, .. } => {
                let source =
                    std::str::from_utf8(text).map_err(|_| TextRunError::InvalidSourceMap)?;
                Ok(source.encode_utf16().count())
            }
        }
    }

    pub(super) fn source_tracked(&self) -> bool {
        match self.source {
            TextRunSource::SelfText { tracked, .. } => tracked,
            TextRunSource::Mapped { .. } => true,
        }
    }

    /// Return the display-to-source ranges, or `None` when display equals source.
    #[must_use]
    pub fn source_map(&self) -> Option<&[SourceMapRange]> {
        match &self.source {
            TextRunSource::SelfText { .. } => None,
            TextRunSource::Mapped { ranges, .. } => Some(ranges),
        }
    }

    /// Return the caller-supplied source owner, if any.
    #[must_use]
    pub const fn source_owner(&self) -> Option<u64> {
        self.source_owner
    }
}

/// A source selection in concatenated run-byte offsets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextSelection {
    pub(super) start: usize,
    pub(super) end: usize,
}

impl TextSelection {
    /// Construct an ordered source range.
    ///
    /// # Errors
    ///
    /// Returns an error when `start` is greater than `end`.
    pub const fn new(start: usize, end: usize) -> Result<Self, TextRunError> {
        if start > end {
            return Err(TextRunError::InvalidSelection { start, end });
        }
        Ok(Self { start, end })
    }

    /// Return the inclusive lower source offset.
    #[must_use]
    pub const fn start(self) -> usize {
        self.start
    }

    /// Return the exclusive upper source offset.
    #[must_use]
    pub const fn end(self) -> usize {
        self.end
    }

    pub(super) fn intersects(self, start: usize, end: usize) -> bool {
        self.start < end && start < self.end
    }
}

/// Cursor shapes supported by the native cell model.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CursorShape {
    /// A one-cell vertical bar.
    Bar,
    /// A full-cell block.
    Block,
    /// A one-cell underline.
    Underline,
}

/// A logical cursor in concatenated run-byte offsets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TextCursor {
    pub(super) offset: usize,
    pub(super) shape: CursorShape,
    pub(super) visible: bool,
    pub(super) color: Option<[u8; 3]>,
    pub(super) starts_row: bool,
}

impl TextCursor {
    /// Construct a cursor at a source boundary.
    #[must_use]
    pub const fn new(offset: usize, shape: CursorShape, visible: bool) -> Self {
        Self { offset, shape, visible, color: None, starts_row: false }
    }

    /// Return this cursor with an RGB colour for the terminal cursor.
    #[must_use]
    pub const fn with_color(mut self, color: Option<[u8; 3]>) -> Self {
        self.color = color;
        self
    }

    /// Where a soft wrap gives the offset two places, draw the cursor on the lower row.
    #[must_use]
    pub const fn starting_row(mut self, starts_row: bool) -> Self {
        self.starts_row = starts_row;
        self
    }

    pub(super) const fn located(self, row: usize, column: usize) -> CursorLocation {
        CursorLocation {
            row,
            column,
            offset: self.offset,
            shape: self.shape,
            visible: self.visible,
            color: self.color,
        }
    }

    /// Return the requested cursor shape.
    #[must_use]
    pub const fn shape(self) -> CursorShape {
        self.shape
    }

    /// Return whether the cursor should be painted.
    #[must_use]
    pub const fn visible(self) -> bool {
        self.visible
    }
}

/// Options applied while materializing a run buffer into terminal cells.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct TextLayoutOptions {
    /// A source range that receives selection metadata.
    pub selection: Option<TextSelection>,
    /// Logical cursor metadata and source position.
    pub cursor: Option<TextCursor>,
}

/// Stable identity for one materialized grapheme.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GlyphId(NonZeroU64);

impl GlyphId {
    /// Zero is left free, so an absent identity takes no room of its own in a cell.
    pub(super) fn from_hash(hash: u64) -> Self {
        Self(NonZeroU64::new(hash).unwrap_or(NonZeroU64::MIN))
    }

    /// Return the stable numeric identity.
    #[must_use]
    pub const fn value(self) -> u64 {
        self.0.get()
    }

    /// Return a glyph identity derived from this one and a new style.
    #[must_use]
    pub fn restyled(self, style: TextStyle) -> Self {
        let mut hash = FNV_OFFSET;
        for value in [self.value(), style.id(), u64::from(style.link())] {
            hash = fnv1a(hash, &value.to_le_bytes());
        }
        Self::from_hash(hash)
    }

    /// Return a glyph identity derived from this one and other display text.
    #[must_use]
    pub fn showing(self, text: &str) -> Self {
        let hash = fnv1a(fnv1a(FNV_OFFSET, &self.value().to_le_bytes()), text.as_bytes());
        Self::from_hash(hash)
    }
}

pub(super) const FNV_OFFSET: u64 = 0xcbf2_9ce4_8422_2325;

pub(super) fn fnv1a(mut hash: u64, bytes: &[u8]) -> u64 {
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    hash
}

fn admit(bytes: &[u8]) -> Result<Vec<u8>, TextRunError> {
    if bytes.len() > super::MAX_TEXT_BUFFER_BYTES {
        return Err(TextRunError::InputTooLarge {
            actual: bytes.len(),
            maximum: super::MAX_TEXT_BUFFER_BYTES,
        });
    }
    Ok(bytes.to_vec())
}
