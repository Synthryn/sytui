//! Screen, compositor, frame diff, ANSI render, frame trace, raster canvas, hit-test index and committed-frame types for the retained UI engine

mod committed_frame;
mod compositor;
mod frame_diff;
mod frame_trace;
mod hit_test;
mod raster;
mod render;
mod render_cache;
mod screen;

use sytui_engine_core::*;
use sytui_engine_graphics::*;
use sytui_engine_layout::*;
use sytui_engine_paint::*;
use sytui_engine_text::*;

pub use committed_frame::{CommittedFrame, FramePipelineError, FramePipelineOptions, FrameWarning};
pub use compositor::{
    CompositeClip, CompositeFrame, CompositorError, MAX_COMPOSITE_BACKGROUND_OVERDRAW,
    PaintSurface, compose,
};
pub use frame_diff::{
    DiffOperation, FrameDiff, FrameDiffError, MAX_FRAME_DIFF_OPERATIONS, SpanPatch,
    SpanReplacement, StyleSpanReplacement, diff_frames,
};
pub use frame_trace::{
    FRAME_PHASE_COUNT, FrameCompactObservation, FrameEncoderObservation, FrameLayoutObservation,
    FramePhase, FramePhaseNanos, FramePhaseTrace, FrameProducerInspection,
};
pub use hit_test::{
    HitRegion, HitTestIndex, HitTestResult, PointerEvents, ScrollOffset, VisualLayer,
};
pub use render::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeError, AnsiEncodeOptions, AnsiEncoder,
    AnsiFrame, AnsiFrameSpan, AnsiStyle, AnsiStyleTable, CellBackground, cell_background,
    encode_frame_diff, encode_frame_diff_with_options,
};
pub use render_cache::{
    DEFAULT_RENDER_CACHE_ENTRIES, DEFAULT_RENDER_CACHE_WEIGHT, RenderCache, RenderCacheError,
    RenderCacheKey, RenderCacheStats,
};
pub use screen::{
    Cell, CellBuffer, MAX_SCREEN_CELLS, MAX_SCREEN_COLUMNS, MAX_SCREEN_GLYPH_BYTES,
    MAX_SCREEN_GLYPHS, MAX_SCREEN_MEMORY_BYTES, MAX_SCREEN_ROWS, Screen, ScreenBuffer,
    ScreenBufferError, ScreenCell, ScreenGlyph, ScreenPoint, ScreenSelection,
};

// Sibling seam, not re-exported by `sytui-engine`.
pub use committed_frame::{FramePaintSnapshot, finish_frame};
pub use compositor::Fade;
pub use frame_trace::FrameDiagnostics;
pub use raster::{RasterCanvas, RasterClipShape, clip_mask, shadow_effect_bounds};
pub use render::{
    COMPACT_STYLE_MARKER, CompactColor, compact_color, compact_palette_style,
    compact_reverse_style, compact_rgb_style, compact_style_from_parts, property_text,
    truecolor_rgba,
};
