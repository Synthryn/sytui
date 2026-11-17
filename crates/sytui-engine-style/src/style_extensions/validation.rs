use super::model::{
    CURRENT_STYLE_EXTENSION_REVISION, MAX_STYLE_EXTENSION_BYTES, MAX_STYLE_EXTENSION_NAME_BYTES,
    MAX_STYLE_EXTENSION_NAMESPACE_BYTES, MAX_STYLE_EXTENSION_RECURSION,
    MAX_STYLE_EXTENSION_SELECTOR_DEPTH, MAX_STYLE_EXTENSION_UTILITIES,
    MAX_STYLE_EXTENSION_VALUE_BYTES, MAX_STYLE_EXTENSION_VARIANTS, StyleExtensionError,
    StyleExtensionErrorKind, StyleExtensionProperty, StyleExtensionRegistry,
    StyleVariantDefinition, StyleVariantSource,
};
use crate::{
    STYLE_CORE_NAMESPACE, STYLE_UTILITY_INVENTORY, STYLE_VARIANT_INVENTORY, StyleCatalog,
    StyleCatalogAccess, StyleValue,
};

impl StyleExtensionRegistry {
    pub(super) fn validate_variant_revision(
        &self,
        definition: &StyleVariantDefinition,
    ) -> Result<(), StyleExtensionError> {
        if self.revision.minor() < 3
            && matches!(
                &definition.source,
                StyleVariantSource::Context {
                    value: StyleValue::Gradient(_) | StyleValue::Shadow(_),
                    ..
                }
            )
        {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::IncompatibleRevision,
                "rich context values require extension revision 0.3",
            ));
        }
        if self.revision.minor() < 2
            && matches!(
                &definition.source,
                StyleVariantSource::Context {
                    value: StyleValue::SemanticColor(
                        crate::StyleSemanticColor::Ansi16(_)
                            | crate::StyleSemanticColor::Ansi256(_)
                    ),
                    ..
                }
            )
        {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::IncompatibleRevision,
                "terminal palette context values require extension revision 0.2",
            ));
        }
        Ok(())
    }

    /// Validate declarations and their alias graph without a catalog.
    ///
    /// # Errors
    ///
    /// Returns an error when a declaration, graph, or aggregate bound is
    /// invalid.
    pub fn validate(&self) -> Result<(), StyleExtensionError> {
        validate_namespace(&self.namespace)?;
        CURRENT_STYLE_EXTENSION_REVISION.require_compatible(self.revision).map_err(|error| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::IncompatibleRevision,
                format!("style extension revision is incompatible: {error}"),
            )
        })?;
        if self.utilities.len() > MAX_STYLE_EXTENSION_UTILITIES {
            return Err(StyleExtensionError::limit(
                "custom utility registry exceeds its entry limit",
            ));
        }
        if self.variants.len() > MAX_STYLE_EXTENSION_VARIANTS {
            return Err(StyleExtensionError::limit(
                "custom variant registry exceeds its entry limit",
            ));
        }
        for definition in self.utilities.values() {
            definition.validate()?;
        }
        for definition in self.variants.values() {
            definition.validate()?;
            self.validate_variant_revision(definition)?;
        }
        self.validate_alias_cycles()?;
        self.validate_variant_cycles()?;
        if self.encoded_size()? > MAX_STYLE_EXTENSION_BYTES {
            return Err(StyleExtensionError::limit(
                "style extension payload exceeds its byte limit",
            ));
        }
        Ok(())
    }

    /// Validate all property references and inherited predicate contracts
    /// against one catalog.
    ///
    /// # Errors
    ///
    /// Returns an error when a property or predicate is not admitted by the
    /// catalog.
    pub fn validate_against(&self, catalog: &StyleCatalog) -> Result<(), StyleExtensionError> {
        self.validate()?;
        for definition in self.utilities.values() {
            if let Some(property) = &definition.property {
                let entry = self.resolve_property(catalog, property)?;
                validate_authorable_entry(entry)?;
            }
        }
        for name in self.variants.keys() {
            self.resolve_variant(catalog, name, &mut Vec::new())?;
        }
        Ok(())
    }

    /// Alias emphasizing the catalog admission boundary.
    ///
    /// # Errors
    ///
    /// Returns an error when a property or predicate is not admitted by the
    /// catalog.
    pub fn validate_catalog(&self, catalog: &StyleCatalog) -> Result<(), StyleExtensionError> {
        self.validate_against(catalog)
    }
    pub(super) fn resolve_property<'a>(
        &self,
        catalog: &'a StyleCatalog,
        property: &StyleExtensionProperty,
    ) -> Result<&'a crate::StyleCatalogEntry, StyleExtensionError> {
        let entry = match property {
            StyleExtensionProperty::Id(id) => catalog.get(*id),
            StyleExtensionProperty::Name(name) => catalog
                .get_by_name(STYLE_CORE_NAMESPACE, name)
                .or_else(|| catalog.get_by_name(&self.namespace, name)),
        }
        .ok_or_else(|| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::UnknownProperty,
                "custom utility property is absent from the style catalog",
            )
        })?;
        if entry.id().is_extension() && entry.namespace() != self.namespace {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::CatalogMismatch,
                "custom utility property belongs to a different extension namespace",
            ));
        }
        Ok(entry)
    }

    pub(super) fn resolve_variant(
        &self,
        catalog: &StyleCatalog,
        name: &str,
        stack: &mut Vec<String>,
    ) -> Result<(), StyleExtensionError> {
        if stack.len() >= MAX_STYLE_EXTENSION_RECURSION || stack.iter().any(|item| item == name) {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::Cycle,
                format!("custom variant predicate graph contains a cycle at {name:?}"),
            ));
        }
        let definition = self.variants.get(name).ok_or_else(|| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::InvalidVariant,
                format!("custom variant {name:?} is not registered"),
            )
        })?;
        stack.push(name.to_owned());
        let result = match &definition.source {
            StyleVariantSource::Catalog(prefix) => {
                if let Some(custom) = self.variants.get(prefix) {
                    let _ = custom;
                    self.resolve_variant(catalog, prefix, stack)
                } else {
                    let contract = canonical_variant_contract(prefix)?;
                    let _ = contract;
                    Ok(())
                }
            }
            StyleVariantSource::Context { property, value } => {
                let entry = catalog.get(*property).ok_or_else(|| {
                    StyleExtensionError::new(
                        StyleExtensionErrorKind::UnknownProperty,
                        "custom variant context property is absent from the catalog",
                    )
                })?;
                if property.is_extension() && entry.namespace() != self.namespace {
                    return Err(StyleExtensionError::new(
                        StyleExtensionErrorKind::CatalogMismatch,
                        "custom variant context property belongs to a different extension namespace",
                    ));
                }
                if !entry.is_context_only() {
                    return Err(StyleExtensionError::new(
                        StyleExtensionErrorKind::ContextOnlyProperty,
                        "custom variant predicates must target context-only properties",
                    ));
                }
                entry.validate_value(value).map_err(|error| {
                    StyleExtensionError::new(
                        StyleExtensionErrorKind::InvalidValue,
                        error.to_string(),
                    )
                })?;
                let _ = name;
                let _ = entry;
                Ok(())
            }
            StyleVariantSource::Capability(_) | StyleVariantSource::Selector(_) => Ok(()),
        };
        stack.pop();
        result
    }

    pub(super) fn validate_alias_cycles(&self) -> Result<(), StyleExtensionError> {
        for name in self.utilities.keys() {
            let mut stack = Vec::new();
            self.visit_utility_alias(name, &mut stack)?;
        }
        Ok(())
    }

    fn visit_utility_alias(
        &self,
        name: &str,
        stack: &mut Vec<String>,
    ) -> Result<(), StyleExtensionError> {
        if stack.len() >= MAX_STYLE_EXTENSION_RECURSION || stack.iter().any(|item| item == name) {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::Cycle,
                format!("custom utility alias graph contains a cycle at {name:?}"),
            ));
        }
        let Some(definition) = self.utilities.get(name) else { return Ok(()) };
        let Some(expansion) = &definition.expansion else { return Ok(()) };
        stack.push(name.to_owned());
        let parsed = crate::tokenize_utility_list(expansion).map_err(|error| {
            StyleExtensionError::invalid(
                StyleExtensionErrorKind::InvalidUtility,
                format!("custom utility expansion is not valid utility source: {error}"),
            )
        })?;
        for token in parsed.iter() {
            let body = token.unescaped_body();
            let Some((target, definition)) =
                self.utilities.iter().find(|(name, _)| utility_match(name, &body).is_some())
            else {
                continue;
            };
            if definition.expansion.is_some() {
                self.visit_utility_alias(target, stack)?;
            }
        }
        stack.pop();
        Ok(())
    }

    pub(super) fn validate_variant_cycles(&self) -> Result<(), StyleExtensionError> {
        for name in self.variants.keys() {
            let mut stack = Vec::new();
            self.visit_variant_alias(name, &mut stack)?;
        }
        Ok(())
    }

    fn visit_variant_alias(
        &self,
        name: &str,
        stack: &mut Vec<String>,
    ) -> Result<(), StyleExtensionError> {
        if stack.len() >= MAX_STYLE_EXTENSION_RECURSION || stack.iter().any(|item| item == name) {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::Cycle,
                format!("custom variant predicate graph contains a cycle at {name:?}"),
            ));
        }
        let Some(StyleVariantDefinition { source: StyleVariantSource::Catalog(prefix), .. }) =
            self.variants.get(name)
        else {
            return Ok(());
        };
        if self.variants.contains_key(prefix) {
            stack.push(name.to_owned());
            self.visit_variant_alias(prefix, stack)?;
            stack.pop();
        }
        Ok(())
    }
}

pub(super) fn validate_namespace(namespace: &str) -> Result<(), StyleExtensionError> {
    validate_text(namespace, "style extension namespace", MAX_STYLE_EXTENSION_NAMESPACE_BYTES)
}

pub(super) fn validate_text(
    value: &str,
    label: &str,
    maximum: usize,
) -> Result<(), StyleExtensionError> {
    if value.is_empty() || value.len() > maximum {
        return Err(StyleExtensionError::limit(format!("{label} is empty or oversized")));
    }
    if value.chars().any(|character| character.is_control() || character.is_whitespace()) {
        return Err(StyleExtensionError::invalid(
            StyleExtensionErrorKind::InvalidIdentity,
            format!("{label} contains whitespace or a control character"),
        ));
    }
    Ok(())
}

pub(super) fn validate_name(
    name: &str,
    kind: StyleExtensionErrorKind,
) -> Result<(), StyleExtensionError> {
    if name.is_empty() || name.len() > MAX_STYLE_EXTENSION_NAME_BYTES {
        return Err(StyleExtensionError::limit("style extension name exceeds its byte limit"));
    }
    let mut cursor = 0;
    let mut placeholders = 0;
    while cursor < name.len() {
        let byte = name.as_bytes()[cursor];
        if byte == b'<' {
            let Some(end) = name[cursor + 1..].find('>').map(|offset| cursor + 1 + offset) else {
                return Err(StyleExtensionError::invalid(
                    kind,
                    "style extension placeholder is unclosed",
                ));
            };
            if placeholders > 0 || end == cursor + 1 {
                return Err(StyleExtensionError::invalid(
                    kind,
                    "style extension name has an invalid placeholder",
                ));
            }
            let placeholder = &name[cursor + 1..end];
            if !matches!(
                placeholder,
                "length" | "cells" | "percent" | "color" | "number" | "integer" | "value"
            ) {
                return Err(StyleExtensionError::invalid(
                    kind,
                    "style extension placeholder is outside the accepted value kinds",
                ));
            }
            placeholders += 1;
            cursor = end + 1;
            continue;
        }
        if !byte.is_ascii_alphanumeric() && !matches!(byte, b'@' | b'.' | b'_' | b'/' | b'+' | b'-')
        {
            return Err(StyleExtensionError::invalid(
                kind,
                "style extension name contains a forbidden character",
            ));
        }
        cursor += 1;
    }
    if name.contains(':') {
        return Err(StyleExtensionError::invalid(
            kind,
            "style extension names cannot contain the variant separator ':'",
        ));
    }
    Ok(())
}

pub(super) fn validate_selector(selector: &str) -> Result<(), StyleExtensionError> {
    if selector.is_empty() || selector.len() > MAX_STYLE_EXTENSION_VALUE_BYTES {
        return Err(StyleExtensionError::limit("style extension selector exceeds its byte limit"));
    }
    if !selector.starts_with('&')
        || selector
            .bytes()
            .any(|byte| byte.is_ascii_control() || matches!(byte, b'{' | b'}' | b';' | b'\\'))
    {
        return Err(StyleExtensionError::invalid(
            StyleExtensionErrorKind::InvalidSelector,
            "custom selectors must be bounded, relative, and declaration-only",
        ));
    }
    let mut depth = 0_usize;
    for byte in selector.bytes() {
        match byte {
            b'[' | b'(' => {
                depth = depth.saturating_add(1);
                if depth > MAX_STYLE_EXTENSION_SELECTOR_DEPTH {
                    return Err(StyleExtensionError::limit(
                        "custom selector nesting exceeds its limit",
                    ));
                }
            }
            b']' | b')' => {
                if depth == 0 {
                    return Err(StyleExtensionError::invalid(
                        StyleExtensionErrorKind::InvalidSelector,
                        "custom selector delimiters are unbalanced",
                    ));
                }
                depth -= 1;
            }
            _ => {}
        }
    }
    if depth != 0 {
        return Err(StyleExtensionError::invalid(
            StyleExtensionErrorKind::InvalidSelector,
            "custom selector delimiters are unbalanced",
        ));
    }
    Ok(())
}

fn validate_authorable_entry(entry: &crate::StyleCatalogEntry) -> Result<(), StyleExtensionError> {
    if !entry.is_supported() {
        return Err(StyleExtensionError::new(
            StyleExtensionErrorKind::UnsupportedProperty,
            "custom utility cannot target an unsupported catalog property",
        ));
    }
    if !entry.is_authorable() || entry.access() == StyleCatalogAccess::ContextOnly {
        return Err(StyleExtensionError::new(
            StyleExtensionErrorKind::ContextOnlyProperty,
            "custom utility cannot target a context-only catalog property",
        ));
    }
    Ok(())
}

pub(super) fn validate_context_value(value: &StyleValue) -> Result<(), StyleExtensionError> {
    match value {
        StyleValue::Text(value) | StyleValue::Enum(value) => {
            if value.is_empty() || value.len() > MAX_STYLE_EXTENSION_VALUE_BYTES {
                return Err(StyleExtensionError::limit(
                    "custom predicate text value is empty or oversized",
                ));
            }
            if value.chars().any(char::is_control) {
                return Err(StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidValue,
                    "custom predicate text value contains a control character",
                ));
            }
            Ok(())
        }
        StyleValue::Bytes(value) if value.len() <= MAX_STYLE_EXTENSION_VALUE_BYTES => Ok(()),
        StyleValue::Bytes(_) => {
            Err(StyleExtensionError::limit("custom predicate byte value exceeds its byte limit"))
        }
        StyleValue::SemanticColor(_) | StyleValue::Length(_) => crate::StyleValueType::length()
            .validate_value(value)
            .or_else(|_| crate::StyleValueType::SemanticColor.validate_value(value))
            .map_err(|error| {
                StyleExtensionError::invalid(
                    StyleExtensionErrorKind::InvalidValue,
                    error.to_string(),
                )
            }),
        StyleValue::Gradient(value) => {
            if crate::style_registry::rich_codec::gradient_size(value.as_ref())
                > MAX_STYLE_EXTENSION_VALUE_BYTES
            {
                return Err(StyleExtensionError::limit(
                    "rich context value exceeds its byte limit",
                ));
            }
            Ok(())
        }
        StyleValue::Shadow(value) => {
            if crate::style_registry::rich_codec::shadow_size(value.as_ref())
                > MAX_STYLE_EXTENSION_VALUE_BYTES
            {
                return Err(StyleExtensionError::limit(
                    "rich context value exceeds its byte limit",
                ));
            }
            Ok(())
        }
        StyleValue::Boolean(_)
        | StyleValue::Integer(_)
        | StyleValue::FixedPoint { .. }
        | StyleValue::Fraction { .. }
        | StyleValue::Color(_) => Ok(()),
    }
}

pub(super) enum UtilityMatch {
    Exact,
    Pattern(String),
}

pub(super) fn utility_match(pattern: &str, body: &str) -> Option<UtilityMatch> {
    if pattern == body {
        return Some(UtilityMatch::Exact);
    }
    let open = pattern.find('<')?;
    let close = pattern[open..].find('>').map(|offset| open + offset)?;
    let prefix = &pattern[..open];
    let suffix = &pattern[close + 1..];
    let value = body.strip_prefix(prefix)?.strip_suffix(suffix)?;
    if value.is_empty() {
        return None;
    }
    let value = if (value.starts_with('[') && value.ends_with(']'))
        || (value.starts_with('(') && value.ends_with(')'))
    {
        if value.len() < 3 {
            return None;
        }
        &value[1..value.len() - 1]
    } else {
        value
    };
    Some(UtilityMatch::Pattern(value.to_owned()))
}

pub(super) fn utility_languages_overlap(left: &str, right: &str) -> bool {
    match (utility_pattern_parts(left), utility_pattern_parts(right)) {
        (None, None) => left == right,
        (None, Some(_)) => utility_match(right, left).is_some(),
        (Some(_), None) => utility_match(left, right).is_some(),
        (Some((left_prefix, left_suffix)), Some((right_prefix, right_suffix))) => {
            (left_prefix.starts_with(right_prefix) || right_prefix.starts_with(left_prefix))
                && (left_suffix.ends_with(right_suffix) || right_suffix.ends_with(left_suffix))
        }
    }
}

fn utility_pattern_parts(value: &str) -> Option<(&str, &str)> {
    let open = value.find('<')?;
    let close = value[open..].find('>').map(|offset| open + offset)?;
    Some((&value[..open], &value[close + 1..]))
}

fn variant_pattern_matches(pattern: &str, value: &str) -> bool {
    let Some(open) = pattern.find('<') else { return pattern == value };
    let Some(close) = pattern[open..].find('>').map(|offset| open + offset) else { return false };
    let Some(captured) = value
        .strip_prefix(&pattern[..open])
        .and_then(|value| value.strip_suffix(&pattern[close + 1..]))
    else {
        return false;
    };
    !captured.is_empty()
}

pub(super) fn canonical_variant_contract(
    prefix: &str,
) -> Result<crate::StyleVariantContract, StyleExtensionError> {
    if let Some(contract) =
        STYLE_VARIANT_INVENTORY.iter().copied().find(|contract| contract.prefix() == prefix)
    {
        if !contract.is_supported() {
            return Err(StyleExtensionError::new(
                StyleExtensionErrorKind::UnsupportedProperty,
                contract
                    .support_reason()
                    .unwrap_or("style variant has no supported terminal route"),
            ));
        }
        return Ok(contract);
    }

    STYLE_VARIANT_INVENTORY
        .iter()
        .copied()
        .find(|contract| {
            contract.is_supported() && variant_pattern_matches(contract.prefix(), prefix)
        })
        .ok_or_else(|| {
            StyleExtensionError::new(
                StyleExtensionErrorKind::InvalidVariant,
                format!("custom variant source {prefix:?} is not admitted"),
            )
        })
}

pub(super) fn is_canonical_utility(name: &str) -> bool {
    STYLE_UTILITY_INVENTORY.iter().any(|contract| {
        contract.utility() == name
            || (contract.utility().contains('<')
                && utility_match(contract.utility(), name).is_some())
    })
}

pub(super) fn is_canonical_variant(name: &str) -> bool {
    STYLE_VARIANT_INVENTORY.iter().any(|contract| {
        contract.prefix() == name
            || (contract.prefix().contains('<') && variant_pattern_matches(contract.prefix(), name))
    })
}
