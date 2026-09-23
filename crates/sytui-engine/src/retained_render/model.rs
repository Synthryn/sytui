use sytui_protocol::NodeId;

use crate::style_ir::StyleIR;
use crate::{PaintRect, RgbaSurface};

#[derive(Clone, Debug)]
pub(super) struct PlacementPaint {
    pub(super) placement: crate::LayoutPlacement,
    pub(super) node_id: NodeId,
    pub(super) style: StyleIR,
    pub(super) bounds: PaintRect,
    pub(super) content_bounds: PaintRect,
    pub(super) clip: Option<PaintRect>,
}

pub(super) struct RasterizedContext {
    pub(super) source_order: usize,
    pub(super) z_index: i32,
    pub(super) visible: Option<PaintRect>,
    pub(super) opacity_orders: Vec<u64>,
    pub(super) surface: RgbaSurface,
}

pub(super) struct DirectRasterGroup<'a> {
    pub(super) context: crate::PaintContextId,
    pub(super) z_index: i32,
    pub(super) source_order: usize,
    pub(super) bounds: PaintRect,
    pub(super) entries: Vec<crate::PaintOrderEntry<'a>>,
}

pub(super) fn paint_rect(rect: crate::PixelRect) -> PaintRect {
    PaintRect::new(rect.x(), rect.y(), rect.width(), rect.height())
}

pub(super) fn intersect_rect(left: PaintRect, right: PaintRect) -> Option<PaintRect> {
    let left_right = i64::from(left.x).checked_add(i64::from(left.width))?;
    let right_right = i64::from(right.x).checked_add(i64::from(right.width))?;
    let left_bottom = i64::from(left.y).checked_add(i64::from(left.height))?;
    let right_bottom = i64::from(right.y).checked_add(i64::from(right.height))?;
    let x = left.x.max(right.x);
    let y = left.y.max(right.y);
    let max_x = left_right.min(right_right);
    let max_y = left_bottom.min(right_bottom);
    if max_x <= i64::from(x) || max_y <= i64::from(y) {
        return None;
    }
    Some(PaintRect::new(
        x,
        y,
        u32::try_from(max_x.checked_sub(i64::from(x))?).ok()?,
        u32::try_from(max_y.checked_sub(i64::from(y))?).ok()?,
    ))
}

pub(super) fn union_rect(left: Option<PaintRect>, right: Option<PaintRect>) -> Option<PaintRect> {
    match (left, right) {
        (None, value) | (value, None) => value,
        (Some(left), Some(right)) => {
            let left_right = i64::from(left.x) + i64::from(left.width);
            let right_right = i64::from(right.x) + i64::from(right.width);
            let left_bottom = i64::from(left.y) + i64::from(left.height);
            let right_bottom = i64::from(right.y) + i64::from(right.height);
            let x = left.x.min(right.x);
            let y = left.y.min(right.y);
            Some(PaintRect::new(
                x,
                y,
                u32::try_from(left_right.max(right_right) - i64::from(x)).ok()?,
                u32::try_from(left_bottom.max(right_bottom) - i64::from(y)).ok()?,
            ))
        }
    }
}

pub(super) fn contains_rect(container: PaintRect, value: PaintRect) -> bool {
    let container_right = i64::from(container.x) + i64::from(container.width);
    let container_bottom = i64::from(container.y) + i64::from(container.height);
    let value_right = i64::from(value.x) + i64::from(value.width);
    let value_bottom = i64::from(value.y) + i64::from(value.height);
    i64::from(value.x) >= i64::from(container.x)
        && i64::from(value.y) >= i64::from(container.y)
        && value_right <= container_right
        && value_bottom <= container_bottom
}

pub(super) fn source_crop(
    bounds: PaintRect,
    visible: PaintRect,
) -> Option<crate::GraphicsFrameCrop> {
    if visible == bounds {
        return None;
    }
    let x = u32::try_from(i64::from(visible.x).checked_sub(i64::from(bounds.x))?).ok()?;
    let y = u32::try_from(i64::from(visible.y).checked_sub(i64::from(bounds.y))?).ok()?;
    Some(crate::GraphicsFrameCrop::new(x, y, visible.width, visible.height))
}

pub(super) fn resource_generation(surface: &RgbaSurface) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    for byte in surface.data() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(1_099_511_628_211);
    }
    let hash = hash ^ u64::from(surface.width()).rotate_left(17) ^ u64::from(surface.height());
    if hash == 0 { 1 } else { hash }
}
