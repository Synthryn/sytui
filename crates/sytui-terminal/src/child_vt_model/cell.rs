//! One cell of a child screen.
//!
//! Every scrolled line moves a row of cells, so a cell is small and writing one allocates nothing:
//! 24 bytes, with the text of all but long clusters held in the cell.

use super::ChildVtStyleId;

/// Ownership role of one grapheme in a child cell grid.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChildVtCellRole {
    /// No grapheme occupies this cell.
    Empty,
    /// The first cell of a grapheme and its occupied width.
    Head {
        /// Occupied width in cells.
        width: usize,
    },
    /// A continuation cell owned by the head at this row column.
    Continuation {
        /// Column of the head cell.
        head_column: usize,
    },
}

/// [`ChildVtCellRole`] in 4 bytes; a row is far narrower than `u16`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Role {
    Empty,
    Head(u16),
    Continuation(u16),
}

impl From<ChildVtCellRole> for Role {
    fn from(role: ChildVtCellRole) -> Self {
        let small = |value| u16::try_from(value).unwrap_or(u16::MAX);
        match role {
            ChildVtCellRole::Empty => Self::Empty,
            ChildVtCellRole::Head { width } => Self::Head(small(width)),
            ChildVtCellRole::Continuation { head_column } => Self::Continuation(small(head_column)),
        }
    }
}

/// Longest text held in the cell itself.
const INLINE_BYTES: usize = 14;

/// A cell's text; no text is an inline text of length 0.
#[derive(Clone, Debug, Eq, PartialEq)]
enum Text {
    /// The bytes past `len` are zero, so equal texts compare equal.
    Inline { len: u8, bytes: [u8; INLINE_BYTES] },
    /// Behind a thin pointer, so that the rare long text does not widen every cell.
    Long(Box<LongText>),
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct LongText(Box<str>);

impl Text {
    const NONE: Self = Self::Inline { len: 0, bytes: [0; INLINE_BYTES] };

    fn new(text: &str) -> Self {
        let mut bytes = [0; INLINE_BYTES];
        match (bytes.get_mut(..text.len()), u8::try_from(text.len())) {
            (Some(inline), Ok(len)) => {
                inline.copy_from_slice(text.as_bytes());
                Self::Inline { len, bytes }
            }
            _ => Self::Long(Box::new(LongText(text.into()))),
        }
    }

    fn get(&self) -> Option<&str> {
        match self {
            Self::Inline { len: 0, .. } => None,
            Self::Inline { len, bytes } => {
                bytes.get(..usize::from(*len)).and_then(|bytes| std::str::from_utf8(bytes).ok())
            }
            Self::Long(long) => Some(&long.0),
        }
    }
}

const _: () = assert!(size_of::<ChildVtCell>() <= 24);

/// The bit of [`ChildVtCell::style`] that says the row goes on; the style table is far smaller.
const WRAPS: u32 = 1 << 31;

/// A single nested child terminal cell.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ChildVtCell {
    text: Text,
    /// The style, and [`WRAPS`] in the last cell of a row whose text goes on in the next one.
    style: u32,
    role: Role,
}

impl ChildVtCell {
    /// Return a default, empty cell.
    #[must_use]
    pub const fn empty() -> Self {
        Self { text: Text::NONE, style: 0, role: Role::Empty }
    }

    pub(super) fn blank(style: ChildVtStyleId) -> Self {
        let mut cell = Self::empty();
        cell.set_style(style);
        cell
    }

    /// The head cell of a grapheme `width` cells wide.
    pub(super) fn head(text: &str, style: ChildVtStyleId, width: usize) -> Self {
        let mut cell = Self::blank(style);
        cell.text = Text::new(text);
        cell.set_role(ChildVtCellRole::Head { width });
        cell
    }

    /// A further cell of the grapheme whose head is at `head_column`.
    pub(super) fn continuation(style: ChildVtStyleId, head_column: usize) -> Self {
        let mut cell = Self::blank(style);
        cell.set_role(ChildVtCellRole::Continuation { head_column });
        cell
    }

    /// Return the display text in this cell. Continuation and empty cells have
    /// no independent text.
    #[must_use]
    pub fn text(&self) -> Option<&str> {
        self.text.get()
    }

    /// Return the display text, or an empty string for blank cells.
    #[must_use]
    pub fn display_text(&self) -> &str {
        self.text.get().unwrap_or_default()
    }

    /// Return the interned style identity retained by this cell.
    #[must_use]
    pub fn style(&self) -> ChildVtStyleId {
        ChildVtStyleId(usize::try_from(self.style & !WRAPS).unwrap_or_default())
    }

    /// Return the cell's grapheme ownership role.
    #[must_use]
    pub fn role(&self) -> ChildVtCellRole {
        match self.role {
            Role::Empty => ChildVtCellRole::Empty,
            Role::Head(width) => ChildVtCellRole::Head { width: usize::from(width) },
            Role::Continuation(head) => {
                ChildVtCellRole::Continuation { head_column: usize::from(head) }
            }
        }
    }

    /// Return whether this cell has no grapheme text.
    #[must_use]
    pub const fn is_empty(&self) -> bool {
        matches!(self.role, Role::Empty)
    }

    pub(super) fn set_style(&mut self, style: ChildVtStyleId) {
        // The style table is bounded far below `u32`.
        self.style = u32::try_from(style.0).unwrap_or_default() | (self.style & WRAPS);
    }

    /// Whether the text of this row went on in the next one because this was its last cell. Any
    /// write to the cell ends that.
    pub(super) const fn wraps(&self) -> bool {
        self.style & WRAPS != 0
    }

    pub(super) const fn set_wraps(&mut self, wraps: bool) {
        self.style = if wraps { self.style | WRAPS } else { self.style & !WRAPS };
    }

    pub(super) fn set_role(&mut self, role: ChildVtCellRole) {
        self.role = role.into();
    }

    /// Appends the characters of `marks` that keep the text within `max` bytes.
    pub(super) fn push_marks(&mut self, marks: &str, max: usize) {
        let Some(text) = self.text.get() else { return };
        let room = max.saturating_sub(text.len());
        let added = &marks[..marks.floor_char_boundary(room)];
        if !added.is_empty() {
            self.text = Text::new(&[text, added].concat());
        }
    }

    /// Keeps the first character of the text only.
    pub(super) fn drop_marks(&mut self) {
        if let Some(text) = self.text.get() {
            let first = text.chars().next().map_or(0, char::len_utf8);
            self.text = Text::new(&text[..first]);
        }
    }
}
