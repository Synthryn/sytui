use super::residency::{DeclarationBuffer, budget_error};
use crate::RichStyleBudget;
use std::sync::atomic::{AtomicU64, Ordering};

use crate::{
    ByteSpan, ParsedUtilityList, StyleCatalog, StyleCatalogEntry, StyleExtensionIdentity,
    StyleExtensionRegistry, StylePropertyId, UtilityToken,
};

use super::{
    model::{
        CompiledStyleDeclaration, CompiledStyleValue, StyleCatalogIdentity, StyleValueCompilation,
        StyleValueCompileError, StyleValueCompileErrorKind, StyleValueSlot,
    },
    parsing::{looks_like_color, looks_like_length, split_type_hint},
    validation::{
        compile_error, extension_error, tokenizer_error, unsupported_utility_property,
        validate_property_value_source,
    },
};

static NEXT_STYLE_VALUE_COMPILER_ID: AtomicU64 = AtomicU64::new(1);

pub(super) fn next_style_value_compiler_id() -> u64 {
    NEXT_STYLE_VALUE_COMPILER_ID.fetch_add(1, Ordering::Relaxed)
}

/// Stateful compiler retaining bounded slot indices across utility tokens.
pub struct StyleValueCompiler<'a> {
    pub(super) catalog: &'a StyleCatalog,
    pub(super) extensions: Option<&'a StyleExtensionRegistry>,
    pub(super) slots: Vec<StyleValueSlot>,
    pub(super) owner: u64,
    pub(super) generation: u32,
}

impl<'a> StyleValueCompiler<'a> {
    /// Construct a compiler over a validated catalog.
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog, extensions: None, slots: Vec::new(), owner: 0, generation: 0 }
    }

    /// Construct a compiler with a validated declarative extension registry.
    pub const fn with_extensions(
        catalog: &'a StyleCatalog,
        extensions: &'a StyleExtensionRegistry,
    ) -> Self {
        Self { catalog, extensions: Some(extensions), slots: Vec::new(), owner: 0, generation: 0 }
    }

    /// Return the catalog used for property admission.
    pub const fn catalog(&self) -> &'a StyleCatalog {
        self.catalog
    }

    /// Return the registry that supplies the catalog's typed schemas.
    pub const fn registry(&self) -> &'a crate::StyleRegistry {
        self.catalog.registry()
    }

    /// Return the declarative extension registry, when one is attached.
    pub const fn extensions(&self) -> Option<&'a StyleExtensionRegistry> {
        self.extensions
    }

    /// Return slots allocated so far.
    pub fn slots(&self) -> &[StyleValueSlot] {
        &self.slots
    }

    /// Return the slot owner identity, when a dynamic slot has been allocated.
    pub const fn owner(&self) -> Option<u64> {
        if self.owner == 0 { None } else { Some(self.owner) }
    }

    /// Return the current slot generation.
    pub const fn generation(&self) -> u32 {
        self.generation
    }

    /// Compile one canonical property value without constructing a utility token.
    ///
    /// `source` locates the value in the caller's source; its offsets do not index
    /// `raw`. This accepts the canonical value grammar, not CSS declarations.
    /// Failed values leave previously allocated slots unchanged.
    ///
    /// # Errors
    ///
    /// Rejects oversized or excessively nested input, invalid extensions,
    /// unsupported or context-only properties, invalid values, and exhausted slots.
    pub fn compile_property_value(
        &mut self,
        property: StylePropertyId,
        raw: &str,
        source: ByteSpan,
    ) -> Result<CompiledStyleValue, StyleValueCompileError> {
        validate_property_value_source(raw, source, property)?;
        self.validate_extensions(source)?;
        let entry = self.entry_for_property(property, source)?;
        let slot_start = self.slots.len();
        let result = self.parse_value(entry, raw, source);
        if result.is_err() {
            self.slots.truncate(slot_start);
        }
        result
    }

    /// Compile one already-tokenized utility token.
    ///
    /// # Errors
    ///
    /// Returns an error when the token, variant, property, or value is outside
    /// the canonical typed utility boundary.
    pub fn compile_token(
        &mut self,
        token: &UtilityToken,
    ) -> Result<CompiledStyleDeclaration, StyleValueCompileError> {
        self.validate_extensions(token.body_span())?;
        let slot_start = self.slots.len();
        let mut declarations = DeclarationBuffer::new(0);
        let result = self.compile_token_expanded(
            token,
            &mut Vec::new(),
            None,
            &mut declarations,
            false,
            &mut None,
        );
        let result = result.and_then(|()| {
            if declarations.values.len() == 1 {
                Ok(declarations.values.remove(0))
            } else {
                Err(compile_error(
                    StyleValueCompileErrorKind::InvalidValue,
                    token.body_span(),
                    None,
                    token.unescaped_body(),
                    "a single utility token cannot expand to multiple declarations",
                ))
            }
        });
        if result.is_err() {
            self.slots.truncate(slot_start);
        }
        result
    }

    /// Compile an already-tokenized utility list transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when any token fails admission or the slot budget is
    /// exceeded. No slots are retained after a failed list.
    pub fn compile_list(
        &mut self,
        parsed: &ParsedUtilityList,
    ) -> Result<StyleValueCompilation, StyleValueCompileError> {
        self.compile_list_inner(parsed, None, &mut None)
    }

    /// Compile an already-tokenized utility list while omitting declarations
    /// whose source tokens are inactive for a runtime variant context.
    ///
    /// Every token is still validated before it is omitted. This keeps the
    /// generic class boundary transactional while preserving source spans for
    /// declarations that are actually activated.
    pub(crate) fn compile_list_with_activation(
        &mut self,
        parsed: &ParsedUtilityList,
        active: &[bool],
    ) -> Result<StyleValueCompilation, StyleValueCompileError> {
        self.compile_list_inner(parsed, Some(active), &mut None)
    }

    pub(super) fn compile_list_inner(
        &mut self,
        parsed: &ParsedUtilityList,
        active: Option<&[bool]>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<StyleValueCompilation, StyleValueCompileError> {
        if active.is_some_and(|active| active.len() != parsed.len()) {
            return Err(compile_error(
                StyleValueCompileErrorKind::InvalidValue,
                parsed.span(),
                None,
                "activation",
                "utility activation length does not match its parsed source",
            ));
        }
        let slot_start = self.slots.len();
        let mut declarations = DeclarationBuffer::new(parsed.len());
        for (index, token) in parsed.iter().enumerate() {
            let is_active = active.is_none_or(|active| active[index]);
            if let Err(error) = self.validate_extensions(token.body_span()) {
                self.slots.truncate(slot_start);
                return Err(error);
            }
            let declaration_start = declarations.values.len();
            let token_slot_start = self.slots.len();
            match self.compile_token_expanded(
                token,
                &mut Vec::new(),
                None,
                &mut declarations,
                true,
                budget,
            ) {
                Ok(()) => {}
                Err(error) => {
                    self.slots.truncate(slot_start);
                    return Err(error);
                }
            }
            if declarations.values.len() > crate::MAX_CLASS_NAME_TOKENS {
                self.slots.truncate(slot_start);
                return Err(compile_error(
                    StyleValueCompileErrorKind::LimitExceeded,
                    token.body_span(),
                    None,
                    token.unescaped_body(),
                    "custom utility expansion exceeds the declaration limit",
                ));
            }
            if !is_active {
                declarations
                    .truncate(declaration_start, budget)
                    .map_err(|error| budget_error(error, token.span(), None))?;
                self.slots.truncate(token_slot_start);
            }
        }
        Ok(StyleValueCompilation {
            declarations: declarations.values,
            slots: self.slots[slot_start..].to_vec(),
            catalog: StyleCatalogIdentity::from_catalog(self.catalog),
            extensions: self
                .extensions
                .map_or_else(StyleExtensionIdentity::empty, StyleExtensionRegistry::identity),
        })
    }

    /// Tokenize and compile one source list transactionally.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or typed value admission fails.
    pub fn compile_source(
        &mut self,
        source: &str,
    ) -> Result<StyleValueCompilation, StyleValueCompileError> {
        let parsed =
            crate::tokenize_utility_list(source).map_err(|error| tokenizer_error(&error))?;
        self.compile_list(&parsed)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Utility aliases, arbitrary properties, and canonical compound expansion share one admission path."
    )]
    fn compile_token_expanded(
        &mut self,
        token: &UtilityToken,
        stack: &mut Vec<String>,
        alias_origin_span: Option<ByteSpan>,
        declarations: &mut DeclarationBuffer,
        // Single-token callers retain their one-declaration API; list
        // compilation expands compound effects for cascade consumers.
        expand_compounds: bool,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<(), StyleValueCompileError> {
        let body = token.unescaped_body();
        if let Some(extensions) = self.extensions {
            if let Some(resolved) = extensions
                .resolve_utility(self.catalog, &body)
                .map_err(|error| extension_error(&error, token.body_span(), None, &body))?
            {
                self.validate_variants(token, alias_origin_span)?;
                if let Some(expansion) = resolved.expansion {
                    if stack.len() >= crate::MAX_STYLE_EXTENSION_RECURSION
                        || stack.iter().any(|item| item == &body)
                    {
                        return Err(compile_error(
                            StyleValueCompileErrorKind::ExtensionCycle,
                            token.body_span(),
                            None,
                            body,
                            "custom utility alias graph contains a cycle",
                        ));
                    }
                    // Synthetic expansion variants report at the source alias.
                    let alias_origin_span = alias_origin_span.unwrap_or(token.span());
                    stack.push(body);
                    let parsed = crate::tokenize_utility_list(&expansion).map_err(|error| {
                        compile_error(
                            StyleValueCompileErrorKind::Tokenizer,
                            token.body_span(),
                            None,
                            expansion.clone(),
                            error.to_string(),
                        )
                    })?;
                    for child in parsed.iter() {
                        let source = prefixed_source(token, child);
                        let child = crate::parse_utility_token(&source).map_err(|error| {
                            compile_error(
                                StyleValueCompileErrorKind::Tokenizer,
                                token.body_span(),
                                None,
                                source.clone(),
                                error.to_string(),
                            )
                        })?;
                        self.compile_token_expanded(
                            &child,
                            stack,
                            Some(alias_origin_span),
                            declarations,
                            expand_compounds,
                            budget,
                        )?;
                    }
                    stack.pop();
                    return Ok(());
                }
                let property = resolved.property.ok_or_else(|| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        token.body_span(),
                        None,
                        body.clone(),
                        "custom utility property mapping is missing",
                    )
                })?;
                let value = resolved.value.ok_or_else(|| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        token.body_span(),
                        Some(property),
                        body.clone(),
                        "custom utility value is missing",
                    )
                })?;
                self.push_property_declarations(
                    token,
                    property,
                    &value,
                    expand_compounds,
                    declarations,
                    budget,
                )?;
                return Ok(());
            }
        }
        self.validate_variants(token, alias_origin_span)?;
        if let Some(property) = unsupported_utility_property(&body) {
            return Err(compile_error(
                StyleValueCompileErrorKind::UnsupportedProperty,
                token.body_span(),
                None,
                property,
                "utility has no retained terminal-cell semantics",
            ));
        }
        if !self.catalog.utility_contracts().iter().any(|contract| contract.utility() == body) {
            if let Some(property) = super::rich::unsupported_rich_utility(&body) {
                return Err(compile_error(
                    StyleValueCompileErrorKind::UnsupportedProperty,
                    token.body_span(),
                    None,
                    property,
                    "utility has no drawable rich paint semantics",
                ));
            }
        }
        if body.starts_with('[') && body.ends_with(']') {
            if let Some((property, value)) = split_property_pair(&body[1..body.len() - 1]) {
                if property == "visibility" {
                    return Err(compile_error(
                        StyleValueCompileErrorKind::UnsupportedProperty,
                        token.body_span(),
                        None,
                        property,
                        "visibility has no retained terminal-cell semantics",
                    ));
                }
                if let Some(entry) = self.catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, property)
                {
                    self.push_property_declarations(
                        token,
                        entry.id(),
                        value,
                        expand_compounds,
                        declarations,
                        budget,
                    )?;
                    return Ok(());
                }
            }
        }
        let mut compound_contract = None;
        for contract in self.catalog.utility_contracts().iter().copied() {
            if contract.properties().len() <= 1 {
                continue;
            }
            if contract.utility() == body {
                compound_contract = Some(contract);
                break;
            }
            if compound_contract.is_none()
                && utility_pattern_value(contract.utility(), &body).is_some()
            {
                compound_contract = Some(contract);
            }
        }
        if let Some(contract) = compound_contract {
            let exact = contract.utility() == body;
            let raws: Vec<&str> = if exact && contract.values().len() == contract.properties().len()
            {
                contract.values().to_vec()
            } else if exact {
                contract
                    .values()
                    .first()
                    .map_or_else(Vec::new, |raw| vec![*raw; contract.properties().len()])
            } else {
                // The captured value feeds every property whose contract value is
                // empty; a non-empty contract value is a fixed companion value.
                let fixed = (contract.values().len() == contract.properties().len())
                    .then(|| contract.values());
                utility_pattern_value(contract.utility(), &body).map_or_else(
                    Vec::new,
                    |(_, raw)| {
                        (0..contract.properties().len())
                            .map(|index| {
                                fixed
                                    .and_then(|values| values.get(index).copied())
                                    .filter(|value| !value.is_empty())
                                    .unwrap_or(raw)
                            })
                            .collect()
                    },
                )
            };
            let values = contract
                .properties()
                .iter()
                .zip(&raws)
                .map(|(property, raw)| {
                    let mut value = utility_value(property, raw)?.into_owned();
                    // `-bg-linear-45` reverses a bare numeric angle, as in Tailwind.
                    if contract.utility().starts_with('-')
                        && *property == "background-gradient-direction"
                        && raw.bytes().all(|byte| byte.is_ascii_digit())
                    {
                        value.insert(0, '-');
                    }
                    Some(value)
                })
                .collect::<Option<Vec<_>>>()
                .filter(|values| values.len() == contract.properties().len())
                .ok_or_else(|| {
                    compile_error(
                        StyleValueCompileErrorKind::InvalidValue,
                        token.body_span(),
                        None,
                        body.clone(),
                        "compound utility requires one bounded value",
                    )
                })?;
            let expected_properties = contract
                .properties()
                .iter()
                .map(|property| {
                    self.catalog
                        .get_by_name(crate::STYLE_CORE_NAMESPACE, property)
                        .map(StyleCatalogEntry::id)
                })
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| {
                    compile_error(
                        StyleValueCompileErrorKind::UnknownProperty,
                        token.body_span(),
                        None,
                        body.clone(),
                        "compound utility property is absent from the style catalog",
                    )
                })?;
            let mut compound = DeclarationBuffer::new(contract.properties().len());
            for (property, value) in expected_properties.iter().copied().zip(&values) {
                let entry = self.entry(token, property)?;
                let value = self.parse_value(entry, value, token.body_span())?;
                compound
                    .push(entry.id(), value, token, budget)
                    .map_err(|error| budget_error(error, token.span(), Some(entry.id())))?;
            }
            if compound.values.len() != expected_properties.len()
                || compound
                    .values
                    .iter()
                    .map(CompiledStyleDeclaration::property)
                    .ne(expected_properties.iter().copied())
            {
                return Err(compile_error(
                    StyleValueCompileErrorKind::InvalidValue,
                    token.body_span(),
                    None,
                    body,
                    "compound utility emitted properties outside its catalog contract",
                ));
            }
            declarations
                .extend(compound, budget)
                .map_err(|error| budget_error(error, token.span(), None))?;
            return Ok(());
        }
        if expand_compounds && body == "truncate" {
            self.validate_variants(token, alias_origin_span)?;
            for (name, raw) in [
                ("overflow", "clip"),
                ("overflow-x", "clip"),
                ("overflow-y", "clip"),
                ("text-overflow", "ellipsis"),
            ] {
                let entry = self
                    .catalog
                    .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                    .ok_or_else(|| {
                        compile_error(
                            StyleValueCompileErrorKind::UnknownProperty,
                            token.body_span(),
                            None,
                            name,
                            "truncate target is absent from the style catalog",
                        )
                    })?;
                self.push_compiled_declaration(entry, raw, token, declarations, budget)?;
            }
            return Ok(());
        }

        let spec = utility_spec(self.catalog, &body).ok_or_else(|| {
            let (kind, detail) = if body.starts_with('[') && body.ends_with(']') {
                (
                    StyleValueCompileErrorKind::UnknownProperty,
                    "utility property is absent from the style catalog",
                )
            } else {
                (
                    StyleValueCompileErrorKind::UnknownUtility,
                    "utility body is not in the canonical catalog",
                )
            };
            compile_error(kind, token.body_span(), None, &body, detail)
        })?;
        self.validate_variants(token, alias_origin_span)?;
        self.push_property_declarations(
            token,
            spec.property,
            &spec.value,
            expand_compounds,
            declarations,
            budget,
        )?;
        Ok(())
    }

    fn push_property_declarations(
        &mut self,
        token: &UtilityToken,
        property: StylePropertyId,
        raw: &str,
        expand_compounds: bool,
        declarations: &mut DeclarationBuffer,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<(), StyleValueCompileError> {
        let entry = self.entry(token, property)?;
        self.push_compiled_declaration(entry, raw, token, declarations, budget)?;
        if expand_compounds {
            for &name in crate::style_catalog::shorthand_properties(entry.name()) {
                let property = self
                    .catalog
                    .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                    .ok_or_else(|| {
                        compile_error(
                            StyleValueCompileErrorKind::UnknownProperty,
                            token.body_span(),
                            None,
                            name,
                            "shorthand longhand is absent from the style catalog",
                        )
                    })?
                    .id();
                let entry = self.entry(token, property)?;
                self.push_compiled_declaration(entry, raw, token, declarations, budget)?;
            }
        }
        Ok(())
    }

    fn push_compiled_declaration(
        &mut self,
        entry: &StyleCatalogEntry,
        raw: &str,
        token: &UtilityToken,
        declarations: &mut DeclarationBuffer,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<(), StyleValueCompileError> {
        let value = self.parse_value(entry, raw, token.body_span())?;
        declarations
            .push(entry.id(), value, token, budget)
            .map_err(|error| budget_error(error, token.span(), Some(entry.id())))?;
        Ok(())
    }
}

/// Compile one token with a fresh slot table.
///
/// # Errors
///
/// Returns an error when the token, variant, property, or value is outside
/// the canonical typed utility boundary.
pub fn compile_style_utility(
    catalog: &StyleCatalog,
    token: &UtilityToken,
) -> Result<CompiledStyleDeclaration, StyleValueCompileError> {
    StyleValueCompiler::new(catalog).compile_token(token)
}

/// Compile one tokenized list with a fresh slot table.
///
/// # Errors
///
/// Returns an error when any token fails admission or the slot budget is
/// exceeded.
pub fn compile_style_utilities(
    catalog: &StyleCatalog,
    parsed: &ParsedUtilityList,
) -> Result<StyleValueCompilation, StyleValueCompileError> {
    StyleValueCompiler::new(catalog).compile_list(parsed)
}

/// Tokenize and compile one source list with a fresh slot table.
///
/// # Errors
///
/// Returns an error when tokenization or typed value admission fails.
pub fn compile_style_source(
    catalog: &StyleCatalog,
    source: &str,
) -> Result<StyleValueCompilation, StyleValueCompileError> {
    StyleValueCompiler::new(catalog).compile_source(source)
}

/// Compile one token with a declarative extension registry.
///
/// # Errors
///
/// Returns an error when extension, variant, property, or value admission
/// fails.
pub fn compile_style_utility_with_extensions(
    catalog: &StyleCatalog,
    extensions: &StyleExtensionRegistry,
    token: &UtilityToken,
) -> Result<CompiledStyleDeclaration, StyleValueCompileError> {
    StyleValueCompiler::with_extensions(catalog, extensions).compile_token(token)
}

/// Compile one tokenized list with a declarative extension registry.
///
/// # Errors
///
/// Returns an error when extension, variant, property, or value admission
/// fails.
pub fn compile_style_utilities_with_extensions(
    catalog: &StyleCatalog,
    extensions: &StyleExtensionRegistry,
    parsed: &ParsedUtilityList,
) -> Result<StyleValueCompilation, StyleValueCompileError> {
    StyleValueCompiler::with_extensions(catalog, extensions).compile_list(parsed)
}

/// Tokenize and compile one source list with a declarative extension registry.
///
/// # Errors
///
/// Returns an error when tokenization, extension, variant, property, or value
/// admission fails.
pub fn compile_style_source_with_extensions(
    catalog: &StyleCatalog,
    extensions: &StyleExtensionRegistry,
    source: &str,
) -> Result<StyleValueCompilation, StyleValueCompileError> {
    StyleValueCompiler::with_extensions(catalog, extensions).compile_source(source)
}

struct UtilitySpec {
    property: StylePropertyId,
    value: String,
}

fn utility_spec(catalog: &StyleCatalog, body: &str) -> Option<UtilitySpec> {
    if body.starts_with('[') && body.ends_with(']') {
        let pair = split_property_pair(&body[1..body.len() - 1])?;
        let property = catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, pair.0)?.id();
        return Some(UtilitySpec { property, value: pair.1.to_owned() });
    }
    let mut candidates = Vec::new();
    for contract in catalog.utility_contracts() {
        if contract.utility() == body {
            if contract.properties().len() != 1 {
                continue;
            }
            let value = contract
                .values()
                .first()
                .copied()
                // grow is the only closed utility whose value is implicit.
                .or_else(|| (contract.property() == "flex-grow").then_some("1"))?;
            let Some(property) = catalog
                .get_by_name(crate::STYLE_CORE_NAMESPACE, contract.properties()[0])
                .filter(|entry| entry.is_supported() && entry.is_authorable())
                .map(StyleCatalogEntry::id)
            else {
                continue;
            };
            return Some(UtilitySpec { property, value: value.to_owned() });
        }
        let Some((kind, raw)) = utility_pattern_value(contract.utility(), body) else {
            continue;
        };
        let value = utility_value(contract.property(), raw)?.into_owned();
        let (_, value_without_hint) = split_type_hint(&value);
        if value.is_empty() || (kind == "color" && !looks_like_color(value_without_hint)) {
            continue;
        }
        if contract.properties().len() != 1 {
            continue;
        }
        let Some(property) = catalog
            .get_by_name(crate::STYLE_CORE_NAMESPACE, contract.properties()[0])
            .filter(|entry| entry.is_supported() && entry.is_authorable())
            .map(StyleCatalogEntry::id)
        else {
            continue;
        };
        candidates.push((kind, property, value, contract.utility().find('<').unwrap_or(0)));
    }
    // A more specific literal prefix (`rounded-tl-<cells>`) owns the body over a
    // broader pattern (`rounded-<cells>`) that also captures it.
    if let Some(longest) = candidates.iter().map(|candidate| candidate.3).max() {
        candidates.retain(|candidate| candidate.3 == longest);
    }
    if candidates.len() == 1 {
        let (_, property, value, _) = candidates.pop()?;
        return Some(UtilitySpec { property, value });
    }
    let value = candidates.first()?.2.clone();
    let (hint, value_without_hint) = split_type_hint(&value);
    let numeric = hint == Some("length") || looks_like_length(value_without_hint);
    let color = hint == Some("color") || (!numeric && looks_like_color(value_without_hint));
    if color == numeric {
        return None;
    }
    let kind = if color { "color" } else { "cells" };
    let (_, property, value, _) =
        candidates.into_iter().find(|(candidate, ..)| *candidate == kind)?;
    Some(UtilitySpec { property, value })
}

fn utility_pattern_value<'a>(pattern: &'a str, body: &'a str) -> Option<(&'a str, &'a str)> {
    let open = pattern.find('<')?;
    let close = pattern[open..].find('>')? + open;
    let prefix = &pattern[..open];
    let suffix = &pattern[close + 1..];
    let value = body.strip_prefix(prefix)?.strip_suffix(suffix)?;
    (!value.is_empty()).then_some((&pattern[open + 1..close], value))
}

fn utility_value<'a>(property: &str, raw: &'a str) -> Option<std::borrow::Cow<'a, str>> {
    let value = unwrap_arbitrary(raw)?;
    if property == "background-gradient-direction" {
        return gradient_angle(value).map(std::borrow::Cow::Owned);
    }
    if matches!(property, "width" | "height") {
        if let Some(percent) = fraction_percent(value) {
            return Some(std::borrow::Cow::Owned(percent));
        }
    }
    Some(std::borrow::Cow::Borrowed(value))
}

pub(super) fn unwrap_arbitrary(value: &str) -> Option<&str> {
    if value.starts_with('[') || value.starts_with('(') {
        let close = if value.starts_with('[') { ']' } else { ')' };
        if !value.ends_with(close) || value.len() < 3 {
            return None;
        }
        return Some(&value[1..value.len() - 1]);
    }
    Some(value)
}

fn split_property_pair(value: &str) -> Option<(&str, &str)> {
    let mut depth = 0_usize;
    for (index, character) in value.char_indices() {
        match character {
            '[' | '(' => depth = depth.checked_add(1)?,
            ']' | ')' => depth = depth.checked_sub(1)?,
            ':' if depth == 0 => {
                let property = value[..index].trim();
                let candidate = value[index + 1..].trim();
                if property.is_empty() || candidate.is_empty() {
                    return None;
                }
                return Some((property, candidate));
            }
            _ => {}
        }
    }
    None
}

fn prefixed_source(parent: &UtilityToken, child: &UtilityToken) -> String {
    if parent.prefixes().is_empty() {
        return child.as_str().to_owned();
    }
    let prefixes = parent
        .prefixes()
        .iter()
        .map(crate::UtilityVariantPrefix::raw)
        .chain(child.prefixes().iter().map(crate::UtilityVariantPrefix::raw))
        .collect::<Vec<_>>();
    format!("{}:{}", prefixes.join(":"), child.body())
}

fn fraction_percent(value: &str) -> Option<String> {
    let (numerator, denominator) = value.split_once('/')?;
    if numerator.is_empty()
        || denominator.is_empty()
        || !numerator.bytes().chain(denominator.bytes()).all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let numerator = numerator.parse::<u64>().ok()?;
    let denominator = denominator.parse::<u64>().ok()?;
    if numerator > 1_000_000 || denominator == 0 || denominator > 1_000_000 {
        return None;
    }
    let basis = (numerator * 10_000 + denominator / 2) / denominator;
    if basis > 100_000 {
        return None;
    }
    Some(format!("{}.{:02}%", basis / 100, basis % 100))
}

/// A whole-degree gradient angle: `45`, `-45` or `45deg`; keyword directions pass through.
pub(super) fn gradient_angle(value: &str) -> Option<String> {
    if value.starts_with("to ") {
        return Some(value.to_owned());
    }
    let digits = value.strip_suffix("deg").unwrap_or(value);
    let magnitude = digits.strip_prefix('-').unwrap_or(digits);
    let valid = !magnitude.is_empty()
        && magnitude.len() <= 6
        && magnitude.bytes().all(|byte| byte.is_ascii_digit());
    valid.then(|| format!("{digits}deg"))
}
