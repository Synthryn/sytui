//! Validation and content hashing of theme identifiers, tokens and values.

use std::collections::BTreeMap;

use crate::{LayoutLength, StyleSemanticColor};

use super::{
    MAX_STYLE_THEME_BYTES_VALUE, MAX_STYLE_THEME_VALUE_BYTES, StyleThemeError, StyleThemeErrorKind,
    StyleTokenReference, StyleTokenValue, StyleValue,
};

pub(super) fn validate_identifier(
    value: &str,
    max_bytes: usize,
    kind: StyleThemeErrorKind,
    label: &str,
) -> Result<(), StyleThemeError> {
    if value.is_empty() || value.len() > max_bytes {
        return Err(StyleThemeError::new(
            kind,
            format!("{label} is empty or exceeds {max_bytes} bytes"),
        ));
    }
    if value
        .chars()
        .any(|character| character.is_whitespace() || character.is_control() || character == ':')
    {
        return Err(StyleThemeError::new(
            kind,
            format!("{label} contains whitespace, a control character, or ':'"),
        ));
    }
    Ok(())
}

const THEME_HASH_OFFSET: u64 = 14_695_981_039_346_656_037;
const THEME_HASH_PRIME: u64 = 1_099_511_628_211;

pub(super) fn theme_content_hash(tokens: &BTreeMap<StyleTokenReference, StyleTokenValue>) -> u64 {
    let mut hash = THEME_HASH_OFFSET;
    for (reference, value) in tokens {
        hash_string(&mut hash, reference.namespace());
        hash_string(&mut hash, reference.name());
        hash_token_value(&mut hash, value);
    }
    hash
}

fn hash_token_value(hash: &mut u64, value: &StyleTokenValue) {
    match value {
        StyleTokenValue::Literal(value) => {
            hash_byte(hash, 0);
            hash_style_value(hash, value);
        }
        StyleTokenValue::Reference(reference) => {
            hash_byte(hash, 1);
            hash_string(hash, reference.namespace());
            hash_string(hash, reference.name());
        }
    }
}

fn hash_style_value(hash: &mut u64, value: &StyleValue) {
    match value {
        StyleValue::Gradient(value) => {
            hash_byte(hash, 10);
            crate::style_registry::rich_codec::write_gradient(
                |bytes| {
                    for byte in bytes {
                        hash_byte(hash, *byte);
                    }
                },
                value.as_ref(),
            );
        }
        StyleValue::Shadow(value) => {
            hash_byte(hash, 11);
            crate::style_registry::rich_codec::write_shadow(
                |bytes| {
                    for byte in bytes {
                        hash_byte(hash, *byte);
                    }
                },
                value.as_ref(),
            );
        }
        StyleValue::Boolean(value) => {
            hash_byte(hash, 0);
            hash_byte(hash, u8::from(*value));
        }
        StyleValue::Integer(value) => {
            hash_byte(hash, 1);
            hash_i64(hash, *value);
        }
        StyleValue::FixedPoint { raw, scale } => {
            hash_byte(hash, 2);
            hash_i64(hash, *raw);
            hash_byte(hash, *scale);
        }
        StyleValue::Fraction { numerator, denominator } => {
            hash_byte(hash, 3);
            hash_i64(hash, *numerator);
            hash_u64(hash, *denominator);
        }
        StyleValue::Length(value) => {
            hash_byte(hash, 4);
            match value {
                LayoutLength::Fixed(value) => {
                    hash_byte(hash, 0);
                    hash_u64(hash, u64::from(*value));
                }
                LayoutLength::Percent(value) => {
                    hash_byte(hash, 1);
                    hash_u64(hash, u64::from(*value));
                }
                LayoutLength::Auto => hash_byte(hash, 2),
                LayoutLength::Flex { grow, shrink } => {
                    hash_byte(hash, 3);
                    hash_u64(hash, u64::from(*grow));
                    hash_u64(hash, u64::from(*shrink));
                }
            }
        }
        StyleValue::Color(value) => {
            hash_byte(hash, 5);
            hash_byte(hash, value.red);
            hash_byte(hash, value.green);
            hash_byte(hash, value.blue);
            hash_byte(hash, value.alpha);
        }
        StyleValue::SemanticColor(value) => {
            hash_byte(hash, 6);
            match value {
                StyleSemanticColor::TerminalDefault => hash_byte(hash, 0),
                StyleSemanticColor::Token(token) => {
                    hash_byte(hash, 1);
                    hash_string(hash, token);
                }
                StyleSemanticColor::Ansi16(index) => {
                    hash_byte(hash, 2);
                    hash_byte(hash, *index);
                }
                StyleSemanticColor::Ansi256(index) => {
                    hash_byte(hash, 3);
                    hash_byte(hash, *index);
                }
            }
        }
        StyleValue::Text(value) => {
            hash_byte(hash, 7);
            hash_string(hash, value);
        }
        StyleValue::Bytes(value) => {
            hash_byte(hash, 8);
            hash_bytes(hash, value);
        }
        StyleValue::Enum(value) => {
            hash_byte(hash, 9);
            hash_string(hash, value);
        }
    }
}

fn hash_string(hash: &mut u64, value: &str) {
    hash_bytes(hash, value.as_bytes());
}

fn hash_bytes(hash: &mut u64, value: &[u8]) {
    hash_u64(hash, value.len() as u64);
    for byte in value {
        hash_byte(hash, *byte);
    }
}

fn hash_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        hash_byte(hash, byte);
    }
}

fn hash_i64(hash: &mut u64, value: i64) {
    for byte in value.to_le_bytes() {
        hash_byte(hash, byte);
    }
}

fn hash_byte(hash: &mut u64, value: u8) {
    *hash ^= u64::from(value);
    *hash = hash.wrapping_mul(THEME_HASH_PRIME);
}

pub(super) fn validate_theme_value(value: &StyleValue) -> Result<(), StyleThemeError> {
    match value {
        StyleValue::Length(length) => {
            let crate::StyleValueType::Length { max_fixed, max_percent, max_flex_weight } =
                crate::StyleValueType::length()
            else {
                return Err(StyleThemeError::new(
                    StyleThemeErrorKind::InvalidValue,
                    "canonical length schema is unavailable",
                ));
            };
            match length {
                LayoutLength::Fixed(value) if *value <= max_fixed => Ok(()),
                LayoutLength::Percent(value) if *value <= max_percent => Ok(()),
                LayoutLength::Auto => Ok(()),
                LayoutLength::Flex { grow, shrink }
                    if *grow <= max_flex_weight && *shrink <= max_flex_weight =>
                {
                    Ok(())
                }
                _ => Err(StyleThemeError::new(
                    StyleThemeErrorKind::InvalidValue,
                    "theme length exceeds the canonical style bounds",
                )),
            }
        }
        StyleValue::Fraction { denominator, .. } if *denominator > 0 => Ok(()),
        StyleValue::Fraction { .. } => Err(StyleThemeError::new(
            StyleThemeErrorKind::InvalidValue,
            "theme fraction denominator must be positive",
        )),
        StyleValue::SemanticColor(StyleSemanticColor::Token(name)) => {
            StyleTokenReference::named(name.clone()).map(|_| ())
        }
        StyleValue::SemanticColor(StyleSemanticColor::Ansi16(index)) if *index > 15 => {
            Err(StyleThemeError::new(
                StyleThemeErrorKind::InvalidValue,
                "ansi16 color index is outside 0..=15",
            ))
        }
        StyleValue::Text(text)
            if text.len() <= MAX_STYLE_THEME_VALUE_BYTES && !text.chars().any(char::is_control) =>
        {
            Ok(())
        }
        StyleValue::Text(_) => Err(StyleThemeError::new(
            StyleThemeErrorKind::InvalidValue,
            "theme text value exceeds its bound or contains a control character",
        )),
        StyleValue::Bytes(bytes) if bytes.len() <= MAX_STYLE_THEME_BYTES_VALUE => Ok(()),
        StyleValue::Bytes(_) => Err(StyleThemeError::new(
            StyleThemeErrorKind::InvalidValue,
            "theme byte value exceeds its bound",
        )),
        StyleValue::Enum(value)
            if value.len() <= MAX_STYLE_THEME_VALUE_BYTES
                && !value.chars().any(char::is_control) =>
        {
            Ok(())
        }
        StyleValue::Enum(_) => Err(StyleThemeError::new(
            StyleThemeErrorKind::InvalidValue,
            "theme enum value exceeds its bound or contains a control character",
        )),
        _ => Ok(()),
    }
}
