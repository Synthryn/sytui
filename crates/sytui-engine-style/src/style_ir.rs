//! Minimal computed style input for the hybrid-renderer proof of concept.
//!
//! The module is deliberately crate-private. It reuses bounded layout values
//! and keeps style-specific paint intents separate from richer `PaintIR` nodes,
//! so no bounds or stacking metadata can disappear during cell fallback.
#![expect(dead_code, reason = "the isolated POC is consumed by later engine tickets")]

mod admission;
mod canonicalization;
mod lowering;
mod model;
mod rich;
pub use admission::project_authoring_cascade;
pub use rich::lower_color;
mod validation;
mod values;

#[cfg(test)]
mod tests;

pub use model::MAX_STYLE_RADIUS;
pub use model::StyleError;
pub use model::StyleIR;
pub use model::StyleLayout;
pub(crate) use model::{
    MAX_STYLE_DIMENSION, MAX_STYLE_FLEX_WEIGHT, MAX_STYLE_PERCENT_BASIS_POINTS, MAX_STYLE_Z_INDEX,
};
pub use values::GradientDirection;
pub use values::OpacityIntent;
pub use values::StyleBorder;
pub use values::StylePaint;
