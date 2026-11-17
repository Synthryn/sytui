use crate::{GraphicsFramePlan, PaintRect};

pub(super) fn damage_regions(
    previous: Option<&GraphicsFramePlan>,
    current: &GraphicsFramePlan,
) -> Vec<PaintRect> {
    let mut damage = Vec::new();
    let previous = previous.map_or(&[][..], GraphicsFramePlan::placements);
    for old in previous {
        let next = current.placements().iter().find(|placement| placement.id() == old.id());
        if next.is_none_or(|next| {
            next.resource() != old.resource()
                || next.destination() != old.destination()
                || next.visible_destination() != old.visible_destination()
                || next.crop() != old.crop()
                || next.z_index() != old.z_index()
                || next.source_order() != old.source_order()
        }) {
            if let Some(bounds) = old.visible_destination() {
                push_damage(&mut damage, bounds);
            }
        }
    }
    for next in current.placements() {
        let old = previous.iter().find(|placement| placement.id() == next.id());
        if old.is_none_or(|old| {
            old.resource() != next.resource()
                || old.destination() != next.destination()
                || old.visible_destination() != next.visible_destination()
                || old.crop() != next.crop()
                || old.z_index() != next.z_index()
                || old.source_order() != next.source_order()
        }) {
            if let Some(bounds) = next.visible_destination() {
                push_damage(&mut damage, bounds);
            }
        }
    }
    coalesce_damage(damage)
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

fn push_damage(damage: &mut Vec<PaintRect>, rect: PaintRect) {
    if !damage.contains(&rect) {
        damage.push(rect);
    }
}

pub(super) fn coalesce_damage(mut damage: Vec<PaintRect>) -> Vec<PaintRect> {
    damage.sort_by_key(|rect| (rect.y, rect.x, rect.width, rect.height));
    let mut index = 0;
    while index < damage.len() {
        let mut merged = false;
        for next in index.saturating_add(1)..damage.len() {
            if damage_touches(damage[index], damage[next]) {
                damage[index] = union_damage(damage[index], damage[next]);
                damage.remove(next);
                merged = true;
                break;
            }
        }
        if !merged {
            index = index.saturating_add(1);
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
