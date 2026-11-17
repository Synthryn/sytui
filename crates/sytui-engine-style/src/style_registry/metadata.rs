//! Deterministic frontend declaration literals.

use std::fmt::Write as _;

use crate::LayoutLength;

use super::catalog::StyleSemanticColor;
use super::rich_values::{StyleGradient, StylePaintColor, StyleShadow};
use super::values::{StyleValue, StyleValueType};

pub(super) fn schema_literal(value_type: &StyleValueType) -> String {
    match value_type {
        StyleValueType::Boolean => String::from("{ kind: \"boolean\" }"),
        StyleValueType::Integer { min, max } => format!(
            "{{ kind: \"integer\", min: {:?}, max: {:?} }}",
            min.to_string(),
            max.to_string()
        ),
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => format!(
            "{{ kind: \"fixed-point\", scale: {scale}, minRaw: {:?}, maxRaw: {:?} }}",
            min_raw.to_string(),
            max_raw.to_string()
        ),
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => format!(
            "{{ kind: \"fraction\", maxDenominator: {:?}, minNumerator: {:?}, maxNumerator: {:?} }}",
            max_denominator.to_string(),
            min_numerator.to_string(),
            max_numerator.to_string()
        ),
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => format!(
            "{{ kind: \"length\", maxFixed: {max_fixed}, maxPercent: {max_percent}, maxFlexWeight: {max_flex_weight} }}"
        ),
        StyleValueType::Color => String::from("{ kind: \"color\" }"),
        StyleValueType::SemanticColor => String::from("{ kind: \"semantic-color\" }"),
        StyleValueType::Gradient => String::from("{ kind: \"gradient\" }"),
        StyleValueType::Shadow => String::from("{ kind: \"shadow\" }"),
        StyleValueType::Text { max_bytes } => {
            format!("{{ kind: \"text\", maxBytes: {max_bytes} }}")
        }
        StyleValueType::Bytes { max_bytes } => {
            format!("{{ kind: \"bytes\", maxBytes: {max_bytes} }}")
        }
        StyleValueType::Enum { values } => format!(
            "{{ kind: \"enum\", values: [{}] }}",
            values.iter().map(|value| json_string(value)).collect::<Vec<_>>().join(", ")
        ),
    }
}

pub(super) fn value_literal(value: &StyleValue, value_type: &StyleValueType) -> String {
    match value {
        StyleValue::Boolean(value) => format!("{{ kind: \"boolean\", value: {value} }}"),
        StyleValue::Integer(value) => {
            format!("{{ kind: \"integer\", value: {:?} }}", value.to_string())
        }
        StyleValue::FixedPoint { raw, scale } => {
            format!("{{ kind: \"fixed-point\", raw: {:?}, scale: {scale} }}", raw.to_string())
        }
        StyleValue::Fraction { numerator, denominator } => format!(
            "{{ kind: \"fraction\", numerator: {:?}, denominator: {:?} }}",
            numerator.to_string(),
            denominator.to_string()
        ),
        StyleValue::Length(value) => {
            format!("{{ kind: \"length\", value: {} }}", length_literal(*value))
        }
        StyleValue::Color(value) if matches!(value_type, StyleValueType::SemanticColor) => format!(
            "{{ kind: \"semantic-color\", value: {{ kind: \"rgba\", red: {}, green: {}, blue: {}, alpha: {} }} }}",
            value.red, value.green, value.blue, value.alpha
        ),
        StyleValue::Color(value) => format!(
            "{{ kind: \"color\", value: {{ red: {}, green: {}, blue: {}, alpha: {} }} }}",
            value.red, value.green, value.blue, value.alpha
        ),
        StyleValue::SemanticColor(value) => match value {
            StyleSemanticColor::TerminalDefault => {
                String::from("{ kind: \"semantic-color\", value: \"terminal-default\" }")
            }
            StyleSemanticColor::Token(token) => format!(
                "{{ kind: \"semantic-color\", value: {{ kind: \"token\", name: {} }} }}",
                json_string(token)
            ),
            StyleSemanticColor::Ansi16(index) => format!(
                "{{ kind: \"semantic-color\", value: {{ kind: \"ansi16\", index: {index} }} }}"
            ),
            StyleSemanticColor::Ansi256(index) => format!(
                "{{ kind: \"semantic-color\", value: {{ kind: \"ansi256\", index: {index} }} }}"
            ),
        },
        StyleValue::Gradient(value) => gradient_literal(value.as_ref()),
        StyleValue::Shadow(value) => shadow_literal(value.as_ref()),
        StyleValue::Text(value) => format!("{{ kind: \"text\", value: {} }}", json_string(value)),
        StyleValue::Bytes(value) => format!(
            "{{ kind: \"bytes\", value: [{}] }}",
            value.iter().map(u8::to_string).collect::<Vec<_>>().join(", ")
        ),
        StyleValue::Enum(value) => format!("{{ kind: \"enum\", value: {} }}", json_string(value)),
    }
}

pub(super) fn length_literal(value: LayoutLength) -> String {
    match value {
        LayoutLength::Fixed(value) => format!("{{ kind: \"fixed\", value: {value} }}"),
        LayoutLength::Percent(value) => format!("{{ kind: \"percent\", value: {value} }}"),
        LayoutLength::Auto => String::from("{ kind: \"auto\" }"),
        LayoutLength::Flex { grow, shrink } => {
            format!("{{ kind: \"flex\", grow: {grow}, shrink: {shrink} }}")
        }
    }
}

pub(super) fn json_string(value: &str) -> String {
    let mut output = String::with_capacity(value.len() + 2);
    output.push('"');
    for character in value.chars() {
        match character {
            '"' => output.push_str("\\\""),
            '\\' => output.push_str("\\\\"),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            character if character.is_control() => {
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "formatting into an in-memory buffer cannot fail"
                )]
                let _ = write!(output, "\\u{:04x}", u32::from(character));
            }
            character => output.push(character),
        }
    }
    output.push('"');
    output
}

fn gradient_literal(value: Option<&StyleGradient>) -> String {
    let mut output = String::from("{ kind: \"gradient\", value: ");
    if let Some(value) = value {
        output.push_str("{ stops: [");
        for (index, stop) in value.stops().iter().enumerate() {
            if index != 0 {
                output.push_str(", ");
            }
            #[expect(
                clippy::let_underscore_must_use,
                reason = "formatting into an in-memory buffer cannot fail"
            )]
            let _ = write!(output, "{{ position: {}, color: ", stop.position());
            paint_color_literal(&mut output, stop.color());
            output.push_str(" }");
        }
        output.push_str("] }");
    } else {
        output.push_str("null");
    }
    output.push_str(" }");
    output
}

fn shadow_literal(value: Option<&StyleShadow>) -> String {
    let mut output = String::from("{ kind: \"shadow\", value: ");
    if let Some(value) = value {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "formatting into an in-memory buffer cannot fail"
        )]
        let _ = write!(
            output,
            "{{ offset: {{ x: {}, y: {} }}, blurRadius: {}, spread: {}, color: ",
            value.offset().x,
            value.offset().y,
            value.blur_radius(),
            value.spread()
        );
        paint_color_literal(&mut output, value.color());
        output.push_str(" }");
    } else {
        output.push_str("null");
    }
    output.push_str(" }");
    output
}

fn paint_color_literal(output: &mut String, color: &StylePaintColor) {
    match color {
        StylePaintColor::Rgba(value) => {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "formatting into an in-memory buffer cannot fail"
            )]
            let _ = write!(
                output,
                "{{ kind: \"rgba\", red: {}, green: {}, blue: {}, alpha: {} }}",
                value.red, value.green, value.blue, value.alpha
            );
        }
        StylePaintColor::Semantic(StyleSemanticColor::TerminalDefault) => {
            output.push_str("\"terminal-default\"");
        }
        StylePaintColor::Semantic(StyleSemanticColor::Token(token)) => {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "formatting into an in-memory buffer cannot fail"
            )]
            let _ = write!(output, "{{ kind: \"token\", name: {} }}", json_string(token));
        }
        StylePaintColor::Semantic(StyleSemanticColor::Ansi16(index)) => {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "formatting into an in-memory buffer cannot fail"
            )]
            let _ = write!(output, "{{ kind: \"ansi16\", index: {index} }}");
        }
        StylePaintColor::Semantic(StyleSemanticColor::Ansi256(index)) => {
            #[expect(
                clippy::let_underscore_must_use,
                reason = "formatting into an in-memory buffer cannot fail"
            )]
            let _ = write!(output, "{{ kind: \"ansi256\", index: {index} }}");
        }
    }
}
