//! Renderer-neutral paint IR.
//!
//! Nodes carry no terminal protocol values, handles or escape bytes; text and cells are referenced
//! by caller-owned resource ids.

pub mod canvas_path;
mod commands;
mod geometry;
mod path;
pub mod style_color;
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
