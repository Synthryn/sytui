use super::{canvas_producer::scale_path, model::PlacementPaint, rich_nodes::RichPaintNodes};
use crate::{FramePipelineError, PaintColor, PaintRect, Path, StackingMetadata};
use sytui_protocol::PropertyValue;

/// Side of the square grid icon artwork is drawn on.
const ICON_GRID: i64 = 24;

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
    let Some(PropertyValue::Text(name)) = node.properties.get(crate::rich_media::ICON_NAME) else {
        return Ok(());
    };
    let bounds = record.content_bounds;
    let side = bounds.width.min(bounds.height);
    let square = PaintRect::new(
        bounds.x.saturating_add(i32::try_from((bounds.width - side) / 2).unwrap_or(i32::MAX)),
        bounds.y.saturating_add(i32::try_from((bounds.height - side) / 2).unwrap_or(i32::MAX)),
        side,
        side,
    );
    // Where no color is declared, the artwork takes what the terminal's own text is assumed to
    // be, as pixel text does. Cells draw the glyph with the node's text style instead.
    let color = if node.resolved_foreground.is_none() {
        let ((red, green, blue), _) = super::text::assumed_defaults(state.dark_scheme());
        PaintColor { red, green, blue, alpha: u8::MAX, palette: None }
    } else {
        record.style.paint().foreground()
    };
    let mut path =
        crate::path(name.as_str(), square, color).unwrap_or_else(|| Path::new(bounds, Vec::new()));
    let scale = |value: i32| {
        let scaled = (i64::from(value) * i64::from(side) + ICON_GRID / 2) / ICON_GRID;
        i32::try_from(scaled).unwrap_or(i32::MAX)
    };
    scale_path(&mut path, scale, scale);
    // Cell summaries use the whole reserved box, not the fitted square.
    if !state.has_cell_fallback(record.node_id) {
        path.alt = Some(label(node, name.as_str()));
    }
    path.stacking = stacking;
    body.push_path(path, budget)?;
    Ok(())
}

pub(crate) fn label(node: &crate::node::RetainedNode, name: &str) -> String {
    if let Some(PropertyValue::Text(label)) = node.properties.get(crate::rich_media::ICON_LABEL)
        && !label.as_str().is_empty()
    {
        return label
            .as_str()
            .chars()
            .filter(char::is_ascii)
            .filter(|c| !c.is_ascii_control())
            .take(128)
            .collect();
    }
    format!(
        "[{}]",
        name.chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
            .take(64)
            .collect::<String>()
    )
}
