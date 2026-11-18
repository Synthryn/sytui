use crate::{
    ByteSpan, StyleCatalogEntry, StyleCatalogValuePolicy, StyleLength, StyleSemanticColor,
    StyleTokenReference, StyleUnitAxis, StyleValue, StyleValueType,
};

use super::{
    color::parse_color,
    compilation::{StyleValueCompiler, next_style_value_compiler_id},
    model::{
        CompiledStyleValue, MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES,
        MAX_STYLE_VALUE_FUNCTION_ARGUMENTS, MAX_STYLE_VALUE_FUNCTION_DEPTH, MAX_STYLE_VALUE_SLOTS,
        StyleValueCompileError, StyleValueCompileErrorKind, StyleValueSlot,
        StyleValueSlotExpression, StyleValueSlotId,
    },
    validation::{
        compile_error, dynamic_value_allowed, hint_matches_schema, validate_length_schema,
    },
};

impl StyleValueCompiler<'_> {
    #[expect(
        clippy::too_many_lines,
        reason = "The schema match keeps every canonical value kind in one admission boundary."
    )]
    pub(super) fn parse_value(
        &mut self,
        entry: &StyleCatalogEntry,
        raw: &str,
        source: ByteSpan,
    ) -> Result<CompiledStyleValue, StyleValueCompileError> {
        let raw = raw.trim();
        if raw.is_empty() {
            return Err(compile_error(
                StyleValueCompileErrorKind::InvalidValue,
                source,
                Some(entry.id()),
                raw,
                "style value must not be empty",
            ));
        }
        let (hint, value) = split_type_hint(raw);
        if let Some(hint) = hint {
            if !hint_matches_schema(hint, entry.value_type()) {
                return Err(compile_error(
                    StyleValueCompileErrorKind::AmbiguousValue,
                    source,
                    Some(entry.id()),
                    raw,
                    "value type hint does not match the property schema",
                ));
            }
        }
        if is_dynamic_value(value) {
            if matches!(entry.value_type(), StyleValueType::Gradient | StyleValueType::Shadow) {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedProperty,
                    source,
                    Some(entry.id()),
                    value,
                    "rich dynamic values have no parameter carrier",
                ));
            }
            if !dynamic_value_allowed(entry) {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedFunction,
                    source,
                    Some(entry.id()),
                    value,
                    "dynamic values are not admitted by this property's value policy",
                ));
            }
            return self.parse_slot(entry, value, source);
        }
        if let Some((name, _)) = function_parts(value) {
            let grid_function = matches!(entry.value_type(), StyleValueType::Text { .. })
                && matches!(entry.value_policy(), StyleCatalogValuePolicy::GridTrackList)
                && matches!(name, "fit-content" | "minmax" | "repeat");
            let color_function =
                matches!(entry.value_type(), StyleValueType::Color | StyleValueType::SemanticColor)
                    && matches!(name, "rgb" | "rgba");
            if !grid_function && !color_function {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedFunction,
                    source,
                    Some(entry.id()),
                    value,
                    "function is not admitted by the property schema",
                ));
            }
        }

        let parsed = match entry.value_type() {
            StyleValueType::Gradient if value == "none" => StyleValue::Gradient(None),
            StyleValueType::Shadow if value == "none" => StyleValue::Shadow(None),
            StyleValueType::Shadow => super::rich::parse_shadow(value).map_err(|detail| {
                compile_error(
                    StyleValueCompileErrorKind::InvalidValue,
                    source,
                    Some(entry.id()),
                    value,
                    detail,
                )
            })?,
            StyleValueType::Gradient => {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedProperty,
                    source,
                    Some(entry.id()),
                    value,
                    "rich style values require typed authoring; rich function syntax is unsupported",
                ));
            }
            StyleValueType::Boolean => match value {
                "true" => StyleValue::Boolean(true),
                "false" => StyleValue::Boolean(false),
                _ => {
                    return Err(compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        "boolean values must be true or false",
                    ));
                }
            },
            StyleValueType::Integer { .. } => {
                StyleValue::Integer(parse_integer(value).map_err(|detail| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        detail,
                    )
                })?)
            }
            StyleValueType::FixedPoint { scale, .. } => {
                let raw_value = if entry.name() == "opacity" {
                    parse_opacity(value, *scale)
                } else {
                    parse_scaled(value, *scale)
                }
                .map_err(|detail| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        detail,
                    )
                })?;
                StyleValue::fixed_point(raw_value, *scale)
            }
            StyleValueType::Fraction { .. } => {
                let (numerator, denominator) = parse_fraction(value).map_err(|detail| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        detail,
                    )
                })?;
                StyleValue::fraction(numerator, denominator)
            }
            StyleValueType::Length { .. } => {
                let length = parse_length(value).map_err(|detail| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        detail,
                    )
                })?;
                return Self::finish_length(entry, length, source, value);
            }
            StyleValueType::Color => StyleValue::Color(parse_color(value).map_err(|detail| {
                compile_error(
                    StyleValueCompileErrorKind::InvalidValue,
                    source,
                    Some(entry.id()),
                    value,
                    detail,
                )
            })?),
            StyleValueType::SemanticColor => {
                if value.eq_ignore_ascii_case("default") {
                    StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault)
                } else if entry.name() == "background-color"
                    && value.eq_ignore_ascii_case("inherit")
                {
                    // CSS `inherit` resolves against the parent at paint time, not a theme token.
                    StyleValue::SemanticColor(StyleSemanticColor::Token(
                        crate::style_catalog::CSS_INHERIT_BACKGROUND.to_owned(),
                    ))
                } else if let Some(identity) = crate::style_registry::terminal_color_identity(value)
                {
                    StyleValue::SemanticColor(identity)
                } else if ["ansi16:", "ansi16-", "ansi256:", "ansi256-"].iter().any(|prefix| {
                    value
                        .get(..prefix.len())
                        .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
                }) {
                    return Err(compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        "terminal palette color must use a named ansi16 slot or canonical index in 0..=255",
                    ));
                } else if let Ok(color) = parse_color(value) {
                    StyleValue::Color(color)
                } else if is_color_reference(value) {
                    StyleValue::SemanticColor(StyleSemanticColor::Token(value.to_owned()))
                } else {
                    return Err(compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        "semantic colors require a terminal color, token, or default",
                    ));
                }
            }
            StyleValueType::Text { .. } => {
                let validation = match entry.name() {
                    "background-gradient-direction" => {
                        super::rich::validate_gradient_direction(value)
                    }
                    "background-gradient-shape" => super::rich::validate_gradient_shape(value),
                    _ => Ok(()),
                };
                validation.map_err(|detail| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        value,
                        detail,
                    )
                })?;
                StyleValue::text(value)
            }
            StyleValueType::Bytes { .. } => {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedProperty,
                    source,
                    Some(entry.id()),
                    value,
                    "opaque byte properties have no utility value syntax",
                ));
            }
            StyleValueType::Enum { .. } => StyleValue::enum_member(value),
        };
        if matches!(
            entry.name(),
            "gradient-from-color" | "gradient-via-color" | "gradient-to-color"
        ) {
            super::rich::validate_gradient_stop(value, &parsed).map_err(|detail| {
                compile_error(
                    StyleValueCompileErrorKind::UnsupportedProperty,
                    source,
                    Some(entry.id()),
                    value,
                    detail,
                )
            })?;
        }
        entry.validate_value(&parsed).map_err(|error| {
            compile_error(
                StyleValueCompileErrorKind::InvalidValue,
                source,
                Some(entry.id()),
                value,
                error.to_string(),
            )
        })?;
        Ok(CompiledStyleValue::Static(parsed))
    }

    fn finish_length(
        entry: &StyleCatalogEntry,
        length: StyleLength,
        source: ByteSpan,
        raw: &str,
    ) -> Result<CompiledStyleValue, StyleValueCompileError> {
        length.validate().map_err(|error| {
            compile_error(
                StyleValueCompileErrorKind::InvalidValue,
                source,
                Some(entry.id()),
                raw,
                error.to_string(),
            )
        })?;
        if let StyleValueType::Length { max_fixed, max_percent, max_flex_weight } =
            entry.value_type()
        {
            validate_length_schema(&length, *max_fixed, *max_percent, *max_flex_weight).map_err(
                |detail| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        source,
                        Some(entry.id()),
                        raw,
                        detail,
                    )
                },
            )?;
        }
        if !matches!(entry.value_policy(), StyleCatalogValuePolicy::Registry)
            && length.layout_length().is_none()
        {
            return Err(compile_error(
                StyleValueCompileErrorKind::InvalidValue,
                source,
                Some(entry.id()),
                raw,
                "this property only accepts canonical layout lengths",
            ));
        }
        if let Some(layout) = length.layout_length() {
            let value = StyleValue::Length(layout);
            entry.validate_value(&value).map_err(|error| {
                compile_error(
                    StyleValueCompileErrorKind::InvalidValue,
                    source,
                    Some(entry.id()),
                    raw,
                    error.to_string(),
                )
            })?;
            Ok(CompiledStyleValue::Static(value))
        } else {
            Ok(CompiledStyleValue::Length(length))
        }
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn parse_slot(
        &mut self,
        entry: &StyleCatalogEntry,
        raw: &str,
        source: ByteSpan,
    ) -> Result<CompiledStyleValue, StyleValueCompileError> {
        if self.slots.len() >= MAX_STYLE_VALUE_SLOTS {
            return Err(compile_error(
                StyleValueCompileErrorKind::LimitExceeded,
                source,
                Some(entry.id()),
                raw,
                "style value slot limit exceeded",
            ));
        }
        let expression = dynamic_expression(raw, entry.value_type())
            .map_err(|(kind, detail)| compile_error(kind, source, Some(entry.id()), raw, detail))?;
        let index = u32::try_from(self.slots.len()).map_err(|_| {
            compile_error(
                StyleValueCompileErrorKind::LimitExceeded,
                source,
                Some(entry.id()),
                raw,
                "style value slot index cannot be represented",
            )
        })?;
        if self.owner == 0 {
            self.owner = next_style_value_compiler_id();
        }
        let slot = StyleValueSlot {
            id: StyleValueSlotId { owner: self.owner, generation: self.generation, index },
            property: entry.id(),
            value_type: entry.value_type().clone(),
            source,
            expression,
        };
        self.slots.push(slot.clone());
        Ok(CompiledStyleValue::Slot(slot))
    }
}

pub(super) fn split_type_hint(value: &str) -> (Option<&str>, &str) {
    let Some((hint, remainder)) = value.split_once(':') else { return (None, value) };
    if matches!(hint, "length" | "color" | "number" | "integer" | "percentage" | "list") {
        (Some(hint), remainder)
    } else {
        (None, value)
    }
}

fn is_dynamic_value(value: &str) -> bool {
    value.starts_with("--")
        || function_parts(value).is_some_and(|(name, _)| {
            matches!(name, "var" | "theme" | "calc" | "min" | "max" | "clamp")
        })
}

fn dynamic_expression(
    value: &str,
    schema: &StyleValueType,
) -> Result<StyleValueSlotExpression, (StyleValueCompileErrorKind, String)> {
    if value.starts_with("--") {
        return custom_property_reference(value)
            .map(StyleValueSlotExpression::Variable)
            .map_err(|error| (StyleValueCompileErrorKind::InvalidVariable, error));
    }
    let Some((function, arguments)) = function_parts(value) else {
        return Err((
            StyleValueCompileErrorKind::InvalidValue,
            "dynamic value must be a variable or supported function".to_owned(),
        ));
    };
    if matches!(function, "var" | "theme") {
        if arguments.len() != 1 || (function == "var" && !arguments[0].trim().starts_with("--")) {
            return Err((
                StyleValueCompileErrorKind::InvalidVariable,
                "var() and theme() require one token name".to_owned(),
            ));
        }
        let token_name = arguments[0].trim();
        let reference = if function == "var" {
            custom_property_reference(token_name)
        } else {
            StyleTokenReference::named(token_name.to_owned()).map_err(|error| error.to_string())
        };
        let reference =
            reference.map_err(|error| (StyleValueCompileErrorKind::InvalidVariable, error))?;
        return Ok(StyleValueSlotExpression::Variable(reference));
    }
    if !matches!(function, "calc" | "min" | "max" | "clamp")
        || !matches!(
            schema,
            StyleValueType::Length { .. }
                | StyleValueType::Integer { .. }
                | StyleValueType::FixedPoint { .. }
                | StyleValueType::Fraction { .. }
        )
    {
        return Err((
            StyleValueCompileErrorKind::UnsupportedFunction,
            format!("function {function} is not admitted by the property schema"),
        ));
    }
    Ok(StyleValueSlotExpression::Function { name: function.to_owned(), arguments })
}

fn custom_property_reference(value: &str) -> Result<StyleTokenReference, String> {
    if !value.starts_with("--")
        || value.len() <= 2
        || value.len() > MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES
        || !value[2..]
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'/'))
    {
        return Err(format!(
            "custom property name must be a bounded --identifier of at most {MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES} bytes"
        ));
    }
    StyleTokenReference::named(value.to_owned()).map_err(|error| error.to_string())
}

pub(super) fn function_parts(value: &str) -> Option<(&str, Vec<String>)> {
    if function_nesting(value) > MAX_STYLE_VALUE_FUNCTION_DEPTH {
        return None;
    }
    let open = value.find('(')?;
    if open == 0 || !value.ends_with(')') {
        return None;
    }
    let name = &value[..open];
    if !is_identifier(name) {
        return None;
    }
    let arguments = split_arguments(&value[open + 1..value.len() - 1]).ok()?;
    Some((name, arguments))
}

pub(super) fn function_nesting(value: &str) -> usize {
    let mut depth: usize = 0;
    let mut maximum: usize = 0;
    for character in value.chars() {
        match character {
            '(' => {
                depth = depth.saturating_add(1);
                maximum = maximum.max(depth);
            }
            ')' => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    maximum
}

pub(super) fn split_arguments(value: &str) -> Result<Vec<String>, ()> {
    let mut arguments = Vec::new();
    let mut depth = 0_usize;
    let mut start = 0_usize;
    for (index, character) in value.char_indices() {
        match character {
            '(' | '[' => depth = depth.checked_add(1).ok_or(())?,
            ')' | ']' => depth = depth.checked_sub(1).ok_or(())?,
            ',' if depth == 0 => {
                let argument = value[start..index].trim();
                if argument.is_empty() {
                    return Err(());
                }
                if arguments.len() >= MAX_STYLE_VALUE_FUNCTION_ARGUMENTS {
                    return Err(());
                }
                arguments.push(argument.to_owned());
                start = index + 1;
            }
            _ => {}
        }
    }
    if depth != 0 {
        return Err(());
    }
    let argument = value[start..].trim();
    if !argument.is_empty() {
        arguments.push(argument.to_owned());
    }
    if arguments.is_empty() || arguments.len() > MAX_STYLE_VALUE_FUNCTION_ARGUMENTS {
        return Err(());
    }
    Ok(arguments)
}

fn parse_length(value: &str) -> Result<StyleLength, String> {
    if value == "auto" {
        return Ok(StyleLength::auto());
    }
    if let Some(arguments) = value.strip_prefix("minmax(").and_then(|value| value.strip_suffix(')'))
    {
        let arguments = split_arguments(arguments)
            .map_err(|()| "minmax() requires two arguments".to_owned())?;
        if arguments.len() != 2 {
            return Err("minmax() requires two arguments".to_owned());
        }
        let minimum = parse_length(&arguments[0])?;
        let maximum = parse_length(&arguments[1])?;
        return StyleLength::try_minmax(minimum, maximum).map_err(|error| error.to_string());
    }
    for (suffix, parse) in [
        ("c", "cells"),
        ("fr", "fraction"),
        ("px", "pixels"),
        ("vw", "viewport-width"),
        ("vh", "viewport-height"),
        ("cqw", "container-width"),
        ("cqh", "container-height"),
    ] {
        if let Some(number) = value.strip_suffix(suffix) {
            let number = if matches!(
                parse,
                "viewport-width" | "viewport-height" | "container-width" | "container-height"
            ) {
                parse_decimal(number, 2)?
            } else {
                parse_decimal_number(number, parse)?
            };
            return match parse {
                "cells" => StyleLength::try_cells(number),
                "fraction" => StyleLength::try_fraction(number),
                "pixels" => StyleLength::try_pixel_logical(number),
                "viewport-width" => StyleLength::try_viewport(StyleUnitAxis::Width, number),
                "viewport-height" => StyleLength::try_viewport(StyleUnitAxis::Height, number),
                "container-width" => StyleLength::try_container(StyleUnitAxis::Width, number),
                "container-height" => StyleLength::try_container(StyleUnitAxis::Height, number),
                _ => Err(crate::StyleUnitError::unsupported(parse)),
            }
            .map_err(|error| error.to_string());
        }
    }
    if let Some(number) = value.strip_suffix('%') {
        let basis_points = parse_decimal(number, 2)?;
        return StyleLength::try_percent(basis_points).map_err(|error| error.to_string());
    }
    let cells = parse_integer(value)?;
    StyleLength::try_cells(cells).map_err(|error| error.to_string())
}

fn parse_decimal_number(value: &str, label: &str) -> Result<i64, String> {
    if value.contains('.') {
        return Err(format!("{label} must be an integer in the bounded utility grammar"));
    }
    parse_integer(value)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_integer(value: &str) -> Result<i64, String> {
    if value.is_empty()
        || !value.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_digit() || (index == 0 && (byte == b'-' || byte == b'+'))
        })
    {
        return Err("value must be a signed decimal integer".to_owned());
    }
    value.parse::<i64>().map_err(|_| "integer is outside the signed range".to_owned())
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn parse_fraction(value: &str) -> Result<(i64, u64), String> {
    let (numerator, denominator) = value
        .split_once('/')
        .ok_or_else(|| "fraction must use numerator/denominator".to_owned())?;
    let numerator = parse_integer(numerator)?;
    let denominator = denominator
        .parse::<u64>()
        .map_err(|_| "fraction denominator must be a positive integer".to_owned())?;
    if denominator == 0 {
        return Err("fraction denominator must be positive".to_owned());
    }
    Ok((numerator, denominator))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_scaled(value: &str, scale: u8) -> Result<i64, String> {
    let scale = usize::from(scale);
    let sign = if value.starts_with('-') { -1_i128 } else { 1_i128 };
    let value = value.strip_prefix('-').or_else(|| value.strip_prefix('+')).unwrap_or(value);
    let (whole, fraction) = value.split_once('.').map_or((value, ""), |parts| parts);
    if whole.is_empty() && fraction.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
        || fraction.len() > scale
    {
        return Err("fixed-point value has invalid decimal syntax".to_owned());
    }
    let whole = if whole.is_empty() {
        0_i128
    } else {
        whole.parse::<i128>().map_err(|_| "fixed-point value is too large".to_owned())?
    };
    let fraction_value = if fraction.is_empty() {
        0_i128
    } else {
        fraction.parse::<i128>().map_err(|_| "fixed-point fraction is too large".to_owned())?
    };
    let factor = 10_i128
        .checked_pow(u32::try_from(scale).map_err(|_| "fixed-point scale is too large".to_owned())?)
        .ok_or_else(|| "fixed-point scale is too large".to_owned())?;
    let padding = 10_i128
        .checked_pow(
            u32::try_from(scale - fraction.len())
                .map_err(|_| "fixed-point scale is too large".to_owned())?,
        )
        .ok_or_else(|| "fixed-point scale is too large".to_owned())?;
    let raw = whole
        .checked_mul(factor)
        .and_then(|value| value.checked_add(fraction_value.checked_mul(padding)?))
        .and_then(|value| value.checked_mul(sign))
        .ok_or_else(|| "fixed-point value overflows".to_owned())?;
    i64::try_from(raw).map_err(|_| "fixed-point value is outside the signed range".to_owned())
}

fn parse_opacity(value: &str, scale: u8) -> Result<i64, String> {
    if let Some(value) = value.strip_suffix('%') {
        let percent = parse_decimal(value, 2)?;
        let factor = 10_i64
            .checked_pow(u32::from(scale.saturating_sub(2)))
            .ok_or_else(|| "opacity scale is too large".to_owned())?;
        return percent
            .checked_mul(factor)
            .and_then(|value| value.checked_div(100))
            .map_or_else(|| Err("opacity value overflows".to_owned()), Ok);
    }
    if !value.contains('.') {
        let percent = parse_integer(value)?;
        let factor = 10_i64
            .checked_pow(u32::from(scale.saturating_sub(2)))
            .ok_or_else(|| "opacity scale is too large".to_owned())?;
        return percent
            .checked_mul(factor)
            .map_or_else(|| Err("opacity value overflows".to_owned()), Ok);
    }
    parse_scaled(value, scale)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
pub(super) fn parse_decimal(value: &str, fraction_digits: u8) -> Result<i64, String> {
    let sign = if value.starts_with('-') { -1_i128 } else { 1_i128 };
    let value = value.strip_prefix('-').or_else(|| value.strip_prefix('+')).unwrap_or(value);
    let (whole, fraction) = value.split_once('.').map_or((value, ""), |parts| parts);
    if whole.is_empty() && fraction.is_empty()
        || !whole.bytes().all(|byte| byte.is_ascii_digit())
        || !fraction.bytes().all(|byte| byte.is_ascii_digit())
        || fraction.len() > usize::from(fraction_digits)
    {
        return Err("decimal value has invalid syntax".to_owned());
    }
    let whole = if whole.is_empty() {
        0_i128
    } else {
        whole.parse::<i128>().map_err(|_| "decimal value is too large".to_owned())?
    };
    let fraction_value = if fraction.is_empty() {
        0_i128
    } else {
        fraction.parse::<i128>().map_err(|_| "decimal fraction is too large".to_owned())?
    };
    let factor = 10_i128
        .checked_pow(u32::from(fraction_digits))
        .ok_or_else(|| "decimal scale is too large".to_owned())?;
    let padding = 10_i128
        .checked_pow(
            u32::try_from(usize::from(fraction_digits) - fraction.len())
                .map_err(|_| "decimal scale is too large".to_owned())?,
        )
        .ok_or_else(|| "decimal scale is too large".to_owned())?;
    let value = whole
        .checked_mul(factor)
        .and_then(|value| value.checked_add(fraction_value.checked_mul(padding)?))
        .and_then(|value| value.checked_mul(sign))
        .ok_or_else(|| "decimal value overflows".to_owned())?;
    i64::try_from(value).map_err(|_| "decimal value is outside the signed range".to_owned())
}

fn is_identifier(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn is_color_reference(value: &str) -> bool {
    if value.is_empty() || value.starts_with('/') {
        return false;
    }
    let mut modifier = false;
    value.bytes().all(|byte| match byte {
        b'/' => {
            modifier = true;
            true
        }
        b'+' | b'%' => modifier,
        b'-' | b'_' | b'.' | b'@' => true,
        _ => byte.is_ascii_alphanumeric(),
    })
}

fn is_unsigned_decimal(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

pub(super) fn looks_like_length(value: &str) -> bool {
    is_unsigned_decimal(value)
        || (value.ends_with('%')
            && value
                .as_bytes()
                .first()
                .is_some_and(|byte| byte.is_ascii_digit() || matches!(*byte, b'+' | b'-' | b'.')))
        || ["c", "fr", "px", "vw", "vh", "cqw", "cqh"]
            .iter()
            .any(|suffix| value.strip_suffix(suffix).is_some_and(is_unsigned_decimal))
        || value.starts_with("minmax(")
}

pub(super) fn looks_like_color(value: &str) -> bool {
    value.starts_with('#')
        || value.starts_with("rgb(")
        || value.starts_with("rgba(")
        || value.starts_with("ansi16:")
        || value.starts_with("ansi16-")
        || value.starts_with("ansi256:")
        || value.starts_with("ansi256-")
        || value.starts_with("truecolor:")
        || value.starts_with("truecolor-")
        || value.starts_with("rgb:")
        || value.starts_with("rgb-")
        || (!is_unsigned_decimal(value) && is_color_reference(value))
}
