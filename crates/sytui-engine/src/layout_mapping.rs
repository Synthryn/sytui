//! Lower retained protocol values into the engine-owned layout model.

mod geometry;
mod input;
mod lowered;
mod model;
mod validation;

pub(crate) use input::{PROPERTY_OFFSET_ROW, text_policy};
pub(crate) use model::{
    LayoutMapper, LayoutMappingError, LayoutMappingErrorKind, SYNTHETIC_LAYOUT_ROOT_ID,
};

#[cfg(test)]
mod tests;
