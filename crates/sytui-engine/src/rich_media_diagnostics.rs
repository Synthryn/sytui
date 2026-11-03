//! On-demand diagnostics for retained media; rendering remains fail-closed.
use crate::{EngineState, PaintRect};
use sytui_protocol::{NodeId, PropertyValue};

/// One bounded diagnostic, keyed to the retained source rather than a renderer.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RichMediaDiagnostic {
    pub node: NodeId,
    pub code: &'static str,
    pub message: &'static str,
}

pub(crate) fn collect(state: &EngineState) -> Vec<RichMediaDiagnostic> {
    let mut diagnostics = Vec::new();
    for (id, node) in &state.nodes {
        if node.kind != crate::NodeKind::View {
            continue;
        }
        let mut emit =
            |code, message| diagnostics.push(RichMediaDiagnostic { node: *id, code, message });
        if let Some(value) = node.properties.get(crate::rich_media::CANVAS_PATHS) {
            let valid = matches!(value, PropertyValue::Bytes(bytes) if crate::paint::canvas_path::decode(bytes.as_bytes(), PaintRect::new(0,0,0,0)).is_ok());
            if !valid {
                emit(
                    "SYTUI_CANVAS_PATHS_INVALID",
                    "Invalid bounded canvas payload; only its cell summary is available",
                );
            }
        }
        if let Some(value) = node.properties.get(crate::rich_media::ICON_NAME) {
            if !matches!(value, PropertyValue::Text(name) if crate::icons::is_known(name.as_str()))
            {
                emit("SYTUI_ICON_UNKNOWN", "Unknown icon name; only its cell label is available");
            }
        }
        if let Some(PropertyValue::Bytes(bytes)) =
            node.properties.get(crate::rich_media::IMAGE_SOURCE)
        {
            if crate::decode_image(bytes.as_bytes(), crate::ImageDecodeLimits::default()).is_err() {
                emit(
                    "SYTUI_IMAGE_DECODE_FAILED",
                    "Image decoding failed; supply a bounded PNG or JPEG",
                );
            }
        }
    }
    diagnostics
}
