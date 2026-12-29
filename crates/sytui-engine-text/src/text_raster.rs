//! Glyph shaping and rasterization for text that cells cannot express: group opacity, rounded
//! or partial clips, transforms and display typography.
//!
//! Callers shape single lines; line breaking stays with layout.

mod atlas;
mod color;
mod fonts;
mod shaping;
#[cfg(test)]
mod tests;

pub use atlas::{CacheCounters, GlyphAtlas, RasterText, rasterize};
pub use fonts::{
    FontError, FontFamily, FontRequest, FontSystem, LoadedFace, bundled_covers, pixels_draw,
};
pub use shaping::{FontFeature, SearchMatch, ShapeError, ShapedGlyph, ShapedText};
