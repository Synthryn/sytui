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

fn of(placement: &LayoutPlacement) -> Seen {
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
    placements.iter().map(of).collect()
}

/// The same before it is rounded to cells, where layout is solved in finer units.
pub(crate) fn in_units(placements: &LayoutPlacements) -> Vec<Seen> {
    placements.exact().map_or_else(|| all(placements), |(_, exact)| all(exact))
}

/// The first box of `result` that `fresh` has differently in any way, its lines and its place in
/// units included.
pub(crate) fn other_than(result: &LayoutResult, fresh: &LayoutResult) -> Option<String> {
    let (held, wanted) = (&result.placements, &fresh.placements);
    let exact = |placements: &LayoutPlacements, at: usize| {
        placements.exact().and_then(|(_, exact)| exact.get(at).copied())
    };
    let parts = |placements: &LayoutPlacements, at: usize| {
        let id = placements.get(at)?.id;
        let exact = placements.exact().and_then(|(_, exact)| exact.fragments(id).cloned());
        Some((placements.fragments(id).cloned(), exact))
    };
    let at = (0..held.len().max(wanted.len())).find(|at| {
        held.get(*at) != wanted.get(*at)
            || exact(held, *at) != exact(wanted, *at)
            || parts(held, *at) != parts(wanted, *at)
    })?;
    let tell = |placements: &LayoutPlacements| {
        format!(
            "{:?}, {:?}, {:?}",
            placements.get(at),
            exact(placements, at),
            parts(placements, at)
        )
    };
    Some(format!("box {at}:\n  product {}\n  from nothing {}", tell(held), tell(wanted)))
}
