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
struct Rest {
    offset: u32,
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
    let rests: Vec<Rest> = placements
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
        .collect();
    let at = i64::from(wanted);
    if rests.iter().filter_map(|rest| rest.fills).any(|(from, to)| (from..=to).contains(&at)) {
        return wanted;
    }
    let nearest = |keep: &dyn Fn(u32) -> bool| {
        rests
            .iter()
            .map(|rest| rest.offset)
            .filter(|offset| keep(*offset))
            .min_by_key(|offset| (offset.abs_diff(wanted), *offset))
    };
    let Some(closest) = nearest(&|_| true) else { return wanted };
    if !container.scroll_style.snap.mandatory {
        let near = i64::from(closest.abs_diff(wanted)) * PROXIMITY_SHARE
            <= i64::from(axis.port(container));
        return if near { closest } else { wanted };
    }
    let onward = match heading {
        Heading::Forward(base) if closest <= base => nearest(&|offset| offset > base),
        Heading::Back(base) if closest >= base => nearest(&|offset| offset < base),
        _ => None,
    };
    onward.unwrap_or(closest)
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
    let (start, length, port_start, before, after, lead, trail) = match axis {
        ScrollAxis::Rows => (
            placement.rect.y,
            placement.rect.height,
            container.content_rect.y,
            margin.top,
            margin.bottom,
            padding.top,
            padding.bottom,
        ),
        ScrollAxis::Columns => (
            placement.rect.x,
            placement.rect.width,
            container.content_rect.x,
            margin.left,
            margin.right,
            padding.left,
            padding.right,
        ),
    };
    let origin = i64::from(start) - i64::from(port_start) + i64::from(axis.offset(container));
    let from = origin - i64::from(before) - i64::from(lead);
    let to = origin + i64::from(length) + i64::from(after) + i64::from(trail)
        - i64::from(axis.port(container));
    let offset = match align {
        LayoutSnapAlign::Start => from,
        LayoutSnapAlign::Center => (from + to).div_euclid(2),
        LayoutSnapAlign::End => to,
    };
    Rest {
        offset: clamp_offset(offset, axis.reach(container)),
        fills: (to > from).then_some((from, to)),
    }
}
