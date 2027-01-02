//! What a box may show in, as four edges that can be open.

use crate::layout::model::LayoutRect;

/// The region around a box that is not clipped away. An axis nothing clips runs from `i32::MIN` to
/// `i32::MAX`, which no clip of a box reaches, and stays open wherever it is moved.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub(crate) struct Clip {
    pub(crate) left: i32,
    pub(crate) top: i32,
    pub(crate) right: i32,
    pub(crate) bottom: i32,
}

impl Clip {
    pub(crate) const EVERYWHERE: Self =
        Self { left: i32::MIN, top: i32::MIN, right: i32::MAX, bottom: i32::MAX };
    /// The one form of a clip that shows nothing.
    pub(crate) const NOTHING: Self = Self { left: 0, top: 0, right: 0, bottom: 0 };

    pub(crate) fn of(rect: LayoutRect) -> Self {
        Self::along(rect, true, true)
    }

    /// The clip of `rect` on the axes it clips.
    pub(crate) fn along(rect: LayoutRect, columns: bool, rows: bool) -> Self {
        let edges = |start: i32, size: u32, clips: bool| {
            if clips {
                (closed(start.into()), closed(i64::from(start) + i64::from(size)))
            } else {
                (i32::MIN, i32::MAX)
            }
        };
        let (left, right) = edges(rect.x, rect.width, columns);
        let (top, bottom) = edges(rect.y, rect.height, rows);
        Self { left, top, right, bottom }.settled()
    }

    const fn settled(self) -> Self {
        if self.right <= self.left || self.bottom <= self.top { Self::NOTHING } else { self }
    }

    pub(crate) fn is_nothing(self) -> bool {
        self == Self::NOTHING
    }

    pub(crate) fn intersect(self, other: Self) -> Self {
        Self {
            left: self.left.max(other.left),
            top: self.top.max(other.top),
            right: self.right.min(other.right),
            bottom: self.bottom.min(other.bottom),
        }
        .settled()
    }

    /// The smallest clip that shows what either does.
    pub(crate) fn union(self, other: Self) -> Self {
        if self.is_nothing() {
            return other;
        }
        if other.is_nothing() {
            return self;
        }
        Self {
            left: self.left.min(other.left),
            top: self.top.min(other.top),
            right: self.right.max(other.right),
            bottom: self.bottom.max(other.bottom),
        }
    }

    /// The same clip for boxes that count from a point `by` further left and up.
    pub(crate) fn moved(self, by: (i64, i64)) -> Self {
        if by == (0, 0) || self.is_nothing() {
            return self;
        }
        let along = |start: i32, end: i32, by: i64| {
            if (start, end) == (i32::MIN, i32::MAX) {
                (start, end)
            } else {
                (closed(i64::from(start) + by), closed(i64::from(end) + by))
            }
        };
        let (left, right) = along(self.left, self.right, by.0);
        let (top, bottom) = along(self.top, self.bottom, by.1);
        Self { left, top, right, bottom }.settled()
    }

    /// The clip with its edges `before` further left and up and `after` further right and down.
    pub(crate) fn widened(self, before: (u32, u32), after: (u32, u32)) -> Self {
        if self.is_nothing() {
            return self;
        }
        let back = |edge: i32, by: u32| {
            if edge == i32::MIN { edge } else { edge.saturating_sub_unsigned(by) }
        };
        let on = |edge: i32, by: u32| {
            if edge == i32::MAX { edge } else { edge.saturating_add_unsigned(by) }
        };
        Self {
            left: back(self.left, before.0),
            top: back(self.top, before.1),
            right: on(self.right, after.0),
            bottom: on(self.bottom, after.1),
        }
    }

    /// The clip with its columns open.
    pub(crate) fn across(self) -> Self {
        if self.is_nothing() { self } else { Self { left: i32::MIN, right: i32::MAX, ..self } }
    }

    pub(crate) fn rect(self) -> Option<LayoutRect> {
        (!self.is_nothing()).then(|| LayoutRect {
            x: self.left,
            y: self.top,
            width: self.right.abs_diff(self.left),
            height: self.bottom.abs_diff(self.top),
        })
    }
}

/// The edge at `value`, kept apart from an open one.
fn closed(value: i64) -> i32 {
    i32::try_from(value.clamp(i64::from(i32::MIN) + 1, i64::from(i32::MAX) - 1)).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{Clip, LayoutRect};

    #[test]
    fn an_open_axis_stays_open_and_a_closed_one_never_opens() {
        let rows = Clip { left: i32::MIN, right: i32::MAX, top: 2, bottom: 5 };
        let moved = rows.moved((7, -3));
        assert_eq!(moved, Clip { top: -1, bottom: 2, ..rows });
        let far = Clip { left: i32::MAX - 9, right: i32::MAX - 2, top: 0, bottom: 1 };
        assert!(far.moved((i64::from(i32::MAX), 0)).is_nothing());
        assert_eq!(far.moved((5, 0)).right, i32::MAX - 1);
        assert!(Clip::NOTHING.moved((3, 3)).is_nothing());
        let empty = LayoutRect { x: 4, y: 4, width: 0, height: 3 };
        assert_eq!(Clip::of(empty).rect(), None);
    }
}
