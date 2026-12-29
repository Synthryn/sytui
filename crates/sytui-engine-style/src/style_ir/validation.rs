//! Lowering of typed style values into `StyleIR` layout and paint fields.

use sytui_protocol::{BoundedText, MAX_TEXT_BYTES, PropertyValue};

use crate::TextAlign;
use crate::style_assignment::LoweredField;
use crate::{
    LayoutAlign, LayoutAxis, LayoutInsets, LayoutJustify, LayoutLength, LayoutOverflow, PaintColor,
    StackingMetadata, StyleCatalog, StyleLength, StylePropertyId, StyleSemanticColor, StyleValue,
};

use super::{
    model::{
        MAX_STYLE_DIMENSION, MAX_STYLE_FLEX_WEIGHT, MAX_STYLE_PERCENT_BASIS_POINTS,
        MAX_STYLE_Z_INDEX, StyleError, StyleIR,
    },
    values::{OpacityIntent, StyleBorder},
};

pub(super) fn validate_length(value: LayoutLength, label: &str) -> Result<(), StyleError> {
    match value {
        LayoutLength::Fixed(value) if value > MAX_STYLE_DIMENSION => {
            Err(StyleError::new(format!("{label} {value} exceeds maximum {MAX_STYLE_DIMENSION}")))
        }
        LayoutLength::Percent(value) if value > MAX_STYLE_PERCENT_BASIS_POINTS => {
            Err(StyleError::new(format!(
                "{label} percentage {value} exceeds maximum {MAX_STYLE_PERCENT_BASIS_POINTS}"
            )))
        }
        LayoutLength::Flex { grow, shrink }
            if grow > MAX_STYLE_FLEX_WEIGHT || shrink > MAX_STYLE_FLEX_WEIGHT =>
        {
            Err(StyleError::new(format!(
                "{label} flex weight exceeds maximum {MAX_STYLE_FLEX_WEIGHT}"
            )))
        }
        LayoutLength::Fixed(_)
        | LayoutLength::Percent(_)
        | LayoutLength::Auto
        | LayoutLength::Flex { .. } => Ok(()),
    }
}

pub(super) fn apply_style_value(
    style: &mut StyleIR,
    catalog: &StyleCatalog,
    property: StylePropertyId,
    value: &StyleValue,
) -> Result<(), StyleError> {
    apply_style_value_observed(style, catalog, property, value, None)
}

/// Apply one value, recording each lowered field it actually assigns.
///
/// Recording happens after the assignment succeeded and includes assignments
/// of an unchanged value. Skipped branches (unsupported property, a color
/// that is not a literal or indexed color) record nothing.
pub(super) fn apply_style_value_observed(
    style: &mut StyleIR,
    catalog: &StyleCatalog,
    property: StylePropertyId,
    value: &StyleValue,
    mut recorder: Option<&mut crate::style_assignment::StyleAssignmentRecorder>,
) -> Result<(), StyleError> {
    let entry = catalog
        .get(property)
        .ok_or_else(|| StyleError::new(format!("style property {property} is not registered")))?;
    entry.validate_value(value).map_err(|error| StyleError::new(error.to_string()))?;
    if !entry.is_supported() {
        return Ok(());
    }

    let name = entry.name();
    if !lower_layout_property(style, name, value)?
        && !lower_paint_property(style, name, value, property, recorder.as_deref_mut())?
    {
        return Err(StyleError::new(format!(
            "style property {name} has no executable StyleIR lowering"
        )));
    }
    if let Some(recorder) = recorder {
        for field in assigned_fields(name) {
            recorder.assign_field(*field, property);
        }
    }
    Ok(())
}

/// Lower a layout, text or stacking property. Returns whether `name` is one of them.
fn lower_layout_property(
    style: &mut StyleIR,
    name: &str,
    value: &StyleValue,
) -> Result<bool, StyleError> {
    match name {
        "direction" => {
            style.layout.direction = match enum_value(value, name)? {
                "row" => LayoutAxis::Row,
                "column" => LayoutAxis::Column,
                _ => return Err(StyleError::new("direction must be row or column")),
            };
        }
        "width" => {
            let length = style_length_value(value, name)?;
            style.layout.width = length.layout_length().unwrap_or(LayoutLength::Auto);
            style.typed_width = Some(length);
        }
        "height" => {
            let length = style_length_value(value, name)?;
            style.layout.height = length.layout_length().unwrap_or(LayoutLength::Auto);
            style.typed_height = Some(length);
        }
        "gap" => {
            style.layout.gap = fixed_length_value(value, name)?;
        }
        "padding" => {
            let padding = fixed_length_value(value, name)?;
            style.layout.padding =
                LayoutInsets { top: padding, right: padding, bottom: padding, left: padding };
        }
        "padding-top" => {
            style.layout.padding.top = fixed_length_value(value, name)?;
        }
        "padding-right" => {
            style.layout.padding.right = fixed_length_value(value, name)?;
        }
        "padding-bottom" => {
            style.layout.padding.bottom = fixed_length_value(value, name)?;
        }
        "padding-left" => {
            style.layout.padding.left = fixed_length_value(value, name)?;
        }
        "padding-inline" => {
            let padding = fixed_length_value(value, name)?;
            style.layout.padding.left = padding;
            style.layout.padding.right = padding;
        }
        "padding-block" => {
            let padding = fixed_length_value(value, name)?;
            style.layout.padding.top = padding;
            style.layout.padding.bottom = padding;
        }
        "justify-content" => {
            style.layout.justify = parse_justify_value(value, name)?;
        }
        "align-items" => {
            style.layout.align = parse_align_value(value, name)?;
        }
        "text-align" => {
            style.text_align = parse_text_align_value(value, name)?;
        }
        "overflow" => {
            style.overflow = match enum_value(value, name)? {
                "clip" => LayoutOverflow::Clip,
                "hidden" => LayoutOverflow::Hidden,
                "scroll" => LayoutOverflow::Scroll,
                "visible" => LayoutOverflow::Visible,
                _ => return Err(StyleError::new("overflow has an unknown value")),
            };
        }
        "z-index" => {
            let z_index = integer_i32_value(value, name)?;
            style.stacking.z_index = z_index;
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// Lower a paint property. Returns whether `name` is one of them.
fn lower_paint_property(
    style: &mut StyleIR,
    name: &str,
    value: &StyleValue,
    property: StylePropertyId,
    recorder: Option<&mut crate::style_assignment::StyleAssignmentRecorder>,
) -> Result<bool, StyleError> {
    match name {
        "background-gradient" => match value {
            StyleValue::Gradient(value) => {
                style.paint.gradient = super::rich::canonical_gradient(value.as_ref())?;
            }
            _ => return Err(StyleError::new("background-gradient expects a typed gradient")),
        },
        "box-shadow" => match value {
            StyleValue::Shadow(value) => {
                style.paint.shadow = super::rich::canonical_shadow(value.as_ref())?;
            }
            _ => return Err(StyleError::new("box-shadow expects a typed shadow")),
        },
        "color" | "background-color" | "border-color" => {
            let color = match value {
                StyleValue::Color(color) => Some(*color),
                StyleValue::SemanticColor(
                    StyleSemanticColor::Ansi16(index) | StyleSemanticColor::Ansi256(index),
                ) => Some(crate::style_value_compiler::xterm_color(*index)),
                _ => None,
            };
            if let Some(color) = color {
                match name {
                    "color" => style.paint.foreground = color,
                    "background-color" => style.paint.background = color,
                    _ => {
                        style.paint.border =
                            StyleBorder::try_new(style.paint.border.widths, color)?;
                    }
                }
                if let Some(recorder) = recorder {
                    recorder.assign_field(
                        match name {
                            "color" => LoweredField::Foreground,
                            "background-color" => LoweredField::Background,
                            _ => LoweredField::BorderColor,
                        },
                        property,
                    );
                }
            }
        }
        "border-width" => {
            let width = fixed_length_value(value, name)?;
            style.paint.border = StyleBorder::try_new(
                LayoutInsets { top: width, right: width, bottom: width, left: width },
                style.paint.border.color,
            )?;
        }
        "border-top-width" => {
            let width = fixed_length_value(value, name)?;
            let mut widths = style.paint.border.widths;
            widths.top = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-right-width" => {
            let width = fixed_length_value(value, name)?;
            let mut widths = style.paint.border.widths;
            widths.right = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-bottom-width" => {
            let width = fixed_length_value(value, name)?;
            let mut widths = style.paint.border.widths;
            widths.bottom = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-left-width" => {
            let width = fixed_length_value(value, name)?;
            let mut widths = style.paint.border.widths;
            widths.left = width;
            style.paint.border = StyleBorder::try_new(widths, style.paint.border.color)?;
        }
        "border-radius" => {
            style.paint.radius = integer_u32_value(value, name)?;
        }
        "opacity" => {
            style.paint.opacity = opacity_value(value, name)?;
        }
        _ => return Ok(false),
    }
    Ok(true)
}

/// Lowered fields written by one property; colors are recorded in their arm
/// because only a literal or indexed color assigns anything.
fn assigned_fields(name: &str) -> &'static [LoweredField] {
    use LoweredField::{
        Align, BorderBottom, BorderLeft, BorderRight, BorderTop, Direction, Gap, Height, Justify,
        Opacity, Overflow, Radius, TextAlign, Width,
    };
    match name {
        "direction" => &[Direction],
        "width" => &[Width],
        "height" => &[Height],
        "gap" => &[Gap],
        "justify-content" => &[Justify],
        "align-items" => &[Align],
        "text-align" => &[TextAlign],
        "overflow" => &[Overflow],
        "border-width" => &[BorderTop, BorderRight, BorderBottom, BorderLeft],
        "border-top-width" => &[BorderTop],
        "border-right-width" => &[BorderRight],
        "border-bottom-width" => &[BorderBottom],
        "border-left-width" => &[BorderLeft],
        "border-radius" => &[Radius],
        "opacity" => &[Opacity],
        _ => &[],
    }
}

pub(super) fn style_length_value(
    value: &StyleValue,
    name: &str,
) -> Result<StyleLength, StyleError> {
    match value {
        StyleValue::Length(length) => Ok(StyleLength::from_layout(*length)),
        _ => Err(StyleError::new(format!("style {name} expects a length value"))),
    }
}

pub(super) fn retained_border_width(
    value: Option<&StyleValue>,
    name: &str,
) -> Result<PropertyValue, StyleError> {
    match value {
        Some(StyleValue::Length(LayoutLength::Fixed(value))) => {
            Ok(PropertyValue::Integer(i64::from(*value)))
        }
        _ => Err(StyleError::new(format!("style property {name} expects a fixed length"))),
    }
}

pub(super) fn retained_extra_value(
    name: &str,
    value: &StyleValue,
) -> Result<PropertyValue, StyleError> {
    match name {
        "disabled" | "focusable" | "box-shadow-inset" => match value {
            StyleValue::Boolean(value) => Ok(PropertyValue::Bool(*value)),
            _ => Err(StyleError::new(format!("style property {name} expects a boolean"))),
        },
        "flex-grow"
        | "flex-shrink"
        | "scrollbar-width"
        | "font-weight"
        | "font-size"
        | "border-top-left-radius"
        | "border-top-right-radius"
        | "border-bottom-right-radius"
        | "border-bottom-left-radius" => match value {
            StyleValue::Integer(value) => Ok(PropertyValue::Integer(*value)),
            _ => Err(StyleError::new(format!("style property {name} expects an integer"))),
        },
        "min-width" | "min-height" | "flex-basis" => match value {
            StyleValue::Length(value) => Ok(PropertyValue::Text(retained_length(*value)?)),
            _ => Err(StyleError::new(format!("style property {name} expects a length"))),
        },
        "overflow-x"
        | "overflow-y"
        | "pointer-events"
        | "cursor"
        | "glyph-profile"
        | "font-family"
        | "background-gradient-direction" => match value {
            StyleValue::Enum(value) | StyleValue::Text(value) => {
                Ok(PropertyValue::Text(retained_text(value)?))
            }
            _ => Err(StyleError::new(format!("style property {name} expects text"))),
        },
        "background-gradient-shape" => match value {
            StyleValue::Text(value) if matches!(value.as_str(), "linear" | "radial") => {
                Ok(PropertyValue::Text(retained_text(value)?))
            }
            _ => Err(StyleError::new("background-gradient-shape expects linear or radial")),
        },
        "text-overflow" => match value {
            StyleValue::Enum(value) if value == "ellipsis" => Ok(PropertyValue::Bool(true)),
            StyleValue::Enum(value) if value == "clip" => Ok(PropertyValue::Bool(false)),
            _ => Err(StyleError::new("text-overflow expects clip or ellipsis")),
        },
        _ => Err(StyleError::new(format!("style property {name} is not an extra property"))),
    }
}

pub(super) fn retained_text(value: &str) -> Result<BoundedText, StyleError> {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES)
        .map_err(|error| StyleError::new(error.to_string()))
}

pub(super) fn retained_length(value: LayoutLength) -> Result<BoundedText, StyleError> {
    let value = match value {
        LayoutLength::Auto => "auto".to_owned(),
        LayoutLength::Fixed(value) => format!("cells:{value}"),
        LayoutLength::Percent(value) => format!("percent:{value}"),
        LayoutLength::Flex { grow, .. } => format!("fraction:{grow}"),
    };
    retained_text(&value)
}

pub(super) fn retained_background_color(
    fallback: PaintColor,
    value: Option<&StyleValue>,
) -> Result<BoundedText, StyleError> {
    match value {
        Some(StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault)) => {
            retained_text("default")
        }
        Some(StyleValue::SemanticColor(StyleSemanticColor::Token(name))) => retained_text(name),
        Some(StyleValue::Color(color)) if color.alpha == 0 => retained_text("transparent"),
        Some(StyleValue::SemanticColor(
            identity @ (StyleSemanticColor::Ansi16(_) | StyleSemanticColor::Ansi256(_)),
        )) => retained_terminal_color(identity),
        _ => retained_color(fallback),
    }
}

fn retained_terminal_color(value: &StyleSemanticColor) -> Result<BoundedText, StyleError> {
    match value {
        StyleSemanticColor::Ansi16(index) => {
            const NAMES: [&str; 16] = [
                "black",
                "red",
                "green",
                "yellow",
                "blue",
                "magenta",
                "cyan",
                "white",
                "bright-black",
                "bright-red",
                "bright-green",
                "bright-yellow",
                "bright-blue",
                "bright-magenta",
                "bright-cyan",
                "bright-white",
            ];
            let name = NAMES
                .get(usize::from(*index))
                .ok_or_else(|| StyleError::new("ansi16 color index is outside 0..=15"))?;
            retained_text(name)
        }
        StyleSemanticColor::Ansi256(index) => retained_text(&format!("ansi256:{index}")),
        _ => Err(StyleError::new("expected terminal palette color")),
    }
}

pub(super) fn retained_color(value: PaintColor) -> Result<BoundedText, StyleError> {
    retained_text(&format!("truecolor:{:02x}{:02x}{:02x}", value.red, value.green, value.blue))
}

pub(super) fn fixed_length_value(value: &StyleValue, name: &str) -> Result<u32, StyleError> {
    match value {
        StyleValue::Length(LayoutLength::Fixed(value)) => Ok(*value),
        _ => Err(StyleError::new(format!("style {name} expects a fixed cell length"))),
    }
}

fn enum_value<'a>(value: &'a StyleValue, name: &str) -> Result<&'a str, StyleError> {
    match value {
        StyleValue::Enum(value) => Ok(value),
        _ => Err(StyleError::new(format!("style {name} expects an enum value"))),
    }
}

pub(super) fn parse_justify_value(
    value: &StyleValue,
    name: &str,
) -> Result<LayoutJustify, StyleError> {
    match enum_value(value, name)? {
        "stretch" => Ok(LayoutJustify::Stretch),
        "start" => Ok(LayoutJustify::Start),
        "center" => Ok(LayoutJustify::Center),
        "end" => Ok(LayoutJustify::End),
        "safe center" => Ok(LayoutJustify::SafeCenter),
        "safe end" => Ok(LayoutJustify::SafeEnd),
        "space-between" => Ok(LayoutJustify::SpaceBetween),
        "space-around" => Ok(LayoutJustify::SpaceAround),
        "space-evenly" => Ok(LayoutJustify::SpaceEvenly),
        _ => Err(StyleError::new("justify-content has an unknown value")),
    }
}

pub(super) fn parse_align_value(value: &StyleValue, name: &str) -> Result<LayoutAlign, StyleError> {
    match enum_value(value, name)? {
        "start" => Ok(LayoutAlign::Start),
        "center" => Ok(LayoutAlign::Center),
        "end" => Ok(LayoutAlign::End),
        "safe center" => Ok(LayoutAlign::SafeCenter),
        "safe end" => Ok(LayoutAlign::SafeEnd),
        "stretch" => Ok(LayoutAlign::Stretch),
        "baseline" => Ok(LayoutAlign::Baseline),
        _ => Err(StyleError::new("align-items has an unknown value")),
    }
}

pub(super) fn parse_text_align_value(
    value: &StyleValue,
    name: &str,
) -> Result<TextAlign, StyleError> {
    match enum_value(value, name)? {
        "start" => Ok(TextAlign::Start),
        "center" => Ok(TextAlign::Center),
        "end" => Ok(TextAlign::End),
        _ => Err(StyleError::new("text-align has an unknown value")),
    }
}

pub(super) fn justify_text(value: LayoutJustify) -> &'static str {
    match value {
        LayoutJustify::Start => "start",
        LayoutJustify::Center => "center",
        LayoutJustify::End => "end",
        LayoutJustify::SafeCenter => "safe center",
        LayoutJustify::SafeEnd => "safe end",
        LayoutJustify::SpaceBetween => "space-between",
        LayoutJustify::SpaceAround => "space-around",
        LayoutJustify::SpaceEvenly => "space-evenly",
        LayoutJustify::Stretch => "stretch",
    }
}

pub(super) fn align_text(value: LayoutAlign) -> &'static str {
    match value {
        LayoutAlign::Start => "start",
        LayoutAlign::Center => "center",
        LayoutAlign::End => "end",
        LayoutAlign::SafeCenter => "safe center",
        LayoutAlign::SafeEnd => "safe end",
        LayoutAlign::Stretch => "stretch",
        LayoutAlign::Baseline => "baseline",
        LayoutAlign::SpaceBetween => "space-between",
        LayoutAlign::SpaceAround => "space-around",
        LayoutAlign::SpaceEvenly => "space-evenly",
    }
}

pub(super) fn integer_u32_value(value: &StyleValue, name: &str) -> Result<u32, StyleError> {
    match value {
        StyleValue::Integer(value) => u32::try_from(*value)
            .map_err(|_| StyleError::new(format!("style {name} expects a non-negative integer"))),
        _ => Err(StyleError::new(format!("style {name} expects an integer value"))),
    }
}

pub(super) fn integer_i32_value(value: &StyleValue, name: &str) -> Result<i32, StyleError> {
    match value {
        StyleValue::Integer(value) => i32::try_from(*value)
            .map_err(|_| StyleError::new(format!("style {name} exceeds the signed integer bound"))),
        _ => Err(StyleError::new(format!("style {name} expects an integer value"))),
    }
}

pub(super) fn opacity_value(value: &StyleValue, name: &str) -> Result<OpacityIntent, StyleError> {
    let StyleValue::FixedPoint { raw, scale: 3 } = value else {
        return Err(StyleError::new(format!("style {name} expects a scale-three opacity")));
    };
    if !(0..=1_000).contains(raw) {
        return Err(StyleError::new(format!("style {name} is outside 0..=1000")));
    }
    let alpha = u8::try_from((raw.saturating_mul(255) + 500) / 1_000)
        .map_err(|_| StyleError::new(format!("style {name} exceeds the alpha bound")))?;
    Ok(OpacityIntent::alpha(alpha))
}

pub(super) fn validate_insets(value: LayoutInsets, label: &str) -> Result<(), StyleError> {
    for (side, amount) in
        [("top", value.top), ("right", value.right), ("bottom", value.bottom), ("left", value.left)]
    {
        if amount > MAX_STYLE_DIMENSION {
            return Err(StyleError::new(format!(
                "{label} {side} {amount} exceeds maximum {MAX_STYLE_DIMENSION}"
            )));
        }
    }
    Ok(())
}

pub(super) fn validate_stacking(value: StackingMetadata) -> Result<(), StyleError> {
    if value.z_index.unsigned_abs() > MAX_STYLE_Z_INDEX as u32 {
        return Err(StyleError::new(format!(
            "style z-index {} exceeds maximum {MAX_STYLE_Z_INDEX}",
            value.z_index
        )));
    }
    Ok(())
}
