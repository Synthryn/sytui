//! Paint values of a style: borders, opacity, gradients, shadows and their cell fallbacks.

use crate::style_color::resolved_paint_color;
use crate::{
    LayoutInsets, LayoutOverflow, NativeTextPolicy, PaintColor, PaintPoint, StackingMetadata,
};
use sytui_protocol::{StyleGradientValue, StyleShadowValue};

use super::{
    model::{MAX_STYLE_RADIUS, StyleError, StyleLayout},
    validation::{validate_insets, validate_stacking},
};

/// A border intent shared by graphical and cell lowerers.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StyleBorder {
    pub(super) widths: LayoutInsets,
    pub(super) color: PaintColor,
}

impl StyleBorder {
    /// Construct and validate a per-edge border.
    ///
    /// # Errors
    ///
    /// Returns an error when an edge width exceeds the bounded cell domain.
    pub fn try_new(widths: LayoutInsets, color: PaintColor) -> Result<Self, StyleError> {
        let value = Self { widths, color };
        value.validate()?;
        Ok(value)
    }

    /// Return a border with no visible edges.
    #[must_use]
    pub const fn none() -> Self {
        Self {
            widths: LayoutInsets { top: 0, right: 0, bottom: 0, left: 0 },
            color: PaintColor::rgba(0, 0, 0, 0),
        }
    }

    /// Return per-edge border widths.
    #[must_use]
    pub const fn widths(self) -> LayoutInsets {
        self.widths
    }

    /// Return the border color.
    #[must_use]
    pub const fn color(self) -> PaintColor {
        self.color
    }

    /// Validate border widths against the style limits.
    ///
    /// # Errors
    ///
    /// Returns an error when an edge width exceeds the bounded cell domain.
    pub fn validate(self) -> Result<(), StyleError> {
        validate_insets(self.widths, "style border widths")
    }
}

/// Intent for applying alpha to a style's paint.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Default)]
pub enum OpacityIntent {
    /// Paint is fully opaque.
    #[default]
    Opaque,
    /// Paint is fully transparent.
    Transparent,
    /// Alpha applies to this paint value.
    Alpha(u8),
    /// Alpha applies to the composed group.
    Group(u8),
}

impl OpacityIntent {
    /// Construct a canonical local alpha intent.
    #[must_use]
    pub const fn alpha(value: u8) -> Self {
        match value {
            0 => Self::Transparent,
            u8::MAX => Self::Opaque,
            value => Self::Alpha(value),
        }
    }

    /// Construct a canonical group alpha intent.
    #[must_use]
    pub const fn group(value: u8) -> Self {
        match value {
            0 => Self::Transparent,
            u8::MAX => Self::Opaque,
            value => Self::Group(value),
        }
    }

    /// Return the effective alpha channel.
    #[must_use]
    pub const fn value(self) -> u8 {
        match self {
            Self::Opaque => u8::MAX,
            Self::Transparent => 0,
            Self::Alpha(value) | Self::Group(value) => value,
        }
    }

    /// Return the explicit cell alpha fallback.
    #[must_use]
    pub const fn cell_fallback(self) -> CellOpacityFallback {
        match self.canonical() {
            Self::Opaque => CellOpacityFallback::Opaque,
            Self::Transparent => CellOpacityFallback::Preblend(0),
            Self::Alpha(value) | Self::Group(value) => CellOpacityFallback::Preblend(value),
        }
    }

    pub(super) const fn canonical(self) -> Self {
        match self {
            Self::Opaque => Self::Opaque,
            Self::Transparent => Self::Transparent,
            Self::Alpha(value) => Self::alpha(value),
            Self::Group(value) => Self::group(value),
        }
    }
}

/// Cell-safe representation of a gradient intent.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CellGradientFallback {
    /// No gradient was requested.
    #[default]
    None,
    /// Declared solid color used by the cell lowerer.
    Solid(PaintColor),
}

/// Cell-safe representation of a shadow intent.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CellShadowFallback {
    /// The shadow is omitted because cells cannot reproduce its effect.
    #[default]
    None,
    /// A zero-blur, zero-spread shadow can be represented as a hard offset.
    Hard { offset: PaintPoint, color: PaintColor },
}

/// Cell-safe representation of a style opacity intent.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Default)]
pub enum CellOpacityFallback {
    /// No alpha work is required.
    #[default]
    Opaque,
    /// The lowerer must preblend against the cell backdrop.
    Preblend(u8),
}

/// Direction of a linear gradient, as CSS `linear-gradient` defines it.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GradientDirection {
    /// Degrees clockwise from up, `0..360`.
    Angle(u16),
    /// Toward one corner; the gradient line is perpendicular to the diagonal
    /// joining the two neighbouring corners.
    Corner {
        /// Whether the corner is on the right edge.
        right: bool,
        /// Whether the corner is on the bottom edge.
        bottom: bool,
    },
}

impl GradientDirection {
    /// Parse `to top`, `to bottom right`, ..., or `<integer>deg`.
    pub fn parse(value: &str) -> Option<Self> {
        let side = |name: &str| match name {
            "top" => Some((0, -1)),
            "right" => Some((1, 0)),
            "bottom" => Some((0, 1)),
            "left" => Some((-1, 0)),
            _ => None,
        };
        if let Some(degrees) = value.strip_suffix("deg") {
            let degrees: i64 = degrees.parse().ok()?;
            return u16::try_from(degrees.rem_euclid(360)).ok().map(Self::Angle);
        }
        let mut words = value.strip_prefix("to ")?.split(' ');
        let first = side(words.next()?)?;
        let Some(second) = words.next() else {
            return Some(Self::Angle(match first {
                (0, -1) => 0,
                (1, 0) => 90,
                (0, 1) => 180,
                _ => 270,
            }));
        };
        let second = side(second)?;
        if words.next().is_some() {
            return None;
        }
        // One vertical and one horizontal side name a corner, in either order.
        let (x, y) = (first.0 + second.0, first.1 + second.1);
        (x != 0 && y != 0).then_some(Self::Corner { right: x > 0, bottom: y > 0 })
    }

    /// Unit direction of the gradient line for a `width` x `height` box, with
    /// y growing downward.
    #[must_use]
    pub fn unit_vector(self, width: f64, height: f64) -> (f64, f64) {
        match self {
            Self::Angle(degrees) => {
                let radians = f64::from(degrees).to_radians();
                (radians.sin(), -radians.cos())
            }
            Self::Corner { right, bottom } => {
                let length = width.hypot(height);
                if length == 0.0 {
                    return (0.0, 0.0);
                }
                let sx = if right { 1.0 } else { -1.0 };
                let sy = if bottom { 1.0 } else { -1.0 };
                (sx * height / length, sy * width / length)
            }
        }
    }
}

/// Rich paint values held by a computed style.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StylePaint {
    pub(super) foreground: PaintColor,
    pub(super) background: PaintColor,
    pub(super) border: StyleBorder,
    pub(super) radius: u32,
    /// Per-corner overrides of `radius`, clockwise from the top-left.
    pub(super) corner_radii: [Option<u32>; 4],
    pub(super) gradient: Option<StyleGradientValue>,
    pub(super) gradient_direction: Option<GradientDirection>,
    pub(super) gradient_shape: crate::GradientShape,
    pub(super) shadow: Option<StyleShadowValue>,
    pub(super) shadow_inset: bool,
    pub(super) opacity: OpacityIntent,
}

impl StylePaint {
    /// Construct and validate rich paint values.
    ///
    /// # Errors
    ///
    /// Returns an error when a border, radius, gradient, shadow, or opacity
    /// value exceeds the style domain.
    pub fn try_new(
        foreground: PaintColor,
        background: PaintColor,
        border: StyleBorder,
        radius: u32,
        gradient: Option<StyleGradientValue>,
        shadow: Option<StyleShadowValue>,
        opacity: OpacityIntent,
    ) -> Result<Self, StyleError> {
        let value = Self {
            foreground,
            background,
            border,
            radius,
            corner_radii: [None; 4],
            gradient,
            gradient_direction: None,
            gradient_shape: crate::GradientShape::Line,
            shadow,
            shadow_inset: false,
            opacity: opacity.canonical(),
        };
        value.validate()?;
        Ok(value)
    }

    /// Return foreground color.
    #[must_use]
    pub const fn foreground(&self) -> PaintColor {
        self.foreground
    }

    /// Return the declared solid background.
    #[must_use]
    pub const fn background(&self) -> PaintColor {
        self.background
    }

    /// Return border intent.
    #[must_use]
    pub const fn border(&self) -> StyleBorder {
        self.border
    }

    /// Return uniform radius.
    #[must_use]
    pub const fn radius(&self) -> u32 {
        self.radius
    }

    /// Return rich gradient intent.
    #[must_use]
    pub fn gradient(&self) -> Option<&StyleGradientValue> {
        self.gradient.as_ref()
    }

    /// Return the authored gradient direction; `None` keeps the default
    /// top-left to bottom-right line.
    #[must_use]
    pub const fn gradient_direction(&self) -> Option<GradientDirection> {
        self.gradient_direction
    }

    /// Return the effective corner radii: each corner override, else the
    /// uniform radius.
    #[must_use]
    pub fn radii(&self) -> crate::CornerRadii {
        let [top_left, top_right, bottom_right, bottom_left] =
            self.corner_radii.map(|corner| corner.unwrap_or(self.radius));
        crate::CornerRadii::circles([top_left, top_right, bottom_right, bottom_left])
    }

    /// Override individual corner radii, clockwise from the top-left.
    ///
    /// # Errors
    ///
    /// Returns an error when a corner radius exceeds the style radius limit.
    pub fn with_corner_radii(mut self, corner_radii: [Option<u32>; 4]) -> Result<Self, StyleError> {
        self.corner_radii = corner_radii;
        self.validate()?;
        Ok(self)
    }

    /// The paint of the part of an inline box that is on one line: only its `first` part has the
    /// left border and corners, and only its `last` the right ones, as `box-decoration-break:
    /// slice` cuts them.
    #[must_use]
    pub fn on_line(mut self, first: bool, last: bool) -> Self {
        let [top_left, top_right, bottom_right, bottom_left] =
            self.corner_radii.map(|corner| corner.unwrap_or(self.radius));
        let kept = |radius: u32, keep: bool| Some(if keep { radius } else { 0 });
        self.corner_radii = [
            kept(top_left, first),
            kept(top_right, last),
            kept(bottom_right, last),
            kept(bottom_left, first),
        ];
        if !first {
            self.border.widths.left = 0;
        }
        if !last {
            self.border.widths.right = 0;
        }
        self
    }

    /// Whether the shadow paints inside the box (CSS `inset`).
    #[must_use]
    pub const fn shadow_inset(&self) -> bool {
        self.shadow_inset
    }

    /// Paint the shadow inside the box instead of outside it.
    #[must_use]
    pub const fn with_shadow_inset(mut self, inset: bool) -> Self {
        self.shadow_inset = inset;
        self
    }

    /// How the gradient maps the box to its stops.
    #[must_use]
    pub const fn gradient_shape(&self) -> crate::GradientShape {
        self.gradient_shape
    }

    /// Paint the gradient with the given shape instead of along a line.
    #[must_use]
    pub const fn with_gradient_shape(mut self, shape: crate::GradientShape) -> Self {
        self.gradient_shape = shape;
        self
    }

    /// Return the paint with an authored direction for the gradient line.
    #[must_use]
    pub const fn with_gradient_direction(mut self, direction: Option<GradientDirection>) -> Self {
        self.gradient_direction = direction;
        self
    }

    /// Return rich shadow intent.
    #[must_use]
    pub const fn shadow(&self) -> Option<StyleShadowValue> {
        self.shadow
    }

    /// Return opacity intent.
    #[must_use]
    pub const fn opacity(&self) -> OpacityIntent {
        self.opacity
    }

    /// Validate rich paint values against the style limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a border, radius, gradient, or shadow value is
    /// outside the style domain.
    pub fn validate(&self) -> Result<(), StyleError> {
        self.border.validate()?;
        let radius = self.corner_radii.into_iter().flatten().fold(self.radius, u32::max);
        if radius > MAX_STYLE_RADIUS {
            return Err(StyleError::new(format!(
                "style radius {radius} exceeds maximum {MAX_STYLE_RADIUS}"
            )));
        }
        Ok(())
    }

    /// Return the cell-safe paint mapping.
    #[must_use]
    pub fn cell_fallback(&self) -> CellPaintFallback {
        let gradient = self
            .gradient
            .as_ref()
            .map_or(CellGradientFallback::None, |_| CellGradientFallback::Solid(self.background));
        let shadow = self.shadow.map_or(CellShadowFallback::None, |value| {
            if value.blur_radius() == 0 && value.spread() == 0 {
                CellShadowFallback::Hard {
                    offset: PaintPoint::new(value.offset_x(), value.offset_y()),
                    color: resolved_paint_color(value.color()),
                }
            } else {
                CellShadowFallback::None
            }
        });
        CellPaintFallback {
            foreground: self.foreground,
            background: self.background,
            border: self.border,
            radius: self.radius,
            gradient,
            shadow,
            opacity: self.opacity.cell_fallback(),
        }
    }
}

/// Cell-safe paint values corresponding one-for-one with [`StylePaint`].
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CellPaintFallback {
    pub(super) foreground: PaintColor,
    pub(super) background: PaintColor,
    pub(super) border: StyleBorder,
    pub(super) radius: u32,
    pub(super) gradient: CellGradientFallback,
    pub(super) shadow: CellShadowFallback,
    pub(super) opacity: CellOpacityFallback,
}

impl CellPaintFallback {
    /// Return foreground color.
    pub const fn foreground(self) -> PaintColor {
        self.foreground
    }

    /// Return effective solid background.
    pub const fn background(self) -> PaintColor {
        self.background
    }

    /// Return cell border intent.
    pub const fn border(self) -> StyleBorder {
        self.border
    }

    /// Return retained radius approximation.
    pub const fn radius(self) -> u32 {
        self.radius
    }

    /// Return explicit gradient fallback.
    pub const fn gradient(self) -> CellGradientFallback {
        self.gradient
    }

    /// Return explicit shadow fallback.
    pub const fn shadow(self) -> CellShadowFallback {
        self.shadow
    }

    /// Return explicit opacity fallback.
    pub const fn opacity(self) -> CellOpacityFallback {
        self.opacity
    }

    /// Validate cell-safe paint values.
    ///
    /// # Errors
    ///
    /// Returns an error when a retained border, radius, or hard-shadow offset
    /// falls outside the bounded cell domain.
    pub fn validate(self) -> Result<(), StyleError> {
        self.border.validate()?;
        if self.radius > MAX_STYLE_RADIUS {
            return Err(StyleError::new(format!(
                "cell fallback radius {} exceeds maximum {MAX_STYLE_RADIUS}",
                self.radius
            )));
        }
        if let CellShadowFallback::Hard { offset, .. } = self.shadow {
            offset.validate().map_err(|error| StyleError::new(error.to_string()))?;
        }
        Ok(())
    }
}

/// Complete cell fallback corresponding one-for-one with [`StyleIR`].
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct CellFallback {
    pub(super) layout: StyleLayout,
    pub(super) paint: CellPaintFallback,
    pub(super) overflow: LayoutOverflow,
    pub(super) stacking: StackingMetadata,
    pub(super) text: NativeTextPolicy,
}

impl CellFallback {
    /// Return cell layout references.
    pub const fn layout(self) -> StyleLayout {
        self.layout
    }

    /// Return cell-safe paint values.
    pub const fn paint(self) -> CellPaintFallback {
        self.paint
    }

    /// Return cell clipping/scroll policy.
    pub const fn overflow(self) -> LayoutOverflow {
        self.overflow
    }

    /// Return cell stacking metadata.
    pub const fn stacking(self) -> StackingMetadata {
        self.stacking
    }

    /// Return the native text policy.
    pub const fn text(self) -> NativeTextPolicy {
        self.text
    }

    /// Validate the fallback's bounded values.
    ///
    /// # Errors
    ///
    /// Returns an error when a retained layout, paint, or stacking value is
    /// outside the bounded cell domain.
    pub fn validate(self) -> Result<(), StyleError> {
        self.layout.validate()?;
        self.paint.validate()?;
        validate_stacking(self.stacking)
    }
}
