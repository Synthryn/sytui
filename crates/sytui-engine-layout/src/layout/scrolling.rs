//! Where a scroll container stands: what its host asks for, what it is kept at, and the solve of
//! a request in which nothing but that changed.

use std::sync::Arc;

use super::adapter::ScrollIntents;
use super::limits::LayoutError;
use super::model::{
    LayoutAxis, LayoutNode, LayoutResult, LayoutScroll, LayoutScrollAxes, LayoutViewport,
    LayoutVisibleChildAnchor,
};
use super::overlay::Overlays;
use super::overlay_model::{LayoutOverlay, LayoutOverlayGeometry};
use super::placements::frames::{FrameKind, Port, VIEWPORT, place, port_of, push_sticky};
use super::placements::items::Item;
use super::types::{NodeBox, ScrollGeometry};
use super::units::LayoutUnits;
use super::work::{LayoutCache, LayoutSnapshot};
use crate::layout::helpers::scroll_axes;

/// How the containers of a request stood in the last solve, which decides where they stand now.
#[derive(Clone, Copy)]
pub(crate) struct Standing<'a> {
    pub(crate) units: LayoutUnits,
    /// The last solve, maybe in other units.
    pub(crate) stood: Option<&'a LayoutSnapshot>,
    /// The axes the host has just scrolled.
    pub(crate) intents: &'a ScrollIntents,
}

#[derive(Clone, Copy)]
enum ScrollAnchor {
    End,
    Child(LayoutVisibleChildAnchor),
}

/// A scroll container as it was solved.
struct Stood<'a> {
    node: &'a LayoutNode,
    item: &'a Item,
    port: Port,
}

/// The box of `node` in `snapshot` and how it scrolled.
fn stood_in<'a>(snapshot: &'a LayoutSnapshot, node: &LayoutNode) -> Option<(&'a Item, Port)> {
    let placements = &snapshot.result.placements;
    let item = placements.items().get(snapshot.places.range(node.id)?.start)?;
    if item.id != node.id || item.generation != node.generation {
        return None;
    }
    let port = port_of(placements.frames(), item.port);
    Some((item, port.copied().unwrap_or_default()))
}

impl<'a> Standing<'a> {
    fn stood(&self, node: &LayoutNode) -> Option<(LayoutUnits, Stood<'a>)> {
        let snapshot = self.stood?;
        let key = (node.id, node.generation);
        let prior = snapshot.places.node(&snapshot.request.root, key)?;
        let (item, port) = stood_in(snapshot, prior)?;
        Some((snapshot.request.units, Stood { node: prior, item, port }))
    }

    fn named(&self, node: &LayoutNode) -> LayoutScrollAxes {
        self.intents.get(&(node.id, node.generation)).copied().unwrap_or_default()
    }

    /// The scroll offset `node` asks for with `asked`. A host is told offsets in cells; one that
    /// gives back what it was told keeps the exact offset that stood for.
    pub(crate) fn kept_scroll(&self, node: &LayoutNode, asked: LayoutScroll) -> LayoutScroll {
        if self.units.is_cell() {
            return asked;
        }
        let shown =
            self.stood.and_then(|stood| Some((stood.request.units, stood_in(stood, node)?)));
        let Some((units, (_, port))) = shown else { return asked };
        let exact = self.units.scroll_from(units, port.offset);
        let named = self.named(node);
        let told = units.scroll_cells(port.offset);
        let told = (told.columns * self.units.columns, told.rows * self.units.rows);
        let kept = |named: bool, asked: u32, told: u32, exact: u32| {
            if !named && asked == told { exact } else { asked }
        };
        LayoutScroll {
            columns: kept(named.columns, asked.columns, told.0, exact.columns),
            rows: kept(named.rows, asked.rows, told.1, exact.rows),
        }
    }

    /// Where `node` stands over the content of `geometry`, which has it at the offset it is kept
    /// at for `asked`. `child` gives the box of a child in flow, from the content's top left corner.
    pub(crate) fn settled(
        &self,
        node: &LayoutNode,
        asked: LayoutScroll,
        geometry: &ScrollGeometry,
        child: impl FnOnce(u64, u64) -> Option<NodeBox>,
    ) -> Result<LayoutScroll, LayoutError> {
        let mut offset = geometry.offset;
        let reversed = super::helpers::reversed_axes(node);
        // An axis the host has just scrolled stands where it was told to.
        let named = self.named(node);
        if reversed.columns
            && !named.columns
            && self.rests_at_main_start(node, asked, LayoutAxis::Row)
        {
            offset.columns = geometry.extent.width.saturating_sub(geometry.viewport.width);
        }
        if named.rows {
            return Ok(offset);
        }
        let max_rows = geometry.extent.height.saturating_sub(geometry.viewport.height);
        if reversed.rows && self.rests_at_main_start(node, asked, LayoutAxis::Column) {
            return Ok(LayoutScroll { rows: max_rows, ..offset });
        }
        let Some((units, stood)) = self.left_alone(node, asked) else { return Ok(offset) };
        // What held its child in place has a container elsewhere than its host asked. That ask is
        // no new one: the container stays there, however often it is solved.
        let old_end =
            stood.item.scroll_extent.height.saturating_sub(stood.item.content_rect.height);
        let stood_at = stood.port.offset.rows;
        if stood_at != stood.node.scroll.rows.min(old_end) {
            offset.rows = self.units.rows_from(units, stood_at).min(max_rows);
        }
        // Keep the previous visible child row fixed unless the prior layout was at its end.
        let anchor = match self.previous_scroll_anchor(node, units, &stood) {
            None => return Ok(offset),
            Some(ScrollAnchor::End) => {
                let rows = if node.follow_end { max_rows } else { offset.rows };
                return Ok(LayoutScroll { rows, ..offset });
            }
            Some(ScrollAnchor::Child(anchor)) => anchor,
        };
        let held = child(anchor.child_id, anchor.child_generation).filter(|held| held.height > 0);
        let Some(held) = held else { return Ok(offset) };
        let height = u32::try_from(held.height).map_err(|_| LayoutError::overflow())?;
        // A shrunken child cannot retain a row it no longer contains.
        let intra_row = anchor.intra_child_row.min(height.saturating_sub(1));
        let rows =
            held.y - geometry.leading_y + i64::from(intra_row) - i64::from(anchor.viewport_row);
        let rows = u32::try_from(rows.clamp(0, i64::from(max_rows)))
            .map_err(|_| LayoutError::overflow())?;
        Ok(LayoutScroll { rows, ..offset })
    }

    /// Whether a reversed container opens now or still shows its main start, the far edge.
    fn rests_at_main_start(
        &self,
        node: &LayoutNode,
        asked: LayoutScroll,
        axis: LayoutAxis,
    ) -> bool {
        let along = |scroll: LayoutScroll| match axis {
            LayoutAxis::Row => scroll.columns,
            LayoutAxis::Column => scroll.rows,
        };
        let Some((units, stood)) = self.stood(node) else { return along(asked) == 0 };
        // The other direction starts at the other edge.
        if axis == LayoutAxis::Row && stood.node.rtl != node.rtl {
            return along(stood.port.offset) == 0;
        }
        let (extent, port) = match axis {
            LayoutAxis::Row => (stood.item.scroll_extent.width, stood.item.content_rect.width),
            LayoutAxis::Column => (stood.item.scroll_extent.height, stood.item.content_rect.height),
        };
        along(self.units.scroll_from(units, stood.node.scroll)) == along(asked)
            && along(stood.port.offset) >= extent.saturating_sub(port)
    }

    /// How `node` stood, if it scrolls by rows as before and its host asks for the same row.
    fn left_alone(
        &self,
        node: &LayoutNode,
        asked: LayoutScroll,
    ) -> Option<(LayoutUnits, Stood<'a>)> {
        let (units, stood) = self.stood(node)?;
        let moved = self.units.scroll_from(units, stood.node.scroll).rows != asked.rows
            && self.kept_scroll(node, asked).rows == asked.rows;
        (!moved && scroll_axes(node).rows && stood.item.scroll_axes.rows).then_some((units, stood))
    }

    fn previous_scroll_anchor(
        &self,
        node: &LayoutNode,
        units: LayoutUnits,
        stood: &Stood<'a>,
    ) -> Option<ScrollAnchor> {
        let old_end =
            stood.item.scroll_extent.height.saturating_sub(stood.item.content_rect.height);
        // Only a container that follows its end keeps to it; elsewhere a viewport that content
        // shrank down to the end still holds the child it showed. One told to follow just now
        // stood at an end that was not the one to follow: that of a list still being mounted.
        if node.follow_end && stood.node.follow_end && stood.port.offset.rows >= old_end {
            return Some(ScrollAnchor::End);
        }
        // CSS scroll anchoring is suppressed at the scroll origin: content that grows above the
        // first visible child leaves a container at its start instead of pushing it down.
        if stood.port.offset.rows == 0 || node.scroll_style.unanchored {
            return None;
        }
        let placements = &self.stood?.result.placements;
        let anchors = placements.exact().map_or(placements, |(_, exact)| exact).scroll_anchors();
        let at = anchors
            .binary_search_by_key(&(node.id, node.generation), |anchor| {
                (anchor.owner_id, anchor.owner_generation)
            })
            .ok()?;
        Some(ScrollAnchor::Child(LayoutVisibleChildAnchor {
            intra_child_row: self.units.rows_from(units, anchors[at].intra_child_row),
            viewport_row: self.units.rows_from(units, anchors[at].viewport_row),
            ..anchors[at]
        }))
    }
}

/// A scroll container and where its host wants it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LayoutScrollAsk {
    /// The node of the container.
    pub node_id: u64,
    /// The generation of that node.
    pub generation: u64,
    /// The offset its style now has, in units.
    pub scroll: LayoutScroll,
    /// The axes the host scrolled just now.
    pub named: LayoutScrollAxes,
}

/// What a scroll makes of its container.
enum Settled {
    /// The node has no content that scrolls.
    Nothing,
    /// The number of its frame, and that frame's port.
    Port(u32, Port),
}

impl LayoutSnapshot {
    /// Whether boxes of this layout have places that follow a scroll container without standing
    /// in its frame.
    fn places_boxes_by_scrolls(&self) -> bool {
        self.apart.rooted.iter().any(|held| held.follows_scroll)
            || self.request.overlays.iter().any(|overlay| {
                matches!(
                    overlay.geometry,
                    LayoutOverlayGeometry::Rectangle { clip_to_owner: true, .. }
                )
            })
    }

    /// Where `ask` puts its container; `None` when it takes a solve.
    fn settle(&self, ask: &LayoutScrollAsk, intents: &ScrollIntents) -> Option<Settled> {
        let placements = &self.result.placements;
        let node = self.places.node(&self.request.root, (ask.node_id, ask.generation))?;
        let (item, port) = stood_in(self, node)?;
        // The ellipsis after the last line a box shows is kept with the box.
        if placements.all_fragments().contains_key(&node.id) {
            return None;
        }
        if item.port == VIEWPORT {
            return Some(Settled::Nothing);
        }
        let standing = Standing { units: self.request.units, stood: Some(self), intents };
        let axes = scroll_axes(node);
        let asked = standing.kept_scroll(node, ask.scroll);
        let most = |extent: u32, shown: u32| extent.saturating_sub(shown);
        let geometry = ScrollGeometry {
            viewport: port.size,
            extent: port.extent,
            offset: LayoutScroll {
                columns: if axes.columns {
                    asked.columns.min(most(port.extent.width, port.size.width))
                } else {
                    0
                },
                rows: if axes.rows {
                    asked.rows.min(most(port.extent.height, port.size.height))
                } else {
                    0
                },
            },
            leading_x: port.leading.0.into(),
            leading_y: port.leading.1.into(),
        };
        let offset = standing
            .settled(node, ask.scroll, &geometry, |id, _| {
                let child = placements.items().get(self.places.range(id)?.start)?;
                Some(NodeBox {
                    x: child.rect.x.into(),
                    y: child.rect.y.into(),
                    width: child.rect.width.into(),
                    height: child.rect.height.into(),
                })
            })
            .ok()?;
        Some(Settled::Port(item.port, Port { offset, ..port }))
    }
}

impl LayoutCache {
    /// Put scroll containers of the retained result where `asks` have them, which changes frames
    /// and no box. `None`, with nothing changed, when that takes a solve: the result is another
    /// one's, or the place of a box follows a container it does not stand in.
    ///
    /// # Errors
    ///
    /// Returns an error when a moved box leaves the range of coordinates.
    pub fn scroll(
        &mut self,
        (viewport, units, overlays): (LayoutViewport, LayoutUnits, &[LayoutOverlay]),
        asks: &[LayoutScrollAsk],
    ) -> Result<Option<LayoutResult>, LayoutError> {
        let Some(snapshot) = self.snapshot.as_mut().filter(|snapshot| {
            snapshot.request.viewport == viewport
                && snapshot.request.units == units
                && snapshot.request.overlays == overlays
                && !self.shifts_changed
                && !snapshot.places_boxes_by_scrolls()
        }) else {
            return Ok(None);
        };
        let mut intents = ScrollIntents::new();
        for ask in asks {
            intents.insert((ask.node_id, ask.generation), ask.named);
        }
        let mut settled = Vec::with_capacity(asks.len());
        for ask in asks {
            match snapshot.settle(ask, &intents) {
                Some(Settled::Port(number, port)) => settled.push((number, port)),
                Some(Settled::Nothing) => {}
                None => return Ok(None),
            }
        }
        let held = Arc::clone(snapshot.result.placements.frames());
        let mut frames = (*held).clone();
        for (number, port) in settled {
            let kind = FrameKind::Port(port);
            if frames.get(place(number)).is_some_and(|frame| frame.kind != kind)
                && let Some(frame) = frames.get_mut(place(number))
            {
                (frame.shift, frame.kind) = (port.shift()?, kind);
            }
        }
        let scrolled = !frames.shares_blocks_with(&held);
        if scrolled {
            push_sticky(&mut frames)?;
            let overlays = Overlays {
                request: &snapshot.request,
                places: &snapshot.places,
                shifts: &self.shifts,
            };
            overlays.follow(snapshot.result.placements.items(), &mut frames)?;
        }
        for ask in asks {
            let key = (ask.node_id, ask.generation);
            if let Some(node) = snapshot.places.node_mut(&mut snapshot.request.root, key) {
                node.scroll = ask.scroll;
            }
        }
        if scrolled {
            let placements = snapshot.result.placements.with_frames(Arc::new(frames));
            snapshot.result.placements = placements;
        }
        self.stats.solves = self.stats.solves.saturating_add(1);
        self.stats.partial_solves = self.stats.partial_solves.saturating_add(1);
        self.stats.visited_nodes = self.stats.visited_nodes.saturating_add(asks.len());
        Ok(Some(snapshot.result.clone()))
    }
}
