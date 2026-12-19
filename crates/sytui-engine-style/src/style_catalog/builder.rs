//! Builder that assembles the canonical catalog entries with their policies.

use super::{
    STYLE_CATALOG_ID_NAME_LOCK, STYLE_CORE_NAMESPACE, StyleCapabilityRequirement,
    StyleCatalogAccess, StyleCatalogDependency, StyleCatalogEntry, StyleCatalogValuePolicy,
    StyleContextGeneration, StyleFallbackCategory, StyleInheritance, StyleInvalidation,
    StylePaintCellOutcome, StylePaintDegradation, StylePaintReasonCode, StylePaintRichOutcome,
    StylePropertyFamily, StylePropertyId, StyleRegistryEntry, StyleRegistryError, StyleSupport,
    StyleValue, StyleValueType,
};

pub(super) struct CatalogBuilder {
    entries: Vec<StyleCatalogEntry>,
    error: Option<StyleRegistryError>,
}

impl CatalogBuilder {
    pub(super) fn new() -> Self {
        Self { entries: Vec::new(), error: None }
    }

    pub(super) fn record(&mut self, error: StyleRegistryError) {
        if self.error.is_none() {
            self.error = Some(error);
        }
    }

    pub(super) fn finish(self) -> Result<Vec<StyleCatalogEntry>, StyleRegistryError> {
        match self.error {
            Some(error) => Err(error),
            None => Ok(self.entries),
        }
    }
}

const STYLE_IR_LOWERED_PROPERTIES: &[&str] = &[
    "direction",
    "width",
    "height",
    "gap",
    "padding",
    "justify-content",
    "align-items",
    "text-align",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "padding-inline",
    "padding-block",
    "overflow",
    "color",
    "background-color",
    "background-gradient",
    "box-shadow",
    "border-color",
    "border-width",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-radius",
    "opacity",
    "z-index",
];

pub(crate) fn style_ir_lowers_property(name: &str) -> bool {
    STYLE_IR_LOWERED_PROPERTIES.contains(&name)
}

#[expect(
    clippy::too_many_arguments,
    reason = "One catalog row carries its complete typed contract."
)]
pub(super) fn push_entry(
    builder: &mut CatalogBuilder,
    name: &str,
    family: StylePropertyFamily,
    invalidation: StyleInvalidation,
    value_type: StyleValueType,
    initial_value: StyleValue,
    inheritance: StyleInheritance,
    fallback: StyleFallbackCategory,
    support: StyleSupport,
) {
    if builder.error.is_some() {
        return;
    }
    let Some((id, _)) =
        STYLE_CATALOG_ID_NAME_LOCK.iter().find(|(_, locked_name)| *locked_name == name)
    else {
        builder.record(StyleRegistryError::new_for_catalog(
            "canonical style catalog property is missing from its ID lock",
        ));
        return;
    };
    let property_id = match StylePropertyId::new(*id) {
        Ok(property_id) => property_id,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    let metadata = match StyleRegistryEntry::new(
        property_id,
        STYLE_CORE_NAMESPACE,
        name,
        value_type,
        initial_value,
        inheritance,
        fallback,
    ) {
        Ok(metadata) => metadata,
        Err(error) => {
            builder.record(error);
            return;
        }
    };
    builder.entries.push(StyleCatalogEntry::new(metadata, family, invalidation, support));
}

pub(super) fn value_policy_for(name: &str) -> StyleCatalogValuePolicy {
    if name == "aspect-ratio" {
        return StyleCatalogValuePolicy::PositiveFraction;
    }
    if matches!(
        name,
        "grid-template-columns" | "grid-template-rows" | "grid-auto-columns" | "grid-auto-rows"
    ) {
        return StyleCatalogValuePolicy::GridTrackList;
    }
    if (name.starts_with("border-") || name == "outline-width") && name.ends_with("-width") {
        return StyleCatalogValuePolicy::FixedLength;
    }
    if matches!(
        name,
        "margin"
            | "margin-top"
            | "margin-right"
            | "margin-bottom"
            | "margin-left"
            | "margin-inline"
            | "margin-block"
            | "padding"
            | "padding-top"
            | "padding-right"
            | "padding-bottom"
            | "padding-left"
            | "padding-inline"
            | "padding-block"
            | "gap"
            | "row-gap"
            | "column-gap"
    ) {
        return StyleCatalogValuePolicy::FixedPercentLength;
    }
    if matches!(
        name,
        "inset" | "inset-inline" | "inset-block" | "top" | "right" | "bottom" | "left"
    ) {
        return StyleCatalogValuePolicy::PositionLength;
    }
    if name == "background-gradient" {
        return StyleCatalogValuePolicy::Gradient;
    }
    if name == "box-shadow" {
        return StyleCatalogValuePolicy::Shadow;
    }
    if name == "transform" {
        return StyleCatalogValuePolicy::Transform;
    }
    if name == "transition-property" {
        return StyleCatalogValuePolicy::TransitionProperty;
    }
    if name == "animation-name" {
        return StyleCatalogValuePolicy::AnimationName;
    }
    StyleCatalogValuePolicy::Registry
}

pub(super) fn utility_matches_pattern(pattern: &str, utility: &str) -> bool {
    let Some(open) = pattern.find('<') else { return false };
    let Some(close) = pattern[open..].find('>').map(|offset| open + offset) else {
        return false;
    };
    let prefix = &pattern[..open];
    let suffix = &pattern[close + 1..];
    let Some(value) = utility.strip_prefix(prefix).and_then(|value| value.strip_suffix(suffix))
    else {
        return false;
    };
    if value.is_empty() {
        return false;
    }
    match &pattern[open + 1..close] {
        "length" | "cells" | "milliseconds" | "percent" => {
            value.bytes().all(|byte| byte.is_ascii_digit())
        }
        "color" => !value.bytes().all(|byte| byte.is_ascii_digit()),
        "name" | "key" | "condition" | "property" | "value" => {
            value.bytes().all(|byte| byte.is_ascii_alphanumeric() || b"-_[]()=#.%,".contains(&byte))
        }
        _ => false,
    }
}

pub(super) fn access_for(name: &str) -> StyleCatalogAccess {
    if matches!(
        name,
        "hover"
            | "focus"
            | "focus-visible"
            | "focus-within"
            | "active"
            | "selected"
            | "checked"
            | "expanded"
            | "data-state"
            | "viewport-width"
            | "viewport-height"
            | "viewport-min-width"
            | "viewport-max-width"
            | "viewport-min-height"
            | "viewport-max-height"
            | "container-width"
            | "container-height"
            | "container-min-width"
            | "container-max-width"
            | "container-min-height"
            | "container-max-height"
            | "color-depth"
            | "mouse"
            | "graphics"
            | "pixel-geometry"
            | "synchronized-output"
            | "render-tier"
            | "route"
            | "remote"
            | "multiplexer"
            | "bandwidth"
            | "passthrough"
            | "reduced-motion"
    ) {
        StyleCatalogAccess::ContextOnly
    } else {
        StyleCatalogAccess::Authorable
    }
}

pub(super) fn dependency_for(name: &str) -> StyleCatalogDependency {
    match name {
        "hover" | "focus" | "focus-visible" | "focus-within" | "active" | "selected"
        | "checked" | "expanded" | "data-state" => StyleCatalogDependency::State,
        "viewport-width"
        | "viewport-height"
        | "viewport-min-width"
        | "viewport-max-width"
        | "viewport-min-height"
        | "viewport-max-height" => StyleCatalogDependency::Viewport,
        "container-width"
        | "container-height"
        | "container-min-width"
        | "container-max-width"
        | "container-min-height"
        | "container-max-height" => StyleCatalogDependency::Container,
        "color-depth"
        | "mouse"
        | "graphics"
        | "pixel-geometry"
        | "synchronized-output"
        | "render-tier" => StyleCatalogDependency::Capability,
        "route" | "remote" | "multiplexer" | "bandwidth" | "passthrough" => {
            StyleCatalogDependency::Route
        }
        "reduced-motion" => StyleCatalogDependency::ReducedMotion,
        _ => StyleCatalogDependency::None,
    }
}

pub(super) fn generation_for(dependency: StyleCatalogDependency) -> StyleContextGeneration {
    match dependency {
        StyleCatalogDependency::None => StyleContextGeneration::Static,
        StyleCatalogDependency::State => StyleContextGeneration::Frame,
        StyleCatalogDependency::Viewport => StyleContextGeneration::Viewport,
        StyleCatalogDependency::Container => StyleContextGeneration::Container,
        StyleCatalogDependency::Capability | StyleCatalogDependency::ReducedMotion => {
            StyleContextGeneration::CapabilityProfile
        }
        StyleCatalogDependency::Route => StyleContextGeneration::RouteSession,
    }
}

pub(super) fn capability_for(name: &str) -> StyleCapabilityRequirement {
    match name {
        "color" | "background-color" | "border-color" | "outline-color" | "caret-color"
        | "cursor-color" => StyleCapabilityRequirement::TrueColor,
        "hover" => StyleCapabilityRequirement::Mouse,
        "opacity"
        | "background-gradient"
        | "background-gradient-direction"
        | "background-gradient-shape"
        | "gradient-from-color"
        | "gradient-via-color"
        | "gradient-to-color"
        | "box-shadow"
        | "box-shadow-inset" => StyleCapabilityRequirement::CompositedMedia,
        _ => StyleCapabilityRequirement::None,
    }
}

pub(super) fn paint_degradation_for(
    name: &str,
    support: &StyleSupport,
    fallback: StyleFallbackCategory,
    capability: StyleCapabilityRequirement,
) -> StylePaintDegradation {
    if matches!(support, StyleSupport::Unsupported(_)) || !retained_style_lowers_property(name) {
        return StylePaintDegradation::new(
            StylePaintRichOutcome::Unsupported,
            StylePaintCellOutcome::Unsupported,
            StyleCapabilityRequirement::None,
            unsupported_reason_code(name),
        );
    }

    let rich = match fallback {
        StyleFallbackCategory::Cell => StylePaintRichOutcome::Cell,
        StyleFallbackCategory::EnhancedCell => StylePaintRichOutcome::EnhancedCell,
        StyleFallbackCategory::Media => StylePaintRichOutcome::Media,
        StyleFallbackCategory::CompositedMedia => StylePaintRichOutcome::CompositedMedia,
        StyleFallbackCategory::Unsupported => StylePaintRichOutcome::Unsupported,
    };
    let cell = match (name, fallback) {
        (
            "background-gradient"
            | "background-gradient-direction"
            | "background-gradient-shape"
            | "gradient-from-color"
            | "gradient-via-color"
            | "gradient-to-color",
            _,
        ) => StylePaintCellOutcome::Approximation,
        (
            "box-shadow" | "box-shadow-inset",
            StyleFallbackCategory::EnhancedCell
            | StyleFallbackCategory::Cell
            | StyleFallbackCategory::CompositedMedia,
        ) => StylePaintCellOutcome::Approximation,
        (
            _,
            StyleFallbackCategory::Media
            | StyleFallbackCategory::CompositedMedia
            | StyleFallbackCategory::Unsupported,
        ) => StylePaintCellOutcome::Unsupported,
        (_, StyleFallbackCategory::Cell) => StylePaintCellOutcome::Direct,
        (_, StyleFallbackCategory::EnhancedCell) => StylePaintCellOutcome::Approximation,
    };
    StylePaintDegradation::new(rich, cell, capability, supported_reason_code(name, fallback))
}

pub(super) fn supported_reason_code(
    name: &str,
    fallback: StyleFallbackCategory,
) -> StylePaintReasonCode {
    match (name, fallback) {
        (
            "background-gradient"
            | "background-gradient-direction"
            | "background-gradient-shape"
            | "gradient-from-color"
            | "gradient-via-color"
            | "gradient-to-color",
            _,
        ) => StylePaintReasonCode::GradientCellBackground,
        ("box-shadow" | "box-shadow-inset", _) => StylePaintReasonCode::ShadowCellApproximation,
        (
            "border-radius"
            | "border-top-left-radius"
            | "border-top-right-radius"
            | "border-bottom-right-radius"
            | "border-bottom-left-radius",
            StyleFallbackCategory::EnhancedCell,
        ) => StylePaintReasonCode::RoundedCellApproximation,
        ("opacity", StyleFallbackCategory::EnhancedCell) => {
            StylePaintReasonCode::OpacityCellApproximation
        }
        ("opacity", StyleFallbackCategory::CompositedMedia) => {
            StylePaintReasonCode::OpacityCellUnsupported
        }
        (
            "font-weight" | "font-style" | "font-family" | "font-size" | "text-decoration",
            StyleFallbackCategory::EnhancedCell,
        ) => StylePaintReasonCode::TextCellApproximation,
        ("outline-width" | "outline-color", StyleFallbackCategory::EnhancedCell) => {
            StylePaintReasonCode::FocusRingCellApproximation
        }
        _ => StylePaintReasonCode::DirectCell,
    }
}

pub(super) fn unsupported_reason_code(name: &str) -> StylePaintReasonCode {
    match name {
        "background-gradient" => StylePaintReasonCode::GradientUnavailable,
        "box-shadow" => StylePaintReasonCode::ShadowUnavailable,
        "transform" => StylePaintReasonCode::TransformUnavailable,
        name if name.starts_with("transition-") || name.starts_with("animation-") => {
            StylePaintReasonCode::AnimationUnavailable
        }
        _ => StylePaintReasonCode::UnsupportedProperty,
    }
}

pub(super) fn degradation_reason_for(name: &str, fallback: StyleFallbackCategory) -> &'static str {
    let specific = match name {
        "background-gradient"
        | "background-gradient-direction"
        | "background-gradient-shape"
        | "gradient-from-color"
        | "gradient-via-color"
        | "gradient-to-color"
            if fallback != StyleFallbackCategory::Unsupported =>
        {
            Some("uses the owning solid background in cell output")
        }
        "background-gradient"
        | "background-gradient-direction"
        | "background-gradient-shape"
        | "gradient-from-color"
        | "gradient-via-color"
        | "gradient-to-color" => Some("samples or quantizes the gradient to cell colors"),
        "box-shadow" | "box-shadow-inset" if fallback != StyleFallbackCategory::Unsupported => {
            Some(
                "draws a ring (spread only) as a one-cell line frame, an offset shadow as a hard shadow, and drops blur in cell output; rich paint keeps the exact shadow",
            )
        }
        "box-shadow" | "box-shadow-inset" => {
            Some("uses a hard or stepped shadow and omits unsupported blur")
        }
        "opacity" => Some(
            "requires a PaintIR compositor; ANSI cells reject opacity below 100% because the terminal-owned default backdrop may be unknown",
        ),
        "transform" => Some("preserves the layout box and omits non-cell geometric transforms"),
        name if name == "outline-width" || name == "outline-color" => {
            Some("uses the terminal border and focus-ring glyph approximation")
        }
        name if name.starts_with("transition-") || name.starts_with("animation-") => {
            Some("renders a bounded state-change frame when continuous motion is unavailable")
        }
        _ => None,
    };
    if let Some(reason) = specific {
        return reason;
    }
    match fallback {
        StyleFallbackCategory::Cell => "represented directly by terminal cells",
        StyleFallbackCategory::EnhancedCell => {
            "uses the enhanced-cell approximation when available"
        }
        StyleFallbackCategory::Media => "uses a static media fallback when available",
        StyleFallbackCategory::CompositedMedia => {
            "uses the composited-media lowering when its capability predicate passes"
        }
        StyleFallbackCategory::Unsupported => "no lower-tier representation is available",
    }
}

pub(crate) fn retained_style_lowers_property(name: &str) -> bool {
    style_ir_lowers_property(name)
        || matches!(
            name,
            "flex-grow"
                | "flex-shrink"
                | "flex-basis"
                | "overflow-x"
                | "overflow-y"
                | "scrollbar-width"
                | "min-width"
                | "min-height"
                | "pointer-events"
                | "glyph-profile"
                | "font-weight"
                | "font-style"
                | "font-family"
                | "font-size"
                | "text-decoration"
                | "text-overflow"
                | "text-intensity"
                | "text-inverse"
                | "disabled"
                | "focusable"
                | "border-top-left-radius"
                | "border-top-right-radius"
                | "border-bottom-right-radius"
                | "border-bottom-left-radius"
                | "background-gradient-direction"
                | "background-gradient-shape"
                | "gradient-from-color"
                | "gradient-via-color"
                | "gradient-to-color"
                | "box-shadow-inset"
        )
}
