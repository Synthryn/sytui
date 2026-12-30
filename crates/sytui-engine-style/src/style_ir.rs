//! Computed style of one node. Paint intents stay apart from `PaintIR` nodes so
//! bounds and stacking metadata survive cell fallback.

#[cfg(feature = "unsent-mutations")]
mod admission;
mod canonicalization;
mod lowering;
mod model;
mod rich;
#[cfg(feature = "unsent-mutations")]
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
