//! Rectangle helpers and scroll bounds for the layout solver.

use std::sync::Arc;

use super::context::{Around, SolveContext};
use super::helpers::{
    clip_for_axes, intersect, is_visible, overflow_axes, overflow_escapes, padding_clip_rect,
    scroll_axes, scrollbar_gutters, shown_rect, user_scroll_axes,
};
use super::limits::LayoutError;
use super::model::{
    LayoutNode, LayoutPlacement, LayoutPosition, LayoutRect, LayoutScroll, LayoutScrollAxes,
    LayoutSize,
};
use super::style::LayoutDisplay;
use super::types::{NodeBox, NodeGeometry, NodePlacement, ScrollBounds, ScrollGeometry};

pub(crate) fn rect_of(node_box: NodeBox) -> Result<LayoutRect, LayoutError> {
    if node_box.width < 0 || node_box.height < 0 {
        return Err(LayoutError::invalid("layout coordinates and dimensions must be non-negative"));
    }
    Ok(LayoutRect {
        x: i32::try_from(node_box.x).map_err(|_| LayoutError::overflow())?,
        y: i32::try_from(node_box.y).map_err(|_| LayoutError::overflow())?,
        width: u32::try_from(node_box.width).map_err(|_| LayoutError::overflow())?,
        height: u32::try_from(node_box.height).map_err(|_| LayoutError::overflow())?,
    })
}

impl SolveContext<'_, '_> {
    /// The boxes of `node`, placed at `node_box`. The content box of text is as wide as its longest
    /// line where that shows past the box; the border box keeps its size.
    pub(crate) fn node_geometry(
        &self,
        node: &LayoutNode,
        node_box: NodeBox,
        inherited_clip: Option<LayoutRect>,
    ) -> Result<NodeGeometry, LayoutError> {
        let rect = rect_of(node_box)?;
        let (scrollbar_columns, scrollbar_rows) = scrollbar_gutters(node);
        let horizontal = i64::from(node.border.left)
            + i64::from(node.padding.left)
            + i64::from(node.border.right)
            + i64::from(node.padding.right)
            + i64::from(scrollbar_columns);
        let vertical = i64::from(node.border.top)
            + i64::from(node.padding.top)
            + i64::from(node.border.bottom)
            + i64::from(node.padding.bottom)
            + i64::from(scrollbar_rows);
        // The scrollbar stands at the end of the inline axis.
        let gutter_left = if node.rtl { i64::from(scrollbar_columns) } else { 0 };
        let content = NodeBox {
            x: node_box.x
                + i64::from(node.border.left)
                + i64::from(node.padding.left)
                + gutter_left,
            y: node_box.y + i64::from(node.border.top) + i64::from(node.padding.top),
            width: (node_box.width - horizontal).max(0),
            height: (node_box.height - vertical).max(0),
        };
        let past = (self.line_width(node)? - content.width).max(0);
        let content = NodeBox {
            x: if node.rtl { content.x - past } else { content.x },
            width: content.width + past,
            ..content
        };
        let content_rect = rect_of(content)?;
        let clipped_rect = intersect(inherited_clip, shown_rect(rect, content_rect));
        Ok(NodeGeometry { rect, content_rect, clipped_rect, content })
    }

    /// The columns the longest line of `node` takes when it is the text of a block, or is in a box
    /// that scrolls sideways; zero for anything but text that may leave its box.
    fn line_width(&self, node: &LayoutNode) -> Result<i64, LayoutError> {
        let of_block = node.text.as_ref().is_some_and(|text| text.policy.inline);
        if self.around.hidden
            || !(self.scrolls_columns || of_block)
            || node.text.is_none()
            || !overflow_escapes(node).0
        {
            return Ok(0);
        }
        self.tree.line_width(node.id, node.rtl)
    }

    /// A box whose only child fills its content box's rows surrounds what that child centres, so it
    /// follows the child's `paint_lift`: a `self-stretch` wrapper holds the centred line while
    /// the box with the background around it has no free row of its own.
    fn filling_child_lift(&self, id: u64, index: usize) -> i32 {
        let Some((placement, rest)) = self.placements.split_at(index + 1).1.split_first() else {
            return 0;
        };
        let parent = &self.placements[index];
        let sole = placement.owner_id == Some(id) && rest.iter().all(|p| p.owner_id != Some(id));
        let (child, content) = (placement.rect, parent.content_rect);
        if sole && (child.y, child.height) == (content.y, content.height) {
            placement.paint_lift
        } else {
            0
        }
    }

    /// Takes out the scrollports that do not move `node`: a box out of flow moves with its containing
    /// block.
    fn scrollports_apart(&mut self, node: &LayoutNode) -> Vec<NodeBox> {
        let moving = match node.position {
            _ if node.is_viewport_rooted() => 0,
            LayoutPosition::Absolute => self.block_ports,
            _ => self.scrollports.len(),
        };
        self.scrollports.split_off(moving)
    }

    pub(crate) fn place_node(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<(), LayoutError> {
        self.work.visited_nodes = self.work.visited_nodes.saturating_add(1);
        self.work.solved_nodes = self.work.solved_nodes.saturating_add(1);
        let NodePlacement { owner_id, inherited_clip, containing_block } = placement;
        self.inherited_clips.insert(node.id, inherited_clip);
        self.containing_blocks.insert(node.id, containing_block);
        let geometry = self.node_geometry(node, node_box, inherited_clip)?;
        let source_order = self.placements.len();
        if self.fragments.contains_key(&node.id) {
            Arc::make_mut(&mut self.fragments).remove(&node.id);
        }
        let fraction = self.fraction_of(node.id);
        if self.fractions.get(&node.id).copied() != fraction {
            let fractions = Arc::make_mut(&mut self.fractions);
            match fraction {
                Some(fraction) => fractions.insert(node.id, fraction),
                None => fractions.remove(&node.id),
            };
        }
        self.placements.push(LayoutPlacement {
            id: node.id,
            generation: node.generation,
            owner_id,
            rect: geometry.rect,
            content_rect: geometry.content_rect,
            clipped_rect: geometry.clipped_rect,
            inherited_clip,
            scroll_extent: LayoutSize::default(),
            scroll_offset: LayoutScroll::default(),
            scroll_axes: scroll_axes(node),
            user_scroll_axes: user_scroll_axes(node),
            scroll_style: node.scroll_style,
            padding: node.padding,
            visible: is_visible(geometry.clipped_rect),
            is_overlay: false,
            cell_fallback: node.cell_fallback,
            paint_lift: 0,
            column_shift: 0,
            row_shift: 0,
            z_index: 0,
            source_order,
        });
        let around = self.around;
        self.around = Around {
            // What has no containing block is laid out in the viewport, whatever it is in.
            hidden: node.display == LayoutDisplay::None
                || around.hidden && containing_block.is_some(),
            reframed: self.reframes(node),
        };
        let child_clip = clip_for_axes(
            inherited_clip.filter(|_| !self.around.hidden),
            padding_clip_rect(geometry.content_rect, node),
            overflow_axes(node),
            scrollbar_gutters(node) != (0, 0),
        );
        let absolute_containing_block =
            if node.position == LayoutPosition::Static && !self.around.hidden {
                containing_block.unwrap_or((geometry.content, child_clip))
            } else {
                (geometry.content, child_clip)
            };
        let axes = scroll_axes(node);
        let is_port = axes.columns || axes.rows;
        let past_block = self.past_block;
        if node.position != LayoutPosition::Static || containing_block.is_none() {
            self.past_block = None;
        } else if is_port {
            self.past_block = Some(past_block.unwrap_or_default());
        }
        let scrolls_columns = self.scrolls_columns;
        let (apart, block_ports) = (self.scrollports_apart(node), self.block_ports);
        if is_port {
            self.scrolls_columns = axes.columns;
            self.scrollports.push(geometry.content);
        }
        if node.position != LayoutPosition::Static || containing_block.is_none() {
            self.block_ports = self.scrollports.len();
        }
        let placed =
            self.place_children(node, node_box, &geometry, child_clip, absolute_containing_block);
        self.past_block = past_block;
        self.around = around;
        self.scrolls_columns = scrolls_columns;
        if is_port {
            self.scrollports.pop();
        }
        self.scrollports.extend(apart);
        self.block_ports = block_ports;
        let (scroll_geometry, mut paint_lift) = placed?;
        if paint_lift == 0 {
            paint_lift = self.filling_child_lift(node.id, source_order);
        }
        // A dialog stays on whole rows: half a row off the middle of the screen does not show.
        if node.overlay && node.children.iter().any(|child| child.text.is_none()) {
            paint_lift = 0;
        }
        let placement = self
            .placements
            .get_mut(source_order)
            .ok_or_else(|| LayoutError::invalid("layout placement disappeared during solve"))?;
        placement.scroll_extent = scroll_geometry.projected_extent(geometry.content_rect)?;
        placement.scroll_offset = scroll_geometry.offset;
        placement.paint_lift = paint_lift;
        Ok(())
    }
}

impl ScrollBounds {
    pub(crate) const fn new(available_width: i64, available_height: i64) -> Self {
        Self { min_x: 0, max_x: available_width, min_y: 0, max_y: available_height }
    }

    /// Include a child border box (relative to the content origin) with its margins.
    pub(crate) fn include(&mut self, child: NodeBox, margin: [i64; 4]) {
        let [top, right, bottom, left] = margin.map(|value| value.max(0));
        self.include_box(
            child.x - left,
            child.y - top,
            child.x + child.width + right,
            child.y + child.height + bottom,
        );
    }

    /// Include a border box (relative to the content origin) and what reaches past its top,
    /// right, bottom and left edge.
    pub(crate) fn include_reach(&mut self, child: NodeBox, [top, right, bottom, left]: [i64; 4]) {
        self.include_box(
            child.x - left,
            child.y - top,
            child.x + child.width + right,
            child.y + child.height + bottom,
        );
    }

    fn include_box(&mut self, left: i64, top: i64, right: i64, bottom: i64) {
        self.min_x = self.min_x.min(left);
        self.max_x = self.max_x.max(right);
        self.min_y = self.min_y.min(top);
        self.max_y = self.max_y.max(bottom);
    }

    pub(crate) fn geometry(
        self,
        requested: LayoutScroll,
        available_width: i64,
        available_height: i64,
        axes: LayoutScrollAxes,
    ) -> Result<ScrollGeometry, LayoutError> {
        let extent_width = (self.max_x - self.min_x).max(available_width);
        let extent_height = (self.max_y - self.min_y).max(available_height);
        let max_columns = extent_width - available_width;
        let max_rows = extent_height - available_height;
        let narrow = |value: i64| u32::try_from(value).map_err(|_| LayoutError::overflow());
        Ok(ScrollGeometry {
            viewport: LayoutSize {
                width: narrow(available_width)?,
                height: narrow(available_height)?,
            },
            extent: LayoutSize { width: narrow(extent_width)?, height: narrow(extent_height)? },
            offset: LayoutScroll {
                columns: if axes.columns { requested.columns.min(narrow(max_columns)?) } else { 0 },
                rows: if axes.rows { requested.rows.min(narrow(max_rows)?) } else { 0 },
            },
            // Only scrolling axes expose content before the origin.
            leading_x: if axes.columns { self.min_x } else { 0 },
            leading_y: if axes.rows { self.min_y } else { 0 },
        })
    }
}

impl ScrollGeometry {
    pub(crate) fn projected_extent(
        self,
        content_rect: LayoutRect,
    ) -> Result<LayoutSize, LayoutError> {
        let scroll_width =
            self.extent.width.checked_sub(self.viewport.width).ok_or_else(LayoutError::overflow)?;
        let scroll_height = self
            .extent
            .height
            .checked_sub(self.viewport.height)
            .ok_or_else(LayoutError::overflow)?;
        Ok(LayoutSize {
            width: content_rect
                .width
                .checked_add(scroll_width)
                .ok_or_else(LayoutError::overflow)?,
            height: content_rect
                .height
                .checked_add(scroll_height)
                .ok_or_else(LayoutError::overflow)?,
        })
    }

    pub(crate) fn new(
        available_width: i64,
        available_height: i64,
        requested: LayoutScroll,
        axes: LayoutScrollAxes,
    ) -> Result<Self, LayoutError> {
        ScrollBounds::new(available_width, available_height).geometry(
            requested,
            available_width,
            available_height,
            axes,
        )
    }
}
