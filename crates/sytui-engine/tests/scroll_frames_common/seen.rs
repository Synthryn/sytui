//! What the product reports, as absolute positions.

use sytui_engine::{
    LayoutPlacement, LayoutPlacements, LayoutRect, LayoutResult, LayoutScroll, LayoutSize,
};

/// Where one box is, in absolute coordinates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct Seen {
    pub(crate) id: u64,
    pub(crate) owner: Option<u64>,
    pub(crate) rect: LayoutRect,
    pub(crate) content: LayoutRect,
    /// What the boxes around it leave of the screen for it.
    pub(crate) clip: Option<LayoutRect>,
    /// What shows of it.
    pub(crate) shown: Option<LayoutRect>,
    pub(crate) visible: bool,
    pub(crate) offset: LayoutScroll,
    pub(crate) extent: LayoutSize,
    pub(crate) is_overlay: bool,
    pub(crate) z_index: i32,
    /// How far its paint is from its cells: lifted, to the right and down, in 64ths of a cell.
    pub(crate) beside_cells: [i32; 3],
}

fn of(placement: LayoutPlacement) -> Seen {
    Seen {
        id: placement.id,
        owner: placement.owner_id,
        rect: placement.rect,
        content: placement.content_rect,
        clip: placement.inherited_clip,
        shown: placement.clipped_rect,
        visible: placement.visible,
        offset: placement.scroll_offset,
        extent: placement.scroll_extent,
        is_overlay: placement.is_overlay,
        z_index: placement.z_index,
        beside_cells: [placement.paint_lift, placement.column_shift, placement.row_shift],
    }
}

/// Every box of `placements`, in their order.
pub(crate) fn all(placements: &LayoutPlacements) -> Vec<Seen> {
    (0..placements.len()).filter_map(|index| placements.at(index)).map(of).collect()
}

/// The same before it is rounded to cells, where layout is solved in finer units.
pub(crate) fn in_units(placements: &LayoutPlacements) -> Vec<Seen> {
    let exact = |index| placements.exact_at(index).or_else(|| placements.at(index));
    (0..placements.len()).filter_map(exact).map(of).collect()
}

/// A placement that only some of the questions about `placements` know as it is.
pub(crate) fn told_otherwise(placements: &LayoutPlacements) -> Option<String> {
    let shown = |index: &usize| placements.at(*index).is_some_and(|place| place.visible);
    let shown: Vec<usize> = (0..placements.len()).filter(shown).collect();
    if placements.in_view() != shown {
        return Some(format!("in view {:?}, visible {shown:?}", placements.in_view()));
    }
    let lost = (0..placements.len()).find(|index| {
        let place = placements.at(*index).expect("a placement");
        !place.is_overlay && placements.index_of(place.id) != Some(*index)
    })?;
    Some(format!("box {lost} is not found by its id"))
}

/// The first box of `result` that `fresh` has differently in any way, its lines and its place in
/// units included.
pub(crate) fn other_than(result: &LayoutResult, fresh: &LayoutResult) -> Option<String> {
    let all = |placements: &LayoutPlacements, at: usize| {
        (
            placements.at(at),
            placements.exact_at(at),
            placements.parts_at(at),
            placements.exact_parts_at(at),
        )
    };
    let (held, wanted) = (&result.placements, &fresh.placements);
    let other = (0..held.len().max(wanted.len())).find(|at| all(held, *at) != all(wanted, *at));
    if let Some(at) = other {
        let (held, wanted) = (all(held, at), all(wanted, at));
        return Some(format!("box {at}:\n  product {held:?}\n  from nothing {wanted:?}"));
    }
    let (held, wanted) = (held.scroll_anchors(), wanted.scroll_anchors());
    (held != wanted).then(|| format!("anchors:\n  product {held:?}\n  from nothing {wanted:?}"))
}
