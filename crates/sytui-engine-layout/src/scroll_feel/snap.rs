//! Where a container that snaps comes to rest (CSS Scroll Snap).

use super::axis::clamp_offset;
use super::{Index, ScrollAxis};
use crate::{LayoutPlacement, LayoutSnapAlign, MAX_FOCUS_DEPTH};

/// `scroll-snap-type: proximity` reaches this share of the container, as in Chrome.
const PROXIMITY_SHARE: i64 = 3;

/// The way a gesture moves a container.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Heading {
    /// To an exact place: the nearest box wins.
    Any,
    /// Away from this offset, toward the end or the start: the next box wins over staying.
    Forward(u32),
    Back(u32),
}

impl Heading {
    pub(super) const fn from(base: u32, offset: u32) -> Self {
        if offset < base { Self::Back(base) } else { Self::Forward(base) }
    }
}

/// One box a container snaps to, as offsets of the container.
pub(super) struct Rest {
    pub(super) id: u64,
    pub(super) offset: u32,
    /// The offsets at which a box longer than the container fills it.
    fills: Option<(i64, i64)>,
}

/// `wanted`, or the offset at which `container` comes to rest near it.
pub(super) fn snapped(
    placements: &[LayoutPlacement],
    index: &Index<'_>,
    container: &LayoutPlacement,
    axis: ScrollAxis,
    wanted: u32,
    heading: Heading,
) -> u32 {
    if !axis.snaps(container) {
        return wanted;
    }
    nearest(&rests(placements, index, container, axis), container, axis, wanted, heading)
}

/// The boxes `container` snaps to along `axis`.
pub(super) fn rests(
    placements: &[LayoutPlacement],
    index: &Index<'_>,
    container: &LayoutPlacement,
    axis: ScrollAxis,
) -> Vec<Rest> {
    placements
        .iter()
        .filter(|placement| !placement.is_overlay)
        .filter_map(|placement| {
            let align = match axis {
                ScrollAxis::Rows => placement.scroll_style.snap.block,
                ScrollAxis::Columns => placement.scroll_style.snap.inline,
            }?;
            snaps_in(index, placement, container.id)
                .then(|| rest(container, placement, axis, align))
        })
        .collect()
}

/// `wanted`, or the offset of the box in `rests` that wins from there.
pub(super) fn nearest(
    rests: &[Rest],
    container: &LayoutPlacement,
    axis: ScrollAxis,
    wanted: u32,
    heading: Heading,
) -> u32 {
    let at = i64::from(wanted);
    if rests.iter().filter_map(|rest| rest.fills).any(|(from, to)| (from..=to).contains(&at)) {
        return wanted;
    }
    let closest_to = |keep: &dyn Fn(u32) -> bool| {
        rests
            .iter()
            .map(|rest| rest.offset)
            .filter(|offset| keep(*offset))
            .min_by_key(|offset| (offset.abs_diff(wanted), *offset))
    };
    let onward = match heading {
        Heading::Forward(base) => closest_to(&|offset| offset > base),
        Heading::Back(base) => closest_to(&|offset| offset < base),
        Heading::Any => closest_to(&|_| true),
    };
    if container.scroll_style.snap.mandatory {
        return onward.or_else(|| closest_to(&|_| true)).unwrap_or(wanted);
    }
    let near = |offset: &u32| {
        i64::from(offset.abs_diff(wanted)) * PROXIMITY_SHARE <= i64::from(axis.port(container))
    };
    onward.filter(near).unwrap_or(wanted)
}

/// Whether the scroll container nearest around `placement` is `container`.
fn snaps_in(index: &Index<'_>, placement: &LayoutPlacement, container: u64) -> bool {
    let mut at = placement.owner_id;
    for _ in 0..MAX_FOCUS_DEPTH {
        let Some(owner) = at.and_then(|owner| index.get(&owner)) else { return false };
        if owner.id == container {
            return true;
        }
        if owner.scroll_axes.rows || owner.scroll_axes.columns {
            return false;
        }
        at = owner.owner_id;
    }
    false
}

fn rest(
    container: &LayoutPlacement,
    placement: &LayoutPlacement,
    axis: ScrollAxis,
    align: LayoutSnapAlign,
) -> Rest {
    let (margin, padding) = (placement.scroll_style.margin, container.scroll_style.padding);
    // Boxes come to rest against the padding box, less the scroll padding.
    let own = container.padding;
    let (start, length, port_start, before, after, lead, trail) = match axis {
        ScrollAxis::Rows => (
            placement.rect.y,
            placement.rect.height,
            container.content_rect.y,
            margin.top,
            margin.bottom,
            i64::from(padding.top) - i64::from(own.top),
            i64::from(padding.bottom) - i64::from(own.bottom),
        ),
        ScrollAxis::Columns => (
            placement.rect.x,
            placement.rect.width,
            container.content_rect.x,
            margin.left,
            margin.right,
            i64::from(padding.left) - i64::from(own.left),
            i64::from(padding.right) - i64::from(own.right),
        ),
    };
    let origin = i64::from(start) - i64::from(port_start) + i64::from(axis.offset(container));
    let from = origin - i64::from(before) - lead;
    let to =
        origin + i64::from(length) + i64::from(after) + trail - i64::from(axis.port(container));
    let offset = match align {
        LayoutSnapAlign::Start => from,
        LayoutSnapAlign::Center => (from + to).div_euclid(2),
        LayoutSnapAlign::End => to,
    };
    Rest {
        id: placement.id,
        offset: clamp_offset(offset, axis.reach(container)),
        fills: (to > from).then_some((from, to)),
    }
}
