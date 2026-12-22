//! Registration of extension-owned `PaintIR` nodes. Extensions supply typed data and a cell
//! fallback or required capability, never terminal bytes or callbacks.

mod admission;
mod lowering;
mod model;
mod rendering;
mod validation;

#[cfg(test)]
mod tests;

pub(crate) use rendering::intersect;

pub use model::{
    CURRENT_CUSTOM_PAINT_REVISION, CustomPaintAuthority, CustomPaintCapability,
    CustomPaintCellFallback, CustomPaintError, CustomPaintErrorKind, CustomPaintFallback,
    CustomPaintGeometry, CustomPaintId, CustomPaintNode, CustomPaintPathCommand,
    CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration, CustomPaintRegistry,
    CustomPaintSemanticRole, CustomPaintSemantics, CustomPaintUsage, MAX_CUSTOM_PAINT_ID_BYTES,
    MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS, MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES,
    MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_LIST_TEXT_BYTES,
    MAX_CUSTOM_PAINT_PATH_COMMANDS, MAX_CUSTOM_PAINT_REGISTRATIONS,
    MAX_CUSTOM_PAINT_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES,
};
