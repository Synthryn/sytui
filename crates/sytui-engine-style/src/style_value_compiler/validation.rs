//! Validation of utility values against the schema and support the catalog declares.

use crate::{
    ByteSpan, LayoutLength, MAX_CLASS_NAME_LENGTH, StyleCatalogEntry, StyleCatalogValuePolicy,
    StyleExtensionError, StyleExtensionErrorKind, StyleLength, StylePropertyId, StyleValueType,
    UtilityParseError, UtilityToken,
};

use super::{
    compilation::StyleValueCompiler,
    model::{MAX_STYLE_VALUE_FUNCTION_DEPTH, StyleValueCompileError, StyleValueCompileErrorKind},
    parsing::function_nesting,
};

// These inventory spellings are canonical unsupported variants even though
// the Rust catalog has no executable contract for them.
const MAPPED_UNSUPPORTED_VARIANTS_WITHOUT_CATALOG_CONTRACT: &[&str] =
    &["first-letter", "first-line", "placeholder"];

pub(super) fn validate_property_value_source(
    raw: &str,
    source: ByteSpan,
    property: StylePropertyId,
) -> Result<(), StyleValueCompileError> {
    if raw.len() > MAX_CLASS_NAME_LENGTH {
        return Err(compile_error(
            StyleValueCompileErrorKind::LimitExceeded,
            source,
            Some(property),
            raw.len().to_string(),
            "style value source exceeds its byte limit",
        ));
    }
    let nesting = function_nesting(raw);
    if nesting > MAX_STYLE_VALUE_FUNCTION_DEPTH {
        return Err(compile_error(
            StyleValueCompileErrorKind::LimitExceeded,
            source,
            Some(property),
            nesting.to_string(),
            "style value function nesting exceeds its limit",
        ));
    }
    Ok(())
}

impl<'a> StyleValueCompiler<'a> {
    pub(super) fn validate_extensions(&self, span: ByteSpan) -> Result<(), StyleValueCompileError> {
        if let Some(extensions) = self.extensions {
            extensions
                .validate_against(self.catalog)
                .map_err(|error| extension_error(&error, span, None, "style extension registry"))?;
        }
        Ok(())
    }
    pub(super) fn entry(
        &self,
        token: &UtilityToken,
        property: StylePropertyId,
    ) -> Result<&'a StyleCatalogEntry, StyleValueCompileError> {
        self.entry_for_property(property, token.body_span())
    }

    pub(super) fn entry_for_property(
        &self,
        property: StylePropertyId,
        source: ByteSpan,
    ) -> Result<&'a StyleCatalogEntry, StyleValueCompileError> {
        let entry = self.catalog.get(property).ok_or_else(|| {
            compile_error(
                StyleValueCompileErrorKind::UnknownProperty,
                source,
                None,
                property.get().to_string(),
                "utility property is absent from the style catalog",
            )
        })?;
        if !entry.is_supported() {
            return Err(compile_error(
                StyleValueCompileErrorKind::UnsupportedProperty,
                source,
                Some(entry.id()),
                entry.name(),
                "style catalog property is an explicit unsupported boundary",
            ));
        }
        if !entry.is_authorable() {
            return Err(compile_error(
                StyleValueCompileErrorKind::ContextOnlyProperty,
                source,
                Some(entry.id()),
                entry.name(),
                "context-only style properties cannot be authored by utilities",
            ));
        }
        Ok(entry)
    }

    pub(super) fn validate_variants(
        &self,
        token: &UtilityToken,
        alias_origin_span: Option<ByteSpan>,
    ) -> Result<(), StyleValueCompileError> {
        for prefix in token.prefixes() {
            let name = prefix.unescaped();
            let span = alias_origin_span.unwrap_or(prefix.span());
            let contracts = self.catalog.variant_contracts();
            let contract =
                contracts.iter().find(|contract| contract.prefix() == name).or_else(|| {
                    contracts
                        .iter()
                        .find(|contract| variant_matches_pattern(contract.prefix(), &name))
                });
            if let Some(contract) = contract.filter(|contract| !contract.is_supported()) {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedProperty,
                    span,
                    None,
                    &name,
                    contract
                        .support_reason()
                        .unwrap_or("style variant has no supported terminal route"),
                ));
            }
            if contract.is_none()
                && MAPPED_UNSUPPORTED_VARIANTS_WITHOUT_CATALOG_CONTRACT.contains(&name.as_str())
            {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedProperty,
                    span,
                    None,
                    &name,
                    "style variant has no supported terminal route",
                ));
            }
            if contract.is_none() {
                let nested_contract = name.strip_prefix("not-").and_then(|nested| {
                    contracts.iter().find(|candidate| {
                        candidate.prefix() == nested
                            || variant_matches_pattern(candidate.prefix(), nested)
                    })
                });
                if nested_contract.is_some() {
                    return Err(compile_error(
                        StyleValueCompileErrorKind::UnsupportedProperty,
                        span,
                        None,
                        &name,
                        "style variant has no supported terminal route",
                    ));
                }
            }
            let supported = contract.is_some_and(|contract| contract.is_supported());
            let unsupported_container = name.strip_prefix('@').is_some_and(|condition| {
                condition == "container"
                    || condition.starts_with("container-")
                    || condition.starts_with("cq-")
            });
            let custom = self
                .extensions
                .map(|extensions| extensions.validate_variant(self.catalog, &name))
                .transpose()
                .map_err(|error| extension_error(&error, span, None, &name))?
                .unwrap_or(false);
            if (!supported && !custom) || unsupported_container {
                return Err(compile_error(
                    StyleValueCompileErrorKind::InvalidVariant,
                    span,
                    None,
                    &name,
                    "utility variant is not admitted by the style catalog",
                ));
            }
        }
        Ok(())
    }
}

pub(super) fn unsupported_utility_property(body: &str) -> Option<&'static str> {
    match body {
        "block" | "hidden" | "inline" | "inline-block" | "inline-flex" | "inline-grid" | "flex"
        | "grid" | "flow-root" => Some("display"),
        "visible" | "invisible" | "sr-only" | "not-sr-only" => Some("visibility"),
        "static" | "relative" | "absolute" | "fixed" | "sticky" => Some("position"),
        _ => None,
    }
}

fn variant_matches_pattern(pattern: &str, value: &str) -> bool {
    let mut pattern_cursor = 0;
    let mut value_cursor = 0;
    while pattern_cursor < pattern.len() {
        let Some(relative_open) = pattern[pattern_cursor..].find('<') else {
            return value[value_cursor..] == pattern[pattern_cursor..];
        };
        let open = pattern_cursor + relative_open;
        let literal = &pattern[pattern_cursor..open];
        if !value[value_cursor..].starts_with(literal) {
            return false;
        }
        value_cursor += literal.len();
        let Some(relative_close) = pattern[open..].find('>') else {
            return false;
        };
        let close = open + relative_close;
        let Some(relative_next_open) = pattern[close + 1..].find('<') else {
            let suffix = &pattern[close + 1..];
            let remaining = &value[value_cursor..];
            if !remaining.ends_with(suffix) {
                return false;
            }
            let captured = &remaining[..remaining.len() - suffix.len()];
            return !captured.is_empty();
        };
        let next_open = close + 1 + relative_next_open;
        let next_literal = &pattern[close + 1..next_open];
        let Some(next_literal_start) = value[value_cursor..].find(next_literal) else {
            return false;
        };
        if next_literal_start == 0 {
            return false;
        }
        value_cursor += next_literal_start + next_literal.len();
        pattern_cursor = next_open;
    }
    value_cursor == value.len()
}

pub(super) fn hint_matches_schema(hint: &str, schema: &StyleValueType) -> bool {
    match hint {
        "length" | "percentage" => matches!(schema, StyleValueType::Length { .. }),
        "color" => matches!(schema, StyleValueType::Color | StyleValueType::SemanticColor),
        "number" => matches!(
            schema,
            StyleValueType::Integer { .. }
                | StyleValueType::FixedPoint { .. }
                | StyleValueType::Fraction { .. }
        ),
        "integer" => matches!(schema, StyleValueType::Integer { .. }),
        "list" => matches!(schema, StyleValueType::Text { .. }),
        _ => false,
    }
}

pub(super) fn dynamic_value_allowed(entry: &StyleCatalogEntry) -> bool {
    match entry.value_type() {
        StyleValueType::Length { .. } | StyleValueType::Text { .. } => {
            matches!(entry.value_policy(), StyleCatalogValuePolicy::Registry)
        }
        StyleValueType::Bytes { .. } => false,
        _ => true,
    }
}

pub(super) fn validate_length_schema(
    length: &StyleLength,
    max_fixed: u32,
    max_percent: u32,
    max_flex_weight: u32,
) -> Result<(), String> {
    match length {
        StyleLength::Layout(LayoutLength::Fixed(value)) if *value <= max_fixed => Ok(()),
        StyleLength::Layout(LayoutLength::Fixed(_)) => {
            Err("cell length exceeds the property schema".to_owned())
        }
        StyleLength::Layout(LayoutLength::Percent(value)) if *value <= max_percent => Ok(()),
        StyleLength::Layout(LayoutLength::Percent(_)) => {
            Err("percentage exceeds the property schema".to_owned())
        }
        StyleLength::Layout(LayoutLength::Flex { grow, shrink })
            if *grow <= max_flex_weight && *shrink <= max_flex_weight =>
        {
            Ok(())
        }
        StyleLength::Layout(LayoutLength::Flex { .. }) => {
            Err("fraction length exceeds the property schema".to_owned())
        }
        StyleLength::Layout(LayoutLength::Auto) => Ok(()),
        StyleLength::PixelLogical(value) if *value <= max_fixed => Ok(()),
        StyleLength::PixelLogical(_) => Err("logical pixels exceed the property schema".to_owned()),
        StyleLength::Viewport { basis_points, .. }
        | StyleLength::Container { basis_points, .. }
            if *basis_points <= max_percent =>
        {
            Ok(())
        }
        StyleLength::Viewport { .. } | StyleLength::Container { .. } => {
            Err("relative percentage exceeds the property schema".to_owned())
        }
        StyleLength::MinMax { minimum, maximum } => {
            validate_length_schema(minimum, max_fixed, max_percent, max_flex_weight)?;
            validate_length_schema(maximum, max_fixed, max_percent, max_flex_weight)
        }
    }
}

pub(super) fn compile_error(
    kind: StyleValueCompileErrorKind,
    span: ByteSpan,
    property: Option<StylePropertyId>,
    offending: impl Into<String>,
    detail: impl Into<String>,
) -> StyleValueCompileError {
    StyleValueCompileError::new(kind, span, property, offending, detail)
}

pub(super) fn extension_error(
    error: &StyleExtensionError,
    span: ByteSpan,
    property: Option<StylePropertyId>,
    offending: &str,
) -> StyleValueCompileError {
    let kind = match error.kind() {
        StyleExtensionErrorKind::IncompatibleRevision => {
            StyleValueCompileErrorKind::ExtensionRevision
        }
        StyleExtensionErrorKind::ConflictingDefinition
        | StyleExtensionErrorKind::DuplicateUtility
        | StyleExtensionErrorKind::DuplicateVariant
        | StyleExtensionErrorKind::CatalogMismatch => StyleValueCompileErrorKind::ExtensionConflict,
        StyleExtensionErrorKind::Cycle => StyleValueCompileErrorKind::ExtensionCycle,
        StyleExtensionErrorKind::LimitExceeded => StyleValueCompileErrorKind::LimitExceeded,
        StyleExtensionErrorKind::UnknownProperty => StyleValueCompileErrorKind::UnknownProperty,
        StyleExtensionErrorKind::UnsupportedProperty => {
            StyleValueCompileErrorKind::UnsupportedProperty
        }
        StyleExtensionErrorKind::ContextOnlyProperty => {
            StyleValueCompileErrorKind::ContextOnlyProperty
        }
        StyleExtensionErrorKind::InvalidVariant | StyleExtensionErrorKind::InvalidSelector => {
            StyleValueCompileErrorKind::InvalidVariant
        }
        StyleExtensionErrorKind::InvalidUtility
        | StyleExtensionErrorKind::InvalidValue
        | StyleExtensionErrorKind::InvalidIdentity
        | StyleExtensionErrorKind::InvalidEncoding => StyleValueCompileErrorKind::InvalidValue,
    };
    compile_error(kind, span, property, offending, error.to_string())
}

pub(super) fn tokenizer_error(error: &UtilityParseError) -> StyleValueCompileError {
    StyleValueCompileError::new(
        StyleValueCompileErrorKind::Tokenizer,
        error.span(),
        None,
        "utility source",
        error.to_string(),
    )
}
