//! Viewport width conditions behind the responsive style prefixes.

use crate::{LayoutViewport, MAX_LAYOUT_DIMENSION};

/// Maximum bytes in one variant name.
pub const MAX_RESPONSIVE_VARIANT_NAME_BYTES: usize = 64;

/// Inclusive bounds over the viewport width in cells.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ResponsiveRange {
    /// Inclusive minimum width.
    pub min_width: Option<u32>,
    /// Inclusive maximum width.
    pub max_width: Option<u32>,
}

impl ResponsiveRange {
    /// Construct an inclusive width range.
    #[must_use]
    pub const fn width(min_width: Option<u32>, max_width: Option<u32>) -> Self {
        Self { min_width, max_width }
    }

    /// Return whether the range matches an optional viewport at a nonzero generation.
    #[must_use]
    pub fn matches_current_viewport(
        self,
        viewport: Option<LayoutViewport>,
        generation: u64,
    ) -> bool {
        generation != 0
            && viewport.is_some_and(|viewport| {
                viewport.columns <= MAX_LAYOUT_DIMENSION
                    && viewport.rows <= MAX_LAYOUT_DIMENSION
                    && self.min_width.is_none_or(|minimum| viewport.columns >= minimum)
                    && self.max_width.is_none_or(|maximum| viewport.columns <= maximum)
            })
    }
}
