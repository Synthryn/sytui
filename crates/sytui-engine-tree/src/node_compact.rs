//! Compact text styles lowered from the paint values retained on one host node.

use sytui_protocol::PropertyValue;

use crate::TextStyle;
use crate::node::{Backdrop, RetainedNode};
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
/// what lies behind the node: the nearest opaque background at or above it, else the background
/// the terminal reported. Where neither is known the color shows as authored.
pub(crate) fn compact_foreground_for_node(node: &RetainedNode) -> Option<CompactColor> {
    let value = node
        .resolved_foreground
        .as_deref()
        .or_else(|| node.styles.get("foreground").and_then(property_text))?;
    let Some((red, green, blue, alpha)) = truecolor_rgba(value) else {
        return compact_color(value);
    };
    let backdrop = match node.resolved_backdrop {
        Some(Backdrop::Fill(CompactColor::TrueColor { red, green, blue })) => {
            Some([red, green, blue])
        }
        Some(Backdrop::Fill(CompactColor::Ansi16(index) | CompactColor::Ansi256(index))) => {
            Some(crate::style_color::ansi256_rgb(index).into())
        }
        Some(Backdrop::Terminal(under)) => Some(under),
        Some(Backdrop::Fill(CompactColor::Default)) | None => None,
    };
    let [red, green, blue] =
        backdrop.map_or([red, green, blue], |under| mixed((red, green, blue, alpha), under));
    Some(CompactColor::TrueColor { red, green, blue })
}

/// `over` composited on the opaque color `under`.
fn mixed((red, green, blue, alpha): (u8, u8, u8, u8), under: [u8; 3]) -> [u8; 3] {
    let mix = |over: u8, under: u8| {
        let alpha = u16::from(alpha);
        let value = (u16::from(over) * alpha + u16::from(under) * (255 - alpha) + 127) / 255;
        u8::try_from(value).unwrap_or(u8::MAX)
    };
    [mix(red, under[0]), mix(green, under[1]), mix(blue, under[2])]
}

/// What lies behind the text of `node`, in a parent with `behind` behind its own.
pub(crate) fn backdrop_for_node(node: &RetainedNode, behind: Option<Backdrop>) -> Option<Backdrop> {
    let fill = compact_background_color_for_node(node);
    if let Some(color) = fill.filter(|color| *color != CompactColor::Default) {
        return Some(Backdrop::Fill(color));
    }
    let Some(Backdrop::Terminal(under)) = behind else { return behind };
    if matches!(node.styles.get("gradient"), Some(PropertyValue::Gradient(Some(_)))) {
        return None;
    }
    let Some(background) = node.styles.get("background").and_then(property_text) else {
        return behind;
    };
    match truecolor_rgba(background) {
        Some((_, _, _, 0)) => behind,
        // Only the compositor works out how a box with an opacity of its own fades its fill.
        _ if is_faded(node) => None,
        Some(color) => Some(Backdrop::Terminal(mixed(color, under))),
        None => behind,
    }
}

fn is_faded(node: &RetainedNode) -> bool {
    matches!(node.styles.get("opacity"), Some(PropertyValue::Integer(value)) if *value != i64::from(u8::MAX))
}

pub(crate) fn compact_background_color_for_node(node: &RetainedNode) -> Option<CompactColor> {
    if is_faded(node) {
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
