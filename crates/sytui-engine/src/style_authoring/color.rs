use crate::{PaintColor, StyleSemanticColor, StyleValue};

use super::{AuthoringError, AuthoringResult};

const ANSI16_NAMES: [&str; 16] = [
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
const PREFIXES: [&str; 8] =
    ["ansi16:", "ansi16-", "ansi256:", "ansi256-", "truecolor:", "truecolor-", "rgb:", "rgb-"];

pub(super) fn identifier(value: &str) -> bool {
    let bytes = value.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 128
        && (bytes[0].is_ascii_alphanumeric() || bytes[0] == b'@')
        && bytes.iter().all(|byte| byte.is_ascii_alphanumeric() || b"@._:+/-".contains(byte))
}

pub(super) fn validate(value: &str) -> AuthoringResult<()> {
    if terminal(value).is_some() {
        return Ok(());
    }
    if value.starts_with('#')
        || PREFIXES.iter().any(|prefix| strip_prefix(value, prefix).is_some())
        || !identifier(value)
    {
        return Err(AuthoringError::invalid("color"));
    }
    Ok(())
}

pub(super) fn terminal(value: &str) -> Option<StyleValue> {
    if value == "default" {
        return Some(StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault));
    }
    let named =
        strip_prefix(value, "ansi16:").or_else(|| strip_prefix(value, "ansi16-")).unwrap_or(value);
    if let Some(index) = ANSI16_NAMES.iter().position(|name| name.eq_ignore_ascii_case(named)) {
        return Some(StyleValue::SemanticColor(StyleSemanticColor::Ansi16(
            u8::try_from(index).ok()?,
        )));
    }
    if let Some(index) = strip_prefix(value, "ansi256:").or_else(|| strip_prefix(value, "ansi256-"))
    {
        if index.is_empty() || index.len() > 3 || !index.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        return Some(StyleValue::SemanticColor(StyleSemanticColor::Ansi256(index.parse().ok()?)));
    }
    let rgb = strip_prefix(value, "truecolor:")
        .or_else(|| strip_prefix(value, "truecolor-"))
        .or_else(|| strip_prefix(value, "rgb:"))
        .or_else(|| strip_prefix(value, "rgb-"))
        .or_else(|| value.strip_prefix('#'))?;
    if rgb.len() != 6 || !rgb.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    Some(StyleValue::Color(PaintColor::rgb(
        u8::from_str_radix(rgb.get(..2)?, 16).ok()?,
        u8::from_str_radix(rgb.get(2..4)?, 16).ok()?,
        u8::from_str_radix(rgb.get(4..)?, 16).ok()?,
    )))
}

fn strip_prefix<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    value.get(..prefix.len())?.eq_ignore_ascii_case(prefix).then(|| &value[prefix.len()..])
}
