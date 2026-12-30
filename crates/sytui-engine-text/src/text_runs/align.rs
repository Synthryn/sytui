/// Inline text alignment retained by the terminal text lowerer.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum TextAlign {
    /// Align to the start edge of the line.
    #[default]
    Start,
    /// Center on the line.
    Center,
    /// Align to the end edge of the line.
    End,
    /// Align to the end edge, with the last column left to the caret of a field.
    EndBeforeCaret,
}

impl TextAlign {
    /// Returns the CSS keyword for this alignment.
    #[must_use]
    pub const fn text(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Center => "center",
            Self::End | Self::EndBeforeCaret => "end",
        }
    }

    /// Columns to shift a line that covers `used` of `columns`.
    pub(super) fn offset(self, columns: usize, used: usize) -> usize {
        let free = columns.saturating_sub(used);
        match self {
            Self::Start => 0,
            Self::Center => free / 2,
            Self::End => free,
            Self::EndBeforeCaret => free.saturating_sub(1),
        }
    }
}
