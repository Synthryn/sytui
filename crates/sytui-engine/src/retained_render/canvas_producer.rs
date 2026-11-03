use super::{model::PlacementPaint, rich_nodes::RichPaintNodes};
use crate::{
    FramePipelineError, PaintNode, StackingMetadata,
    paint::{Path, PathCommand},
};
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
            crate::paint::canvas_path::decode(bytes.as_bytes(), record.content_bounds).ok()
        }
        _ => None,
    };
    let mut paths = decoded.unwrap_or_default();
    if paths.iter_mut().any(|path| {
        scale_path(path, |value| record.scale.signed_px(value));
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
        body.push(PaintNode::Path(path), budget)?;
    }
    Ok(())
}

pub(super) fn scale_path(path: &mut Path, scale: impl Fn(i32) -> i32) {
    for command in &mut path.commands {
        *command = match *command {
            PathCommand::MoveTo(x, y) => PathCommand::MoveTo(scale(x), scale(y)),
            PathCommand::LineTo(x, y) => PathCommand::LineTo(scale(x), scale(y)),
            PathCommand::QuadTo(cx, cy, x, y) => {
                PathCommand::QuadTo(scale(cx), scale(cy), scale(x), scale(y))
            }
            PathCommand::CubicTo(c1x, c1y, c2x, c2y, x, y) => PathCommand::CubicTo(
                scale(c1x),
                scale(c1y),
                scale(c2x),
                scale(c2y),
                scale(x),
                scale(y),
            ),
            PathCommand::Close => PathCommand::Close,
        };
    }
    if let Some(stroke) = &mut path.stroke {
        stroke.width = scale(stroke.width);
    }
}
