//! Bounded, renderer-neutral paint intermediate representation.
//!
//! Paint nodes contain no terminal protocol values, terminal handles, or
//! escape bytes. Native text and cells refer to caller-owned resources by
//! stable identities; raster-capable nodes carry only geometry and paint
//! values. Clip and transform nodes retain children so every renderer can
//! consume one canonical preorder stream.

pub mod canvas_path;
mod commands;
mod geometry;
mod path;
pub(crate) mod style_color;
mod surfaces;
mod text;
mod types;
mod validation;

pub use commands::*;
pub use geometry::*;
pub use path::*;
pub use surfaces::*;
pub use text::*;
pub use types::*;

const PAINT_DEBUG_TRUNCATION_MARKER: &str = "...[truncated]";
