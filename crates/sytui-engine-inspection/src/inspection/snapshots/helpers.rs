//! Shared projections that turn style values, paint nodes and resources into inspection codes.

use super::{
    CompiledStyleValue, LayoutLength, MAX_STYLE_INSPECTION_CONTEXTS, PaintContextInspection,
    PaintNode, PaintNodeKind, PaintOrder, PaintPromotionFallbackInspection,
    PaintPromotionInspection, PaintRect, PaintResourceKind, PaintResourceRef,
    PaintTextSourceCategory, RasterPromotionFallback, RasterPromotionPlan, StyleCatalogEntry,
    StyleDegradationInspection, StyleLengthInspection, StylePropertyInspection, StyleValue,
    StyleValueInspection, StyleWinnerInspection,
};

pub(in crate::inspection) fn property_inspection(
    entry: &StyleCatalogEntry,
    value: &StyleValue,
    winner: StyleWinnerInspection,
) -> StylePropertyInspection {
    StylePropertyInspection {
        property: entry.id(),
        name: entry.name().to_owned(),
        family: entry.family(),
        value: inspect_static_value(value),
        winner,
        degradation: StyleDegradationInspection::from_entry(entry),
    }
}

pub(in crate::inspection) fn property_inspection_named(
    entry: &StyleCatalogEntry,
    value: &StyleValue,
    winner: StyleWinnerInspection,
    name: String,
) -> StylePropertyInspection {
    StylePropertyInspection {
        property: entry.id(),
        name,
        family: entry.family(),
        value: inspect_static_value(value),
        winner,
        degradation: StyleDegradationInspection::from_entry(entry),
    }
}

pub(in crate::inspection) fn property_inspection_typed(
    entry: &StyleCatalogEntry,
    value: &CompiledStyleValue,
    winner: StyleWinnerInspection,
) -> StylePropertyInspection {
    StylePropertyInspection {
        property: entry.id(),
        name: entry.name().to_owned(),
        family: entry.family(),
        value: inspect_compiled_value(value),
        winner,
        degradation: StyleDegradationInspection::from_entry(entry),
    }
}

pub(in crate::inspection) fn inspect_static_value(value: &StyleValue) -> StyleValueInspection {
    match value {
        StyleValue::Boolean(value) => StyleValueInspection::Boolean(*value),
        StyleValue::Integer(value) => StyleValueInspection::Integer(*value),
        StyleValue::FixedPoint { raw, scale } => {
            StyleValueInspection::FixedPoint { raw: *raw, scale: *scale }
        }
        StyleValue::Fraction { numerator, denominator } => {
            StyleValueInspection::Fraction { numerator: *numerator, denominator: *denominator }
        }
        StyleValue::Length(value) => StyleValueInspection::Length(inspect_layout_length(*value)),
        StyleValue::Color(value) => StyleValueInspection::Color { alpha: value.alpha },
        StyleValue::SemanticColor(value) => StyleValueInspection::SemanticColor {
            token: matches!(value, crate::StyleSemanticColor::Token(_)),
        },
        StyleValue::Gradient(value) => StyleValueInspection::Gradient {
            stops: value.as_ref().map_or(0, |value| value.stops().len()),
        },
        StyleValue::Shadow(value) => StyleValueInspection::Shadow { present: value.is_some() },
        StyleValue::Text(value) => StyleValueInspection::Text { bytes: value.len() },
        StyleValue::Bytes(value) => StyleValueInspection::Bytes { bytes: value.len() },
        StyleValue::Enum(_) => StyleValueInspection::Enum,
    }
}

pub(in crate::inspection) fn inspect_compiled_value(
    value: &CompiledStyleValue,
) -> StyleValueInspection {
    match value {
        CompiledStyleValue::Static(value) => inspect_static_value(value),
        CompiledStyleValue::Length(value) => StyleValueInspection::Length(match value {
            crate::StyleLength::Layout(length) => inspect_layout_length(*length),
            crate::StyleLength::PixelLogical(value) => StyleLengthInspection::PixelLogical(*value),
            crate::StyleLength::Viewport { axis, basis_points } => {
                StyleLengthInspection::Viewport { axis: *axis, basis_points: *basis_points }
            }
            crate::StyleLength::Container { axis, basis_points } => {
                StyleLengthInspection::Container { axis: *axis, basis_points: *basis_points }
            }
            crate::StyleLength::MinMax { .. } => StyleLengthInspection::MinMax,
        }),
        CompiledStyleValue::Slot(slot) => StyleValueInspection::Slot {
            property: slot.property(),
            index: slot.index(),
            kind: slot.kind(),
        },
    }
}

pub(in crate::inspection) fn inspect_layout_length(value: LayoutLength) -> StyleLengthInspection {
    match value {
        LayoutLength::Fixed(value) => StyleLengthInspection::Fixed(value),
        LayoutLength::Percent(value) => StyleLengthInspection::Percent(value),
        LayoutLength::Auto => StyleLengthInspection::Auto,
        LayoutLength::Flex { grow, shrink } => StyleLengthInspection::Flex { grow, shrink },
    }
}

pub(in crate::inspection) fn canonical_variant_code(prefix: &str) -> &'static str {
    crate::STYLE_VARIANT_INVENTORY
        .iter()
        .find(|contract| contract.prefix() == prefix)
        .map_or("unknown", |value| value.prefix())
}

pub(in crate::inspection) fn resource_for_node(node: &PaintNode) -> Option<PaintResourceRef> {
    match node {
        PaintNode::NativeTextAnchor(value) => Some(value.resource),
        PaintNode::CellSurface(value) => Some(value.resource),
        PaintNode::Image(value) => Some(value.resource),
        PaintNode::Custom(_)
        | PaintNode::Path(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Transform(_)
        | PaintNode::OpacityGroup(_) => None,
    }
}

pub(in crate::inspection) fn text_source_category(
    source: &crate::NativeTextSource,
) -> PaintTextSourceCategory {
    if !source.semantic().is_empty() {
        PaintTextSourceCategory::Semantic
    } else if !source.display_text().is_empty() {
        PaintTextSourceCategory::DisplayOnly
    } else {
        PaintTextSourceCategory::Missing
    }
}

pub(in crate::inspection) fn union_region_bounds(regions: &[PaintRect]) -> Option<PaintRect> {
    let mut bounds: Option<PaintRect> = None;
    for region in regions {
        let right = i64::from(region.x).checked_add(i64::from(region.width))?;
        let bottom = i64::from(region.y).checked_add(i64::from(region.height))?;
        bounds = Some(match bounds {
            None => *region,
            Some(previous) => {
                let previous_right =
                    i64::from(previous.x).checked_add(i64::from(previous.width))?;
                let previous_bottom =
                    i64::from(previous.y).checked_add(i64::from(previous.height))?;
                let x = i64::from(previous.x).min(i64::from(region.x));
                let y = i64::from(previous.y).min(i64::from(region.y));
                let right = previous_right.max(right);
                let bottom = previous_bottom.max(bottom);
                PaintRect::new(
                    i32::try_from(x).ok()?,
                    i32::try_from(y).ok()?,
                    u32::try_from(right - x).ok()?,
                    u32::try_from(bottom - y).ok()?,
                )
            }
        });
    }
    bounds
}

pub(in crate::inspection) const fn paint_node_kind_code(kind: PaintNodeKind) -> &'static str {
    match kind {
        PaintNodeKind::Path => "path",
        PaintNodeKind::Custom => "custom",
        PaintNodeKind::NativeTextAnchor => "native-text",
        PaintNodeKind::CellSurface => "cell-surface",
        PaintNodeKind::Rect => "rect",
        PaintNodeKind::RoundedRect => "rounded-rect",
        PaintNodeKind::Gradient => "gradient",
        PaintNodeKind::Shadow => "shadow",
        PaintNodeKind::Image => "image",
        PaintNodeKind::Clip => "clip",
        PaintNodeKind::ClipChain => "clip-chain",
        PaintNodeKind::Transform => "transform",
        PaintNodeKind::OpacityGroup => "opacity-group",
    }
}

pub(in crate::inspection) const fn paint_resource_kind_code(
    kind: PaintResourceKind,
) -> &'static str {
    match kind {
        PaintResourceKind::Any => "any",
        PaintResourceKind::NativeText => "native-text",
        PaintResourceKind::CellSurface => "cell-surface",
        PaintResourceKind::Image => "image",
    }
}

pub(in crate::inspection) const fn paint_context_kind_code(
    kind: crate::PaintStackingContextKind,
) -> &'static str {
    match kind {
        crate::PaintStackingContextKind::Root => "root",
        crate::PaintStackingContextKind::Explicit => "explicit",
        crate::PaintStackingContextKind::Opacity => "opacity",
        crate::PaintStackingContextKind::Transform => "transform",
        crate::PaintStackingContextKind::Clip => "clip",
        crate::PaintStackingContextKind::ClipChain => "clip-chain",
    }
}

pub(in crate::inspection) fn promotion_inspections(
    plan: &RasterPromotionPlan,
) -> Vec<PaintPromotionInspection> {
    let mut output = Vec::new();
    for context in plan.promotions() {
        for text in context.texts() {
            output.push(PaintPromotionInspection {
                source_order: text.source_order(),
                context: Some(context.context().get()),
                bounds: text.bounds(),
                policy: text.policy(),
                reasons: context.reasons().reason_codes().collect(),
                source: text_source_category(text.source()),
            });
        }
    }
    output.sort_by_key(|item| item.source_order);
    output
}

pub(in crate::inspection) fn promotion_fallback_inspections(
    plan: &RasterPromotionPlan,
) -> Vec<PaintPromotionFallbackInspection> {
    let mut output = plan
        .fallbacks()
        .iter()
        .map(|fallback: &RasterPromotionFallback| PaintPromotionFallbackInspection {
            source_order: fallback.source_order(),
            context: fallback.context().get(),
            reason: fallback.reason(),
            source: fallback
                .source()
                .map_or(PaintTextSourceCategory::Missing, text_source_category),
        })
        .collect::<Vec<_>>();
    output.sort_by_key(|item| (item.source_order, item.context, item.reason));
    output
}

pub(in crate::inspection) fn inspect_order_contexts(
    order: &PaintOrder<'_>,
    truncated: &mut bool,
) -> Vec<PaintContextInspection> {
    let mut contexts = Vec::new();
    for context in order.contexts() {
        if contexts.len() >= MAX_STYLE_INSPECTION_CONTEXTS {
            *truncated = true;
            break;
        }
        contexts.push(PaintContextInspection {
            id: context.id().get(),
            parent: context.parent().map(crate::PaintContextId::get),
            kind: context.kind(),
            depth: context.depth(),
            z_index: context.z_index(),
            order: context.order(),
            source_order: context.source_order(),
            opacity: context.opacity(),
            isolated: context.is_isolated(),
            requires_group: context.requires_group(),
            item_count: context.items().len(),
        });
    }
    contexts
}
