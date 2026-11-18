//! Explicit lossy numeric conversion for pixel and layout arithmetic.

/// Converts a number into a narrower or less precise one, clamping instead of wrapping.
///
/// Integer sources clamp to the target range. Float sources truncate toward zero,
/// clamp to the target range, and map NaN to zero. Integer to float conversions round
/// to the nearest representable value.
pub trait SaturatingFrom<S>: Sized {
    /// Converts `source`, clamping to the range of `Self`.
    fn saturating_from(source: S) -> Self;
}

macro_rules! clamp_int {
    ($($source:ty => $($target:ty),+;)+) => {$($(
        impl SaturatingFrom<$source> for $target {
            fn saturating_from(source: $source) -> Self {
                match Self::try_from(source) {
                    Ok(value) => value,
                    Err(_) if source < <$source>::default() => Self::MIN,
                    Err(_) => Self::MAX,
                }
            }
        }
    )+)+};
}

macro_rules! float_to_int {
    ($($source:ty => $($target:ty),+;)+) => {$($(
        impl SaturatingFrom<$source> for $target {
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "float to integer `as` truncates toward zero, saturates, and maps NaN to zero"
            )]
            fn saturating_from(source: $source) -> Self {
                source as Self
            }
        }
    )+)+};
}

macro_rules! float_to_signed {
    ($($source:ty => $($target:ty),+;)+) => {$($(
        impl SaturatingFrom<$source> for $target {
            #[expect(
                clippy::cast_possible_truncation,
                reason = "float to integer `as` truncates toward zero, saturates, and maps NaN to zero"
            )]
            fn saturating_from(source: $source) -> Self {
                source as Self
            }
        }
    )+)+};
}

macro_rules! int_to_float {
    ($($source:ty => $target:ty;)+) => {$(
        impl SaturatingFrom<$source> for $target {
            #[expect(
                clippy::cast_precision_loss,
                reason = "pixel and layout magnitudes round to the nearest float"
            )]
            fn saturating_from(source: $source) -> Self {
                source as Self
            }
        }
    )+};
}

clamp_int! {
    u32 => u8, i32;
    u64 => u32, usize;
    usize => u8, u16, u32;
    i32 => u32, usize;
}
float_to_int! {
    f32 => u32, u8;
    f64 => u32, usize, u16;
}
float_to_signed! {
    f32 => i32, i64;
    f64 => i16;
}
int_to_float! {
    i32 => f32;
    i64 => f32;
    u32 => f32;
    usize => f32;
    u64 => f64;
    usize => f64;
}

#[cfg(test)]
mod tests {
    use super::SaturatingFrom;

    #[test]
    fn integers_clamp_to_the_target_range() {
        assert_eq!(u8::saturating_from(300_u32), u8::MAX);
        assert_eq!(u32::saturating_from(-5_i32), 0);
        assert_eq!(i32::saturating_from(u32::MAX), i32::MAX);
        assert_eq!(usize::saturating_from(7_i32), 7);
    }

    #[test]
    fn floats_truncate_and_saturate() {
        assert_eq!(i32::saturating_from(-1.9_f32), -1);
        assert_eq!(u32::saturating_from(-3.0_f32), 0);
        assert_eq!(u8::saturating_from(999.0_f32), u8::MAX);
        assert_eq!(u32::saturating_from(f32::NAN), 0);
        assert_eq!(f32::saturating_from(3_u32).to_bits(), 3.0_f32.to_bits());
    }
}
