use super::model::contains_rect;
use crate::style_ir::{
    OpacityIntent, StyleBorder, StyleGradient, StyleGradientStop, StyleIR, StyleLayout, StylePaint,
    StyleShadow,
};
use crate::{
    EngineError, FramePipelineError, LayoutAxis, LayoutInsets, LayoutLength, LayoutOverflow,
    NativeTextPolicy, PaintColor, PaintPoint, PaintRect, StackingMetadata,
};
use sytui_protocol::PropertyValue;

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
pub(super) const STYLE_OPACITY: &str = "opacity";
pub(super) const STYLE_SHADOW: &str = "shadow";
pub(super) const STYLE_GRADIENT: &str = "gradient";
pub(super) const STYLE_TEXT_POLICY: &str = "textPolicy";

pub(super) fn computed_style(
    node: &crate::node::RetainedNode,
    placement: &crate::LayoutPlacement,
) -> Result<StyleIR, FramePipelineError> {
    let layout = StyleLayout::try_new(
        style_axis(node, STYLE_DIRECTION)?,
        style_length(node, STYLE_WIDTH)?,
        style_length(node, STYLE_HEIGHT)?,
        style_u32(node, STYLE_GAP)?,
        LayoutInsets {
            top: style_padding_edge(node, STYLE_PADDING_TOP_CLASS, STYLE_PADDING_TOP)?,
            right: style_padding_edge(node, STYLE_PADDING_RIGHT_CLASS, STYLE_PADDING_RIGHT)?,
            bottom: style_padding_edge(node, STYLE_PADDING_BOTTOM_CLASS, STYLE_PADDING_BOTTOM)?,
            left: style_padding_edge(node, STYLE_PADDING_LEFT_CLASS, STYLE_PADDING_LEFT)?,
        },
    )
    .map_err(style_error)?;
    let background = style_color(node, "background")?;
    let foreground = style_color(node, "foreground")?;
    let border_widths = LayoutInsets {
        top: style_border_edge(node, STYLE_BORDER_TOP_WIDTH_CLASS, STYLE_BORDER_TOP_WIDTH)?,
        right: style_border_edge(node, STYLE_BORDER_RIGHT_WIDTH_CLASS, STYLE_BORDER_RIGHT_WIDTH)?,
        bottom: style_border_edge(
            node,
            STYLE_BORDER_BOTTOM_WIDTH_CLASS,
            STYLE_BORDER_BOTTOM_WIDTH,
        )?,
        left: style_border_edge(node, STYLE_BORDER_LEFT_WIDTH_CLASS, STYLE_BORDER_LEFT_WIDTH)?,
    };
    let border =
        StyleBorder::try_new(border_widths, style_color(node, "border")?).map_err(style_error)?;
    let gradient = style_gradient(node, placement)?;
    let shadow = style_shadow(node)?;
    let opacity = match node.styles.get(STYLE_OPACITY) {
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
    };
    let paint = StylePaint::try_new(
        foreground,
        background,
        border,
        style_u32(node, STYLE_RADIUS)?,
        gradient,
        shadow,
        opacity,
    )
    .map_err(style_error)?;
    let overflow = match node.styles.get(STYLE_OVERFLOW) {
        Some(PropertyValue::Text(value)) => match value.as_str() {
            "clip" => LayoutOverflow::Clip,
            "hidden" => LayoutOverflow::Hidden,
            "scroll" => LayoutOverflow::Scroll,
            "visible" => LayoutOverflow::Visible,
            _ => return Err(invalid_style(STYLE_OVERFLOW, "clip, hidden, scroll, or visible")),
        },
        None => LayoutOverflow::Visible,
        Some(_) => return Err(invalid_style(STYLE_OVERFLOW, "clip, hidden, scroll, or visible")),
    };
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

#[expect(
    clippy::needless_pass_by_value,
    reason = "Style construction errors are consumed by Result::map_err."
)]
fn style_error(error: crate::style_ir::StyleError) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(error.message()))
}

fn invalid_style(key: &str, expected: &str) -> FramePipelineError {
    FramePipelineError::Engine(EngineError::invalid_input(format!(
        "style {key} must be {expected}"
    )))
}

pub(super) fn style_clip(
    style: &StyleIR,
    bounds: PaintRect,
    clip: PaintRect,
) -> Result<Option<PaintRect>, FramePipelineError> {
    let output_bounds = if let Some(shadow) = style.paint().shadow() {
        crate::raster_shadow::shadow_effect_bounds(
            bounds,
            shadow.offset(),
            shadow.blur_radius(),
            shadow.spread(),
        )
        .map_err(|error| {
            FramePipelineError::Engine(EngineError::invalid_input(error.to_string()))
        })?
    } else {
        bounds
    };
    if contains_rect(clip, output_bounds) { Ok(None) } else { Ok(Some(clip)) }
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
    key: &str,
) -> Result<LayoutLength, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(LayoutLength::auto()),
        Some(PropertyValue::Integer(value)) => u32::try_from(*value)
            .map(LayoutLength::fixed)
            .map_err(|_| invalid_style(key, "a non-negative integer or a length token")),
        Some(PropertyValue::Text(value)) => {
            let value = value.as_str();
            if value == "auto" {
                return Ok(LayoutLength::auto());
            }
            let (kind, raw) = value
                .split_once(':')
                .ok_or_else(|| invalid_style(key, "auto or kind:value length"))?;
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
    class_key: &str,
    native_key: &str,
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
        Some(_) => Err(invalid_style(class_key, "a non-negative integer")),
    }
}

fn style_border_edge(
    node: &crate::node::RetainedNode,
    class_key: &str,
    native_key: &str,
) -> Result<u32, FramePipelineError> {
    let value = node
        .inline_styles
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
        .or_else(|| node.styles.get(STYLE_BORDER_WIDTH_CLASS));
    match value {
        None if node.styles.contains_key("border") => Ok(1),
        None => Ok(0),
        Some(PropertyValue::Integer(value)) => {
            u32::try_from(*value).map_err(|_| invalid_style(class_key, "a non-negative integer"))
        }
        Some(_) => Err(invalid_style(class_key, "a non-negative integer")),
    }
}

fn style_color(
    node: &crate::node::RetainedNode,
    key: &str,
) -> Result<PaintColor, FramePipelineError> {
    match node.styles.get(key) {
        None => Ok(PaintColor::default()),
        Some(PropertyValue::Text(value)) => {
            parse_color(value.as_str()).ok_or_else(|| invalid_style(key, "a supported color token"))
        }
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
        let (red, green, blue) = ansi256_rgb(index);
        return Some(PaintColor::rgb(red, green, blue));
    }
    if let Some(name) = value.strip_prefix("ansi16:").or_else(|| value.strip_prefix("ansi16-")) {
        return parse_color(name);
    }
    let color = match value.as_str() {
        "default" | "inherit" | "transparent" => return Some(PaintColor::default()),
        "black" => (0, 0, 0),
        "red" => (205, 49, 49),
        "green" => (13, 188, 121),
        "yellow" => (229, 229, 16),
        "blue" => (36, 114, 200),
        "magenta" | "purple" => (188, 63, 188),
        "cyan" => (17, 168, 205),
        "white" => (229, 229, 229),
        "bright-black" | "gray" | "grey" => (102, 102, 102),
        "bright-red" => (241, 76, 76),
        "bright-green" => (35, 209, 139),
        "bright-yellow" => (255, 255, 85),
        "bright-blue" => (59, 142, 234),
        "bright-magenta" => (214, 112, 214),
        "bright-cyan" => (41, 184, 219),
        "bright-white" => (255, 255, 255),
        _ => return parse_hex_color(&value),
    };
    Some(PaintColor::rgb(color.0, color.1, color.2))
}

fn ansi256_rgb(index: u8) -> (u8, u8, u8) {
    const ANSI16: [(u8, u8, u8); 16] = [
        (0, 0, 0),
        (205, 49, 49),
        (13, 188, 121),
        (229, 229, 16),
        (36, 114, 200),
        (188, 63, 188),
        (17, 168, 205),
        (229, 229, 229),
        (102, 102, 102),
        (241, 76, 76),
        (35, 209, 139),
        (255, 255, 85),
        (59, 142, 234),
        (214, 112, 214),
        (41, 184, 219),
        (255, 255, 255),
    ];
    if let Some(color) = ANSI16.get(usize::from(index)) {
        return *color;
    }
    if index >= 232 {
        let value = 8_u16.saturating_add(u16::from(index - 232).saturating_mul(10));
        let value = u8::try_from(value).unwrap_or(u8::MAX);
        return (value, value, value);
    }
    let value = index - 16;
    let red = value / 36;
    let green = (value % 36) / 6;
    let blue = value % 6;
    let channel = |channel: u8| if channel == 0 { 0 } else { 55 + channel * 40 };
    (channel(red), channel(green), channel(blue))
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
    placement: &crate::LayoutPlacement,
) -> Result<Option<StyleGradient>, FramePipelineError> {
    let value = match node.styles.get(STYLE_GRADIENT) {
        None => return Ok(None),
        Some(PropertyValue::Text(value)) => value,
        Some(_) => return Err(invalid_style(STYLE_GRADIENT, "position:color stops")),
    };
    let mut stops = Vec::new();
    for (index, token) in value.as_str().split(';').enumerate() {
        let (position, color) = token.split_once(':').ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!(
                "gradient stop {index} must use position:color"
            )))
        })?;
        let position = position.parse::<u16>().map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "gradient stop position must be an integer",
            ))
        })?;
        let color = parse_color(color).ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "gradient stop color is unsupported",
            ))
        })?;
        stops.push(StyleGradientStop::try_new(position, color).map_err(style_error)?);
    }
    if stops.is_empty() {
        return Err(invalid_style(STYLE_GRADIENT, "at least one position:color stop"));
    }
    let start = PaintPoint::new(placement.content_rect.x, placement.content_rect.y);
    let end = PaintPoint::new(
        placement
            .content_rect
            .x
            .saturating_add(i32::try_from(placement.content_rect.width).unwrap_or(i32::MAX)),
        placement
            .content_rect
            .y
            .saturating_add(i32::try_from(placement.content_rect.height).unwrap_or(i32::MAX)),
    );
    StyleGradient::try_new(start, end, stops).map(Some).map_err(style_error)
}

fn style_shadow(
    node: &crate::node::RetainedNode,
) -> Result<Option<StyleShadow>, FramePipelineError> {
    let value = match node.styles.get(STYLE_SHADOW) {
        None => return Ok(None),
        Some(PropertyValue::Text(value)) => value,
        Some(_) => return Err(invalid_style(STYLE_SHADOW, "x,y,blur,spread,color")),
    };
    let mut fields = value.as_str().split(',');
    let x = parse_i32(fields.next(), "shadow x")?;
    let y = parse_i32(fields.next(), "shadow y")?;
    let blur = parse_u32(fields.next(), "shadow blur")?;
    let spread = parse_u32(fields.next(), "shadow spread")?;
    let color = parse_color(
        fields.next().ok_or_else(|| invalid_style(STYLE_SHADOW, "x,y,blur,spread,color"))?,
    )
    .ok_or_else(|| {
        FramePipelineError::Engine(EngineError::invalid_input("shadow color is unsupported"))
    })?;
    if fields.next().is_some() {
        return Err(FramePipelineError::Engine(EngineError::invalid_input(
            "shadow has too many fields",
        )));
    }
    StyleShadow::try_new(PaintPoint::new(x, y), blur, spread, color).map(Some).map_err(style_error)
}

fn parse_i32(value: Option<&str>, label: &str) -> Result<i32, FramePipelineError> {
    value
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is missing")))
        })?
        .parse::<i32>()
        .map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is invalid")))
        })
}

fn parse_u32(value: Option<&str>, label: &str) -> Result<u32, FramePipelineError> {
    value
        .ok_or_else(|| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is missing")))
        })?
        .parse::<u32>()
        .map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(format!("{label} is invalid")))
        })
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
