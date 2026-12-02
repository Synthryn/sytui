//! Bounded styled text runs and grapheme-safe terminal cell spans.
//!
//! This module is the boundary between text layout and the retained cell
//! renderer.  Input runs are segmented once when [`TextRunBuffer`] is built;
//! later layouts consume the materialized clusters instead of reparsing their
//! source strings.  A span owns one grapheme and its terminal-cell width, so
//! a wide grapheme can never be split at a style or cell boundary.

/// Maximum number of runs admitted by one text buffer.
pub const MAX_TEXT_RUNS: usize = 65_536;
/// Maximum total source bytes admitted by one text buffer.
pub const MAX_TEXT_BUFFER_BYTES: usize = crate::MAX_UNICODE_INPUT_BYTES;
/// Maximum number of materialized terminal cells in one frame.
pub const MAX_TEXT_CELLS: usize = 1_000_000;
/// Maximum number of rows in one materialized frame.
pub const MAX_TEXT_ROWS: usize = MAX_TEXT_CELLS;

mod align;
mod measurement;
mod model;
mod proportional;
mod segmentation;
mod shaping;
#[cfg(test)]
mod tests;
mod validation;

pub use align::TextAlign;
pub use model::SourceMapRange;
pub use model::{
    CellGrid, CellRole, CellSpan, CursorLocation, CursorShape, GlyphId, TextCell, TextCursor,
    TextFrame, TextLayoutOptions, TextRun, TextSelection, TextStyle,
};
pub use shaping::{InputWrap, TextRunBuffer, materialize_text_runs};
pub use validation::TextRunError;
