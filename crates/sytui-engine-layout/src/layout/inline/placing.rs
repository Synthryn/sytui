//! Places the nodes of a block container's lines.

use std::rc::Rc;
use std::sync::Arc;

use super::super::context::SolveContext;
use super::super::flow::ChildPlans;
use super::super::geometry::rect_of;
use super::super::helpers::{IdMap, intersect, is_visible};
use super::super::limits::LayoutError;
use super::super::model::{
    LayoutInset, LayoutNode, LayoutPlacement, LayoutPosition, LayoutRect, LayoutScroll,
    LayoutScrollAxes, LayoutSize, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use super::super::types::{ContainingBlock, NodeBox, NodePlacement};
use super::{InlineFragment, InlinePlaced, Level, level};

/// Where the nodes of a container's lines go: by node, relative to the same origin as the boxes of
/// its other children.
pub(crate) type LinePlans = IdMap<u64, InlinePlaced>;

/// What the nodes on the lines of one container share.
#[derive(Clone, Copy)]
pub(crate) struct LineFrame<'a> {
    pub(crate) lines: &'a LinePlans,
    /// What scrolling, and the offset of a relative box around the node, move them by.
    pub(crate) shift: (i64, i64),
    pub(crate) clip: Option<LayoutRect>,
    pub(crate) block: ContainingBlock,
    /// The width of the container, and its height where that does not follow its content: what the
    /// percentages in the offsets of a relative box refer to.
    pub(crate) basis: (i64, Option<i64>),
}

/// How far `position: relative` moves an inline box, with everything in it.
fn relative_offset(node: &LayoutNode, (width, height): (i64, Option<i64>)) -> (i64, i64) {
    if node.position != LayoutPosition::Relative {
        return (0, 0);
    }
    let share = |points: i32, whole: i64| {
        let hundred = i64::from(PERCENT_BASIS_POINTS_PER_HUNDRED);
        (i64::from(points) * whole + hundred / 2).div_euclid(hundred)
    };
    let cells = |side: LayoutInset, whole: Option<i64>| match side {
        LayoutInset::Fixed(cells) => Some(i64::from(cells)),
        LayoutInset::Signed(cells) => Some(i64::from(cells)),
        LayoutInset::Percent(points) => whole.map(|whole| share(points, whole)),
        LayoutInset::Unset | LayoutInset::Auto => None,
    };
    let along = |start, end, whole| {
        cells(start, whole).or_else(|| cells(end, whole).map(|cells| -cells)).unwrap_or(0)
    };
    (
        along(node.inset.left, node.inset.right, Some(width)),
        along(node.inset.top, node.inset.bottom, height),
    )
}

impl SolveContext<'_, '_> {
    /// Note where the lines of `node`, whose border box is `node_box`, put its children.
    pub(crate) fn plan_lines(
        &self,
        node: &LayoutNode,
        node_box: NodeBox,
        content: NodeBox,
        plans: &mut ChildPlans,
    ) -> Result<(), LayoutError> {
        let groups = self.tree.inline_groups(node.id);
        if groups.is_empty() {
            return Ok(());
        }
        let origin = self.tree.origin(node.id)?;
        for group in groups {
            let (solved, inline, columns) = self.tree.solved_group(node.id, group, origin)?;
            let (left, top) = (node_box.x + solved.x, node_box.y + solved.y);
            if solved.height > 0 {
                plans.row_error.note(solved.row_error);
            }
            let marker = || inline.block_marker(columns).map(|marker| (marker, (left, top)));
            plans.marker = plans.marker.take().or_else(marker);
            for mut placed in inline.place(columns) {
                placed.rect.x += left;
                placed.rect.y += top;
                plans.bounds.include_reach(
                    NodeBox {
                        x: placed.rect.x - content.x,
                        y: placed.rect.y - content.y,
                        ..placed.rect
                    },
                    [0; 4],
                );
                plans.lines.insert(placed.id, placed);
            }
            for index in &group.children {
                plans.boxes[*index] =
                    plans.lines.get(&node.children[*index].id).map(|placed| placed.rect);
            }
        }
        Ok(())
    }

    /// Note the ellipsis the block `id`, whose border box is `node_box`, draws after a line of
    /// boxes, with the origin it is relative to and what scrolling moves it by.
    pub(crate) fn place_marker(
        &mut self,
        id: u64,
        node_box: NodeBox,
        marker: Option<(InlineFragment, (i64, i64))>,
        shift: (i64, i64),
    ) {
        let Some((marker, (left, top))) = marker else { return };
        let from = |start: i64, at: i64, cells: u32| {
            u32::try_from(at - start).unwrap_or(0).saturating_add(cells)
        };
        let part = InlineFragment {
            x: from(node_box.x, left - shift.0, marker.x),
            y: from(node_box.y, top - shift.1, marker.y),
            ..marker
        };
        Arc::make_mut(&mut self.fragments).insert(id, Arc::new([part]));
    }

    /// The [`LineFrame::basis`] of the container `id` with the lines `lines` in `content`.
    pub(crate) fn line_basis(
        &self,
        id: u64,
        lines: &LinePlans,
        content: NodeBox,
    ) -> Result<(i64, Option<i64>), LayoutError> {
        let definite = !lines.is_empty() && self.tree.has_definite_height(id)?;
        Ok((content.width, definite.then_some(content.height)))
    }

    /// Place a node of a line and what is in it.
    pub(crate) fn place_inline(
        &mut self,
        node: &Rc<LayoutNode>,
        owner_id: u64,
        frame: LineFrame<'_>,
    ) -> Result<(), LayoutError> {
        let LineFrame { lines, shift, clip, block, basis } = frame;
        let placed = lines.get(&node.id);
        let rect = placed.map_or(NodeBox { x: 0, y: 0, width: 0, height: 0 }, |placed| {
            let NodeBox { x, y, .. } = placed.rect;
            NodeBox { x: x - shift.0, y: y - shift.1, ..placed.rect }
        });
        let placement = NodePlacement {
            owner_id: Some(owner_id),
            inherited_clip: clip,
            containing_block: Some(block),
        };
        let (right, down) = relative_offset(node, basis);
        let rect = NodeBox { x: rect.x + right, y: rect.y + down, ..rect };
        if !matches!(level(node), Level::Text | Level::Span) {
            // What a cut line dropped shows nothing, nor does anything in it.
            let around = self.around;
            self.around.hidden |= placed.is_some_and(|placed| !placed.shown);
            self.around.origin = None;
            let inherited_clip = clip.filter(|_| !self.around.hidden);
            let done =
                self.place_or_reuse(node, rect, NodePlacement { inherited_clip, ..placement });
            self.around = around;
            return done;
        }
        let parts = placed.map_or_else(Arc::default, |placed| Arc::clone(&placed.parts));
        let shift = (shift.0 - right, shift.1 - down);
        let rect = rect_of(rect)?;
        self.work.visited_nodes = self.work.visited_nodes.saturating_add(1);
        self.work.solved_nodes = self.work.solved_nodes.saturating_add(1);
        self.inherited_clips.insert(node.id, (clip, self.scrolls_columns));
        self.containing_blocks.insert(node.id, Some(block));
        let content_rect = content_of(node, rect, parts.len());
        if self.fragments.get(&node.id) != Some(&parts) {
            Arc::make_mut(&mut self.fragments).insert(node.id, parts);
        }
        let clipped_rect = intersect(clip, rect);
        let source_order = self.placements.len();
        self.placements.push(LayoutPlacement {
            id: node.id,
            generation: node.generation,
            owner_id: Some(owner_id),
            rect,
            content_rect,
            clipped_rect,
            inherited_clip: clip,
            scroll_extent: LayoutSize { width: content_rect.width, height: content_rect.height },
            scroll_offset: LayoutScroll::default(),
            scroll_axes: LayoutScrollAxes::default(),
            user_scroll_axes: LayoutScrollAxes::default(),
            scroll_style: node.scroll_style,
            padding: node.padding,
            visible: is_visible(clipped_rect),
            is_overlay: false,
            cell_fallback: false,
            paint_lift: 0,
            column_shift: 0,
            row_shift: 0,
            z_index: 0,
            source_order,
        });
        let around = self.around;
        self.around.reframed = self.reframes(node, Some(owner_id));
        for child in &node.children {
            self.place_inline(child, node.id, LineFrame { shift, ..frame })?;
        }
        self.around = around;
        Ok(())
    }
}

/// The box around the text of an inline node: inside its edges when it is whole, and all of it
/// when its edges are on different lines.
fn content_of(node: &LayoutNode, rect: LayoutRect, parts: usize) -> LayoutRect {
    if parts != 1 {
        return rect;
    }
    let before = (node.border.left + node.padding.left).min(rect.width);
    let after = node.border.right + node.padding.right;
    LayoutRect {
        x: rect.x.saturating_add_unsigned(before),
        width: (rect.width - before).saturating_sub(after),
        ..rect
    }
}
