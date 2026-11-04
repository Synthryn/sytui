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
pub(crate) mod rich;
pub(crate) use admission::project_authoring_cascade;
mod validation;
mod values;

#[cfg(test)]
mod tests;

#[expect(unused_imports, reason = "preserve the crate-private StyleIR exports")]
pub(crate) use model::{
    MAX_STYLE_DIMENSION, MAX_STYLE_FLEX_WEIGHT, MAX_STYLE_PERCENT_BASIS_POINTS, MAX_STYLE_RADIUS,
    MAX_STYLE_Z_INDEX, StyleError, StyleErrorKind, StyleIR, StyleLayout, StyleLayoutResolution,
    TextAlign,
};
#[expect(unused_imports, reason = "preserve the crate-private StyleIR exports")]
pub(crate) use values::{
    CellFallback, CellGradientFallback, CellOpacityFallback, CellPaintFallback, CellShadowFallback,
    GradientDirection, OpacityIntent, StyleBorder, StylePaint,
};
