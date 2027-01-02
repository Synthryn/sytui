//! What of a layout shows, found without looking at every box of it.

use super::LayoutPlacements;
use super::clip::Clip;
use super::frames::{Frame, FrameKind, Frames, VIEWPORT, place, standing};
use super::items::Item;
use crate::layout::helpers::IdMap;
use crate::layout::model::{LayoutInset, LayoutPlacement, LayoutVisibleChildAnchor};
use sytui_engine_core::{VisitStage, count_visits};

/// The positions, ascending, of the boxes of which something shows.
///
/// Each block of boxes keeps, for each frame its boxes are in, a region around all they show.
/// Scrolling changes where a frame stands and not these regions, so a block out of view costs
/// the comparison of its regions.
pub(super) fn in_view(placements: &LayoutPlacements) -> Box<[usize]> {
    let frames = &*placements.frames;
    let mut shown = Vec::new();
    let (mut visited, mut stretches) = (0, 0);
    for (start, items, facts) in placements.items.blocks() {
        let reach = facts.reach.get_or_init(|| {
            visited += items.len();
            reach_of(start, items, frames)
        });
        stretches += reach.len();
        let is_seen = |(frame, region): &(u32, Clip)| {
            let origin = standing(frames, *frame);
            !region.moved(origin.at).intersect(origin.clip).is_nothing()
        };
        if !reach.iter().any(is_seen) {
            continue;
        }
        visited += items.len();
        let mut last = (VIEWPORT, standing(frames, VIEWPORT));
        for (at, item) in items.iter().enumerate() {
            if last.0 != item.frame {
                last = (item.frame, standing(frames, item.frame));
            }
            if !item.clipped(&last.1).is_nothing() {
                shown.push(start + at);
            }
        }
    }
    count_visits(VisitStage::Paint, visited);
    count_visits(VisitStage::Stretches, stretches);
    shown.into()
}

/// How a frame opened in a block of boxes counts for the frame it stands in, so that a block
/// with a scroll container in each line still keeps one region.
fn folded(frame: &Frame, region: Clip) -> Option<Clip> {
    match &frame.kind {
        // Nothing of its content shows outside what it shows.
        FrameKind::Port(_) => Some(if region.is_nothing() { region } else { frame.clip }),
        FrameKind::Sticky(sticky) => {
            let free = |inset| matches!(inset, LayoutInset::Unset | LayoutInset::Auto);
            let keeps_row = free(sticky.insets.top) && free(sticky.insets.bottom);
            // Without insets along the rows it is pushed sideways at most.
            keeps_row.then(|| region.across())
        }
        _ => None,
    }
}

pub(super) fn reach_of(start: usize, items: &[Item], frames: &Frames) -> Box<[(u32, Clip)]> {
    let mut regions: Vec<(u32, Clip)> = Vec::new();
    let add = |regions: &mut Vec<(u32, Clip)>, frame: u32, region: Clip| match regions
        .iter_mut()
        .rev()
        .find(|held| held.0 == frame)
    {
        Some(held) => held.1 = held.1.union(region),
        None => regions.push((frame, region)),
    };
    for item in items {
        let shown = item.shown().intersect(item.clip);
        if !shown.is_nothing() {
            add(&mut regions, item.frame, shown);
        }
    }
    // Inner frames have higher numbers than those around them, except around moved boxes, which
    // stay regions of their own.
    regions.sort_unstable_by_key(|(frame, _)| *frame);
    let mut kept = Vec::new();
    while let Some((number, region)) = regions.pop() {
        let frame = frames.get(place(number)).filter(|frame| {
            place(frame.opener) >= start && place(frame.opener) < start + items.len()
        });
        match frame.and_then(|frame| Some((frame.parent, folded(frame, region)?))) {
            Some((parent, region)) if parent < number => {
                match regions.binary_search_by_key(&parent, |(frame, _)| *frame) {
                    Ok(at) => regions[at].1 = regions[at].1.union(region),
                    Err(at) => regions.insert(at, (parent, region)),
                }
            }
            _ => kept.push((number, region)),
        }
    }
    kept.into()
}

/// The child each scroll container that shows begins with, in the order of the containers'
/// identities.
pub(super) fn scroll_anchors(placements: &LayoutPlacements) -> Box<[LayoutVisibleChildAnchor]> {
    /// The best child so far, and how well it does: a child at or above the first row before one
    /// below it, and the nearest of each.
    struct Best {
        owner: LayoutPlacement,
        rank: (u8, i64, usize),
        anchor: Option<LayoutVisibleChildAnchor>,
    }
    let mut owners: IdMap<u64, Option<Best>> = IdMap::default();
    for index in placements.in_view().iter().copied() {
        let Some(natural) = placements.natural(index).filter(|(_, child)| child.can_anchor) else {
            continue;
        };
        let (source_order, child) = natural;
        let Some(owner) = child.owner_id else { continue };
        let best = owners.entry(owner).or_insert_with(|| {
            let owner = placements.at(placements.presented(owner)?)?;
            let shows_rows = owner.visible && owner.scroll_axes.rows;
            shows_rows.then_some(Best { owner, rank: (u8::MAX, 0, 0), anchor: None })
        });
        let (Some(best), Some(told)) = (best, placements.at(index)) else { continue };
        if told.rect.height == 0 {
            continue;
        }
        let top = i64::from(told.rect.y) - i64::from(best.owner.content_rect.y);
        let rank = if top > 0 {
            (1, top, source_order)
        } else if top + i64::from(told.rect.height) > 0 {
            (0, -top, source_order)
        } else {
            continue;
        };
        // A child can show in the owner's padding alone, beside the rows that scroll.
        if top.max(0) >= i64::from(best.owner.content_rect.height) || rank >= best.rank {
            continue;
        }
        let rows = |rows: i64| u32::try_from(rows.max(0)).unwrap_or(u32::MAX);
        best.rank = rank;
        best.anchor = Some(LayoutVisibleChildAnchor {
            owner_id: owner,
            owner_generation: best.owner.generation,
            child_id: child.id,
            child_generation: child.generation,
            intra_child_row: rows(-top),
            viewport_row: rows(top),
        });
    }
    let mut anchors: Box<[_]> =
        owners.into_values().flatten().filter_map(|best| best.anchor).collect();
    anchors.sort_unstable_by_key(|anchor| (anchor.owner_id, anchor.owner_generation));
    anchors
}
