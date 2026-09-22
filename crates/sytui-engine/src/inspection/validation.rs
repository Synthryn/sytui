use super::{GraphicsFramePlan, PaintIR, RendererBackendPlan, StyleInspectionError};

pub(super) fn validate_output_bindings(
    paint: &PaintIR,
    graphics: Option<&GraphicsFramePlan>,
    backend: Option<&RendererBackendPlan>,
) -> Result<(), StyleInspectionError> {
    let Some(graphics) = graphics else {
        if backend.is_some() {
            return Err(StyleInspectionError::invalid(
                "renderer inspection requires its matching graphics frame",
            ));
        }
        return Ok(());
    };
    graphics.validate().map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    if graphics.paint() != Some(paint) {
        return Err(StyleInspectionError::invalid(
            "graphics inspection artifact is not bound to the inspected paint",
        ));
    }
    let Some(backend) = backend else {
        return Ok(());
    };
    backend.validate().map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    if backend.revision() != graphics.revision() {
        return Err(StyleInspectionError::invalid(
            "renderer inspection artifact has a stale frame revision",
        ));
    }
    if backend.geometry_identity() != graphics.geometry() {
        return Err(StyleInspectionError::invalid(
            "renderer inspection artifact has a stale geometry identity",
        ));
    }
    if backend.paint_identity() != crate::renderer_backend::paint_identity(paint) {
        return Err(StyleInspectionError::invalid(
            "renderer inspection artifact is not bound to the inspected paint",
        ));
    }
    Ok(())
}

pub(super) fn map_paint_error(kind: crate::PaintErrorKind, message: &str) -> StyleInspectionError {
    match kind {
        crate::PaintErrorKind::LimitExceeded => StyleInspectionError::limit(message),
        crate::PaintErrorKind::InvalidInput
        | crate::PaintErrorKind::InvalidGeometry
        | crate::PaintErrorKind::InvalidResource
        | crate::PaintErrorKind::ArithmeticOverflow => StyleInspectionError::invalid(message),
    }
}

pub(super) fn map_paint_order_error(
    kind: crate::PaintOrderErrorKind,
    message: &str,
) -> StyleInspectionError {
    match kind {
        crate::PaintOrderErrorKind::LimitExceeded => StyleInspectionError::limit(message),
        crate::PaintOrderErrorKind::Unsupported
        | crate::PaintOrderErrorKind::ArithmeticOverflow => StyleInspectionError::invalid(message),
    }
}

pub(super) fn map_promotion_error(
    kind: crate::RasterPromotionErrorKind,
    message: &str,
) -> StyleInspectionError {
    match kind {
        crate::RasterPromotionErrorKind::LimitExceeded => StyleInspectionError::limit(message),
        crate::RasterPromotionErrorKind::InvalidInput
        | crate::RasterPromotionErrorKind::PaintOrder => StyleInspectionError::invalid(message),
    }
}
