//! Minimal computed style input for the hybrid-renderer proof of concept.
//!
//! The module is deliberately crate-private. It reuses bounded layout values
//! and keeps style-specific paint intents separate from richer `PaintIR` nodes,
//! so no bounds or stacking metadata can disappear during cell fallback.
#![expect(dead_code, reason = "the isolated POC is consumed by later engine tickets")]

mod canonicalization;
mod model;
mod validation;
mod values;

#[cfg(test)]
mod tests;

#[expect(unused_imports, reason = "preserve the crate-private StyleIR exports")]
pub(crate) use model::{
    MAX_STYLE_DIMENSION, MAX_STYLE_FLEX_WEIGHT, MAX_STYLE_GRADIENT_STOPS,
    MAX_STYLE_PERCENT_BASIS_POINTS, MAX_STYLE_RADIUS, MAX_STYLE_SHADOW_BLUR_RADIUS,
    MAX_STYLE_SHADOW_SPREAD, MAX_STYLE_Z_INDEX, StyleError, StyleErrorKind, StyleIR, StyleLayout,
    StyleLayoutResolution, TextAlign,
};
pub(crate) use validation::is_retained_property;
#[expect(unused_imports, reason = "preserve the crate-private StyleIR exports")]
pub(crate) use values::{
    CellFallback, CellGradientFallback, CellOpacityFallback, CellPaintFallback, CellShadowFallback,
    OpacityIntent, StyleBorder, StyleGradient, StyleGradientStop, StylePaint, StyleShadow,
};
