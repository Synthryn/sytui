//! Batched Ratatui cell-buffer capture at the SyTUI `CellFrame` boundary.
//!
//! Ratatui remains responsible for widgets, layout, and input. This crate
//! accepts one complete [`ratatui::buffer::Buffer`] (or retains the same
//! buffer behind [`RatatuiBackend`]) and produces a validated, cell-only
//! [`CellFrame`]. It never writes terminal or pixel commands.

#[path = "lib/conversion.rs"]
mod conversion;
#[path = "lib/model.rs"]
mod model;
#[path = "lib/rendering.rs"]
mod rendering;
#[path = "lib/validation.rs"]
mod validation;

pub use conversion::{RatatuiCellFrameAdapter, translate_buffer};
pub use model::{
    CELL_FRAME_CONTRACT_ID, CELL_FRAME_REVISION, CellAttribute, CellFrame, CellFrameMetadata,
    CellLinkRecord, CellStyleRecord, CursorIntent, CursorShape, EXTERNAL_OWNER_ID, FrameCell,
    MAX_CELL_FRAME_CELLS, MAX_CELL_FRAME_SPAN_BYTES, OwnerSpan, RatatuiAdapterError,
};
pub use rendering::RatatuiBackend;

#[cfg(test)]
#[path = "lib/tests.rs"]
mod tests;
