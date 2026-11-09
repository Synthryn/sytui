//! Projection of cascade-winning lowered declarations onto the retained host style keys.
//!
//! Lengths keep their unquantized `sum()/min()/max()` text so the layout-time D-05 resolver
//! converts them once geometry is known; colours use the `truecolor:` text the paint paths
//! parse. A winner with no retained representation is reported, never dropped silently.
use std::collections::BTreeMap;

use sytui_protocol::{BoundedText, PropertyValue};

use crate::style_css::{Color, Length, LengthExpr, LoweredDeclaration, LoweredValue, Rgba};

const MAX_RETAINED_TEXT_BYTES: u32 = 4096;

/// Retained styles of one node plus the lowered keys that could not be retained.
#[derive(Debug, Default)]
pub(crate) struct Projection {
    pub(crate) styles: BTreeMap<String, PropertyValue>,
    pub(crate) unretained: Vec<(u32, &'static str, String)>,
}

fn text(value: impl AsRef<str>) -> Option<PropertyValue> {
    BoundedText::try_from_str(value.as_ref(), MAX_RETAINED_TEXT_BYTES).ok().map(PropertyValue::Text)
}

fn number(value: f64) -> String {
    value.to_string()
}

fn expr_text(expr: &LengthExpr) -> String {
    match expr {
        LengthExpr::Sum(sum) => format!(
            "sum({},{},{},{},{})",
            number(sum.px),
            number(sum.percent),
            number(sum.vw),
            number(sum.vh),
            number(sum.em)
        ),
        LengthExpr::Min(parts) => {
            format!("min({})", parts.iter().map(expr_text).collect::<Vec<_>>().join(","))
        }
        LengthExpr::Max(parts) => {
            format!("max({})", parts.iter().map(expr_text).collect::<Vec<_>>().join(","))
        }
    }
}

fn length_text(length: &Length) -> String {
    match length {
        Length::Auto => "auto".to_owned(),
        Length::MinContent => "min-content".to_owned(),
        Length::MaxContent => "max-content".to_owned(),
        Length::FitContent => "fit-content".to_owned(),
        Length::None => "none".to_owned(),
        Length::Full => "full".to_owned(),
        Length::Expr(expr) => expr_text(expr),
    }
}

fn rgba_text(color: Rgba) -> String {
    match color.a {
        0 => "transparent".to_owned(),
        u8::MAX => format!("truecolor:{:02x}{:02x}{:02x}", color.r, color.g, color.b),
        alpha => format!("truecolor:{:02x}{:02x}{:02x}{alpha:02x}", color.r, color.g, color.b),
    }
}

/// Retained key of a lowered key whose value is retained as lowered length text.
const fn length_key(key: &str) -> Option<&'static str> {
    Some(match key.as_bytes() {
        b"width" => "width",
        b"height" => "height",
        b"min-width" => "min-width",
        b"min-height" => "min-height",
        b"max-width" => "max-width",
        b"max-height" => "max-height",
        b"flex-basis" => "flex-basis",
        b"row-gap" => "row-gap",
        b"column-gap" => "column-gap",
        b"margin-top" => "margin-top",
        b"margin-right" => "margin-right",
        b"margin-bottom" => "margin-bottom",
        b"margin-left" => "margin-left",
        b"padding-top" => "padding-top",
        b"padding-right" => "padding-right",
        b"padding-bottom" => "padding-bottom",
        b"padding-left" => "padding-left",
        b"top" => "top",
        b"right" => "right",
        b"bottom" => "bottom",
        b"left" => "left",
        b"border-top-width" => "border-top-width",
        b"border-right-width" => "border-right-width",
        b"border-bottom-width" => "border-bottom-width",
        b"border-left-width" => "border-left-width",
        b"font-size" => "fontSize",
        _ => return None,
    })
}

/// Retained key of a lowered keyword retained as canonical text.
const fn keyword_key(key: &str) -> Option<&'static str> {
    Some(match key.as_bytes() {
        b"display" => "display",
        b"box-sizing" => "box-sizing",
        b"flex-direction" => "flex-direction",
        b"flex-wrap" => "flex-wrap",
        b"justify-content" => "justify-content",
        b"align-items" => "align-items",
        b"align-content" => "align-content",
        b"align-self" => "align-self",
        b"justify-items" => "justify-items",
        b"justify-self" => "justify-self",
        b"position" => "position",
        b"overflow-x" => "overflow-x",
        b"overflow-y" => "overflow-y",
        b"visibility" => "visibility",
        b"white-space" => "white-space",
        b"text-wrap" => "text-wrap",
        b"overflow-wrap" => "overflow-wrap",
        b"word-break" => "word-break",
        b"text-align" => "textAlign",
        _ => return None,
    })
}

/// Project winners (one declaration per lowered key) onto retained keys.
pub(crate) fn project_winners<'a>(
    winners: impl Iterator<Item = &'a LoweredDeclaration>,
) -> Projection {
    let mut out = Projection::default();
    let mut emphasis = [false; 3];
    let mut has_emphasis = false;
    for declaration in winners {
        let key = declaration.key;
        let retained = match &declaration.value {
            LoweredValue::Keyword(word) => match key {
                "text-overflow" => {
                    out.styles
                        .insert("truncate".to_owned(), PropertyValue::Bool(*word == "ellipsis"));
                    continue;
                }
                "font-style" => {
                    has_emphasis = true;
                    emphasis[1] = matches!(*word, "italic" | "oblique");
                    continue;
                }
                "text-decoration" => {
                    has_emphasis = true;
                    emphasis[2] = word.split(' ').any(|part| part == "underline");
                    continue;
                }
                "z-index" => text(word).map(|value| ("z-index", value)),
                "line-clamp" => Some(("line-clamp", PropertyValue::Integer(0))),
                _ => keyword_key(key).zip(text(word)),
            },
            LoweredValue::Text(value) => match key {
                "font-family" => text(value).map(|value| ("fontFamily", value)),
                "grid-template-columns"
                | "grid-template-rows"
                | "grid-auto-columns"
                | "grid-auto-rows"
                | "grid-auto-flow"
                | "grid-column-start"
                | "grid-column-end"
                | "grid-row-start"
                | "grid-row-end" => text(value).map(|retained| (key, retained)),
                _ => None,
            },
            LoweredValue::Integer(value) => match key {
                "order" | "z-index" | "line-clamp" => Some((key, PropertyValue::Integer(*value))),
                "font-weight" => {
                    has_emphasis = true;
                    emphasis[0] = *value >= 600;
                    Some(("fontWeight", PropertyValue::Integer(*value)))
                }
                _ => None,
            },
            LoweredValue::Number(value) => match key {
                // The layout mapper accepts integral weights only.
                "flex-grow" | "flex-shrink" if value.fract() == 0.0 => {
                    text(number(*value)).map(|retained| (key, retained))
                }
                "opacity" => {
                    #[expect(
                        clippy::cast_possible_truncation,
                        clippy::cast_sign_loss,
                        reason = "opacity is clamped to 0..=1 before scaling to 0..=255"
                    )]
                    let alpha = (value.clamp(0.0, 1.0) * 255.0).round() as i64;
                    Some(("opacity", PropertyValue::Integer(alpha)))
                }
                _ => None,
            },
            LoweredValue::Length(length) => length_key(key).zip(text(length_text(length))),
            LoweredValue::Color(color) => match (key, color) {
                ("color", Color::Rgba(rgba)) => text(rgba_text(*rgba)).map(|v| ("foreground", v)),
                ("color", Color::CurrentColor { alpha: u8::MAX }) => {
                    text("inherit").map(|v| ("foreground", v))
                }
                ("background-color", Color::Rgba(rgba)) => {
                    text(rgba_text(*rgba)).map(|v| ("background", v))
                }
                _ => None,
            },
            LoweredValue::Gradient(_) | LoweredValue::Shadows(_) => None,
        };
        match retained {
            Some((retained_key, value)) => {
                out.styles.insert(retained_key.to_owned(), value);
            }
            None => out.unretained.push((
                declaration.program_id,
                key,
                format!("{:?}", declaration.value),
            )),
        }
    }
    if has_emphasis {
        let words: Vec<&str> = ["bold", "italic", "underline"]
            .into_iter()
            .zip(emphasis)
            .filter_map(|(w, on)| on.then_some(w))
            .collect();
        if !words.is_empty() {
            if let Some(value) = text(words.join(" ")) {
                out.styles.insert("emphasis".to_owned(), value);
            }
        }
    }
    out
}
