//! Screen cells, glyphs and screen errors.

use super::{Arc, CellRole, CellSpan, Deref, DerefMut, GlyphId, HashMap, TextStyle, fmt};

/// A cell retained by a [`ScreenBuffer`].
///
/// Text is not stored here: resolve the [`GlyphId`] with [`ScreenBuffer::glyph`].
#[expect(
    clippy::struct_excessive_bools,
    reason = "Screen cells retain independent cursor, source-selection, renderer-selection, and selectability metadata."
)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScreenCell {
    pub(super) glyph: Option<GlyphId>,
    pub(super) style: TextStyle,
    pub(super) role: CellRole,
    pub(super) selected: bool,
    pub(super) source_selected: bool,
    pub(super) renderer_selected: bool,
    pub(super) selectable: bool,
    pub(super) cursor: bool,
    pub(super) rows: u8,
}

// A screen holds one of these for every column of every row.
const _: () = assert!(size_of::<ScreenCell>() <= 48);

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct Shared<T>(Arc<T>);

impl<T> Shared<T> {
    pub(super) fn new(value: T) -> Self {
        Self(Arc::new(value))
    }

    pub(super) fn shares(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

impl<T> Deref for Shared<T> {
    type Target = T;

    fn deref(&self) -> &Self::Target {
        &self.0
    }
}

impl<T: Clone> DerefMut for Shared<T> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        Arc::make_mut(&mut self.0)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct ScreenStorage {
    pub(super) cells: Vec<ScreenCell>,
    pub(super) glyphs: Vec<Option<ScreenGlyph>>,
    pub(super) glyph_indexes: HashMap<GlyphId, usize>,
    pub(super) free_glyph_indexes: Vec<usize>,
    /// What later paint took the cells of, in the order it was covered.
    pub(super) covered: Vec<super::CoveredGlyph>,
    pub(super) covered_bytes: usize,
}

pub(super) struct ScreenGlyphInput<'a> {
    pub(super) id: GlyphId,
    pub(super) text: &'a str,
    pub(super) storage: &'a Arc<str>,
    pub(super) width: usize,
    pub(super) style: TextStyle,
    pub(super) source_range: (usize, usize),
    pub(super) source_utf16_range: (usize, usize),
    pub(super) source_tracked: bool,
    pub(super) source_owner: Option<u64>,
    pub(super) selectable: bool,
}

impl<'a> ScreenGlyphInput<'a> {
    pub(super) fn from_span(span: &'a CellSpan) -> Self {
        Self::from_span_with_style(span, span.style())
    }

    pub(super) fn from_span_with_style(span: &'a CellSpan, style: TextStyle) -> Self {
        Self {
            id: if style == span.style() {
                span.glyph_id()
            } else {
                span.glyph_id().restyled(style)
            },
            text: span.text(),
            storage: span.text_storage(),
            width: span.width(),
            style,
            source_range: span.source_range(),
            source_utf16_range: span.source_utf16_range(),
            source_tracked: span.source_tracked(),
            source_owner: span.source_owner(),
            selectable: span.selectable(),
        }
    }
}

impl ScreenCell {
    /// Return an empty cell value.
    #[must_use]
    pub const fn empty() -> Self {
        Self {
            glyph: None,
            style: TextStyle::new(0),
            role: CellRole::Empty,
            selected: false,
            source_selected: false,
            renderer_selected: false,
            selectable: false,
            cursor: false,
            rows: 1,
        }
    }

    /// An empty cell in the background of this one.
    pub(super) fn without_glyph(self) -> Self {
        let style = crate::render::inherit_compact_background(TextStyle::default(), self.style);
        Self { style, ..Self::empty() }
    }

    /// Return the retained grapheme identity, if any.
    #[must_use]
    pub const fn glyph_id(self) -> Option<GlyphId> {
        self.glyph
    }

    /// Return the retained style identity.
    #[must_use]
    pub const fn style(self) -> TextStyle {
        self.style
    }

    /// Return whether this is a head, continuation, or empty cell.
    #[must_use]
    pub const fn role(self) -> CellRole {
        self.role
    }

    /// Return whether this cell is selected.
    #[must_use]
    pub const fn selected(self) -> bool {
        self.selected
    }

    /// Return whether this cell is selected by the renderer-wide selection.
    #[must_use]
    pub const fn renderer_selected(self) -> bool {
        self.renderer_selected
    }

    /// Return whether this cell participates in renderer text selection.
    #[must_use]
    pub const fn selectable(self) -> bool {
        self.selectable
    }

    /// Return the number of rows the drawn grapheme covers, from this one down.
    #[must_use]
    pub const fn rows(self) -> u8 {
        self.rows
    }

    /// Return whether this cell carries a cursor marker.
    #[must_use]
    pub const fn cursor(self) -> bool {
        self.cursor
    }

    /// Return whether this cell has no grapheme owner.
    #[must_use]
    pub const fn is_empty(self) -> bool {
        self.glyph.is_none()
    }
}

/// One unique grapheme retained by a [`ScreenBuffer`].
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ScreenGlyph {
    pub(super) id: GlyphId,
    pub(super) text: Arc<str>,
    pub(super) width: usize,
    pub(super) style: TextStyle,
    pub(super) source_start: usize,
    pub(super) source_end: usize,
    pub(super) source_utf16_start: usize,
    pub(super) source_utf16_end: usize,
    pub(super) source_tracked: bool,
    pub(super) source_owner: Option<u64>,
    pub(super) selectable: bool,
    pub(super) references: usize,
}

impl ScreenGlyph {
    /// Return this glyph's stable identity.
    #[must_use]
    pub const fn id(&self) -> GlyphId {
        self.id
    }

    /// Return display-ready grapheme text.
    #[must_use]
    pub fn text(&self) -> &str {
        &self.text
    }

    /// Return the number of terminal cells occupied by this glyph.
    #[must_use]
    pub const fn width(&self) -> usize {
        self.width
    }

    /// Return the style retained with this glyph.
    #[must_use]
    pub const fn style(&self) -> TextStyle {
        self.style
    }

    /// Return the concatenated source-byte range represented by this glyph.
    #[must_use]
    pub const fn source_range(&self) -> (usize, usize) {
        (self.source_start, self.source_end)
    }

    /// Return the concatenated UTF-16 source range represented by this glyph.
    #[must_use]
    pub const fn source_utf16_range(&self) -> (usize, usize) {
        (self.source_utf16_start, self.source_utf16_end)
    }

    /// Return whether this glyph has an authored source range.
    #[must_use]
    pub const fn source_tracked(&self) -> bool {
        self.source_tracked
    }

    /// Return the retained node identity that painted this glyph, if known.
    #[must_use]
    pub const fn source_owner(&self) -> Option<u64> {
        self.source_owner
    }

    /// Return whether this grapheme participates in renderer text selection.
    #[must_use]
    pub const fn selectable(&self) -> bool {
        self.selectable
    }
}

/// Errors returned by bounded screen operations.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum ScreenBufferError {
    /// Screen dimensions are zero or exceed the native bounds.
    InvalidDimensions {
        /// Requested columns.
        columns: usize,
        /// Requested rows.
        rows: usize,
    },
    /// A screen would contain more cells than the native bound.
    CellLimitExceeded {
        /// Cells required.
        actual: usize,
        /// Cell bound.
        maximum: usize,
    },
    /// A span does not fit the destination screen.
    InvalidSpan {
        /// Span row.
        row: usize,
        /// Span starting column.
        column: usize,
        /// Span width in cells.
        width: usize,
    },
    /// A glyph's UTF-8 text exceeds the retained screen budget.
    GlyphBytesExceeded {
        /// Glyph text bytes required.
        actual: usize,
        /// Retained glyph byte budget.
        maximum: usize,
    },
    /// A screen would retain more distinct glyphs than the native bound.
    GlyphLimitExceeded {
        /// Distinct glyphs required.
        actual: usize,
        /// Distinct glyph bound.
        maximum: usize,
    },
    /// A glyph identity was reused with different display metadata.
    GlyphConflict {
        /// Glyph identity that conflicted.
        id: GlyphId,
    },
    /// A cell refers to a glyph that is not present in this screen.
    MissingGlyph {
        /// Glyph identity that was missing.
        id: GlyphId,
    },
    /// A frame does not have the same dimensions as its destination screen.
    FrameDimensions {
        /// Frame columns.
        columns: usize,
        /// Frame rows.
        rows: usize,
    },
}

impl fmt::Display for ScreenBufferError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidDimensions { columns, rows } => {
                write!(f, "invalid screen dimensions {columns}x{rows}")
            }
            Self::CellLimitExceeded { actual, maximum } => {
                write!(f, "screen exceeds {maximum} cells (got {actual})")
            }
            Self::InvalidSpan { row, column, width } => {
                write!(f, "screen span at ({row},{column}) has invalid width {width}")
            }
            Self::GlyphBytesExceeded { actual, maximum } => {
                write!(f, "screen glyphs exceed {maximum} bytes (got {actual})")
            }
            Self::GlyphLimitExceeded { actual, maximum } => {
                write!(f, "screen exceeds {maximum} glyphs (got {actual})")
            }
            Self::GlyphConflict { id } => {
                write!(f, "screen glyph {} has conflicting display metadata", id.value())
            }
            Self::MissingGlyph { id } => {
                write!(f, "screen cell refers to missing glyph {}", id.value())
            }
            Self::FrameDimensions { columns, rows } => {
                write!(f, "screen frame dimensions {columns}x{rows} do not match")
            }
        }
    }
}

impl std::error::Error for ScreenBufferError {}

#[cfg(test)]
mod tests {
    use crate::{ScreenBuffer, TextFrame, TextStyle, default_unicode_profile};
    use sytui_engine_text::{TextAlign, TextLayoutOptions, TextRun, TextRunBuffer};

    fn frame(value: &str) -> TextFrame {
        let run = TextRun::new(value, TextStyle::default()).expect("run");
        TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(4, TextLayoutOptions::default())
            .expect("text frame")
    }

    #[test]
    fn a_cell_below_tall_text_belongs_to_the_row_that_holds_the_text() {
        let tall = frame("ab\ncd")
            .proportional(4, 2, TextAlign::Start, false, &mut |_, offsets| {
                Some((0_u8..).take(offsets.len()).map(f32::from).collect::<Vec<_>>().into())
            })
            .expect("tall frame");
        let rows = |frame: &TextFrame, column| {
            let screen = ScreenBuffer::from_frame(frame).expect("screen");
            (0..4).map(|row| screen.text_row(row, column)).collect::<Vec<_>>()
        };
        assert_eq!(rows(&tall, 0), [0, 0, 2, 2]);
        assert_eq!(rows(&tall, 3), [0, 1, 2, 3], "past the end of the text");
        assert_eq!(rows(&frame("ab\n\ncd\n"), 0), [0, 1, 2, 3], "one row tall");
    }
}
