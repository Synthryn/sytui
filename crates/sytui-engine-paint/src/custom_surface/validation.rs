//! Validation of custom surface metadata, colors, identifiers and limits.

use super::model::{
    CustomSurfaceError, CustomSurfaceRect, CustomSurfaceStyle, MAX_CUSTOM_SURFACE_DIMENSION,
    MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES,
};
use sytui_protocol::CellSurfaceErrorKind;

pub(super) const MAX_OWNER_LENGTH: usize = 128;
const ANSI16_COLOR_NAMES: [&str; 16] = [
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
const COLOR_LITERAL_PREFIXES: [&str; 8] =
    ["ansi16:", "ansi16-", "ansi256:", "ansi256-", "truecolor:", "truecolor-", "rgb:", "rgb-"];

pub(super) fn validate_metadata(
    style: Option<&CustomSurfaceStyle>,
    semantic_owner: Option<&String>,
    hit_owner: Option<&String>,
) -> Result<(), CustomSurfaceError> {
    for owner in [semantic_owner, hit_owner].into_iter().flatten() {
        if owner.is_empty() || owner.len() > MAX_OWNER_LENGTH {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidShape,
                "owner is out of range",
            ));
        }
        if !is_identifier(owner) {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidShape,
                "owner is not an identifier",
            ));
        }
    }
    if let Some(style) = style {
        if style.attributes.len() > MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::LimitExceeded,
                "style attributes exceed the native bound",
            ));
        }
        let mut seen = [false; MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES];
        for attribute in &style.attributes {
            let Some(index) = style_attribute_index(attribute) else {
                return Err(CustomSurfaceError::structured(
                    CellSurfaceErrorKind::InvalidStyle,
                    "style attributes contain an unsupported name",
                ));
            };
            if seen[index] {
                return Err(CustomSurfaceError::structured(
                    CellSurfaceErrorKind::InvalidStyle,
                    "style attributes must be unique",
                ));
            }
            seen[index] = true;
        }
        for (color, label) in [
            (style.foreground.as_deref(), "foreground"),
            (style.background.as_deref(), "background"),
        ] {
            if let Some(color) = color {
                validate_color_reference(color, label)?;
            }
        }
    }
    Ok(())
}

fn style_attribute_index(attribute: &str) -> Option<usize> {
    match attribute {
        "bold" => Some(0),
        "dim" => Some(1),
        "inverse" => Some(2),
        "italic" => Some(3),
        "underline" => Some(4),
        _ => None,
    }
}

fn validate_color_reference(value: &str, label: &str) -> Result<(), CustomSurfaceError> {
    if value.is_empty() || value.len() > MAX_OWNER_LENGTH {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidStyle,
            format!("{label} is not a bounded color reference"),
        ));
    }
    let normalized = value.to_ascii_lowercase();
    if normalized == "default"
        || ANSI16_COLOR_NAMES.iter().any(|name| normalized == *name)
        || supported_color_literal(&normalized)
    {
        return Ok(());
    }
    let problem = if looks_like_color_literal(&normalized) {
        "is not a supported color reference"
    } else if is_identifier(value) {
        return Ok(());
    } else {
        "is not an identifier"
    };
    Err(CustomSurfaceError::structured(
        CellSurfaceErrorKind::InvalidStyle,
        format!("{label} {problem}"),
    ))
}

fn is_identifier(value: &str) -> bool {
    value.bytes().enumerate().all(|(index, byte)| {
        byte.is_ascii_alphanumeric()
            || byte == b'@'
            || (index > 0 && matches!(byte, b'.' | b'_' | b':' | b'+' | b'/' | b'-'))
    })
}

fn supported_color_literal(value: &str) -> bool {
    let ansi16 = color_literal_payload(value, "ansi16");
    if ansi16.is_some_and(|payload| ANSI16_COLOR_NAMES.contains(&payload)) {
        return true;
    }
    let ansi256 = color_literal_payload(value, "ansi256");
    if ansi256.is_some_and(|payload| {
        payload.len() <= 3
            && payload.bytes().all(|byte| byte.is_ascii_digit())
            && payload.parse::<u8>().is_ok()
    }) {
        return true;
    }
    let truecolor =
        color_literal_payload(value, "truecolor").or_else(|| color_literal_payload(value, "rgb"));
    if truecolor.is_some_and(|payload| {
        payload.len() == 6 && payload.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return true;
    }
    value.len() == 7
        && value.starts_with('#')
        && value[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn color_literal_payload<'a>(value: &'a str, kind: &str) -> Option<&'a str> {
    value.strip_prefix(kind)?.strip_prefix([':', '-'])
}

fn looks_like_color_literal(value: &str) -> bool {
    value.starts_with('#') || COLOR_LITERAL_PREFIXES.iter().any(|prefix| value.starts_with(prefix))
}

pub(super) fn matches_canonical_utf16(text: &str, utf16: &[u16]) -> bool {
    char::decode_utf16(utf16.iter().copied())
        .map(|unit| unit.unwrap_or(char::REPLACEMENT_CHARACTER))
        .eq(text.chars())
}

pub(super) fn validate_limit(
    value: usize,
    maximum: usize,
    label: &str,
) -> Result<(), CustomSurfaceError> {
    if value > maximum {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidLimit,
            format!("{label} {value} > {maximum}"),
        ));
    }
    Ok(())
}

pub(super) fn validate_dimension(value: u32, label: &str) -> Result<(), CustomSurfaceError> {
    if value > MAX_CUSTOM_SURFACE_DIMENSION as u32 {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidShape,
            format!("{label} must be in 1..={MAX_CUSTOM_SURFACE_DIMENSION}"),
        ));
    }
    Ok(())
}

pub(super) fn validate_coordinate(value: i32, label: &str) -> Result<(), CustomSurfaceError> {
    if value.unsigned_abs() > MAX_CUSTOM_SURFACE_DIMENSION as u32 {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            format!("{label} is outside the native coordinate bound"),
        ));
    }
    Ok(())
}

pub(super) fn validate_rect(
    rect: CustomSurfaceRect,
    columns: u32,
    rows: u32,
) -> Result<(), CustomSurfaceError> {
    validate_coordinate(rect.column, "clip column")?;
    validate_coordinate(rect.row, "clip row")?;
    if rect.column < 0 || rect.row < 0 {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "clip origin must be inside the viewport",
        ));
    }
    if rect.width > MAX_CUSTOM_SURFACE_DIMENSION as u32
        || rect.height > MAX_CUSTOM_SURFACE_DIMENSION as u32
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "clip dimensions exceed the native bound",
        ));
    }
    // Both terms are bounded by `MAX_CUSTOM_SURFACE_DIMENSION`, so the sums cannot overflow.
    if rect.column.unsigned_abs() + rect.width > columns
        || rect.row.unsigned_abs() + rect.height > rows
    {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "clip must remain inside the viewport",
        ));
    }
    Ok(())
}
