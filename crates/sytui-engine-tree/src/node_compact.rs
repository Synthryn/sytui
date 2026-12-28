//! Compact text styles lowered from the paint values retained on one host node.

use sytui_protocol::PropertyValue;

use crate::TextStyle;
use crate::node::RetainedNode;
use crate::{CompactColor, compact_color, compact_style_from_parts, property_text, truecolor_rgba};

/// Encode the bounded paint/emphasis values retained on one host node.
pub(crate) fn compact_style_for_node(node: &RetainedNode) -> TextStyle {
    let style = compact_style_from_parts(
        node.resolved_emphasis.as_deref(),
        filter_compact(compact_foreground_for_node(node).unwrap_or(CompactColor::Default), node),
        filter_compact(
            compact_background_color_for_node(node).unwrap_or(CompactColor::Default),
            node,
        ),
    )
    .with_link(node.resolved_link);
    if node.resolved_text_scale { crate::with_text_scale2(style) } else { style }
}

/// A compact colour after the node's `filter` chain (the terminal default has no RGB).
fn filter_compact(color: CompactColor, node: &RetainedNode) -> CompactColor {
    let Some(chain) = node.resolved_filter.as_deref().map(crate::style_css::parse_chain) else {
        return color;
    };
    let (red, green, blue) = match color {
        CompactColor::Default => return color,
        CompactColor::TrueColor { red, green, blue } => (red, green, blue),
        CompactColor::Ansi16(index) | CompactColor::Ansi256(index) => {
            crate::style_color::ansi256_rgb(index)
        }
    };
    let [red, green, blue, _] = crate::style_css::apply_chain(&chain, [red, green, blue, 255]);
    CompactColor::TrueColor { red, green, blue }
}

/// The foreground a text node draws with. A translucent `truecolor:rrggbbaa` composites over
/// the nearest opaque background at or above the node; with none, what lies behind is unknown
/// here (the cell compositor owns that), so the color shows as authored.
pub(crate) fn compact_foreground_for_node(node: &RetainedNode) -> Option<CompactColor> {
    let value = node
        .resolved_foreground
        .as_deref()
        .or_else(|| node.styles.get("foreground").and_then(property_text))?;
    let Some((red, green, blue, alpha)) = truecolor_rgba(value) else {
        return compact_color(value);
    };
    let backdrop = match node.resolved_backdrop {
        Some(CompactColor::TrueColor { red, green, blue }) => Some((red, green, blue)),
        Some(CompactColor::Ansi16(index) | CompactColor::Ansi256(index)) => {
            Some(crate::style_color::ansi256_rgb(index))
        }
        Some(CompactColor::Default) | None => None,
    };
    Some(match (alpha, backdrop) {
        (u8::MAX, _) | (_, None) => CompactColor::TrueColor { red, green, blue },
        (alpha, Some(under)) => {
            let mix = |over: u8, under: u8| {
                let alpha = u16::from(alpha);
                let value =
                    (u16::from(over) * alpha + u16::from(under) * (255 - alpha) + 127) / 255;
                u8::try_from(value).unwrap_or(u8::MAX)
            };
            CompactColor::TrueColor {
                red: mix(red, under.0),
                green: mix(green, under.1),
                blue: mix(blue, under.2),
            }
        }
    })
}

pub(crate) fn compact_background_color_for_node(node: &RetainedNode) -> Option<CompactColor> {
    if matches!(node.styles.get("opacity"), Some(PropertyValue::Integer(value)) if *value != i64::from(u8::MAX))
    {
        return None;
    }
    let value = node.styles.get("background").and_then(property_text)?;
    // A translucent fill is composited by the paint pass against what lies behind it; the
    // text cells keep that composite instead of an opaque stand-in.
    if truecolor_rgba(value).is_some_and(|(_, _, _, alpha)| alpha != u8::MAX) {
        return None;
    }
    compact_color(value)
}
