//! One axis of a scroll container, read from its placement.

use crate::{LayoutPlacement, LayoutSize};

/// The axis a gesture moves.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ScrollAxis {
    /// Up and down.
    #[default]
    Rows,
    /// Left and right.
    Columns,
}

impl ScrollAxis {
    pub(super) const fn of(self, axes: crate::LayoutScrollAxes) -> bool {
        match self {
            Self::Rows => axes.rows,
            Self::Columns => axes.columns,
        }
    }

    /// Where the container stands.
    pub(super) const fn offset(self, placement: &LayoutPlacement) -> u32 {
        match self {
            Self::Rows => placement.scroll_offset.rows,
            Self::Columns => placement.scroll_offset.columns,
        }
    }

    /// The cells the container shows.
    pub(super) const fn port(self, placement: &LayoutPlacement) -> u32 {
        match self {
            Self::Rows => placement.content_rect.height,
            Self::Columns => placement.content_rect.width,
        }
    }

    /// The side of `size` along this axis.
    pub(super) const fn along(self, size: LayoutSize) -> u32 {
        match self {
            Self::Rows => size.height,
            Self::Columns => size.width,
        }
    }

    /// The furthest the container can be scrolled, by anyone.
    pub(super) const fn reach(self, placement: &LayoutPlacement) -> u32 {
        if !self.of(placement.scroll_axes) {
            return 0;
        }
        let extent = match self {
            Self::Rows => placement.scroll_extent.height,
            Self::Columns => placement.scroll_extent.width,
        };
        extent.saturating_sub(self.port(placement))
    }

    /// The furthest the wheel and the keys can scroll the container.
    pub(super) const fn user_reach(self, placement: &LayoutPlacement) -> u32 {
        if self.of(placement.user_scroll_axes) { self.reach(placement) } else { 0 }
    }

    /// Whether the container hands no scrolling to the one around it.
    pub(super) const fn keeps_scrolling(self, placement: &LayoutPlacement) -> bool {
        self.of(placement.user_scroll_axes) && self.of(placement.scroll_style.contain)
    }

    /// Whether the container comes to rest at the boxes in it.
    pub(super) const fn snaps(self, placement: &LayoutPlacement) -> bool {
        self.of(placement.scroll_style.snap.axes)
    }
}

pub(super) fn clamp_offset(offset: i64, reach: u32) -> u32 {
    u32::try_from(offset.clamp(0, i64::from(reach))).unwrap_or(reach)
}
