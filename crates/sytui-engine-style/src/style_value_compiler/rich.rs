//! Value grammars for the rich paint properties Tailwind utilities lower to.

use crate::{PaintPoint, StyleSemanticColor, StyleShadow, StyleValue};

use super::{color::parse_color, parsing::parse_integer};

/// Gradient directions the native renderer accepts: CSS side or corner keywords
/// and whole degrees.
pub(super) fn validate_gradient_direction(value: &str) -> Result<(), String> {
    const KEYWORDS: [&str; 8] = [
        "to top",
        "to top right",
        "to right",
        "to bottom right",
        "to bottom",
        "to bottom left",
        "to left",
        "to top left",
    ];
    let degrees =
        value.strip_suffix("deg").map(|digits| digits.strip_prefix('-').unwrap_or(digits));
    let whole_degrees = degrees.is_some_and(|digits| {
        (1..=6).contains(&digits.len()) && digits.bytes().all(|byte| byte.is_ascii_digit())
    });
    if KEYWORDS.contains(&value) || whole_degrees {
        Ok(())
    } else {
        Err("gradient direction must be a side or corner keyword or whole degrees".to_owned())
    }
}

/// Gradient shapes the renderer paints: a directed line or a centered ellipse.
pub(super) fn validate_gradient_shape(value: &str) -> Result<(), String> {
    if matches!(value, "linear" | "radial") {
        Ok(())
    } else {
        Err("gradient shape must be linear or radial".to_owned())
    }
}

/// `x y blur spread color`, in logical pixels; the color is a rich paint literal.
#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_shadow(value: &str) -> Result<StyleValue, String> {
    let fields = value.split_ascii_whitespace().collect::<Vec<_>>();
    let [x, y, blur, spread, color] = fields.as_slice() else {
        return Err("shadow requires x y blur spread color".to_owned());
    };
    let signed = |field: &str| {
        parse_integer(field).and_then(|value| {
            i32::try_from(value).map_err(|_| "shadow offset is too large".to_owned())
        })
    };
    let extent = |field: &str| {
        parse_integer(field).and_then(|value| {
            u32::try_from(value)
                .map_err(|_| "shadow blur and spread must not be negative".to_owned())
        })
    };
    let color = parse_color(color)?;
    StyleShadow::try_new(
        PaintPoint::new(signed(x)?, signed(y)?),
        extent(blur)?,
        extent(spread)?,
        color.into(),
    )
    .map(|shadow| StyleValue::Shadow(Some(shadow)))
    .map_err(|error| error.to_string())
}

/// Whether a gradient stop color can be drawn: opaque, and not a keyword that
/// resolves against the cascade (`current`, `inherit`) or an alpha modifier.
pub(super) fn validate_gradient_stop(value: &str, parsed: &StyleValue) -> Result<(), String> {
    const MESSAGE: &str = "gradient stops need an opaque color; current, inherit, transparent, \
                           alpha modifiers and functional colors have no rich literal";
    if matches!(value.to_ascii_lowercase().as_str(), "current" | "currentcolor" | "inherit") {
        return Err(MESSAGE.to_owned());
    }
    if value.contains('(') {
        return Err(MESSAGE.to_owned());
    }
    if let Some((_, alpha)) = value.split_once('/') {
        if !matches!(alpha, "100" | "100%") {
            return Err(MESSAGE.to_owned());
        }
    }
    match parsed {
        StyleValue::Color(color) if color.alpha != u8::MAX => Err(MESSAGE.to_owned()),
        StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault) => Err(MESSAGE.to_owned()),
        _ => Ok(()),
    }
}

/// The rich property a recognizable but unsupported gradient or shadow spelling
/// would have set. Callers skip exact catalog utilities first, so only
/// spellings outside the supported subset (`bg-radial-[at_50%]`, `bg-linear-45.5`,
/// interpolation modifiers, `via-none`, `shadow-outline`) reach this.
pub(super) fn unsupported_rich_utility(body: &str) -> Option<&'static str> {
    if body == "bg-conic"
        || body.starts_with("bg-radial-")
        || body.starts_with("bg-conic-")
        || body.starts_with("bg-gradient-")
        || body == "via-none"
    {
        return Some("background-gradient");
    }
    if let Some(angle) =
        body.strip_prefix("bg-linear-").or_else(|| body.strip_prefix("-bg-linear-"))
    {
        let supported = super::compilation::unwrap_arbitrary(angle)
            .is_some_and(|value| super::compilation::gradient_angle(value).is_some());
        return (!supported).then_some("background-gradient");
    }
    (body.starts_with("shadow-") || body.starts_with("inset-shadow")).then_some("box-shadow")
}
