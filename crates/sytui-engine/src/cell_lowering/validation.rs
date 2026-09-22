use crate::style_ir::{CellFallback, StyleError, StyleErrorKind, StyleIR};
use crate::{
    CrossPlaneClipError, CrossPlaneClipErrorKind, PaintError, PaintErrorKind, PaintOrderError,
    PaintOrderErrorKind,
};

use super::model::{CellLoweringError, CellLoweringErrorKind};

fn style_error(error: &StyleError) -> CellLoweringError {
    let kind = match error.kind() {
        StyleErrorKind::InvalidValue => CellLoweringErrorKind::InvalidInput,
        StyleErrorKind::LimitExceeded => CellLoweringErrorKind::LimitExceeded,
    };
    CellLoweringError { kind, message: error.message().to_owned() }
}

pub(super) fn paint_error(error: &PaintError) -> CellLoweringError {
    let kind = match error.kind() {
        PaintErrorKind::LimitExceeded => CellLoweringErrorKind::LimitExceeded,
        PaintErrorKind::InvalidInput
        | PaintErrorKind::InvalidGeometry
        | PaintErrorKind::InvalidResource
        | PaintErrorKind::ArithmeticOverflow => CellLoweringErrorKind::InvalidInput,
    };
    CellLoweringError { kind, message: error.message().to_owned() }
}

pub(super) fn paint_order_error(error: &PaintOrderError) -> CellLoweringError {
    let kind = match error.kind() {
        PaintOrderErrorKind::LimitExceeded => CellLoweringErrorKind::LimitExceeded,
        PaintOrderErrorKind::Unsupported | PaintOrderErrorKind::ArithmeticOverflow => {
            CellLoweringErrorKind::PaintOrder
        }
    };
    CellLoweringError { kind, message: error.message().to_owned() }
}
/// Lower a validated [`StyleIR`] to its complete explicit cell fallback.
pub(crate) fn lower_style(style: &StyleIR) -> Result<CellFallback, CellLoweringError> {
    let fallback = style.cell_fallback();
    fallback.validate().map_err(|error| style_error(&error))?;
    Ok(fallback)
}
pub(super) fn cross_plane_error(error: &CrossPlaneClipError) -> CellLoweringError {
    match error.kind() {
        CrossPlaneClipErrorKind::LimitExceeded => CellLoweringError::limit(error.message()),
        CrossPlaneClipErrorKind::InvalidInput
        | CrossPlaneClipErrorKind::InvalidGeometry
        | CrossPlaneClipErrorKind::UnsupportedShape
        | CrossPlaneClipErrorKind::UnsupportedTransform
        | CrossPlaneClipErrorKind::ArithmeticOverflow => {
            CellLoweringError::invalid(error.message())
        }
    }
}
