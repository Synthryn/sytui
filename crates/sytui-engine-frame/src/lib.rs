//! Screen, compositor, frame diff, ANSI render, frame trace, raster canvas, hit-test index and
//! committed-frame types for the retained UI engine
#![deny(missing_docs)]

mod committed_frame;
mod compositor;
mod frame_diff;
mod frame_trace;
mod hit_test;
mod raster;
mod render;
mod render_cache;
mod screen;
mod scroll;

use sytui_engine_core::{
    EngineError, EngineResult, RichStyleMeasure, Span, Stage, VisitStage, count_visits,
};
use sytui_engine_graphics::{
    CrossPlaneClipMask, CrossPlaneClipResult, CrossPlaneClipVisibility,
    CrossPlaneLogicalVisibility, GraphicsFramePlan, GraphicsFramePlanError, PixelGeometryIdentity,
    RgbaSurface, cell_span_fits, intersect_interaction_rects, intersect_layout_rects,
};
use sytui_engine_layout::{InteractionRect, LayoutRect, LayoutWorkStats, MAX_HIT_REGIONS};
use sytui_engine_paint::{
    CornerRadii, Gradient, GradientShape, GradientStop, Image, PaintClip, PaintClipShape,
    PaintClipSpace, PaintColor, PaintIR, PaintNode, PaintPoint, PaintRect, PaintTransform,
    PaletteColor, Path, PathCap, PathCommand, PathFillRule, PathJoin, Shadow, style_color,
};
use sytui_engine_text::{
    CellRole, CellSpan, CursorLocation, GlyphId, MAX_LINE_COLUMNS, MAX_TEXT_BUFFER_BYTES,
    MAX_TEXT_CELLS, MAX_TEXT_ROWS, RasterText, TextFrame, TextRunError, TextStyle, UnicodeProfile,
    default_unicode_profile,
};

pub use committed_frame::{
    CommittedFrame, FramePaintSnapshot, FramePipelineError, FramePipelineOptions, FrameWarning,
    Redraw, SentText, finish_frame,
};
pub use compositor::{
    CompositeClip, CompositeFrame, CompositorError, DefaultColors, Fade,
    MAX_COMPOSITE_BACKGROUND_OVERDRAW, PaintSurface, Veil, compose,
};
pub use frame_diff::{
    DiffOperation, FrameDiff, FrameDiffError, MAX_FRAME_DIFF_OPERATIONS, SpanPatch,
    SpanReplacement, StyleSpanReplacement, diff_frames,
};
pub use frame_trace::{
    FRAME_PHASE_COUNT, FrameCompactObservation, FrameDiagnostics, FrameEncoderObservation,
    FrameLayoutObservation, FramePhase, FramePhaseNanos, FramePhaseTrace, FrameProducerInspection,
};
pub use hit_test::{
    ExactArea, HitRegion, HitTestIndex, HitTestResult, PointerEvents, ScrollOffset, VisualLayer,
};
pub use raster::{RasterCanvas, RasterClipShape, clip_mask, shadow_effect_bounds};
pub use render::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiEncodeError, AnsiEncodeOptions, AnsiEncoder,
    AnsiFrame, AnsiFrameSpan, AnsiStyle, AnsiStyleTable, COMPACT_STYLE_MARKER, CellBackground,
    ClusterWidths, CompactColor, ScrollGrid, SelectionColors, UnderlineStyle, UnderlineSupport,
    ansi_rgb, ansi_text_color, cell_background, compact_color, compact_palette_style,
    compact_reverse_style, compact_rgb_style, compact_style_from_parts, encode_frame_diff,
    encode_frame_diff_with_options, one_level_off, property_text, text_scale, truecolor_rgba,
    with_text_scale2, without_text_scale,
};
pub use render_cache::{
    DEFAULT_RENDER_CACHE_ENTRIES, DEFAULT_RENDER_CACHE_WEIGHT, RenderCache, RenderCacheError,
    RenderCacheKey, RenderCacheStats,
};
pub use screen::{
    CoveredGlyph, MAX_COVERED_TEXT_BYTES, MAX_SCREEN_CELLS, MAX_SCREEN_COLUMNS,
    MAX_SCREEN_GLYPH_BYTES, MAX_SCREEN_GLYPHS, MAX_SCREEN_MEMORY_BYTES, MAX_SCREEN_ROWS,
    ScreenBuffer, ScreenBufferError, ScreenCell, ScreenGlyph, ScreenPoint, ScreenSelection,
    WordCells,
};
