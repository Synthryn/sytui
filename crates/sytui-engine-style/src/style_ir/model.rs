//! `StyleIR` model: layout, errors, limits and the typed style value.

use std::{collections::BTreeMap, fmt};

use sytui_protocol::PropertyValue;

use crate::TextAlign;

use crate::{
    ComputedStyle, LayoutAlign, LayoutAxis, LayoutInsets, LayoutJustify, LayoutLength,
    LayoutOverflow, MAX_PAINT_DIMENSION, NativeTextPolicy, ResolvedStyleLength, StackingMetadata,
    StyleCascadeProvenance, StyleCatalog, StyleComputedStyle, StyleLength, StylePropertyId,
    StyleResolutionContext, StyleResolutionTarget, StyleValue,
};

use crate::style_assignment::{LoweredField, StyleAssignmentCause};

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
pub const MAX_STYLE_RADIUS: u32 = MAX_STYLE_DIMENSION;
/// Maximum signed z-index retained by one computed style.
pub(crate) const MAX_STYLE_Z_INDEX: i32 = 1_000_000;

/// Error returned when a computed style cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleError {
    message: String,
}

impl StyleError {
    pub(super) fn new(message: impl Into<String>) -> Self {
        Self { message: message.into() }
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StyleError {}

/// Layout references retained by one computed style.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StyleLayout {
    pub(super) direction: LayoutAxis,
    pub(super) width: LayoutLength,
    pub(super) height: LayoutLength,
    pub(super) gap: u32,
    pub(super) padding: LayoutInsets,
    pub(super) justify: LayoutJustify,
    pub(super) align: LayoutAlign,
}

/// Width and height resolved for one layout or native-paint target.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct StyleLayoutResolution {
    width: ResolvedStyleLength,
    height: ResolvedStyleLength,
}

impl StyleLayoutResolution {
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
    pub fn try_new(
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

    /// Return content insets.
    #[must_use]
    pub const fn padding(self) -> LayoutInsets {
        self.padding
    }

    /// Validate lengths and cell geometry against the style limits.
    ///
    /// # Errors
    ///
    /// Returns an error when a length, gap, or inset exceeds the bounded
    /// cell-layout domain.
    pub fn validate(self) -> Result<(), StyleError> {
        validate_length(self.width, "style width")?;
        validate_length(self.height, "style height")?;
        if self.gap > MAX_STYLE_DIMENSION {
            return Err(StyleError::new(format!(
                "style gap {} exceeds maximum {MAX_STYLE_DIMENSION}",
                self.gap
            )));
        }
        validate_insets(self.padding, "style padding")
    }
}

/// Computed style of one node.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleIR {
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
    /// Construct and validate a complete computed style.
    ///
    /// # Errors
    ///
    /// Returns an error when any layout, paint, or stacking value is outside
    /// the style domain.
    pub fn try_new(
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

    /// Construct a computed style from cascade winners and retain provenance.
    ///
    /// The catalog is the source of property identity and schema, and values are
    /// expected to be theme-resolved already.
    ///
    /// # Errors
    ///
    /// Returns an error when a winner cannot be represented by the current
    /// `StyleIR` fields or violates the canonical value schema.
    pub fn try_from_cascade(
        catalog: &StyleCatalog,
        cascade: &ComputedStyle,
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
        cascade: &ComputedStyle,
    ) -> Result<Self, StyleError> {
        let mut style = Self::default();
        for (property, winner) in cascade.values() {
            let entry = catalog.get(*property).ok_or_else(|| {
                StyleError::new(format!("style property {property} is not registered"))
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

    #[cfg(feature = "unsent-mutations")]
    pub(super) fn apply_authoring_growth(&mut self) -> Option<&'static str> {
        let (length, typed, property) = match self.layout.direction {
            LayoutAxis::Row => (&mut self.layout.width, &mut self.typed_width, "width"),
            LayoutAxis::Column => (&mut self.layout.height, &mut self.typed_height, "height"),
        };
        (*length == LayoutLength::Auto
            && typed
                .as_ref()
                .is_none_or(|value| matches!(value, StyleLength::Layout(LayoutLength::Auto))))
        .then(|| {
            *length = LayoutLength::Flex { grow: 1, shrink: 1 };
            *typed = Some(StyleLength::fraction(1));
            property
        })
    }

    /// Construct a computed style from theme-resolved values.
    ///
    /// Theme resolution owns token references and inheritance; this maps the
    /// resolved `StyleValue`s into `StyleIR` fields.
    ///
    /// # Errors
    ///
    /// Returns an error when a resolved value cannot be represented by the
    /// current `StyleIR` fields or violates the canonical value schema.
    pub fn try_from_theme(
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
    pub fn try_from_theme_observed(
        catalog: &StyleCatalog,
        computed: &StyleComputedStyle,
        mut recorder: Option<&mut crate::style_assignment::StyleAssignmentRecorder>,
    ) -> Result<Self, StyleError> {
        let mut style = Self::default();
        for (property, value) in computed.values() {
            let entry = catalog.get(*property).ok_or_else(|| {
                StyleError::new(format!("style property {property} is not registered"))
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
    #[must_use]
    pub fn retained_property_name(name: &str) -> Option<&str> {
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
            "cursor" => "cursor",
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
    /// Callers must first reject declarations outside the retained-style subset;
    /// no selected property is silently dropped.
    ///
    /// # Errors
    ///
    /// Returns an error when a property is unregistered, has no retained form or
    /// has no usable computed value.
    pub fn retained_styles<'value>(
        &self,
        catalog: &StyleCatalog,
        computed: impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
        properties: impl Clone + Iterator<Item = StylePropertyId>,
        color_depth: crate::StyleColorDepth,
    ) -> Result<BTreeMap<String, PropertyValue>, StyleError> {
        self.retained_styles_observed(catalog, computed, properties, color_depth, None)
    }

    /// Return the bytes of rich style storage this value retains, or `None` on overflow.
    #[must_use]
    pub fn rich_style_bytes(&self, measure: crate::RichStyleMeasure) -> Option<usize> {
        match self.paint.gradient() {
            Some(value) => match measure {
                crate::RichStyleMeasure::Resident => Some(value.owned_capacity_bytes()),
                crate::RichStyleMeasure::Clone => value
                    .stops()
                    .len()
                    .checked_mul(core::mem::size_of::<sytui_protocol::StyleGradientStop>()),
            },
            None => Some(0),
        }
    }
}
