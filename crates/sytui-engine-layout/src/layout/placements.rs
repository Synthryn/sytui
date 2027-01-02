//! The boxes of a solved layout, and where they are in the viewport.
//!
//! Each box is kept in the coordinates of the scroll container around it, which is its frame.
//! [`LayoutPlacements::at`] and its neighbours are where a kept place becomes one in the
//! viewport; nothing else adds the two up.

use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};

use super::helpers::{IdMap, fingerprint_hashed, fingerprint_u64};
use super::inline::InlineFragment;
use super::limits::LayoutError;
use super::model::{LayoutPlacement, LayoutScroll, LayoutScrollAxes, LayoutVisibleChildAnchor};
use super::paths::NodePlaces;
use super::scroll_style::LayoutScrollSnap;
use super::units::LayoutUnits;
use super::work::LayoutShift;

pub(crate) mod clip;
mod drawn;
pub(crate) mod frames;
pub(crate) mod items;
mod local;
mod view;

pub use drawn::{DrawnBox, DrawnRegion, LayoutTransform, MovedClip, MovedClips};
pub use local::{LocalClip, LocalFrame, LocalPlacement};

use clip::Clip;
use frames::{Frame, FrameKind, Frames, Port, VIEWPORT, place, standing};
use items::{Item, Items};

/// The parts of each inline box or text leaf, one per line it is on, by node.
pub(crate) type Fragments = Arc<IdMap<u64, Arc<[InlineFragment]>>>;
/// The position of the copy of each node an overlay shows.
pub(crate) type Copies = Arc<IdMap<u64, usize>>;

/// Placements in preorder/source order.
///
/// A clone shares the boxes and the facts computed for them, so handing a result to the cache, to
/// geometry binding and to paint costs a reference count each, and the facts of an unchanged
/// layout are computed once however many consumers ask.
#[derive(Clone, Debug)]
pub struct LayoutPlacements {
    items: Arc<Items>,
    frames: Arc<Frames>,
    /// The parts of inline boxes and of the text leaves that flow with them, in units.
    fragments: Fragments,
    copies: Copies,
    places: Option<Arc<NodePlaces>>,
    /// What the boxes are kept in; they are told in cells.
    units: LayoutUnits,
    facts: Arc<Facts>,
}

/// What one layout is asked more than once.
#[derive(Debug, Default)]
struct Facts {
    digest: OnceLock<u64>,
    in_view: OnceLock<Box<[usize]>>,
    scroll_anchors: OnceLock<Box<[LayoutVisibleChildAnchor]>>,
    /// Where each node is, for a layout that came without its places.
    positions: OnceLock<IdMap<u64, usize>>,
    told: OnceLock<Vec<LayoutPlacement>>,
    told_parts: OnceLock<IdMap<u64, Arc<[InlineFragment]>>>,
    exact: OnceLock<LayoutPlacements>,
    /// How the boxes that are drawn elsewhere are, when that is known.
    drawn: drawn::ByFrame,
    /// The boxes that are told otherwise than they were solved.
    elsewhere: IdMap<usize, LayoutPlacement>,
}

/// What a solve found of one layout.
#[derive(Clone, Debug)]
pub(crate) struct Solved {
    pub(crate) items: Arc<Items>,
    pub(crate) frames: Arc<Frames>,
    pub(crate) fragments: Fragments,
    pub(crate) copies: Copies,
    pub(crate) units: LayoutUnits,
}

impl Default for LayoutPlacements {
    fn default() -> Self {
        Self::from(Vec::new())
    }
}

impl LayoutPlacements {
    pub(crate) fn of(solved: Solved, places: Option<Arc<NodePlaces>>) -> Self {
        let Solved { items, frames, fragments, copies, units } = solved;
        Self { items, frames, fragments, copies, places, units, facts: Arc::default() }
    }

    /// The same boxes with other frames.
    pub(crate) fn with_frames(&self, frames: Arc<Frames>) -> Self {
        Self { frames, facts: Arc::default(), ..self.clone() }
    }

    /// The positions of the boxes that can be drawn elsewhere than where they are laid out.
    pub fn translated(&self) -> impl Iterator<Item = usize> + '_ {
        frames::drawn_frames(&self.frames).filter_map(|index| {
            let frame = self.frames.get(index)?;
            (frame.kind == FrameKind::Drawn).then_some(frames::place(frame.opener))
        })
    }

    /// These placements with the boxes at the positions of `steps`, and all that is in them, so far
    /// to the right and down, in the units of the solve. What they are clipped by stays where it is.
    ///
    /// # Errors
    ///
    /// Returns an error when a box leaves the range of coordinates.
    pub fn moved(&self, steps: &[(usize, (i32, i32))]) -> Result<Self, LayoutError> {
        let by: BTreeMap<u32, (i32, i32)> = steps
            .iter()
            .filter_map(|(index, by)| Some((self.items.get(*index)?.frame, *by)))
            .collect();
        let mut frames = Frames::clone(&self.frames);
        frames::draw(&mut frames, |frame| by.get(&frame).copied().unwrap_or((0, 0)))?;
        frames::follow_sources(&mut frames)?;
        Ok(self.with_frames(Arc::new(frames)))
    }

    /// Where the node `id` shows against where it is laid out, when that is another place.
    #[must_use]
    pub fn drawn_shift(&self, id: u64) -> Option<LayoutShift> {
        let index = self.presented(id)?;
        let frame = self.items.get(index)?.frame;
        let (columns, rows) = frames::narrow(frames::drawn_shift(&self.frames, frame, VIEWPORT)?)
            .unwrap_or((i32::MAX, i32::MAX));
        Some(LayoutShift { columns, rows, visible: self.at(index)?.visible })
    }

    /// How many placements there are.
    #[must_use]
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// Whether nothing was laid out.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// The placement at `index` in cells from the top left corner of the viewport.
    #[must_use]
    pub fn at(&self, index: usize) -> Option<LayoutPlacement> {
        if let Some(told) = self.facts.elsewhere.get(&index) {
            return Some(*told);
        }
        let solved = self.solved_at(index)?;
        Some(if self.units.is_cell() { solved } else { self.units.placement(&solved) })
    }

    /// The same in the units of the solve; `None` where those are cells.
    #[must_use]
    pub fn exact_at(&self, index: usize) -> Option<LayoutPlacement> {
        if self.units.is_cell() { None } else { self.solved_at(index) }
    }

    fn solved_at(&self, index: usize) -> Option<LayoutPlacement> {
        let item = self.items.get(index)?;
        Some(item.told(index, &standing(&self.frames, item.frame), item.offset(&self.frames)))
    }

    /// The units of the solve.
    #[must_use]
    pub const fn units(&self) -> LayoutUnits {
        self.units
    }

    /// How far right and down of its kept place the placement at `index` stands, in the units of
    /// the solve: where the scroll containers around it have it.
    #[must_use]
    pub fn frame_shift(&self, index: usize) -> Option<(i64, i64)> {
        Some(standing(&self.frames, self.items.get(index)?.frame).at)
    }

    /// The positions, ascending, of the placements of which something lies inside their clip:
    /// the only ones a frame paints.
    #[must_use]
    pub fn in_view(&self) -> &[usize] {
        self.facts.in_view.get_or_init(|| view::in_view(self))
    }

    /// The placements [`in_view`](Self::in_view), each with its position.
    pub fn shown(&self) -> impl Iterator<Item = (usize, LayoutPlacement)> + '_ {
        self.in_view().iter().filter_map(|index| Some((*index, self.at(*index)?)))
    }

    /// These placements with [`in_view`](Self::in_view) told by where transforms draw the boxes:
    /// with those one brings into view, and the boxes around each that say where it goes. `by` says
    /// how a box that can be drawn elsewhere is, from its identity and its rectangle; both are in
    /// the units of the solve. `None` when no transform moves anything.
    #[must_use]
    pub fn transformed(
        &self,
        by: impl Fn(u64, super::model::LayoutRect) -> Option<LayoutTransform>,
    ) -> Option<Self> {
        let (in_view, drawn) = drawn::in_view(self, by)?;
        let facts = Facts {
            digest: self.facts.digest.clone(),
            in_view: OnceLock::from(in_view),
            drawn,
            ..Facts::default()
        };
        Some(Self { facts: Arc::new(facts), ..self.clone() })
    }

    /// What clips the box at `index` and where each clip goes, by the transforms that
    /// [`transformed`](Self::transformed) was told; `None` when none of them moves the box.
    #[must_use]
    pub fn moved_clips(&self, index: usize) -> Option<MovedClips> {
        drawn::clips(self, &self.facts.drawn, index)
    }

    /// Where the box at `index` is drawn by those transforms, and what shows of it there; `None` when
    /// none of them moves it.
    #[must_use]
    pub fn drawn_box(&self, index: usize) -> Option<DrawnBox> {
        drawn::boxed(self, &self.facts.drawn, index)
    }

    /// These placements with the ones at the positions of `boxes` told so in cells, and of those in
    /// view the ones that are visible then. Parts of lines stay relative to their box.
    #[must_use]
    pub fn told_as(&self, boxes: impl IntoIterator<Item = (usize, LayoutPlacement)>) -> Self {
        let elsewhere: IdMap<usize, LayoutPlacement> = boxes.into_iter().collect();
        let hides = |index: &usize| elsewhere.get(index).is_some_and(|told| !told.visible);
        let in_view: Box<[usize]> =
            self.in_view().iter().copied().filter(|index| !hides(index)).collect();
        let facts = Facts { in_view: OnceLock::from(in_view), elsewhere, ..Facts::default() };
        Self { facts: Arc::new(facts), ..self.clone() }
    }

    /// Whether any box stands, or holds its content, half a row off its cells.
    #[must_use]
    pub fn have_half_rows(&self) -> bool {
        self.units.is_cell() && items::have_half_rows(&self.items)
    }

    /// The first child each scroll container shows, sorted by container.
    #[must_use]
    pub fn scroll_anchors(&self) -> &[LayoutVisibleChildAnchor] {
        self.facts.scroll_anchors.get_or_init(|| view::scroll_anchors(self))
    }

    /// Where the placement of the node `id` stands, which is not that of its copy in an overlay.
    #[must_use]
    pub fn index_of(&self, id: u64) -> Option<usize> {
        if let Some(places) = &self.places {
            return places.range(id).map(|range| range.start);
        }
        let positions = self.facts.positions.get_or_init(|| {
            let nodes = self.items.iter().enumerate().filter(|(_, item)| !item.is_overlay);
            nodes.map(|(index, item)| (item.id, index)).collect()
        });
        positions.get(&id).copied()
    }

    /// The placement of the node `id`, which is not that of its copy in an overlay.
    #[must_use]
    pub fn of_node(&self, id: u64) -> Option<LayoutPlacement> {
        self.at(self.index_of(id)?)
    }

    /// The whole columns and rows that the content box of the node `id` holds. Told in cells its
    /// edges are rounded, so it can seem to hold one more.
    pub(crate) fn whole_cells_in(&self, id: u64) -> Option<super::model::LayoutSize> {
        let content = self.solved_at(self.index_of(id)?)?.content_rect;
        Some(super::model::LayoutSize {
            width: self.units.whole_columns(content.width),
            height: self.units.whole_rows(content.height),
        })
    }

    /// The boxes that snap or are snapped to, among the node `id` and what is in it.
    pub(crate) fn snapping(
        &self,
        id: Option<u64>,
    ) -> impl Iterator<Item = (usize, LayoutScrollSnap)> + '_ {
        let all = 0..self.len();
        let range = match (id, &self.places) {
            (Some(id), Some(places)) => places.range(id).unwrap_or_default(),
            _ => all,
        };
        items::snapping(&self.items, range)
    }

    /// Whether the box at `index` stands still in what the node `id` scrolls, on whole cells.
    pub(crate) fn scrolls_with(&self, index: usize, id: u64) -> bool {
        let item = |index: usize| self.items.get(index);
        let container = self.index_of(id).and_then(item);
        self.units.is_cell()
            && item(index).zip(container).is_some_and(|(item, around)| item.frame == around.port)
    }

    /// Whether what the node `id` scrolls takes the box at `index` along, which one that is placed
    /// by a box further out is not. Placements from elsewhere do not tell, and count as taken.
    pub(crate) fn scrolled_by(&self, index: usize, id: u64) -> bool {
        let item = |index: usize| self.items.get(index);
        let Some((item, container)) = item(index).zip(self.index_of(id).and_then(item)) else {
            return false;
        };
        let mut frame = item.frame;
        while frame != container.port && frame != VIEWPORT {
            frame = self.frames.get(place(frame)).map_or(VIEWPORT, |held| held.parent);
        }
        self.places.is_none() || frame == container.port
    }

    /// The placement at `index` with all of it that the scroll containers around it can bring into
    /// view, each part at some offset of theirs.
    pub(crate) fn reachable_at(&self, index: usize) -> Option<LayoutPlacement> {
        let item = self.items.get(index)?;
        let reachable = frames::reachable(&self.frames, item.frame);
        let solved = item.told(index, &reachable, item.offset(&self.frames));
        Some(if self.units.is_cell() { solved } else { self.units.placement(&solved) })
    }

    /// Where the node `id` shows: in an overlay when that has a copy of it.
    #[must_use]
    pub fn presented(&self, id: u64) -> Option<usize> {
        self.copies.get(&id).copied().or_else(|| self.index_of(id))
    }

    /// The box at `index` as it stands in the tree, with its position there, when it is that of a
    /// node or a copy of one.
    fn natural(&self, index: usize) -> Option<(usize, &Item)> {
        let item = self.items.get(index)?;
        if !item.is_overlay {
            return Some((index, item));
        }
        let source = item.owner_id.filter(|source| self.copies.get(source) == Some(&index))?;
        let index = self.index_of(source)?;
        Some((index, self.items.get(index)?))
    }

    /// The parts, in cells, of the box at `index` on the lines of its block: see
    /// [`Self::fragments`].
    #[must_use]
    pub fn parts_at(&self, index: usize) -> Option<Arc<[InlineFragment]>> {
        let parts = self.solved_parts(index)?;
        if self.units.is_cell() {
            return Some(Arc::clone(parts));
        }
        let exact = self.solved_at(index)?;
        Some(self.units.parts(parts, exact.rect, self.units.placement(&exact).rect))
    }

    /// The same in the units of the solve; `None` where those are cells.
    #[must_use]
    pub fn exact_parts_at(&self, index: usize) -> Option<Arc<[InlineFragment]>> {
        if self.units.is_cell() { None } else { self.solved_parts(index).map(Arc::clone) }
    }

    fn solved_parts(&self, index: usize) -> Option<&Arc<[InlineFragment]>> {
        let item = self.items.get(index)?;
        // A copy stands in a frame of its overlay, a rectangle with no node in the viewport.
        let copied = item.owner_id.filter(|_| item.is_overlay && item.frame != VIEWPORT);
        self.fragments.get(&copied.unwrap_or(item.id))
    }

    /// The parts of a node that flows in the lines of its block, one per line, or none for a box
    /// or a text of its own. A node that no line shows, such as one past the last line of
    /// `line-clamp`, has an empty list.
    #[must_use]
    pub fn fragments(&self, id: u64) -> Option<&Arc<[InlineFragment]>> {
        if self.fragments.is_empty() {
            return None;
        }
        if self.units.is_cell() && self.fragments.contains_key(&id) {
            return self.fragments.get(&id);
        }
        let told = self.facts.told_parts.get_or_init(|| {
            let parts = |index: usize| Some((self.items.get(index)?.id, self.parts_at(index)?));
            (0..self.len()).filter_map(parts).collect()
        });
        told.get(&id)
    }

    /// The same placements in the units they were solved in, one for each of these, when those
    /// are finer than cells. Their parts of lines are in units too.
    #[must_use]
    pub fn exact(&self) -> Option<(LayoutUnits, &Self)> {
        if self.units.is_cell() {
            return None;
        }
        let exact = self.facts.exact.get_or_init(|| Self {
            units: LayoutUnits::CELL,
            facts: Arc::default(),
            ..self.clone()
        });
        Some((self.units, exact))
    }

    /// A deterministic digest of the boxes and their frames, from which every place in the
    /// viewport follows.
    pub(super) fn digest(&self) -> u64 {
        *self.facts.digest.get_or_init(|| {
            let mut hash = items::digest(&self.items);
            fingerprint_u64(&mut hash, frames::digest(&self.frames));
            // The map has no order of its own.
            let parts = self.fragments.iter().map(fragments_digest).fold(0, u64::wrapping_add);
            fingerprint_u64(&mut hash, parts);
            fingerprint_hashed(&mut hash, &self.units);
            hash
        })
    }

    pub(crate) const fn all_fragments(&self) -> &Fragments {
        &self.fragments
    }

    pub(crate) const fn items(&self) -> &Arc<Items> {
        &self.items
    }

    pub(crate) const fn frames(&self) -> &Arc<Frames> {
        &self.frames
    }

    pub(crate) const fn copies(&self) -> &Copies {
        &self.copies
    }

    /// Whether both hold the same boxes, which at most stand elsewhere because what is around
    /// them was scrolled.
    #[must_use]
    pub fn same_items(&self, other: &Self) -> bool {
        self.units == other.units
            && Arc::ptr_eq(&self.fragments, &other.fragments)
            && (Arc::ptr_eq(&self.items, &other.items)
                || self.items.shares_blocks_with(&other.items))
    }

    /// Whether both are the very same layout.
    #[must_use]
    pub fn shares_array_with(&self, other: &Self) -> bool {
        self.units == other.units
            && Arc::ptr_eq(&self.items, &other.items)
            && Arc::ptr_eq(&self.frames, &other.frames)
            && Arc::ptr_eq(&self.fragments, &other.fragments)
    }
}

/// Boxes from elsewhere, each at the place in the viewport it names.
impl From<Vec<LayoutPlacement>> for LayoutPlacements {
    fn from(placements: Vec<LayoutPlacement>) -> Self {
        let mut frames = Frames::default();
        frames.push(Frame::viewport(Clip::EVERYWHERE));
        let mut items = Items::default();
        for placement in &placements {
            let port = if placement.scroll_axes == LayoutScrollAxes::default()
                && placement.scroll_offset == LayoutScroll::default()
            {
                VIEWPORT
            } else {
                let content = placement.content_rect;
                let port = Port {
                    origin: (content.x, content.y),
                    leading: (0, 0),
                    offset: placement.scroll_offset,
                    extent: placement.scroll_extent,
                    size: super::model::LayoutSize { width: content.width, height: content.height },
                };
                let (frame, opener) = (frames.len(), items.len());
                frames.push(Frame {
                    parent: VIEWPORT,
                    opener: u32::try_from(opener).unwrap_or(u32::MAX),
                    shift: port.shift().unwrap_or_default(),
                    clip: Clip::EVERYWHERE,
                    kind: FrameKind::Port(port),
                });
                u32::try_from(frame).unwrap_or(u32::MAX)
            };
            items.push(from_elsewhere(placement, port));
        }
        Self {
            items: Arc::new(items),
            frames: Arc::new(frames),
            fragments: Arc::default(),
            copies: Arc::default(),
            places: None,
            units: LayoutUnits::CELL,
            facts: Arc::default(),
        }
    }
}

fn from_elsewhere(placement: &LayoutPlacement, port: u32) -> Item {
    let clip = |rect: Option<_>| rect.map_or(Clip::NOTHING, Clip::of);
    let shown = clip(placement.clipped_rect);
    let around = clip(placement.inherited_clip);
    let follows = !shown.is_nothing()
        && Clip::of(if placement.is_overlay { placement.rect } else { placement.shown_rect() })
            .intersect(around)
            == shown
        || !placement.visible;
    Item {
        id: placement.id,
        generation: placement.generation,
        owner_id: placement.owner_id,
        rect: placement.rect,
        content_rect: placement.content_rect,
        clip: if follows { around } else { shown },
        scroll_extent: placement.scroll_extent,
        scroll_style: placement.scroll_style,
        padding: placement.padding,
        paint_lift: placement.paint_lift,
        column_shift: placement.column_shift,
        row_shift: placement.row_shift,
        z_index: placement.z_index,
        frame: VIEWPORT,
        port,
        scroll_axes: placement.scroll_axes,
        user_scroll_axes: placement.user_scroll_axes,
        is_overlay: placement.is_overlay,
        cell_fallback: placement.cell_fallback,
        hidden: !placement.visible,
        can_anchor: false,
        scrolls: LayoutScrollAxes::default(),
    }
}

impl FromIterator<LayoutPlacement> for LayoutPlacements {
    fn from_iter<T: IntoIterator<Item = LayoutPlacement>>(iter: T) -> Self {
        iter.into_iter().collect::<Vec<_>>().into()
    }
}

impl std::ops::Deref for LayoutPlacements {
    type Target = [LayoutPlacement];

    fn deref(&self) -> &[LayoutPlacement] {
        self.facts.told.get_or_init(|| {
            let mut last = (VIEWPORT, standing(&self.frames, VIEWPORT));
            let told = |(index, item): (usize, &Item)| {
                if let Some(told) = self.facts.elsewhere.get(&index) {
                    return *told;
                }
                if last.0 != item.frame {
                    last = (item.frame, standing(&self.frames, item.frame));
                }
                let solved = item.told(index, &last.1, item.offset(&self.frames));
                if self.units.is_cell() { solved } else { self.units.placement(&solved) }
            };
            self.items.iter().enumerate().map(told).collect()
        })
    }
}

impl<'placements> IntoIterator for &'placements LayoutPlacements {
    type Item = &'placements LayoutPlacement;
    type IntoIter = std::slice::Iter<'placements, LayoutPlacement>;

    fn into_iter(self) -> Self::IntoIter {
        self.iter()
    }
}

impl PartialEq for LayoutPlacements {
    fn eq(&self, other: &Self) -> bool {
        self.units == other.units
            && (Arc::ptr_eq(&self.items, &other.items) || self.items == other.items)
            && (Arc::ptr_eq(&self.frames, &other.frames) || self.frames == other.frames)
            && (Arc::ptr_eq(&self.fragments, &other.fragments) || self.fragments == other.fragments)
    }
}

impl Eq for LayoutPlacements {}

fn fragments_digest((id, parts): (&u64, &Arc<[InlineFragment]>)) -> u64 {
    let mut hash = *id;
    fingerprint_hashed(&mut hash, parts);
    hash
}
