/// Inline text alignment retained by the terminal text lowerer.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub enum TextAlign {
    #[default]
    /// Align to the start edge of the line.
    Start,
    /// Center on the line.
    Center,
    /// Align to the end edge of the line.
    End,
}

impl TextAlign {
    /// Returns the CSS keyword for this alignment.
    #[must_use]
    pub const fn text(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Center => "center",
            Self::End => "end",
        }
    }
}
