use super::{model::PlacementPaint, rich_nodes::RichPaintNodes};
use crate::{FramePipelineError, PaintNode, Path, PathCommand, StackingMetadata};
use sytui_protocol::PropertyValue;

pub(super) fn append(
    state: &crate::EngineState,
    record: &PlacementPaint,
    stacking: StackingMetadata,
    body: &mut RichPaintNodes,
    budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<(), FramePipelineError> {
    let node = &state.nodes[&record.node_id];
    if node.kind != crate::NodeKind::View {
        return Ok(());
    }
    let Some(value) = node.properties.get(crate::rich_media::CANVAS_PATHS) else {
        return Ok(());
    };
    let decoded = match value {
        PropertyValue::Bytes(bytes) => {
            crate::canvas_path::decode(bytes.as_bytes(), record.content_bounds).ok()
        }
        _ => None,
    };
    let mut paths = decoded.unwrap_or_default();
    let down = |value| record.scale.signed_px(value);
    // A canvas is 8 logical pixels per cell across, so its drawing spans the cell box whatever
    // the shape of a cell; `px` alone would scale both axes by the cell height.
    let columns = i64::from(record.placement.content_rect.width);
    let across = |value: i32| {
        if !record.pixel || columns <= 0 {
            return down(value);
        }
        scaled(value, record.content_bounds.width, columns * 8)
    };
    // `contain` scales both axes by the smaller factor and centres the drawing, so that
    // circles stay round on any cell shape.
    let rows = i64::from(record.placement.content_rect.height);
    let contain = record.pixel
        && columns > 0
        && rows > 0
        && matches!(
            node.properties.get(crate::rich_media::CANVAS_FIT),
            Some(PropertyValue::Text(fit)) if fit.as_str() == "contain"
        );
    let (extent, logical) = {
        let (width, height) = (record.content_bounds.width, record.content_bounds.height);
        let (logical_width, logical_height) = (columns * 8, rows * 16);
        if i64::from(width) * logical_height <= i64::from(height) * logical_width {
            (width, logical_width)
        } else {
            (height, logical_height)
        }
    };
    let even = |value| scaled(value, extent, logical);
    // Path coordinates are 1/256 of a pixel.
    let margin = |room: u32, units: i64| {
        let fixed = |length: i64| i32::try_from(length.saturating_mul(256)).unwrap_or(i32::MAX);
        (fixed(i64::from(room)) - even(fixed(units))) / 2
    };
    let left = margin(record.content_bounds.width, columns * 8);
    let top = margin(record.content_bounds.height, rows * 16);
    if paths.iter_mut().any(|path| {
        if contain {
            scale_path(path, |x| even(x) + left, |y| even(y) + top, even);
        } else {
            scale_path(path, across, down, down);
        }
        path.validate().is_err()
    }) {
        paths.clear();
    }
    if paths.is_empty() {
        paths.push(Path::new(record.content_bounds, Vec::new()));
    }
    if !state.has_cell_fallback(record.node_id)
        && let Some(PropertyValue::Text(alt)) = node.properties.get(crate::rich_media::CANVAS_ALT)
    {
        let alt: String = alt.as_str().chars().take(4096).collect();
        // Without graphics and without an author's fallback the drawing is a block picture.
        if !record.pixel
            && !node.resolved_ascii
            && let PropertyValue::Bytes(bytes) = value
            && let Some(blocks) = super::block_picture::of_paths(
                &state.decoded_images,
                bytes.as_bytes(),
                &paths,
                record.content_bounds,
            )
            && let Ok(resource) = crate::PaintResourceRef::image(1, 1)
        {
            let mut image =
                crate::Image::new(resource, record.content_bounds).with_stacking(stacking);
            image.alt = Some(alt);
            image.decoded = Some(blocks);
            return body.push(PaintNode::Image(image), budget);
        }
        paths[0].alt = Some(alt);
    }
    for mut path in paths {
        path.stacking = stacking;
        body.push_path(path, budget)?;
    }
    Ok(())
}

/// `value` times `extent / logical`, rounded half away from zero.
fn scaled(value: i32, extent: u32, logical: i64) -> i32 {
    let magnitude =
        (i64::from(value.unsigned_abs()) * i64::from(extent) + logical / 2) / logical.max(1);
    let magnitude = i32::try_from(magnitude).unwrap_or(i32::MAX);
    if value < 0 { -magnitude } else { magnitude }
}

/// Map x coordinates by `across`, y coordinates by `down` and the stroke width by `stroke_width`.
pub(super) fn scale_path(
    path: &mut Path,
    across: impl Fn(i32) -> i32,
    down: impl Fn(i32) -> i32,
    stroke_width: impl Fn(i32) -> i32,
) {
    for command in &mut path.commands {
        *command = match *command {
            PathCommand::MoveTo(x, y) => PathCommand::MoveTo(across(x), down(y)),
            PathCommand::LineTo(x, y) => PathCommand::LineTo(across(x), down(y)),
            PathCommand::QuadTo(cx, cy, x, y) => {
                PathCommand::QuadTo(across(cx), down(cy), across(x), down(y))
            }
            PathCommand::CubicTo(c1x, c1y, c2x, c2y, x, y) => PathCommand::CubicTo(
                across(c1x),
                down(c1y),
                across(c2x),
                down(c2y),
                across(x),
                down(y),
            ),
            PathCommand::Close => PathCommand::Close,
        };
    }
    if let Some(stroke) = &mut path.stroke {
        stroke.width = stroke_width(stroke.width);
    }
}
