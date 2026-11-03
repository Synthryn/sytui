use crate::style_ir::{CellFallback, StyleError, StyleIR};

use super::model::CellLoweringError;

fn style_error(error: &StyleError) -> CellLoweringError {
    CellLoweringError::invalid(error.message())
}

/// Lower a validated [`StyleIR`] to its complete explicit cell fallback.
pub(crate) fn lower_style(style: &StyleIR) -> Result<CellFallback, CellLoweringError> {
    let fallback = style.cell_fallback();
    fallback.validate().map_err(|error| style_error(&error))?;
    Ok(fallback)
}
