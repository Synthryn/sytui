use super::{
    model::{MOTION_PROGRESS_MAX, MotionInterpolationError, MotionInterpolationErrorKind},
    validation::{validate_length, validate_progress, validate_transformed_bounds},
};
use crate::{LayoutLength, MotionEasing, PaintColor, PaintRect, PaintTransform, StyleValue};

const PROGRESS_DENOMINATOR: i128 = 10_000;

/// Apply one bounded easing function to normalized progress.
///
/// # Errors
///
/// Returns an error when progress or easing metadata is outside the bounded
/// motion contract.
pub fn ease_motion_progress(
    easing: MotionEasing,
    progress: u16,
) -> Result<u16, MotionInterpolationError> {
    validate_progress(progress)?;
    match easing {
        MotionEasing::Linear => Ok(progress),
        MotionEasing::Ease => cubic_bezier_progress(progress, 2_500, 1_000, 2_500, 10_000),
        MotionEasing::EaseIn => cubic_bezier_progress(progress, 4_200, 0, 10_000, 10_000),
        MotionEasing::EaseOut => cubic_bezier_progress(progress, 0, 0, 5_800, 10_000),
        MotionEasing::EaseInOut => cubic_bezier_progress(progress, 4_200, 0, 5_800, 10_000),
        MotionEasing::StepStart => step_progress(progress, 1, true),
        MotionEasing::StepEnd => step_progress(progress, 1, false),
        MotionEasing::CubicBezier { x1, y1, x2, y2 } => {
            if !(0..=10_000).contains(&x1)
                || !(0..=10_000).contains(&x2)
                || !(-10_000..=20_000).contains(&y1)
                || !(-10_000..=20_000).contains(&y2)
            {
                return Err(MotionInterpolationError::new(
                    MotionInterpolationErrorKind::InvalidTiming,
                    "motion cubic-bezier control points exceed the bounded domain",
                ));
            }
            cubic_bezier_progress(
                progress,
                i128::from(x1),
                i128::from(y1),
                i128::from(x2),
                i128::from(y2),
            )
        }
        MotionEasing::Steps { count, start } => step_progress(progress, count, start),
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn step_progress(progress: u16, count: u16, start: bool) -> Result<u16, MotionInterpolationError> {
    validate_progress(progress)?;
    if count == 0 {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::InvalidTiming,
            "motion steps count must be non-zero",
        ));
    }
    if usize::from(count) > crate::MAX_MOTION_PROPERTIES * 256 {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::InvalidTiming,
            "motion steps count exceeds the bounded motion contract",
        ));
    }
    let count = u32::from(count);
    let progress = u32::from(progress);
    if start && progress == 0 {
        let value = u32::from(MOTION_PROGRESS_MAX) / count;
        return u16::try_from(value).map_err(|_| {
            MotionInterpolationError::arithmetic("motion steps progress was not representable")
        });
    }
    let step = if start {
        progress
            .checked_mul(count)
            .and_then(|value| value.checked_add(u32::from(MOTION_PROGRESS_MAX) - 1))
            .ok_or_else(|| MotionInterpolationError::arithmetic("motion steps overflowed"))?
            / u32::from(MOTION_PROGRESS_MAX)
    } else {
        progress
            .checked_mul(count)
            .ok_or_else(|| MotionInterpolationError::arithmetic("motion steps overflowed"))?
            / u32::from(MOTION_PROGRESS_MAX)
    };
    let value = step
        .checked_mul(u32::from(MOTION_PROGRESS_MAX))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion steps progress overflowed"))?
        / count;
    u16::try_from(value.min(u32::from(MOTION_PROGRESS_MAX))).map_err(|_| {
        MotionInterpolationError::arithmetic("motion steps progress was not representable")
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn cubic_bezier_progress(
    progress: u16,
    x1: i128,
    y1: i128,
    x2: i128,
    y2: i128,
) -> Result<u16, MotionInterpolationError> {
    validate_progress(progress)?;
    if progress == 0 || progress == MOTION_PROGRESS_MAX {
        return Ok(progress);
    }
    let mut low = 0_i128;
    let mut high = PROGRESS_DENOMINATOR;
    for _ in 0..16 {
        let middle = (low + high) / 2;
        if cubic_component(middle, x1, x2) < i128::from(progress) * PROGRESS_DENOMINATOR.pow(3) {
            low = middle + 1;
        } else {
            high = middle;
        }
    }
    let t = (low + high) / 2;
    let value = round_div_signed(cubic_component(t, y1, y2), PROGRESS_DENOMINATOR.pow(3))
        .ok_or_else(|| MotionInterpolationError::arithmetic("cubic-bezier result overflowed"))?;
    u16::try_from(value.clamp(0, PROGRESS_DENOMINATOR)).map_err(|_| {
        MotionInterpolationError::arithmetic("cubic-bezier result was not representable")
    })
}

fn cubic_component(t: i128, first: i128, second: i128) -> i128 {
    let inverse = PROGRESS_DENOMINATOR - t;
    3 * inverse * inverse * t * first
        + 3 * inverse * t * t * second
        + t * t * t * PROGRESS_DENOMINATOR
}

/// Interpolate two values in one supported typed family.
///
/// # Errors
///
/// Returns an error when progress is invalid, values use different families,
/// or the family has no continuous interpolation contract.
pub fn interpolate_style_value(
    from: &StyleValue,
    to: &StyleValue,
    progress: u16,
) -> Result<StyleValue, MotionInterpolationError> {
    validate_progress(progress)?;
    if from.kind() != to.kind() {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            format!("cannot interpolate {} with {}", from.kind().as_str(), to.kind().as_str()),
        ));
    }
    if let (
        StyleValue::Fraction { denominator: from_denominator, .. },
        StyleValue::Fraction { denominator: to_denominator, .. },
    ) = (from, to)
    {
        if *from_denominator == 0 || *to_denominator == 0 {
            return Err(MotionInterpolationError::bounds("fraction denominator must be positive"));
        }
    }
    match (from, to) {
        (StyleValue::Integer(from), StyleValue::Integer(to)) => {
            Ok(StyleValue::Integer(interpolate_signed(*from, *to, progress)?))
        }
        (
            StyleValue::FixedPoint { raw: from, scale: from_scale },
            StyleValue::FixedPoint { raw: to, scale: to_scale },
        ) if from_scale == to_scale => Ok(StyleValue::FixedPoint {
            raw: interpolate_signed(*from, *to, progress)?,
            scale: *from_scale,
        }),
        (
            StyleValue::FixedPoint { scale: from_scale, .. },
            StyleValue::FixedPoint { scale: to_scale, .. },
        ) => Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            format!("fixed-point scales {from_scale} and {to_scale} differ"),
        )),
        (from @ StyleValue::Fraction { .. }, StyleValue::Fraction { .. }) if progress == 0 => {
            Ok(from.clone())
        }
        (StyleValue::Fraction { .. }, to @ StyleValue::Fraction { .. })
            if progress == MOTION_PROGRESS_MAX =>
        {
            Ok(to.clone())
        }
        (
            StyleValue::Fraction { numerator: from_numerator, denominator: from_denominator },
            StyleValue::Fraction { numerator: to_numerator, denominator: to_denominator },
        ) => interpolate_fraction(
            *from_numerator,
            *from_denominator,
            *to_numerator,
            *to_denominator,
            progress,
        ),
        (StyleValue::Length(from), StyleValue::Length(to)) => {
            interpolate_length(*from, *to, progress)
        }
        (StyleValue::Color(from), StyleValue::Color(to)) => {
            Ok(StyleValue::Color(interpolate_color(*from, *to, progress)?))
        }
        (StyleValue::Boolean(_), StyleValue::Boolean(_))
        | (StyleValue::SemanticColor(_), StyleValue::SemanticColor(_))
        | (StyleValue::Text(_), StyleValue::Text(_))
        | (StyleValue::Bytes(_), StyleValue::Bytes(_))
        | (StyleValue::Enum(_), StyleValue::Enum(_)) => Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::UnsupportedValue,
            "value family has no continuous interpolation contract",
        )),
        _ => Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::ValueKindMismatch,
            "value family has no matching interpolation implementation",
        )),
    }
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn interpolate_signed(from: i64, to: i64, progress: u16) -> Result<i64, MotionInterpolationError> {
    let delta = i128::from(to)
        .checked_sub(i128::from(from))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value delta overflowed"))?;
    let scaled = delta
        .checked_mul(i128::from(progress))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value scale overflowed"))?;
    let numerator = i128::from(from)
        .checked_mul(PROGRESS_DENOMINATOR)
        .and_then(|value| value.checked_add(scaled))
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value numerator overflowed"))?;
    let value = round_div_signed(numerator, PROGRESS_DENOMINATOR)
        .ok_or_else(|| MotionInterpolationError::arithmetic("motion value division overflowed"))?;
    i64::try_from(value).map_err(|_| {
        MotionInterpolationError::arithmetic("motion value result was not representable")
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn interpolate_fraction(
    from_numerator: i64,
    from_denominator: u64,
    to_numerator: i64,
    to_denominator: u64,
    progress: u16,
) -> Result<StyleValue, MotionInterpolationError> {
    if from_denominator == 0 || to_denominator == 0 {
        return Err(MotionInterpolationError::bounds("fraction denominator must be positive"));
    }
    let (from_numerator, from_denominator) = reduce_fraction(from_numerator, from_denominator)?;
    let (to_numerator, to_denominator) = reduce_fraction(to_numerator, to_denominator)?;
    let left = from_numerator
        .checked_mul(to_denominator)
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction numerator overflowed"))?;
    let right = to_numerator
        .checked_mul(from_denominator)
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction numerator overflowed"))?;
    let denominator = from_denominator
        .checked_mul(to_denominator)
        .and_then(|value| value.checked_mul(PROGRESS_DENOMINATOR))
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction denominator overflowed"))?;
    let numerator = left
        .checked_mul(PROGRESS_DENOMINATOR - i128::from(progress))
        .and_then(|value| value.checked_add(right.checked_mul(i128::from(progress))?))
        .ok_or_else(|| MotionInterpolationError::arithmetic("fraction interpolation overflowed"))?;
    let divisor = i128::try_from(gcd_i128(numerator.unsigned_abs(), denominator.unsigned_abs()))
        .map_err(|_| {
            MotionInterpolationError::arithmetic("fraction divisor was not representable")
        })?;
    let numerator = numerator / divisor;
    let denominator = denominator / divisor;
    Ok(StyleValue::Fraction {
        numerator: i64::try_from(numerator).map_err(|_| {
            MotionInterpolationError::arithmetic("fraction numerator was not representable")
        })?,
        denominator: u64::try_from(denominator).map_err(|_| {
            MotionInterpolationError::arithmetic("fraction denominator was not representable")
        })?,
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn reduce_fraction(
    numerator: i64,
    denominator: u64,
) -> Result<(i128, i128), MotionInterpolationError> {
    if denominator == 0 {
        return Err(MotionInterpolationError::bounds("fraction denominator must be positive"));
    }
    let divisor =
        i128::try_from(gcd_i128(u128::from(numerator.unsigned_abs()), u128::from(denominator)))
            .map_err(|_| {
                MotionInterpolationError::arithmetic("fraction divisor was not representable")
            })?;
    Ok((i128::from(numerator) / divisor, i128::from(denominator) / divisor))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn interpolate_length(
    from: LayoutLength,
    to: LayoutLength,
    progress: u16,
) -> Result<StyleValue, MotionInterpolationError> {
    let value = match (from, to) {
        (LayoutLength::Fixed(from), LayoutLength::Fixed(to)) => LayoutLength::Fixed(
            u32::try_from(interpolate_unsigned(u64::from(from), u64::from(to), progress)?)
                .map_err(|_| MotionInterpolationError::bounds("fixed length exceeded bounds"))?,
        ),
        (LayoutLength::Percent(from), LayoutLength::Percent(to)) => LayoutLength::Percent(
            u32::try_from(interpolate_unsigned(u64::from(from), u64::from(to), progress)?)
                .map_err(|_| {
                    MotionInterpolationError::bounds("percentage length exceeded bounds")
                })?,
        ),
        (
            LayoutLength::Flex { grow: from_grow, shrink: from_shrink },
            LayoutLength::Flex { grow: to_grow, shrink: to_shrink },
        ) => LayoutLength::Flex {
            grow: u32::try_from(interpolate_unsigned(
                u64::from(from_grow),
                u64::from(to_grow),
                progress,
            )?)
            .map_err(|_| MotionInterpolationError::bounds("flex grow exceeded bounds"))?,
            shrink: u32::try_from(interpolate_unsigned(
                u64::from(from_shrink),
                u64::from(to_shrink),
                progress,
            )?)
            .map_err(|_| MotionInterpolationError::bounds("flex shrink exceeded bounds"))?,
        },
        (LayoutLength::Auto, LayoutLength::Auto) => {
            return Err(MotionInterpolationError::new(
                MotionInterpolationErrorKind::UnsupportedValue,
                "automatic lengths have no continuous interpolation contract",
            ));
        }
        _ => {
            return Err(MotionInterpolationError::new(
                MotionInterpolationErrorKind::ValueKindMismatch,
                "length values must share one layout family",
            ));
        }
    };
    validate_length(value)?;
    Ok(StyleValue::Length(value))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn interpolate_unsigned(
    from: u64,
    to: u64,
    progress: u16,
) -> Result<u64, MotionInterpolationError> {
    let from = i128::from(from);
    let to = i128::from(to);
    let delta = to
        .checked_sub(from)
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned delta overflowed"))?;
    let scaled = delta
        .checked_mul(i128::from(progress))
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned scale overflowed"))?;
    let numerator = from
        .checked_mul(PROGRESS_DENOMINATOR)
        .and_then(|value| value.checked_add(scaled))
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned numerator overflowed"))?;
    let value = round_div_signed(numerator, PROGRESS_DENOMINATOR)
        .ok_or_else(|| MotionInterpolationError::arithmetic("unsigned division overflowed"))?;
    u64::try_from(value)
        .map_err(|_| MotionInterpolationError::bounds("unsigned interpolation became negative"))
}

fn interpolate_color(
    from: PaintColor,
    to: PaintColor,
    progress: u16,
) -> Result<PaintColor, MotionInterpolationError> {
    Ok(PaintColor::rgba(
        interpolate_channel(from.red, to.red, progress)?,
        interpolate_channel(from.green, to.green, progress)?,
        interpolate_channel(from.blue, to.blue, progress)?,
        interpolate_channel(from.alpha, to.alpha, progress)?,
    ))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn interpolate_channel(from: u8, to: u8, progress: u16) -> Result<u8, MotionInterpolationError> {
    let value = interpolate_signed(i64::from(from), i64::from(to), progress)?;
    u8::try_from(value)
        .map_err(|_| MotionInterpolationError::bounds("color channel exceeded bounds"))
}

/// Interpolate the accepted integer-coefficient [`PaintTransform`] form.
///
/// # Errors
///
/// Returns an error when progress, transform coefficients, or intermediate
/// values exceed the bounded paint contract.
pub fn interpolate_paint_transform(
    from: PaintTransform,
    to: PaintTransform,
    progress: u16,
) -> Result<PaintTransform, MotionInterpolationError> {
    validate_progress(progress)?;
    from.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    to.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    let result = PaintTransform::new(
        interpolate_signed_i32(from.m11, to.m11, progress)?,
        interpolate_signed_i32(from.m12, to.m12, progress)?,
        interpolate_signed_i32(from.m21, to.m21, progress)?,
        interpolate_signed_i32(from.m22, to.m22, progress)?,
        interpolate_signed_i32(from.tx, to.tx, progress)?,
        interpolate_signed_i32(from.ty, to.ty, progress)?,
    );
    result.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    Ok(result)
}

/// Interpolate a paint transform while requiring its transformed damage bounds to fit.
///
/// # Errors
///
/// Returns an error when the source or transformed damage rectangle is empty,
/// outside the bounded paint domain, or overflows checked geometry arithmetic.
pub fn interpolate_paint_transform_with_bounds(
    from: PaintTransform,
    to: PaintTransform,
    progress: u16,
    bounds: PaintRect,
) -> Result<PaintTransform, MotionInterpolationError> {
    bounds.validate().map_err(|error| MotionInterpolationError::bounds(error.to_string()))?;
    validate_transformed_bounds(bounds, from)?;
    validate_transformed_bounds(bounds, to)?;
    let result = interpolate_paint_transform(from, to, progress)?;
    validate_transformed_bounds(bounds, result)?;
    Ok(result)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn interpolate_signed_i32(
    from: i32,
    to: i32,
    progress: u16,
) -> Result<i32, MotionInterpolationError> {
    let value = interpolate_signed(i64::from(from), i64::from(to), progress)?;
    i32::try_from(value)
        .map_err(|_| MotionInterpolationError::bounds("transform component exceeded bounds"))
}

fn round_div_signed(numerator: i128, denominator: i128) -> Option<i128> {
    if denominator <= 0 {
        return None;
    }
    let sign = if numerator < 0 { -1 } else { 1 };
    let magnitude = numerator.checked_abs()?;
    let quotient = magnitude / denominator;
    let remainder = magnitude % denominator;
    let rounded = quotient.checked_add(i128::from(remainder * 2 >= denominator))?;
    rounded.checked_mul(sign)
}

fn gcd_i128(mut left: u128, mut right: u128) -> u128 {
    while right != 0 {
        let remainder = left % right;
        left = right;
        right = remainder;
    }
    left.max(1)
}
