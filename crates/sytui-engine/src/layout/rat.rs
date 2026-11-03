use super::limits::LayoutError;
use super::model::MAX_RATIONAL_COMPONENT;

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub(crate) struct Rat {
    pub(crate) numerator: i128,
    pub(crate) denominator: i128,
}

impl Rat {
    pub(crate) const fn zero() -> Self {
        Self { numerator: 0, denominator: 1 }
    }

    pub(crate) fn integer(value: u32) -> Self {
        Self { numerator: i128::from(value), denominator: 1 }
    }

    pub(crate) fn from_i128(numerator: i128, denominator: i128) -> Result<Self, LayoutError> {
        if denominator == 0 {
            return Err(LayoutError::invalid("layout rational denominator must be non-zero"));
        }
        let mut numerator = numerator;
        let mut denominator = denominator;
        if denominator < 0 {
            numerator = numerator.checked_neg().ok_or_else(LayoutError::overflow)?;
            denominator = denominator.checked_neg().ok_or_else(LayoutError::overflow)?;
        }
        let divisor = gcd(numerator, denominator)?;
        let numerator = numerator / divisor;
        let denominator = denominator / divisor;
        let magnitude = numerator.checked_abs().ok_or_else(LayoutError::overflow)?;
        if magnitude > MAX_RATIONAL_COMPONENT || denominator > MAX_RATIONAL_COMPONENT {
            return Err(LayoutError::overflow());
        }
        Ok(Self { numerator, denominator })
    }

    pub(crate) fn add(self, other: Self) -> Result<Self, LayoutError> {
        let left =
            self.numerator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        let right =
            other.numerator.checked_mul(self.denominator).ok_or_else(LayoutError::overflow)?;
        let numerator = left.checked_add(right).ok_or_else(LayoutError::overflow)?;
        let denominator =
            self.denominator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        Self::from_i128(numerator, denominator)
    }

    pub(crate) fn subtract(self, other: Self) -> Result<Self, LayoutError> {
        let numerator = other.numerator.checked_neg().ok_or_else(LayoutError::overflow)?;
        self.add(Self { numerator, denominator: other.denominator })
    }

    pub(crate) fn multiply(self, other: Self) -> Result<Self, LayoutError> {
        let numerator =
            self.numerator.checked_mul(other.numerator).ok_or_else(LayoutError::overflow)?;
        let denominator =
            self.denominator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        Self::from_i128(numerator, denominator)
    }

    pub(crate) fn divide(self, other: Self) -> Result<Self, LayoutError> {
        if other.numerator == 0 {
            return Err(LayoutError::invalid("layout division by zero"));
        }
        let numerator =
            self.numerator.checked_mul(other.denominator).ok_or_else(LayoutError::overflow)?;
        let denominator =
            self.denominator.checked_mul(other.numerator).ok_or_else(LayoutError::overflow)?;
        Self::from_i128(numerator, denominator)
    }

    pub(crate) fn compare(self, other: Self) -> std::cmp::Ordering {
        let left_sign = self.numerator.signum();
        let right_sign = other.numerator.signum();
        if left_sign != right_sign {
            return left_sign.cmp(&right_sign);
        }
        let left = self.numerator.unsigned_abs() * other.denominator.unsigned_abs();
        let right = other.numerator.unsigned_abs() * self.denominator.unsigned_abs();
        if left_sign.is_negative() { right.cmp(&left) } else { left.cmp(&right) }
    }

    pub(crate) fn maximum(self, other: Self) -> Self {
        if self.compare(other).is_ge() { self } else { other }
    }

    pub(crate) fn minimum(self, other: Self) -> Self {
        if self.compare(other).is_le() { self } else { other }
    }

    pub(crate) fn is_positive(self) -> bool {
        self.numerator > 0
    }

    pub(crate) fn is_negative(self) -> bool {
        self.numerator < 0
    }

    pub(crate) fn is_zero(self) -> bool {
        self.numerator == 0
    }
}

pub(crate) fn gcd(left: i128, right: i128) -> Result<i128, LayoutError> {
    let mut a = left.checked_abs().ok_or_else(LayoutError::overflow)?;
    let mut b = right.checked_abs().ok_or_else(LayoutError::overflow)?;
    while b != 0 {
        let remainder = a % b;
        a = b;
        b = remainder;
    }
    Ok(if a == 0 { 1 } else { a })
}

pub(crate) fn clamp(value: Rat, minimum: Option<u32>, maximum: Option<u32>) -> Rat {
    let value = minimum.map_or(value, |minimum| value.maximum(Rat::integer(minimum)));
    maximum.map_or(value, |maximum| value.minimum(Rat::integer(maximum)))
}
/// Rounds a rational cell edge to the nearest integer, ties toward positive infinity.
///
/// Rounding is translation-equivariant (`quantize(x + n) == quantize(x) + n` for integral
/// `n`), so integral paddings, borders, gaps and fixed sizes survive quantization at any
/// fractional origin, and monotone, so nested boxes stay inside their parents. Ties-to-even
/// is deliberately avoided: it rounds `51.5` and `52.5` to the same cell and collapses a
/// one-cell inset.
pub(crate) fn quantize(value: Rat) -> Result<i128, LayoutError> {
    let quotient = value.numerator.div_euclid(value.denominator);
    let remainder = value.numerator.rem_euclid(value.denominator);
    let doubled = remainder.checked_mul(2).ok_or_else(LayoutError::overflow)?;
    if doubled < value.denominator {
        Ok(quotient)
    } else {
        quotient.checked_add(1).ok_or_else(LayoutError::overflow)
    }
}
