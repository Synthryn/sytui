//! Retained style keys and the validation of the values retained rendering reads.

use super::model::contains_rect;
use crate::SHADOW_KEYS;
use crate::StyleUnitAxis;
use crate::layout_mapping::PaintLengths;
use crate::style_color::{ansi256_rgb, filter_paint_color, filter_style_color};
use crate::style_css::{FilterFn, parse_chain};
use crate::{
    EngineError, FramePipelineError, GradientShape, LayoutAxis, LayoutInsets, LayoutLength,
    LayoutOverflow, NativeTextPolicy, PaintColor, PaintPoint, PaintRect, PaletteColor,
    StackingMetadata,
};
use crate::{GradientDirection, OpacityIntent, StyleBorder, StyleIR, StyleLayout, StylePaint};
use sytui_protocol::PropertyValue;

use crate::CSS_INHERIT_BACKGROUND;
use sytui_protocol::{StyleGradientStop, StyleGradientValue, StyleShadowValue};

pub(super) const STYLE_DIRECTION: &str = "direction";
pub(super) const STYLE_WIDTH: &str = "width";
pub(super) const STYLE_HEIGHT: &str = "height";
pub(super) const STYLE_GAP: &str = "gap";
pub(super) const STYLE_PADDING: &str = "padding";
pub(super) const STYLE_PADDING_TOP: &str = "paddingTop";
pub(super) const STYLE_PADDING_RIGHT: &str = "paddingRight";
pub(super) const STYLE_PADDING_BOTTOM: &str = "paddingBottom";
pub(super) const STYLE_PADDING_LEFT: &str = "paddingLeft";
pub(super) const STYLE_PADDING_TOP_CLASS: &str = "padding-top";
pub(super) const STYLE_PADDING_RIGHT_CLASS: &str = "padding-right";
pub(super) const STYLE_PADDING_BOTTOM_CLASS: &str = "padding-bottom";
pub(super) const STYLE_PADDING_LEFT_CLASS: &str = "padding-left";
pub(super) const STYLE_BORDER_WIDTH: &str = "borderWidth";
pub(super) const STYLE_BORDER_TOP_WIDTH: &str = "borderTopWidth";
pub(super) const STYLE_BORDER_RIGHT_WIDTH: &str = "borderRightWidth";
pub(super) const STYLE_BORDER_BOTTOM_WIDTH: &str = "borderBottomWidth";
pub(super) const STYLE_BORDER_LEFT_WIDTH: &str = "borderLeftWidth";
pub(super) const STYLE_BORDER_WIDTH_CLASS: &str = "border-width";
pub(super) const STYLE_BORDER_TOP_WIDTH_CLASS: &str = "border-top-width";
pub(super) const STYLE_BORDER_RIGHT_WIDTH_CLASS: &str = "border-right-width";
pub(super) const STYLE_BORDER_BOTTOM_WIDTH_CLASS: &str = "border-bottom-width";
pub(super) const STYLE_BORDER_LEFT_WIDTH_CLASS: &str = "border-left-width";
pub(super) const STYLE_OVERFLOW: &str = "overflow";
pub(super) const STYLE_RADIUS: &str = "radius";
/// Per-corner radius keys, clockwise from the top-left.
pub(super) const STYLE_CORNER_RADII: [&str; 4] =
    ["radiusTopLeft", "radiusTopRight", "radiusBottomRight", "radiusBottomLeft"];
pub(super) const STYLE_OPACITY: &str = "opacity";
pub(super) const STYLE_SHADOW: &str = "shadow";
pub(super) const STYLE_GRADIENT: &str = "gradient";
pub(super) const STYLE_GRADIENT_DIRECTION: &str = "gradientDirection";
pub(super) const STYLE_SHADOW_INSET: &str = "shadowInset";
pub(super) const STYLE_GRADIENT_SHAPE: &str = "gradientShape";
pub(super) const STYLE_TEXT_POLICY: &str = "textPolicy";

/// The radii retained as a percentage of the box, as fractions of it, clockwise from the
/// top-left; a corner's own radius overrides the box's.
pub(super) fn corner_fractions(node: &crate::node::RetainedNode) -> [Option<f64>; 4] {
    STYLE_CORNER_RADII.map(|key| {
        match node.styles.get(key).or_else(|| node.styles.get(STYLE_RADIUS)) {
            Some(PropertyValue::Text(value)) => {
                let percent: f64 = value.as_str().strip_suffix('%')?.parse().ok()?;
                Some(percent.clamp(0.0, 100_000.0) / 100.0)
            }
            _ => None,
        }
    })
}

/// A radius in logical pixels; zero for a percentage, which the lowering resolves on the box.
fn style_radius(node: &crate::node::RetainedNode, key: &str) -> Result<u32, FramePipelineError> {
    match node.styles.get(key) {
        Some(PropertyValue::Text(value)) if value.as_str().ends_with('%') => Ok(0),
        _ => style_u32(node, key),
    }
}

fn style_corner_radii(
    node: &crate::node::RetainedNode,
) -> Result<[Option<u32>; 4], FramePipelineError> {
    let mut radii = [None; 4];
    for (radius, key) in radii.iter_mut().zip(STYLE_CORNER_RADII) {
        if node.styles.contains_key(key) {
            *radius = Some(style_radius(node, key)?);
        }
    }
    Ok(radii)
}

/// Whether CSS `visibility` resolves to `hidden` for the node: the property inherits, so the
/// nearest ancestor-or-self that authors it decides. A hidden box keeps its layout but paints
/// nothing; a descendant may reveal itself with `visibility: visible`.
pub(super) fn is_hidden(nodes: &crate::tree::NodeMap, node: &crate::node::RetainedNode) -> bool {
    let mut current = node;
    // The chain cannot be longer than the tree; the bound only stops a corrupt cycle.
    for _ in 0..=nodes.len() {
        if let Some(PropertyValue::Text(value)) = current.styles.get("visibility") {
            return value.as_str() == "hidden";
        }
        let Some(parent) = current.parent.and_then(|id| nodes.get(&id)) else {
            return false;
        };
        current = parent;
    }
    false
}

/// Whether the node asks for its parent's computed background.
pub(super) fn inherits_background(node: &crate::node::RetainedNode) -> bool {
    matches!(
        node.styles.get("background"),
        Some(PropertyValue::Text(value)) if value.as_str() == CSS_INHERIT_BACKGROUND
    )
}

/// Resolve CSS `background-color: inherit` against the retained parent chain.
///
/// The nearest ancestor that is not itself inheriting supplies its computed
/// background. An ancestor with no color or `transparent`, or no ancestor at all
/// (the root), yields CSS's initial `transparent`:
/// a nonopaque background that lets the underlay show through. A terminal
/// `default` background is an explicit opaque fill and is inherited as such.
pub(super) fn inherited_background(
    nodes: &crate::tree::NodeMap,
    node: &crate::node::RetainedNode,
) -> PaintColor {
    let mut current = node;
    // The chain cannot be longer than the tree; the bound only stops a corrupt cycle.
    for _ in 0..=nodes.len() {
        let Some(parent) = current.parent.and_then(|id| nodes.get(&id)) else {
            return PaintColor::default();
        };
        match parent.styles.get("background") {
            Some(PropertyValue::Text(value)) if value.as_str() == CSS_INHERIT_BACKGROUND => {
                current = parent;
            }
            Some(PropertyValue::Text(value)) => {
                return parse_color(value.as_str()).unwrap_or_default();
            }
            _ => return PaintColor::default(),
        }
    }
    PaintColor::default()
}

/// CSS `border-color` is `currentcolor` until set: the (inherited) text color, painted once a
/// border style is authored. A bare width keeps its inset but declares no line. With no text
/// color anywhere the line takes the terminal's own foreground, as the text does.
fn border_color(
    node: &crate::node::RetainedNode,
    foreground: PaintColor,
    undeclared_foreground: PaintColor,
) -> Result<PaintColor, FramePipelineError> {
    if node.styles.contains_key("border") {
        return style_color(node, "border");
    }
    if !node.styles.contains_key("border-style") {
        return Ok(PaintColor::default());
    }
    let undeclared = foreground.palette == Some(crate::PaletteColor::Default)
        || (node.resolved_foreground.is_none() && !node.styles.contains_key("foreground"));
    Ok(if undeclared { undeclared_foreground } else { foreground })
}

pub(super) fn computed_style(
    node: &crate::node::RetainedNode,
    placement: &crate::LayoutPlacement,
    implicit_border_width: u32,
    inherited_background: PaintColor,
    undeclared_foreground: PaintColor,
    lengths: &PaintLengths,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
) -> Result<StyleIR, FramePipelineError> {
    let padding = |class_key, native_key, axis| {
        style_padding_edge(node, lengths, class_key, native_key, axis)
    };
    let layout = StyleLayout::try_new(
        style_axis(node, STYLE_DIRECTION)?,
        style_length(node, lengths, STYLE_WIDTH, StyleUnitAxis::Width)?,
        style_length(node, lengths, STYLE_HEIGHT, StyleUnitAxis::Height)?,
        style_u32(node, STYLE_GAP)?,
        LayoutInsets {
            top: padding(STYLE_PADDING_TOP_CLASS, STYLE_PADDING_TOP, StyleUnitAxis::Height)?,
            right: padding(STYLE_PADDING_RIGHT_CLASS, STYLE_PADDING_RIGHT, StyleUnitAxis::Width)?,
            bottom: padding(
                STYLE_PADDING_BOTTOM_CLASS,
                STYLE_PADDING_BOTTOM,
                StyleUnitAxis::Height,
            )?,
            left: padding(STYLE_PADDING_LEFT_CLASS, STYLE_PADDING_LEFT, StyleUnitAxis::Width)?,
        },
    )
    .map_err(style_error)?;
    let chain = node.resolved_filter.as_deref().map_or_default(parse_chain);
    let background = filter_paint_color(
        if inherits_background(node) {
            inherited_background
        } else {
            style_color(node, "background")?
        },
        &chain,
    );
    let foreground = match node.resolved_foreground.as_deref() {
        Some(value) => parse_color(value).unwrap_or_default(),
        None => style_color(node, "foreground")?,
    };
    // A bare border color on a rounded box is the one-pixel ring the graphics
    // route rasterizes. Cells draw it as one rounded line in each side's
    // padding cell, so the line never covers content; a side without padding
    // (and every side of a square box, whose edge is sub-cell) draws nothing.
    let rounded = style_radius(node, STYLE_RADIUS)? > 0
        || style_corner_radii(node)?.iter().flatten().any(|radius| *radius > 0)
        || corner_fractions(node).iter().flatten().any(|fraction| *fraction > 0.0);
    let padding = layout.padding();
    let bare = |padding: u32| implicit_border_width.max(u32::from(rounded && padding > 0));
    let border_widths = style_border_widths(
        node,
        lengths,
        LayoutInsets {
            top: bare(padding.top),
            right: bare(padding.right),
            bottom: bare(padding.bottom),
            left: bare(padding.left),
        },
    )?;
    let border_color =
        filter_paint_color(border_color(node, foreground, undeclared_foreground)?, &chain);
    let foreground = filter_paint_color(foreground, &chain);
    let border = StyleBorder::try_new(border_widths, border_color).map_err(style_error)?;
    let gradient = style_gradient(node, rich_budget, &chain)?;
    let shadow = style_shadow(node, &chain)?;
    let opacity = style_opacity(node)?;
    let direction = style_gradient_direction(node)?;
    let paint = StylePaint::try_new(
        foreground,
        background,
        border,
        style_radius(node, STYLE_RADIUS)?,
        gradient,
        shadow,
        opacity,
    )
    .map_err(style_error)?
    .with_corner_radii(style_corner_radii(node)?)
    .map_err(style_error)?
    .with_gradient_direction(direction)
    .with_gradient_shape(style_gradient_shape(node, direction)?)
    .with_shadow_inset(match node.styles.get(STYLE_SHADOW_INSET) {
        None => false,
        Some(PropertyValue::Bool(value)) => *value,
        Some(_) => return Err(invalid_style(STYLE_SHADOW_INSET, "true or false")),
    });
    let overflow = style_overflow(node)?;
    StyleIR::try_new(
        layout,
        paint,
        overflow,
        StackingMetadata::new(
            placement.z_index,
            u64::try_from(placement.source_order).unwrap_or(u64::MAX),
            false,
        ),
        style_text_policy(node)?,
    )
    .map_err(style_error)
}

fn style_opacity(node: &crate::node::RetainedNode) -> Result<OpacityIntent, FramePipelineError> {
    Ok(match node.styles.get(STYLE_OPACITY) {
        None => OpacityIntent::default(),
        Some(PropertyValue::Integer(value)) => {
            let value = u8::try_from(*value).map_err(|_| {
                FramePipelineError::Engine(EngineError::invalid_input(
                    "style opacity must be an integer from 0 through 255",
                ))
            })?;
            OpacityIntent::alpha(value)
        }
        Some(_) => {
            return Err(FramePipelineError::Engine(EngineError::invalid_input(
                "style opacity must be an integer from 0 through 255",
            )));
        }
    })
}

fn style_gradient_shape(
    node: &crate::node::RetainedNode,
    direction: Option<GradientDirection>,
) -> Result<GradientShape, FramePipelineError> {
    Ok(match node.styles.get(STYLE_GRADIENT_SHAPE) {
        None => GradientShape::Line,
        Some(PropertyValue::Text(value)) if value.as_str() == "linear" => GradientShape::Line,
        Some(PropertyValue::Text(value)) if value.as_str() == "radial" => GradientShape::Radial,
        // The conic `from` angle rides in the direction.
        Some(PropertyValue::Text(value)) if value.as_str() == "conic" => GradientShape::Conic {
            from: match direction {
                Some(GradientDirection::Angle(degrees)) => degrees % 360,
                _ => 0,
            },
        },
        Some(_) => return Err(invalid_style(STYLE_GRADIENT_SHAPE, "linear, radial or conic")),
    })
}

fn style_overflow(node: &crate::node::RetainedNode) -> Result<LayoutOverflow, FramePipelineError> {
    Ok(match node.styles.get(STYLE_OVERFLOW) {
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "clip" => LayoutOverflow::Clip,
            "hidden" => LayoutOverflow::Hidden,
            "scroll" => LayoutOverflow::Scroll,
            "visible" => LayoutOverflow::Visible,
            _ => return Err(invalid_style(STYLE_OVERFLOW, "clip, hidden, scroll, or visible")),
        },
        None => LayoutOverflow::Visible,
        Some(_) => return Err(invalid_style(STYLE_OVERFLOW, "clip, hidden, scroll, or visible")),
    })
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Style construction errors are consumed by Result::map_err."
)]
fn style_error(error: crate::StyleError) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(error.message()))
}

fn invalid_style(key: &str, expected: &str) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(format!(
        "style {key} must be {expected}"
    )))
}

/// The clip to paint a node under: none when the body, its shadow and any outline (which paints
/// beyond the border box) all fit inside the inherited clip.
pub(super) fn style_clip(
    style: &StyleIR,
    bounds: PaintRect,
    clip: PaintRect,
    scale: super::model::LengthScale,
    has_outline: bool,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let output_bounds = if let Some(shadow) = style.paint().shadow() {
        crate::shadow_effect_bounds(
            bounds,
            PaintPoint::new(scale.signed_px(shadow.offset_x()), scale.signed_px(shadow.offset_y())),
            scale.blur_px(shadow.blur_radius()),
            scale.signed_px(shadow.spread()),
        )?
    } else {
        bounds
    };
    // Both the body and its shadow must fit for the inherited clip to be dropped;
    // an inward shadow can fit while the body does not.
    if !has_outline && contains_rect(clip, bounds) && contains_rect(clip, output_bounds) {
        Ok(None)
    } else {
        Ok(Some(clip))
    }
}

/// The authored colour of one border side; `None` when the side takes the box's border colour.
pub(super) fn side_color(node: &crate::node::RetainedNode, key: &str) -> Option<PaintColor> {
    node.styles.contains_key(key).then(|| style_color(node, key).unwrap_or_default())
}

/// The authored `outline-color`; one that cannot be parsed paints nothing, as for borders.
pub(super) fn outline_color(node: &crate::node::RetainedNode) -> PaintColor {
    style_color(node, "outline-color").unwrap_or_default()
}

fn style_axis(
    node: &crate::node::RetainedNode,
    key: &str,
) -> Result<LayoutAxis, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(LayoutAxis::Row),
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "column" => Ok(LayoutAxis::Column),
            "row" => Ok(LayoutAxis::Row),
            _ => Err(invalid_style(key, "row or column")),
        },
        Some(_) => Err(invalid_style(key, "row or column")),
    }
}

fn style_length(
    node: &crate::node::RetainedNode,
    lengths: &PaintLengths,
    key: &str,
    axis: StyleUnitAxis,
) -> Result<LayoutLength, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(LayoutLength::auto()),
        Some(PropertyValue::Integer(value)) => u32::try_from(*value)
            .map(LayoutLength::fixed)
            .map_err(|_| invalid_style(key, "a non-negative integer or a length token")),
        Some(property @ PropertyValue::Text(text)) => {
            let value = text.as_str();
            if value == "auto" {
                return Ok(LayoutLength::auto());
            }
            // Anything but the keyword tokens is a lowered length or a contextual token, which
            // layout resolves; paint asks the same resolver.
            let Some((kind @ ("cells" | "percent" | "fraction"), raw)) = value.split_once(':')
            else {
                return lengths.length(property, key, axis).map_err(|error| length_error(&error));
            };
            let value =
                raw.parse::<u32>().map_err(|_| invalid_style(key, "auto or kind:value length"))?;
            match kind {
                "cells" => Ok(LayoutLength::fixed(value)),
                "percent" => Ok(LayoutLength::percent(value)),
                "fraction" => Ok(LayoutLength::flex(value, 1)),
                _ => Err(invalid_style(key, "auto or kind:value length")),
            }
        }
        Some(_) => Err(invalid_style(key, "a non-negative integer or a length token")),
    }
}

fn style_u32(node: &crate::node::RetainedNode, key: &str) -> Result<u32, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(0),
        Some(PropertyValue::Integer(value)) => {
            u32::try_from(*value).map_err(|_| invalid_style(key, "a non-negative integer"))
        }
        Some(_) => Err(invalid_style(key, "a non-negative integer")),
    }
}

fn style_padding_edge(
    node: &crate::node::RetainedNode,
    lengths: &PaintLengths,
    class_key: &str,
    native_key: &str,
    axis: StyleUnitAxis,
) -> Result<u32, FramePipelineError> {
    let value = node
        .inline_styles
        .get(native_key)
        .or_else(|| node.inline_styles.get(class_key))
        .or_else(|| node.inline_styles.get(STYLE_PADDING))
        .or_else(|| node.class_styles.get(class_key))
        .or_else(|| node.class_styles.get(native_key))
        .or_else(|| node.class_styles.get(STYLE_PADDING))
        .or_else(|| node.styles.get(native_key))
        .or_else(|| node.styles.get(class_key))
        .or_else(|| node.styles.get(STYLE_PADDING));
    match value {
        None => Ok(0),
        Some(PropertyValue::Integer(value)) => {
            u32::try_from(*value).map_err(|_| invalid_style(class_key, "a non-negative integer"))
        }
        Some(property @ PropertyValue::Text(_)) => {
            lengths.cells(property, class_key, axis).map_err(|error| length_error(&error))
        }
        Some(_) => Err(invalid_style(class_key, "a non-negative integer or a length")),
    }
}

fn length_error(error: &crate::layout_mapping::LayoutMappingError) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
}

pub(crate) fn style_border_widths(
    node: &crate::node::RetainedNode,
    lengths: &PaintLengths,
    implicit: LayoutInsets,
) -> Result<LayoutInsets, FramePipelineError> {
    // A bare border color gives every side the implicit width, but once a class utility
    // authors one side's width the others are `0`: `border-t` draws the top edge only.
    // A native `borderTopWidth` beside a bare color keeps the other sides at the implicit width.
    let sided = [
        STYLE_BORDER_TOP_WIDTH_CLASS,
        STYLE_BORDER_RIGHT_WIDTH_CLASS,
        STYLE_BORDER_BOTTOM_WIDTH_CLASS,
        STYLE_BORDER_LEFT_WIDTH_CLASS,
    ]
    .iter()
    .any(|key| {
        node.inline_styles.contains_key(*key)
            || node.class_styles.contains_key(*key)
            || node.styles.contains_key(*key)
    });
    let edge = |class_key, native_key, implicit: u32, axis| {
        style_border_edge(node, lengths, class_key, native_key, implicit * u32::from(!sided), axis)
    };
    Ok(LayoutInsets {
        top: edge(
            STYLE_BORDER_TOP_WIDTH_CLASS,
            STYLE_BORDER_TOP_WIDTH,
            implicit.top,
            StyleUnitAxis::Height,
        )?,
        right: edge(
            STYLE_BORDER_RIGHT_WIDTH_CLASS,
            STYLE_BORDER_RIGHT_WIDTH,
            implicit.right,
            StyleUnitAxis::Width,
        )?,
        bottom: edge(
            STYLE_BORDER_BOTTOM_WIDTH_CLASS,
            STYLE_BORDER_BOTTOM_WIDTH,
            implicit.bottom,
            StyleUnitAxis::Height,
        )?,
        left: edge(
            STYLE_BORDER_LEFT_WIDTH_CLASS,
            STYLE_BORDER_LEFT_WIDTH,
            implicit.left,
            StyleUnitAxis::Width,
        )?,
    })
}

/// The authored width of one side, falling back to the all-sides width.
fn border_width_value<'node>(
    node: &'node crate::node::RetainedNode,
    class_key: &str,
    native_key: &str,
) -> Option<&'node PropertyValue> {
    node.inline_styles
        .get(native_key)
        .or_else(|| node.inline_styles.get(class_key))
        .or_else(|| node.inline_styles.get(STYLE_BORDER_WIDTH))
        .or_else(|| node.inline_styles.get(STYLE_BORDER_WIDTH_CLASS))
        .or_else(|| node.class_styles.get(class_key))
        .or_else(|| node.class_styles.get(native_key))
        .or_else(|| node.class_styles.get(STYLE_BORDER_WIDTH))
        .or_else(|| node.class_styles.get(STYLE_BORDER_WIDTH_CLASS))
        .or_else(|| node.styles.get(native_key))
        .or_else(|| node.styles.get(class_key))
        .or_else(|| node.styles.get(STYLE_BORDER_WIDTH))
        .or_else(|| node.styles.get(STYLE_BORDER_WIDTH_CLASS))
}

fn style_border_edge(
    node: &crate::node::RetainedNode,
    lengths: &PaintLengths,
    class_key: &str,
    native_key: &str,
    implicit_width: u32,
    axis: StyleUnitAxis,
) -> Result<u32, FramePipelineError> {
    match border_width_value(node, class_key, native_key) {
        None if node.styles.contains_key("border") => Ok(implicit_width),
        None => Ok(0),
        Some(PropertyValue::Integer(value)) => {
            u32::try_from(*value).map_err(|_| invalid_style(class_key, "a non-negative integer"))
        }
        Some(property @ PropertyValue::Text(_)) => {
            lengths.border_width(property, class_key, axis).map_err(|error| length_error(&error))
        }
        Some(_) => Err(invalid_style(class_key, "a non-negative integer or a length")),
    }
}

fn style_color(
    node: &crate::node::RetainedNode,
    key: &str,
) -> Result<PaintColor, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(PaintColor::default()),
        // Cells skip a color they cannot parse; graphics must not be stricter
        // than the fallback they replace, so the paint stays transparent.
        Some(PropertyValue::Text(value)) => Ok(parse_color(value.as_str()).unwrap_or_default()),
        Some(_) => Err(invalid_style(key, "a supported color token")),
    }
}

fn parse_color(value: &str) -> Option<PaintColor> {
    let value = value.trim().to_ascii_lowercase();
    if let Some(hex) = value
        .strip_prefix("truecolor:")
        .or_else(|| value.strip_prefix("truecolor-"))
        .or_else(|| value.strip_prefix("rgb:"))
        .or_else(|| value.strip_prefix("rgb-"))
    {
        return parse_hex_color(hex);
    }
    if let Some(index) = value
        .strip_prefix("ansi256:")
        .or_else(|| value.strip_prefix("ansi256-"))
        .and_then(|value| value.parse::<u8>().ok())
    {
        return Some(palette_color(PaletteColor::Ansi256(index), index));
    }
    if let Some(name) = value.strip_prefix("ansi16:").or_else(|| value.strip_prefix("ansi16-")) {
        return parse_color(name);
    }
    let index = match value.as_str() {
        "default" => return Some(PaintColor::terminal_default()),
        "inherit" | "transparent" => return Some(PaintColor::default()),
        "black" => 0,
        "red" => 1,
        "green" => 2,
        "yellow" => 3,
        "blue" => 4,
        "magenta" | "purple" => 5,
        "cyan" => 6,
        "white" => 7,
        "bright-black" | "gray" | "grey" => 8,
        "bright-red" => 9,
        "bright-green" => 10,
        "bright-yellow" => 11,
        "bright-blue" => 12,
        "bright-magenta" => 13,
        "bright-cyan" => 14,
        "bright-white" => 15,
        _ => return parse_hex_color(&value),
    };
    Some(palette_color(PaletteColor::Ansi16(index), index))
}

/// The RGB of a palette entry, tagged with the entry it came from.
fn palette_color(palette: PaletteColor, index: u8) -> PaintColor {
    let (red, green, blue) = ansi256_rgb(index);
    PaintColor::rgb(red, green, blue).with_palette(palette)
}

fn parse_hex_color(value: &str) -> Option<PaintColor> {
    let value = value.strip_prefix('#').unwrap_or(value);
    let (rgb, alpha) = match value.len() {
        6 => (value, u8::MAX),
        8 => (&value[..6], u8::from_str_radix(&value[6..], 16).ok()?),
        _ => return None,
    };
    Some(PaintColor::rgba(
        u8::from_str_radix(&rgb[..2], 16).ok()?,
        u8::from_str_radix(&rgb[2..4], 16).ok()?,
        u8::from_str_radix(&rgb[4..6], 16).ok()?,
        alpha,
    ))
}

fn style_gradient(
    node: &crate::node::RetainedNode,
    rich_budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    chain: &[FilterFn],
) -> Result<Option<StyleGradientValue>, FramePipelineError> {
    let value = match node.styles.get(STYLE_GRADIENT) {
        None | Some(PropertyValue::Gradient(None)) => return Ok(None),
        Some(PropertyValue::Gradient(Some(value))) => value,
        Some(_) => return Err(invalid_style(STYLE_GRADIENT, "a typed gradient")),
    };
    let bytes = value
        .stops()
        .len()
        .checked_mul(core::mem::size_of::<sytui_protocol::StyleGradientStop>())
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "rich style conversion size overflowed",
            ))
        })?;
    crate::reserve_rich(rich_budget, bytes).map_err(FramePipelineError::Engine)?;
    if chain.is_empty() {
        return Ok(Some(value.clone()));
    }
    let stops = value
        .stops()
        .iter()
        .map(|stop| {
            StyleGradientStop::new(stop.position(), filter_style_color(stop.color(), chain))
        })
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| invalid_style(STYLE_GRADIENT, "a typed gradient"))?;
    StyleGradientValue::new(stops)
        .map(Some)
        .map_err(|_| invalid_style(STYLE_GRADIENT, "a typed gradient"))
}

fn style_shadow(
    node: &crate::node::RetainedNode,
    chain: &[FilterFn],
) -> Result<Option<StyleShadowValue>, FramePipelineError> {
    let value = match node.styles.get(STYLE_SHADOW) {
        None | Some(PropertyValue::Shadow(None)) => return Ok(None),
        Some(PropertyValue::Shadow(Some(value))) => value,
        Some(_) => return Err(invalid_style(STYLE_SHADOW, "a typed shadow")),
    };
    if chain.is_empty() {
        return Ok(Some(*value));
    }
    StyleShadowValue::new(
        value.offset_x(),
        value.offset_y(),
        value.blur_radius(),
        value.spread(),
        filter_style_color(value.color(), chain),
    )
    .map(Some)
    .map_err(|_| invalid_style(STYLE_SHADOW, "a typed shadow"))
}

/// The shadow layers after the first (which the style IR holds), top layer first, with the
/// node's `filter` applied to their colours.
pub(super) fn extra_shadows(node: &crate::node::RetainedNode) -> Vec<(StyleShadowValue, bool)> {
    let chain = node.resolved_filter.as_deref().map_or_default(parse_chain);
    SHADOW_KEYS[1..]
        .iter()
        .map_while(|(key, inset)| {
            let Some(PropertyValue::Shadow(Some(value))) = node.styles.get(*key) else {
                return None;
            };
            let shadow = StyleShadowValue::new(
                value.offset_x(),
                value.offset_y(),
                value.blur_radius(),
                value.spread(),
                filter_style_color(value.color(), &chain),
            )
            .ok()?;
            Some((shadow, matches!(node.styles.get(*inset), Some(PropertyValue::Bool(true)))))
        })
        .collect()
}

fn style_text_policy(
    node: &crate::node::RetainedNode,
) -> Result<NativeTextPolicy, FramePipelineError> {
    match node.styles.get(STYLE_TEXT_POLICY) {
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "required" => Ok(NativeTextPolicy::Required),
            "allowed" => Ok(NativeTextPolicy::Allowed),
            "preferred" => Ok(NativeTextPolicy::Preferred),
            _ => Err(invalid_style(STYLE_TEXT_POLICY, "required, preferred, or allowed")),
        },
        None => Ok(NativeTextPolicy::Preferred),
        Some(_) => Err(invalid_style(STYLE_TEXT_POLICY, "required, preferred, or allowed")),
    }
}

fn style_gradient_direction(
    node: &crate::node::RetainedNode,
) -> Result<Option<GradientDirection>, FramePipelineError> {
    match node.styles.get(STYLE_GRADIENT_DIRECTION) {
        None => Ok(None),
        Some(PropertyValue::Text(value)) => {
            GradientDirection::parse(value.as_str()).map(Some).ok_or_else(|| {
                invalid_style(STYLE_GRADIENT_DIRECTION, "`to <side>`, `to <corner>`, or `<n>deg`")
            })
        }
        Some(_) => {
            Err(invalid_style(STYLE_GRADIENT_DIRECTION, "`to <side>`, `to <corner>`, or `<n>deg`"))
        }
    }
}

/// Endpoints of a CSS linear gradient line through the center of `bounds`,
/// long enough that the 0% and 100% lines touch the box's far corners.
pub(super) fn gradient_line(
    bounds: PaintRect,
    direction: GradientDirection,
) -> (PaintPoint, PaintPoint) {
    let width = f64::from(bounds.width);
    let height = f64::from(bounds.height);
    let (dx, dy) = direction.unit_vector(width, height);
    // `sin`/`cos` leave ~1e-16 where an axis-aligned line has exactly zero; rounding the
    // endpoints of a line through a half-cell centre would then split them by one cell.
    let (dx, dy) = (snap_zero(dx), snap_zero(dy));
    let half = f64::midpoint(width * dx.abs(), height * dy.abs());
    let center_x = f64::from(bounds.x) + width / 2.0;
    let center_y = f64::from(bounds.y) + height / 2.0;
    #[expect(
        clippy::cast_possible_truncation,
        reason = "device coordinates are bounded by the admitted paint rectangle"
    )]
    let point = |sign: f64| {
        PaintPoint::new(
            (center_x + sign * dx * half).round() as i32,
            (center_y + sign * dy * half).round() as i32,
        )
    };
    (point(-1.0), point(1.0))
}

fn snap_zero(value: f64) -> f64 {
    if value.abs() < 1e-9 { 0.0 } else { value }
}

pub(super) fn end_point(
    bounds: PaintRect,
    axis: &str,
    label: &str,
) -> Result<PaintPoint, FramePipelineError> {
    let width = i32::try_from(bounds.width).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{label} {axis} width exceeds the admitted coordinate range"
        )))
    })?;
    let height = i32::try_from(bounds.height).map_err(|_| {
        FramePipelineError::Engine(EngineError::invalid_input(format!(
            "{label} {axis} height exceeds the admitted coordinate range"
        )))
    })?;
    let x =
        bounds.x.checked_add(width).and_then(|value| value.checked_sub(1)).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "{label} {axis} width exceeds the admitted coordinate range"
            )))
        })?;
    let y =
        bounds.y.checked_add(height).and_then(|value| value.checked_sub(1)).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "{label} {axis} height exceeds the admitted coordinate range"
            )))
        })?;
    Ok(PaintPoint::new(x, y))
}
