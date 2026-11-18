use super::{
    MAX_PAINT_DIMENSION, PAINT_TRANSFORM_IDENTITY, PaintError, PaintPoint, validate_transform,
};

/// A color the author named from the terminal's own palette.
///
/// RGBA cannot say "the terminal's blue" or "the terminal's foreground", so a
/// color keeps the name next to the RGB it resolves to; backends that can
/// address the palette use it, the rest paint the RGB.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum PaletteColor {
    /// The terminal's own foreground or background; no RGB is known.
    Default,
    /// One of the sixteen base ANSI colors.
    Ansi16(u8),
    /// One of the 256 indexed ANSI colors.
    Ansi256(u8),
}

/// An RGBA color independent of terminal color depth.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Hash)]
pub struct PaintColor {
    /// Red channel.
    pub red: u8,
    /// Green channel.
    pub green: u8,
    /// Blue channel.
    pub blue: u8,
    /// Alpha channel (0 is transparent and 255 is opaque).
    pub alpha: u8,
    /// The terminal palette entry the author named, when there was one.
    ///
    /// [`PaletteColor::Default`] colors carry no RGBA: pixel paint draws
    /// nothing for them. Cell paint fills with the terminal's own background,
    /// clearing what lies beneath, and draws a border in the terminal's own
    /// foreground.
    pub palette: Option<PaletteColor>,
}

impl PaintColor {
    /// Construct an opaque RGB color.
    #[must_use]
    pub const fn rgb(red: u8, green: u8, blue: u8) -> Self {
        Self { red, green, blue, alpha: u8::MAX, palette: None }
    }

    /// Construct an RGBA color.
    #[must_use]
    pub const fn rgba(red: u8, green: u8, blue: u8, alpha: u8) -> Self {
        Self { red, green, blue, alpha, palette: None }
    }

    /// The terminal's own foreground or background, as authored with `default`.
    #[must_use]
    pub const fn terminal_default() -> Self {
        Self { red: 0, green: 0, blue: 0, alpha: 0, palette: Some(PaletteColor::Default) }
    }

    /// Record the palette entry this color was named by.
    #[must_use]
    pub const fn with_palette(mut self, palette: PaletteColor) -> Self {
        self.palette = Some(palette);
        self
    }
}

/// One normalized color stop in a gradient.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct GradientStop {
    /// Position in the inclusive range `0..=10_000`.
    pub position: u16,
    /// Color at this position.
    pub color: PaintColor,
}

impl GradientStop {
    /// Construct a gradient stop. Position validation occurs on node admission.
    #[must_use]
    pub const fn new(position: u16, color: PaintColor) -> Self {
        Self { position, color }
    }
}

/// Affine transform with integer coefficients.
///
/// A point (x, y) maps to (m11*x + m21*y + tx, m12*x + m22*y + ty).
/// Integer coefficients keep cell and graphics lowerers deterministic.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct PaintTransform {
    /// Horizontal contribution from x.
    pub m11: i32,
    /// Vertical contribution from x.
    pub m12: i32,
    /// Horizontal contribution from y.
    pub m21: i32,
    /// Vertical contribution from y.
    pub m22: i32,
    /// Horizontal translation.
    pub tx: i32,
    /// Vertical translation.
    pub ty: i32,
}

impl PaintTransform {
    /// Construct an affine transform without applying admission limits.
    #[must_use]
    pub const fn new(m11: i32, m12: i32, m21: i32, m22: i32, tx: i32, ty: i32) -> Self {
        Self { m11, m12, m21, m22, tx, ty }
    }

    /// Return the identity transform.
    #[must_use]
    pub const fn identity() -> Self {
        Self::new(PAINT_TRANSFORM_IDENTITY, 0, 0, PAINT_TRANSFORM_IDENTITY, 0, 0)
    }

    /// Return an integer translation transform.
    #[must_use]
    pub const fn translation(x: i32, y: i32) -> Self {
        Self::new(PAINT_TRANSFORM_IDENTITY, 0, 0, PAINT_TRANSFORM_IDENTITY, x, y)
    }

    /// Return an integer scale transform.
    #[must_use]
    pub const fn scale(x: i32, y: i32) -> Self {
        Self::new(x, 0, 0, y, 0, 0)
    }

    /// Validate coefficients and translations against default bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a coefficient or translation is outside bounds.
    pub fn validate(self) -> Result<(), PaintError> {
        validate_transform(self, MAX_PAINT_DIMENSION)
    }

    /// Apply with checked arithmetic.
    ///
    /// # Errors
    ///
    /// Returns an error when the transformed point cannot be represented.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn apply(self, point: PaintPoint) -> Result<PaintPoint, PaintError> {
        let x = i64::from(self.m11)
            .checked_mul(i64::from(point.x))
            .and_then(|value| value.checked_add(i64::from(self.m21) * i64::from(point.y)))
            .and_then(|value| value.checked_add(i64::from(self.tx)))
            .ok_or_else(|| {
                PaintError::overflow("paint transform horizontal coordinate overflowed")
            })?;
        let y = i64::from(self.m12)
            .checked_mul(i64::from(point.x))
            .and_then(|value| value.checked_add(i64::from(self.m22) * i64::from(point.y)))
            .and_then(|value| value.checked_add(i64::from(self.ty)))
            .ok_or_else(|| {
                PaintError::overflow("paint transform vertical coordinate overflowed")
            })?;
        let x = i32::try_from(x).map_err(|_| {
            PaintError::overflow("paint transform horizontal coordinate overflowed")
        })?;
        let y = i32::try_from(y)
            .map_err(|_| PaintError::overflow("paint transform vertical coordinate overflowed"))?;
        Ok(PaintPoint::new(x, y))
    }
}

impl Default for PaintTransform {
    fn default() -> Self {
        Self::identity()
    }
}
