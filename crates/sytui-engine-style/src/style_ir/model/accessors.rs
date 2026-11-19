//! Read accessors and retained-style lowering of `StyleIR`.

use super::{
    BTreeMap, CellFallback, LayoutAxis, LayoutOverflow, LoweredField, NativeTextPolicy,
    PropertyValue, StackingMetadata, StyleAssignmentCause, StyleCascadeProvenance, StyleCatalog,
    StyleError, StyleIR, StyleLayout, StyleLayoutResolution, StyleLength, StylePaint,
    StylePropertyId, StyleResolutionContext, StyleResolutionTarget, StyleValue, align_text,
    justify_text, retained_background_color, retained_border_width, retained_extra_value,
    retained_length, retained_text, validate_stacking,
};

impl StyleIR {
    /// Lower like [`Self::retained_styles`] while an optional recorder observes
    /// every actual insertion into the retained map.
    ///
    /// # Errors
    ///
    /// Returns [`StyleError`] when the input or the current state is rejected.
    pub fn retained_styles_observed<'value>(
        &self,
        catalog: &StyleCatalog,
        computed: impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
        mut properties: impl Clone + Iterator<Item = StylePropertyId>,
        color_depth: crate::StyleColorDepth,
        recorder: Option<&mut crate::style_assignment::StyleAssignmentRecorder>,
    ) -> Result<BTreeMap<String, PropertyValue>, StyleError> {
        let mut out = super::super::lowering::Lowering::new(recorder);
        let mut emphasis: Vec<(&'static str, StylePropertyId)> = Vec::new();
        let mut has_emphasis = false;
        for property in properties.clone() {
            let entry = catalog.get(property).ok_or_else(|| {
                StyleError::invalid(format!("style property {property} is not registered"))
            })?;
            let retained_name = Self::retained_property_name(entry.name()).ok_or_else(|| {
                StyleError::invalid(format!(
                    "style property {} has no retained host representation",
                    entry.name(),
                ))
            })?;
            if matches!(
                entry.name(),
                "font-weight"
                    | "font-style"
                    | "text-decoration"
                    | "text-intensity"
                    | "text-inverse"
            ) {
                let value = Self::computed_value(&computed, property, entry.name())?;
                has_emphasis = true;
                if entry.name() == "font-weight" {
                    out.insert(
                        retained_name,
                        retained_extra_value(entry.name(), value)?,
                        &super::super::lowering::computed(property),
                    );
                }
                if let Some(kind) = Self::emphasis_kind(entry.name(), value) {
                    emphasis.push((kind, property));
                }
                continue;
            }
            let Some(value) =
                self.retained_value(entry.name(), property, &computed, color_depth)?
            else {
                continue;
            };
            let attribution = out.attribute_main(entry.name(), property);
            out.insert(retained_name, value, &attribution);
        }
        if let Some(disabled) = catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, "disabled")
            && properties.clone().any(|property| property == disabled.id())
            && matches!(computed(disabled.id()), Some(StyleValue::Boolean(true)))
        {
            out.insert(
                "pointerEvents",
                PropertyValue::Text(retained_text("none")?),
                &super::super::lowering::computed(disabled.id()),
            );
        }
        Self::compose_stop_gradient(catalog, &computed, &properties, color_depth, &mut out)?;
        let has_border_width = properties.any(|property| {
            catalog.get(property).is_some_and(|entry| {
                matches!(
                    entry.name(),
                    "border-width"
                        | "border-top-width"
                        | "border-right-width"
                        | "border-bottom-width"
                        | "border-left-width"
                )
            })
        });
        if has_border_width {
            self.insert_explicit_border_widths(&mut out);
        }

        if has_emphasis {
            emphasis.sort_by_key(|(value, _)| match *value {
                "bold" => 0,
                "dim" => 1,
                "inverse" => 2,
                "italic" => 3,
                _ => 4,
            });
            let text = emphasis.iter().map(|(value, _)| *value).collect::<Vec<_>>().join(" ");
            let contributors = emphasis.iter().map(|(_, property)| *property).collect::<Vec<_>>();
            out.insert(
                "emphasis",
                PropertyValue::Text(retained_text(&text)?),
                &super::super::lowering::emphasis(contributors),
            );
        }
        Ok(out.into_styles())
    }

    fn unretained(name: &str) -> StyleError {
        StyleError::invalid(format!("style property {name} has no retained host representation"))
    }

    fn computed_value<'value>(
        computed: &impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
        property: StylePropertyId,
        name: &str,
    ) -> Result<&'value StyleValue, StyleError> {
        computed(property).ok_or_else(|| {
            StyleError::invalid(format!("style property {name} has no computed value"))
        })
    }

    fn emphasis_kind(name: &str, value: &StyleValue) -> Option<&'static str> {
        match (name, value) {
            // Cells have no weights between normal and bold:
            // semibold and heavier degrade to bold.
            ("font-weight", StyleValue::Integer(weight)) if *weight >= 600 => Some("bold"),
            ("text-intensity", StyleValue::Enum(value)) if value == "dim" => Some("dim"),
            ("text-inverse", StyleValue::Enum(value)) if value == "inverse" => Some("inverse"),
            ("font-style", StyleValue::Enum(value)) if value == "italic" => Some("italic"),
            ("text-decoration", StyleValue::Enum(value)) if value == "underline" => {
                Some("underline")
            }
            _ => None,
        }
    }

    fn insert_explicit_border_widths(&self, out: &mut super::super::lowering::Lowering<'_>) {
        out.insert(
            "borderWidthsExplicit",
            PropertyValue::Bool(true),
            &super::super::lowering::Attribution::unknown(),
        );
        let widths = self.paint().border().widths();
        for (name, value, field) in [
            ("borderTopWidth", widths.top, LoweredField::BorderTop),
            ("borderRightWidth", widths.right, LoweredField::BorderRight),
            ("borderBottomWidth", widths.bottom, LoweredField::BorderBottom),
            ("borderLeftWidth", widths.left, LoweredField::BorderLeft),
        ] {
            let attribution = out.attribute_field(field, StyleAssignmentCause::Computed);
            out.insert(name, PropertyValue::Integer(i64::from(value)), &attribution);
        }
    }

    /// Route one non-emphasis property to its retained value; `None` omits the key.
    fn retained_value<'value>(
        &self,
        name: &str,
        property: StylePropertyId,
        computed: &impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
        color_depth: crate::StyleColorDepth,
    ) -> Result<Option<PropertyValue>, StyleError> {
        match name {
            "direction" | "width" | "height" | "gap" | "padding" | "padding-top"
            | "padding-right" | "padding-bottom" | "padding-left" | "padding-inline"
            | "padding-block" | "justify-content" | "align-items" | "text-align" | "overflow" => {
                self.retained_layout_value(name, property, computed).map(Some)
            }
            "background-gradient"
            | "box-shadow"
            | "color"
            | "background-color"
            | "border-color"
            | "border-width"
            | "border-top-width"
            | "border-right-width"
            | "border-bottom-width"
            | "border-left-width"
            | "border-radius"
            | "opacity" => {
                self.retained_paint_value(name, property, computed, color_depth).map(Some)
            }
            "border-top-left-radius"
            | "border-top-right-radius"
            | "border-bottom-right-radius"
            | "border-bottom-left-radius"
            | "gradient-from-color"
            | "gradient-via-color"
            | "gradient-to-color"
            | "background-gradient-direction"
            | "background-gradient-shape"
            | "box-shadow-inset" => self.retained_override_value(name, property, computed),
            "flex-grow" | "flex-shrink" | "flex-basis" | "overflow-x" | "overflow-y"
            | "scrollbar-width" | "min-width" | "min-height" | "pointer-events"
            | "glyph-profile" | "font-family" | "font-size" | "text-overflow" | "disabled"
            | "focusable" => {
                retained_extra_value(name, Self::computed_value(computed, property, name)?)
                    .map(Some)
            }
            name => Err(Self::unretained(name)),
        }
    }

    fn retained_layout_value<'value>(
        &self,
        name: &str,
        property: StylePropertyId,
        computed: &impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
    ) -> Result<PropertyValue, StyleError> {
        Ok(match name {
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
            "padding" | "padding-top" | "padding-right" | "padding-bottom" | "padding-left"
            | "padding-inline" | "padding-block" => {
                retained_border_width(computed(property), name)?
            }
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
            name => return Err(Self::unretained(name)),
        })
    }

    fn retained_paint_value<'value>(
        &self,
        name: &str,
        property: StylePropertyId,
        computed: &impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
        color_depth: crate::StyleColorDepth,
    ) -> Result<PropertyValue, StyleError> {
        Ok(match name {
            "background-gradient" => PropertyValue::Gradient(
                super::super::rich::retained_gradient(self.paint.gradient.as_ref(), color_depth)?,
            ),
            "box-shadow" => PropertyValue::Shadow(super::super::rich::retained_shadow(
                self.paint.shadow,
                color_depth,
            )?),
            "color" => PropertyValue::Text(retained_background_color(
                self.paint.foreground,
                computed(property),
            )?),
            "background-color" => PropertyValue::Text(retained_background_color(
                self.paint.background,
                computed(property),
            )?),
            "border-color" => PropertyValue::Text(retained_background_color(
                self.paint.border.color,
                computed(property),
            )?),
            "border-width" => retained_border_width(computed(property), name)?,
            "border-top-width" => PropertyValue::Integer(i64::from(self.paint.border.widths.top)),
            "border-right-width" => {
                PropertyValue::Integer(i64::from(self.paint.border.widths.right))
            }
            "border-bottom-width" => {
                PropertyValue::Integer(i64::from(self.paint.border.widths.bottom))
            }
            "border-left-width" => PropertyValue::Integer(i64::from(self.paint.border.widths.left)),
            "border-radius" => PropertyValue::Integer(i64::from(self.paint.radius)),
            "opacity" => PropertyValue::Integer(i64::from(self.paint.opacity.value())),
            name => return Err(Self::unretained(name)),
        })
    }

    /// Properties that are omitted when they restate a default or are composed elsewhere.
    fn retained_override_value<'value>(
        &self,
        name: &str,
        property: StylePropertyId,
        computed: &impl Fn(StylePropertyId) -> Option<&'value StyleValue>,
    ) -> Result<Option<PropertyValue>, StyleError> {
        match name {
            "border-top-left-radius"
            | "border-top-right-radius"
            | "border-bottom-right-radius"
            | "border-bottom-left-radius" => {
                let value = Self::computed_value(computed, property, name)?;
                let corner = retained_extra_value(name, value)?;
                // A corner equal to the shared radius is not an override.
                if corner == PropertyValue::Integer(i64::from(self.paint.radius)) {
                    return Ok(None);
                }
                Ok(Some(corner))
            }
            // Stops are composed into one gradient once every property is seen.
            "gradient-from-color" | "gradient-via-color" | "gradient-to-color" => Ok(None),
            "background-gradient-direction" | "background-gradient-shape" | "box-shadow-inset" => {
                let value = Self::computed_value(computed, property, name)?;
                let value = retained_extra_value(name, value)?;
                // Only an inset shadow carries the flag, and only a radial
                // gradient carries its shape; linear is the absent default.
                if value == PropertyValue::Bool(false)
                    || (name == "background-gradient-shape"
                        && value == PropertyValue::Text(retained_text("linear")?))
                {
                    return Ok(None);
                }
                Ok(Some(value))
            }
            name => Err(Self::unretained(name)),
        }
    }

    /// Return layout references.
    #[must_use]
    pub const fn layout(&self) -> StyleLayout {
        self.layout
    }

    /// Return rich paint intent.
    #[must_use]
    pub const fn paint(&self) -> &StylePaint {
        &self.paint
    }

    /// Return overflow policy.
    #[must_use]
    pub const fn overflow(&self) -> LayoutOverflow {
        self.overflow
    }

    /// Return stacking metadata.
    #[must_use]
    pub const fn stacking(&self) -> StackingMetadata {
        self.stacking
    }

    /// Return native text policy.
    #[must_use]
    pub const fn text(&self) -> NativeTextPolicy {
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
    pub fn validate(&self) -> Result<(), StyleError> {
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
}
