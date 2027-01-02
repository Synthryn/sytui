//! What transforms bring into view, found without looking at every box.
//!
//! A box that can be drawn elsewhere opens a frame, so all that goes with it stands in that frame
//! or in one inside it. Each block of boxes keeps a region for each such frame (see `view`), and
//! only a block of which a region reaches the view once it is transformed is looked through.

use sytui_engine_core::{VisitStage, count_visits};

use super::LayoutPlacements;
use super::clip::Clip;
use super::frames::{Frame, FrameKind, Frames, VIEWPORT, drawn_frames, place, standing};
use super::items::Item;
use super::view::reach_of;
use crate::layout::helpers::IdMap;
use crate::layout::model::LayoutRect;

/// Where a box is drawn, in the units of the solve: `x` goes to `scale * x + shift`, and `y` alike.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct LayoutTransform {
    /// How many times as wide and as tall it is drawn.
    pub scale: (f64, f64),
    /// How far right and down the origin goes.
    pub shift: (f64, f64),
}

/// How the boxes that transforms move are drawn, by the numbers of the frames they stand in.
pub(super) type ByFrame = IdMap<u32, LayoutTransform>;

/// A stretch of the clips around a box that a transform moves: those that go the same way. Edges are
/// where layout has them on the page, in the units of the solve; an axis nothing clips has none.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MovedClip {
    /// From left to right.
    pub across: Option<(i32, i32)>,
    /// From top to bottom.
    pub down: Option<(i32, i32)>,
    /// The [frame](MovedClips::moves) of the innermost transformed box these clips go with; `None`
    /// when they stay.
    pub moved_by: Option<usize>,
}

/// What clips a box that a transform moves, so that each clip can go where its own box does.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MovedClips {
    /// The number of the frame the box stands in, when it is one with a transform of its own.
    pub moves: Option<usize>,
    /// From the box outwards.
    pub parts: Vec<MovedClip>,
    /// The frame of the transformed box that all the rest of what clips it clips as well.
    pub within: Option<usize>,
}

/// The edges of a region where it is drawn, in the units of the solve; open ones are at infinity.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnRegion {
    /// Its first column.
    pub left: f64,
    /// Its first row.
    pub top: f64,
    /// Past its last column.
    pub right: f64,
    /// Past its last row.
    pub bottom: f64,
}

impl From<LayoutRect> for DrawnRegion {
    fn from(rect: LayoutRect) -> Self {
        let (left, top) = (f64::from(rect.x), f64::from(rect.y));
        Self {
            left,
            top,
            right: left + f64::from(rect.width),
            bottom: top + f64::from(rect.height),
        }
    }
}

/// Where a box that a transform moves is drawn, in the viewport.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DrawnBox {
    /// The box.
    pub rect: DrawnRegion,
    /// What its content takes.
    pub content: DrawnRegion,
    /// What all that is around it there leaves of the viewport for it. Its last edge can lie before
    /// its first, when that is nothing.
    pub clip: DrawnRegion,
    /// Whether its copies in an overlay show instead of it.
    pub hidden: bool,
}

impl From<Clip> for DrawnRegion {
    fn from(clip: Clip) -> Self {
        let edge = |edge: i32| match edge {
            i32::MIN => f64::NEG_INFINITY,
            i32::MAX => f64::INFINITY,
            _ => f64::from(edge),
        };
        Self {
            left: edge(clip.left),
            top: edge(clip.top),
            right: edge(clip.right),
            bottom: edge(clip.bottom),
        }
    }
}

impl DrawnRegion {
    pub(crate) fn moved(self, by: (i64, i64)) -> Self {
        self.shifted(exact(by))
    }

    fn shifted(self, (x, y): (f64, f64)) -> Self {
        Self {
            left: self.left + x,
            top: self.top + y,
            right: self.right + x,
            bottom: self.bottom + y,
        }
    }

    pub(crate) fn drawn(self, by: LayoutTransform) -> Self {
        // A scale of zero leaves nothing, and a negative one swaps the edges.
        let along = |start: f64, end: f64, scale: f64| {
            if scale == 0.0 {
                return (0.0, 0.0);
            }
            let (start, end) = (start * scale, end * scale);
            (start.min(end), start.max(end))
        };
        let (left, right) = along(self.left, self.right, by.scale.0);
        let (top, bottom) = along(self.top, self.bottom, by.scale.1);
        Self { left, top, right, bottom }.shifted(by.shift)
    }

    fn within(self, clip: Clip) -> Self {
        self.intersect(Self::from(clip))
    }

    fn intersect(self, clip: Self) -> Self {
        Self {
            left: self.left.max(clip.left),
            top: self.top.max(clip.top),
            right: self.right.min(clip.right),
            bottom: self.bottom.min(clip.bottom),
        }
    }

    fn is_nothing(self) -> bool {
        self.left >= self.right || self.top >= self.bottom
    }
}

/// The frames of the boxes a transform moves, and where each goes in the frame around it.
struct Moves<'a> {
    frames: &'a Frames,
    by: &'a ByFrame,
}

#[expect(clippy::cast_precision_loss, reason = "coordinates are far below 2^52")]
fn exact((x, y): (i64, i64)) -> (f64, f64) {
    (x as f64, y as f64)
}

impl Moves<'_> {
    /// The frame `number`, with the number and kind it has in the tree when it is a copy.
    fn held(&self, number: u32) -> Option<(&Frame, u32, &Frame)> {
        let held = self.frames.get(place(number))?;
        match held.kind {
            FrameKind::Copy { source, .. } => Some((held, source, self.frames.get(place(source))?)),
            _ => Some((held, number, held)),
        }
    }

    /// The frame that says how far the escaped frame `held` is drawn from where it stands.
    fn escaped_from(held: &Frame, source: &Frame) -> Option<u32> {
        match (held.kind, source.kind) {
            (FrameKind::Copy { from, .. }, FrameKind::Escaped { .. })
            | (FrameKind::Escaped { from }, _) => Some(from),
            _ => None,
        }
    }

    /// The frame of the innermost box with a transform that moves what stands in the frame `number`.
    fn mover(&self, mut number: u32) -> Option<u32> {
        while number != VIEWPORT
            && let Some((held, source, kept)) = self.held(number)
        {
            if self.by.contains_key(&source) {
                return Some(number);
            }
            if let Some(mover) = Self::escaped_from(held, kept).and_then(|from| self.mover(from)) {
                return Some(mover);
            }
            number = held.parent;
        }
        None
    }

    fn has(&self, number: u32) -> bool {
        self.mover(number).is_some()
    }

    /// `region`, in the coordinates of the frame `around`, drawn as what stands in `number`
    /// somewhere inside that frame is.
    fn carried(&self, mut region: DrawnRegion, mut number: u32, around: u32) -> DrawnRegion {
        while number != around
            && number != VIEWPORT
            && let Some((held, source, kept)) = self.held(number)
        {
            if let Some(from) = Self::escaped_from(held, kept) {
                let (x, y) = self.between(held.parent, around);
                let inside = self.carried(region.shifted((-x, -y)), from, held.parent);
                region = inside.shifted((x, y));
            } else if let Some(by) = self.by.get(&source) {
                let (x, y) = self.between(number, around);
                region = region.shifted((-x, -y)).drawn(*by).shifted((x, y));
            }
            number = held.parent;
        }
        region
    }

    /// How far the frame `inner` stands from `around`.
    fn between(&self, inner: u32, around: u32) -> (f64, f64) {
        let (inner, around) = (standing(self.frames, inner).at, standing(self.frames, around).at);
        exact((inner.0 - around.0, inner.1 - around.1))
    }

    /// Whether some of `region`, in the frame `number`, is in view where it is drawn.
    fn shows(&self, region: Clip, mut number: u32) -> bool {
        let mut region = DrawnRegion::from(region);
        while !region.is_nothing()
            && let Some((held, source, kept)) = self.held(number)
        {
            if let Some(by) = self.by.get(&source) {
                region = region.drawn(*by);
            }
            region = region.shifted((f64::from(held.shift.0), f64::from(held.shift.1)));
            if let Some(from) = Self::escaped_from(held, kept) {
                region = self.carried(region, from, held.parent);
            }
            region = region.within(held.clip);
            if number == VIEWPORT {
                return !region.is_nothing();
            }
            number = held.parent;
        }
        false
    }
}

/// The positions, ascending, of the boxes in view and of those a transform brings there, with
/// every box up to the outermost transformed one around each, which is where its place comes from.
/// `by` says how the box with an identity and a rectangle in its frame is drawn. Returns with them
/// how those that are drawn elsewhere are; `None` when none is.
pub(super) fn in_view(
    placements: &LayoutPlacements,
    by: impl Fn(u64, LayoutRect) -> Option<LayoutTransform>,
) -> Option<(Box<[usize]>, ByFrame)> {
    let (items, frames) = (&*placements.items, &*placements.frames);
    let mut openers = Vec::new();
    let mut by_frame = ByFrame::default();
    let mut asked = 0;
    for index in drawn_frames(frames) {
        let frame = frames.get(index).filter(|frame| frame.kind == FrameKind::Drawn);
        let Some(opener) = frame.map(|frame| place(frame.opener)) else { continue };
        asked += 1;
        let Some(item) = items.get(opener) else { continue };
        if let Some(by) = by(item.id, item.rect) {
            by_frame.insert(item.frame, by);
            openers.push(opener);
        }
    }
    count_visits(VisitStage::Stretches, asked);
    if openers.is_empty() {
        return None;
    }
    let moves = Moves { frames, by: &by_frame };
    let in_view = placements.in_view();
    let mut found = brought(placements, &moves);
    let around = |index: &usize| items.get(*index).is_some_and(|item| moves.has(item.frame));
    let carried: Vec<usize> = found.iter().chain(in_view).copied().filter(around).collect();
    for index in carried {
        found.extend(carriers(placements, &openers, index));
    }
    found.extend(in_view);
    found.sort_unstable();
    found.dedup();
    Some((found.into(), by_frame))
}

/// The boxes of which something shows where they are drawn, among those a transform moves.
fn brought(placements: &LayoutPlacements, moves: &Moves<'_>) -> Vec<usize> {
    let mut found = Vec::new();
    let (mut visited, mut stretches) = (0, 0);
    for (start, items, facts) in placements.items.blocks() {
        let reach = facts.reach.get_or_init(|| {
            visited += items.len();
            reach_of(start, items, moves.frames)
        });
        stretches += reach.len();
        if !reach.iter().any(|(frame, region)| moves.has(*frame) && moves.shows(*region, *frame)) {
            continue;
        }
        visited += items.len();
        let mut last = (VIEWPORT, false);
        for (at, item) in items.iter().enumerate() {
            if last.0 != item.frame {
                last = (item.frame, moves.has(item.frame));
            }
            if last.1 && moves.shows(item.shown().intersect(item.clip), item.frame) {
                found.push(start + at);
            }
        }
    }
    count_visits(VisitStage::Paint, visited);
    count_visits(VisitStage::Stretches, stretches);
    found
}

/// The boxes around the one at `index` up to the outermost of those at `moved`, ascending.
fn carriers(placements: &LayoutPlacements, moved: &[usize], index: usize) -> Vec<usize> {
    let mut path = Vec::new();
    let mut outermost = 0;
    let mut at = index;
    while let Some((natural, _)) = placements.natural(at) {
        if at != index {
            path.push(at);
        }
        if moved.binary_search(&natural).is_ok() {
            outermost = path.len();
        }
        let Some(next) = around(placements, at, natural) else { break };
        at = next;
    }
    path.truncate(outermost);
    path
}

/// The box around the one at `index`, which is `natural` in the tree: in an overlay, the copy of it
/// there.
fn around(placements: &LayoutPlacements, index: usize, natural: usize) -> Option<usize> {
    let item = |index: usize| -> Option<&Item> { placements.items.get(index) };
    let owner = item(natural)?.owner_id?;
    let next = if item(index)?.is_overlay {
        placements.copies.get(&owner).copied()
    } else {
        placements.index_of(owner)
    }?;
    // Owners stand before what they hold; a layout that says otherwise has no way up.
    (next < index).then_some(next)
}

/// How the box at `index` is drawn by its own transform alone, for coordinates on the page in cells.
pub(super) fn own(
    placements: &LayoutPlacements,
    by: &ByFrame,
    index: usize,
) -> Option<LayoutTransform> {
    let frame = placements.items.get(index)?.frame;
    let by = by.get(&frame)?;
    let opens = |held: &Frame| held.kind == FrameKind::Drawn && place(held.opener) == index;
    placements.frames.get(place(frame)).filter(|held| opens(held))?;
    let (x, y) = exact(standing(&placements.frames, frame).at);
    let (columns, rows) = (placements.units.columns, placements.units.rows);
    let along = |scale: f64, shift: f64, at: f64, units: u32| {
        (shift + at * (1.0 - scale)) / f64::from(units)
    };
    Some(LayoutTransform {
        scale: by.scale,
        shift: (along(by.scale.0, by.shift.0, x, columns), along(by.scale.1, by.shift.1, y, rows)),
    })
}

/// What clips the box at `index`, where `by` says how boxes are drawn; `None` when it stays where
/// layout has it.
pub(super) fn clips(
    placements: &LayoutPlacements,
    by: &ByFrame,
    index: usize,
) -> Option<MovedClips> {
    let frames = &*placements.frames;
    let moves = Moves { frames, by };
    let item = placements.items.get(index)?;
    moves.mover(item.frame)?;
    let (natural, _) = placements.natural(index)?;
    let part = |clip: Clip, frame: u32| {
        let clip = clip.moved(standing(frames, frame).at);
        let along = |start, end| (start != i32::MIN || end != i32::MAX).then_some((start, end));
        MovedClip {
            across: along(clip.left, clip.right),
            down: along(clip.top, clip.bottom),
            moved_by: moves.mover(frame).map(place),
        }
    };
    let mut clips = MovedClips { moves: None, parts: Vec::new(), within: None };
    let (mut clip, mut frame) = (item.clip, item.frame);
    while let Some((held, source, kept)) = moves.held(frame) {
        if frame == VIEWPORT {
            clips.parts.push(part(clip.intersect(held.clip), frame));
            break;
        }
        let transformed = by.contains_key(&source);
        if transformed && place(kept.opener) != natural {
            clips.parts.push(part(clip, frame));
            clips.within = Some(place(frame));
            break;
        }
        if transformed {
            clips.moves = Some(place(frame));
        }
        if transformed || Moves::escaped_from(held, kept).is_some() {
            clips.parts.push(part(clip, frame));
            clip = held.clip;
        } else {
            let (x, y) = held.shift;
            clip = clip.moved((x.into(), y.into())).intersect(held.clip);
        }
        frame = held.parent;
    }
    Some(clips)
}

/// Where the box at `index` is drawn, where `by` says how boxes are; `None` when it stays where
/// layout has it.
pub(super) fn boxed(placements: &LayoutPlacements, by: &ByFrame, index: usize) -> Option<DrawnBox> {
    let frames = &*placements.frames;
    let moves = Moves { frames, by };
    let item = placements.items.get(index)?;
    moves.mover(item.frame)?;
    // What stands in a frame, from the coordinates of that.
    let drawn = |region: DrawnRegion, frame: u32| {
        let at = exact(standing(frames, frame).at);
        moves.carried(region.shifted(at), frame, VIEWPORT)
    };
    let mut clip = drawn(item.clip.into(), item.frame);
    let mut frame = item.frame;
    while let Some(held) = frames.get(place(frame)) {
        // A frame cuts what is in it where the frame around it stands.
        clip = clip.intersect(drawn(held.clip.into(), held.parent));
        if frame == VIEWPORT {
            break;
        }
        frame = held.parent;
    }
    Some(DrawnBox {
        rect: drawn(item.rect.into(), item.frame),
        content: drawn(item.content_rect.into(), item.frame),
        clip,
        hidden: item.hidden,
    })
}
