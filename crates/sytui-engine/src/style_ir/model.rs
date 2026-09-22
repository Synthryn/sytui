use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use sytui_protocol::PropertyValue;

use crate::{
    LayoutAlign, LayoutAxis, LayoutInsets, LayoutJustify, LayoutLength, LayoutOverflow,
    MAX_PAINT_DIMENSION, MAX_PAINT_GRADIENT_STOPS, NativeTextPolicy, ResolvedStyleLength,
    StackingMetadata, StyleCascadeProvenance, StyleCascadeResult, StyleCatalog, StyleComputedStyle,
    StyleLength, StylePropertyId, StyleResolutionContext, StyleResolutionTarget, StyleValue,
};

use super::{
    validation::{
        align_text, apply_style_value, justify_text, retained_border_width, retained_color,
        retained_extra_value, retained_length, retained_text, validate_insets, validate_length,
        validate_stacking,
    },
    values::{CellFallback, StylePaint},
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
        style.validate()?;
        Ok(style)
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
}
