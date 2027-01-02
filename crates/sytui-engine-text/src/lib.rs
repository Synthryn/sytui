//! Unicode segmentation, line breaking, text runs, glyph shaping and image decode.
#![deny(missing_docs)]

#[cfg(test)]
mod config_test;
mod image_decode;
mod line_layout;
mod links;
mod text_raster;
mod text_runs;
mod unicode;

use sytui_engine_core::GraphicsResourceContentHash;

pub use image_decode::{DecodedImage, ImageDecodeError, ImageDecodeLimits, decode_image};
pub use line_layout::{
    LineBreakOpportunity, LineLayoutError, MAX_LINE_COLUMNS, MAX_WRAP_WINDOW_ROWS, WrapWindow,
    WrapWindowRequest, WrapWindowRow, WrappedLine, break_segments, hard_bound, truncate_text,
    truncate_to_cells, wrap_row_count, wrap_text, wrap_text_at, wrap_window,
};
pub use links::{MAX_LINK_BYTES, MAX_LINK_TARGETS, intern_link, link_target, set_file_links};
pub use text_raster::{
    CacheCounters, FontError, FontFamily, FontFeature, FontRequest, FontSystem, GlyphAtlas,
    InkBounds, LoadedFace, RasterText, SearchMatch, ShapeError, ShapedGlyph, ShapedText,
    bundled_covers, ink_bounds, pixels_draw, prepare_installed_fonts, rasterize,
};
pub use text_runs::{
    CellGrid, CellRole, CellSpan, CursorLocation, CursorShape, GlyphId, InputWrap,
    MAX_TEXT_BUFFER_BYTES, MAX_TEXT_CELLS, MAX_TEXT_ROWS, MAX_TEXT_RUNS, TextCell, TextCursor,
    TextFrame, TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextSelection, TextStyle,
};
pub use unicode::{
    CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, MAX_UNICODE_CLUSTERS,
    MAX_UNICODE_INPUT_BYTES, SYTUI_EAST_ASIAN_WIDTH_REVISION, SYTUI_GRAPHEME_REVISION,
    SYTUI_LINE_BREAK_REVISION, SYTUI_TAB_SIZE, SYTUI_UNICODE_VERSION, UnicodeCluster,
    UnicodeClusterKind, UnicodeInputError, UnicodeProfile, UnicodeText, default_unicode_profile,
    is_line_break, reads_right_to_left, segment_utf8, segment_utf8_at, try_segment_utf8,
    unicode_profile,
};

// Used by sibling crates; the `sytui-engine` facade does not re-export these.
pub use text_runs::{RowSeat, RowShape, SourceMapRange, TextAlign};
pub use unicode::{grapheme_count, validate_unicode_profile};
