//! Reads of solved boxes from the runtime tree, with the runtime's own cumulative rounding.

use taffy::geometry::Point;
use taffy::prelude::{Layout, NodeId, Position};

use super::super::limits::LayoutError;
use super::convert::{PARTS, cells, parts};
use super::{Entry, LayoutTree, SolvedBox};

/// A place in the runtime tree, from the origin of the last solve, in [`PARTS`] of a cell. Sums of
/// whole numbers are exact: boxes that move by whole cells keep every size they are rounded to,
/// which sums of `f32` do not, as they lose more of a fraction the farther down the page they are.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct Origin {
    x: i64,
    y: i64,
}

impl Origin {
    /// The place of the box of `layout`, which is measured from this one.
    pub(crate) fn of(self, Layout { location, .. }: &Layout) -> Self {
        Self { x: self.x + parts(location.x), y: self.y + parts(location.y) }
    }

    /// How far it is past a whole number of columns and rows.
    pub(crate) const fn fraction(self) -> [i64; 2] {
        [self.x.rem_euclid(PARTS), self.y.rem_euclid(PARTS)]
    }
}

/// The column nearest to a place, as the runtime rounds: halves go up, so a negative half rounds
/// toward zero.
const fn nearest(value: i64) -> i64 {
    (value + PARTS / 2).div_euclid(PARTS)
}

/// The row nearest to a place: halves go down. A box whose free height is odd centres its content on
/// a half row; the content then keeps the upper of the two rows, where a reader expects the first
/// line, and [`SolvedBox::row_error`] tells the pixel route how far that moved it.
const fn nearest_row(value: i64) -> i64 {
    (value + PARTS / 2 - 1).div_euclid(PARTS)
}

/// Whether `layout` is centred on a half row of `frame`'s content box: as much free space above
/// it as below, and that space a whole number of rows and a half.
fn centred_on_half_row(frame: &Layout, layout: &Layout) -> bool {
    let above = layout.location.y - frame.border.top - frame.padding.top;
    let below = frame.size.height
        - frame.border.bottom
        - frame.padding.bottom
        - layout.location.y
        - layout.size.height;
    (above - below).abs() < 1e-3 && (above - above.floor() - 0.5).abs() < 1e-3
}

/// Row of `layout` below a parent whose unrounded top is `parent`, relative to the parent's
/// rounded top. Cumulative rounding keeps siblings exact; a box centred on a half row of its
/// `frame` keeps the upper row even when the parent's own fraction would break the tie.
fn row_below(parent: i64, layout: &Layout, frame: Option<&Layout>) -> i64 {
    let own = parts(layout.location.y);
    if frame.is_some_and(|frame| centred_on_half_row(frame, layout)) {
        nearest_row(own)
    } else {
        nearest_row(parent + own) - nearest_row(parent)
    }
}

/// How far the content of `layout` reaches past the top, right, bottom and left edge of its box.
pub(super) fn overhang(layout: &Layout) -> [f32; 4] {
    let content = layout.scrollable_overflow_rect;
    let past = |cells: f32| if cells > 1e-3 { cells } else { 0.0 };
    [
        past(-(content.top() + layout.border.top)),
        past(content.right() + layout.border.left - layout.size.width),
        past(content.bottom() + layout.border.top - layout.size.height),
        past(-(content.left() + layout.border.left)),
    ]
}

impl LayoutTree {
    /// The lowest row a viewport-rooted node reaches in the last solve, so a root that fits its
    /// content still offers an open overlay the rows it was laid out in.
    pub(crate) fn overlay_bottom(&self) -> i64 {
        self.overlays
            .iter()
            .map(|&node| {
                let layout = self.layout_of(node);
                cells(layout.location.y + layout.size.height)
            })
            .max()
            .unwrap_or(0)
    }

    /// The unrounded layout of `node`: a child a long column keeps out of the runtime tree has
    /// no layout there, and takes the one its column holds.
    pub(super) fn layout_of(&self, node: NodeId) -> &Layout {
        if self.tree.parent(node).is_none()
            && let Some(layout) = self.stacked_layout(node)
        {
            return layout;
        }
        self.tree.unrounded_layout(node)
    }

    fn stacked_layout(&self, node: NodeId) -> Option<&Layout> {
        let &(parent, index) = self.slots.get(&u64::from(node))?;
        self.entries.get(&parent)?.stack.as_ref()?.layout(index)
    }

    /// The runtime parent of `node`: for a child kept out of the runtime tree, its column.
    pub(super) fn parent_of(&self, node: NodeId) -> Option<NodeId> {
        self.tree.parent(node).or_else(|| {
            let &(parent, _) = self.slots.get(&u64::from(node))?;
            self.entries.get(&parent).map(|entry| entry.node)
        })
    }

    /// The node a node's location is relative to: its runtime parent, or for an absolutely
    /// positioned node its containing block, the nearest ancestor that is not static.
    fn location_parent(&self, node: NodeId) -> Result<Option<NodeId>, LayoutError> {
        let absolute = Self::runtime(self.tree.style(node))?.position == Position::Absolute;
        let mut ancestor = self.parent_of(node);
        while let Some(current) = ancestor {
            if !absolute || Self::runtime(self.tree.style(current))?.position != Position::Static {
                return Ok(Some(current));
            }
            ancestor = self.parent_of(current);
        }
        Ok(None)
    }

    /// Unrounded position of `node`'s border box measured from the origin of the last solve.
    fn cumulative(&self, node: NodeId) -> Result<Origin, LayoutError> {
        let mut total = Origin::default();
        let mut current = Some(node);
        while let Some(at) = current {
            total = total.of(self.layout_of(at));
            current = if at == self.solved_root { None } else { self.location_parent(at)? };
        }
        Ok(total)
    }

    /// `node`'s location relative to its location parent after cumulative rounding, so cells
    /// never gain or lose a fraction across siblings.
    fn rounded_location(&self, node: NodeId) -> Result<Point<i64>, LayoutError> {
        let parent = match self.location_parent(node)? {
            Some(parent) if node != self.solved_root => self.cumulative(parent)?,
            _ => Origin::default(),
        };
        let layout = self.layout_of(node);
        Ok(Point {
            x: nearest(parent.of(layout).x) - nearest(parent.x),
            y: row_below(parent.y, layout, self.frame_of(node)?),
        })
    }

    /// Solved border box of a mirrored node relative to its runtime parent.
    pub(crate) fn solved(&self, id: u64) -> Result<SolvedBox, LayoutError> {
        let node = self.entry(id)?.node;
        let parent = match self.location_parent(node)? {
            Some(parent) if node != self.solved_root => self.cumulative(parent)?,
            _ => Origin::default(),
        };
        let mut solved = Self::box_of(self.layout_of(node), parent, self.frame_of(node)?);
        // The runtime places an absolute node against its containing block's border box, which
        // is the parent's only when the parent is positioned.
        if Self::runtime(self.tree.style(node))?.position == Position::Absolute {
            let mut ancestor = self.parent_of(node);
            while let Some(current) = ancestor {
                if Self::runtime(self.tree.style(current))?.position != Position::Static {
                    break;
                }
                let offset = self.rounded_location(current)?;
                solved.x -= offset.x;
                solved.y -= offset.y;
                ancestor = self.parent_of(current);
            }
        }
        Ok(solved)
    }

    /// Where a mirrored node's border box sits from the origin of the last solve: the parent
    /// location every in-flow child of it is measured from.
    pub(crate) fn origin(&self, id: u64) -> Result<Origin, LayoutError> {
        self.cumulative(self.entry(id)?.node)
    }

    /// Solved box of a child that is located by its runtime parent (not absolutely positioned),
    /// given the parent's [`Self::origin`], which siblings share instead of each walking up.
    pub(crate) fn solved_below(&self, id: u64, origin: Origin) -> Result<SolvedBox, LayoutError> {
        let node = self.entry(id)?.node;
        let parent = if node == self.solved_root { Origin::default() } else { origin };
        Ok(Self::box_of(self.layout_of(node), parent, self.frame_of(node)?))
    }

    /// The layout of the box `node` is placed in, unless `node` is the solved root.
    fn frame_of(&self, node: NodeId) -> Result<Option<&Layout>, LayoutError> {
        if node == self.solved_root {
            return Ok(None);
        }
        Ok(self.location_parent(node)?.map(|parent| self.layout_of(parent)))
    }

    /// The unrounded layout of a mirrored node.
    pub(crate) fn layout_by_id(&self, id: u64) -> Result<&Layout, LayoutError> {
        Ok(self.layout_of(self.entry(id)?.node))
    }

    /// The columns the lines of a text leaf were measured at, which may be more than it has. Lines
    /// that run from right to left and stay inside the leaf count as none.
    pub(crate) fn line_width(&self, id: u64, rtl: bool) -> Result<i64, LayoutError> {
        let layout = self.layout_by_id(id)?;
        let reach = layout.scrollable_overflow_rect;
        Ok(cells(match rtl {
            false => reach.right() - layout.padding.left,
            true if reach.left() < 0.0 => reach.right() - reach.left() - layout.padding.right,
            true => 0.0,
        }))
    }

    /// The rows the lines of a text leaf take where they reach past its bottom edge, else zero.
    pub(crate) fn lines_height(&self, id: u64) -> Result<i64, LayoutError> {
        let layout = self.layout_by_id(id)?;
        let [_, _, below, _] = overhang(layout);
        let bottom = layout.scrollable_overflow_rect.bottom();
        Ok(if below > 0.0 { cells(bottom - layout.padding.top) } else { 0 })
    }

    pub(super) fn entry(&self, id: u64) -> Result<&Entry, LayoutError> {
        self.entries.get(&id).ok_or_else(|| LayoutError::invalid("layout node is not mirrored"))
    }

    /// The box of `layout` below a parent whose border box sits at `parent` with layout `frame`,
    /// rounded as the runtime would have rounded it.
    pub(crate) fn box_of(layout: &Layout, parent: Origin, frame: Option<&Layout>) -> SolvedBox {
        let Origin { x, y } = parent.of(layout);
        let row = row_below(parent.y, layout, frame);
        let top = nearest_row(y);
        let column = nearest(x) - nearest(parent.x);
        let column_error = column * PARTS - parts(layout.location.x);
        let (right, bottom) = (x + parts(layout.size.width), y + parts(layout.size.height));
        let reach = overhang(layout);
        let reach = if reach.iter().all(|cells| *cells <= 0.0) {
            [0; 4]
        } else {
            let reach = reach.map(parts);
            [
                top - nearest_row(y - reach[0]),
                nearest(right + reach[1]) - nearest(right),
                nearest_row(bottom + reach[2]) - nearest_row(bottom),
                nearest(x) - nearest(x - reach[3]),
            ]
        };
        SolvedBox {
            x: column,
            y: row,
            width: nearest(right) - nearest(x),
            height: nearest_row(bottom) - top,
            row_error: row * PARTS - parts(layout.location.y),
            half_row: frame.is_some_and(|frame| centred_on_half_row(frame, layout)),
            column_error: if (column_error.abs() - PARTS / 2).abs() <= 1 {
                column_error
            } else {
                0
            },
            margin: [
                cells(layout.margin.top),
                cells(layout.margin.right),
                cells(layout.margin.bottom),
                cells(layout.margin.left),
            ],
            reach,
        }
    }
}
