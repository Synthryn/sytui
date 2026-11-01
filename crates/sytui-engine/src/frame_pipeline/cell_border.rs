use super::{FramePipelineError, empty_surface_frame};
use crate::{EngineError, LayoutPlacement, LayoutRect, PaintSurface, UnicodeProfile, VisualLayer};

/// Paint the cell approximation after the node background and before its children.
pub(super) fn append(
    surfaces: &mut Vec<PaintSurface>,
    node: &crate::node::RetainedNode,
    placement: &LayoutPlacement,
    layer: VisualLayer,
    profile: UnicodeProfile,
) -> Result<(), FramePipelineError> {
    let Some(color) = crate::render::compact_border_style_for_node(node) else {
        return Ok(());
    };
    let Some(clip) = placement.clipped_rect else {
        return Ok(());
    };
    // Cell layout reserves border space only for authored widths; color alone must not cover content.
    let widths = crate::retained_render::style_border_widths(node, 0)?;
    if widths.top == 0 && widths.right == 0 && widths.bottom == 0 && widths.left == 0 {
        return Ok(());
    }
    let bounds = placement.rect;
    let top = widths.top.min(bounds.height);
    let bottom = widths.bottom.min(bounds.height.saturating_sub(top));
    let left = widths.left.min(bounds.width);
    let right = widths.right.min(bounds.width.saturating_sub(left));
    let middle = bounds.height.saturating_sub(top).saturating_sub(bottom);
    // Non-overlapping edges bound overdraw by the node's own rectangle, even for tiny boxes.
    let edges = [
        LayoutRect { x: bounds.x, y: bounds.y, width: bounds.width, height: top },
        LayoutRect {
            x: bounds.x,
            y: offset(bounds.y, bounds.height.saturating_sub(bottom))?,
            width: bounds.width,
            height: bottom,
        },
        LayoutRect { x: bounds.x, y: offset(bounds.y, top)?, width: left, height: middle },
        LayoutRect {
            x: offset(bounds.x, bounds.width.saturating_sub(right))?,
            y: offset(bounds.y, top)?,
            width: right,
            height: middle,
        },
    ];
    let frame = empty_surface_frame(profile)?;
    for edge in edges {
        if edge.width == 0 || edge.height == 0 {
            continue;
        }
        surfaces.push(
            PaintSurface::new(
                frame.clone(),
                layer,
                u64::try_from(placement.source_order).unwrap_or(u64::MAX),
            )
            .with_z_index(placement.z_index)
            .with_origin(bounds.x, bounds.y)
            .with_background(edge, color)
            .with_background_clip(clip.into()),
        );
    }
    Ok(())
}

fn offset(origin: i32, distance: u32) -> Result<i32, FramePipelineError> {
    i32::try_from(distance).ok().and_then(|distance| origin.checked_add(distance)).ok_or_else(
        || {
            FramePipelineError::Engine(EngineError::invalid_input(
                "cell border coordinate exceeds the retained geometry range",
            ))
        },
    )
}
