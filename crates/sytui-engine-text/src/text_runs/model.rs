//! Text run model: styles, runs, source maps, selections and cursors.

use super::validation::TextRunError;

mod cells;
pub use cells::{CellGrid, CellRole, CellSpan, CursorLocation, TextCell, TextFrame};

/// A renderer-owned style identity.
///
/// The engine does not expose protocol or terminal style records here.  A
/// host resolves its style table to a stable identity before constructing a
/// run, and every cell produced from that run retains the identity.
///
/// The identity is held as four 16-bit words next to the 16-bit link so the
/// style is 10 bytes with 2-byte alignment: a screen cell keeps its link
/// inside the padding it already had.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct TextStyle {
    id: [u16; 4],
    link: u16,
}

impl Ord for TextStyle {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        (self.id(), self.link).cmp(&(other.id(), other.link))
    }
}

impl PartialOrd for TextStyle {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

const fn split_id(id: u64) -> [u16; 4] {
    [id as u16, (id >> 16) as u16, (id >> 32) as u16, (id >> 48) as u16]
}

impl TextStyle {
    /// Construct a style from a stable host-owned identity.
    #[must_use]
    pub const fn new(id: u64) -> Self {
        Self { id: split_id(id), link: 0 }
    }

    /// Return the same style carrying a different host-owned identity and the same link.
    #[must_use]
    pub const fn with_id(self, id: u64) -> Self {
        Self { id: split_id(id), link: self.link }
    }

    /// Return the interned hyperlink target (see [`crate::intern_link`]); zero means none.
    #[must_use]
    pub const fn link(self) -> u32 {
        self.link as u32
    }

    /// Return the same style linking to an interned target; zero, or an id past
    /// [`crate::MAX_LINK_TARGETS`], removes the link.
    #[must_use]
    pub const fn with_link(self, link: u32) -> Self {
        let link = if link > u16::MAX as u32 { 0 } else { link as u16 };
        Self { id: self.id, link }
    }

    /// Return the stable style identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.id[0] as u64
            | (self.id[1] as u64) << 16
            | (self.id[2] as u64) << 32
            | (self.id[3] as u64) << 48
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
    SelfText { tracked: bool },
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
        let text = text.as_ref();
        if text.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: text.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        Ok(Self {
            text: text.to_vec(),
            style,
            selectable: true,
            source: TextRunSource::SelfText { tracked: true },
            source_owner: None,
        })
    }

    /// # Errors
    ///
    /// Returns [`TextRunError`] when the input or the current state is rejected.
    pub fn new_untracked<T: AsRef<[u8]>>(text: T, style: TextStyle) -> Result<Self, TextRunError> {
        let text = text.as_ref();
        if text.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: text.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        Ok(Self {
            text: text.to_vec(),
            style,
            selectable: true,
            source: TextRunSource::SelfText { tracked: false },
            source_owner: None,
        })
    }

    /// # Errors
    ///
    /// Returns [`TextRunError`] when the input or the current state is rejected.
    pub fn new_with_source_map<T: AsRef<[u8]>, S: AsRef<[u8]>>(
        text: T,
        source: S,
        ranges: Vec<SourceMapRange>,
        style: TextStyle,
    ) -> Result<Self, TextRunError> {
        let text = text.as_ref();
        let source = source.as_ref();
        if text.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: text.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        if source.len() > crate::MAX_UNICODE_INPUT_BYTES {
            return Err(TextRunError::InputTooLarge {
                actual: source.len(),
                maximum: crate::MAX_UNICODE_INPUT_BYTES,
            });
        }
        Ok(Self {
            text: text.to_vec(),
            style,
            selectable: true,
            source: TextRunSource::Mapped { text: source.to_vec(), ranges },
            source_owner: None,
        })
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

    /// Return the original text when it is valid UTF-8.
    #[must_use]
    pub fn text(&self) -> Option<&str> {
        std::str::from_utf8(&self.text).ok()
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

    /// Append the run's identity-affecting fields to a cache key payload.
    pub fn append_cache_key(&self, payload: &mut Vec<u8>) {
        payload.push(u8::from(self.selectable));
        match self.source_owner {
            Some(owner) => {
                payload.push(1);
                payload.extend_from_slice(&owner.to_le_bytes());
            }
            None => payload.push(0),
        }
        match &self.source {
            TextRunSource::SelfText { tracked } => {
                payload.push(0);
                payload.push(u8::from(*tracked));
            }
            TextRunSource::Mapped { text, ranges } => {
                payload.push(1);
                payload.extend_from_slice(&(text.len() as u64).to_le_bytes());
                payload.extend_from_slice(text);
                payload.extend_from_slice(&(ranges.len() as u64).to_le_bytes());
                for range in ranges {
                    for value in [
                        range.display_start,
                        range.display_end,
                        range.source_start,
                        range.source_end,
                    ] {
                        payload.extend_from_slice(&(value as u64).to_le_bytes());
                    }
                }
            }
        }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    pub(super) fn source_utf16_length(&self) -> Result<usize, TextRunError> {
        match &self.source {
            TextRunSource::SelfText { .. } => {
                Ok(crate::unicode::decode_utf8(&self.text).text.encode_utf16().count())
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
            TextRunSource::SelfText { tracked } => tracked,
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
    /// Construct a non-empty, ordered source range.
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
}

impl TextCursor {
    /// Construct a cursor at a source boundary.
    #[must_use]
    pub const fn new(offset: usize, shape: CursorShape, visible: bool) -> Self {
        Self { offset, shape, visible, color: None }
    }

    /// Return this cursor with an RGB colour for the terminal cursor.
    #[must_use]
    pub const fn with_color(mut self, color: Option<[u8; 3]>) -> Self {
        self.color = color;
        self
    }

    /// Return the source offset requested by the host.
    #[must_use]
    pub const fn offset(self) -> usize {
        self.offset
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
pub struct GlyphId(pub(super) u64);

impl GlyphId {
    /// Return the stable numeric identity.
    #[must_use]
    pub const fn value(self) -> u64 {
        self.0
    }

    /// Return a glyph identity derived from this one and a new style.
    #[must_use]
    pub fn restyled(self, style: TextStyle) -> Self {
        let mut hash = 0xcbf2_9ce4_8422_2325_u64;
        for value in [self.0, style.id(), u64::from(style.link())] {
            for byte in value.to_le_bytes() {
                hash ^= u64::from(byte);
                hash = hash.wrapping_mul(0x0100_0000_01b3);
            }
        }
        Self(if hash == 0 { 1 } else { hash })
    }
}
