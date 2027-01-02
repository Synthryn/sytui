//! Rectangle helpers and scroll bounds for the layout solver.

use std::sync::Arc;

use super::context::{Around, SolveContext};
use super::helpers::{
    clip_for_axes, overflow_axes, overflow_escapes, padding_clip_rect, scroll_axes,
    scrollbar_gutters, user_scroll_axes,
};
use super::limits::LayoutError;
use super::model::{
    LayoutNode, LayoutPosition, LayoutRect, LayoutScroll, LayoutScrollAxes, LayoutSize,
};
use super::placements::clip::Clip;
use super::placements::frames::{
    Frame, FrameKind, Port, VIEWPORT, drawn_between, narrow, number, place, unscrolled,
};
use super::placements::items::Item;
use super::style::LayoutDisplay;
use super::types::{
    Absolute, ContainingBlock, NodeBox, NodeGeometry, NodePlacement, Room, ScrollBounds,
    ScrollGeometry,
};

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
    /// line and as tall as all of them where they show past the box; the border box keeps its size.
    pub(crate) fn node_geometry(
        &self,
        node: &LayoutNode,
        node_box: NodeBox,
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
        let (line_width, lines_height) = self.lines_reach(node)?;
        let past = (line_width - content.width).max(0);
        let content = NodeBox {
            x: if node.rtl { content.x - past } else { content.x },
            width: content.width + past,
            height: content.height.max(lines_height),
            ..content
        };
        let content_rect = rect_of(content)?;
        Ok(NodeGeometry { rect, content_rect, content })
    }

    /// The columns the longest line of `node` takes, and the rows all its lines do, each on an axis
    /// where it is the text of a block or in a box that scrolls; zero for anything but text that
    /// may leave its box.
    fn lines_reach(&self, node: &LayoutNode) -> Result<(i64, i64), LayoutError> {
        let Some(text) = node.text.as_ref().filter(|_| !self.around.hidden) else {
            return Ok((0, 0));
        };
        let of_block = text.policy.inline;
        let (columns, rows) = overflow_escapes(node);
        let width = if columns && (self.scrolls.columns || of_block) {
            self.tree.line_width(node.id, node.rtl)?
        } else {
            0
        };
        let height = if rows && (self.scrolls.rows || of_block) {
            self.tree.lines_height(node.id)?
        } else {
            0
        };
        Ok((width, height))
    }

    /// A box whose only child fills its content box's rows surrounds what that child centres, so it
    /// follows the child's `paint_lift`: a `self-stretch` wrapper holds the centred line while
    /// the box with the background around it has no free row of its own.
    fn filling_child_lift(&self, node: &LayoutNode, index: usize, inside: &Room) -> i32 {
        if node.children.len() != 1 {
            return 0;
        }
        let Some(child) = self.items.get(index + 1) else { return 0 };
        // Where the flow puts it, which neither scrolling nor sticking changes.
        let down = match node.children[0].position {
            _ if node.children[0].is_viewport_rooted() => return 0,
            LayoutPosition::Absolute => {
                unscrolled(&self.frames, child.frame).1 - unscrolled(&self.frames, inside.frame).1
            }
            _ => 0,
        };
        let content = inside.content;
        if (i64::from(child.rect.y) + down, i64::from(child.rect.height))
            == (content.y, content.height)
        {
            child.paint_lift
        } else {
            0
        }
    }

    /// The frame for the box about to be placed in `frame` under `clip`: one of its own when it
    /// can be drawn elsewhere, which its clip does not follow.
    pub(crate) fn open_drawn(
        &mut self,
        node: &LayoutNode,
        (frame, clip): (u32, Clip),
    ) -> Result<(u32, Clip), LayoutError> {
        if !node.translated {
            return Ok((frame, clip));
        }
        self.open((frame, clip), FrameKind::Drawn)
    }

    /// The frame for the box about to be placed in `frame` under `clip` that is out of the flow of
    /// `inside`: it is drawn wherever what stands there is.
    pub(crate) fn escape(
        &mut self,
        inside: u32,
        (frame, clip): (u32, Clip),
    ) -> Result<(u32, Clip), LayoutError> {
        if !drawn_between(&self.frames, inside, frame) {
            return Ok((frame, clip));
        }
        self.open((frame, clip), FrameKind::Escaped { from: inside })
    }

    fn open(
        &mut self,
        (parent, clip): (u32, Clip),
        kind: FrameKind,
    ) -> Result<(u32, Clip), LayoutError> {
        let index = number(self.frames.len())?;
        let opener = number(self.items.len())?;
        self.frames.push(Frame { parent, opener, shift: (0, 0), clip, kind });
        Ok((index, if clip.is_nothing() { Clip::NOTHING } else { Clip::EVERYWHERE }))
    }

    /// The inside of the box at `index`, whose `outside` is what its children would be in if it
    /// did not scroll; a scroll container opens a frame for them.
    fn open_room(
        &mut self,
        index: u32,
        outside: &Room,
        scrolls: bool,
    ) -> Result<Room, LayoutError> {
        if !scrolls {
            return Ok(*outside);
        }
        let frame = number(self.frames.len())?;
        let content = outside.content;
        self.frames.push(Frame {
            parent: outside.frame,
            opener: index,
            shift: (0, 0),
            clip: outside.clip,
            kind: FrameKind::Port(Port::default()),
        });
        Ok(Room {
            frame,
            // Nothing clips its content before the frame does; where nothing shows, nothing does.
            clip: if self.around.hidden { Clip::NOTHING } else { Clip::EVERYWHERE },
            node_box: outside.node_box.moved((-content.x, -content.y)),
            content: NodeBox { x: 0, y: 0, ..content },
        })
    }

    /// Put the content of the scroll container with the frame `frame` where `geometry` has it.
    pub(crate) fn settle_port(
        &mut self,
        frame: u32,
        content: NodeBox,
        geometry: &ScrollGeometry,
    ) -> Result<(), LayoutError> {
        let port = Port {
            origin: narrow((content.x, content.y))?,
            leading: narrow((geometry.leading_x, geometry.leading_y))?,
            offset: geometry.offset,
            extent: geometry.extent,
            size: geometry.viewport,
        };
        let shift = port.shift()?;
        if let Some(frame) = self.frames.get_mut(place(frame)) {
            (frame.shift, frame.kind) = (shift, FrameKind::Port(port));
        }
        Ok(())
    }

    fn note_fraction(&mut self, node: &LayoutNode) {
        let id = node.id;
        if self.fragments.contains(id) {
            Arc::make_mut(&mut self.fragments).remove(id);
        }
        let fraction = self.fraction_of(node);
        if self.fractions.get(id).copied() != fraction {
            let fractions = Arc::make_mut(&mut self.fractions);
            match fraction {
                Some(fraction) => fractions.insert(id, fraction),
                None => fractions.remove(id),
            }
        }
    }

    /// Append `item`, sharing the box the previous solve had there when it is the same.
    pub(crate) fn push_item(&mut self, item: Item) {
        match self.previous {
            Some(previous) => self.items.push_shared(item, previous.result.placements.items()),
            None => self.items.push(item),
        }
    }

    pub(crate) fn place_node(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<(), LayoutError> {
        self.work.visited_nodes = self.work.visited_nodes.saturating_add(1);
        self.work.solved_nodes = self.work.solved_nodes.saturating_add(1);
        let NodePlacement { owner_id, frame, clip, block } = placement;
        let geometry = self.node_geometry(node, node_box)?;
        let at = self.items.len();
        let index = number(at)?;
        self.note_fraction(node);
        if let Some(block) = block.filter(|_| node.position == LayoutPosition::Absolute) {
            self.apart.absolute.push(Absolute { index, block });
        }
        let (frame, clip) = self.open_drawn(node, (frame, clip))?;
        let item = Item {
            owner_id,
            frame,
            clip,
            scroll_axes: scroll_axes(node),
            user_scroll_axes: user_scroll_axes(node),
            cell_fallback: node.cell_fallback,
            scrolls: self.scrolls,
            ..Item::of(node, geometry.rect, geometry.content_rect)
        };
        // What its children decide is taken to be as it was until they are placed.
        let before = self.previous.and_then(|held| held.result.placements.items().get(at));
        self.push_item(before.map_or(item, |before| Item {
            scroll_extent: before.scroll_extent,
            paint_lift: before.paint_lift,
            port: before.port,
            ..item
        }));
        let reroomed = self.rerooms(node, &geometry, self.fraction_of(node));
        let around = self.around;
        self.around = Around {
            // What has no containing block is laid out in the viewport, whatever it is in.
            hidden: node.display == LayoutDisplay::None || around.hidden && block.is_some(),
            reframed: self.reframes(node, owner_id),
            reroomed,
            origin: None,
        };
        let axes = scroll_axes(node);
        let outside = Room {
            frame,
            clip: clip_for_axes(
                if self.around.hidden { Clip::NOTHING } else { clip },
                padding_clip_rect(geometry.content_rect, node),
                overflow_axes(node),
                scrollbar_gutters(node) != (0, 0),
            ),
            node_box,
            content: geometry.content,
        };
        let is_port = axes.columns || axes.rows;
        let inside = self.open_room(index, &outside, is_port)?;
        let block = block
            .filter(|_| node.position == LayoutPosition::Static && !self.around.hidden)
            .unwrap_or(ContainingBlock {
                owner: index,
                frame: inside.frame,
                content: inside.content,
                clip: inside.clip,
            });
        let scrolls = self.scrolls;
        if is_port {
            self.scrolls = axes;
        }
        let (extent, mut paint_lift) = self.place_children(node, &outside, &inside, block)?;
        self.around = around;
        self.scrolls = scrolls;
        if paint_lift == 0 {
            paint_lift = self.filling_child_lift(node, at, &inside);
        }
        // A dialog stays on whole rows: half a row off the middle of the screen does not show.
        if node.overlay && node.children.iter().any(|child| child.text.is_none()) {
            paint_lift = 0;
        }
        let scroll_extent = extent.projected_extent(geometry.content_rect)?;
        let decided = (scroll_extent, paint_lift, if is_port { inside.frame } else { VIEWPORT });
        let differs = |item: &Item| (item.scroll_extent, item.paint_lift, item.port) != decided;
        if self.items.get(at).is_none_or(differs) {
            let item = self
                .items
                .get_mut(at)
                .ok_or_else(|| LayoutError::invalid("layout placement disappeared during solve"))?;
            (item.scroll_extent, item.paint_lift, item.port) = decided;
        }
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
