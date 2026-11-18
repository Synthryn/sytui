use super::{model::PlacementPaint, rich_nodes::RichPaintNodes};
use crate::{FramePipelineError, Path, PathCommand, StackingMetadata};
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
        let logical = columns * 8;
        let scaled = (i64::from(value.unsigned_abs()) * i64::from(record.content_bounds.width)
            + logical / 2)
            / logical;
        let magnitude = i32::try_from(scaled).unwrap_or(i32::MAX);
        if value < 0 { -magnitude } else { magnitude }
    };
    if paths.iter_mut().any(|path| {
        scale_path(path, across, down);
        path.validate().is_err()
    }) {
        paths.clear();
    }
    if paths.is_empty() {
        paths.push(Path::new(record.content_bounds, Vec::new()));
    }
    if !state.has_cell_fallback(record.node_id) {
        if let Some(PropertyValue::Text(alt)) = node.properties.get(crate::rich_media::CANVAS_ALT) {
            paths[0].alt = Some(alt.as_str().chars().take(4096).collect());
        }
    }
    for mut path in paths {
        path.stacking = stacking;
        body.push_path(path, budget)?;
    }
    Ok(())
}

/// Scale x coordinates by `across`, y coordinates and the stroke width by `down`.
#[expect(
    clippy::similar_names,
    reason = "path control points and color channels use the conventional parallel short names"
)]
pub(super) fn scale_path(path: &mut Path, across: impl Fn(i32) -> i32, down: impl Fn(i32) -> i32) {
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
        stroke.width = down(stroke.width);
    }
}
