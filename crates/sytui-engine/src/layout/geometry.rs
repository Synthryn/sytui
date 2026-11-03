use super::context::SolveContext;
use super::helpers::{
    clip_for_axes, intersect, is_visible, overflow_axes, scroll_axes, scrollbar_gutters,
};
use super::limits::LayoutError;
use super::model::{
    LayoutAxis, LayoutNode, LayoutPlacement, LayoutPosition, LayoutRect, LayoutScroll,
    LayoutScrollAxes, LayoutSize,
};
use super::rat::{Rat, quantize};
use super::types::{NodeBox, NodeGeometry, NodePlacement, ScrollBounds, ScrollGeometry, Track};

impl SolveContext<'_, '_> {
    pub(crate) fn node_geometry(
        node: &LayoutNode,
        node_box: NodeBox,
        inherited_clip: Option<LayoutRect>,
    ) -> Result<NodeGeometry, LayoutError> {
        let NodeBox { x, y, width, height } = node_box;
        let rect = Self::quantize_rect(x, y, width, height)?;
        let (scrollbar_columns, scrollbar_rows) = scrollbar_gutters(node);
        let horizontal = node
            .border
            .left
            .checked_add(node.padding.left)
            .and_then(|value| value.checked_add(node.border.right))
            .and_then(|value| value.checked_add(node.padding.right))
            .ok_or_else(LayoutError::overflow)?;
        let vertical = node
            .border
            .top
            .checked_add(node.padding.top)
            .and_then(|value| value.checked_add(node.border.bottom))
            .and_then(|value| value.checked_add(node.padding.bottom))
            .ok_or_else(LayoutError::overflow)?;
        let content_x =
            x.add(Rat::integer(node.border.left))?.add(Rat::integer(node.padding.left))?;
        let content_y =
            y.add(Rat::integer(node.border.top))?.add(Rat::integer(node.padding.top))?;
        let content_width =
            width.subtract(Rat::integer(horizontal))?.subtract(Rat::integer(scrollbar_columns))?;
        let content_height =
            height.subtract(Rat::integer(vertical))?.subtract(Rat::integer(scrollbar_rows))?;
        let content_width = if content_width.is_negative() { Rat::zero() } else { content_width };
        let content_height =
            if content_height.is_negative() { Rat::zero() } else { content_height };
        let content_rect =
            Self::quantize_rect(content_x, content_y, content_width, content_height)?;
        let clipped_rect = intersect(inherited_clip, rect);
        Ok(NodeGeometry {
            rect,
            content_rect,
            clipped_rect,
            content_x,
            content_y,
            content_width,
            content_height,
        })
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
        let geometry = Self::node_geometry(node, node_box, inherited_clip)?;
        let source_order = self.placements.len();
        let placement_index = source_order;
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
            visible: is_visible(geometry.clipped_rect),
            is_overlay: false,
            cell_fallback: node.cell_fallback,
            z_index: 0,
            source_order,
        });
        let axes = overflow_axes(node);
        let child_clip = clip_for_axes(
            inherited_clip,
            geometry.content_rect,
            axes,
            scrollbar_gutters(node) != (0, 0),
        );
        let own_containing_block = NodeBox {
            x: geometry.content_x,
            y: geometry.content_y,
            width: geometry.content_width,
            height: geometry.content_height,
        };
        let absolute_containing_block = if node.position == LayoutPosition::Static {
            containing_block.unwrap_or(own_containing_block)
        } else {
            own_containing_block
        };
        let scroll_geometry = self.place_children(
            node,
            geometry.content_x,
            geometry.content_y,
            geometry.content_width,
            geometry.content_height,
            child_clip,
            absolute_containing_block,
        )?;
        let placement = self
            .placements
            .get_mut(placement_index)
            .ok_or_else(|| LayoutError::invalid("layout placement disappeared during solve"))?;
        placement.scroll_extent = scroll_geometry.projected_extent(geometry.content_rect)?;
        placement.scroll_offset = scroll_geometry.offset;
        Ok(())
    }

    pub(crate) fn quantize_rect(
        x: Rat,
        y: Rat,
        width: Rat,
        height: Rat,
    ) -> Result<LayoutRect, LayoutError> {
        if width.is_negative() || height.is_negative() {
            return Err(LayoutError::invalid(
                "layout coordinates and dimensions must be non-negative",
            ));
        }
        let x_start = quantize(x)?;
        let y_start = quantize(y)?;
        let x_end = quantize(x.add(width)?)?;
        let y_end = quantize(y.add(height)?)?;
        let width = u32::try_from(x_end.checked_sub(x_start).ok_or_else(LayoutError::overflow)?)
            .map_err(|_| LayoutError::overflow())?;
        let height = u32::try_from(y_end.checked_sub(y_start).ok_or_else(LayoutError::overflow)?)
            .map_err(|_| LayoutError::overflow())?;
        Ok(LayoutRect {
            x: i32::try_from(x_start).map_err(|_| LayoutError::overflow())?,
            y: i32::try_from(y_start).map_err(|_| LayoutError::overflow())?,
            width,
            height,
        })
    }
}

impl ScrollBounds {
    pub(crate) fn new(available_width: Rat, available_height: Rat) -> Self {
        Self {
            min_x: Rat::zero(),
            max_x: available_width,
            min_y: Rat::zero(),
            max_y: available_height,
        }
    }

    pub(crate) fn include(
        &mut self,
        child_box: &NodeBox,
        origin_x: Rat,
        origin_y: Rat,
        track: &Track<'_>,
        axis: LayoutAxis,
    ) -> Result<(), LayoutError> {
        let child_left = child_box.x.subtract(origin_x)?;
        let child_top = child_box.y.subtract(origin_y)?;
        let child_right = child_left.add(child_box.width)?;
        let child_bottom = child_top.add(child_box.height)?;
        let start_x = match axis {
            LayoutAxis::Row => child_left.subtract(Rat::integer(track.main_before))?,
            LayoutAxis::Column => child_left.subtract(Rat::integer(track.cross_before))?,
        };
        let end_x = match axis {
            LayoutAxis::Row => child_right.add(Rat::integer(track.main_after))?,
            LayoutAxis::Column => child_right.add(Rat::integer(track.cross_after))?,
        };
        let start_y = match axis {
            LayoutAxis::Row => child_top.subtract(Rat::integer(track.cross_before))?,
            LayoutAxis::Column => child_top.subtract(Rat::integer(track.main_before))?,
        };
        let end_y = match axis {
            LayoutAxis::Row => child_bottom.add(Rat::integer(track.cross_after))?,
            LayoutAxis::Column => child_bottom.add(Rat::integer(track.main_after))?,
        };
        self.min_x = self.min_x.minimum(start_x);
        self.max_x = self.max_x.maximum(end_x);
        self.min_y = self.min_y.minimum(start_y);
        self.max_y = self.max_y.maximum(end_y);
        Ok(())
    }

    pub(crate) fn include_absolute(
        &mut self,
        child_box: &NodeBox,
        origin_x: Rat,
        origin_y: Rat,
    ) -> Result<(), LayoutError> {
        let left = child_box.x.subtract(origin_x)?;
        let top = child_box.y.subtract(origin_y)?;
        let right = left.add(child_box.width)?;
        let bottom = top.add(child_box.height)?;
        self.min_x = self.min_x.minimum(left);
        self.max_x = self.max_x.maximum(right);
        self.min_y = self.min_y.minimum(top);
        self.max_y = self.max_y.maximum(bottom);
        Ok(())
    }

    pub(crate) fn geometry(
        self,
        requested: LayoutScroll,
        available_width: Rat,
        available_height: Rat,
        axes: LayoutScrollAxes,
    ) -> Result<ScrollGeometry, LayoutError> {
        let min_x = quantize(self.min_x)?;
        let max_x = quantize(self.max_x)?;
        let min_y = quantize(self.min_y)?;
        let max_y = quantize(self.max_y)?;
        let viewport_width = quantize(available_width)?;
        let viewport_height = quantize(available_height)?;
        let width_span = max_x.checked_sub(min_x).ok_or_else(LayoutError::overflow)?;
        let height_span = max_y.checked_sub(min_y).ok_or_else(LayoutError::overflow)?;
        let extent_width = width_span.max(viewport_width);
        let extent_height = height_span.max(viewport_height);
        let max_columns =
            extent_width.checked_sub(viewport_width).ok_or_else(LayoutError::overflow)?;
        let max_rows =
            extent_height.checked_sub(viewport_height).ok_or_else(LayoutError::overflow)?;
        let viewport = LayoutSize {
            width: u32::try_from(viewport_width).map_err(|_| LayoutError::overflow())?,
            height: u32::try_from(viewport_height).map_err(|_| LayoutError::overflow())?,
        };
        let extent = LayoutSize {
            width: u32::try_from(extent_width).map_err(|_| LayoutError::overflow())?,
            height: u32::try_from(extent_height).map_err(|_| LayoutError::overflow())?,
        };
        Ok(ScrollGeometry {
            viewport,
            extent,
            offset: LayoutScroll {
                columns: if axes.columns {
                    requested
                        .columns
                        .min(u32::try_from(max_columns).map_err(|_| LayoutError::overflow())?)
                } else {
                    0
                },
                rows: if axes.rows {
                    requested
                        .rows
                        .min(u32::try_from(max_rows).map_err(|_| LayoutError::overflow())?)
                } else {
                    0
                },
            },
            leading_x: min_x,
            leading_y: min_y,
        })
    }
}

impl ScrollGeometry {
    pub(crate) fn projected_extent(
        self,
        content_rect: LayoutRect,
    ) -> Result<LayoutSize, LayoutError> {
        // Global edge rounding can differ by one cell from the locally quantized viewport.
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
        available_width: Rat,
        available_height: Rat,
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
