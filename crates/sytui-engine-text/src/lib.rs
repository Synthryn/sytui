//! Unicode segmentation, line breaking, text runs, glyph shaping and image decode.
#![deny(missing_docs)]

#[cfg(test)]
mod config;
mod image_decode;
mod line_layout;
mod links;
mod text_cache;
mod text_delta;
mod text_raster;
mod text_runs;
mod unicode;

use sytui_engine_core::GraphicsResourceContentHash;

pub use image_decode::{DecodedImage, ImageDecodeError, ImageDecodeLimits, decode_image};
pub use line_layout::{
    LineBreakOpportunity, LineLayoutError, MAX_LINE_COLUMNS, MAX_WRAP_WINDOW_ROWS, WrapWindow,
    WrapWindowRequest, WrapWindowRow, WrappedLine, hard_bound, truncate_text, truncate_to_cells,
    wrap_row_count, wrap_text, wrap_text_at, wrap_window,
};
pub use links::{MAX_LINK_BYTES, MAX_LINK_TARGETS, intern_link, link_target};
pub use text_cache::{
    DEFAULT_TEXT_CACHE_ENTRIES, DEFAULT_TEXT_CACHE_WEIGHT, TextCache, TextCacheError,
    TextCacheStats,
};
pub use text_delta::{
    MAX_TEXT_DELTA_BYTES, TextDelta, TextDeltaBuffer, TextDeltaError, TextDeltaReceipt,
};
pub use text_raster::{
    FontError, FontFamily, FontFeature, FontRequest, FontSystem, GlyphAtlas, LoadedFace,
    RasterText, SearchMatch, ShapeError, ShapedGlyph, ShapedText, bundled_covers, rasterize,
};
pub use text_runs::{
    CellGrid, CellRole, CellSpan, CursorLocation, CursorShape, GlyphId, InputWrap,
    MAX_TEXT_BUFFER_BYTES, MAX_TEXT_CELLS, MAX_TEXT_ROWS, MAX_TEXT_RUNS, TextCell, TextCursor,
    TextFrame, TextLayoutOptions, TextRun, TextRunBuffer, TextRunError, TextSelection, TextStyle,
    materialize_text_runs,
};
pub use unicode::{
    CJK_WIDE_UNICODE_PROFILE, DEFAULT_UNICODE_PROFILE, MAX_UNICODE_CLUSTERS,
    MAX_UNICODE_INPUT_BYTES, REJECTED_LINE_BREAK_CRATE, REJECTED_LINE_BREAK_UNICODE_VERSION,
    SYTUI_EAST_ASIAN_WIDTH_REVISION, SYTUI_GRAPHEME_REVISION, SYTUI_LINE_BREAK_REVISION,
    SYTUI_TAB_SIZE, SYTUI_UNICODE_VERSION, UNICODE_SEGMENTATION_CRATE_VERSION,
    UNICODE_WIDTH_CRATE_VERSION, UnicodeCluster, UnicodeClusterKind, UnicodeInputError,
    UnicodeProfile, UnicodeText, default_unicode_profile, segment_utf8, segment_utf8_at,
    try_segment_utf8, unicode_profile,
};

// Sibling seam, not re-exported by `sytui-engine`.
pub use text_runs::{SourceMapRange, TextAlign};
pub use unicode::validate_unicode_profile;
