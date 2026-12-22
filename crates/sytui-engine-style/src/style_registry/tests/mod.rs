use super::*;
use crate::test_sha256::sha256_hex;
use crate::{LayoutLength, PaintColor};
use std::{fmt::Write as _, str};

const MANIFEST: &str = include_str!("../../../../../spec/sytui/styleir-registry.json");

#[derive(Clone, Debug, Eq, PartialEq)]
enum JsonValue {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<Self>),
    Object(std::collections::BTreeMap<String, Self>),
}

impl JsonValue {
    fn as_object(&self) -> Option<&std::collections::BTreeMap<String, Self>> {
        match self {
            Self::Object(value) => Some(value),
            _ => None,
        }
    }

    fn as_object_mut(&mut self) -> Option<&mut std::collections::BTreeMap<String, Self>> {
        match self {
            Self::Object(value) => Some(value),
            _ => None,
        }
    }

    fn as_array(&self) -> Option<&[Self]> {
        match self {
            Self::Array(value) => Some(value),
            _ => None,
        }
    }

    fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(value) => Some(value),
            _ => None,
        }
    }

    fn as_u64(&self) -> Option<u64> {
        match self {
            Self::Number(value) => value.parse().ok(),
            _ => None,
        }
    }
}

struct JsonParser<'a> {
    input: &'a [u8],
    cursor: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self { input: input.as_bytes(), cursor: 0 }
    }

    fn parse(mut self) -> Result<JsonValue, String> {
        let value = self.value()?;
        self.whitespace();
        if self.cursor != self.input.len() {
            return Err("trailing JSON bytes".to_owned());
        }
        Ok(value)
    }

    fn value(&mut self) -> Result<JsonValue, String> {
        self.whitespace();
        match self.input.get(self.cursor).copied() {
            Some(b'n') => self.literal(b"null", JsonValue::Null),
            Some(b't') => self.literal(b"true", JsonValue::Bool(true)),
            Some(b'f') => self.literal(b"false", JsonValue::Bool(false)),
            Some(b'"') => self.string().map(JsonValue::String),
            Some(b'[') => self.array(),
            Some(b'{') => self.object_value(),
            Some(byte) if byte == b'-' || byte.is_ascii_digit() => {
                self.number().map(JsonValue::Number)
            }
            _ => Err("invalid JSON value".to_owned()),
        }
    }

    fn literal(&mut self, literal: &[u8], value: JsonValue) -> Result<JsonValue, String> {
        if self.input.get(self.cursor..self.cursor + literal.len()) == Some(literal) {
            self.cursor += literal.len();
            Ok(value)
        } else {
            Err("invalid JSON literal".to_owned())
        }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn string(&mut self) -> Result<String, String> {
        if self.input.get(self.cursor) != Some(&b'"') {
            return Err("JSON string is missing its opening quote".to_owned());
        }
        self.cursor += 1;
        let mut output = String::new();
        while let Some(byte) = self.input.get(self.cursor).copied() {
            self.cursor += 1;
            match byte {
                b'"' => return Ok(output),
                b'\\' => {
                    let escaped = self
                        .input
                        .get(self.cursor)
                        .copied()
                        .ok_or_else(|| "truncated JSON escape".to_owned())?;
                    self.cursor += 1;
                    match escaped {
                        b'"' => output.push('"'),
                        b'\\' => output.push('\\'),
                        b'/' => output.push('/'),
                        b'b' => output.push('\u{0008}'),
                        b'f' => output.push('\u{000c}'),
                        b'n' => output.push('\n'),
                        b'r' => output.push('\r'),
                        b't' => output.push('\t'),
                        b'u' => {
                            let digits = self
                                .input
                                .get(self.cursor..self.cursor + 4)
                                .ok_or_else(|| "truncated JSON unicode escape".to_owned())?;
                            self.cursor += 4;
                            let text = str::from_utf8(digits)
                                .map_err(|_| "invalid JSON unicode escape".to_owned())?;
                            let code = u32::from_str_radix(text, 16)
                                .map_err(|_| "invalid JSON unicode escape".to_owned())?;
                            let character = char::from_u32(code)
                                .ok_or_else(|| "invalid JSON unicode scalar".to_owned())?;
                            output.push(character);
                        }
                        _ => return Err("invalid JSON escape".to_owned()),
                    }
                }
                byte if byte < 0x20 => {
                    return Err("JSON string contains a control byte".to_owned());
                }
                byte => {
                    let length = byte_utf8_width(byte)
                        .ok_or_else(|| "invalid UTF-8 in JSON string".to_owned())?;
                    if length > 1 {
                        let rest = self
                            .input
                            .get(self.cursor..self.cursor + length - 1)
                            .ok_or_else(|| "truncated UTF-8 in JSON string".to_owned())?;
                        self.cursor += length - 1;
                        let mut bytes = Vec::with_capacity(length);
                        bytes.push(byte);
                        bytes.extend_from_slice(rest);
                        output.push_str(
                            str::from_utf8(&bytes)
                                .map_err(|_| "invalid UTF-8 in JSON string".to_owned())?,
                        );
                    } else {
                        output.push(char::from(byte));
                    }
                }
            }
        }
        Err("unterminated JSON string".to_owned())
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn number(&mut self) -> Result<String, String> {
        let start = self.cursor;
        if self.input.get(self.cursor) == Some(&b'-') {
            self.cursor += 1;
        }
        match self.input.get(self.cursor) {
            Some(b'0') => self.cursor += 1,
            Some(byte) if byte.is_ascii_digit() => {
                while self.input.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                    self.cursor += 1;
                }
            }
            _ => return Err("invalid JSON number".to_owned()),
        }
        if self.input.get(self.cursor) == Some(&b'.') {
            self.cursor += 1;
            let fraction_start = self.cursor;
            while self.input.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                self.cursor += 1;
            }
            if self.cursor == fraction_start {
                return Err("invalid JSON fraction".to_owned());
            }
        }
        if self.input.get(self.cursor).is_some_and(|byte| *byte == b'e' || *byte == b'E') {
            self.cursor += 1;
            if self.input.get(self.cursor).is_some_and(|byte| *byte == b'+' || *byte == b'-') {
                self.cursor += 1;
            }
            let exponent_start = self.cursor;
            while self.input.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                self.cursor += 1;
            }
            if self.cursor == exponent_start {
                return Err("invalid JSON exponent".to_owned());
            }
        }
        Ok(str::from_utf8(&self.input[start..self.cursor])
            .map_err(|_| "invalid JSON number".to_owned())?
            .to_owned())
    }

    fn array(&mut self) -> Result<JsonValue, String> {
        self.cursor += 1;
        let mut values = Vec::new();
        self.whitespace();
        if self.input.get(self.cursor) == Some(&b']') {
            self.cursor += 1;
            return Ok(JsonValue::Array(values));
        }
        loop {
            values.push(self.value()?);
            self.whitespace();
            match self.input.get(self.cursor).copied() {
                Some(b',') => {
                    self.cursor += 1;
                }
                Some(b']') => {
                    self.cursor += 1;
                    return Ok(JsonValue::Array(values));
                }
                _ => return Err("JSON array is missing a separator".to_owned()),
            }
        }
    }

    fn object_value(&mut self) -> Result<JsonValue, String> {
        self.cursor += 1;
        let mut values = std::collections::BTreeMap::new();
        self.whitespace();
        if self.input.get(self.cursor) == Some(&b'}') {
            self.cursor += 1;
            return Ok(JsonValue::Object(values));
        }
        loop {
            self.whitespace();
            let key = self.string()?;
            self.whitespace();
            if self.input.get(self.cursor) != Some(&b':') {
                return Err("JSON object is missing a colon".to_owned());
            }
            self.cursor += 1;
            let value = self.value()?;
            if values.insert(key, value).is_some() {
                return Err("duplicate JSON object key".to_owned());
            }
            self.whitespace();
            match self.input.get(self.cursor).copied() {
                Some(b',') => self.cursor += 1,
                Some(b'}') => {
                    self.cursor += 1;
                    return Ok(JsonValue::Object(values));
                }
                _ => return Err("JSON object is missing a separator".to_owned()),
            }
        }
    }

    fn whitespace(&mut self) {
        while self.input.get(self.cursor).is_some_and(u8::is_ascii_whitespace) {
            self.cursor += 1;
        }
    }
}

fn byte_utf8_width(byte: u8) -> Option<usize> {
    match byte {
        0x00..=0x7f => Some(1),
        0xc2..=0xdf => Some(2),
        0xe0..=0xef => Some(3),
        0xf0..=0xf4 => Some(4),
        _ => None,
    }
}

fn manifest() -> JsonValue {
    JsonParser::new(MANIFEST).parse().expect("StyleIR registry manifest is valid JSON")
}

fn object<'a>(
    value: &'a JsonValue,
    label: &str,
) -> &'a std::collections::BTreeMap<String, JsonValue> {
    value.as_object().expect(label)
}

fn string_field<'a>(
    value: &'a std::collections::BTreeMap<String, JsonValue>,
    key: &str,
) -> &'a str {
    value[key].as_str().expect("manifest field is a string")
}

fn number_field(value: &std::collections::BTreeMap<String, JsonValue>, key: &str) -> u64 {
    value[key].as_u64().expect("manifest field is an unsigned number")
}

fn string_array<'a>(value: &'a JsonValue, label: &str) -> Vec<&'a str> {
    value
        .as_array()
        .expect(label)
        .iter()
        .map(|entry| entry.as_str().expect("manifest array entry is a string"))
        .collect()
}

fn exact_keys(value: &JsonValue, expected: &[&str], label: &str) {
    let mut actual = object(value, label).keys().map(String::as_str).collect::<Vec<_>>();
    let mut expected = expected.to_vec();
    actual.sort_unstable();
    expected.sort_unstable();
    assert_eq!(actual, expected, "{label} fields differ");
}

fn decode_hex(value: &str) -> Vec<u8> {
    assert_eq!(value.len() % 2, 0, "hex vector has an odd length");
    assert_eq!(value, value.to_ascii_lowercase(), "hex vector is not canonical lowercase");
    value
        .as_bytes()
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| {
            let high = char::from(pair[0]).to_digit(16).expect("hex high nibble");
            let low = char::from(pair[1]).to_digit(16).expect("hex low nibble");
            u8::try_from((high << 4) | low).expect("hex byte")
        })
        .collect()
}

fn canonical_json(value: &JsonValue) -> String {
    match value {
        JsonValue::Null => String::from("null"),
        JsonValue::Bool(value) => value.to_string(),
        JsonValue::Number(value) => value.clone(),
        JsonValue::String(value) => super::metadata::json_string(value),
        JsonValue::Array(values) => {
            format!("[{}]", values.iter().map(canonical_json).collect::<Vec<_>>().join(","))
        }
        JsonValue::Object(values) => {
            format!(
                "{{{}}}",
                values
                    .iter()
                    .map(|(key, value)| format!(
                        "{}:{}",
                        super::metadata::json_string(key),
                        canonical_json(value)
                    ))
                    .collect::<Vec<_>>()
                    .join(",")
            )
        }
    }
}

fn without_manifest_digest(value: &JsonValue) -> JsonValue {
    let mut value = value.clone();
    value.as_object_mut().expect("manifest root object").remove("manifestDigest");
    value
}

fn core_entry(
    id: u32,
    name: &str,
    schema: StyleValueType,
    value: StyleValue,
) -> StyleRegistryEntry {
    StyleRegistryEntry::new(
        StylePropertyId::new(id).expect("id"),
        STYLE_CORE_NAMESPACE,
        name,
        schema,
        value,
        StyleInheritance::NotInherited,
        StyleFallbackCategory::Cell,
    )
    .expect("entry")
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut output, byte| {
        write!(output, "{byte:02x}").expect("writing to a String cannot fail");
        output
    })
}

fn golden_gradient() -> StyleValue {
    StyleValue::Gradient(Some(
        StyleGradient::try_new(vec![
            StyleGradientStop::try_new(0, StyleSemanticColor::TerminalDefault.into())
                .expect("default"),
            StyleGradientStop::try_new(
                0,
                StyleSemanticColor::token("accent").expect("token").into(),
            )
            .expect("themed"),
            StyleGradientStop::try_new(10_000, PaintColor::rgba(1, 2, 3, 4).into()).expect("rgba"),
            StyleGradientStop::try_new(10_000, StyleSemanticColor::Ansi16(12).into())
                .expect("ansi16"),
            StyleGradientStop::try_new(10_000, StyleSemanticColor::Ansi256(200).into())
                .expect("ansi256"),
        ])
        .expect("gradient"),
    ))
}

fn golden_shadow() -> StyleValue {
    StyleValue::Shadow(Some(
        StyleShadow::try_new(
            crate::PaintPoint::new(-1, 2),
            3,
            4,
            StyleSemanticColor::token("shade").expect("token").into(),
        )
        .expect("shadow"),
    ))
}

fn golden_registry() -> StyleRegistry {
    let extension_id = STYLE_PROPERTY_ID_EXTENSION_MIN + 1;
    StyleRegistry::new(
        CURRENT_STYLE_REGISTRY_REVISION,
        [
            core_entry(1, "enabled", StyleValueType::Boolean, StyleValue::Boolean(false)),
            core_entry(
                2,
                "integer",
                StyleValueType::integer(-10, 10).expect("integer"),
                StyleValue::Integer(-3),
            ),
            core_entry(
                3,
                "fixed",
                StyleValueType::fixed_point(3, -10_000, 10_000).expect("fixed"),
                StyleValue::fixed_point(1_234, 3),
            ),
            core_entry(
                4,
                "fraction",
                StyleValueType::fraction(100, -100, 100).expect("fraction"),
                StyleValue::fraction(-3, 7),
            ),
            core_entry(
                5,
                "width",
                StyleValueType::length(),
                StyleValue::Length(LayoutLength::Percent(5_000)),
            ),
            core_entry(
                6,
                "color",
                StyleValueType::Color,
                StyleValue::Color(PaintColor::rgba(1, 2, 3, 4)),
            ),
            core_entry(
                7,
                "label",
                StyleValueType::text(32).expect("text"),
                StyleValue::text("hello"),
            ),
            core_entry(
                8,
                "bytes",
                StyleValueType::bytes(4).expect("bytes"),
                StyleValue::bytes([1, 2, 3]),
            ),
            core_entry(
                9,
                "mode",
                StyleValueType::enumeration(["off", "on"]).expect("enum"),
                StyleValue::enum_member("on"),
            ),
            core_entry(
                10,
                "semantic-color",
                StyleValueType::SemanticColor,
                StyleValue::SemanticColor(StyleSemanticColor::token("accent").expect("token")),
            ),
            core_entry(11, "gradient", StyleValueType::Gradient, golden_gradient()),
            core_entry(12, "shadow", StyleValueType::Shadow, golden_shadow()),
            core_entry(13, "gradient-none", StyleValueType::Gradient, StyleValue::Gradient(None)),
            core_entry(14, "shadow-none", StyleValueType::Shadow, StyleValue::Shadow(None)),
            StyleRegistryEntry::new(
                StylePropertyId::new(extension_id).expect("extension id"),
                "plugin.alpha",
                "enabled",
                StyleValueType::Boolean,
                StyleValue::Boolean(true),
                StyleInheritance::Inherited,
                StyleFallbackCategory::EnhancedCell,
            )
            .expect("extension"),
        ],
        [StyleExtensionRange::new("plugin.alpha", extension_id, extension_id + 1).expect("range")],
    )
    .expect("golden registry")
}

mod behavior;
mod frontend;
