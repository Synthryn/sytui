use super::model::{MOTION_PROGRESS_MAX, MotionInterpolationError, MotionInterpolationErrorKind};
use crate::{
    CompiledMotionProperty, LayoutLength, MAX_LAYOUT_DIMENSION, PaintRect, PaintTransform,
    StyleValue, StyleValueType,
};

pub(super) fn validate_sampled_value(
    schema: &StyleValueType,
    value: &StyleValue,
) -> Result<(), MotionInterpolationError> {
    let StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } = schema else {
        return Ok(());
    };
    let StyleValue::Fraction { numerator, denominator } = value else {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            "fraction schema received a non-fraction sample",
        ));
    };
    if *denominator == 0
        || *denominator > *max_denominator
        || *numerator < *min_numerator
        || *numerator > *max_numerator
    {
        return Err(MotionInterpolationError::bounds(
            "sampled fraction exceeded the resolved property schema",
        ));
    }
    Ok(())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn validate_transformed_bounds(
    bounds: PaintRect,
    transform: PaintTransform,
) -> Result<(), MotionInterpolationError> {
    let right = i64::from(bounds.x)
        .checked_add(i64::from(bounds.width))
        .ok_or_else(|| MotionInterpolationError::arithmetic("damage bounds overflowed"))?;
    let bottom = i64::from(bounds.y)
        .checked_add(i64::from(bounds.height))
        .ok_or_else(|| MotionInterpolationError::arithmetic("damage bounds overflowed"))?;
    let points = [
        (bounds.x, bounds.y),
        (
            i32::try_from(right)
                .map_err(|_| MotionInterpolationError::bounds("damage x exceeded bounds"))?,
            bounds.y,
        ),
        (
            bounds.x,
            i32::try_from(bottom)
                .map_err(|_| MotionInterpolationError::bounds("damage y exceeded bounds"))?,
        ),
        (
            i32::try_from(right)
                .map_err(|_| MotionInterpolationError::bounds("damage x exceeded bounds"))?,
            i32::try_from(bottom)
                .map_err(|_| MotionInterpolationError::bounds("damage y exceeded bounds"))?,
        ),
    ];
    let mut transformed = points.into_iter().map(|(x, y)| {
        transform
            .apply(crate::PaintPoint::new(x, y))
            .map_err(|error| MotionInterpolationError::bounds(error.to_string()))
    });
    let first = transformed
        .next()
        .ok_or_else(|| MotionInterpolationError::bounds("damage bounds have no corners"))??;
    let mut min_x = first.x;
    let mut min_y = first.y;
    let mut max_x = first.x;
    let mut max_y = first.y;
    for point in transformed {
        let point = point?;
        min_x = min_x.min(point.x);
        min_y = min_y.min(point.y);
        max_x = max_x.max(point.x);
        max_y = max_y.max(point.y);
    }
    let width = u32::try_from(i64::from(max_x) - i64::from(min_x)).map_err(|_| {
        MotionInterpolationError::bounds("transformed damage width exceeded bounds")
    })?;
    let height = u32::try_from(i64::from(max_y) - i64::from(min_y)).map_err(|_| {
        MotionInterpolationError::bounds("transformed damage height exceeded bounds")
    })?;
    PaintRect::try_new(min_x, min_y, width, height)
        .map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    Ok(())
}

pub(super) fn validate_length(value: LayoutLength) -> Result<(), MotionInterpolationError> {
    match value {
        LayoutLength::Fixed(value) if value <= MAX_LAYOUT_DIMENSION => Ok(()),
        LayoutLength::Percent(value)
            if value <= crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS =>
        {
            Ok(())
        }
        LayoutLength::Flex { grow, shrink }
            if grow <= crate::style_ir::MAX_STYLE_FLEX_WEIGHT
                && shrink <= crate::style_ir::MAX_STYLE_FLEX_WEIGHT =>
        {
            Ok(())
        }
        LayoutLength::Auto => Ok(()),
        LayoutLength::Fixed(_) => {
            Err(MotionInterpolationError::bounds("fixed length exceeded layout bounds"))
        }
        LayoutLength::Percent(_) => {
            Err(MotionInterpolationError::bounds("percentage length exceeded layout bounds"))
        }
        LayoutLength::Flex { .. } => {
            Err(MotionInterpolationError::bounds("flex length exceeded layout bounds"))
        }
    }
}

pub(super) fn validate_progress(progress: u16) -> Result<(), MotionInterpolationError> {
    if progress > MOTION_PROGRESS_MAX {
        Err(MotionInterpolationError::invalid_progress(progress))
    } else {
        Ok(())
    }
}

pub(super) fn validate_transition_value(
    property: &CompiledMotionProperty,
    value: &StyleValue,
) -> Result<(), MotionInterpolationError> {
    property.value_type().validate_value(value).map_err(|error| {
        MotionInterpolationError::new(
            MotionInterpolationErrorKind::BoundsExceeded,
            format!("motion property {} rejected a transition value: {error}", property.name()),
        )
    })
}
