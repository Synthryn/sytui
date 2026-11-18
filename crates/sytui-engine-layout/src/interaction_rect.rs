use crate::{EngineError, EngineResult};

/// The largest retained hit map accepted by one replacement.
pub const MAX_HIT_REGIONS: usize = 65_536;

/// A quantized rectangle in terminal-cell coordinates.
///
/// Coordinates may be negative while a surface is translated outside the
/// viewport. Width and height are non-negative and are kept separate from
/// coordinates so malformed signed extents cannot enter the index.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct InteractionRect {
    /// Left-most cell coordinate.
    pub column: i64,
    /// Top-most cell coordinate.
    pub row: i64,
    /// Number of covered columns.
    pub width: u32,
    /// Number of covered rows.
    pub height: u32,
}

impl InteractionRect {
    /// Creates a quantized rectangle. Bounds are checked when it is admitted
    /// into a [`HitTestIndex`].
    #[must_use]
    pub const fn new(column: i64, row: i64, width: u32, height: u32) -> Self {
        Self { column, row, width, height }
    }

    /// Returns the exclusive right edge.
    ///
    /// # Errors
    ///
    /// Returns an error when the right edge overflows.
    pub fn right(self) -> EngineResult<i64> {
        self.column
            .checked_add(i64::from(self.width))
            .ok_or_else(|| EngineError::invalid_input("hit rectangle right edge overflows"))
    }

    /// Returns the exclusive bottom edge.
    ///
    /// # Errors
    ///
    /// Returns an error when the bottom edge overflows.
    pub fn bottom(self) -> EngineResult<i64> {
        self.row
            .checked_add(i64::from(self.height))
            .ok_or_else(|| EngineError::invalid_input("hit rectangle bottom edge overflows"))
    }

    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn validate(self) -> EngineResult<()> {
        let _ = self.right()?;
        let _ = self.bottom()?;
        Ok(())
    }
}

/// An alias for callers that use the shorter hit-test terminology.
pub type HitRect = InteractionRect;
