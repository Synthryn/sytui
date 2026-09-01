//! Minimal computed style input for the hybrid renderer proof of concept.
//!
//! This is deliberately smaller than a CSS model.  It reuses the engine's
//! bounded layout and paint values and keeps a cell-safe representation beside
//! the richer paint intent.  The existing TypeScript style compiler is not
//! changed or consulted by this isolated POC module.

use std::{
    fmt,
    hash::{Hash, Hasher},
};

use crate::{
    Gradient, LayoutAxis, LayoutInsets, LayoutLength, LayoutOverflow, MAX_GRADIENT_POSITION,
    MAX_PAINT_DIMENSION, MAX_PAINT_GRADIENT_STOPS, NativeTextPolicy, PaintColor, PaintError,
    PaintPoint, Shadow, StackingMetadata,
};

/// Maximum coordinate, dimension, inset, radius, or paint effect extent in
/// the POC style model.
pub const MAX_STYLE_DIMENSION: u32 = MAX_PAINT_DIMENSION;
/// Maximum number of gradient stops retained by one computed style.
pub const MAX_STYLE_GRADIENT_STOPS: usize = MAX_PAINT_GRADIENT_STOPS;
/// Maximum percentage basis points accepted by a style length.
pub const MAX_STYLE_PERCENT_BASIS_POINTS: u32 = 100_000;
/// Maximum flex weight accepted by a style length.
pub const MAX_STYLE_FLEX_WEIGHT: u32 = 1_000_000;
/// Maximum radius before geometry-specific normalization.
pub const MAX_STYLE_RADIUS: u32 = MAX_STYLE_DIMENSION;
/// Maximum blur radius retained by one style shadow.
pub const MAX_STYLE_SHADOW_BLUR_RADIUS: u32 = MAX_STYLE_DIMENSION;
/// Maximum spread retained by one style shadow.
pub const MAX_STYLE_SHADOW_SPREAD: u32 = MAX_STYLE_DIMENSION;
/// Maximum signed z-index retained by one computed style.
pub const MAX_STYLE_Z_INDEX: i32 = 1_000_000;

/// Classification for a POC style admission failure.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleErrorKind {
    /// A style value is outside the supported POC domain.
    InvalidValue,
    /// A bounded style collection or numeric value is too large.
    LimitExceeded,
}

/// Error returned when a computed style cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleError {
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

    fn from_paint(error: &PaintError) -> Self {
        Self::invalid(error.message())
    }

    /// Return the stable error classification.
    #[must_use]
    pub const fn kind(&self) -> StyleErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleError {}

/// Layout values retained by one computed style.
///
/// These are references to the existing cell-layout contract, not a second
/// layout solver.  Overflow remains a top-level style field because it also
/// controls paint clipping and scrolling.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleLayout {
    /// Child flow direction.
    pub direction: LayoutAxis,
    /// Requested width.
    pub width: LayoutLength,
    /// Requested height.
    pub height: LayoutLength,
    /// Main-axis gap between children.
    pub gap: u32,
    /// Content insets.
    pub padding: LayoutInsets,
}

/// Alias matching the existing layout/style vocabulary.
pub type LayoutStyle = StyleLayout;
/// Alias for callers that need to distinguish a style-held layout reference.
pub type LayoutStyleRef = StyleLayout;

impl StyleLayout {
    /// Construct a layout reference with the existing safe defaults.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            direction: LayoutAxis::Column,
            width: LayoutLength::Auto,
            height: LayoutLength::Auto,
            gap: 0,
            padding: LayoutInsets { top: 0, right: 0, bottom: 0, left: 0 },
        }
    }

    /// Validate lengths and cell geometry against the POC bounds.
    ///
    /// # Errors
    ///
    /// Returns [`StyleErrorKind::LimitExceeded`] when a length, gap, or inset
    /// exceeds the bounded cell-layout domain.
    pub fn validate(self) -> Result<(), StyleError> {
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

    /// Return the unchanged layout values used by the cell lowerer.
    #[must_use]
    pub const fn cell_fallback(self) -> Self {
        self
    }
}

/// A border intent shared by graphical and cell lowerers.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct StyleBorder {
    /// Per-edge border widths in cell units.
    pub widths: LayoutInsets,
    /// Border color.
    pub color: PaintColor,
}

/// Alias matching common style terminology.
pub type BorderStyle = StyleBorder;

impl StyleBorder {
    /// Construct a border with no visible edges.
    #[must_use]
    pub const fn none() -> Self {
        Self {
            widths: LayoutInsets { top: 0, right: 0, bottom: 0, left: 0 },
            color: PaintColor::rgba(0, 0, 0, 0),
        }
    }

    /// Construct a uniform border.
    #[must_use]
    pub const fn uniform(width: u32, color: PaintColor) -> Self {
        Self {
            widths: LayoutInsets { top: width, right: width, bottom: width, left: width },
            color,
        }
    }

    /// Validate border widths against the POC cell geometry bound.
    ///
    /// # Errors
    ///
    /// Returns [`StyleErrorKind::LimitExceeded`] when an edge width exceeds
    /// the bounded cell-layout domain.
    pub fn validate(self) -> Result<(), StyleError> {
        validate_insets(self.widths, "style border widths")
    }
}

/// Intent for applying alpha to a style's paint.
///
/// `Group` records that alpha applies after child composition.  A cell
/// lowerer cannot represent a true alpha group, so it emits an explicit
/// preblend fallback rather than pretending cells have independent alpha.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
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

/// Alias matching the style-prefixed terminology.
pub type StyleOpacityIntent = OpacityIntent;

impl OpacityIntent {
    /// Construct a normalized local alpha intent.
    #[must_use]
    pub const fn alpha(value: u8) -> Self {
        match value {
            0 => Self::Transparent,
            u8::MAX => Self::Opaque,
            value => Self::Alpha(value),
        }
    }

    /// Construct a normalized group alpha intent.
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

    /// Return whether this intent requires compositing beyond an opaque cell.
    #[must_use]
    pub const fn requires_compositing(self) -> bool {
        self.value() != u8::MAX
    }

    /// Return the explicit cell alpha fallback.
    #[must_use]
    pub const fn cell_fallback(self) -> CellOpacityFallback {
        match self {
            Self::Opaque => CellOpacityFallback::Opaque,
            Self::Transparent | Self::Alpha(0) | Self::Group(0) => CellOpacityFallback::Preblend(0),
            Self::Alpha(value) | Self::Group(value) => CellOpacityFallback::Preblend(value),
        }
    }
}

/// Cell-safe representation of a gradient intent.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub enum CellGradientFallback {
    /// No gradient was requested.
    #[default]
    None,
    /// Declared solid color used by the cell lowerer.
    Solid(PaintColor),
}

/// Cell-safe representation of a shadow intent.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub enum CellShadowFallback {
    /// The shadow is omitted because cells cannot reproduce its effect.
    #[default]
    None,
    /// A zero-blur, zero-spread shadow can be represented as a hard offset.
    Hard { offset: PaintPoint, color: PaintColor },
}

/// Cell-safe representation of a style opacity intent.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum CellOpacityFallback {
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
pub struct StylePaint {
    /// Foreground color for native text and cell spans.
    pub foreground: PaintColor,
    /// Solid background color.
    pub background: PaintColor,
    /// Per-edge border intent.
    pub border: StyleBorder,
    /// Uniform corner radius before box-specific normalization.
    pub radius: u32,
    /// Optional gradient replacing the solid background in rich mode.
    pub gradient: Option<Gradient>,
    /// Optional drop shadow.
    pub shadow: Option<Shadow>,
    /// Alpha/compositing intent.
    pub opacity: OpacityIntent,
}

impl Hash for StylePaint {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.foreground.hash(state);
        self.background.hash(state);
        self.border.hash(state);
        self.radius.hash(state);
        hash_gradient_option(self.gradient.as_ref(), state);
        hash_shadow_option(self.shadow.as_ref(), state);
        self.opacity.hash(state);
    }
}

/// Alias matching the existing TypeScript style grouping.
pub type PaintStyle = StylePaint;

impl StylePaint {
    /// Validate rich paint values against the POC bounds.
    ///
    /// # Errors
    ///
    /// Returns a style error when a border, radius, gradient, shadow, or
    /// nested stacking value exceeds the bounded POC domain.
    pub fn validate(&self) -> Result<(), StyleError> {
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
        if let Some(shadow) = &self.shadow {
            validate_shadow(shadow)?;
        }
        Ok(())
    }

    /// Return the cell-safe paint mapping for this paint intent.
    #[must_use]
    pub fn cell_fallback(&self) -> CellPaintFallback {
        let background = self.background;
        let gradient = self
            .gradient
            .as_ref()
            .map_or(CellGradientFallback::None, |_| CellGradientFallback::Solid(background));
        let shadow = self.shadow.as_ref().map_or(CellShadowFallback::None, |value| {
            if value.blur_radius == 0 && value.spread == 0 {
                CellShadowFallback::Hard { offset: value.offset, color: value.color }
            } else {
                CellShadowFallback::None
            }
        });
        CellPaintFallback {
            foreground: self.foreground,
            background,
            border: self.border,
            radius: self.radius,
            gradient,
            shadow,
            opacity: self.opacity.cell_fallback(),
        }
    }
}

/// Cell-safe paint values corresponding one-for-one with [`StylePaint`].
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct CellPaintFallback {
    /// Foreground color preserved for the cell style table.
    pub foreground: PaintColor,
    /// Effective solid background used by cells.
    pub background: PaintColor,
    /// Border intent retained for cell glyph/block lowering.
    pub border: StyleBorder,
    /// Radius retained for deterministic corner approximation.
    pub radius: u32,
    /// Explicit gradient-to-solid fallback.
    pub gradient: CellGradientFallback,
    /// Explicit shadow approximation or omission.
    pub shadow: CellShadowFallback,
    /// Explicit alpha fallback.
    pub opacity: CellOpacityFallback,
}

/// Complete cell fallback corresponding one-for-one with [`StyleIR`].
#[derive(Clone, Copy, Debug, Default, Eq, Hash, PartialEq)]
pub struct CellFallback {
    /// Layout values retained in native cell units.
    pub layout: StyleLayout,
    /// Cell-safe paint values.
    pub paint: CellPaintFallback,
    /// Cell clipping/scroll policy.
    pub overflow: LayoutOverflow,
    /// Stable cell paint ordering metadata.
    pub stacking: StackingMetadata,
    /// Native text policy used by the cell path.
    pub text: NativeTextPolicy,
}

/// Alias for callers that spell the result as a style fallback.
pub type CellFallbackStyle = CellFallback;
/// Alias for callers that spell the result as a style-held fallback.
pub type StyleCellFallback = CellFallback;

impl CellFallback {
    /// Validate the fallback's bounded values.
    ///
    /// # Errors
    ///
    /// Returns a style error when the retained layout or border values exceed
    /// the bounded cell domain.
    pub fn validate(self) -> Result<(), StyleError> {
        self.layout.validate()?;
        self.paint.validate()?;
        validate_stacking(self.stacking)
    }
}

impl CellPaintFallback {
    /// Validate the cell-safe paint mapping.
    ///
    /// # Errors
    ///
    /// Returns a style error when a retained border, radius, or hard shadow
    /// falls outside the bounded cell domain.
    pub fn validate(self) -> Result<(), StyleError> {
        self.border.validate()?;
        if self.radius > MAX_STYLE_RADIUS {
            return Err(StyleError::limit(format!(
                "cell fallback radius {} exceeds maximum {MAX_STYLE_RADIUS}",
                self.radius
            )));
        }
        if let CellShadowFallback::Hard { offset, .. } = self.shadow {
            offset.validate().map_err(|error| StyleError::from_paint(&error))?;
        }
        Ok(())
    }
}

/// Minimal computed style used by the hybrid renderer proof of concept.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleIR {
    /// Existing cell-layout references.
    pub layout: StyleLayout,
    /// Rich paint intent.
    pub paint: StylePaint,
    /// Content clipping and scroll policy.
    pub overflow: LayoutOverflow,
    /// Stable ordering and context metadata.
    pub stacking: StackingMetadata,
    /// Native text preference before compositor promotion analysis.
    pub text: NativeTextPolicy,
}

impl Hash for StyleIR {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.layout.hash(state);
        self.paint.hash(state);
        self.overflow.hash(state);
        self.stacking.hash(state);
        self.text.hash(state);
    }
}

impl StyleIR {
    /// Construct a style with deterministic POC defaults.
    #[must_use]
    pub const fn new() -> Self {
        Self {
            layout: StyleLayout::new(),
            paint: StylePaint {
                foreground: PaintColor::rgba(0, 0, 0, 0),
                background: PaintColor::rgba(0, 0, 0, 0),
                border: StyleBorder::none(),
                radius: 0,
                gradient: None,
                shadow: None,
                opacity: OpacityIntent::Opaque,
            },
            overflow: LayoutOverflow::Visible,
            stacking: StackingMetadata { z_index: 0, order: 0, context: false },
            text: NativeTextPolicy::Preferred,
        }
    }

    /// Validate every retained style field.
    ///
    /// # Errors
    ///
    /// Returns a style error when any layout, paint, stacking, or nested
    /// geometry value is outside the bounded POC domain.
    pub fn validate(&self) -> Result<(), StyleError> {
        self.layout.validate()?;
        self.paint.validate()?;
        if self.stacking.z_index.unsigned_abs() > MAX_STYLE_Z_INDEX as u32 {
            return Err(StyleError::limit(format!(
                "style z-index {} exceeds maximum {MAX_STYLE_Z_INDEX}",
                self.stacking.z_index
            )));
        }
        Ok(())
    }

    /// Return the complete, explicit cell fallback for this style.
    ///
    /// Rich-only effects are never silently dropped: gradients retain the
    /// declared solid fallback, zero-blur shadows become hard offsets, and all
    /// other shadow/opacity behavior carries an explicit fallback variant.
    #[must_use]
    pub fn cell_fallback(&self) -> CellFallback {
        CellFallback {
            layout: self.layout,
            paint: self.paint.cell_fallback(),
            overflow: self.overflow,
            stacking: self.stacking,
            text: self.text,
        }
    }

    /// Validate and return the complete cell fallback.
    ///
    /// # Errors
    ///
    /// Returns the same validation error as [`Self::validate`] when the style
    /// is outside the bounded POC domain.
    pub fn try_cell_fallback(&self) -> Result<CellFallback, StyleError> {
        self.validate()?;
        Ok(self.cell_fallback())
    }

    /// Return a deterministic FNV-1a fingerprint of all style fields.
    #[must_use]
    pub fn stable_hash(&self) -> u64 {
        let mut hasher = StableHasher::default();
        self.hash(&mut hasher);
        hasher.finish()
    }

    /// Alias for callers that use fingerprint terminology.
    #[must_use]
    pub fn fingerprint(&self) -> u64 {
        self.stable_hash()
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

fn validate_gradient(value: &Gradient) -> Result<(), StyleError> {
    value.bounds.validate().map_err(|error| StyleError::from_paint(&error))?;
    value.start.validate().map_err(|error| StyleError::from_paint(&error))?;
    value.end.validate().map_err(|error| StyleError::from_paint(&error))?;
    if value.stops.is_empty() {
        return Err(StyleError::invalid("style gradient must contain at least one stop"));
    }
    if value.stops.len() > MAX_STYLE_GRADIENT_STOPS {
        return Err(StyleError::limit(format!(
            "style gradient has {} stops; maximum is {MAX_STYLE_GRADIENT_STOPS}",
            value.stops.len()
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
    validate_stacking(value.stacking)
}

fn validate_shadow(value: &Shadow) -> Result<(), StyleError> {
    value.bounds.validate().map_err(|error| StyleError::from_paint(&error))?;
    value.offset.validate().map_err(|error| StyleError::from_paint(&error))?;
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
    validate_stacking(value.stacking)
}

fn hash_gradient_option<H: Hasher>(value: Option<&Gradient>, state: &mut H) {
    match value {
        Some(value) => {
            1_u8.hash(state);
            value.bounds.hash(state);
            value.start.hash(state);
            value.end.hash(state);
            value.stops.hash(state);
            value.stacking.hash(state);
        }
        None => 0_u8.hash(state),
    }
}

fn hash_shadow_option<H: Hasher>(value: Option<&Shadow>, state: &mut H) {
    match value {
        Some(value) => {
            1_u8.hash(state);
            value.bounds.hash(state);
            value.offset.hash(state);
            value.blur_radius.hash(state);
            value.spread.hash(state);
            value.color.hash(state);
            value.stacking.hash(state);
        }
        None => 0_u8.hash(state),
    }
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

#[derive(Default)]
struct StableHasher(u64);

impl Hasher for StableHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        if self.0 == 0 {
            self.0 = 14_695_981_039_346_656_037;
        }
        for byte in bytes {
            self.0 ^= u64::from(*byte);
            self.0 = self.0.wrapping_mul(1_099_511_628_211);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PaintRect;

    fn gradient() -> Gradient {
        Gradient::new(
            PaintRect::new(0, 0, 4, 2),
            PaintPoint::new(0, 0),
            PaintPoint::new(4, 0),
            vec![
                crate::GradientStop::new(0, PaintColor::rgb(1, 2, 3)),
                crate::GradientStop::new(10_000, PaintColor::rgb(4, 5, 6)),
            ],
        )
    }

    fn valid_style() -> StyleIR {
        StyleIR {
            layout: StyleLayout {
                width: LayoutLength::Fixed(12),
                height: LayoutLength::Auto,
                padding: LayoutInsets { top: 1, right: 2, bottom: 3, left: 4 },
                ..StyleLayout::default()
            },
            paint: StylePaint {
                foreground: PaintColor::rgb(10, 11, 12),
                background: PaintColor::rgb(20, 21, 22),
                border: StyleBorder::uniform(1, PaintColor::rgb(30, 31, 32)),
                radius: 2,
                gradient: Some(gradient()),
                opacity: OpacityIntent::group(128),
                ..StylePaint::default()
            },
            overflow: LayoutOverflow::Clip,
            stacking: StackingMetadata::isolated(4, 7),
            text: NativeTextPolicy::Preferred,
        }
    }

    #[test]
    fn defaults_are_bounded_and_cell_complete() {
        let style = StyleIR::default();
        assert_eq!(style, StyleIR::new());
        assert!(style.validate().is_ok());
        let fallback = style.cell_fallback();
        assert_eq!(fallback.layout, style.layout);
        assert_eq!(fallback.paint.foreground, style.paint.foreground);
        assert_eq!(fallback.paint.background, style.paint.background);
        assert_eq!(fallback.paint.gradient, CellGradientFallback::None);
        assert_eq!(fallback.paint.shadow, CellShadowFallback::None);
        assert_eq!(fallback.paint.opacity, CellOpacityFallback::Opaque);
        assert_eq!(fallback.overflow, style.overflow);
        assert_eq!(fallback.stacking, style.stacking);
        assert_eq!(fallback.text, style.text);
    }

    #[test]
    fn bounds_reject_oversized_style_values() {
        let mut style = StyleIR::default();
        style.layout.gap = MAX_STYLE_DIMENSION + 1;
        assert_eq!(
            style.validate().map_err(|error| error.kind()),
            Err(StyleErrorKind::LimitExceeded)
        );

        style = StyleIR::default();
        style.paint.radius = MAX_STYLE_RADIUS + 1;
        assert_eq!(
            style.validate().map_err(|error| error.kind()),
            Err(StyleErrorKind::LimitExceeded)
        );

        style = StyleIR::default();
        style.stacking.z_index = MAX_STYLE_Z_INDEX + 1;
        assert_eq!(
            style.validate().map_err(|error| error.kind()),
            Err(StyleErrorKind::LimitExceeded)
        );

        let mut gradient = gradient();
        gradient.stops.resize(MAX_STYLE_GRADIENT_STOPS + 1, gradient.stops[0]);
        style.paint.gradient = Some(gradient);
        assert_eq!(
            style.validate().map_err(|error| error.kind()),
            Err(StyleErrorKind::LimitExceeded)
        );
    }

    #[test]
    fn cell_fallback_maps_rich_effects_explicitly() {
        let mut style = valid_style();
        style.paint.shadow = Some(Shadow::new(
            PaintRect::new(0, 0, 4, 2),
            PaintPoint::new(1, 1),
            2,
            0,
            PaintColor::rgba(1, 2, 3, 128),
        ));
        let fallback = style.try_cell_fallback().expect("valid style fallback");
        assert_eq!(fallback.paint.background, PaintColor::rgb(20, 21, 22));
        assert_eq!(
            fallback.paint.gradient,
            CellGradientFallback::Solid(PaintColor::rgb(20, 21, 22))
        );
        assert_eq!(fallback.paint.shadow, CellShadowFallback::None);
        assert_eq!(fallback.paint.opacity, CellOpacityFallback::Preblend(128));

        style.paint.shadow = Some(Shadow::new(
            PaintRect::new(0, 0, 4, 2),
            PaintPoint::new(1, 1),
            0,
            0,
            PaintColor::rgb(1, 2, 3),
        ));
        assert_eq!(
            style.cell_fallback().paint.shadow,
            CellShadowFallback::Hard {
                offset: PaintPoint::new(1, 1),
                color: PaintColor::rgb(1, 2, 3)
            }
        );
    }

    #[test]
    fn equality_and_hash_are_stable_for_equal_styles() {
        let first = valid_style();
        let second = valid_style();
        assert_eq!(first, second);
        assert_eq!(first.stable_hash(), second.stable_hash());
        assert_eq!(first.fingerprint(), second.fingerprint());

        let mut changed = second;
        changed.paint.background = PaintColor::rgb(21, 22, 23);
        assert_ne!(first, changed);
        assert_ne!(first.stable_hash(), changed.stable_hash());
    }
}
