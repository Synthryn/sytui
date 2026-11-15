use std::{collections::BTreeMap, fmt};

use sytui_protocol::PropertyValue;

use crate::{
    LayoutAlign, LayoutAxis, LayoutInsets, LayoutJustify, LayoutLength, LayoutOverflow,
    MAX_PAINT_DIMENSION, NativeTextPolicy, ResolvedStyleLength, StackingMetadata,
    StyleCascadeProvenance, StyleCascadeResult, StyleCatalog, StyleComputedStyle, StyleLength,
    StylePropertyId, StyleResolutionContext, StyleResolutionTarget, StyleValue,
};

use crate::inspection::{LoweredField, StyleAssignmentCause};

use super::{
    validation::{
        align_text, apply_style_value, apply_style_value_observed, justify_text,
        retained_background_color, retained_border_width, retained_extra_value, retained_length,
        retained_text, validate_insets, validate_length, validate_stacking,
    },
    values::{CellFallback, StylePaint},
};

mod accessors;

/// Maximum coordinate, dimension, inset, radius, or paint effect extent.
pub(crate) const MAX_STYLE_DIMENSION: u32 = MAX_PAINT_DIMENSION;
/// Maximum percentage basis points accepted by a style length.
pub(crate) const MAX_STYLE_PERCENT_BASIS_POINTS: u32 = 100_000;
/// Maximum flex weight accepted by a style length.
pub(crate) const MAX_STYLE_FLEX_WEIGHT: u32 = 1_000_000;
/// Maximum radius before geometry-specific normalization.
pub(crate) const MAX_STYLE_RADIUS: u32 = MAX_STYLE_DIMENSION;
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
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: StyleErrorKind::InvalidValue, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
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
    pub(super) direction: LayoutAxis,
    pub(super) width: LayoutLength,
    pub(super) height: LayoutLength,
    pub(super) gap: u32,
    pub(super) padding: LayoutInsets,
    pub(super) justify: LayoutJustify,
    pub(super) align: LayoutAlign,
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
    pub(super) const fn text(self) -> &'static str {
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

/// Minimal computed style used by the hybrid-renderer proof of concept.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub(crate) struct StyleIR {
    pub(super) layout: StyleLayout,
    pub(super) paint: StylePaint,
    pub(super) overflow: LayoutOverflow,
    pub(super) stacking: StackingMetadata,
    pub(super) text: NativeTextPolicy,
    pub(super) text_align: TextAlign,
    pub(super) typed_width: Option<StyleLength>,
    pub(super) typed_height: Option<StyleLength>,
    pub(super) cascade_provenance: Option<BTreeMap<StylePropertyId, StyleCascadeProvenance>>,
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
        let mut style = Self::lower_cascade_values(catalog, cascade)?;
        style.cascade_provenance = Some(
            cascade
                .values()
                .iter()
                .map(|(property, winner)| (*property, winner.provenance()))
                .collect(),
        );
        Ok(style)
    }

    pub(super) fn lower_cascade_values(
        catalog: &StyleCatalog,
        cascade: &StyleCascadeResult,
    ) -> Result<Self, StyleError> {
        let mut style = Self::default();
        for (property, winner) in cascade.values() {
            let entry = catalog.get(*property).ok_or_else(|| {
                StyleError::invalid(format!("style property {property} is not registered"))
            })?;
            if !crate::style_catalog::style_ir_lowers_property(entry.name())
                && (winner.provenance().is_default()
                    || crate::style_catalog::retained_style_lowers_property(entry.name()))
            {
                continue;
            }
            apply_style_value(&mut style, catalog, *property, winner.value())?;
        }
        style.validate()?;
        Ok(style)
    }

    pub(super) fn apply_authoring_growth(&mut self) -> Option<&'static str> {
        let (length, typed, property) = match self.layout.direction {
            LayoutAxis::Row => (&mut self.layout.width, &mut self.typed_width, "width"),
            LayoutAxis::Column => (&mut self.layout.height, &mut self.typed_height, "height"),
        };
        if *length == LayoutLength::Auto
            && typed
                .as_ref()
                .is_none_or(|value| matches!(value, StyleLength::Layout(LayoutLength::Auto)))
        {
            *length = LayoutLength::Flex { grow: 1, shrink: 1 };
            *typed = Some(StyleLength::fraction(1));
            Some(property)
        } else {
            None
        }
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
        Self::try_from_theme_observed(catalog, computed, None)
    }

    /// Lower like [`Self::try_from_theme`] while an optional recorder observes
    /// which property actually assigned each lowered field.
    ///
    /// # Errors
    ///
    /// Returns an error when a resolved value cannot be represented.
    pub(crate) fn try_from_theme_observed(
        catalog: &StyleCatalog,
        computed: &StyleComputedStyle,
        mut recorder: Option<&mut crate::inspection::StyleAssignmentRecorder>,
    ) -> Result<Self, StyleError> {
        let mut style = Self::default();
        for (property, value) in computed.values() {
            let entry = catalog.get(*property).ok_or_else(|| {
                StyleError::invalid(format!("style property {property} is not registered"))
            })?;
            if !crate::style_catalog::style_ir_lowers_property(entry.name()) {
                continue;
            }
            apply_style_value_observed(
                &mut style,
                catalog,
                *property,
                value,
                recorder.as_deref_mut(),
            )?;
        }
        style.validate()?;
        Ok(style)
    }

    /// Return the executable retained host key, distinct from direct `StyleIR` support.
    pub(crate) fn retained_property_name(name: &str) -> Option<&str> {
        Some(match name {
            "background-gradient" => "gradient",
            "box-shadow" => "shadow",
            "color" => "foreground",
            "background-color" => "background",
            "border-color" => "border",
            "border-width" => "borderWidth",
            "border-top-width" => "borderTopWidth",
            "border-right-width" => "borderRightWidth",
            "border-bottom-width" => "borderBottomWidth",
            "border-left-width" => "borderLeftWidth",
            "border-radius" => "radius",
            "border-top-left-radius" => "radiusTopLeft",
            "border-top-right-radius" => "radiusTopRight",
            "border-bottom-right-radius" => "radiusBottomRight",
            "border-bottom-left-radius" => "radiusBottomLeft",
            "background-gradient-direction" => "gradientDirection",
            "background-gradient-shape" => "gradientShape",
            "gradient-from-color" => "gradientFromColor",
            "gradient-via-color" => "gradientViaColor",
            "gradient-to-color" => "gradientToColor",
            "box-shadow-inset" => "shadowInset",
            "overflow-x" => "overflowX",
            "overflow-y" => "overflowY",
            "scrollbar-width" => "scrollbarWidth",
            "min-width" => "minWidth",
            "min-height" => "minHeight",
            "pointer-events" => "pointerEvents",
            "glyph-profile" => "glyphProfile",
            "flex-grow" => "flex-grow",
            "flex-shrink" => "flex-shrink",
            "flex-basis" => "flex-basis",
            "justify-content" => "justify",
            "align-items" => "align",
            "text-align" => "textAlign",
            "text-overflow" => "truncate",
            "direction" | "width" | "height" | "gap" | "padding" | "padding-top"
            | "padding-right" | "padding-bottom" | "padding-left" | "padding-inline"
            | "padding-block" | "overflow" | "opacity" | "font-style" | "text-decoration"
            | "text-intensity" | "text-inverse" | "disabled" | "focusable" => name,
            "font-weight" => "fontWeight",
            "font-family" => "fontFamily",
            "font-size" => "fontSize",
            _ => return None,
        })
    }

    /// Lower selected canonical `StyleIR` properties to the retained host keys.
    ///
    /// This is the one bridge used by retained consumers. Callers must first
    /// reject declarations outside the executable retained-style subset; this method
    /// never silently drops a selected property.
    pub(crate) fn retained_styles<'value>(
        &self,
        catalog: &StyleCatalog,
        computed: impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
        properties: impl Clone + Iterator<Item = StylePropertyId>,
        color_depth: crate::StyleColorDepth,
    ) -> Result<BTreeMap<String, PropertyValue>, StyleError> {
        self.retained_styles_observed(catalog, computed, properties, color_depth, None)
    }
}

impl StyleIR {
    pub(crate) fn rich_style_bytes(
        &self,
        measure: crate::rich_style_budget::RichStyleMeasure,
    ) -> Option<usize> {
        match self.paint.gradient() {
            Some(value) => match measure {
                crate::rich_style_budget::RichStyleMeasure::Resident => {
                    Some(value.owned_capacity_bytes())
                }
                crate::rich_style_budget::RichStyleMeasure::Clone => value
                    .stops()
                    .len()
                    .checked_mul(core::mem::size_of::<sytui_protocol::StyleGradientStop>()),
            },
            None => Some(0),
        }
    }
}
