use crate::{
    LayoutInsets, LayoutOverflow, MAX_GRADIENT_POSITION, NativeTextPolicy, PaintColor, PaintPoint,
    StackingMetadata,
};

use super::{
    model::{
        MAX_STYLE_GRADIENT_STOPS, MAX_STYLE_RADIUS, MAX_STYLE_SHADOW_BLUR_RADIUS,
        MAX_STYLE_SHADOW_SPREAD, StyleError, StyleLayout,
    },
    validation::{validate_gradient, validate_insets, validate_shadow, validate_stacking},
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

/// One bounded style gradient stop.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct StyleGradientStop {
    pub(super) position: u16,
    pub(super) color: PaintColor,
}

impl StyleGradientStop {
    /// Construct a validated normalized stop.
    ///
    /// # Errors
    ///
    /// Returns an error when `position` is outside `0..=10_000`.
    pub(crate) fn try_new(position: u16, color: PaintColor) -> Result<Self, StyleError> {
        if position > MAX_GRADIENT_POSITION {
            return Err(StyleError::invalid(format!(
                "style gradient stop position {position} is outside 0..={MAX_GRADIENT_POSITION}"
            )));
        }
        Ok(Self { position, color })
    }

    /// Return the normalized stop position.
    pub(crate) const fn position(self) -> u16 {
        self.position
    }

    /// Return the stop color.
    pub(crate) const fn color(self) -> PaintColor {
        self.color
    }
}

/// Style-specific linear gradient intent.
///
/// Geometry is resolved from the owning layout later. The cell lowerer uses
/// the owning solid background; no `PaintIR` bounds or stacking metadata are
/// hidden in this style value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StyleGradient {
    pub(super) start: PaintPoint,
    pub(super) end: PaintPoint,
    pub(super) stops: Vec<StyleGradientStop>,
}

impl StyleGradient {
    /// Construct a bounded gradient from a stop iterator.
    ///
    /// The iterator is consumed only through the hard bound. Its lower and
    /// upper size hints are checked before allocation, and the retained vector
    /// is never larger than [`MAX_STYLE_GRADIENT_STOPS`].
    ///
    /// # Errors
    ///
    /// Returns an error for invalid coordinates, empty or unordered stops, or
    /// more than the bounded number of stops.
    pub(crate) fn try_new<I>(
        start: PaintPoint,
        end: PaintPoint,
        stops: I,
    ) -> Result<Self, StyleError>
    where
        I: IntoIterator<Item = StyleGradientStop>,
    {
        start.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        end.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        let mut iterator = stops.into_iter();
        let (lower, upper) = iterator.size_hint();
        if lower > MAX_STYLE_GRADIENT_STOPS
            || upper.is_some_and(|value| value > MAX_STYLE_GRADIENT_STOPS)
        {
            return Err(StyleError::limit(format!(
                "style gradient stops exceed maximum {MAX_STYLE_GRADIENT_STOPS}"
            )));
        }
        let mut retained = Vec::with_capacity(lower.min(MAX_STYLE_GRADIENT_STOPS));
        let mut previous = None;
        for _ in 0..MAX_STYLE_GRADIENT_STOPS {
            let Some(stop) = iterator.next() else { break };
            if previous.is_some_and(|position| stop.position < position) {
                return Err(StyleError::invalid("style gradient stops must be ordered"));
            }
            previous = Some(stop.position);
            retained.push(stop);
        }
        if iterator.next().is_some() {
            return Err(StyleError::limit(format!(
                "style gradient stops exceed maximum {MAX_STYLE_GRADIENT_STOPS}"
            )));
        }
        if retained.is_empty() {
            return Err(StyleError::invalid("style gradient must contain at least one stop"));
        }
        Ok(Self { start, end, stops: retained })
    }

    /// Return the gradient start point.
    pub(crate) const fn start(&self) -> PaintPoint {
        self.start
    }

    /// Return the gradient end point.
    pub(crate) const fn end(&self) -> PaintPoint {
        self.end
    }

    /// Return admitted stops in canonical order.
    pub(crate) fn stops(&self) -> &[StyleGradientStop] {
        &self.stops
    }
}

/// Style-specific drop-shadow intent.
///
/// Bounds and stacking belong to the owning computed style and are therefore
/// intentionally absent. A later painter derives effect bounds from layout.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct StyleShadow {
    pub(super) offset: PaintPoint,
    pub(super) blur_radius: u32,
    pub(super) spread: u32,
    pub(super) color: PaintColor,
}

impl StyleShadow {
    /// Construct and validate a style shadow.
    ///
    /// # Errors
    ///
    /// Returns an error when the offset, blur, or spread exceeds the bounded
    /// POC domain.
    pub(crate) fn try_new(
        offset: PaintPoint,
        blur_radius: u32,
        spread: u32,
        color: PaintColor,
    ) -> Result<Self, StyleError> {
        offset.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        if blur_radius > MAX_STYLE_SHADOW_BLUR_RADIUS {
            return Err(StyleError::limit(format!(
                "style shadow blur radius {blur_radius} exceeds maximum {MAX_STYLE_SHADOW_BLUR_RADIUS}"
            )));
        }
        if spread > MAX_STYLE_SHADOW_SPREAD {
            return Err(StyleError::limit(format!(
                "style shadow spread {spread} exceeds maximum {MAX_STYLE_SHADOW_SPREAD}"
            )));
        }
        Ok(Self { offset, blur_radius, spread, color })
    }

    /// Return the signed shadow offset.
    pub(crate) const fn offset(self) -> PaintPoint {
        self.offset
    }

    /// Return the blur radius.
    pub(crate) const fn blur_radius(self) -> u32 {
        self.blur_radius
    }

    /// Return the spread.
    pub(crate) const fn spread(self) -> u32 {
        self.spread
    }

    /// Return the shadow color.
    pub(crate) const fn color(self) -> PaintColor {
        self.color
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
    pub(super) gradient: Option<StyleGradient>,
    pub(super) shadow: Option<StyleShadow>,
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
        gradient: Option<StyleGradient>,
        shadow: Option<StyleShadow>,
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
    pub(crate) fn gradient(&self) -> Option<&StyleGradient> {
        self.gradient.as_ref()
    }

    /// Return rich shadow intent.
    pub(crate) const fn shadow(&self) -> Option<StyleShadow> {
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
        if let Some(gradient) = &self.gradient {
            validate_gradient(gradient)?;
        }
        if let Some(shadow) = self.shadow {
            validate_shadow(shadow)?;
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
            if value.blur_radius == 0 && value.spread == 0 {
                CellShadowFallback::Hard { offset: value.offset, color: value.color }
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
