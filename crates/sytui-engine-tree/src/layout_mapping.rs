//! Lower retained protocol values into the engine-owned layout model.

mod geometry;
mod input;
mod lowered;
mod model;
mod units;
mod validation;

pub(crate) use input::{
    PROPERTY_OFFSET_COLUMN, PROPERTY_OFFSET_ROW, display_size, glyph_scale, is_overlay_root,
    line_glyph, paint_policy, painted_columns, proportional_request, text_cells, text_policy,
};
pub(crate) use model::{
    LayoutMapper, LayoutMappingError, LayoutMappingErrorKind, SYNTHETIC_LAYOUT_ROOT_ID,
};
pub(crate) use validation::PaintLengths;

#[cfg(test)]
mod solved_tests;
#[cfg(test)]
mod tests;
