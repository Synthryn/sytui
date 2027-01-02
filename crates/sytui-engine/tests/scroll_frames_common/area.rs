//! Rectangles by their four edges.

use sytui_engine::LayoutRect;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Area {
    pub(super) left: i64,
    pub(super) top: i64,
    pub(super) right: i64,
    pub(super) bottom: i64,
}

impl From<LayoutRect> for Area {
    fn from(rect: LayoutRect) -> Self {
        let (left, top) = (i64::from(rect.x), i64::from(rect.y));
        Self {
            left,
            top,
            right: left + i64::from(rect.width),
            bottom: top + i64::from(rect.height),
        }
    }
}

impl Area {
    /// The same as a rectangle; no edge of a random page is out of its range.
    pub(super) fn rect(self) -> LayoutRect {
        let size = |from: i64, to: i64| u32::try_from(to - from).expect("edges in order");
        LayoutRect {
            x: i32::try_from(self.left).expect("small coordinate"),
            y: i32::try_from(self.top).expect("small coordinate"),
            width: size(self.left, self.right),
            height: size(self.top, self.bottom),
        }
    }

    pub(super) const fn moved(self, (right, down): (i64, i64)) -> Self {
        Self {
            left: self.left + right,
            top: self.top + down,
            right: self.right + right,
            bottom: self.bottom + down,
        }
    }

    pub(super) const fn width(self) -> i64 {
        self.right - self.left
    }

    pub(super) const fn height(self) -> i64 {
        self.bottom - self.top
    }

    /// What both cover; nothing where that has no size.
    pub(super) fn meet(self, other: Self) -> Option<Self> {
        let both = Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        };
        (both.left < both.right && both.top < both.bottom).then_some(both)
    }
}

/// Where a box shows when nothing cuts it: text can run past the sides and the bottom of its box.
pub(super) fn with_overflowing_text(rect: LayoutRect, content: LayoutRect) -> Area {
    let (own, inner) = (Area::from(rect), Area::from(content));
    if content.width == 0 || content.height == 0 {
        return own;
    }
    Area {
        left: own.left.min(inner.left),
        right: own.right.max(inner.right),
        bottom: own.bottom.max(inner.bottom),
        ..own
    }
}
