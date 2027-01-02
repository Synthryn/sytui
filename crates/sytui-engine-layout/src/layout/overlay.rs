//! Boxes laid out in the viewport, and the overlays that show some of them elsewhere.

use std::collections::{BTreeMap, BTreeSet};

use super::context::SolveContext;
use super::helpers::IdMap;
use super::limits::LayoutError;
use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutJustify, LayoutNode, LayoutRect, LayoutRequest,
};
use super::overlay_model::{LayoutOverlay, LayoutOverlayGeometry};
use super::overlay_placement::{Natural, placed_origins};
use super::paths::NodePlaces;
use super::placements::Copies;
use super::placements::clip::Clip;
use super::placements::frames::{
    Frame, FrameKind, Frames, VIEWPORT, follow_sources, follows_stick, narrow, number, of_tree,
    place, standing, unscrolled,
};
use super::placements::items::{Item, Items};
use super::style::LayoutDisplay;
use super::types::{NodeBox, NodePlacement, Rooted, Stands};
use super::work::LayoutShift;

/// Where a box out of flow would sit in its parent if it had no insets (CSS Positioned Layout,
/// static position): alone in a flex container or its grid area, below what precedes it in a block.
#[derive(Clone, Copy)]
pub(crate) struct StaticPosition<'node> {
    pub(crate) parent: &'node LayoutNode,
    pub(crate) content: NodeBox,
    /// The bottom edge of the box that precedes it in flow.
    pub(crate) below: Option<i64>,
}

impl<'a> StaticPosition<'a> {
    /// Where the flow of `parent` puts its child at `index`, given the boxes before it.
    pub(super) fn after(
        parent: &'a LayoutNode,
        index: usize,
        boxes: &[Option<NodeBox>],
        content: NodeBox,
    ) -> Self {
        let below = parent.children[..index].iter().zip(boxes).rev().find_map(|(child, at)| {
            let at = (*at).filter(|_| child.is_in_flow())?;
            Some(at.y + at.height + i64::from(child.margin.bottom))
        });
        Self { parent, content, below }
    }

    /// The position `by` cells further right and down.
    pub(super) fn moved(self, by: (i64, i64)) -> Self {
        let content =
            NodeBox { x: self.content.x + by.0, y: self.content.y + by.1, ..self.content };
        Self { content, below: self.below.map(|below| below + by.1), ..self }
    }
}

impl StaticPosition<'_> {
    fn x(self, node: &LayoutNode, width: i64) -> i64 {
        let parent = self.parent;
        let mut place = match parent.display {
            LayoutDisplay::Flex if parent.direction == LayoutAxis::Row => {
                Place::of_line(parent.justify, parent.reverse)
            }
            LayoutDisplay::Flex => Place::of(node.align_self.unwrap_or(parent.align)),
            LayoutDisplay::Grid => Place::of(node.justify_self.unwrap_or(parent.justify_items)),
            LayoutDisplay::Block | LayoutDisplay::Inline | LayoutDisplay::None => Place::Start,
        };
        if parent.rtl {
            place = place.flipped();
        }
        let sides = (i64::from(node.margin.left), i64::from(node.margin.right));
        place.start((self.content.x, self.content.width), width, sides)
    }

    fn y(self, node: &LayoutNode, height: i64) -> i64 {
        let parent = self.parent;
        let sides = (i64::from(node.margin.top), i64::from(node.margin.bottom));
        let place = match parent.display {
            LayoutDisplay::Flex if parent.direction == LayoutAxis::Column => {
                Place::of_line(parent.justify, parent.reverse)
            }
            LayoutDisplay::Flex | LayoutDisplay::Grid => {
                Place::of(node.align_self.unwrap_or(parent.align))
            }
            LayoutDisplay::Block | LayoutDisplay::Inline | LayoutDisplay::None => {
                return self.below.unwrap_or(self.content.y) + sides.0;
            }
        };
        place.start((self.content.y, self.content.height), height, sides)
    }
}

/// Where a lone item stands in its line.
#[derive(Clone, Copy)]
enum Place {
    Start,
    Center,
    End,
}

impl Place {
    const fn of(align: LayoutAlign) -> Self {
        match align {
            LayoutAlign::Center | LayoutAlign::SafeCenter => Self::Center,
            LayoutAlign::End | LayoutAlign::SafeEnd => Self::End,
            _ => Self::Start,
        }
    }

    const fn of_line(justify: LayoutJustify, reverse: bool) -> Self {
        let place = match justify {
            LayoutJustify::Center
            | LayoutJustify::SafeCenter
            | LayoutJustify::SpaceAround
            | LayoutJustify::SpaceEvenly => Self::Center,
            LayoutJustify::End | LayoutJustify::SafeEnd => Self::End,
            LayoutJustify::Stretch | LayoutJustify::Start | LayoutJustify::SpaceBetween => {
                Self::Start
            }
        };
        if reverse { place.flipped() } else { place }
    }

    const fn flipped(self) -> Self {
        match self {
            Self::Start => Self::End,
            Self::Center => Self::Center,
            Self::End => Self::Start,
        }
    }

    fn start(self, (from, room): (i64, i64), size: i64, (before, after): (i64, i64)) -> i64 {
        let free = room - size - before - after;
        from + before
            + match self {
                Self::Start => 0,
                Self::Center => free.div_euclid(2),
                Self::End => free,
            }
    }
}

impl SolveContext<'_, '_> {
    /// Place a box laid out in the viewport. `flow` says where its parent, whose children are in
    /// `frame`, would put it there.
    pub(crate) fn place_overlay_root(
        &mut self,
        node: &LayoutNode,
        owner_id: u64,
        flow: StaticPosition<'_>,
        frame: u32,
    ) -> Result<(), LayoutError> {
        let solved = self.tree.solved(node.id)?;
        let mut node_box =
            NodeBox { x: solved.x, y: solved.y, width: solved.width, height: solved.height };
        let free = |inset| matches!(inset, LayoutInset::Unset | LayoutInset::Auto);
        // An overlay root is placed by its host; a fixed box without insets on an axis stays
        // where it would have been in flow, and the scrolling around it does not move it.
        let in_column = !node.overlay && free(node.inset.left) && free(node.inset.right);
        let in_row = !node.overlay && free(node.inset.top) && free(node.inset.bottom);
        if in_column || in_row {
            let flow = flow.moved(unscrolled(&self.frames, frame));
            if in_column {
                node_box.x = flow.x(node, node_box.width);
            }
            if in_row {
                node_box.y = flow.y(node, node_box.height);
            }
        }
        let rooted = Rooted {
            index: number(self.items.len())?,
            stands: if in_column || in_row { Stands::InFlow } else { Stands::Solved },
            follows_scroll: (in_column || in_row) && follows_stick(&self.frames, frame),
        };
        let (frame, clip) = self.escape(frame, (VIEWPORT, Clip::EVERYWHERE))?;
        let spot = NodePlacement { owner_id: Some(owner_id), frame, clip, block: None };
        self.place_or_reuse(node, node_box, spot)?;
        self.apart.note_rooted(rooted);
        Ok(())
    }
}

/// A solved tree and the overlays over it.
#[derive(Clone, Copy)]
pub(crate) struct Overlays<'a> {
    pub(crate) request: &'a LayoutRequest,
    pub(crate) places: &'a NodePlaces,
    pub(crate) shifts: &'a IdMap<u64, LayoutShift>,
}

impl Overlays<'_> {
    /// Where the root of each placed overlay goes.
    fn origins(
        &self,
        items: &Items,
        frames: &Frames,
    ) -> Result<BTreeMap<u64, (i32, i32)>, LayoutError> {
        let viewport = frames.get(place(VIEWPORT)).and_then(|frame| frame.clip.rect());
        placed_origins(
            &self.request.overlays,
            |id| {
                let item = items.get(self.places.range(id)?.start)?;
                Some(Natural::of(item, &standing(frames, item.frame)))
            },
            (viewport.unwrap_or_default(), self.request.units),
            self.shifts,
        )
    }

    /// Append the boxes of the overlays to `items` and the frames these stand in to `frames`.
    pub(crate) fn project(
        &self,
        items: &mut Items,
        frames: &mut Frames,
    ) -> Result<Copies, LayoutError> {
        let mut copies = IdMap::default();
        if self.request.overlays.is_empty() {
            return Ok(Copies::new(copies));
        }
        let placed = self.origins(items, frames)?;
        let units = self.request.units;
        let mut roots = BTreeMap::new();
        let mut copied_frames = IdMap::default();
        for overlay in &self.request.overlays {
            let owner = self.places.range(overlay.owner_id).map(|range| range.start);
            let (index, owner) =
                owner.and_then(|index| Some((index, *items.get(index)?))).ok_or_else(|| {
                    LayoutError::invalid(format!(
                        "overlay owner {} does not exist",
                        overlay.owner_id
                    ))
                })?;
            let (root_id, origin) = match overlay.geometry {
                LayoutOverlayGeometry::Rectangle { rect, clip_to_owner } => {
                    let clip = if clip_to_owner {
                        natural_box(&owner).clipped(&standing(frames, owner.frame))
                    } else {
                        Clip::EVERYWHERE
                    };
                    items.push(rectangle(overlay, units.rect(rect), clip));
                    continue;
                }
                LayoutOverlayGeometry::Retained { root_id, x, y } => (root_id, units.point((x, y))),
                LayoutOverlayGeometry::Placed { root_id, .. } => {
                    let origin = placed.get(&root_id).copied();
                    let missing = || LayoutError::invalid("placed overlay root has no origin");
                    (root_id, origin.ok_or_else(missing)?)
                }
            };
            if roots.insert(root_id, origin).is_some_and(|known| known != origin) {
                return Err(LayoutError::invalid(
                    "retained overlay root has conflicting projection origins",
                ));
            }
            let root = self
                .places
                .range(root_id)
                .filter(|_| {
                    self.places.find(&self.request.root, root_id).is_some_and(|node| node.overlay)
                })
                .ok_or_else(|| {
                    LayoutError::invalid("retained overlay root must be an overlay node")
                })?;
            if !root.contains(&index) {
                return Err(LayoutError::invalid(
                    "retained overlay owner is not a descendant of its root",
                ));
            }
            let mut copying =
                Copying { items, frames, root: root.start, origin, known: &mut copied_frames };
            let frame = copying.frame(owner.frame)?;
            let port = if owner.port == VIEWPORT { VIEWPORT } else { copying.frame(owner.port)? };
            copies.insert(overlay.owner_id, items.len());
            items.push(Item {
                id: overlay.id,
                owner_id: Some(overlay.owner_id),
                is_overlay: true,
                hidden: false,
                z_index: overlay.z_index,
                frame,
                port,
                ..owner
            });
        }
        Ok(Copies::new(copies))
    }

    /// Hide the nodes that `copies` show, and show those only `before` had a copy of.
    pub(crate) fn hide_sources(&self, items: &mut Items, before: Option<&Copies>, copies: &Copies) {
        let known = before.into_iter().flat_map(|before| before.keys());
        for id in known.chain(copies.keys()) {
            let Some(index) = self.places.range(*id).map(|range| range.start) else { continue };
            let hidden = copies.contains_key(id);
            if items.get(index).is_some_and(|item| item.hidden != hidden)
                && let Some(item) = items.get_mut(index)
            {
                item.hidden = hidden;
            }
        }
    }

    /// Move the placed overlays to where the boxes they are placed by now stand.
    pub(crate) fn follow(&self, items: &Items, frames: &mut Frames) -> Result<(), LayoutError> {
        follow_sources(frames)?;
        let placed = self
            .request
            .overlays
            .iter()
            .any(|overlay| matches!(overlay.geometry, LayoutOverlayGeometry::Placed { .. }));
        if !placed {
            return Ok(());
        }
        let origins = self.origins(items, frames)?;
        for index in of_tree(frames)..frames.len() {
            let Some(frame) = frames.get(index) else { continue };
            let Some(root) = items.get(place(frame.opener)) else { continue };
            let Some(origin) = origins.get(&root.id) else { continue };
            let shift = from_root(root, *origin)?;
            if frame.kind == FrameKind::Moved
                && frame.shift != shift
                && let Some(frame) = frames.get_mut(index)
            {
                frame.shift = shift;
            }
        }
        Ok(())
    }
}

/// How far an overlay at `origin` is from where its root was laid out.
fn from_root(root: &Item, origin: (i32, i32)) -> Result<(i32, i32), LayoutError> {
    narrow((
        i64::from(origin.0) - i64::from(root.rect.x),
        i64::from(origin.1) - i64::from(root.rect.y),
    ))
}

/// The box of a node as it is without the copies of it in overlays.
pub(super) const fn natural_box(item: &Item) -> Item {
    Item { hidden: false, ..*item }
}

/// An overlay with a box of its own.
fn rectangle(overlay: &LayoutOverlay, rect: LayoutRect, clip: Clip) -> Item {
    Item {
        owner_id: Some(overlay.owner_id),
        clip,
        z_index: overlay.z_index,
        is_overlay: true,
        can_anchor: false,
        ..Item::of(&LayoutNode::new(overlay.id), rect, rect)
    }
}

/// The frames the copies of one overlay stand in, made as its boxes ask for them.
struct Copying<'a> {
    items: &'a Items,
    frames: &'a mut Frames,
    /// Position of the root of the overlay, and where the copy of it goes.
    root: usize,
    origin: (i32, i32),
    /// By root and copied frame.
    known: &'a mut IdMap<(usize, u32), u32>,
}

impl Copying<'_> {
    fn frame(&mut self, frame: u32) -> Result<u32, LayoutError> {
        if let Some(known) = self.known.get(&(self.root, frame)) {
            return Ok(*known);
        }
        // What the root itself escapes from is outside of the overlay.
        let outside = frame == VIEWPORT
            || self.frames.get(place(frame)).is_some_and(|held| {
                matches!(held.kind, FrameKind::Escaped { .. }) && place(held.opener) == self.root
            });
        if outside && frame != VIEWPORT {
            return self.frame(VIEWPORT);
        }
        let copy = if outside {
            let root = self
                .items
                .get(self.root)
                .ok_or_else(|| LayoutError::invalid("retained overlay root is missing"))?;
            Frame {
                parent: VIEWPORT,
                opener: number(self.root)?,
                shift: from_root(root, self.origin)?,
                clip: Clip::EVERYWHERE,
                kind: FrameKind::Moved,
            }
        } else {
            let source = *self
                .frames
                .get(place(frame))
                .ok_or_else(|| LayoutError::invalid("layout frame is missing"))?;
            let parent = self.frame(source.parent)?;
            let from = match source.kind {
                FrameKind::Escaped { from } => self.frame(from)?,
                _ => VIEWPORT,
            };
            Frame { parent, kind: FrameKind::Copy { source: frame, from }, ..source }
        };
        let made = number(self.frames.len())?;
        self.frames.push(copy);
        self.known.insert((self.root, frame), made);
        Ok(made)
    }
}

impl LayoutRequest {
    /// Drop the placed overlays whose owner this request does not lay out, such as a run of a
    /// text that is laid out as one.
    pub fn drop_overlays_without_layout(&mut self) {
        let mut missing: BTreeSet<u64> = self
            .overlays
            .iter()
            .filter(|overlay| matches!(overlay.geometry, LayoutOverlayGeometry::Placed { .. }))
            .map(|overlay| overlay.owner_id)
            .collect();
        let mut stack = vec![&self.root];
        while let Some(node) = stack.pop() {
            if missing.is_empty() {
                return;
            }
            missing.remove(&node.id);
            stack.extend(node.children.iter().map(|child| &**child));
        }
        self.overlays.retain(|overlay| !missing.contains(&overlay.owner_id));
    }
}
