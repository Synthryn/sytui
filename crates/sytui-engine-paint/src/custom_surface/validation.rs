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
pub(crate) fn validate_metadata(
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
        if !owner.bytes().enumerate().all(|(index, byte)| {
            (index == 0 && (byte.is_ascii_alphanumeric() || byte == b'@'))
                || (index > 0
                    && (byte.is_ascii_alphanumeric()
                        || matches!(byte, b'@' | b'.' | b'_' | b':' | b'+' | b'/' | b'-')))
        }) {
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
    if !looks_like_color_literal(&normalized) {
        return validate_identifier(value, label);
    }
    Err(CustomSurfaceError::structured(
        CellSurfaceErrorKind::InvalidStyle,
        format!("{label} is not a supported color reference"),
    ))
}

fn validate_identifier(value: &str, label: &str) -> Result<(), CustomSurfaceError> {
    if value.is_empty() || value.len() > MAX_OWNER_LENGTH {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidStyle,
            format!("{label} is out of range"),
        ));
    }
    for (index, byte) in value.bytes().enumerate() {
        let valid = if index == 0 {
            byte.is_ascii_alphanumeric() || byte == b'@'
        } else {
            byte.is_ascii_alphanumeric()
                || matches!(byte, b'@' | b'.' | b'_' | b':' | b'+' | b'/' | b'-')
        };
        if !valid {
            return Err(CustomSurfaceError::structured(
                CellSurfaceErrorKind::InvalidStyle,
                format!("{label} is not an identifier"),
            ));
        }
    }
    Ok(())
}

fn supported_color_literal(value: &str) -> bool {
    let ansi16 = color_literal_payload(value, "ansi16");
    if ansi16.is_some_and(|payload| ANSI16_COLOR_NAMES.contains(&payload)) {
        return true;
    }
    let ansi256 = color_literal_payload(value, "ansi256");
    if ansi256.is_some_and(|payload| {
        payload.len() <= 3
            && !payload.is_empty()
            && payload.bytes().all(|byte| byte.is_ascii_digit())
            && payload.parse::<u16>().is_ok_and(|index| index <= 255)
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
    COLOR_LITERAL_PREFIXES
        .iter()
        .find_map(|prefix| {
            prefix.strip_suffix(':').and_then(|prefix_kind| {
                if prefix_kind == kind && value.starts_with(prefix) {
                    Some(&value[prefix.len()..])
                } else {
                    None
                }
            })
        })
        .or_else(|| {
            COLOR_LITERAL_PREFIXES.iter().find_map(|prefix| {
                let prefix_kind = prefix.strip_suffix('-')?;
                if prefix_kind == kind && value.starts_with(prefix) {
                    Some(&value[prefix.len()..])
                } else {
                    None
                }
            })
        })
}

fn looks_like_color_literal(value: &str) -> bool {
    value.starts_with('#') || COLOR_LITERAL_PREFIXES.iter().any(|prefix| value.starts_with(prefix))
}
pub(super) fn matches_canonical_utf16(text: &str, utf16: &[u16]) -> bool {
    let mut characters = text.chars();
    let mut index = 0;
    while let Some(&unit) = utf16.get(index) {
        let (character, consumed) = if (0xd800..=0xdbff).contains(&unit) {
            if let Some(&low) = utf16.get(index + 1) {
                if (0xdc00..=0xdfff).contains(&low) {
                    let code_point =
                        0x1_0000 + ((u32::from(unit) - 0xd800) << 10) + (u32::from(low) - 0xdc00);
                    let Some(character) = char::from_u32(code_point) else {
                        return false;
                    };
                    (character, 2)
                } else {
                    ('\u{fffd}', 1)
                }
            } else {
                ('\u{fffd}', 1)
            }
        } else if (0xdc00..=0xdfff).contains(&unit) {
            ('\u{fffd}', 1)
        } else {
            let Some(character) = char::from_u32(u32::from(unit)) else {
                return false;
            };
            (character, 1)
        };
        if characters.next() != Some(character) {
            return false;
        }
        index += consumed;
    }
    characters.next().is_none()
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
    let clip_width = i32::try_from(rect.width).ok().ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip width exceeds coordinate range",
        )
    })?;
    let clip_height = i32::try_from(rect.height).ok().ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip height exceeds coordinate range",
        )
    })?;
    let clip_end_column = rect.column.checked_add(clip_width).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip column overflowed",
        )
    })?;
    let clip_end_row = rect.row.checked_add(clip_height).ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "clip row overflowed",
        )
    })?;
    let columns = i32::try_from(columns).ok().ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "viewport columns exceed coordinate range",
        )
    })?;
    let rows = i32::try_from(rows).ok().ok_or_else(|| {
        CustomSurfaceError::structured(
            CellSurfaceErrorKind::ArithmeticOverflow,
            "viewport rows exceed coordinate range",
        )
    })?;
    if clip_end_column > columns || clip_end_row > rows {
        return Err(CustomSurfaceError::structured(
            CellSurfaceErrorKind::InvalidBounds,
            "clip must remain inside the viewport",
        ));
    }
    Ok(())
}
