use super::{StyleRegistryError, StyleValue};

pub(super) fn validate_paint_text(
    value: &StyleValue,
    property: &str,
) -> Result<(), StyleRegistryError> {
    let StyleValue::Text(value) = value else {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} requires bounded StyleIR text syntax"
        )));
    };
    if value == "none" {
        return Ok(());
    }
    if value.chars().any(char::is_control) {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} cannot contain control characters"
        )));
    }
    if value.starts_with("\\e") || value.contains("\\u001b") || value.contains('\x1b') {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} cannot contain backend escape strings"
        )));
    }
    let allowed_prefixes: &[&str] = match property {
        "gradient" => &["linear-gradient(", "var("],
        "shadow" => &["shadow(", "var("],
        "transform" => &["translate(", "translate-x(", "translate-y(", "scale(", "rotate(", "var("],
        _ => &[],
    };
    if !allowed_prefixes.iter().any(|prefix| value.starts_with(prefix))
        || !value.ends_with(')')
        || value.contains("url(")
        || value.contains("filter")
        || value.contains("backdrop")
        || value.contains("matrix3d")
        || value.contains("perspective")
    {
        return Err(StyleRegistryError::new_for_catalog(format!(
            "{property} is not in the closed StyleIR paint grammar"
        )));
    }
    Ok(())
}

pub(super) fn validate_transition_property(value: &StyleValue) -> Result<(), StyleRegistryError> {
    let StyleValue::Text(value) = value else {
        return Err(StyleRegistryError::new_for_catalog(
            "transition-property requires a bounded property list",
        ));
    };
    if value == "none" || value == "all" {
        return Ok(());
    }
    for property in value.split(',').map(str::trim) {
        if !matches!(
            property,
            "background-color" | "border-color" | "color" | "opacity" | "transform"
        ) {
            return Err(StyleRegistryError::new_for_catalog(
                "transition-property contains a non-animatable StyleIR property",
            ));
        }
    }
    Ok(())
}

pub(super) fn validate_animation_name(value: &StyleValue) -> Result<(), StyleRegistryError> {
    let StyleValue::Text(value) = value else {
        return Err(StyleRegistryError::new_for_catalog(
            "animation-name requires a bounded identifier",
        ));
    };
    if value == "none"
        || (value.bytes().next().is_some_and(|byte| byte.is_ascii_alphabetic())
            && value
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'))
    {
        Ok(())
    } else {
        Err(StyleRegistryError::new_for_catalog(
            "animation-name must be none or an ASCII identifier",
        ))
    }
}

pub(super) fn invalidation_flag(kind: crate::DirtyKind) -> &'static str {
    match kind {
        crate::DirtyKind::Layout => "layout",
        crate::DirtyKind::Text => "text",
        crate::DirtyKind::Paint => "paint",
        crate::DirtyKind::HitTest => "hit-test",
        crate::DirtyKind::Structural => "structural",
        crate::DirtyKind::Semantics => "semantics",
    }
}

const MAX_GRID_TRACKS: usize = 64;
const MAX_GRID_NESTING: usize = 4;

pub(super) fn validate_grid_track_list(value: &str) -> Result<(), StyleRegistryError> {
    let value = value.trim();
    if value.is_empty() {
        return Err(StyleRegistryError::new_for_catalog("grid track list must not be empty"));
    }
    if value == "none" {
        return Ok(());
    }
    let tracks = split_grid_tracks(value)?;
    if tracks.len() > MAX_GRID_TRACKS {
        return Err(StyleRegistryError::new_for_catalog("grid track list exceeds its track limit"));
    }
    let mut track_count = 0_usize;
    for track in tracks {
        track_count = track_count
            .checked_add(validate_grid_track(track, 0)?)
            .ok_or_else(|| StyleRegistryError::new_for_catalog("grid track count overflows"))?;
        if track_count > MAX_GRID_TRACKS {
            return Err(StyleRegistryError::new_for_catalog(
                "grid track list exceeds its expanded track limit",
            ));
        }
    }
    Ok(())
}

pub(super) fn split_grid_tracks(value: &str) -> Result<Vec<&str>, StyleRegistryError> {
    let mut depth = 0_usize;
    let mut start = None;
    let mut tracks = Vec::new();
    for (index, character) in value.char_indices() {
        match character {
            '(' => {
                depth = depth.saturating_add(1);
                start.get_or_insert(index);
            }
            ')' => {
                if depth == 0 {
                    return Err(StyleRegistryError::new_for_catalog(
                        "grid track parentheses are unbalanced",
                    ));
                }
                depth -= 1;
            }
            character if character.is_whitespace() && depth == 0 => {
                if let Some(start) = start.take() {
                    tracks.push(value[start..index].trim());
                }
            }
            _ => {
                start.get_or_insert(index);
            }
        }
    }
    if depth != 0 {
        return Err(StyleRegistryError::new_for_catalog("grid track parentheses are unbalanced"));
    }
    if let Some(start) = start {
        tracks.push(value[start..].trim());
    }
    if tracks.iter().any(|track| track.is_empty()) {
        return Err(StyleRegistryError::new_for_catalog("grid track list contains an empty track"));
    }
    Ok(tracks)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn validate_grid_track(value: &str, depth: usize) -> Result<usize, StyleRegistryError> {
    if depth > MAX_GRID_NESTING {
        return Err(StyleRegistryError::new_for_catalog(
            "grid track function nesting exceeds its limit",
        ));
    }
    if matches!(value, "auto" | "min-content" | "max-content") {
        return Ok(1);
    }
    if value.starts_with('[') && value.ends_with(']') {
        validate_grid_line_name(&value[1..value.len() - 1])?;
        return Ok(0);
    }
    for suffix in ["c", "fr", "%"] {
        if let Some(number) = value.strip_suffix(suffix) {
            validate_grid_number(number, suffix)?;
            return Ok(1);
        }
    }
    for function in ["fit-content", "minmax", "repeat"] {
        let Some(arguments) = value
            .strip_prefix(function)
            .and_then(|rest| rest.strip_prefix('('))
            .and_then(|rest| rest.strip_suffix(')'))
        else {
            continue;
        };
        let arguments = split_grid_arguments(arguments)?;
        match function {
            "fit-content" if arguments.len() == 1 => {
                validate_grid_track(arguments[0], depth + 1)?;
                return Ok(1);
            }
            "minmax" if arguments.len() == 2 => {
                validate_grid_track(arguments[0], depth + 1)?;
                validate_grid_track(arguments[1], depth + 1)?;
                return Ok(1);
            }
            "repeat" if arguments.len() == 2 => {
                let count = arguments[0].parse::<usize>().map_err(|_| {
                    StyleRegistryError::new_for_catalog(
                        "grid repeat count must be a positive decimal integer",
                    )
                })?;
                if count == 0 || count > MAX_GRID_TRACKS {
                    return Err(StyleRegistryError::new_for_catalog(
                        "grid repeat count exceeds its track limit",
                    ));
                }
                let nested = validate_grid_track(arguments[1], depth + 1)?;
                return count_grid_tracks(count, nested);
            }
            _ => {}
        }
        return Err(StyleRegistryError::new_for_catalog(
            "grid track function has the wrong arguments",
        ));
    }
    Err(StyleRegistryError::new_for_catalog("grid track is not in the closed terminal grammar"))
}

pub(super) fn count_grid_tracks(
    repeats: usize,
    nested: usize,
) -> Result<usize, StyleRegistryError> {
    repeats.checked_mul(nested).filter(|count| *count <= MAX_GRID_TRACKS).ok_or_else(|| {
        StyleRegistryError::new_for_catalog("grid repeat expansion exceeds its track limit")
    })
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn validate_grid_number(value: &str, suffix: &str) -> Result<(), StyleRegistryError> {
    let value = if suffix == "%" {
        percent_to_basis_points(value)?
    } else {
        if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(StyleRegistryError::new_for_catalog(
                "grid track values must use unsigned decimal numbers",
            ));
        }
        value.parse::<u32>().map_err(|_| {
            StyleRegistryError::new_for_catalog("grid track number is outside its numeric limit")
        })?
    };
    let maximum = match suffix {
        "c" => crate::style_ir::MAX_STYLE_DIMENSION,
        "fr" => crate::style_ir::MAX_STYLE_FLEX_WEIGHT,
        "%" => crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS,
        _ => 0,
    };
    if value > maximum {
        return Err(StyleRegistryError::new_for_catalog(
            "grid track number is outside its numeric limit",
        ));
    }
    Ok(())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn percent_to_basis_points(value: &str) -> Result<u32, StyleRegistryError> {
    let (whole, fraction) =
        value.split_once('.').map_or((value, None), |(whole, fraction)| (whole, Some(fraction)));
    if whole.is_empty() || !whole.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(StyleRegistryError::new_for_catalog(
            "grid percentage must use unsigned decimal numbers",
        ));
    }
    let whole = whole.parse::<u32>().map_err(|_| {
        StyleRegistryError::new_for_catalog("grid percentage is outside its numeric limit")
    })?;
    let whole = whole.checked_mul(100).ok_or_else(|| {
        StyleRegistryError::new_for_catalog("grid percentage basis-point conversion overflows")
    })?;
    let fractional = match fraction {
        None => 0,
        Some(value) if value.len() <= 2 && value.bytes().all(|byte| byte.is_ascii_digit()) => {
            let fractional_digits = value.len();
            let value = value.parse::<u32>().map_err(|_| {
                StyleRegistryError::new_for_catalog("grid percentage is outside its numeric limit")
            })?;
            value * if fractional_digits == 1 { 10 } else { 1 }
        }
        Some(_) => {
            return Err(StyleRegistryError::new_for_catalog(
                "grid percentage supports at most two fractional decimal places",
            ));
        }
    };
    whole
        .checked_add(fractional)
        .filter(|value| *value <= crate::style_ir::MAX_STYLE_PERCENT_BASIS_POINTS)
        .ok_or_else(|| {
            StyleRegistryError::new_for_catalog("grid percentage exceeds its basis-point limit")
        })
}

pub(super) fn validate_grid_line_name(value: &str) -> Result<(), StyleRegistryError> {
    if value.is_empty()
        || value.len() > crate::MAX_STYLE_PROPERTY_NAME_BYTES
        || value.chars().any(|character| character.is_whitespace() || character.is_control())
    {
        return Err(StyleRegistryError::new_for_catalog(
            "grid line name is empty or contains whitespace",
        ));
    }
    Ok(())
}

pub(super) fn split_grid_arguments(value: &str) -> Result<Vec<&str>, StyleRegistryError> {
    let mut depth = 0_usize;
    let mut start = 0_usize;
    let mut arguments = Vec::new();
    for (index, character) in value.char_indices() {
        match character {
            '(' => depth = depth.saturating_add(1),
            ')' => {
                if depth == 0 {
                    return Err(StyleRegistryError::new_for_catalog(
                        "grid function parentheses are unbalanced",
                    ));
                }
                depth -= 1;
            }
            ',' if depth == 0 => {
                arguments.push(value[start..index].trim());
                start = index + character.len_utf8();
            }
            _ => {}
        }
    }
    if depth != 0 {
        return Err(StyleRegistryError::new_for_catalog(
            "grid function parentheses are unbalanced",
        ));
    }
    arguments.push(value[start..].trim());
    if arguments.iter().any(|argument| argument.is_empty()) {
        return Err(StyleRegistryError::new_for_catalog(
            "grid function arguments must not be empty",
        ));
    }
    Ok(arguments)
}
