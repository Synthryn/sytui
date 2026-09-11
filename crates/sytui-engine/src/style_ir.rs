//! Minimal computed style input for the hybrid-renderer proof of concept.
//!
//! The module is deliberately crate-private. It reuses bounded layout values
//! and keeps style-specific paint intents separate from richer `PaintIR` nodes,
//! so no bounds or stacking metadata can disappear during cell fallback.
#![expect(dead_code, reason = "the isolated POC is consumed by later engine tickets")]

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use sytui_protocol::{BoundedText, MAX_TEXT_BYTES, PropertyValue};

use crate::{
    LayoutAlign, LayoutAxis, LayoutInsets, LayoutJustify, LayoutLength, LayoutOverflow,
    MAX_GRADIENT_POSITION, MAX_PAINT_DIMENSION, MAX_PAINT_GRADIENT_STOPS, NativeTextPolicy,
    PaintColor, PaintPoint, ResolvedStyleLength, StackingMetadata, StyleCascadeProvenance,
    StyleCascadeResult, StyleCatalog, StyleComputedStyle, StyleLength, StylePropertyId,
    StyleResolutionContext, StyleResolutionTarget, StyleValue, StyleValueOrigin,
};

/// Maximum coordinate, dimension, inset, radius, or paint effect extent.
pub(crate) const MAX_STYLE_DIMENSION: u32 = MAX_PAINT_DIMENSION;
/// Maximum gradient stops retained by one admitted style.
pub(crate) const MAX_STYLE_GRADIENT_STOPS: usize = MAX_PAINT_GRADIENT_STOPS;
/// Maximum percentage basis points accepted by a style length.
pub(crate) const MAX_STYLE_PERCENT_BASIS_POINTS: u32 = 100_000;
/// Maximum flex weight accepted by a style length.
pub(crate) const MAX_STYLE_FLEX_WEIGHT: u32 = 1_000_000;
/// Maximum radius before geometry-specific normalization.
pub(crate) const MAX_STYLE_RADIUS: u32 = MAX_STYLE_DIMENSION;
/// Maximum blur radius retained by one style shadow.
pub(crate) const MAX_STYLE_SHADOW_BLUR_RADIUS: u32 = MAX_STYLE_DIMENSION;
/// Maximum spread retained by one style shadow.
pub(crate) const MAX_STYLE_SHADOW_SPREAD: u32 = MAX_STYLE_DIMENSION;
/// Maximum signed z-index retained by one computed style.
pub(crate) const MAX_STYLE_Z_INDEX: i32 = 1_000_000;

/// Classification for a POC style admission failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum StyleErrorKind {
    /// A style value is outside the supported POC domain.
    InvalidValue,
    /// A bounded style collection or numeric value is too large.
    LimitExceeded,
}

/// Error returned when a computed style cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct StyleError {
    kind: StyleErrorKind,
    message: String,
}

impl StyleError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: StyleErrorKind::InvalidValue, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: StyleErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the stable error classification.
    pub(crate) const fn kind(&self) -> StyleErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    pub(crate) fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleError {}

/// Layout references retained by one computed style.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct StyleLayout {
    direction: LayoutAxis,
    width: LayoutLength,
    height: LayoutLength,
    gap: u32,
    padding: LayoutInsets,
    justify: LayoutJustify,
    align: LayoutAlign,
}

/// Inline text alignment retained by the terminal text lowerer.
#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub(crate) enum TextAlign {
    #[default]
    Start,
    Center,
    End,
}

impl TextAlign {
    const fn text(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Center => "center",
            Self::End => "end",
        }
    }
}

/// Resolved length values at the layout or native-paint boundary.
///
/// The existing [`StyleLayout`] keeps its canonical `LayoutLength` fields for
/// the cell renderer.  This view carries context-dependent [`StyleLength`]
/// results without introducing a second layout value representation.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct StyleLayoutResolution {
    direction: LayoutAxis,
    width: ResolvedStyleLength,
    height: ResolvedStyleLength,
}

impl StyleLayoutResolution {
    /// Return the resolved child flow direction.
    pub(crate) const fn direction(self) -> LayoutAxis {
        self.direction
    }

    /// Return the resolved width.
    pub(crate) const fn width(self) -> ResolvedStyleLength {
        self.width
    }

    /// Return the resolved height.
    pub(crate) const fn height(self) -> ResolvedStyleLength {
        self.height
    }
}

impl StyleLayout {
    /// Construct and validate a layout reference.
    ///
    /// # Errors
    ///
    /// Returns an error when a length, gap, or inset exceeds the bounded
    /// cell-layout domain.
    pub(crate) fn try_new(
        direction: LayoutAxis,
        width: LayoutLength,
        height: LayoutLength,
        gap: u32,
        padding: LayoutInsets,
    ) -> Result<Self, StyleError> {
        let value = Self {
            direction,
            width,
            height,
            gap,
            padding,
            justify: LayoutJustify::Start,
            align: LayoutAlign::Stretch,
        };
        value.validate()?;
        Ok(value)
    }

    /// Return the child flow direction.
    pub(crate) const fn direction(self) -> LayoutAxis {
        self.direction
    }

    /// Return the requested width.
    pub(crate) const fn width(self) -> LayoutLength {
        self.width
    }

    /// Return the requested height.
    pub(crate) const fn height(self) -> LayoutLength {
        self.height
    }

    /// Return the main-axis gap.
    pub(crate) const fn gap(self) -> u32 {
        self.gap
    }

    /// Return content insets.
    pub(crate) const fn padding(self) -> LayoutInsets {
        self.padding
    }

    /// Validate lengths and cell geometry against POC bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a length, gap, or inset exceeds the bounded
    /// cell-layout domain.
    pub(crate) fn validate(self) -> Result<(), StyleError> {
        validate_length(self.width, "style width")?;
        validate_length(self.height, "style height")?;
        if self.gap > MAX_STYLE_DIMENSION {
            return Err(StyleError::limit(format!(
                "style gap {} exceeds maximum {MAX_STYLE_DIMENSION}",
                self.gap
            )));
        }
        validate_insets(self.padding, "style padding")
    }
}

/// A border intent shared by graphical and cell lowerers.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(crate) struct StyleBorder {
    widths: LayoutInsets,
    color: PaintColor,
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
    position: u16,
    color: PaintColor,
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
    start: PaintPoint,
    end: PaintPoint,
    stops: Vec<StyleGradientStop>,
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
    offset: PaintPoint,
    blur_radius: u32,
    spread: u32,
    color: PaintColor,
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

    const fn canonical(self) -> Self {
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
    foreground: PaintColor,
    background: PaintColor,
    border: StyleBorder,
    radius: u32,
    gradient: Option<StyleGradient>,
    shadow: Option<StyleShadow>,
    opacity: OpacityIntent,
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
    foreground: PaintColor,
    background: PaintColor,
    border: StyleBorder,
    radius: u32,
    gradient: CellGradientFallback,
    shadow: CellShadowFallback,
    opacity: CellOpacityFallback,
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
    layout: StyleLayout,
    paint: CellPaintFallback,
    overflow: LayoutOverflow,
    stacking: StackingMetadata,
    text: NativeTextPolicy,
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

/// Minimal computed style used by the hybrid-renderer proof of concept.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct StyleIR {
    layout: StyleLayout,
    paint: StylePaint,
    overflow: LayoutOverflow,
    stacking: StackingMetadata,
    text: NativeTextPolicy,
    text_align: TextAlign,
    typed_width: Option<StyleLength>,
    typed_height: Option<StyleLength>,
    cascade_provenance: Option<BTreeMap<StylePropertyId, StyleCascadeProvenance>>,
}

impl StyleIR {
    /// Construct the deterministic default style.
    pub(crate) fn new() -> Self {
        Self::default()
    }

    /// Construct and validate a complete computed style.
    ///
    /// # Errors
    ///
    /// Returns an error when any layout, paint, or stacking value is outside
    /// the bounded POC domain.
    pub(crate) fn try_new(
        layout: StyleLayout,
        paint: StylePaint,
        overflow: LayoutOverflow,
        stacking: StackingMetadata,
        text: NativeTextPolicy,
    ) -> Result<Self, StyleError> {
        layout.validate()?;
        paint.validate()?;
        validate_stacking(stacking)?;
        Ok(Self {
            layout,
            paint,
            overflow,
            stacking,
            text,
            text_align: TextAlign::Start,
            typed_width: None,
            typed_height: None,
            cascade_provenance: None,
        })
    }

    /// Construct a style while retaining context-dependent width and height.
    ///
    /// Canonical layout lengths are mirrored into [`StyleLayout`]. Extended
    /// lengths keep an explicit `auto` cell fallback until a layout or native
    /// paint boundary supplies a [`StyleResolutionContext`].
    ///
    /// # Errors
    ///
    /// Returns an error when either typed length or any ordinary style value
    /// is outside its bounded domain.
    pub(crate) fn try_new_with_lengths(
        mut layout: StyleLayout,
        width: StyleLength,
        height: StyleLength,
        paint: StylePaint,
        overflow: LayoutOverflow,
        stacking: StackingMetadata,
        text: NativeTextPolicy,
    ) -> Result<Self, StyleError> {
        width.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        height.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        layout.width = width.layout_length().unwrap_or(LayoutLength::Auto);
        layout.height = height.layout_length().unwrap_or(LayoutLength::Auto);
        layout.validate()?;
        let mut style = Self::try_new(layout, paint, overflow, stacking, text)?;
        style.typed_width = Some(width);
        style.typed_height = Some(height);
        Ok(style)
    }

    /// Retain typed width and height on an existing computed style.
    ///
    /// # Errors
    ///
    /// Returns an error when either typed length is outside its bounded domain.
    pub(crate) fn with_typed_lengths(
        mut self,
        width: StyleLength,
        height: StyleLength,
    ) -> Result<Self, StyleError> {
        width.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        height.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        self.layout.width = width.layout_length().unwrap_or(LayoutLength::Auto);
        self.layout.height = height.layout_length().unwrap_or(LayoutLength::Auto);
        self.layout.validate()?;
        self.typed_width = Some(width);
        self.typed_height = Some(height);
        Ok(self)
    }

    /// Construct a computed style from cascade winners and retain provenance.
    ///
    /// The catalog remains the source of property identity and schema. Values
    /// which have already been resolved by the theme boundary are copied into
    /// the existing crate-private `StyleIR`; no alternate computed-style type
    /// is introduced here.
    ///
    /// # Errors
    ///
    /// Returns an error when a winner cannot be represented by the current
    /// `StyleIR` fields or violates the canonical value schema.
    pub(crate) fn try_from_cascade(
        catalog: &StyleCatalog,
        cascade: &StyleCascadeResult,
    ) -> Result<Self, StyleError> {
        let mut style = Self::default();
        for (property, winner) in cascade.values() {
            let entry = catalog.get(*property).ok_or_else(|| {
                StyleError::invalid(format!("style property {property} is not registered"))
            })?;
            if winner.provenance().is_default()
                && !crate::style_catalog::style_ir_lowers_property(entry.name())
            {
                continue;
            }
            apply_style_value(&mut style, catalog, *property, winner.value())?;
        }
        Self::apply_uniform_border_width_fallback_from_cascade(&mut style, catalog, cascade)?;
        style.cascade_provenance = Some(
            cascade
                .values()
                .iter()
                .map(|(property, winner)| (*property, winner.provenance()))
                .collect(),
        );
        style.validate()?;
        Ok(style)
    }

    /// Construct a computed style from theme-resolved values.
    ///
    /// Theme resolution owns token references and inheritance. This adapter
    /// consumes only its canonical `StyleValue`s and maps them into the
    /// existing `StyleIR` fields.
    ///
    /// # Errors
    ///
    /// Returns an error when a resolved value cannot be represented by the
    /// current `StyleIR` fields or violates the canonical value schema.
    pub(crate) fn try_from_theme(
        catalog: &StyleCatalog,
        computed: &StyleComputedStyle,
    ) -> Result<Self, StyleError> {
        let mut style = Self::default();
        for (property, value) in computed.values() {
            let entry = catalog.get(*property).ok_or_else(|| {
                StyleError::invalid(format!("style property {property} is not registered"))
            })?;
            if !crate::style_catalog::style_ir_lowers_property(entry.name()) {
                continue;
            }
            apply_style_value(&mut style, catalog, *property, value)?;
        }
        Self::apply_uniform_border_width_fallback_from_theme(&mut style, catalog, computed)?;
        style.validate()?;
        Ok(style)
    }

    fn apply_uniform_border_width_fallback_from_cascade(
        style: &mut Self,
        catalog: &StyleCatalog,
        cascade: &StyleCascadeResult,
    ) -> Result<(), StyleError> {
        let uniform = catalog
            .get_by_name(crate::STYLE_CORE_NAMESPACE, "border-width")
            .ok_or_else(|| StyleError::invalid("border-width is not registered"))?;
        let Some(StyleValue::Length(LayoutLength::Fixed(width))) = cascade.value(uniform.id())
        else {
            return Ok(());
        };
        if *width == 0 {
            return Ok(());
        }
        for name in
            ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]
        {
            let property = catalog
                .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                .ok_or_else(|| StyleError::invalid(format!("{name} is not registered")))?;
            if cascade.provenance(property.id()).is_none_or(|provenance| provenance.is_default()) {
                apply_style_value(
                    style,
                    catalog,
                    property.id(),
                    &StyleValue::Length(LayoutLength::Fixed(*width)),
                )?;
            }
        }
        Ok(())
    }

    fn apply_uniform_border_width_fallback_from_theme(
        style: &mut Self,
        catalog: &StyleCatalog,
        computed: &StyleComputedStyle,
    ) -> Result<(), StyleError> {
        let uniform = catalog
            .get_by_name(crate::STYLE_CORE_NAMESPACE, "border-width")
            .ok_or_else(|| StyleError::invalid("border-width is not registered"))?;
        let Some(StyleValue::Length(LayoutLength::Fixed(width))) = computed.value(uniform.id())
        else {
            return Ok(());
        };
        if *width == 0 {
            return Ok(());
        }
        for name in
            ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]
        {
            let property = catalog
                .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                .ok_or_else(|| StyleError::invalid(format!("{name} is not registered")))?;
            if computed
                .provenance(property.id())
                .is_none_or(|provenance| provenance.origin() == StyleValueOrigin::Initial)
            {
                apply_style_value(
                    style,
                    catalog,
                    property.id(),
                    &StyleValue::Length(LayoutLength::Fixed(*width)),
                )?;
            }
        }
        Ok(())
    }

    /// Lower selected canonical `StyleIR` properties to the retained host keys.
    ///
    /// This is the one bridge used by retained consumers. Callers must first
    /// reject declarations outside the executable retained-style subset; this method
    /// never silently drops a selected property.
    #[expect(
        clippy::too_many_lines,
        reason = "The canonical retained-style mapping keeps all accepted property spellings together."
    )]
    pub(crate) fn retained_styles(
        &self,
        catalog: &StyleCatalog,
        computed: &StyleComputedStyle,
        properties: &BTreeSet<StylePropertyId>,
    ) -> Result<BTreeMap<String, PropertyValue>, StyleError> {
        let mut styles = BTreeMap::new();
        let mut emphasis = Vec::new();
        for property in properties {
            let entry = catalog.get(*property).ok_or_else(|| {
                StyleError::invalid(format!("style property {property} is not registered"))
            })?;
            let value = match entry.name() {
                "direction" => PropertyValue::Text(retained_text(match self.layout.direction {
                    LayoutAxis::Column => "column",
                    LayoutAxis::Row => "row",
                })?),
                "width" => PropertyValue::Text(retained_length(
                    self.typed_width
                        .as_ref()
                        .and_then(StyleLength::layout_length)
                        .unwrap_or(self.layout.width),
                )?),
                "height" => PropertyValue::Text(retained_length(
                    self.typed_height
                        .as_ref()
                        .and_then(StyleLength::layout_length)
                        .unwrap_or(self.layout.height),
                )?),
                "gap" => PropertyValue::Integer(i64::from(self.layout.gap)),
                "padding" => PropertyValue::Integer(i64::from(self.layout.padding.top)),
                "padding-top" => PropertyValue::Integer(i64::from(self.layout.padding.top)),
                "padding-right" => PropertyValue::Integer(i64::from(self.layout.padding.right)),
                "padding-bottom" => PropertyValue::Integer(i64::from(self.layout.padding.bottom)),
                "padding-left" => PropertyValue::Integer(i64::from(self.layout.padding.left)),
                "padding-inline" => PropertyValue::Integer(i64::from(self.layout.padding.left)),
                "padding-block" => PropertyValue::Integer(i64::from(self.layout.padding.top)),
                "justify-content" => {
                    PropertyValue::Text(retained_text(justify_text(self.layout.justify))?)
                }
                "align-items" => PropertyValue::Text(retained_text(align_text(self.layout.align))?),
                "text-align" => PropertyValue::Text(retained_text(self.text_align.text())?),
                "overflow" => PropertyValue::Text(retained_text(match self.overflow {
                    LayoutOverflow::Clip => "clip",
                    LayoutOverflow::Hidden => "hidden",
                    LayoutOverflow::Scroll => "scroll",
                    LayoutOverflow::Visible => "visible",
                })?),
                "color" => PropertyValue::Text(retained_color(self.paint.foreground)?),
                "background-color" => PropertyValue::Text(retained_color(self.paint.background)?),
                "border-color" => PropertyValue::Text(retained_color(self.paint.border.color)?),
                "border-width" => retained_border_width(computed.value(*property), entry.name())?,
                "border-top-width" => {
                    PropertyValue::Integer(i64::from(self.paint.border.widths.top))
                }
                "border-right-width" => {
                    PropertyValue::Integer(i64::from(self.paint.border.widths.right))
                }
                "border-bottom-width" => {
                    PropertyValue::Integer(i64::from(self.paint.border.widths.bottom))
                }
                "border-left-width" => {
                    PropertyValue::Integer(i64::from(self.paint.border.widths.left))
                }
                "border-radius" => PropertyValue::Integer(i64::from(self.paint.radius)),
                "opacity" => PropertyValue::Integer(i64::from(self.paint.opacity.value())),
                "flex-grow" | "overflow-x" | "overflow-y" | "scrollbar-width" | "min-width"
                | "min-height" | "pointer-events" | "glyph-profile" | "font-weight"
                | "font-style" | "text-decoration" | "text-overflow" => {
                    let value = computed.value(*property).ok_or_else(|| {
                        StyleError::invalid(format!(
                            "style property {} has no computed value",
                            entry.name()
                        ))
                    })?;
                    if matches!(entry.name(), "font-weight" | "font-style" | "text-decoration") {
                        let Some(value) = (match (entry.name(), value) {
                            ("font-weight", StyleValue::Enum(value)) if value == "bold" => {
                                Some("bold")
                            }
                            ("font-style", StyleValue::Enum(value)) if value == "italic" => {
                                Some("italic")
                            }
                            ("text-decoration", StyleValue::Enum(value))
                                if value == "underline" =>
                            {
                                Some("underline")
                            }
                            _ => None,
                        }) else {
                            continue;
                        };
                        emphasis.push(value);
                        continue;
                    }
                    retained_extra_value(entry.name(), value)?
                }
                name => {
                    return Err(StyleError::invalid(format!(
                        "style property {name} has no retained host representation"
                    )));
                }
            };
            let retained_name = match entry.name() {
                "color" => "foreground",
                "background-color" => "background",
                "border-color" => "border",
                "border-width" => "borderWidth",
                "border-top-width" => "borderTopWidth",
                "border-right-width" => "borderRightWidth",
                "border-bottom-width" => "borderBottomWidth",
                "border-left-width" => "borderLeftWidth",
                "border-radius" => "radius",
                "overflow-x" => "overflowX",
                "overflow-y" => "overflowY",
                "scrollbar-width" => "scrollbarWidth",
                "min-width" => "minWidth",
                "min-height" => "minHeight",
                "pointer-events" => "pointerEvents",
                "glyph-profile" => "glyphProfile",
                "flex-grow" => "flex-grow",
                "justify-content" => "justify",
                "align-items" => "align",
                "text-align" => "textAlign",
                "text-overflow" => "truncate",
                _ => entry.name(),
            };
            let truncates =
                entry.name() == "text-overflow" && matches!(&value, PropertyValue::Bool(true));
            styles.insert(retained_name.to_owned(), value);
            if truncates {
                styles.insert("overflow".to_owned(), PropertyValue::Text(retained_text("clip")?));
            }
        }
        if !emphasis.is_empty() {
            styles.insert(
                "emphasis".to_owned(),
                PropertyValue::Text(retained_text(&emphasis.join(" "))?),
            );
        }
        Ok(styles)
    }

    /// Return layout references.
    pub(crate) const fn layout(&self) -> StyleLayout {
        self.layout
    }

    /// Return rich paint intent.
    pub(crate) const fn paint(&self) -> &StylePaint {
        &self.paint
    }

    /// Return overflow policy.
    pub(crate) const fn overflow(&self) -> LayoutOverflow {
        self.overflow
    }

    /// Return stacking metadata.
    pub(crate) const fn stacking(&self) -> StackingMetadata {
        self.stacking
    }

    /// Return native text policy.
    pub(crate) const fn text(&self) -> NativeTextPolicy {
        self.text
    }

    /// Return the retained typed width, when the style carries one.
    pub(crate) fn typed_width(&self) -> Option<&StyleLength> {
        self.typed_width.as_ref()
    }

    /// Return the retained typed height, when the style carries one.
    pub(crate) fn typed_height(&self) -> Option<&StyleLength> {
        self.typed_height.as_ref()
    }

    /// Return winning cascade provenance, when the style came from a cascade.
    pub(crate) fn cascade_provenance(
        &self,
    ) -> Option<&BTreeMap<StylePropertyId, StyleCascadeProvenance>> {
        self.cascade_provenance.as_ref()
    }

    /// Resolve retained dimensions at the layout or native-paint boundary.
    ///
    /// Context-dependent values remain explicit as
    /// [`ResolvedStyleLength::Unresolved`] when runtime evidence is missing;
    /// no unit conversion is guessed here.
    ///
    /// # Errors
    ///
    /// Returns an error when typed values or resolution context violate their
    /// bounded contracts.
    pub(crate) fn resolve_layout_lengths(
        &self,
        context: &StyleResolutionContext,
        target: StyleResolutionTarget,
    ) -> Result<StyleLayoutResolution, StyleError> {
        let width = self
            .typed_width
            .as_ref()
            .map_or_else(|| StyleLength::from_layout(self.layout.width), Clone::clone);
        let height = self
            .typed_height
            .as_ref()
            .map_or_else(|| StyleLength::from_layout(self.layout.height), Clone::clone);
        let width = width
            .resolve(context, crate::StyleUnitAxis::Width, target)
            .map_err(|error| StyleError::invalid(error.to_string()))?;
        let height = height
            .resolve(context, crate::StyleUnitAxis::Height, target)
            .map_err(|error| StyleError::invalid(error.to_string()))?;
        Ok(StyleLayoutResolution { direction: self.layout.direction, width, height })
    }

    /// Validate this style after adapting canonical values.
    ///
    /// # Errors
    ///
    /// Returns an error when a retained layout, paint, stacking, or typed
    /// length is outside the bounded style domain.
    pub(crate) fn validate(&self) -> Result<(), StyleError> {
        self.layout.validate()?;
        self.paint.validate()?;
        validate_stacking(self.stacking)?;
        if let Some(width) = &self.typed_width {
            width.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        }
        if let Some(height) = &self.typed_height {
            height.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
        }
        Ok(())
    }

    /// Return the complete explicit cell fallback.
    pub(crate) fn cell_fallback(&self) -> CellFallback {
        CellFallback {
            layout: self.layout,
            paint: self.paint.cell_fallback(),
            overflow: self.overflow,
            stacking: self.stacking,
            text: self.text,
        }
    }

    /// Return canonical bytes for all admitted style fields.
    ///
    /// Multi-byte integers are little-endian, enum values carry explicit
    /// variant tags, and optional values carry a one-byte presence tag. Each
    /// scalar uses a fixed-width representation; the gradient stop count is
    /// bounded by [`MAX_STYLE_GRADIENT_STOPS`].
    pub(crate) fn canonical_bytes(&self) -> Vec<u8> {
        let mut writer = CanonicalWriter::new();
        writer.u8(b'S');
        writer.u8(b'I');
        writer.u8(b'R');
        writer.u8(1);
        write_layout(&mut writer, self.layout);
        writer.u8(match self.text_align {
            TextAlign::Start => 0,
            TextAlign::Center => 1,
            TextAlign::End => 2,
        });
        write_paint(&mut writer, &self.paint);
        write_overflow(&mut writer, self.overflow);
        write_stacking(&mut writer, self.stacking);
        write_text_policy(&mut writer, self.text);
        write_typed_lengths(&mut writer, self.typed_width.as_ref(), self.typed_height.as_ref());
        write_cascade_provenance(&mut writer, self.cascade_provenance.as_ref());
        writer.finish()
    }

    /// Return a deterministic FNV-1a hash of [`Self::canonical_bytes`].
    pub(crate) fn stable_hash(&self) -> u64 {
        fnv1a(&self.canonical_bytes())
    }
}

fn validate_length(value: LayoutLength, label: &str) -> Result<(), StyleError> {
    match value {
        LayoutLength::Fixed(value) if value > MAX_STYLE_DIMENSION => {
            Err(StyleError::limit(format!("{label} {value} exceeds maximum {MAX_STYLE_DIMENSION}")))
        }
        LayoutLength::Percent(value) if value > MAX_STYLE_PERCENT_BASIS_POINTS => {
            Err(StyleError::limit(format!(
                "{label} percentage {value} exceeds maximum {MAX_STYLE_PERCENT_BASIS_POINTS}"
            )))
        }
        LayoutLength::Flex { grow, shrink }
            if grow > MAX_STYLE_FLEX_WEIGHT || shrink > MAX_STYLE_FLEX_WEIGHT =>
        {
            Err(StyleError::limit(format!(
                "{label} flex weight exceeds maximum {MAX_STYLE_FLEX_WEIGHT}"
            )))
        }
        LayoutLength::Fixed(_)
        | LayoutLength::Percent(_)
        | LayoutLength::Auto
        | LayoutLength::Flex { .. } => Ok(()),
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "The canonical StyleIR lowering keeps accepted property mappings together."
)]
fn apply_style_value(
    style: &mut StyleIR,
    catalog: &StyleCatalog,
    property: StylePropertyId,
    value: &StyleValue,
) -> Result<(), StyleError> {
    let entry = catalog.get(property).ok_or_else(|| {
        StyleError::invalid(format!("style property {property} is not registered"))
    })?;
    entry.validate_value(value).map_err(|error| StyleError::invalid(error.to_string()))?;
    if !entry.is_supported() {
        return Ok(());
    }

    match entry.name() {
        "direction" => {
            style.layout.direction = match enum_value(value, entry.name())? {
                "row" => LayoutAxis::Row,
                "column" => LayoutAxis::Column,
                _ => return Err(StyleError::invalid("direction must be row or column")),
            };
        }
        "width" => {
            let length = style_length_value(value, entry.name())?;
            style.layout.width = length.layout_length().unwrap_or(LayoutLength::Auto);
            style.typed_width = Some(length);
        }
        "height" => {
            let length = style_length_value(value, entry.name())?;
            style.layout.height = length.layout_length().unwrap_or(LayoutLength::Auto);
            style.typed_height = Some(length);
        }
        "gap" => {
            style.layout.gap = fixed_length_value(value, entry.name())?;
        }
        "padding" => {
            let padding = fixed_length_value(value, entry.name())?;
            style.layout.padding =
                LayoutInsets { top: padding, right: padding, bottom: padding, left: padding };
        }
        "padding-top" => {
            style.layout.padding.top = fixed_length_value(value, entry.name())?;
        }
        "padding-right" => {
            style.layout.padding.right = fixed_length_value(value, entry.name())?;
        }
        "padding-bottom" => {
            style.layout.padding.bottom = fixed_length_value(value, entry.name())?;
        }
        "padding-left" => {
            style.layout.padding.left = fixed_length_value(value, entry.name())?;
        }
        "padding-inline" => {
            let padding = fixed_length_value(value, entry.name())?;
            style.layout.padding.left = padding;
            style.layout.padding.right = padding;
        }
        "padding-block" => {
            let padding = fixed_length_value(value, entry.name())?;
            style.layout.padding.top = padding;
            style.layout.padding.bottom = padding;
        }
        "justify-content" => {
            style.layout.justify = parse_justify_value(value, entry.name())?;
        }
        "align-items" => {
            style.layout.align = parse_align_value(value, entry.name())?;
        }
        "text-align" => {
            style.text_align = parse_text_align_value(value, entry.name())?;
        }
        "overflow" => {
            style.overflow = match enum_value(value, entry.name())? {
                "clip" => LayoutOverflow::Clip,
                "hidden" => LayoutOverflow::Hidden,
                "scroll" => LayoutOverflow::Scroll,
                "visible" => LayoutOverflow::Visible,
                _ => return Err(StyleError::invalid("overflow has an unknown value")),
            };
        }
        "color" => {
            if let StyleValue::Color(color) = value {
                style.paint.foreground = *color;
            }
        }
        "background-color" => {
            if let StyleValue::Color(color) = value {
                style.paint.background = *color;
            }
        }
        "border-color" => {
            if let StyleValue::Color(color) = value {
                style.paint.border = StyleBorder::try_new(style.paint.border.widths, *color)?;
            }
        }
        "border-width" => {
            let width = fixed_length_value(value, entry.name())?;
            style.paint.border = StyleBorder::try_new(
                LayoutInsets { top: width, right: width, bottom: width, left: width },
                style.paint.border.color,
            )?;
        }
        "border-top-width" => {
            let width = fixed_length_value(value, entry.name())?;
            let mut widths = style.paint.border.widths;
            widths.top = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-right-width" => {
            let width = fixed_length_value(value, entry.name())?;
            let mut widths = style.paint.border.widths;
            widths.right = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-bottom-width" => {
            let width = fixed_length_value(value, entry.name())?;
            let mut widths = style.paint.border.widths;
            widths.bottom = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-left-width" => {
            let width = fixed_length_value(value, entry.name())?;
            let mut widths = style.paint.border.widths;
            widths.left = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-radius" => {
            style.paint.radius = integer_u32_value(value, entry.name())?;
        }
        "opacity" => {
            style.paint.opacity = opacity_value(value, entry.name())?;
        }
        "z-index" => {
            let z_index = integer_i32_value(value, entry.name())?;
            style.stacking.z_index = z_index;
        }
        _ => {
            return Err(StyleError::invalid(format!(
                "style property {} has no executable StyleIR lowering",
                entry.name()
            )));
        }
    }
    Ok(())
}

fn style_length_value(value: &StyleValue, name: &str) -> Result<StyleLength, StyleError> {
    match value {
        StyleValue::Length(length) => Ok(StyleLength::from_layout(*length)),
        _ => Err(StyleError::invalid(format!("style {name} expects a length value"))),
    }
}

fn retained_border_width(
    value: Option<&StyleValue>,
    name: &str,
) -> Result<PropertyValue, StyleError> {
    match value {
        Some(StyleValue::Length(LayoutLength::Fixed(value))) => {
            Ok(PropertyValue::Integer(i64::from(*value)))
        }
        _ => Err(StyleError::invalid(format!("style property {name} expects a fixed length"))),
    }
}

pub(crate) fn is_retained_property(name: &str) -> bool {
    crate::style_catalog::style_ir_lowers_property(name)
        || matches!(
            name,
            "flex-grow"
                | "overflow-x"
                | "overflow-y"
                | "scrollbar-width"
                | "min-width"
                | "min-height"
                | "pointer-events"
                | "glyph-profile"
                | "font-weight"
                | "font-style"
                | "text-decoration"
                | "text-overflow"
        )
}

fn retained_extra_value(name: &str, value: &StyleValue) -> Result<PropertyValue, StyleError> {
    match name {
        "flex-grow" | "scrollbar-width" => match value {
            StyleValue::Integer(value) => Ok(PropertyValue::Integer(*value)),
            _ => Err(StyleError::invalid(format!("style property {name} expects an integer"))),
        },
        "min-width" | "min-height" => match value {
            StyleValue::Length(value) => Ok(PropertyValue::Text(retained_length(*value)?)),
            _ => Err(StyleError::invalid(format!("style property {name} expects a length"))),
        },
        "overflow-x" | "overflow-y" | "pointer-events" | "glyph-profile" => match value {
            StyleValue::Enum(value) | StyleValue::Text(value) => {
                Ok(PropertyValue::Text(retained_text(value)?))
            }
            _ => Err(StyleError::invalid(format!("style property {name} expects text"))),
        },
        "text-overflow" => match value {
            StyleValue::Enum(value) if value == "ellipsis" => Ok(PropertyValue::Bool(true)),
            StyleValue::Enum(value) if value == "clip" => Ok(PropertyValue::Bool(false)),
            _ => Err(StyleError::invalid("text-overflow expects clip or ellipsis")),
        },
        _ => Err(StyleError::invalid(format!("style property {name} is not an extra property"))),
    }
}

fn retained_text(value: &str) -> Result<BoundedText, StyleError> {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES)
        .map_err(|error| StyleError::invalid(error.to_string()))
}

fn retained_length(value: LayoutLength) -> Result<BoundedText, StyleError> {
    let value = match value {
        LayoutLength::Auto => "auto".to_owned(),
        LayoutLength::Fixed(value) => format!("cells:{value}"),
        LayoutLength::Percent(value) => format!("percent:{value}"),
        LayoutLength::Flex { grow, .. } => format!("fraction:{grow}"),
    };
    retained_text(&value)
}

fn retained_color(value: PaintColor) -> Result<BoundedText, StyleError> {
    retained_text(&format!("truecolor:{:02x}{:02x}{:02x}", value.red, value.green, value.blue))
}

fn fixed_length_value(value: &StyleValue, name: &str) -> Result<u32, StyleError> {
    match value {
        StyleValue::Length(LayoutLength::Fixed(value)) => Ok(*value),
        _ => Err(StyleError::invalid(format!("style {name} expects a fixed cell length"))),
    }
}

fn enum_value<'a>(value: &'a StyleValue, name: &str) -> Result<&'a str, StyleError> {
    match value {
        StyleValue::Enum(value) => Ok(value),
        _ => Err(StyleError::invalid(format!("style {name} expects an enum value"))),
    }
}

fn parse_justify_value(value: &StyleValue, name: &str) -> Result<LayoutJustify, StyleError> {
    match enum_value(value, name)? {
        "start" => Ok(LayoutJustify::Start),
        "center" => Ok(LayoutJustify::Center),
        "end" => Ok(LayoutJustify::End),
        "space-between" => Ok(LayoutJustify::SpaceBetween),
        "space-around" => Ok(LayoutJustify::SpaceAround),
        "space-evenly" => Ok(LayoutJustify::SpaceEvenly),
        _ => Err(StyleError::invalid("justify-content has an unknown value")),
    }
}

fn parse_align_value(value: &StyleValue, name: &str) -> Result<LayoutAlign, StyleError> {
    match enum_value(value, name)? {
        "start" => Ok(LayoutAlign::Start),
        "center" => Ok(LayoutAlign::Center),
        "end" => Ok(LayoutAlign::End),
        "stretch" => Ok(LayoutAlign::Stretch),
        "baseline" => Ok(LayoutAlign::Baseline),
        _ => Err(StyleError::invalid("align-items has an unknown value")),
    }
}

fn parse_text_align_value(value: &StyleValue, name: &str) -> Result<TextAlign, StyleError> {
    match enum_value(value, name)? {
        "start" => Ok(TextAlign::Start),
        "center" => Ok(TextAlign::Center),
        "end" => Ok(TextAlign::End),
        _ => Err(StyleError::invalid("text-align has an unknown value")),
    }
}

fn justify_text(value: LayoutJustify) -> &'static str {
    match value {
        LayoutJustify::Start => "start",
        LayoutJustify::Center => "center",
        LayoutJustify::End => "end",
        LayoutJustify::SpaceBetween => "space-between",
        LayoutJustify::SpaceAround => "space-around",
        LayoutJustify::SpaceEvenly => "space-evenly",
    }
}

fn align_text(value: LayoutAlign) -> &'static str {
    match value {
        LayoutAlign::Start => "start",
        LayoutAlign::Center => "center",
        LayoutAlign::End => "end",
        LayoutAlign::Stretch => "stretch",
        LayoutAlign::Baseline => "baseline",
        LayoutAlign::SpaceBetween => "space-between",
        LayoutAlign::SpaceAround => "space-around",
        LayoutAlign::SpaceEvenly => "space-evenly",
    }
}

fn integer_u32_value(value: &StyleValue, name: &str) -> Result<u32, StyleError> {
    match value {
        StyleValue::Integer(value) => u32::try_from(*value).map_err(|_| {
            StyleError::invalid(format!("style {name} expects a non-negative integer"))
        }),
        _ => Err(StyleError::invalid(format!("style {name} expects an integer value"))),
    }
}

fn integer_i32_value(value: &StyleValue, name: &str) -> Result<i32, StyleError> {
    match value {
        StyleValue::Integer(value) => i32::try_from(*value).map_err(|_| {
            StyleError::invalid(format!("style {name} exceeds the signed integer bound"))
        }),
        _ => Err(StyleError::invalid(format!("style {name} expects an integer value"))),
    }
}

fn opacity_value(value: &StyleValue, name: &str) -> Result<OpacityIntent, StyleError> {
    let StyleValue::FixedPoint { raw, scale: 3 } = value else {
        return Err(StyleError::invalid(format!("style {name} expects a scale-three opacity")));
    };
    if !(0..=1_000).contains(raw) {
        return Err(StyleError::invalid(format!("style {name} is outside 0..=1000")));
    }
    let alpha = u8::try_from((raw.saturating_mul(255) + 500) / 1_000)
        .map_err(|_| StyleError::invalid(format!("style {name} exceeds the alpha bound")))?;
    Ok(OpacityIntent::alpha(alpha))
}

fn validate_insets(value: LayoutInsets, label: &str) -> Result<(), StyleError> {
    for (side, amount) in
        [("top", value.top), ("right", value.right), ("bottom", value.bottom), ("left", value.left)]
    {
        if amount > MAX_STYLE_DIMENSION {
            return Err(StyleError::limit(format!(
                "{label} {side} {amount} exceeds maximum {MAX_STYLE_DIMENSION}"
            )));
        }
    }
    Ok(())
}

fn validate_gradient(value: &StyleGradient) -> Result<(), StyleError> {
    value.start.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
    value.end.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
    if value.stops.is_empty() {
        return Err(StyleError::invalid("style gradient must contain at least one stop"));
    }
    if value.stops.len() > MAX_STYLE_GRADIENT_STOPS {
        return Err(StyleError::limit(format!(
            "style gradient stops exceed maximum {MAX_STYLE_GRADIENT_STOPS}"
        )));
    }
    let mut previous = 0;
    for (index, stop) in value.stops.iter().enumerate() {
        if stop.position > MAX_GRADIENT_POSITION {
            return Err(StyleError::invalid(format!(
                "style gradient stop {index} has position {} outside 0..={MAX_GRADIENT_POSITION}",
                stop.position
            )));
        }
        if index > 0 && stop.position < previous {
            return Err(StyleError::invalid("style gradient stops must be ordered"));
        }
        previous = stop.position;
    }
    Ok(())
}

fn validate_shadow(value: StyleShadow) -> Result<(), StyleError> {
    value.offset.validate().map_err(|error| StyleError::invalid(error.to_string()))?;
    if value.blur_radius > MAX_STYLE_SHADOW_BLUR_RADIUS {
        return Err(StyleError::limit(format!(
            "style shadow blur radius {} exceeds maximum {MAX_STYLE_SHADOW_BLUR_RADIUS}",
            value.blur_radius
        )));
    }
    if value.spread > MAX_STYLE_SHADOW_SPREAD {
        return Err(StyleError::limit(format!(
            "style shadow spread {} exceeds maximum {MAX_STYLE_SHADOW_SPREAD}",
            value.spread
        )));
    }
    Ok(())
}

fn validate_stacking(value: StackingMetadata) -> Result<(), StyleError> {
    if value.z_index.unsigned_abs() > MAX_STYLE_Z_INDEX as u32 {
        return Err(StyleError::limit(format!(
            "style z-index {} exceeds maximum {MAX_STYLE_Z_INDEX}",
            value.z_index
        )));
    }
    Ok(())
}

const FNV_OFFSET: u64 = 14_695_981_039_346_656_037;
const FNV_PRIME: u64 = 1_099_511_628_211;

fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash = FNV_OFFSET;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(FNV_PRIME);
    }
    hash
}

struct CanonicalWriter {
    bytes: Vec<u8>,
}

impl CanonicalWriter {
    fn new() -> Self {
        Self { bytes: Vec::with_capacity(256) }
    }

    fn u8(&mut self, value: u8) {
        self.bytes.push(value);
    }

    fn u16(&mut self, value: u16) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u32(&mut self, value: u32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn i32(&mut self, value: i32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u64(&mut self, value: u64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn color(&mut self, value: PaintColor) {
        self.u8(value.red);
        self.u8(value.green);
        self.u8(value.blue);
        self.u8(value.alpha);
    }

    fn point(&mut self, value: PaintPoint) {
        self.i32(value.x);
        self.i32(value.y);
    }

    fn insets(&mut self, value: LayoutInsets) {
        self.u32(value.top);
        self.u32(value.right);
        self.u32(value.bottom);
        self.u32(value.left);
    }

    fn finish(self) -> Vec<u8> {
        self.bytes
    }
}

fn write_layout(writer: &mut CanonicalWriter, value: StyleLayout) {
    writer.u8(match value.direction {
        LayoutAxis::Row => 0,
        LayoutAxis::Column => 1,
    });
    write_length(writer, value.width);
    write_length(writer, value.height);
    writer.u32(value.gap);
    writer.insets(value.padding);
    writer.u8(match value.justify {
        LayoutJustify::Start => 0,
        LayoutJustify::Center => 1,
        LayoutJustify::End => 2,
        LayoutJustify::SpaceBetween => 3,
        LayoutJustify::SpaceAround => 4,
        LayoutJustify::SpaceEvenly => 5,
    });
    writer.u8(match value.align {
        LayoutAlign::Start => 0,
        LayoutAlign::Center => 1,
        LayoutAlign::End => 2,
        LayoutAlign::Stretch => 3,
        LayoutAlign::Baseline => 4,
        LayoutAlign::SpaceBetween => 5,
        LayoutAlign::SpaceAround => 6,
        LayoutAlign::SpaceEvenly => 7,
    });
}

fn write_length(writer: &mut CanonicalWriter, value: LayoutLength) {
    match value {
        LayoutLength::Fixed(value) => {
            writer.u8(0);
            writer.u32(value);
        }
        LayoutLength::Percent(value) => {
            writer.u8(1);
            writer.u32(value);
        }
        LayoutLength::Auto => {
            writer.u8(2);
            writer.u32(0);
        }
        LayoutLength::Flex { grow, shrink } => {
            writer.u8(3);
            writer.u32(grow);
            writer.u32(shrink);
        }
    }
}

fn write_paint(writer: &mut CanonicalWriter, value: &StylePaint) {
    writer.color(value.foreground);
    writer.color(value.background);
    writer.insets(value.border.widths);
    writer.color(value.border.color);
    writer.u32(value.radius);
    match &value.gradient {
        Some(gradient) => {
            writer.u8(1);
            writer.point(gradient.start);
            writer.point(gradient.end);
            writer.u16(u16::try_from(gradient.stops.len()).unwrap_or(u16::MAX));
            for stop in &gradient.stops {
                writer.u16(stop.position);
                writer.color(stop.color);
            }
        }
        None => writer.u8(0),
    }
    match value.shadow {
        Some(shadow) => {
            writer.u8(1);
            writer.point(shadow.offset);
            writer.u32(shadow.blur_radius);
            writer.u32(shadow.spread);
            writer.color(shadow.color);
        }
        None => writer.u8(0),
    }
    write_opacity(writer, value.opacity);
}

fn write_opacity(writer: &mut CanonicalWriter, value: OpacityIntent) {
    match value.canonical() {
        OpacityIntent::Opaque => {
            writer.u8(0);
            writer.u8(u8::MAX);
        }
        OpacityIntent::Transparent => {
            writer.u8(1);
            writer.u8(0);
        }
        OpacityIntent::Alpha(value) => {
            writer.u8(2);
            writer.u8(value);
        }
        OpacityIntent::Group(value) => {
            writer.u8(3);
            writer.u8(value);
        }
    }
}

fn write_overflow(writer: &mut CanonicalWriter, value: LayoutOverflow) {
    writer.u8(match value {
        LayoutOverflow::Clip => 0,
        LayoutOverflow::Scroll => 1,
        LayoutOverflow::Visible => 2,
        LayoutOverflow::Hidden => 3,
    });
}

fn write_stacking(writer: &mut CanonicalWriter, value: StackingMetadata) {
    writer.i32(value.z_index);
    writer.u64(value.order);
    writer.u8(u8::from(value.context));
}

fn write_text_policy(writer: &mut CanonicalWriter, value: NativeTextPolicy) {
    writer.u8(match value {
        NativeTextPolicy::Required => 0,
        NativeTextPolicy::Preferred => 1,
        NativeTextPolicy::Allowed => 2,
    });
}

fn write_typed_lengths(
    writer: &mut CanonicalWriter,
    width: Option<&StyleLength>,
    height: Option<&StyleLength>,
) {
    if width.is_none() && height.is_none() {
        return;
    }
    writer.u8(0xf0);
    write_optional_style_length(writer, width);
    write_optional_style_length(writer, height);
}

fn write_optional_style_length(writer: &mut CanonicalWriter, value: Option<&StyleLength>) {
    match value {
        Some(value) => {
            writer.u8(1);
            write_style_length(writer, value);
        }
        None => writer.u8(0),
    }
}

fn write_style_length(writer: &mut CanonicalWriter, value: &StyleLength) {
    match value {
        StyleLength::Layout(length) => {
            writer.u8(0);
            write_length(writer, *length);
        }
        StyleLength::PixelLogical(pixels) => {
            writer.u8(1);
            writer.u32(*pixels);
        }
        StyleLength::Viewport { axis, basis_points } => {
            writer.u8(2);
            writer.u8(style_axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::Container { axis, basis_points } => {
            writer.u8(3);
            writer.u8(style_axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::MinMax { minimum, maximum } => {
            writer.u8(4);
            write_style_length(writer, minimum);
            write_style_length(writer, maximum);
        }
    }
}

const fn style_axis_tag(axis: crate::StyleUnitAxis) -> u8 {
    match axis {
        crate::StyleUnitAxis::Width => 0,
        crate::StyleUnitAxis::Height => 1,
    }
}

fn write_cascade_provenance(
    writer: &mut CanonicalWriter,
    provenance: Option<&BTreeMap<StylePropertyId, StyleCascadeProvenance>>,
) {
    let Some(provenance) = provenance else { return };
    writer.u8(0xf1);
    writer.u16(u16::try_from(provenance.len()).unwrap_or(u16::MAX));
    for (property, value) in provenance {
        writer.u32(property.get());
        writer.u8(value.layer().precedence());
        writer.u16(value.order());
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Hostile {
        yielded: usize,
    }

    impl Iterator for Hostile {
        type Item = StyleGradientStop;

        fn next(&mut self) -> Option<Self::Item> {
            self.yielded += 1;
            Some(stop(0, PaintColor::rgb(1, 2, 3)))
        }

        fn size_hint(&self) -> (usize, Option<usize>) {
            (0, None)
        }
    }

    struct Overstated {
        yielded: usize,
    }

    impl Iterator for Overstated {
        type Item = StyleGradientStop;

        fn next(&mut self) -> Option<Self::Item> {
            self.yielded += 1;
            Some(stop(0, PaintColor::rgb(1, 2, 3)))
        }

        fn size_hint(&self) -> (usize, Option<usize>) {
            (MAX_STYLE_GRADIENT_STOPS + 1, Some(MAX_STYLE_GRADIENT_STOPS + 1))
        }
    }

    fn stop(position: u16, color: PaintColor) -> StyleGradientStop {
        StyleGradientStop::try_new(position, color).expect("valid stop")
    }

    fn gradient() -> StyleGradient {
        StyleGradient::try_new(
            PaintPoint::new(0, 0),
            PaintPoint::new(4, 0),
            [stop(0, PaintColor::rgb(1, 2, 3)), stop(10_000, PaintColor::rgb(4, 5, 6))],
        )
        .expect("valid gradient")
    }

    fn valid_style() -> StyleIR {
        let layout = StyleLayout::try_new(
            LayoutAxis::Row,
            LayoutLength::Fixed(12),
            LayoutLength::Auto,
            1,
            LayoutInsets { top: 1, right: 2, bottom: 3, left: 4 },
        )
        .expect("valid layout");
        let border = StyleBorder::try_new(
            LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 },
            PaintColor::rgb(30, 31, 32),
        )
        .expect("valid border");
        let paint = StylePaint::try_new(
            PaintColor::rgb(10, 11, 12),
            PaintColor::rgb(20, 21, 22),
            border,
            2,
            Some(gradient()),
            None,
            OpacityIntent::group(128),
        )
        .expect("valid paint");
        StyleIR::try_new(
            layout,
            paint,
            LayoutOverflow::Clip,
            StackingMetadata::isolated(4, 7),
            NativeTextPolicy::Preferred,
        )
        .expect("valid style")
    }

    #[test]
    fn defaults_are_admitted_and_cell_complete() {
        let style = StyleIR::default();
        assert_eq!(style, StyleIR::new());
        let rebuilt = StyleIR::try_new(
            style.layout,
            style.paint.clone(),
            style.overflow,
            style.stacking,
            style.text,
        )
        .expect("default style is admitted");
        assert_eq!(style, rebuilt);
        let fallback = style.cell_fallback();
        assert_eq!(fallback.layout(), style.layout);
        assert_eq!(fallback.paint().foreground(), style.paint.foreground);
        assert_eq!(fallback.paint().background(), style.paint.background);
        assert_eq!(fallback.paint().gradient(), CellGradientFallback::None);
        assert_eq!(fallback.paint().shadow(), CellShadowFallback::None);
        assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Opaque);
        assert_eq!(fallback.overflow(), style.overflow);
        assert_eq!(fallback.stacking(), style.stacking);
        assert_eq!(fallback.text(), style.text);
        assert!(fallback.validate().is_ok());
    }

    #[test]
    fn bounds_reject_oversized_values_and_hostile_iterators() {
        let mut stops = Vec::with_capacity(MAX_STYLE_GRADIENT_STOPS + 1);
        for _ in 0..=MAX_STYLE_GRADIENT_STOPS {
            stops.push(stop(0, PaintColor::rgb(1, 0, 0)));
        }
        assert_eq!(
            StyleGradient::try_new(PaintPoint::new(0, 0), PaintPoint::new(1, 0), stops)
                .map_err(|error| error.kind()),
            Err(StyleErrorKind::LimitExceeded)
        );

        let mut hostile = Hostile { yielded: 0 };
        assert_eq!(
            StyleGradient::try_new(PaintPoint::new(0, 0), PaintPoint::new(1, 0), &mut hostile)
                .map_err(|error| error.kind()),
            Err(StyleErrorKind::LimitExceeded)
        );
        assert_eq!(hostile.yielded, MAX_STYLE_GRADIENT_STOPS + 1);

        let mut overstated = Overstated { yielded: 0 };
        assert_eq!(
            StyleGradient::try_new(PaintPoint::new(0, 0), PaintPoint::new(1, 0), &mut overstated)
                .map_err(|error| error.kind()),
            Err(StyleErrorKind::LimitExceeded)
        );
        assert_eq!(overstated.yielded, 0);
    }

    #[test]
    fn fallback_maps_every_rich_field_without_metadata_loss() {
        let layout = StyleLayout::try_new(
            LayoutAxis::Column,
            LayoutLength::Percent(5_000),
            LayoutLength::Auto,
            0,
            LayoutInsets::default(),
        )
        .expect("valid layout");
        let border = StyleBorder::try_new(
            LayoutInsets { top: 1, right: 2, bottom: 3, left: 4 },
            PaintColor::rgb(7, 8, 9),
        )
        .expect("valid border");
        let shadow =
            StyleShadow::try_new(PaintPoint::new(1, 1), 2, 0, PaintColor::rgba(1, 2, 3, 128))
                .expect("valid shadow");
        let paint = StylePaint::try_new(
            PaintColor::rgb(10, 11, 12),
            PaintColor::rgb(20, 21, 22),
            border,
            3,
            Some(gradient()),
            Some(shadow),
            OpacityIntent::group(128),
        )
        .expect("valid paint");
        let style = StyleIR::try_new(
            layout,
            paint,
            LayoutOverflow::Scroll,
            StackingMetadata::isolated(-3, 9),
            NativeTextPolicy::Required,
        )
        .expect("valid style");
        let fallback = style.cell_fallback();
        assert_eq!(fallback.layout(), layout);
        assert_eq!(fallback.paint().foreground(), PaintColor::rgb(10, 11, 12));
        assert_eq!(fallback.paint().background(), PaintColor::rgb(20, 21, 22));
        assert_eq!(fallback.paint().border(), border);
        assert_eq!(fallback.paint().radius(), 3);
        assert_eq!(
            fallback.paint().gradient(),
            CellGradientFallback::Solid(PaintColor::rgb(20, 21, 22))
        );
        assert_eq!(fallback.paint().shadow(), CellShadowFallback::None);
        assert_eq!(fallback.paint().opacity(), CellOpacityFallback::Preblend(128));
        assert_eq!(fallback.overflow(), LayoutOverflow::Scroll);
        assert_eq!(fallback.stacking(), StackingMetadata::isolated(-3, 9));
        assert_eq!(fallback.text(), NativeTextPolicy::Required);
        assert!(fallback.validate().is_ok());
    }

    #[test]
    fn hard_shadow_and_opacity_normalization_are_deterministic() {
        let shadow = StyleShadow::try_new(PaintPoint::new(1, 1), 0, 0, PaintColor::rgb(1, 2, 3))
            .expect("valid shadow");
        let paint = StylePaint::try_new(
            PaintColor::default(),
            PaintColor::default(),
            StyleBorder::none(),
            0,
            None,
            Some(shadow),
            OpacityIntent::alpha(u8::MAX),
        )
        .expect("valid paint");
        assert_eq!(paint.opacity(), OpacityIntent::Opaque);
        assert!(!paint.opacity().requires_compositing());
        assert_eq!(
            paint.cell_fallback().shadow(),
            CellShadowFallback::Hard {
                offset: PaintPoint::new(1, 1),
                color: PaintColor::rgb(1, 2, 3)
            }
        );

        assert_eq!(OpacityIntent::alpha(0), OpacityIntent::Transparent);
        assert_eq!(OpacityIntent::group(u8::MAX), OpacityIntent::Opaque);
    }

    #[test]
    fn typed_lengths_survive_style_ir_and_resolve_at_the_boundary() {
        let layout = StyleLayout::try_new(
            LayoutAxis::Row,
            LayoutLength::Auto,
            LayoutLength::Auto,
            0,
            LayoutInsets::default(),
        )
        .expect("valid layout");
        let style = StyleIR::try_new_with_lengths(
            layout,
            StyleLength::viewport_width(5_000),
            StyleLength::pixel_logical(16),
            StylePaint::default(),
            LayoutOverflow::Visible,
            StackingMetadata::default(),
            NativeTextPolicy::default(),
        )
        .expect("typed style");
        assert_eq!(style.typed_width(), Some(&StyleLength::viewport_width(5_000)));
        assert_eq!(style.typed_height(), Some(&StyleLength::pixel_logical(16)));

        let context = crate::StyleResolutionContext::with_sizes(
            crate::LayoutSize { width: 20, height: 10 },
            crate::LayoutViewport { columns: 80, rows: 24 },
        )
        .with_pixel_metrics(crate::PixelDimensions::try_new(8, 16).expect("pixel metrics"));
        let cells = style
            .resolve_layout_lengths(&context, crate::StyleResolutionTarget::Cell)
            .expect("cell lengths");
        assert_eq!(cells.width(), ResolvedStyleLength::Cells(40));
        assert_eq!(cells.height(), ResolvedStyleLength::Cells(1));

        let native = style
            .resolve_layout_lengths(&context, crate::StyleResolutionTarget::Native)
            .expect("native lengths");
        assert_eq!(native.width(), ResolvedStyleLength::Pixels(320));
        assert_eq!(native.height(), ResolvedStyleLength::Pixels(16));
    }

    #[test]
    fn canonical_bytes_use_fixed_little_endian_tags_and_golden_hash() {
        let style = valid_style();
        let bytes = style.canonical_bytes();
        assert_eq!(&bytes[..4], b"SIR\x01");
        assert_eq!(bytes.len(), 119);
        assert_eq!(bytes[4], 0); // row
        assert_eq!(bytes[5], 0); // fixed-length tag
        assert_eq!(&bytes[6..10], 12_u32.to_le_bytes());
        assert_eq!(style.stable_hash(), 15_884_300_637_214_960_457);
    }
}
