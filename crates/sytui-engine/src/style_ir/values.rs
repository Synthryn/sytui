use crate::paint::style_color::resolved_paint_color;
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
pub(crate) struct StyleBorder {
    pub(super) widths: LayoutInsets,
    pub(super) color: PaintColor,
}

impl StyleBorder {
    /// Construct and validate a per-edge border.
    ///
    /// # Errors
    ///
    /// Returns an error when an edge width exceeds the bounded cell domain.
    pub(crate) fn try_new(widths: LayoutInsets, color: PaintColor) -> Result<Self, StyleError> {
        let value = Self { widths, color };
        value.validate()?;
        Ok(value)
    }

    /// Return a border with no visible edges.
    pub(crate) const fn none() -> Self {
        Self {
            widths: LayoutInsets { top: 0, right: 0, bottom: 0, left: 0 },
            color: PaintColor::rgba(0, 0, 0, 0),
        }
    }

    /// Return per-edge border widths.
    pub(crate) const fn widths(self) -> LayoutInsets {
        self.widths
    }

    /// Return the border color.
    pub(crate) const fn color(self) -> PaintColor {
        self.color
    }

    /// Validate border widths against POC bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when an edge width exceeds the bounded cell domain.
    pub(crate) fn validate(self) -> Result<(), StyleError> {
        validate_insets(self.widths, "style border widths")
    }
}

/// Intent for applying alpha to a style's paint.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum OpacityIntent {
    /// Paint is fully opaque.
    Opaque,
    /// Paint is fully transparent.
    Transparent,
    /// Alpha applies to this paint value.
    Alpha(u8),
    /// Alpha applies to the composed group.
    Group(u8),
}

impl Default for OpacityIntent {
    fn default() -> Self {
        Self::Opaque
    }
}

impl OpacityIntent {
    /// Construct a canonical local alpha intent.
    pub(crate) const fn alpha(value: u8) -> Self {
        match value {
            0 => Self::Transparent,
            u8::MAX => Self::Opaque,
            value => Self::Alpha(value),
        }
    }

    /// Construct a canonical group alpha intent.
    pub(crate) const fn group(value: u8) -> Self {
        match value {
            0 => Self::Transparent,
            u8::MAX => Self::Opaque,
            value => Self::Group(value),
        }
    }

    /// Return the effective alpha channel.
    pub(crate) const fn value(self) -> u8 {
        match self {
            Self::Opaque => u8::MAX,
            Self::Transparent => 0,
            Self::Alpha(value) | Self::Group(value) => value,
        }
    }

    /// Return whether this intent requires non-opaque compositing.
    pub(crate) const fn requires_compositing(self) -> bool {
        self.value() != u8::MAX
    }

    /// Return the explicit cell alpha fallback.
    pub(crate) const fn cell_fallback(self) -> CellOpacityFallback {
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
pub(crate) enum CellGradientFallback {
    /// No gradient was requested.
    #[default]
    None,
    /// Declared solid color used by the cell lowerer.
    Solid(PaintColor),
}

/// Cell-safe representation of a shadow intent.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) enum CellShadowFallback {
    /// The shadow is omitted because cells cannot reproduce its effect.
    #[default]
    None,
    /// A zero-blur, zero-spread shadow can be represented as a hard offset.
    Hard { offset: PaintPoint, color: PaintColor },
}

/// Cell-safe representation of a style opacity intent.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum CellOpacityFallback {
    /// No alpha work is required.
    Opaque,
    /// The lowerer must preblend against the cell backdrop.
    Preblend(u8),
}

impl Default for CellOpacityFallback {
    fn default() -> Self {
        Self::Opaque
    }
}

/// Rich paint values held by a computed style.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct StylePaint {
    pub(super) foreground: PaintColor,
    pub(super) background: PaintColor,
    pub(super) border: StyleBorder,
    pub(super) radius: u32,
    pub(super) gradient: Option<StyleGradientValue>,
    pub(super) shadow: Option<StyleShadowValue>,
    pub(super) opacity: OpacityIntent,
}

impl StylePaint {
    /// Construct and validate rich paint values.
    ///
    /// # Errors
    ///
    /// Returns an error when a border, radius, gradient, shadow, or opacity
    /// value exceeds the bounded POC domain.
    pub(crate) fn try_new(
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
            gradient,
            shadow,
            opacity: opacity.canonical(),
        };
        value.validate()?;
        Ok(value)
    }

    /// Return foreground color.
    pub(crate) const fn foreground(&self) -> PaintColor {
        self.foreground
    }

    /// Return the declared solid background.
    pub(crate) const fn background(&self) -> PaintColor {
        self.background
    }

    /// Return border intent.
    pub(crate) const fn border(&self) -> StyleBorder {
        self.border
    }

    /// Return uniform radius.
    pub(crate) const fn radius(&self) -> u32 {
        self.radius
    }

    /// Return rich gradient intent.
    pub(crate) fn gradient(&self) -> Option<&StyleGradientValue> {
        self.gradient.as_ref()
    }

    /// Return rich shadow intent.
    pub(crate) const fn shadow(&self) -> Option<StyleShadowValue> {
        self.shadow
    }

    /// Return opacity intent.
    pub(crate) const fn opacity(&self) -> OpacityIntent {
        self.opacity
    }

    /// Validate rich paint values against POC bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a border, radius, gradient, or shadow value is
    /// outside the bounded POC domain.
    pub(crate) fn validate(&self) -> Result<(), StyleError> {
        self.border.validate()?;
        if self.radius > MAX_STYLE_RADIUS {
            return Err(StyleError::limit(format!(
                "style radius {} exceeds maximum {MAX_STYLE_RADIUS}",
                self.radius
            )));
        }
        Ok(())
    }

    /// Return the cell-safe paint mapping.
    pub(crate) fn cell_fallback(&self) -> CellPaintFallback {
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
pub(crate) struct CellPaintFallback {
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
    pub(crate) const fn foreground(self) -> PaintColor {
        self.foreground
    }

    /// Return effective solid background.
    pub(crate) const fn background(self) -> PaintColor {
        self.background
    }

    /// Return cell border intent.
    pub(crate) const fn border(self) -> StyleBorder {
        self.border
    }

    /// Return retained radius approximation.
    pub(crate) const fn radius(self) -> u32 {
        self.radius
    }

    /// Return explicit gradient fallback.
    pub(crate) const fn gradient(self) -> CellGradientFallback {
        self.gradient
    }

    /// Return explicit shadow fallback.
    pub(crate) const fn shadow(self) -> CellShadowFallback {
        self.shadow
    }

    /// Return explicit opacity fallback.
    pub(crate) const fn opacity(self) -> CellOpacityFallback {
        self.opacity
    }

    /// Validate cell-safe paint values.
    ///
    /// # Errors
    ///
    /// Returns an error when a retained border, radius, or hard-shadow offset
    /// falls outside the bounded cell domain.
    pub(crate) fn validate(self) -> Result<(), StyleError> {
        self.border.validate()?;
        if self.radius > MAX_STYLE_RADIUS {
            return Err(StyleError::limit(format!(
                "cell fallback radius {} exceeds maximum {MAX_STYLE_RADIUS}",
                self.radius
            )));
        }
        if let CellShadowFallback::Hard { offset, .. } = self.shadow {
            offset.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        }
        Ok(())
    }
}

/// Complete cell fallback corresponding one-for-one with [`StyleIR`].
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct CellFallback {
    pub(super) layout: StyleLayout,
    pub(super) paint: CellPaintFallback,
    pub(super) overflow: LayoutOverflow,
    pub(super) stacking: StackingMetadata,
    pub(super) text: NativeTextPolicy,
}

impl CellFallback {
    /// Return cell layout references.
    pub(crate) const fn layout(self) -> StyleLayout {
        self.layout
    }

    /// Return cell-safe paint values.
    pub(crate) const fn paint(self) -> CellPaintFallback {
        self.paint
    }

    /// Return cell clipping/scroll policy.
    pub(crate) const fn overflow(self) -> LayoutOverflow {
        self.overflow
    }

    /// Return cell stacking metadata.
    pub(crate) const fn stacking(self) -> StackingMetadata {
        self.stacking
    }

    /// Return the native text policy.
    pub(crate) const fn text(self) -> NativeTextPolicy {
        self.text
    }

    /// Validate the fallback's bounded values.
    ///
    /// # Errors
    ///
    /// Returns an error when a retained layout, paint, or stacking value is
    /// outside the bounded cell domain.
    pub(crate) fn validate(self) -> Result<(), StyleError> {
        self.layout.validate()?;
        self.paint.validate()?;
        validate_stacking(self.stacking)
    }
}
