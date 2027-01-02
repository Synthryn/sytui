//! Flow placement of children, scroll anchors and sticky insets.

use std::collections::BTreeMap;

use super::context::SolveContext;
use super::helpers::{overflow_escapes, reversed_axes, scroll_axes};
use super::inline::{InlineFragment, LineFrame, LinePlans};
use super::limits::LayoutError;
use super::model::{
    LayoutAxis, LayoutInset, LayoutNode, LayoutPlacement, LayoutPosition, LayoutRect, LayoutScroll,
    LayoutScrollAxes, LayoutVisibleChildAnchor, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use super::overlay::StaticPosition;
use super::paths::NodePlaces;
use super::reuse::{Run, translated_box};
use super::solver::{LayoutTree, SolvedBox};
use super::types::{
    ContainingBlock, NodeBox, NodeGeometry, NodePlacement, ScrollBounds, ScrollGeometry,
};

#[derive(Clone, Copy)]
enum ScrollAnchor {
    End,
    Child(LayoutVisibleChildAnchor),
}

/// The unscrolled absolute boxes of a node's children, in source order, with their extent.
pub(crate) struct ChildPlans {
    pub(crate) boxes: Vec<Option<NodeBox>>,
    pub(crate) bounds: ScrollBounds,
    /// Where the nodes on the lines the children share go.
    pub(crate) lines: LinePlans,
    /// The ellipsis the container draws after a line of boxes, and the origin it is relative to.
    pub(crate) marker: Option<(InlineFragment, (i64, i64))>,
    stacked: Option<StackedChildren>,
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
    Alike(f32),
    Mixed,
}

impl RowError {
    pub(crate) fn note(&mut self, error: f32) {
        *self = match *self {
            Self::None => Self::Alike(error),
            Self::Alike(first) if (first - error).abs() < 1.0 / 128.0 => Self::Alike(first),
            _ => Self::Mixed,
        };
    }

    /// The decoration offset in 64ths of a row that keeps the box where CSS has it around its
    /// content: the content sits `error` rows from its exact place, so the box moves as far.
    /// More than half a row is not a rounding remainder; nothing moves then.
    #[expect(clippy::cast_possible_truncation, reason = "bounded to half a row of 64ths")]
    fn paint_lift(self) -> i32 {
        match self {
            Self::Alike(error) if error.abs() <= 0.5 => (error * 64.0).round() as i32,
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
                self.row_shifts.push((index, if solved.row_error > 0.0 { -32 } else { 32 }));
            }
        }
        if child.text.is_some() && solved.column_error != 0.0 {
            self.column_shifts.push((index, if solved.column_error > 0.0 { -32 } else { 32 }));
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

/// The box the sticky children of a box may travel in: its scrolled extent when it scrolls; any
/// other content box already carries the shifts of the scroll containers above it.
fn sticky_block(content: NodeBox, axes: LayoutScrollAxes, scroll: &ScrollGeometry) -> NodeBox {
    if !axes.columns && !axes.rows {
        return content;
    }
    NodeBox {
        x: content.x - i64::from(scroll.offset.columns),
        y: content.y - i64::from(scroll.offset.rows),
        width: i64::from(scroll.extent.width),
        height: i64::from(scroll.extent.height),
    }
}

impl SolveContext<'_, '_> {
    /// Place every child of `node` from the mirrored runtime layout.
    ///
    /// `node_box` is the node's absolute border box; runtime child locations are
    /// relative to it. Scroll offsets then shift all children together.
    /// Also returns the box's `paint_lift`.
    pub(crate) fn place_children(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        geometry: &NodeGeometry,
        child_clip: Option<LayoutRect>,
        absolute_containing_block: ContainingBlock,
    ) -> Result<(ScrollGeometry, i32), LayoutError> {
        let content = geometry.content;
        let axes = scroll_axes(node);
        if node.children.is_empty() {
            return Ok((ScrollGeometry::new(content.width, content.height, node.scroll, axes)?, 0));
        }
        let ChildPlans {
            boxes: plans,
            bounds,
            lines,
            marker,
            stacked,
            row_error,
            column_shifts,
            mut row_shifts,
        } = self.plan_children(node, node_box, content)?;
        if !matches!(row_error, RowError::Mixed) {
            row_shifts.clear();
        }
        let scroll_geometry = self.scroll_geometry(node, &plans, content, bounds)?;
        let shift_x = scroll_geometry.leading_x + i64::from(scroll_geometry.offset.columns);
        let shift_y = scroll_geometry.leading_y + i64::from(scroll_geometry.offset.rows);
        self.place_marker(node.id, node_box, marker, (shift_x, shift_y));
        let (block, block_clip) = absolute_containing_block;
        let child_containing_block =
            (NodeBox { x: block.x - shift_x, y: block.y - shift_y, ..block }, block_clip);
        let prior_children = self.prior_children(node);
        let scrolled = self.scrolled;
        self.scrolled = (scrolled.0 + shift_x, scrolled.1 + shift_y);
        self.past_block = self.past_block.map(|past| (past.0 + shift_x, past.1 + shift_y));
        // Runs of children no change touched are copied whole from the previous result.
        let reusable = stacked.as_ref().filter(|stacked| {
            stacked.origin_whole
                && !self.around.reframed
                && self.skipping
                && self.allow_reuse
                && !self.subtree_sticky.contains(&(node.id, node.generation))
        });
        let lines_frame = LineFrame {
            lines: &lines,
            shift: (shift_x, shift_y),
            clip: child_clip,
            block: child_containing_block,
            basis: self.line_basis(node.id, &lines, content)?,
        };
        let mut index = 0;
        while index < node.children.len() {
            let child = &node.children[index];
            if self.place_apart(node, index, (&plans, content, scrolled), lines_frame)? {
                index += 1;
                continue;
            }
            if let Some(stacked) = reusable {
                let run = Run {
                    node,
                    prior: prior_children.as_ref(),
                    plans: &plans,
                    changed: stacked.changed.as_deref(),
                    shift: (shift_x, shift_y),
                    clip: child_clip,
                    block: child_containing_block,
                };
                let reused = self.reuse_run(&run, index)?;
                if reused > 0 {
                    index += reused;
                    continue;
                }
            }
            let empty = NodeBox { width: 0, height: 0, ..node_box };
            let planned = plans.get(index).copied().flatten().unwrap_or(empty);
            let mut placed = NodeBox { x: planned.x - shift_x, y: planned.y - shift_y, ..planned };
            if child.position == LayoutPosition::Sticky {
                placed = self.stick(child, placed, sticky_block(content, axes, &scroll_geometry));
            }
            let child_block;
            (placed, child_block) = self.unscroll(child, placed, child_containing_block);
            self.prior_node = prior_children.as_ref().and_then(|prior| prior.previous(index));
            let at = self.placements.len();
            self.place_or_reuse(
                child,
                placed,
                NodePlacement {
                    owner_id: Some(node.id),
                    inherited_clip: if child.position == LayoutPosition::Absolute {
                        block_clip
                    } else {
                        child_clip
                    },
                    containing_block: Some(child_block),
                },
            )?;
            // A reused subtree has the shift its old place had.
            if let Some(placement) = self.placements.get_mut(at) {
                placement.column_shift = shift_of(&column_shifts, index);
                placement.row_shift = shift_of(&row_shifts, index);
            }
            index += 1;
        }
        self.scrolled = scrolled;
        if let Some(stacked) = stacked {
            self.tree.note_origin(node.id, stacked.origin_now_whole);
        }
        Ok((scroll_geometry, row_error.paint_lift()))
    }

    /// Place the child of `node` at `index` when it is no box in its flow: a display fallback, a
    /// box in the viewport, or a node on the lines of `frame`. Returns whether it was one.
    fn place_apart(
        &mut self,
        node: &LayoutNode,
        index: usize,
        (plans, content, scrolled): (&[Option<NodeBox>], NodeBox, (i64, i64)),
        frame: LineFrame<'_>,
    ) -> Result<bool, LayoutError> {
        let child = &node.children[index];
        if child.cell_fallback {
            self.place_fallback_root(child, node.id, content, frame.clip)?;
        } else if child.is_viewport_rooted() {
            let flow = StaticPosition::after(node, index, plans, content).moved(scrolled);
            self.place_overlay_root(child, node.id, flow)?;
        } else if frame.lines.contains_key(&child.id) {
            self.place_inline(child, node.id, frame)?;
        } else {
            return Ok(false);
        }
        Ok(true)
    }

    /// `placed` and its containing block without the scrolling around `child` that its containing
    /// block is outside of; both as they are for anything but such an absolute box.
    fn unscroll(
        &mut self,
        child: &LayoutNode,
        placed: NodeBox,
        (block, clip): ContainingBlock,
    ) -> (NodeBox, ContainingBlock) {
        let Some(past) = self.past_block.filter(|_| child.position == LayoutPosition::Absolute)
        else {
            return (placed, (block, clip));
        };
        self.unscrolled.insert(child.id);
        (translated_box(placed, past), (translated_box(block, past), clip))
    }

    /// Where each child of `node` sits before scrolling, from the mirrored runtime layout, and
    /// the extent they span. A stacked column reads its children's layouts from its stack.
    fn plan_children(
        &self,
        node: &LayoutNode,
        node_box: NodeBox,
        content: NodeBox,
    ) -> Result<ChildPlans, LayoutError> {
        let mut plans = ChildPlans {
            boxes: vec![None; node.children.len()],
            bounds: ScrollBounds::new(content.width, content.height),
            lines: LinePlans::default(),
            marker: None,
            stacked: None,
            row_error: RowError::None,
            column_shifts: Vec::new(),
            row_shifts: Vec::new(),
        };
        if self.around.hidden {
            return Ok(plans);
        }
        let origin = self.tree.origin(node.id)?;
        if let Some(view) =
            self.tree.stack_view(node.id).filter(|view| view.layouts.len() == node.children.len())
        {
            let frame = self.tree.layout_by_id(node.id)?;
            for (index, (child, layout)) in node.children.iter().zip(view.layouts).enumerate() {
                let solved = LayoutTree::box_of(layout, origin, Some(frame));
                plans.plan(index, child, solved, node_box, content, self.past_block.is_none());
            }
            let whole = origin.x.fract() == 0.0 && origin.y.fract() == 0.0;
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
            plans.plan(index, child, solved, node_box, content, self.past_block.is_none());
        }
        Ok(plans)
    }

    /// Offset a sticky box so it stays within its insets of the nearest scrollport without
    /// leaving `block`, the containing block it may travel in (CSS sticky positioning; margins
    /// do not enter the clamp). Without an enclosing scroll container the box stays in flow.
    fn stick(&self, child: &LayoutNode, placed: NodeBox, block: NodeBox) -> NodeBox {
        let Some(port) = self.scrollports.last().copied() else { return placed };
        let insets = child.inset;
        NodeBox {
            x: stick_axis(
                (placed.x, placed.width),
                (port.x, port.width),
                (block.x, block.width),
                (insets.left, insets.right),
            ),
            y: stick_axis(
                (placed.y, placed.height),
                (port.y, port.height),
                (block.y, block.height),
                (insets.top, insets.bottom),
            ),
            ..placed
        }
    }

    pub(crate) fn place_fallback_root(
        &mut self,
        child: &LayoutNode,
        owner_id: u64,
        content: NodeBox,
        clip: Option<LayoutRect>,
    ) -> Result<(), LayoutError> {
        let width = u32::try_from(content.width).map_err(|_| LayoutError::overflow())?;
        let height = u32::try_from(content.height).map_err(|_| LayoutError::overflow())?;
        let visits = self.tree.compute_filling(child.id, width, height, self.measurement_cache)?;
        self.measurement_visits = self.measurement_visits.saturating_add(visits);
        self.place_or_reuse(
            child,
            content,
            NodePlacement {
                owner_id: Some(owner_id),
                inherited_clip: clip,
                containing_block: None,
            },
        )
    }

    fn scroll_geometry(
        &self,
        node: &LayoutNode,
        plans: &[Option<NodeBox>],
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
        let scroll = self.kept_scroll(node);
        let mut geometry =
            bounds.geometry(scroll, content.width, content.height, scroll_axes(node))?;
        // An axis the host has just scrolled stands where it was told to.
        let named =
            self.scroll_intents.get(&(node.id, node.generation)).copied().unwrap_or_default();
        if reversed.columns && !named.columns && self.rests_at_main_start(node, LayoutAxis::Row) {
            geometry.offset.columns = geometry.extent.width.saturating_sub(geometry.viewport.width);
        }
        if named.rows {
            return Ok(geometry);
        }
        if reversed.rows && self.rests_at_main_start(node, LayoutAxis::Column) {
            geometry.offset.rows = geometry.extent.height.saturating_sub(geometry.viewport.height);
            return Ok(geometry);
        }
        self.keep_in_place(node, &mut geometry);
        // Keep the previous visible child row fixed unless the prior layout was at its end.
        let Some(anchor) = self.previous_scroll_anchor(node) else { return Ok(geometry) };
        let max_rows = geometry.extent.height.saturating_sub(geometry.viewport.height);
        let ScrollAnchor::Child(anchor) = anchor else {
            if node.follow_end {
                geometry.offset.rows = max_rows;
            }
            return Ok(geometry);
        };
        if anchor.owner_id != node.id || anchor.owner_generation != node.generation {
            return Ok(geometry);
        }
        let Some(index) = node.children.iter().position(|child| {
            child.id == anchor.child_id
                && child.generation == anchor.child_generation
                && child.is_in_flow()
        }) else {
            return Ok(geometry);
        };
        let Some(child_box) = plans.get(index).copied().flatten() else { return Ok(geometry) };
        if child_box.height == 0 {
            return Ok(geometry);
        }
        let child_top = child_box.y - geometry.leading_y - content.y;
        let child_height = u32::try_from(child_box.height).map_err(|_| LayoutError::overflow())?;
        // A shrunken child cannot retain a row it no longer contains.
        let intra_row = anchor.intra_child_row.min(child_height.saturating_sub(1));
        let rows = child_top + i64::from(intra_row) - i64::from(anchor.viewport_row);
        geometry.offset.rows = u32::try_from(rows.clamp(0, i64::from(max_rows)))
            .map_err(|_| LayoutError::overflow())?;
        Ok(geometry)
    }

    /// Whether a reversed container opens now or still shows its main start, the far edge.
    fn rests_at_main_start(&self, node: &LayoutNode, axis: LayoutAxis) -> bool {
        let along = |scroll: LayoutScroll| match axis {
            LayoutAxis::Row => scroll.columns,
            LayoutAxis::Column => scroll.rows,
        };
        let shown = self.stood.and_then(|stood| {
            let prior = stood.places.node(&stood.request.root, (node.id, node.generation))?;
            let asked = self.units.scroll_from(stood.request.units, prior.scroll);
            Some((prior, asked, previous_placement(stood, prior)?))
        });
        let Some((prior, asked, owner)) = shown else { return along(node.scroll) == 0 };
        // The other direction starts at the other edge.
        if axis == LayoutAxis::Row && prior.rtl != node.rtl {
            return along(owner.scroll_offset) == 0;
        }
        let (extent, port) = match axis {
            LayoutAxis::Row => (owner.scroll_extent.width, owner.content_rect.width),
            LayoutAxis::Column => (owner.scroll_extent.height, owner.content_rect.height),
        };
        along(asked) == along(node.scroll)
            && along(owner.scroll_offset) >= extent.saturating_sub(port)
    }

    /// The scroll offset `node` asks for. A host is told offsets in cells; one that gives back
    /// what it was told keeps the exact offset that stood for.
    fn kept_scroll(&self, node: &LayoutNode) -> LayoutScroll {
        if self.units.is_cell() {
            return node.scroll;
        }
        let shown = self
            .stood
            .and_then(|stood| Some((stood.request.units, previous_placement(stood, node)?)));
        let Some((units, owner)) = shown else { return node.scroll };
        let exact = self.units.scroll_from(units, owner.scroll_offset);
        let named =
            self.scroll_intents.get(&(node.id, node.generation)).copied().unwrap_or_default();
        let (told_columns, told_rows) = {
            let told = units.scroll_cells(owner.scroll_offset);
            (told.columns * self.units.columns, told.rows * self.units.rows)
        };
        LayoutScroll {
            columns: if !named.columns && node.scroll.columns == told_columns {
                exact.columns
            } else {
                node.scroll.columns
            },
            rows: if !named.rows && node.scroll.rows == told_rows {
                exact.rows
            } else {
                node.scroll.rows
            },
        }
    }

    /// What held its child in place has a container elsewhere than its host asked. That ask is no
    /// new one: the container stays there, however often it is solved.
    fn keep_in_place(&self, node: &LayoutNode, geometry: &mut ScrollGeometry) {
        let Some(previous) = self.stood else { return };
        let units = previous.request.units;
        let key = (node.id, node.generation);
        let Some(prior) = previous.places.node(&previous.request.root, key) else { return };
        let moved = self.units.scroll_from(units, prior.scroll).rows != node.scroll.rows
            && self.kept_scroll(node).rows == node.scroll.rows;
        let Some(owner) = previous_placement(previous, prior) else { return };
        if moved || !scroll_axes(node).rows || !owner.scroll_axes.rows {
            return;
        }
        let old_end = owner.scroll_extent.height.saturating_sub(owner.content_rect.height);
        if owner.scroll_offset.rows != prior.scroll.rows.min(old_end) {
            let most = geometry.extent.height.saturating_sub(geometry.viewport.height);
            geometry.offset.rows = self.units.rows_from(units, owner.scroll_offset.rows).min(most);
        }
    }

    fn previous_scroll_anchor(&self, node: &LayoutNode) -> Option<ScrollAnchor> {
        let previous = self.stood?;
        let units = previous.request.units;
        let previous_node =
            previous.places.node(&previous.request.root, (node.id, node.generation))?;
        let moved = self.units.scroll_from(units, previous_node.scroll).rows != node.scroll.rows
            && self.kept_scroll(node).rows == node.scroll.rows;
        if moved || !scroll_axes(node).rows {
            return None;
        }
        let previous_owner = previous_placement(previous, previous_node)?;
        if !previous_owner.scroll_axes.rows {
            return None;
        }
        let old_end =
            previous_owner.scroll_extent.height.saturating_sub(previous_owner.content_rect.height);
        // Only a container that follows its end keeps to it; elsewhere a viewport that content
        // shrank down to the end still holds the child it showed. One told to follow just now
        // stood at an end that was not the one to follow: that of a list still being mounted.
        if node.follow_end
            && previous_node.follow_end
            && previous_owner.scroll_offset.rows >= old_end
        {
            return Some(ScrollAnchor::End);
        }
        // CSS scroll anchoring is suppressed at the scroll origin: content that grows above the
        // first visible child leaves a container at its start instead of pushing it down.
        if previous_owner.scroll_offset.rows == 0 || node.scroll_style.unanchored {
            return None;
        }

        previous
            .visible_scroll_anchors
            .binary_search_by_key(&(node.id, node.generation), |anchor| {
                (anchor.owner_id, anchor.owner_generation)
            })
            .ok()
            .and_then(|index| previous.visible_scroll_anchors.get(index))
            .map(|anchor| {
                ScrollAnchor::Child(LayoutVisibleChildAnchor {
                    intra_child_row: self.units.rows_from(units, anchor.intra_child_row),
                    viewport_row: self.units.rows_from(units, anchor.viewport_row),
                    ..*anchor
                })
            })
    }
}

pub(super) fn committed_scroll_anchors(
    root: &LayoutNode,
    placements: &[LayoutPlacement],
    places: &NodePlaces,
    overlays: &[super::overlay_model::LayoutOverlay],
) -> Result<Vec<LayoutVisibleChildAnchor>, LayoutError> {
    if !placements.iter().any(|placement| !placement.is_overlay && placement.scroll_axes.rows) {
        return Ok(Vec::new());
    }
    // Retained placements are in preorder, so `places` indexes them; only overlay projections
    // of retained roots replace their owner's placement.
    let retained = |id: u64| {
        placements.get(places.range(id)?.start).filter(|placement| !placement.is_overlay).copied()
    };
    let mut projected_owners = BTreeMap::new();
    for (projected, overlay) in
        placements.iter().skip(placements.len().saturating_sub(overlays.len())).zip(overlays)
    {
        if overlay.retained_root_id().is_none() {
            continue;
        }
        let owner = retained(overlay.owner_id)
            .ok_or_else(|| LayoutError::invalid("retained scroll projection owner is missing"))?;
        projected_owners.insert(
            overlay.owner_id,
            LayoutPlacement {
                id: owner.id,
                owner_id: owner.owner_id,
                is_overlay: false,
                source_order: owner.source_order,
                ..*projected
            },
        );
    }
    let placement_of = |id: u64| projected_owners.get(&id).copied().or_else(|| retained(id));
    let mut anchors = Vec::new();
    // A retained placement scrolls the axes its node's style does, so the scroll owners are
    // found among the placements instead of by a walk of the whole tree.
    for retained_owner in
        placements.iter().filter(|placement| !placement.is_overlay && placement.scroll_axes.rows)
    {
        let node = places
            .node(root, (retained_owner.id, retained_owner.generation))
            .ok_or_else(|| LayoutError::invalid("scroll anchor owner node is missing"))?;
        if scroll_axes(node).rows {
            let owner = placement_of(node.id)
                .filter(|placement| placement.generation == node.generation)
                .ok_or_else(|| LayoutError::invalid("scroll anchor owner placement is missing"))?;
            // A box squeezed to no width or height shows no row to keep, and the host refuses
            // a frame whose anchor names a hidden owner.
            if owner.visible
                && owner.scroll_axes.rows
                && let Some(anchor) = visible_child_anchor(
                    node,
                    owner.content_rect,
                    node.children.iter().filter_map(|child| {
                        // A sticky child keeps its screen row while the content moves under it, so it
                        // cannot tell how far the content moved: never anchor to it.
                        if !child.is_in_flow()
                            || child.position == LayoutPosition::Sticky
                            || child.scroll_style.unanchored
                        {
                            return None;
                        }
                        let placement = placement_of(child.id)?;
                        (placement.generation == child.generation).then_some((&**child, placement))
                    }),
                )
            {
                anchors.push(anchor);
            }
        }
    }
    // Keep prior-owner lookup logarithmic across independent scroll containers.
    anchors.sort_unstable_by_key(|anchor| (anchor.owner_id, anchor.owner_generation));
    Ok(anchors)
}

fn visible_child_anchor<'a>(
    owner: &LayoutNode,
    viewport: LayoutRect,
    children: impl Iterator<Item = (&'a LayoutNode, LayoutPlacement)>,
) -> Option<LayoutVisibleChildAnchor> {
    children
        .filter_map(|(child, placement)| {
            if !child.is_in_flow()
                || placement.id != child.id
                || placement.generation != child.generation
                || placement.owner_id != Some(owner.id)
                || placement.is_overlay
                || !placement.visible
                || placement.rect.height == 0
            {
                return None;
            }
            let screen_top = i64::from(placement.rect.y).checked_sub(i64::from(viewport.y))?;
            let visible_bottom = screen_top.checked_add(i64::from(placement.rect.height))?;
            let (priority, distance) = if screen_top <= 0 && visible_bottom > 0 {
                (0, screen_top.saturating_abs())
            } else if screen_top > 0 {
                (1, screen_top)
            } else {
                return None;
            };
            let (intra_child_row, viewport_row) = if screen_top < 0 {
                (u32::try_from(screen_top.saturating_abs()).ok()?, 0)
            } else {
                (0, u32::try_from(screen_top).ok()?)
            };
            // A child can show in the owner's padding alone, below the rows that scroll.
            if viewport_row >= viewport.height {
                return None;
            }
            Some((
                priority,
                distance,
                placement.source_order,
                LayoutVisibleChildAnchor {
                    owner_id: owner.id,
                    owner_generation: owner.generation,
                    child_id: child.id,
                    child_generation: child.generation,
                    intra_child_row,
                    viewport_row,
                },
            ))
        })
        .min_by_key(|(priority, distance, order, _)| (*priority, *distance, *order))
        .map(|(_, _, _, anchor)| anchor)
}

fn previous_placement(
    snapshot: &super::work::LayoutSnapshot,
    node: &LayoutNode,
) -> Option<LayoutPlacement> {
    let range = snapshot.places.range(node.id)?;
    let placement = snapshot.result.placements.get(range.start).copied()?;
    (placement.id == node.id && placement.generation == node.generation && !placement.is_overlay)
        .then_some(placement)
}

/// Resolve a sticky inset in cells against the scrollport extent; `None` leaves the edge free.
fn sticky_inset(inset: LayoutInset, extent: i64) -> Option<i64> {
    match inset {
        LayoutInset::Unset | LayoutInset::Auto => None,
        LayoutInset::Fixed(cells) => Some(i64::from(cells)),
        LayoutInset::Signed(cells) => Some(i64::from(cells)),
        LayoutInset::Percent(points) => {
            Some(extent * i64::from(points) / i64::from(PERCENT_BASIS_POINTS_PER_HUNDRED))
        }
    }
}

/// New start of a sticky box on one axis. Each argument is `(start, length)`; the start inset
/// pushes the box down to the port start, the end inset pulls it up to the port end, and the
/// containing block bounds both. The box never moves against its flow position.
fn stick_axis(
    (start, length): (i64, i64),
    (port_start, port_length): (i64, i64),
    (block_start, block_length): (i64, i64),
    (lead, trail): (LayoutInset, LayoutInset),
) -> i64 {
    let mut at = start;
    if let Some(lead) = sticky_inset(lead, port_length) {
        at = at.max((port_start + lead).min(block_start + block_length - length));
    }
    if let Some(trail) = sticky_inset(trail, port_length) {
        at = at.min((port_start + port_length - trail - length).max(block_start));
    }
    at
}
