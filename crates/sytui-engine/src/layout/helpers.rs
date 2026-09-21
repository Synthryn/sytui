use std::collections::BTreeSet;

use super::limits::LayoutError;
use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutInsets, LayoutJustify, LayoutLength, LayoutNode,
    LayoutOverflow, LayoutPosition, LayoutPositionInsets, LayoutRect, LayoutScrollAxes,
};
use super::rat::{Rat, clamp};
use super::types::Track;

pub(crate) fn intersect(left: Option<LayoutRect>, right: LayoutRect) -> Option<LayoutRect> {
    let left = left?;
    let right_edge = i64::from(right.x) + i64::from(right.width);
    let right_bottom = i64::from(right.y) + i64::from(right.height);
    let left_edge = i64::from(left.x) + i64::from(left.width);
    let left_bottom = i64::from(left.y) + i64::from(left.height);
    let x = i64::from(left.x).max(i64::from(right.x));
    let y = i64::from(left.y).max(i64::from(right.y));
    let end_x = left_edge.min(right_edge);
    let end_y = left_bottom.min(right_bottom);
    if end_x <= x || end_y <= y {
        return None;
    }
    Some(LayoutRect {
        x: i32::try_from(x).ok()?,
        y: i32::try_from(y).ok()?,
        width: u32::try_from(end_x - x).ok()?,
        height: u32::try_from(end_y - y).ok()?,
    })
}

pub(crate) fn is_visible(rect: Option<LayoutRect>) -> bool {
    rect.is_some_and(|rect| rect.width > 0 && rect.height > 0)
}

pub(crate) fn fingerprint_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

pub(crate) fn fingerprint_bool(hash: &mut u64, value: bool) {
    fingerprint_u64(hash, u64::from(value));
}

pub(crate) fn fingerprint_option_u64(hash: &mut u64, value: Option<u64>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_rect(hash: &mut u64, rect: LayoutRect) {
    fingerprint_i32(hash, rect.x);
    fingerprint_i32(hash, rect.y);
    fingerprint_u64(hash, u64::from(rect.width));
    fingerprint_u64(hash, u64::from(rect.height));
}

pub(crate) fn fingerprint_i32(hash: &mut u64, value: i32) {
    fingerprint_u64(hash, u64::from_ne_bytes(i64::from(value).to_ne_bytes()));
}

pub(crate) fn fingerprint_option_u32(hash: &mut u64, value: Option<u32>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, u64::from(value));
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_option_layout_align(hash: &mut u64, value: Option<LayoutAlign>) {
    match value {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_layout_align(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_insets(hash: &mut u64, insets: LayoutInsets) {
    fingerprint_u64(hash, u64::from(insets.top));
    fingerprint_u64(hash, u64::from(insets.right));
    fingerprint_u64(hash, u64::from(insets.bottom));
    fingerprint_u64(hash, u64::from(insets.left));
}

pub(crate) fn fingerprint_layout_axis(hash: &mut u64, axis: LayoutAxis) {
    fingerprint_u64(
        hash,
        match axis {
            LayoutAxis::Row => 0,
            LayoutAxis::Column => 1,
        },
    );
}

pub(crate) fn fingerprint_layout_position(hash: &mut u64, position: LayoutPosition) {
    fingerprint_u64(
        hash,
        match position {
            LayoutPosition::Static => 0,
            LayoutPosition::Relative => 1,
            LayoutPosition::Absolute => 2,
        },
    );
}

pub(crate) fn fingerprint_position_insets(hash: &mut u64, insets: LayoutPositionInsets) {
    for inset in [insets.top, insets.right, insets.bottom, insets.left] {
        match inset {
            LayoutInset::Unset => fingerprint_u64(hash, 0),
            LayoutInset::Auto => fingerprint_u64(hash, 1),
            LayoutInset::Fixed(value) => {
                fingerprint_u64(hash, 2);
                fingerprint_u64(hash, u64::from(value));
            }
            LayoutInset::Percent(value) => {
                fingerprint_u64(hash, 3);
                fingerprint_u64(hash, u64::from(value));
            }
        }
    }
}

pub(crate) fn fingerprint_layout_justify(hash: &mut u64, justify: LayoutJustify) {
    fingerprint_u64(
        hash,
        match justify {
            LayoutJustify::Start => 0,
            LayoutJustify::Center => 1,
            LayoutJustify::End => 2,
            LayoutJustify::SpaceBetween => 3,
            LayoutJustify::SpaceAround => 4,
            LayoutJustify::SpaceEvenly => 5,
        },
    );
}

pub(crate) fn fingerprint_layout_align(hash: &mut u64, align: LayoutAlign) {
    fingerprint_u64(
        hash,
        match align {
            LayoutAlign::Start => 0,
            LayoutAlign::Center => 1,
            LayoutAlign::End => 2,
            LayoutAlign::Stretch => 3,
            LayoutAlign::Baseline => 4,
            LayoutAlign::SpaceBetween => 5,
            LayoutAlign::SpaceAround => 6,
            LayoutAlign::SpaceEvenly => 7,
        },
    );
}

pub(crate) fn fingerprint_layout_overflow(hash: &mut u64, overflow: LayoutOverflow) {
    fingerprint_u64(
        hash,
        match overflow {
            LayoutOverflow::Clip => 0,
            LayoutOverflow::Scroll => 1,
            LayoutOverflow::Visible => 2,
            LayoutOverflow::Hidden => 3,
        },
    );
}

pub(crate) fn fingerprint_option_layout_overflow(hash: &mut u64, overflow: Option<LayoutOverflow>) {
    match overflow {
        Some(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_layout_overflow(hash, value);
        }
        None => fingerprint_u64(hash, 0),
    }
}

pub(crate) fn fingerprint_layout_length(hash: &mut u64, length: LayoutLength) {
    match length {
        LayoutLength::Fixed(value) => {
            fingerprint_u64(hash, 0);
            fingerprint_u64(hash, u64::from(value));
        }
        LayoutLength::Percent(value) => {
            fingerprint_u64(hash, 1);
            fingerprint_u64(hash, u64::from(value));
        }
        LayoutLength::Auto => fingerprint_u64(hash, 2),
        LayoutLength::Flex { grow, shrink } => {
            fingerprint_u64(hash, 3);
            fingerprint_u64(hash, u64::from(grow));
            fingerprint_u64(hash, u64::from(shrink));
        }
    }
}

pub(crate) fn main_margins(insets: LayoutInsets, axis: LayoutAxis) -> (u32, u32) {
    match axis {
        LayoutAxis::Row => (insets.left, insets.right),
        LayoutAxis::Column => (insets.top, insets.bottom),
    }
}

pub(crate) fn main_margins_oriented(
    insets: LayoutInsets,
    axis: LayoutAxis,
    reverse: bool,
) -> (u32, u32) {
    let (before, after) = main_margins(insets, axis);
    if reverse { (after, before) } else { (before, after) }
}

pub(crate) fn main_gap(node: &LayoutNode, axis: LayoutAxis) -> u32 {
    match axis {
        LayoutAxis::Row => node.resolved_column_gap(),
        LayoutAxis::Column => node.resolved_row_gap(),
    }
}

pub(crate) fn node_is_wrapped(node: &LayoutNode) -> bool {
    node.wrap || node.flex_wrap
}

pub(crate) fn effective_cross_align(
    parent: &LayoutNode,
    child: &LayoutNode,
    cross_length: LayoutLength,
) -> LayoutAlign {
    if child.overlay && cross_length == LayoutLength::Auto {
        LayoutAlign::Start
    } else {
        child.align_self.unwrap_or(parent.align)
    }
}

pub(crate) fn overflow_axes(node: &LayoutNode) -> (LayoutOverflow, LayoutOverflow) {
    (node.overflow_x.unwrap_or(node.overflow), node.overflow_y.unwrap_or(node.overflow))
}

pub(crate) fn scroll_axes(node: &LayoutNode) -> LayoutScrollAxes {
    let (horizontal, vertical) = overflow_axes(node);
    let legacy_clip = node.overflow == LayoutOverflow::Clip
        && node.overflow_x.is_none()
        && node.overflow_y.is_none();
    LayoutScrollAxes {
        columns: horizontal.contains() || (legacy_clip && horizontal == LayoutOverflow::Clip),
        rows: vertical.contains() || (legacy_clip && vertical == LayoutOverflow::Clip),
    }
}

pub(crate) fn scrollbar_gutters(node: &LayoutNode) -> (u32, u32) {
    let (horizontal, vertical) = overflow_axes(node);
    (
        if vertical.reserves_scrollbar() { node.scrollbar_width } else { 0 },
        if horizontal.reserves_scrollbar() { node.scrollbar_width } else { 0 },
    )
}

pub(crate) fn clip_for_axes(
    inherited: Option<LayoutRect>,
    content: LayoutRect,
    (horizontal, vertical): (LayoutOverflow, LayoutOverflow),
    reserve_gutter: bool,
) -> Option<LayoutRect> {
    let inherited = inherited?;
    let horizontal = if !reserve_gutter && !horizontal.clips() {
        inherited
    } else {
        intersect(
            Some(inherited),
            LayoutRect {
                x: content.x,
                y: inherited.y,
                width: content.width,
                height: inherited.height,
            },
        )?
    };
    if !reserve_gutter && !vertical.clips() {
        Some(horizontal)
    } else {
        intersect(
            Some(horizontal),
            LayoutRect {
                x: horizontal.x,
                y: content.y,
                width: horizontal.width,
                height: content.height,
            },
        )
    }
}

pub(crate) fn cross_gap(node: &LayoutNode, axis: LayoutAxis) -> u32 {
    match axis {
        LayoutAxis::Row => node.resolved_row_gap(),
        LayoutAxis::Column => node.resolved_column_gap(),
    }
}

pub(crate) fn cross_margins(insets: LayoutInsets, axis: LayoutAxis) -> (u32, u32) {
    match axis {
        LayoutAxis::Row => (insets.top, insets.bottom),
        LayoutAxis::Column => (insets.left, insets.right),
    }
}

/// Return a safe first-line baseline for one flex item.
///
/// Direct measurements are authoritative. A non-wrapped container can safely
/// expose the baseline group of its in-flow children; wrapped containers and
/// non-text leaves intentionally return no evidence because this adapter does
/// not retain enough line/font metrics to choose a later-line or mixed-font
/// baseline without an explicit metric. Missing evidence uses the cross-start
/// fallback in placement. A nested row with an effective center/end alignment
/// also withholds its container baseline because its physical offset is not
/// represented by this bounded metric.
pub(crate) fn track_sum(tracks: &[Track<'_>]) -> Result<Rat, LayoutError> {
    tracks.iter().try_fold(Rat::zero(), |sum, track| sum.add(track.main))
}

pub(crate) fn baseline_target(
    axis: LayoutAxis,
    tracks: &[Track<'_>],
    cross_reverse: bool,
) -> Result<Option<Rat>, LayoutError> {
    if axis != LayoutAxis::Row || cross_reverse {
        return Ok(None);
    }
    tracks.iter().filter(|track| track.align == LayoutAlign::Baseline).try_fold(
        None,
        |maximum, track| {
            let Some(baseline) = track.baseline else { return Ok(maximum) };
            let baseline = baseline.add(Rat::integer(track.cross_before))?;
            Ok(Some(maximum.map_or(baseline, |current: Rat| current.maximum(baseline))))
        },
    )
}

pub(crate) fn gap_total(gap: Rat, item_count: usize) -> Result<Rat, LayoutError> {
    if item_count < 2 {
        return Ok(Rat::zero());
    }
    gap.multiply(Rat::from_i128(
        i128::try_from(item_count - 1).map_err(|_| LayoutError::overflow())?,
        1,
    )?)
}

pub(crate) fn justify_distribution(
    justify: LayoutJustify,
    free: Rat,
    item_count: usize,
) -> Result<(Rat, Rat), LayoutError> {
    if item_count < 2 && matches!(justify, LayoutJustify::SpaceBetween) {
        return Ok((Rat::zero(), Rat::zero()));
    }
    let count =
        Rat::from_i128(i128::try_from(item_count).map_err(|_| LayoutError::overflow())?, 1)?;
    let (leading, between) = match justify {
        LayoutJustify::Center => (free.divide(Rat::integer(2))?, Rat::zero()),
        LayoutJustify::End => (free, Rat::zero()),
        LayoutJustify::SpaceBetween if item_count > 1 => (
            Rat::zero(),
            free.divide(Rat::from_i128(
                i128::try_from(item_count - 1).map_err(|_| LayoutError::overflow())?,
                1,
            )?)?,
        ),
        LayoutJustify::SpaceAround if item_count > 0 => {
            let unit = free.divide(count)?;
            (unit.divide(Rat::integer(2))?, unit)
        }
        LayoutJustify::SpaceEvenly if item_count > 0 => {
            let unit = free.divide(count.add(Rat::integer(1))?)?;
            (unit, unit)
        }
        _ => (Rat::zero(), Rat::zero()),
    };
    Ok((leading, between))
}

pub(crate) fn align_content_distribution(
    align: LayoutAlign,
    free: Rat,
    line_count: usize,
) -> Result<(Rat, Rat, Rat), LayoutError> {
    if line_count == 0 {
        return Ok((Rat::zero(), Rat::zero(), Rat::zero()));
    }
    let count =
        Rat::from_i128(i128::try_from(line_count).map_err(|_| LayoutError::overflow())?, 1)?;
    let result = match align {
        LayoutAlign::Center => (free.divide(Rat::integer(2))?, Rat::zero(), Rat::zero()),
        LayoutAlign::End => (free, Rat::zero(), Rat::zero()),
        LayoutAlign::SpaceBetween if line_count > 1 => (
            Rat::zero(),
            free.divide(Rat::from_i128(
                i128::try_from(line_count - 1).map_err(|_| LayoutError::overflow())?,
                1,
            )?)?,
            Rat::zero(),
        ),
        LayoutAlign::SpaceAround => {
            let unit = free.divide(count)?;
            (unit.divide(Rat::integer(2))?, unit, Rat::zero())
        }
        LayoutAlign::SpaceEvenly => {
            let unit = free.divide(count.add(Rat::integer(1))?)?;
            (unit, unit, Rat::zero())
        }
        LayoutAlign::Stretch => (Rat::zero(), Rat::zero(), free.divide(count)?),
        _ => (Rat::zero(), Rat::zero(), Rat::zero()),
    };
    Ok(result)
}

pub(crate) fn distribute_flex(tracks: &mut [Track<'_>], available: Rat) -> Result<(), LayoutError> {
    let mut active: BTreeSet<usize> = tracks
        .iter()
        .enumerate()
        .filter_map(|(index, track)| {
            (!track.grow.is_zero() || !track.shrink.is_zero()).then_some(index)
        })
        .collect();
    loop {
        let used = track_sum(tracks)?;
        let free = available.subtract(used)?;
        if free.is_zero() || active.is_empty() {
            return Ok(());
        }
        let mut weights = vec![(0_usize, Rat::zero()); tracks.len()];
        let mut total = Rat::zero();
        for index in &active {
            let track = &tracks[*index];
            let weight =
                if free.is_positive() { track.grow } else { track.basis.multiply(track.shrink)? };
            weights[*index] = (*index, weight);
            total = total.add(weight)?;
        }
        if total.is_zero() {
            return Ok(());
        }
        let mut froze = false;
        for (index, weight) in &weights {
            if !active.contains(index) {
                continue;
            }
            let share = free.multiply(*weight)?.divide(total)?;
            let proposed = tracks[*index].main.add(share)?;
            let clamped =
                clamp(proposed, Some(tracks[*index].main_minimum), tracks[*index].main_maximum);
            if clamped != proposed {
                tracks[*index].main = clamped;
                active.remove(index);
                froze = true;
            }
        }
        if !froze {
            for (index, weight) in weights {
                if active.contains(&index) {
                    let share = free.multiply(weight)?.divide(total)?;
                    tracks[index].main = tracks[index].main.add(share)?;
                }
            }
            return Ok(());
        }
    }
}
