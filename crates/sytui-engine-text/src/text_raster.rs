//! Native typography pipeline for promoted graphical text.
//!
//! Terminal cells stay the default text path.  This module exists for the
//! contexts cells cannot express exactly (group opacity, rounded or partial
//! clips, transforms) and for authored display typography.  It provides:
//!
//! * [`FontSystem`]: bundled OFL sans, mono and CJK faces, user font files and
//!   directories, optional system fonts, and a per-grapheme fallback chain.
//! * [`FontSystem::shape`]: `harfrust` shaping (ligatures, complex scripts)
//!   with weights 100-900 through variable-font instances and italic faces.
//!   The result, [`ShapedText`], keeps source-cluster maps so selection, copy,
//!   search and caret positions derive from the source string, never pixels.
//! * [`GlyphAtlas`] and [`rasterize`]: coverage bitmaps cached by
//!   `(face, glyph, logical size, device scale, subpixel phase)` composed into
//!   premultiplied RGBA that the existing raster canvas can consume.
//!
//! Color glyphs (`COLR`/`CPAL` layers, `sbix`/`CBDT` bitmaps) keep their own
//! colors: a bundled Noto Color Emoji subset covers common emoji and system
//! faces with color tables cover the rest.
//!
//! The module is deliberately leaf-level: promotion wiring lives in the frame
//! pipeline and retained renderer.  Callers shape single-line text; line
//! breaking stays with layout.  Mixed-direction lines are reordered with the
//! Unicode Bidirectional Algorithm (UAX #9): glyphs are in visual order while
//! caret, selection and search map back to logical source offsets.

mod atlas;
mod color;
mod fonts;
mod shaping;
#[cfg(test)]
mod tests;

pub use atlas::{GlyphAtlas, RasterText, rasterize};
pub use fonts::{FontError, FontFamily, FontRequest, FontSystem, LoadedFace, bundled_covers};
pub use shaping::{FontFeature, SearchMatch, ShapeError, ShapedGlyph, ShapedText};
