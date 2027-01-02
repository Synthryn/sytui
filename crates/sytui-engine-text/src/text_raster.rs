//! Glyph shaping and rasterization for text that cells cannot express: group opacity, rounded
//! or partial clips, transforms and display typography.
//!
//! Callers shape single lines; line breaking stays with layout.

mod atlas;
mod color;
mod fonts;
mod installed;
mod shaping;
#[cfg(test)]
mod tests;

pub use atlas::{CacheCounters, GlyphAtlas, InkBounds, RasterText, ink_bounds, rasterize};
pub use fonts::{FontError, FontFamily, FontRequest, FontSystem, LoadedFace, bundled_covers};
pub use installed::{pixels_draw, prepare_installed_fonts};
pub use shaping::{FontFeature, SearchMatch, ShapeError, ShapedGlyph, ShapedText};
