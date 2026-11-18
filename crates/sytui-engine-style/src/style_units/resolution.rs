use super::{
    LayoutLength, LayoutSize, MAX_LAYOUT_DIMENSION, MAX_STYLE_UNIT_FLEX_WEIGHT,
    MAX_STYLE_UNIT_PERCENT_BASIS_POINTS, PERCENT_BASIS_POINTS_PER_HUNDRED, ResolvedStyleLength,
    StyleResolutionContext, StyleResolutionTarget, StyleUnitAxis, StyleUnitError, StyleUnresolved,
};

pub(super) fn validate_layout_length(length: LayoutLength) -> Result<(), StyleUnitError> {
    match length {
        LayoutLength::Fixed(value) if value <= MAX_LAYOUT_DIMENSION => Ok(()),
        LayoutLength::Fixed(_) => Err(StyleUnitError::limit(format!(
            "cell length exceeds maximum {MAX_LAYOUT_DIMENSION}"
        ))),
        LayoutLength::Percent(value) if value <= MAX_STYLE_UNIT_PERCENT_BASIS_POINTS => Ok(()),
        LayoutLength::Percent(_) => Err(StyleUnitError::limit(format!(
            "percentage exceeds maximum {MAX_STYLE_UNIT_PERCENT_BASIS_POINTS}"
        ))),
        LayoutLength::Auto => Ok(()),
        LayoutLength::Flex { grow, shrink }
            if grow <= MAX_STYLE_UNIT_FLEX_WEIGHT && shrink <= MAX_STYLE_UNIT_FLEX_WEIGHT =>
        {
            Ok(())
        }
        LayoutLength::Flex { .. } => Err(StyleUnitError::limit(format!(
            "flex weight exceeds maximum {MAX_STYLE_UNIT_FLEX_WEIGHT}"
        ))),
    }
}

pub(super) fn validate_size(size: LayoutSize, label: &str) -> Result<(), StyleUnitError> {
    if size.width > MAX_LAYOUT_DIMENSION || size.height > MAX_LAYOUT_DIMENSION {
        return Err(StyleUnitError::limit(format!(
            "{label} exceeds maximum dimension {MAX_LAYOUT_DIMENSION}"
        )));
    }
    Ok(())
}

pub(super) fn resolve_layout_length(
    length: LayoutLength,
    context: &StyleResolutionContext,
    axis: StyleUnitAxis,
    target: StyleResolutionTarget,
) -> Result<ResolvedStyleLength, StyleUnitError> {
    match length {
        LayoutLength::Fixed(value) => resolve_cells(value, context, axis, target),
        LayoutLength::Percent(basis_points) => {
            resolve_basis(axis, basis_points, context.containing, context, target)
        }
        LayoutLength::Auto => {
            let Some(intrinsic) = context.intrinsic else {
                return Ok(ResolvedStyleLength::Unresolved(StyleUnresolved::MissingIntrinsic));
            };
            resolve_cells(axis.select(intrinsic), context, axis, target)
        }
        LayoutLength::Flex { .. } => Ok(ResolvedStyleLength::Unresolved(StyleUnresolved::Flexible)),
    }
}

pub(super) fn resolve_relative(
    unit_axis: StyleUnitAxis,
    basis_points: u32,
    basis: LayoutSize,
    context: &StyleResolutionContext,
    target: StyleResolutionTarget,
) -> Result<ResolvedStyleLength, StyleUnitError> {
    resolve_basis(unit_axis, basis_points, basis, context, target)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn resolve_basis(
    basis_axis: StyleUnitAxis,
    basis_points: u32,
    basis: LayoutSize,
    context: &StyleResolutionContext,
    target: StyleResolutionTarget,
) -> Result<ResolvedStyleLength, StyleUnitError> {
    let cells = u128::from(basis_axis.select(basis));
    match target {
        StyleResolutionTarget::Cell => {
            let numerator = cells
                .checked_mul(u128::from(basis_points))
                .ok_or_else(|| StyleUnitError::overflow("resolved cell length overflowed"))?;
            let value = round_half_even(numerator, u128::from(PERCENT_BASIS_POINTS_PER_HUNDRED))?;
            let value = u32::try_from(value)
                .map_err(|_| StyleUnitError::overflow("resolved cell length exceeds u32"))?;
            Ok(ResolvedStyleLength::Cells(value))
        }
        StyleResolutionTarget::Native => {
            let Some(metrics) = context.pixel_metrics else {
                return Ok(ResolvedStyleLength::Unresolved(StyleUnresolved::MissingPixelMetrics));
            };
            let pixels = cells
                .checked_mul(u128::from(basis_axis.pixel_metric(metrics)))
                .and_then(|value| value.checked_mul(u128::from(basis_points)))
                .ok_or_else(|| StyleUnitError::overflow("resolved pixel length overflowed"))?;
            let pixels = round_half_even(pixels, u128::from(PERCENT_BASIS_POINTS_PER_HUNDRED))?;
            let pixels = u32::try_from(pixels)
                .map_err(|_| StyleUnitError::overflow("resolved pixel length exceeds u32"))?;
            Ok(ResolvedStyleLength::Pixels(pixels))
        }
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn resolve_cells(
    cells: u32,
    context: &StyleResolutionContext,
    axis: StyleUnitAxis,
    target: StyleResolutionTarget,
) -> Result<ResolvedStyleLength, StyleUnitError> {
    match target {
        StyleResolutionTarget::Cell => Ok(ResolvedStyleLength::Cells(cells)),
        StyleResolutionTarget::Native => {
            let Some(metrics) = context.pixel_metrics else {
                return Ok(ResolvedStyleLength::Unresolved(StyleUnresolved::MissingPixelMetrics));
            };
            let pixels = u128::from(cells)
                .checked_mul(u128::from(axis.pixel_metric(metrics)))
                .ok_or_else(|| StyleUnitError::overflow("resolved pixel length overflowed"))?;
            let pixels = u32::try_from(pixels)
                .map_err(|_| StyleUnitError::overflow("resolved pixel length exceeds u32"))?;
            Ok(ResolvedStyleLength::Pixels(pixels))
        }
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn resolve_pixel_logical(
    pixels: u32,
    context: &StyleResolutionContext,
    axis: StyleUnitAxis,
    target: StyleResolutionTarget,
) -> Result<ResolvedStyleLength, StyleUnitError> {
    match target {
        StyleResolutionTarget::Native => Ok(ResolvedStyleLength::Pixels(pixels)),
        StyleResolutionTarget::Cell => {
            let metric = context
                .pixel_metrics
                .map_or_else(|| axis.fallback_pixel_metric(), |metrics| axis.pixel_metric(metrics));
            let cells = quantize_logical_pixels(i64::from(pixels), metric);
            let cells = u32::try_from(cells)
                .map_err(|_| StyleUnitError::overflow("resolved cell length exceeds u32"))?;
            Ok(ResolvedStyleLength::Cells(cells))
        }
    }
}

/// Fallback cell width in logical pixels when no cell geometry has been measured.
pub(crate) const FALLBACK_CELL_WIDTH_PIXELS: u32 = 8;
/// Fallback cell height in logical pixels when no cell geometry has been measured.
pub(crate) const FALLBACK_CELL_HEIGHT_PIXELS: u32 = 16;

/// Quantize signed logical pixels to cells along one axis (D-05).
///
/// `q(0) = 0` and `q(x) = sign(x) * max(1, floor(|x| / metric + 1/2))`, so exact
/// halves round away from zero and any non-zero length keeps at least one cell.
/// A zero metric is treated as one pixel.
#[must_use]
pub(crate) fn quantize_logical_pixels(pixels: i64, metric: u32) -> i64 {
    if pixels == 0 {
        return 0;
    }
    let metric = i128::from(metric.max(1));
    let magnitude = i128::from(pixels).abs();
    // floor(|x| / m + 1/2) == floor((2|x| + m) / 2m)
    let cells = ((2 * magnitude + metric) / (2 * metric)).max(1);
    // `cells <= |pixels| + 1 <= i64::MAX` for every metric >= 1 and |pixels| < i64::MAX.
    let cells = i64::try_from(cells).unwrap_or(i64::MAX);
    if pixels < 0 { -cells } else { cells }
}

pub(super) fn clamp_resolved(
    value: Result<ResolvedStyleLength, StyleUnitError>,
    minimum: Option<Result<ResolvedStyleLength, StyleUnitError>>,
    maximum: Option<Result<ResolvedStyleLength, StyleUnitError>>,
) -> Result<ResolvedStyleLength, StyleUnitError> {
    let value = value?;
    let minimum = minimum.transpose()?.unwrap_or(value);
    let maximum = maximum.transpose()?.unwrap_or(value);
    match (value, minimum, maximum) {
        (
            ResolvedStyleLength::Cells(value),
            ResolvedStyleLength::Cells(minimum),
            ResolvedStyleLength::Cells(maximum),
        ) => {
            if minimum > maximum {
                return Err(StyleUnitError::invalid("minimum style length exceeds maximum"));
            }
            Ok(ResolvedStyleLength::Cells(value.clamp(minimum, maximum)))
        }
        (
            ResolvedStyleLength::Pixels(value),
            ResolvedStyleLength::Pixels(minimum),
            ResolvedStyleLength::Pixels(maximum),
        ) => {
            if minimum > maximum {
                return Err(StyleUnitError::invalid("minimum style length exceeds maximum"));
            }
            Ok(ResolvedStyleLength::Pixels(value.clamp(minimum, maximum)))
        }
        (ResolvedStyleLength::Unresolved(reason), _, _)
        | (_, ResolvedStyleLength::Unresolved(reason), _)
        | (_, _, ResolvedStyleLength::Unresolved(reason)) => {
            Ok(ResolvedStyleLength::Unresolved(reason))
        }
        _ => Err(StyleUnitError::invalid("style length bounds use incompatible targets")),
    }
}

pub(super) fn round_half_even(numerator: u128, denominator: u128) -> Result<u128, StyleUnitError> {
    if denominator == 0 {
        return Err(StyleUnitError::invalid("style length denominator must be non-zero"));
    }
    let quotient = numerator / denominator;
    let remainder = numerator % denominator;
    let doubled = remainder
        .checked_mul(2)
        .ok_or_else(|| StyleUnitError::overflow("style length rounding overflowed"))?;
    if doubled < denominator || (doubled == denominator && quotient % 2 == 0) {
        Ok(quotient)
    } else {
        quotient
            .checked_add(1)
            .ok_or_else(|| StyleUnitError::overflow("style length rounding overflowed"))
    }
}
