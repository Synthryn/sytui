use std::{collections::BTreeMap, str};

use super::*;

#[derive(Clone, Debug, Eq, PartialEq)]
enum JsonValue {
    Null,
    Bool(bool),
    Number(String),
    String(String),
    Array(Vec<Self>),
    Object(BTreeMap<String, Self>),
}

impl JsonValue {
    fn as_object_mut(&mut self) -> &mut BTreeMap<String, Self> {
        match self {
            Self::Object(value) => value,
            _ => panic!("manifest value is not an object"),
        }
    }

    fn as_array(&self) -> &[Self] {
        match self {
            Self::Array(value) => value,
            _ => panic!("manifest value is not an array"),
        }
    }

    fn as_str(&self) -> &str {
        match self {
            Self::String(value) => value,
            _ => panic!("manifest value is not a string"),
        }
    }

    fn as_u64(&self) -> u64 {
        match self {
            Self::Number(value) => value.parse().expect("manifest number is unsigned"),
            _ => panic!("manifest value is not a number"),
        }
    }
}

struct JsonParser<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> JsonParser<'a> {
    fn new(input: &'a str) -> Self {
        Self { bytes: input.as_bytes(), cursor: 0 }
    }

    fn parse(mut self) -> JsonValue {
        let value = self.value().expect("manifest JSON is valid");
        self.whitespace();
        assert_eq!(self.cursor, self.bytes.len(), "manifest has trailing bytes");
        value
    }

    fn value(&mut self) -> Result<JsonValue, &'static str> {
        self.whitespace();
        match self.bytes.get(self.cursor).copied() {
            Some(b'n') => self.literal(b"null", JsonValue::Null),
            Some(b't') => self.literal(b"true", JsonValue::Bool(true)),
            Some(b'f') => self.literal(b"false", JsonValue::Bool(false)),
            Some(b'"') => self.string().map(JsonValue::String),
            Some(b'[') => self.array(),
            Some(b'{') => self.object_value(),
            Some(byte) if byte == b'-' || byte.is_ascii_digit() => {
                self.number().map(JsonValue::Number)
            }
            _ => Err("invalid JSON value"),
        }
    }

    fn literal(&mut self, literal: &[u8], value: JsonValue) -> Result<JsonValue, &'static str> {
        if self.bytes.get(self.cursor..self.cursor + literal.len()) == Some(literal) {
            self.cursor += literal.len();
            Ok(value)
        } else {
            Err("invalid JSON literal")
        }
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn string(&mut self) -> Result<String, &'static str> {
        if self.bytes.get(self.cursor) != Some(&b'"') {
            return Err("JSON string is missing its opening quote");
        }
        self.cursor += 1;
        let mut output = String::new();
        while let Some(byte) = self.bytes.get(self.cursor).copied() {
            self.cursor += 1;
            match byte {
                b'"' => return Ok(output),
                b'\\' => {
                    let escaped = *self.bytes.get(self.cursor).ok_or("truncated JSON escape")?;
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
                                .bytes
                                .get(self.cursor..self.cursor + 4)
                                .ok_or("truncated JSON unicode escape")?;
                            self.cursor += 4;
                            let text = str::from_utf8(digits)
                                .map_err(|_| "invalid JSON unicode escape")?;
                            let code = u32::from_str_radix(text, 16)
                                .map_err(|_| "invalid JSON unicode escape")?;
                            output.push(char::from_u32(code).ok_or("invalid JSON scalar")?);
                        }
                        _ => return Err("invalid JSON escape"),
                    }
                }
                byte if byte < 0x20 => return Err("JSON string contains a control byte"),
                byte => {
                    let width = utf8_width(byte).ok_or("invalid UTF-8 in JSON string")?;
                    let start = self.cursor - 1;
                    let rest = self
                        .bytes
                        .get(start..start + width)
                        .ok_or("truncated UTF-8 in JSON string")?;
                    let text = str::from_utf8(rest).map_err(|_| "invalid UTF-8 in JSON string")?;
                    if width > 1 {
                        self.cursor += width - 1;
                    }
                    output.push_str(text);
                }
            }
        }
        Err("unterminated JSON string")
    }

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn number(&mut self) -> Result<String, &'static str> {
        let start = self.cursor;
        if self.bytes.get(self.cursor) == Some(&b'-') {
            self.cursor += 1;
        }
        match self.bytes.get(self.cursor) {
            Some(b'0') => self.cursor += 1,
            Some(byte) if byte.is_ascii_digit() => {
                while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                    self.cursor += 1;
                }
            }
            _ => return Err("invalid JSON number"),
        }
        if self.bytes.get(self.cursor) == Some(&b'.') {
            self.cursor += 1;
            let fraction = self.cursor;
            while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                self.cursor += 1;
            }
            if self.cursor == fraction {
                return Err("invalid JSON fraction");
            }
        }
        if self.bytes.get(self.cursor).is_some_and(|byte| *byte == b'e' || *byte == b'E') {
            self.cursor += 1;
            if self.bytes.get(self.cursor).is_some_and(|byte| *byte == b'+' || *byte == b'-') {
                self.cursor += 1;
            }
            let exponent = self.cursor;
            while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_digit) {
                self.cursor += 1;
            }
            if self.cursor == exponent {
                return Err("invalid JSON exponent");
            }
        }
        Ok(str::from_utf8(&self.bytes[start..self.cursor])
            .map_err(|_| "invalid JSON number")?
            .to_owned())
    }

    fn array(&mut self) -> Result<JsonValue, &'static str> {
        self.cursor += 1;
        let mut values = Vec::new();
        self.whitespace();
        if self.bytes.get(self.cursor) == Some(&b']') {
            self.cursor += 1;
            return Ok(JsonValue::Array(values));
        }
        loop {
            values.push(self.value()?);
            self.whitespace();
            match self.bytes.get(self.cursor).copied() {
                Some(b',') => self.cursor += 1,
                Some(b']') => {
                    self.cursor += 1;
                    return Ok(JsonValue::Array(values));
                }
                _ => return Err("JSON array is missing a separator"),
            }
        }
    }

    fn object_value(&mut self) -> Result<JsonValue, &'static str> {
        self.cursor += 1;
        let mut values = BTreeMap::new();
        self.whitespace();
        if self.bytes.get(self.cursor) == Some(&b'}') {
            self.cursor += 1;
            return Ok(JsonValue::Object(values));
        }
        loop {
            self.whitespace();
            let key = self.string()?;
            self.whitespace();
            if self.bytes.get(self.cursor) != Some(&b':') {
                return Err("JSON object is missing a colon");
            }
            self.cursor += 1;
            if values.insert(key, self.value()?).is_some() {
                return Err("duplicate JSON object key");
            }
            self.whitespace();
            match self.bytes.get(self.cursor).copied() {
                Some(b',') => self.cursor += 1,
                Some(b'}') => {
                    self.cursor += 1;
                    return Ok(JsonValue::Object(values));
                }
                _ => return Err("JSON object is missing a separator"),
            }
        }
    }

    fn whitespace(&mut self) {
        while self.bytes.get(self.cursor).is_some_and(u8::is_ascii_whitespace) {
            self.cursor += 1;
        }
    }
}

fn utf8_width(byte: u8) -> Option<usize> {
    match byte {
        0x00..=0x7f => Some(1),
        0xc2..=0xdf => Some(2),
        0xe0..=0xef => Some(3),
        0xf0..=0xf4 => Some(4),
        _ => None,
    }
}

fn manifest_object<'a>(value: &'a JsonValue, label: &str) -> &'a BTreeMap<String, JsonValue> {
    match value {
        JsonValue::Object(value) => value,
        _ => panic!("{label} is not an object"),
    }
}

fn manifest_string<'a>(value: &'a BTreeMap<String, JsonValue>, key: &str) -> &'a str {
    value.get(key).unwrap_or_else(|| panic!("manifest field {key:?} is missing")).as_str()
}

fn manifest_field<'a>(value: &'a BTreeMap<String, JsonValue>, key: &str) -> &'a JsonValue {
    value.get(key).unwrap_or_else(|| panic!("manifest field {key:?} is missing"))
}

fn manifest_string_array<'a>(value: &'a JsonValue, label: &str) -> Vec<&'a str> {
    value
        .as_array()
        .iter()
        .map(|entry| match entry {
            JsonValue::String(value) => value.as_str(),
            _ => panic!("{label} contains a non-string value"),
        })
        .collect()
}

fn manifest_number(value: u64) -> JsonValue {
    JsonValue::Number(value.to_string())
}

fn manifest_signed_number(value: i64) -> JsonValue {
    JsonValue::Number(value.to_string())
}

fn manifest_string_value(value: impl Into<String>) -> JsonValue {
    JsonValue::String(value.into())
}

fn manifest_object_value(fields: impl IntoIterator<Item = (&'static str, JsonValue)>) -> JsonValue {
    JsonValue::Object(fields.into_iter().map(|(key, value)| (key.to_owned(), value)).collect())
}

fn manifest_array(values: impl IntoIterator<Item = JsonValue>) -> JsonValue {
    JsonValue::Array(values.into_iter().collect())
}

fn value_json(value: &StyleValue) -> JsonValue {
    match value {
        StyleValue::Gradient(value) => manifest_object_value([
            ("kind", manifest_string_value("gradient")),
            (
                "value",
                value.as_ref().map_or(JsonValue::Null, |value| {
                    manifest_object_value([(
                        "stops",
                        manifest_array(value.stops().iter().map(|stop| {
                            manifest_object_value([
                                ("position", manifest_number(u64::from(stop.position()))),
                                ("color", rich_color_json(stop.color())),
                            ])
                        })),
                    )])
                }),
            ),
        ]),
        StyleValue::Shadow(value) => manifest_object_value([
            ("kind", manifest_string_value("shadow")),
            (
                "value",
                value.as_ref().map_or(JsonValue::Null, |value| {
                    manifest_object_value([
                        (
                            "offset",
                            manifest_object_value([
                                ("x", manifest_signed_number(i64::from(value.offset().x))),
                                ("y", manifest_signed_number(i64::from(value.offset().y))),
                            ]),
                        ),
                        ("blurRadius", manifest_number(u64::from(value.blur_radius()))),
                        ("spread", manifest_number(u64::from(value.spread()))),
                        ("color", rich_color_json(value.color())),
                    ])
                }),
            ),
        ]),
        StyleValue::Boolean(value) => manifest_object_value([
            ("kind", manifest_string_value("boolean")),
            ("value", JsonValue::Bool(*value)),
        ]),
        StyleValue::Integer(value) => manifest_object_value([
            ("kind", manifest_string_value("integer")),
            ("value", manifest_signed_number(*value)),
        ]),
        StyleValue::FixedPoint { raw, scale } => manifest_object_value([
            ("kind", manifest_string_value("fixed-point")),
            ("raw", manifest_signed_number(*raw)),
            ("scale", manifest_number(u64::from(*scale))),
        ]),
        StyleValue::Fraction { numerator, denominator } => manifest_object_value([
            ("kind", manifest_string_value("fraction")),
            ("numerator", manifest_signed_number(*numerator)),
            ("denominator", manifest_number(*denominator)),
        ]),
        StyleValue::Length(value) => manifest_object_value([
            ("kind", manifest_string_value("length")),
            ("value", length_json(*value)),
        ]),
        StyleValue::Color(value) => manifest_object_value([
            ("kind", manifest_string_value("color")),
            (
                "value",
                manifest_object_value([
                    ("red", manifest_number(u64::from(value.red))),
                    ("green", manifest_number(u64::from(value.green))),
                    ("blue", manifest_number(u64::from(value.blue))),
                    ("alpha", manifest_number(u64::from(value.alpha))),
                ]),
            ),
        ]),
        StyleValue::SemanticColor(color) => manifest_object_value([
            ("kind", manifest_string_value("semantic-color")),
            ("value", semantic_color_json(color)),
        ]),
        StyleValue::Text(value) => manifest_object_value([
            ("kind", manifest_string_value("text")),
            ("value", manifest_string_value(value.clone())),
        ]),
        StyleValue::Bytes(value) => manifest_object_value([
            ("kind", manifest_string_value("bytes")),
            ("value", manifest_array(value.iter().map(|value| manifest_number(u64::from(*value))))),
        ]),
        StyleValue::Enum(value) => manifest_object_value([
            ("kind", manifest_string_value("enum")),
            ("value", manifest_string_value(value.clone())),
        ]),
    }
}

fn rich_color_json(value: &crate::StylePaintColor) -> JsonValue {
    match value {
        crate::StylePaintColor::Rgba(color) => manifest_object_value([
            ("kind", manifest_string_value("rgba")),
            ("red", manifest_number(u64::from(color.red))),
            ("green", manifest_number(u64::from(color.green))),
            ("blue", manifest_number(u64::from(color.blue))),
            ("alpha", manifest_number(u64::from(color.alpha))),
        ]),
        crate::StylePaintColor::Semantic(color) => semantic_color_json(color),
    }
}

fn semantic_color_json(color: &StyleSemanticColor) -> JsonValue {
    let (kind, field, value) = match color {
        StyleSemanticColor::TerminalDefault => return manifest_string_value("terminal-default"),
        StyleSemanticColor::Token(name) => ("token", "name", manifest_string_value(name)),
        StyleSemanticColor::Ansi16(index) => {
            ("ansi16", "index", manifest_number(u64::from(*index)))
        }
        StyleSemanticColor::Ansi256(index) => {
            ("ansi256", "index", manifest_number(u64::from(*index)))
        }
    };
    manifest_object_value([("kind", manifest_string_value(kind)), (field, value)])
}

fn length_json(value: LayoutLength) -> JsonValue {
    match value {
        LayoutLength::Fixed(value) => manifest_object_value([
            ("kind", manifest_string_value("fixed")),
            ("value", manifest_number(u64::from(value))),
        ]),
        LayoutLength::Percent(value) => manifest_object_value([
            ("kind", manifest_string_value("percent")),
            ("value", manifest_number(u64::from(value))),
        ]),
        LayoutLength::Auto => manifest_object_value([("kind", manifest_string_value("auto"))]),
        LayoutLength::Flex { grow, shrink } => manifest_object_value([
            ("kind", manifest_string_value("flex")),
            ("grow", manifest_number(u64::from(grow))),
            ("shrink", manifest_number(u64::from(shrink))),
        ]),
    }
}

fn schema_json(value_type: &StyleValueType) -> JsonValue {
    match value_type {
        StyleValueType::Boolean
        | StyleValueType::Color
        | StyleValueType::SemanticColor
        | StyleValueType::Gradient
        | StyleValueType::Shadow => manifest_object_value([]),
        StyleValueType::Integer { min, max } => manifest_object_value([
            ("min", manifest_signed_number(*min)),
            ("max", manifest_signed_number(*max)),
        ]),
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => manifest_object_value([
            ("scale", manifest_number(u64::from(*scale))),
            ("minRaw", manifest_signed_number(*min_raw)),
            ("maxRaw", manifest_signed_number(*max_raw)),
        ]),
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => {
            manifest_object_value([
                ("maxDenominator", manifest_number(*max_denominator)),
                ("minNumerator", manifest_signed_number(*min_numerator)),
                ("maxNumerator", manifest_signed_number(*max_numerator)),
            ])
        }
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => {
            manifest_object_value([
                ("maxFixed", manifest_number(u64::from(*max_fixed))),
                ("maxPercent", manifest_number(u64::from(*max_percent))),
                ("maxFlexWeight", manifest_number(u64::from(*max_flex_weight))),
            ])
        }
        StyleValueType::Text { max_bytes } | StyleValueType::Bytes { max_bytes } => {
            manifest_object_value([("maxBytes", manifest_number(u64::from(*max_bytes)))])
        }
        StyleValueType::Enum { values } => manifest_object_value([(
            "values",
            manifest_array(values.iter().cloned().map(JsonValue::String)),
        )]),
    }
}

fn catalog_entry_json(entry: &StyleCatalogEntry) -> JsonValue {
    let mut fields = BTreeMap::new();
    fields.insert("id".to_owned(), manifest_number(u64::from(entry.id().get())));
    fields.insert("namespace".to_owned(), manifest_string_value(entry.namespace()));
    fields.insert("name".to_owned(), manifest_string_value(entry.name()));
    fields.insert("family".to_owned(), manifest_string_value(entry.family().as_str()));
    fields
        .insert("valueKind".to_owned(), manifest_string_value(entry.value_type().kind().as_str()));
    fields.insert("default".to_owned(), value_json(entry.initial_value()));
    fields.insert(
        "inheritance".to_owned(),
        manifest_string_value(match entry.inheritance() {
            StyleInheritance::Inherited => "inherited",
            StyleInheritance::NotInherited => "not-inherited",
        }),
    );
    fields.insert("invalidation".to_owned(), manifest_string_value(entry.invalidation().as_str()));
    fields.insert(
        "invalidationFlags".to_owned(),
        manifest_array(entry.invalidation_flags().map(manifest_string_value)),
    );
    fields.insert("fallback".to_owned(), manifest_string_value(entry.fallback().as_str()));
    fields.insert("support".to_owned(), manifest_string_value(entry.support().as_str()));
    if let Some(reason) = entry.unsupported_reason() {
        fields.insert("unsupportedReason".to_owned(), manifest_string_value(reason));
    }
    fields.insert("valuePolicy".to_owned(), manifest_string_value(entry.value_policy().as_str()));
    fields.insert("schema".to_owned(), schema_json(entry.value_type()));
    fields.insert("capability".to_owned(), manifest_string_value(entry.capability().as_str()));
    fields.insert("degradation".to_owned(), manifest_string_value(entry.degradation().as_str()));
    fields
        .insert("degradationReason".to_owned(), manifest_string_value(entry.degradation_reason()));
    fields.insert("richOutcome".to_owned(), manifest_string_value(entry.rich_outcome().as_str()));
    fields.insert("cellOutcome".to_owned(), manifest_string_value(entry.cell_outcome().as_str()));
    fields.insert("degradationCode".to_owned(), manifest_string_value(entry.degradation_code()));
    fields.insert("access".to_owned(), manifest_string_value(entry.access().as_str()));
    fields.insert("dependency".to_owned(), manifest_string_value(entry.dependency().as_str()));
    fields
        .insert("unknownPolicy".to_owned(), manifest_string_value(entry.unknown_policy().as_str()));
    fields.insert("generation".to_owned(), manifest_string_value(entry.generation().as_str()));
    if let Some(color) = entry.semantic_color() {
        fields.insert("semanticColor".to_owned(), manifest_string_value(color.manifest_value()));
    }
    JsonValue::Object(fields)
}

fn variant_json(variant: StyleVariantContract) -> JsonValue {
    let mut fields = BTreeMap::new();
    fields.insert("prefix".to_owned(), manifest_string_value(variant.prefix()));
    fields.insert("property".to_owned(), manifest_string_value(variant.property()));
    fields.insert("dependency".to_owned(), manifest_string_value(variant.dependency().as_str()));
    fields.insert(
        "requiredCapability".to_owned(),
        manifest_string_value(variant.required_capability().as_str()),
    );
    fields.insert("exactTier".to_owned(), JsonValue::Bool(variant.requires_exact_tier()));
    fields.insert(
        "unknownPolicy".to_owned(),
        manifest_string_value(variant.unknown_policy().as_str()),
    );
    fields.insert("generation".to_owned(), manifest_string_value(variant.generation().as_str()));
    fields.insert("supported".to_owned(), JsonValue::Bool(variant.is_supported()));
    if let Some(reason) = variant.support_reason() {
        fields.insert("supportReason".to_owned(), manifest_string_value(reason));
    }
    fields.insert(
        "dependencies".to_owned(),
        manifest_array(variant.dependencies().iter().map(|value| manifest_string_value(*value))),
    );
    JsonValue::Object(fields)
}

fn exact_keys(value: &BTreeMap<String, JsonValue>, expected: &[&str], label: &str) {
    let mut actual = value.keys().map(String::as_str).collect::<Vec<_>>();
    let mut expected = expected.to_vec();
    actual.sort_unstable();
    expected.sort_unstable();
    assert_eq!(actual, expected, "{label} fields differ");
}

fn canonical_json(value: &JsonValue) -> String {
    match value {
        JsonValue::Null => String::from("null"),
        JsonValue::Bool(value) => value.to_string(),
        JsonValue::Number(value) => value.clone(),
        JsonValue::String(value) => super::json_string(value),
        JsonValue::Array(values) => {
            format!("[{}]", values.iter().map(canonical_json).collect::<Vec<_>>().join(","))
        }
        JsonValue::Object(values) => format!(
            "{{{}}}",
            values
                .iter()
                .map(|(key, value)| {
                    format!("{}:{}", super::json_string(key), canonical_json(value))
                })
                .collect::<Vec<_>>()
                .join(",")
        ),
    }
}

fn without_manifest_digest(value: &JsonValue) -> JsonValue {
    let mut value = value.clone();
    let object = value.as_object_mut();
    object.remove("manifestDigest");
    value
}

fn manifest_digest_payload(value: &JsonValue) -> JsonValue {
    let mut value = without_manifest_digest(value);
    value.as_object_mut().remove("vectors");
    value
}

fn decode_hex(value: &str) -> Vec<u8> {
    assert_eq!(value.len() % 2, 0, "golden hex has an odd length");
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
