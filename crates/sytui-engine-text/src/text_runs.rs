/// Maximum number of runs admitted by one text buffer.
pub const MAX_TEXT_RUNS: usize = 65_536;
/// Maximum total source bytes admitted by one text buffer: the longest text with a line break after
/// each of its characters, which is the most that wrapping adds.
pub const MAX_TEXT_BUFFER_BYTES: usize = crate::MAX_UNICODE_INPUT_BYTES * 2;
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
pub use model::{
    CellGrid, CellRole, CellSpan, CursorLocation, CursorShape, GlyphId, SourceMapRange, TextCell,
    TextCursor, TextFrame, TextLayoutOptions, TextRun, TextSelection, TextStyle,
};
pub use proportional::{RowSeat, RowShape};
pub use shaping::{InputWrap, TextRunBuffer};
pub use validation::TextRunError;
