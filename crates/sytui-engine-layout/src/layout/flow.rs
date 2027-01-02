//! Flow placement of children.

use std::rc::Rc;

use super::context::SolveContext;
use super::geometry::rect_of;
use super::helpers::{overflow_escapes, reversed_axes, scroll_axes};
use super::inline::{InlineFragment, LineBasis, LineFrame, LinePlans, relative_offset};
use super::limits::LayoutError;
use super::model::{LayoutNode, LayoutPosition, LayoutScrollAxes};
use super::overlay::StaticPosition;
use super::placements::clip::Clip;
use super::placements::frames::{
    Frame, FrameKind, Sticky, number, pushed, scrolls_between, unscrolled,
};
use super::placements::items::Item;
use super::reuse::Run;
use super::scrolling::Standing;
use super::solver::{LayoutTree, Origin, PARTS, SolvedBox};
use super::types::{ContainingBlock, NodeBox, NodePlacement, Room, ScrollBounds, ScrollGeometry};

/// The unscrolled absolute boxes of a node's children, in source order, with their extent.
pub(crate) struct ChildPlans {
    pub(crate) boxes: Vec<Option<NodeBox>>,
    pub(crate) bounds: ScrollBounds,
    /// Where the nodes on the lines the children share go.
    pub(crate) lines: LinePlans,
    /// The ellipsis the container draws after a line of boxes, and the origin it is relative to.
    pub(crate) marker: Option<(InlineFragment, (i64, i64))>,
    stacked: Option<StackedChildren>,
    /// The exact place of the container in the runtime tree, where it has one.
    origin: Option<Origin>,
    /// What the cell grid moved the in-flow children by, when they all moved alike.
    pub(crate) row_error: RowError,
    /// The `column_shift` of each text child that has one, by ascending child index.
    column_shifts: Vec<(usize, i32)>,
    /// The `row_shift` of each in-flow child centred on a half row, by ascending child index.
    /// It counts only where `row_error` is mixed: children that moved alike move their parent.
    row_shifts: Vec<(usize, i32)>,
}

#[derive(Clone, Copy)]
pub(crate) enum RowError {
    None,
    Alike(i64),
    Mixed,
}

impl RowError {
    pub(crate) fn note(&mut self, error: i64) {
        *self = match *self {
            Self::None => Self::Alike(error),
            Self::Alike(first) if (first - error).abs() < PARTS / 128 => Self::Alike(first),
            _ => Self::Mixed,
        };
    }

    /// The decoration offset in 64ths of a row that keeps the box where CSS has it around its
    /// content: the content sits `error` rows from its exact place, so the box moves as far.
    /// More than half a row is not a rounding remainder; nothing moves then.
    fn paint_lift(self) -> i32 {
        match self {
            Self::Alike(error) if error.abs() <= PARTS / 2 => {
                let lift = (error.abs() * 64 + PARTS / 2) / PARTS * error.signum();
                i32::try_from(lift).unwrap_or(0)
            }
            _ => 0,
        }
    }
}

struct StackedChildren {
    /// The children the runtime solved anew; `None` is every child.
    changed: Option<Vec<usize>>,
    /// Whether the origin was a whole number of cells, now and when the children were last
    /// placed, so unchanged children moved alike.
    origin_whole: bool,
    origin_now_whole: bool,
}

/// The shift listed for the child at `index`, or none.
fn shift_of(shifts: &[(usize, i32)], index: usize) -> i32 {
    shifts.binary_search_by_key(&index, |shift| shift.0).map_or(0, |found| shifts[found].1)
}

impl ChildPlans {
    /// Note where `child` sits and how far it reaches. An absolute child adds to what can be
    /// scrolled to only when `scrolls_absolute`: when its containing block scrolls it.
    fn plan(
        &mut self,
        index: usize,
        child: &LayoutNode,
        solved: SolvedBox,
        node_box: NodeBox,
        content: NodeBox,
        scrolls_absolute: bool,
    ) {
        let child_box = NodeBox {
            x: node_box.x + solved.x,
            y: node_box.y + solved.y,
            width: solved.width,
            height: solved.height,
        };
        let relative =
            NodeBox { x: child_box.x - content.x, y: child_box.y - content.y, ..child_box };
        if !matches!(child.position, LayoutPosition::Absolute | LayoutPosition::Fixed)
            && solved.height > 0
        {
            self.row_error.note(solved.row_error);
            if solved.half_row {
                self.row_shifts.push((index, if solved.row_error > 0 { -32 } else { 32 }));
            }
        }
        if child.text.is_some() && solved.column_error != 0 {
            self.column_shifts.push((index, if solved.column_error > 0 { -32 } else { 32 }));
        }
        let [top, right, bottom, left] = solved.reach;
        let (columns, rows) = overflow_escapes(child);
        let (top, bottom) = if rows { (top, bottom) } else { (0, 0) };
        let (right, left) = if columns { (right, left) } else { (0, 0) };
        if scrolls_absolute || child.position != LayoutPosition::Absolute {
            self.bounds.include_reach(relative, [top, right, bottom, left]);
        }
        if !matches!(child.position, LayoutPosition::Absolute | LayoutPosition::Fixed) {
            self.bounds.include(relative, solved.margin);
        }
        if let Some(slot) = self.boxes.get_mut(index) {
            *slot = Some(child_box);
        }
    }
}

/// The box the sticky children of a box may travel in: its content box, or all it scrolls over.
fn sticky_block(inside: &Room, axes: LayoutScrollAxes, scroll: &ScrollGeometry) -> NodeBox {
    if !axes.columns && !axes.rows {
        return inside.content;
    }
    NodeBox {
        x: scroll.leading_x,
        y: scroll.leading_y,
        width: i64::from(scroll.extent.width),
        height: i64::from(scroll.extent.height),
    }
}

/// What placing the children of one box takes.
#[derive(Clone, Copy)]
struct Placing<'a> {
    node: &'a LayoutNode,
    /// What the children would be in if the box did not scroll.
    outside: &'a Room,
    inside: &'a Room,
    plans: &'a [Option<NodeBox>],
    lines: LineFrame<'a>,
    sticky_block: NodeBox,
}

impl SolveContext<'_, '_> {
    /// Place every child of `node` from the mirrored runtime layout, in the coordinates of its
    /// `inside`.
    ///
    /// Runtime child locations are relative to the border box of the node. Also returns the box's
    /// `paint_lift`.
    pub(crate) fn place_children(
        &mut self,
        node: &LayoutNode,
        outside: &Room,
        inside: &Room,
        block: ContainingBlock,
    ) -> Result<(ScrollGeometry, i32), LayoutError> {
        let content = inside.content;
        let axes = scroll_axes(node);
        let is_port = axes.columns || axes.rows;
        if node.children.is_empty() {
            let geometry = ScrollGeometry::new(content.width, content.height, node.scroll, axes)?;
            if is_port {
                self.settle_port(inside.frame, outside.content, &geometry)?;
            }
            return Ok((geometry, 0));
        }
        let scrolls_absolute = !scrolls_between(&self.frames, inside.frame, block.frame);
        let ChildPlans {
            boxes: plans,
            bounds,
            lines,
            marker,
            stacked,
            origin,
            row_error,
            column_shifts,
            mut row_shifts,
        } = self.plan_children(node, inside, scrolls_absolute)?;
        self.around.origin = origin;
        if !matches!(row_error, RowError::Mixed) {
            row_shifts.clear();
        }
        let basis = self.line_basis(node.id, &lines, content)?;
        let scroll_geometry =
            self.scroll_geometry(node, (&plans, &lines, basis), content, bounds)?;
        if is_port {
            self.settle_port(inside.frame, outside.content, &scroll_geometry)?;
        }
        self.place_marker(node.id, inside.node_box, marker, &scroll_geometry);
        let prior_children = self.prior_children(node);
        // Runs of children no change touched are copied whole from the previous result.
        let reusable = stacked.as_ref().filter(|stacked| {
            stacked.origin_whole && !self.around.reframed && self.skipping && self.allow_reuse
        });
        let placing = Placing {
            node,
            outside,
            inside,
            plans: &plans,
            lines: LineFrame {
                lines: &lines,
                offset: (0, 0),
                frame: inside.frame,
                clip: inside.clip,
                block,
                basis,
            },
            sticky_block: sticky_block(inside, axes, &scroll_geometry),
        };
        let mut index = 0;
        while index < node.children.len() {
            if self.place_apart(&placing, index)? {
                index += 1;
                continue;
            }
            if let Some(stacked) = reusable {
                let run = Run {
                    node,
                    prior: prior_children.as_ref(),
                    plans: &plans,
                    changed: stacked.changed.as_deref(),
                    placement: NodePlacement {
                        owner_id: Some(node.id),
                        frame: inside.frame,
                        clip: inside.clip,
                        block: Some(block),
                    },
                };
                let reused = self.reuse_run(&run, index)?;
                if reused > 0 {
                    index += reused;
                    continue;
                }
            }
            self.prior_node = prior_children.as_ref().and_then(|prior| prior.previous(index));
            let at = self.items.len();
            self.place_in_flow(&placing, index)?;
            // A reused subtree has the shift its old place had.
            let shifts = (shift_of(&column_shifts, index), shift_of(&row_shifts, index));
            let differs = |item: &Item| (item.column_shift, item.row_shift) != shifts;
            if self.items.get(at).is_some_and(differs)
                && let Some(item) = self.items.get_mut(at)
            {
                (item.column_shift, item.row_shift) = shifts;
            }
            index += 1;
        }
        if let Some(stacked) = stacked {
            self.tree.note_origin(node.id, stacked.origin_now_whole);
        }
        Ok((scroll_geometry, row_error.paint_lift()))
    }

    /// Place the child at `index` where its parent planned it, or against its containing block.
    fn place_in_flow(&mut self, placing: &Placing<'_>, index: usize) -> Result<(), LayoutError> {
        let Placing { node, inside, plans, .. } = *placing;
        let child = &node.children[index];
        let block = placing.lines.block;
        let empty = NodeBox { width: 0, height: 0, ..inside.node_box };
        let planned = plans.get(index).copied().flatten().unwrap_or(empty);
        let spot = NodePlacement {
            owner_id: Some(node.id),
            frame: inside.frame,
            clip: inside.clip,
            block: Some(block),
        };
        match child.position {
            LayoutPosition::Absolute => {
                // It does not move with what scrolls inside its containing block.
                let (from, to) =
                    (unscrolled(&self.frames, inside.frame), unscrolled(&self.frames, block.frame));
                let placed = planned.moved((from.0 - to.0, from.1 - to.1));
                let (frame, clip) = self.escape(inside.frame, (block.frame, block.clip))?;
                self.place_or_reuse(child, placed, NodePlacement { frame, clip, ..spot })
            }
            LayoutPosition::Sticky => {
                let sticky = Sticky {
                    flow: rect_of(planned)?,
                    block: rect_of(placing.sticky_block)?,
                    insets: child.inset,
                };
                let frame = number(self.frames.len())?;
                self.frames.push(Frame {
                    parent: inside.frame,
                    opener: number(self.items.len())?,
                    shift: pushed(&self.frames, inside.frame, &sticky)?,
                    clip: inside.clip,
                    kind: FrameKind::Sticky(sticky),
                });
                let clip = if inside.clip.is_nothing() { Clip::NOTHING } else { Clip::EVERYWHERE };
                self.place_or_reuse(child, planned, NodePlacement { frame, clip, ..spot })
            }
            _ => self.place_or_reuse(child, planned, spot),
        }
    }

    /// Place the child at `index` when it is no box in the flow: a display fallback, a box in the
    /// viewport, or a node on the lines its parent lays out. Returns whether it was one.
    fn place_apart(&mut self, placing: &Placing<'_>, index: usize) -> Result<bool, LayoutError> {
        let Placing { node, outside, inside, plans, lines, .. } = *placing;
        let child = &node.children[index];
        if child.cell_fallback {
            self.place_fallback_root(child, node.id, outside)?;
        } else if child.is_viewport_rooted() {
            let flow = StaticPosition::after(node, index, plans, inside.content);
            self.place_overlay_root(child, node.id, flow, inside.frame)?;
        } else if lines.lines.contains_key(&child.id) {
            self.place_inline(child, node.id, lines)?;
        } else {
            return Ok(false);
        }
        Ok(true)
    }

    /// Where each child of `node` sits, from the mirrored runtime layout, and the extent they
    /// span. A stacked column reads its children's layouts from its stack.
    fn plan_children(
        &self,
        node: &LayoutNode,
        inside: &Room,
        scrolls_absolute: bool,
    ) -> Result<ChildPlans, LayoutError> {
        let Room { node_box, content, .. } = *inside;
        let mut plans = ChildPlans {
            boxes: vec![None; node.children.len()],
            bounds: ScrollBounds::new(content.width, content.height),
            lines: LinePlans::default(),
            marker: None,
            stacked: None,
            origin: None,
            row_error: RowError::None,
            column_shifts: Vec::new(),
            row_shifts: Vec::new(),
        };
        if self.around.hidden {
            return Ok(plans);
        }
        let origin = self.tree.origin(node.id)?;
        plans.origin = Some(origin);
        if let Some(view) =
            self.tree.stack_view(node.id).filter(|view| view.layouts.len() == node.children.len())
        {
            let frame = self.tree.layout_by_id(node.id)?;
            for (index, (child, layout)) in node.children.iter().zip(view.layouts).enumerate() {
                let solved = LayoutTree::box_of(layout, origin, Some(frame));
                plans.plan(index, child, solved, node_box, content, scrolls_absolute);
            }
            let whole = origin.fraction() == [0, 0];
            plans.stacked = Some(StackedChildren {
                changed: view.changed.listed(),
                origin_whole: view.origin_whole && whole,
                origin_now_whole: whole,
            });
            return Ok(plans);
        }
        self.plan_lines(node, node_box, content, &mut plans)?;
        for (index, child) in node.children.iter().enumerate() {
            if plans.lines.contains_key(&child.id)
                || child.cell_fallback
                || child.is_viewport_rooted()
                || child.display == super::style::LayoutDisplay::None
            {
                continue;
            }
            let solved = if child.overlay
                || matches!(child.position, LayoutPosition::Absolute | LayoutPosition::Fixed)
            {
                self.tree.solved(child.id)?
            } else {
                self.tree.solved_below(child.id, origin)?
            };
            plans.plan(index, child, solved, node_box, content, scrolls_absolute);
        }
        Ok(plans)
    }

    pub(crate) fn place_fallback_root(
        &mut self,
        child: &LayoutNode,
        owner_id: u64,
        outside: &Room,
    ) -> Result<(), LayoutError> {
        // Scrolling does not move what stands in for the whole box.
        let content = outside.content;
        let width = u32::try_from(content.width).map_err(|_| LayoutError::overflow())?;
        let height = u32::try_from(content.height).map_err(|_| LayoutError::overflow())?;
        let visits = self.tree.compute_filling(child.id, width, height, self.measurement_cache)?;
        self.measurement_visits = self.measurement_visits.saturating_add(visits);
        self.place_or_reuse(
            child,
            content,
            NodePlacement {
                owner_id: Some(owner_id),
                frame: outside.frame,
                clip: outside.clip,
                block: None,
            },
        )
    }

    fn scroll_geometry(
        &self,
        node: &LayoutNode,
        (plans, lines, basis): (&[Option<NodeBox>], &LinePlans, LineBasis),
        content: NodeBox,
        mut bounds: ScrollBounds,
    ) -> Result<ScrollGeometry, LayoutError> {
        // Nothing scrolls back to what lies before the main start, which is the far edge of a
        // reversed container.
        let reversed = reversed_axes(node);
        if reversed.columns {
            bounds.max_x = content.width;
        } else {
            bounds.min_x = 0;
        }
        if reversed.rows {
            bounds.max_y = content.height;
        } else {
            bounds.min_y = 0;
        }
        let standing =
            Standing { units: self.units, stood: self.stood, intents: self.scroll_intents };
        let asked = standing.kept_scroll(node, node.scroll);
        let axes = scroll_axes(node);
        let mut geometry = bounds.geometry(asked, content.width, content.height, axes)?;
        geometry.offset = standing.settled(node, node.scroll, &geometry, |id, generation| {
            let same = |child: &Rc<LayoutNode>| {
                child.id == id && child.generation == generation && child.is_in_flow()
            };
            let index = node.children.iter().position(same)?;
            let held = plans.get(index).copied().flatten()?;
            // The place it is given, as that of any other box, has its relative offset in it.
            let moved = if lines.contains_key(&id) {
                relative_offset(&node.children[index], basis)
            } else {
                (0, 0)
            };
            Some(held.moved(moved).moved((-content.x, -content.y)))
        })?;
        Ok(geometry)
    }
}
