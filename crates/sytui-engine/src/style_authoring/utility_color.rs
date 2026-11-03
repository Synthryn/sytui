use super::{
    AuthoringError, AuthoringResult, color,
    colors::{Colors, Mode, UtilityColor, palette_literal},
};
use crate::rich_style_budget::RichStyleScope;
use crate::{PaintColor, StyleValue};

pub(super) enum Plan<'a> {
    Named(&'a str, UtilityColor),
    Scalar(&'a str),
    Literal(PaintColor),
    Intent(&'a str),
}

pub(super) fn plan<'a>(
    body: &'a str,
    property: &str,
    value: &StyleValue,
) -> AuthoringResult<Option<Plan<'a>>> {
    let kind = match property {
        "color" => UtilityColor::Foreground,
        "background-color" => UtilityColor::Background,
        "border-color" => UtilityColor::Border,
        "gradient-from-color" | "gradient-via-color" | "gradient-to-color" => {
            return Ok(gradient_stop(body));
        }
        _ => return Ok(None),
    };
    if let Some(inner) = body.strip_prefix('[').and_then(|value| value.strip_suffix(']')) {
        let (_, name) =
            inner.split_once(':').ok_or(AuthoringError::invalid("arbitrary color property"))?;
        return scalar(name.trim(), kind).map(Some);
    }
    let (kind, raw) = if let Some(raw) = body.strip_prefix("text-") {
        (UtilityColor::Text, raw)
    } else {
        let prefix = match kind {
            UtilityColor::Foreground => "fg-",
            UtilityColor::Background => "bg-",
            UtilityColor::Border => "border-",
            UtilityColor::Text | UtilityColor::Gradient => {
                return Err(AuthoringError::invalid("color utility namespace"));
            }
        };
        (kind, body.strip_prefix(prefix).ok_or(AuthoringError::invalid("color utility namespace"))?)
    };
    let Some(inner) = raw.strip_prefix('[').and_then(|value| value.strip_suffix(']')) else {
        if kind == UtilityColor::Border
            && (matches!(
                raw,
                "solid"
                    | "dashed"
                    | "dotted"
                    | "double"
                    | "rounded"
                    | "none"
                    | "hidden"
                    | "collapse"
                    | "separate"
            ) || raw.starts_with("opacity-")
                || raw.starts_with("spacing")
                || matches!(
                    raw.split('-').next(),
                    Some("x" | "y" | "s" | "e" | "t" | "r" | "b" | "l")
                ))
        {
            return Err(AuthoringError::Unsupported("border utility style or edge color"));
        }
        return Ok(Some(Plan::Named(raw, kind)));
    };
    let name = inner.strip_prefix("color:").unwrap_or(inner).trim();
    if kind == UtilityColor::Text {
        if let Some(literal) = palette_literal(name)? {
            let Some(StyleValue::Color(color)) = color::terminal(literal) else {
                return Ok(Some(Plan::Scalar(literal)));
            };
            return Ok(Some(Plan::Literal(color)));
        }
        if name.starts_with('#') {
            if let StyleValue::Color(color) = value {
                if matches!(
                    sytui_protocol::StylePaintColor::from(*color),
                    sytui_protocol::StylePaintColor::Rgba { alpha: 255, .. }
                ) {
                    return Ok(Some(Plan::Literal(*color)));
                }
            }
            return Err(AuthoringError::Unsupported("non-opaque utility color"));
        }
        if name.contains('(') {
            return Err(AuthoringError::Unsupported("deferred utility color"));
        }
    }
    scalar(name, kind).map(Some)
}

/// A bare gradient stop name (`from-red-500`, `to-black`). Arbitrary values
/// (`from-[#fb2c36]`) are already literals and keep their compiled color.
fn gradient_stop(body: &str) -> Option<Plan<'_>> {
    let raw = ["from-", "via-", "to-"].iter().find_map(|prefix| body.strip_prefix(prefix))?;
    (!raw.starts_with('[')).then_some(Plan::Named(raw, UtilityColor::Gradient))
}

fn scalar(name: &str, kind: UtilityColor) -> AuthoringResult<Plan<'_>> {
    let named = crate::style_authoring_data::CSS_COLOR_NAMES
        .binary_search_by(|candidate| {
            candidate.bytes().cmp(name.bytes().map(|byte| byte.to_ascii_lowercase()))
        })
        .is_ok();
    if !(named || name.starts_with('#') && color::terminal(name).is_some()) {
        return Err(AuthoringError::invalid("arbitrary CSS color"));
    }
    if kind == UtilityColor::Background && name == "transparent" {
        Ok(Plan::Intent(name))
    } else {
        Ok(Plan::Scalar(name))
    }
}

impl Plan<'_> {
    pub(super) fn validate(&self, colors: &Colors<'_>) -> AuthoringResult<()> {
        match self {
            Self::Named(name, kind) => colors.validate_utility(name, *kind),
            Self::Scalar(_) | Self::Literal(_) | Self::Intent(_) => Ok(()),
        }
    }

    pub(super) fn resolve(
        self,
        colors: &mut Colors<'_>,
        budget: &mut RichStyleScope<'_, '_>,
    ) -> AuthoringResult<StyleValue> {
        match self {
            Self::Named(name, kind) => colors.utility(name, kind, budget),
            Self::Scalar(name) => colors.resolve(name, Mode::Scalar, budget),
            Self::Literal(value) => Ok(colors.literal_color(value)),
            Self::Intent(name) => colors.utility(name, UtilityColor::Background, budget),
        }
    }
}
