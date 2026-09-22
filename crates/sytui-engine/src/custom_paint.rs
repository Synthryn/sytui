//! Versioned, bounded registration for extension-owned `PaintIR` nodes.
//!
//! This module is deliberately a declaration-only boundary.  An extension
//! supplies typed payload data and a safe cell fallback (or an explicit
//! capability requirement); it does not supply terminal bytes or callbacks.

mod admission;
mod lowering;
mod model;
mod rendering;
mod validation;

#[cfg(test)]
mod tests;

pub use model::{
    CURRENT_CUSTOM_PAINT_REVISION, CUSTOM_PAINT_CONTRACT_ID, CustomPaintAuthority,
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintError, CustomPaintErrorKind,
    CustomPaintFallback, CustomPaintGeometry, CustomPaintId, CustomPaintNode,
    CustomPaintPathCommand, CustomPaintPayload, CustomPaintPayloadKind, CustomPaintRegistration,
    CustomPaintRegistry, CustomPaintSemanticRole, CustomPaintSemantics, CustomPaintUsage,
    MAX_CUSTOM_PAINT_ID_BYTES, MAX_CUSTOM_PAINT_LIST_PATH_COMMANDS,
    MAX_CUSTOM_PAINT_LIST_PAYLOAD_BYTES, MAX_CUSTOM_PAINT_LIST_SEMANTIC_BYTES,
    MAX_CUSTOM_PAINT_LIST_TEXT_BYTES, MAX_CUSTOM_PAINT_PATH_COMMANDS,
    MAX_CUSTOM_PAINT_REGISTRATIONS, MAX_CUSTOM_PAINT_SEMANTIC_BYTES, MAX_CUSTOM_PAINT_TEXT_BYTES,
};
