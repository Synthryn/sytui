use std::collections::BTreeMap;

use crate::{GraphicsFramePlacement, GraphicsFramePlan, PaintRect};

pub(super) fn damage_regions(
    previous: Option<&GraphicsFramePlan>,
    current: &GraphicsFramePlan,
) -> Vec<PaintRect> {
    let mut damage = Vec::new();
    let previous = previous.map_or(&[][..], GraphicsFramePlan::placements);
    let current = current.placements();
    for (side, other) in [(previous, current), (current, previous)] {
        let twins: BTreeMap<u64, &GraphicsFramePlacement> =
            other.iter().map(|placement| (placement.id(), placement)).collect();
        for placement in side {
            let twin = twins.get(&placement.id());
            if twin.is_none_or(|twin| changed(placement, twin))
                && let Some(bounds) = placement.visible_destination()
            {
                damage.push(bounds);
            }
        }
    }
    coalesce_damage(damage)
}

fn changed(left: &GraphicsFramePlacement, right: &GraphicsFramePlacement) -> bool {
    left.resource() != right.resource()
        || left.destination() != right.destination()
        || left.visible_destination() != right.visible_destination()
        || left.crop() != right.crop()
        || left.z_index() != right.z_index()
        || left.source_order() != right.source_order()
}

pub(super) fn placement_damage_bounds(
    previous: Option<&GraphicsFramePlan>,
    current: &GraphicsFramePlan,
) -> Option<PaintRect> {
    let mut bounds = None;
    for placement in previous
        .into_iter()
        .flat_map(GraphicsFramePlan::placements)
        .chain(current.placements().iter())
    {
        let Some(visible) = placement.visible_destination() else { continue };
        bounds = Some(match bounds {
            Some(bounds) => union_damage(bounds, visible),
            None => visible,
        });
    }
    bounds
}

/// The regions compared with each other for the two that cost least to join. A page that changes as
/// a whole has thousands; the work grows with the cube of their number.
const MAX_COMPARED: usize = 64;

/// Joins what touches, and then the regions whose union is smallest until few enough are left.
pub(super) fn coalesce_damage(mut damage: Vec<PaintRect>) -> Vec<PaintRect> {
    damage.sort_unstable_by_key(|rect| (rect.y, rect.x, rect.width, rect.height));
    damage.dedup();
    if damage.len() > MAX_COMPARED {
        // Neighbours in reading order.
        let run = damage.len().div_ceil(MAX_COMPARED);
        damage =
            damage.chunks(run).filter_map(|run| run.iter().copied().reduce(union_damage)).collect();
    }
    let mut index = 0;
    while index < damage.len() {
        let region = damage[index];
        if let Some(next) =
            damage[index + 1..].iter().position(|next| damage_touches(region, *next))
        {
            damage[index] = union_damage(region, damage.remove(index + 1 + next));
        } else {
            index += 1;
        }
    }
    while damage.len() > crate::MAX_GRAPHICS_FRAME_DAMAGE_REGIONS {
        let mut best = (0_usize, 1_usize, u128::MAX);
        for left in 0..damage.len() {
            for right in left.saturating_add(1)..damage.len() {
                let merged = union_damage(damage[left], damage[right]);
                let area = u128::from(merged.width) * u128::from(merged.height);
                if area < best.2 {
                    best = (left, right, area);
                }
            }
        }
        let (left, right, _) = best;
        damage[left] = union_damage(damage[left], damage[right]);
        damage.remove(right);
    }
    damage.sort_by_key(|rect| (rect.y, rect.x, rect.width, rect.height));
    damage
}

fn damage_touches(left: PaintRect, right: PaintRect) -> bool {
    let left_right = i64::from(left.x) + i64::from(left.width);
    let right_right = i64::from(right.x) + i64::from(right.width);
    let left_bottom = i64::from(left.y) + i64::from(left.height);
    let right_bottom = i64::from(right.y) + i64::from(right.height);
    i64::from(left.x) <= right_right
        && i64::from(right.x) <= left_right
        && i64::from(left.y) <= right_bottom
        && i64::from(right.y) <= left_bottom
}

fn union_damage(left: PaintRect, right: PaintRect) -> PaintRect {
    let x = i64::from(left.x).min(i64::from(right.x));
    let y = i64::from(left.y).min(i64::from(right.y));
    let right_edge = (i64::from(left.x) + i64::from(left.width))
        .max(i64::from(right.x) + i64::from(right.width));
    let bottom = (i64::from(left.y) + i64::from(left.height))
        .max(i64::from(right.y) + i64::from(right.height));
    PaintRect::new(
        i32::try_from(x).unwrap_or(if x.is_negative() { i32::MIN } else { i32::MAX }),
        i32::try_from(y).unwrap_or(if y.is_negative() { i32::MIN } else { i32::MAX }),
        u32::try_from(right_edge.saturating_sub(x)).unwrap_or(u32::MAX),
        u32::try_from(bottom.saturating_sub(y)).unwrap_or(u32::MAX),
    )
}
