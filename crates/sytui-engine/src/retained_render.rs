//! Retained-scene paint construction and renderer-neutral graphics lowering.
//!
//! Every commit retains a `FramePaintSnapshot`, including cell-only frames and
//! graphics-budget fallbacks. Graphics planning shares that immutable list;
//! native text channels and source maps are shared by stable retained source.
//! Paint uses device coordinates with observed geometry, cell coordinates
//! without it. The existing layout-based cell compositor remains the output
//! path until the cell-backend cutover.

mod damage;
mod lowering;
mod model;
mod planning;
mod rich_nodes;
mod text;
mod validation;

#[cfg(test)]
mod tests;

pub(crate) use planning::{build_retained_paint, derive_graphics_plan_with_budget};
pub(crate) use text::{TextFonts, TextRaster};
