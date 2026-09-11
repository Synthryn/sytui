//! Typed compilation for the bounded utility grammar.
//!
//! Tokenization and value compilation are separate boundaries. The scanner
//! owns source spans; this module maps an already-tokenized utility to a
//! catalog property and typed value. Values which need a later runtime
//! binding are represented by bounded slots instead of rebuilt CSS strings.

use std::{
    fmt,
    sync::atomic::{AtomicU64, Ordering},
};

use crate::{
    ByteSpan, LayoutLength, PaintColor, ParsedUtilityList, StyleCatalog, StyleCatalogEntry,
    StyleCatalogValuePolicy, StyleExtensionError, StyleExtensionErrorKind, StyleExtensionIdentity,
    StyleExtensionRegistry, StyleLength, StylePropertyId, StyleSemanticColor, StyleTokenReference,
    StyleUnitAxis, StyleValue, StyleValueKind, StyleValueType, UtilityParseError, UtilityToken,
};

/// Catalog revisions that admitted one typed style compilation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCatalogIdentity {
    catalog: sytui_protocol::Revision,
    registry: sytui_protocol::Revision,
    content_digest: u64,
}

impl StyleCatalogIdentity {
    pub(crate) const fn from_parts_with_digest(
        catalog: sytui_protocol::Revision,
        registry: sytui_protocol::Revision,
        content_digest: u64,
    ) -> Self {
        Self { catalog, registry, content_digest }
    }

    /// Return the catalog revision.
    pub const fn catalog_revision(self) -> sytui_protocol::Revision {
        self.catalog
    }

    /// Return the registry revision.
    pub const fn registry_revision(self) -> sytui_protocol::Revision {
        self.registry
    }

    /// Return the canonical catalog/registry content digest.
    pub const fn content_digest(self) -> u64 {
        self.content_digest
    }

    /// Alias for [`Self::content_digest`].
    pub const fn digest(self) -> u64 {
        self.content_digest()
    }

    pub(crate) const fn from_catalog(catalog: &StyleCatalog) -> Self {
        Self {
            catalog: catalog.revision(),
            registry: catalog.registry_revision(),
            content_digest: catalog.content_digest(),
        }
    }
}

/// Maximum runtime parameters retained by one compiler instance.
pub const MAX_STYLE_VALUE_SLOTS: usize = 64;
const MAX_STYLE_VALUE_SLOTS_U32: u32 = 64;
/// Maximum function arguments retained by one dynamic slot.
pub const MAX_STYLE_VALUE_FUNCTION_ARGUMENTS: usize = 16;
/// Maximum nested function depth accepted by the value parser.
pub const MAX_STYLE_VALUE_FUNCTION_DEPTH: usize = 8;
/// Maximum UTF-8 bytes in one custom-property name.
pub const MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES: usize = 128;

static NEXT_STYLE_VALUE_COMPILER_ID: AtomicU64 = AtomicU64::new(1);

// These inventory spellings are canonical unsupported variants even though
// the Rust catalog has no executable contract for them.
const MAPPED_UNSUPPORTED_VARIANTS_WITHOUT_CATALOG_CONTRACT: &[&str] =
    &["first-letter", "first-line", "placeholder"];

const BORDER_WIDTH_LONGHANDS: [&str; 4] =
    ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"];

fn next_style_value_compiler_id() -> u64 {
    NEXT_STYLE_VALUE_COMPILER_ID.fetch_add(1, Ordering::Relaxed)
}

/// Stable classification for typed utility compilation failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleValueCompileErrorKind {
    /// The utility body is not in the catalog vocabulary.
    UnknownUtility,
    /// An arbitrary property is absent from the catalog.
    UnknownProperty,
    /// The property exists but cannot be authored or represented here.
    UnsupportedProperty,
    /// A utility attempted to set a context-only property.
    ContextOnlyProperty,
    /// The value is malformed or outside its schema.
    InvalidValue,
    /// The value could match more than one typed namespace.
    AmbiguousValue,
    /// The dynamic function is not admitted for the property's schema.
    UnsupportedFunction,
    /// A dynamic variable reference is malformed.
    InvalidVariable,
    /// A variant or arbitrary pair is outside the closed boundary.
    InvalidVariant,
    /// A declarative extension revision is not consumable.
    ExtensionRevision,
    /// A declarative extension conflicts with a canonical contract.
    ExtensionConflict,
    /// A declarative extension graph is cyclic.
    ExtensionCycle,
    /// A bounded compiler collection is full.
    LimitExceeded,
    /// The tokenizer rejected the source before compilation.
    Tokenizer,
}

impl StyleValueCompileErrorKind {
    /// Return the stable diagnostic code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::UnknownUtility => "SYTUI_STYLE_UNKNOWN_UTILITY",
            Self::UnknownProperty => "SYTUI_STYLE_UNKNOWN_PROPERTY",
            Self::UnsupportedProperty => "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
            Self::ContextOnlyProperty => "SYTUI_STYLE_CONTEXT_ONLY_PROPERTY",
            Self::InvalidValue => "SYTUI_STYLE_INVALID_VALUE",
            Self::AmbiguousValue => "SYTUI_STYLE_AMBIGUOUS_VALUE",
            Self::UnsupportedFunction => "SYTUI_STYLE_UNSUPPORTED_FUNCTION",
            Self::InvalidVariable => "SYTUI_STYLE_INVALID_VARIABLE",
            Self::InvalidVariant => "SYTUI_STYLE_INVALID_VARIANT",
            Self::ExtensionRevision => "SYTUI_STYLE_EXTENSION_REVISION",
            Self::ExtensionConflict => "SYTUI_STYLE_EXTENSION_CONFLICT",
            Self::ExtensionCycle => "SYTUI_STYLE_EXTENSION_CYCLE",
            Self::LimitExceeded => "SYTUI_STYLE_LIMIT_EXCEEDED",
            Self::Tokenizer => "SYTUI_STYLE_TOKENIZER",
        }
    }

    /// Alias for the wire-facing diagnostic code.
    pub const fn code(self) -> &'static str {
        self.as_str()
    }
}

/// A stable error retaining the source span that caused compilation to fail.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleValueCompileError {
    kind: StyleValueCompileErrorKind,
    span: ByteSpan,
    property: Option<StylePropertyId>,
    offending: String,
    detail: String,
}

impl StyleValueCompileError {
    fn new(
        kind: StyleValueCompileErrorKind,
        span: ByteSpan,
        property: Option<StylePropertyId>,
        offending: impl Into<String>,
        detail: impl Into<String>,
    ) -> Self {
        Self { kind, span, property, offending: offending.into(), detail: detail.into() }
    }

    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleValueCompileErrorKind {
        self.kind
    }

    /// Return the stable diagnostic code.
    pub const fn code(&self) -> &'static str {
        self.kind.as_str()
    }

    /// Return the exact UTF-8 byte span retained by the tokenizer.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the source provenance span (an alias for span).
    pub const fn provenance(&self) -> ByteSpan {
        self.span
    }

    /// Return the canonical property, when one was resolved before failure.
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the offending value fragment.
    pub fn offending(&self) -> &str {
        &self.offending
    }

    /// Return the stable detail without the source prefix.
    pub fn detail(&self) -> &str {
        &self.detail
    }

    /// Return the complete stable source diagnostic.
    pub fn message(&self) -> String {
        self.to_string()
    }
}

impl fmt::Display for StyleValueCompileError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            formatter,
            "{}: {} ({:?}) at bytes {}..{}",
            self.kind.as_str(),
            self.detail,
            self.offending,
            self.span.start(),
            self.span.end()
        )
    }
}

impl std::error::Error for StyleValueCompileError {}

/// The structured source behind one dynamic slot.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleValueSlotExpression {
    /// A late-bound theme/custom-property reference.
    Variable(StyleTokenReference),
    /// A bounded function whose arguments remain separate values.
    Function { name: String, arguments: Vec<String> },
}

impl StyleValueSlotExpression {
    /// Return the function or variable name.
    pub fn name(&self) -> &str {
        match self {
            Self::Variable(reference) => reference.name(),
            Self::Function { name, .. } => name,
        }
    }

    /// Return function arguments, or an empty slice for a variable.
    pub fn arguments(&self) -> &[String] {
        match self {
            Self::Variable(_) => &[],
            Self::Function { arguments, .. } => arguments,
        }
    }

    /// Return the canonical token reference, when this is a variable slot.
    pub fn reference(&self) -> Option<&StyleTokenReference> {
        match self {
            Self::Variable(reference) => Some(reference),
            Self::Function { .. } => None,
        }
    }
}

/// Opaque identity for one dynamic value slot.
///
/// The owner and generation fields make a slot meaningful only for the
/// compiler generation that issued it. This prevents a stale numeric index
/// from being applied to another program or a later compilation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleValueSlotId {
    owner: u64,
    generation: u32,
    index: u32,
}

impl StyleValueSlotId {
    /// Reconstruct a slot identity received from the canonical parameter
    /// mutation boundary.
    ///
    /// # Errors
    ///
    /// Returns `None` for a zero owner or an index outside the slot bound.
    pub(crate) const fn from_parts(owner: u64, generation: u32, index: u32) -> Option<Self> {
        if owner == 0 || index >= MAX_STYLE_VALUE_SLOTS_U32 {
            None
        } else {
            Some(Self { owner, generation, index })
        }
    }

    /// Return the zero-based slot number.
    pub const fn get(self) -> usize {
        self.index as usize
    }

    /// Return the compiler owner that issued this slot.
    pub const fn owner(self) -> u64 {
        self.owner
    }

    /// Return the compiler generation that issued this slot.
    pub const fn generation(self) -> u32 {
        self.generation
    }
}

/// A typed parameter slot for one late-bound runtime value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleValueSlot {
    id: StyleValueSlotId,
    property: StylePropertyId,
    value_type: StyleValueType,
    source: ByteSpan,
    expression: StyleValueSlotExpression,
}

impl StyleValueSlot {
    /// Return the zero-based slot index.
    pub const fn index(&self) -> usize {
        self.id.get()
    }

    /// Return the opaque slot identity.
    pub const fn id(&self) -> StyleValueSlotId {
        self.id
    }

    /// Return the property receiving the runtime value.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the full schema expected by this slot.
    pub const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the schema kind expected by this slot.
    pub const fn kind(&self) -> StyleValueKind {
        self.value_type.kind()
    }

    /// Return the source span of the dynamic value.
    pub const fn source(&self) -> ByteSpan {
        self.source
    }

    /// Return the structured dynamic expression.
    pub const fn expression(&self) -> &StyleValueSlotExpression {
        &self.expression
    }
}

/// A value emitted by the compiler.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CompiledStyleValue {
    /// A value that can enter the canonical registry/cascade immediately.
    Static(StyleValue),
    /// A validated context-bearing length retained for a later layout pass.
    Length(StyleLength),
    /// A value supplied by a typed runtime parameter slot.
    Slot(StyleValueSlot),
}

impl CompiledStyleValue {
    /// Return a canonical static value, when this value is not dynamic.
    pub fn static_value(&self) -> Option<&StyleValue> {
        match self {
            Self::Static(value) => Some(value),
            Self::Length(_) | Self::Slot(_) => None,
        }
    }

    /// Return a typed length, when this value carries one.
    pub const fn style_length(&self) -> Option<&StyleLength> {
        match self {
            Self::Length(value) => Some(value),
            Self::Static(_) | Self::Slot(_) => None,
        }
    }

    /// Return a runtime slot, when this value is late-bound.
    pub const fn slot(&self) -> Option<&StyleValueSlot> {
        match self {
            Self::Slot(value) => Some(value),
            Self::Static(_) | Self::Length(_) => None,
        }
    }
}

/// One compiled utility declaration with source provenance.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CompiledStyleDeclaration {
    property: StylePropertyId,
    value: CompiledStyleValue,
    provenance: crate::UtilityTokenProvenance,
}

impl CompiledStyleDeclaration {
    /// Return the canonical property identity.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the typed compiled value.
    pub const fn value(&self) -> &CompiledStyleValue {
        &self.value
    }

    /// Return the exact token/body/prefix source spans.
    pub const fn provenance(&self) -> &crate::UtilityTokenProvenance {
        &self.provenance
    }

    /// Return the complete token source span.
    pub const fn source_span(&self) -> ByteSpan {
        self.provenance.token()
    }
}

/// A compiled utility list and its typed runtime slots.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleValueCompilation {
    declarations: Vec<CompiledStyleDeclaration>,
    slots: Vec<StyleValueSlot>,
    catalog: StyleCatalogIdentity,
    extensions: StyleExtensionIdentity,
}

impl StyleValueCompilation {
    /// Return declarations in tokenizer/source order.
    pub fn declarations(&self) -> &[CompiledStyleDeclaration] {
        &self.declarations
    }

    /// Alias for declarations.
    pub fn values(&self) -> &[CompiledStyleDeclaration] {
        self.declarations()
    }

    /// Return all dynamic slots in stable allocation order.
    pub fn slots(&self) -> &[StyleValueSlot] {
        &self.slots
    }

    /// Return the catalog/registry revisions that admitted this compilation.
    pub const fn catalog_identity(&self) -> StyleCatalogIdentity {
        self.catalog
    }

    /// Return the declarative extension identity that admitted this
    /// compilation, or the empty identity for the canonical vocabulary.
    pub const fn extension_identity(&self) -> StyleExtensionIdentity {
        self.extensions
    }

    /// Alias for [`Self::extension_identity`].
    pub const fn extensions(&self) -> StyleExtensionIdentity {
        self.extension_identity()
    }

    /// Return whether this compilation has no declarations.
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }

    /// Return the number of declarations.
    pub fn len(&self) -> usize {
        self.declarations.len()
    }

    /// Iterate declarations in source order.
    pub fn iter(&self) -> impl Iterator<Item = &CompiledStyleDeclaration> {
        self.declarations.iter()
    }
}

/// Stateful compiler retaining bounded slot indices across utility tokens.
pub struct StyleValueCompiler<'a> {
    catalog: &'a StyleCatalog,
    extensions: Option<&'a StyleExtensionRegistry>,
    slots: Vec<StyleValueSlot>,
    owner: u64,
    generation: u32,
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
        let mut declarations = Vec::new();
        let result = self.compile_token_expanded(token, &mut Vec::new(), &mut declarations, false);
        let result = result.and_then(|()| {
            if declarations.len() == 1 {
                Ok(declarations.remove(0))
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
        let active = vec![true; parsed.len()];
        self.compile_list_with_activation(parsed, &active)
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
        debug_assert_eq!(parsed.len(), active.len());
        let slot_start = self.slots.len();
        let mut declarations = Vec::with_capacity(parsed.len());
        for (token, is_active) in parsed.iter().zip(active.iter().copied()) {
            if let Err(error) = self.validate_extensions(token.body_span()) {
                self.slots.truncate(slot_start);
                return Err(error);
            }
            let declaration_start = declarations.len();
            let token_slot_start = self.slots.len();
            match self.compile_token_expanded(token, &mut Vec::new(), &mut declarations, true) {
                Ok(()) => {}
                Err(error) => {
                    self.slots.truncate(slot_start);
                    return Err(error);
                }
            }
            if declarations.len() > crate::MAX_CLASS_NAME_TOKENS {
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
                declarations.truncate(declaration_start);
                self.slots.truncate(token_slot_start);
            }
        }
        Ok(StyleValueCompilation {
            declarations,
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

    fn validate_extensions(&self, span: ByteSpan) -> Result<(), StyleValueCompileError> {
        if let Some(extensions) = self.extensions {
            extensions
                .validate_against(self.catalog)
                .map_err(|error| extension_error(&error, span, None, "style extension registry"))?;
        }
        Ok(())
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Utility aliases, arbitrary properties, and canonical border expansion share one admission path."
    )]
    fn compile_token_expanded(
        &mut self,
        token: &UtilityToken,
        stack: &mut Vec<String>,
        declarations: &mut Vec<CompiledStyleDeclaration>,
        // Single-token callers retain their one-declaration API; list
        // compilation expands uniform borders for cascade consumers.
        expand_uniform_border_width: bool,
    ) -> Result<(), StyleValueCompileError> {
        let body = token.unescaped_body();
        if let Some(extensions) = self.extensions {
            if let Some(resolved) = extensions
                .resolve_utility(self.catalog, &body)
                .map_err(|error| extension_error(&error, token.body_span(), None, &body))?
            {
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
                            declarations,
                            expand_uniform_border_width,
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
                    expand_uniform_border_width,
                    declarations,
                )?;
                return Ok(());
            }
        }
        self.validate_variants(token)?;
        if let Some(property) = unsupported_utility_property(&body) {
            return Err(compile_error(
                StyleValueCompileErrorKind::UnsupportedProperty,
                token.body_span(),
                None,
                property,
                "utility has no retained terminal-cell semantics",
            ));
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
                if let Some(entry) =
                    self.catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, property).cloned()
                {
                    self.push_property_declarations(
                        token,
                        entry.id(),
                        value,
                        expand_uniform_border_width,
                        declarations,
                    )?;
                    return Ok(());
                }
            }
        }
        if let Some(contract) = self
            .catalog
            .utility_contracts()
            .iter()
            .copied()
            .find(|contract| contract.utility() == body && contract.properties().len() > 1)
        {
            let value = contract.values().first().copied().ok_or_else(|| {
                compile_error(
                    StyleValueCompileErrorKind::InvalidValue,
                    token.body_span(),
                    None,
                    body.clone(),
                    "compound utility contract must include one fixed value",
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
            let mut compound = Vec::with_capacity(contract.properties().len());
            for property in expected_properties.iter().copied() {
                let entry = self.entry(token, property)?.clone();
                let value = self.parse_value(&entry, value, token.body_span())?;
                compound.push(CompiledStyleDeclaration {
                    property: entry.id(),
                    value,
                    provenance: token.provenance(),
                });
            }
            if compound.len() != expected_properties.len()
                || compound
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
            declarations.extend(compound);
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
        self.validate_variants(token)?;
        self.push_property_declarations(
            token,
            spec.property,
            &spec.value,
            expand_uniform_border_width,
            declarations,
        )?;
        Ok(())
    }

    fn push_property_declarations(
        &mut self,
        token: &UtilityToken,
        property: StylePropertyId,
        raw: &str,
        expand_uniform_border_width: bool,
        declarations: &mut Vec<CompiledStyleDeclaration>,
    ) -> Result<(), StyleValueCompileError> {
        let entry = self.entry(token, property)?.clone();
        self.push_compiled_declaration(&entry, raw, token, declarations)?;
        if expand_uniform_border_width && entry.name() == "border-width" {
            for name in BORDER_WIDTH_LONGHANDS {
                let property = self
                    .catalog
                    .get_by_name(crate::STYLE_CORE_NAMESPACE, name)
                    .ok_or_else(|| {
                        compile_error(
                            StyleValueCompileErrorKind::UnknownProperty,
                            token.body_span(),
                            None,
                            name,
                            "uniform border width longhand is absent from the style catalog",
                        )
                    })?
                    .id();
                let entry = self.entry(token, property)?.clone();
                self.push_compiled_declaration(&entry, raw, token, declarations)?;
            }
        }
        Ok(())
    }

    fn push_compiled_declaration(
        &mut self,
        entry: &StyleCatalogEntry,
        raw: &str,
        token: &UtilityToken,
        declarations: &mut Vec<CompiledStyleDeclaration>,
    ) -> Result<(), StyleValueCompileError> {
        let value = self.parse_value(entry, raw, token.body_span())?;
        declarations.push(CompiledStyleDeclaration {
            property: entry.id(),
            value,
            provenance: token.provenance(),
        });
        Ok(())
    }

    fn entry(
        &self,
        token: &UtilityToken,
        property: StylePropertyId,
    ) -> Result<&StyleCatalogEntry, StyleValueCompileError> {
        let entry = self.catalog.get(property).ok_or_else(|| {
            compile_error(
                StyleValueCompileErrorKind::UnknownProperty,
                token.body_span(),
                None,
                property.get().to_string(),
                "utility property is absent from the style catalog",
            )
        })?;
        if !entry.is_supported() {
            return Err(compile_error(
                StyleValueCompileErrorKind::UnsupportedProperty,
                token.body_span(),
                Some(entry.id()),
                entry.name(),
                "style catalog property is an explicit unsupported boundary",
            ));
        }
        if !entry.is_authorable() {
            return Err(compile_error(
                StyleValueCompileErrorKind::ContextOnlyProperty,
                token.body_span(),
                Some(entry.id()),
                entry.name(),
                "context-only style properties cannot be authored by utilities",
            ));
        }
        Ok(entry)
    }

    fn validate_variants(&self, token: &UtilityToken) -> Result<(), StyleValueCompileError> {
        for prefix in token.prefixes() {
            let name = prefix.unescaped();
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
                    prefix.span(),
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
                    prefix.span(),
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
                        prefix.span(),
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
                .map_err(|error| extension_error(&error, prefix.span(), None, &name))?
                .unwrap_or(false);
            if (!supported && !custom) || unsupported_container {
                return Err(compile_error(
                    StyleValueCompileErrorKind::InvalidVariant,
                    prefix.span(),
                    None,
                    &name,
                    "utility variant is not admitted by the style catalog",
                ));
            }
        }
        Ok(())
    }

    #[expect(
        clippy::too_many_lines,
        reason = "The schema match keeps every canonical value kind in one admission boundary."
    )]
    fn parse_value(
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
                } else if let Ok(color) = parse_color(value) {
                    StyleValue::Color(color)
                } else if is_identifier(value) {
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
            StyleValueType::Text { .. } => StyleValue::text(value),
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

#[derive(Clone, Debug)]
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
        let value = unwrap_arbitrary(raw)?;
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
        candidates.push((kind, property, value));
    }
    if candidates.len() == 1 {
        let (_, property, value) = candidates.pop()?;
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
    let (_, property, value) =
        candidates.into_iter().find(|(candidate, _, _)| *candidate == kind)?;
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

fn unwrap_arbitrary(value: &str) -> Option<String> {
    if value.starts_with('[') || value.starts_with('(') {
        let close = if value.starts_with('[') { ']' } else { ')' };
        if !value.ends_with(close) || value.len() < 3 {
            return None;
        }
        return Some(value[1..value.len() - 1].to_owned());
    }
    Some(value.to_owned())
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

fn unsupported_utility_property(body: &str) -> Option<&'static str> {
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

fn split_type_hint(value: &str) -> (Option<&str>, &str) {
    let Some((hint, remainder)) = value.split_once(':') else { return (None, value) };
    if matches!(hint, "length" | "color" | "number" | "integer" | "percentage" | "list") {
        (Some(hint), remainder)
    } else {
        (None, value)
    }
}

fn hint_matches_schema(hint: &str, schema: &StyleValueType) -> bool {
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

fn dynamic_value_allowed(entry: &StyleCatalogEntry) -> bool {
    match entry.value_type() {
        StyleValueType::Length { .. } | StyleValueType::Text { .. } => {
            matches!(entry.value_policy(), StyleCatalogValuePolicy::Registry)
        }
        StyleValueType::Bytes { .. } => false,
        _ => true,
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

fn function_parts(value: &str) -> Option<(&str, Vec<String>)> {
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

fn function_nesting(value: &str) -> usize {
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

fn split_arguments(value: &str) -> Result<Vec<String>, ()> {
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

fn validate_length_schema(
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

fn parse_integer(value: &str) -> Result<i64, String> {
    if value.is_empty()
        || !value.bytes().enumerate().all(|(index, byte)| {
            byte.is_ascii_digit() || (index == 0 && (byte == b'-' || byte == b'+'))
        })
    {
        return Err("value must be a signed decimal integer".to_owned());
    }
    value.parse::<i64>().map_err(|_| "integer is outside the signed range".to_owned())
}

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

fn parse_scaled(value: &str, scale: u8) -> Result<i64, String> {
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

fn parse_decimal(value: &str, fraction_digits: u8) -> Result<i64, String> {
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

fn parse_color(value: &str) -> Result<PaintColor, String> {
    for prefix in
        ["ansi16:", "ansi16-", "ansi256:", "ansi256-", "truecolor:", "truecolor-", "rgb:", "rgb-"]
    {
        if let Some(payload) = value.strip_prefix(prefix) {
            if prefix.starts_with("ansi16") {
                return parse_color(payload);
            }
            if prefix.starts_with("ansi256") {
                let index = payload
                    .parse::<u16>()
                    .map_err(|_| "ansi256 color index is invalid".to_owned())?;
                if index > 255 {
                    return Err("ansi256 color index is outside 0..=255".to_owned());
                }
                let index = u8::try_from(index)
                    .map_err(|_| "ansi256 color index is outside 0..=255".to_owned())?;
                return Ok(xterm_color(index));
            }
            if payload.len() != 6 {
                return Err("truecolor literals require six hexadecimal digits".to_owned());
            }
            let red = hex_pair(payload.as_bytes()[0], payload.as_bytes()[1])
                .ok_or_else(|| "truecolor red channel is invalid".to_owned())?;
            let green = hex_pair(payload.as_bytes()[2], payload.as_bytes()[3])
                .ok_or_else(|| "truecolor green channel is invalid".to_owned())?;
            let blue = hex_pair(payload.as_bytes()[4], payload.as_bytes()[5])
                .ok_or_else(|| "truecolor blue channel is invalid".to_owned())?;
            return Ok(PaintColor::rgb(red, green, blue));
        }
    }
    if let Some(hex) = value.strip_prefix('#') {
        let bytes = match hex.len() {
            3 | 4 => hex
                .bytes()
                .map(|byte| hex_digit(byte).map(|value| value * 17))
                .collect::<Option<Vec<_>>>(),
            6 | 8 => hex
                .as_bytes()
                .chunks_exact(2)
                .map(|pair| Some(hex_digit(pair[0])? * 16 + hex_digit(pair[1])?))
                .collect::<Option<Vec<_>>>(),
            _ => None,
        }
        .ok_or_else(|| "color hex must use #rgb, #rgba, #rrggbb, or #rrggbbaa".to_owned())?;
        return Ok(match bytes.as_slice() {
            [red, green, blue] => PaintColor::rgb(*red, *green, *blue),
            [red, green, blue, alpha] => PaintColor::rgba(*red, *green, *blue, *alpha),
            _ => return Err("color hex has an invalid channel count".to_owned()),
        });
    }
    if let Some((name, arguments)) = function_parts(value) {
        if name != "rgb" && name != "rgba" {
            return Err("only rgb() and rgba() are admitted color functions".to_owned());
        }
        let (channels, alpha) = color_arguments(arguments)?;
        return Ok(PaintColor::rgba(channels[0], channels[1], channels[2], alpha));
    }
    let normalized = value.to_ascii_lowercase();
    let (red, green, blue) = match normalized.as_str() {
        "black" => (0, 0, 0),
        "red" => (128, 0, 0),
        "green" => (0, 128, 0),
        "yellow" => (128, 128, 0),
        "blue" => (0, 0, 128),
        "magenta" | "purple" => (128, 0, 128),
        "cyan" => (0, 128, 128),
        "white" => (192, 192, 192),
        "bright-black" | "gray" | "grey" => (128, 128, 128),
        "bright-red" => (255, 0, 0),
        "bright-green" => (0, 255, 0),
        "bright-yellow" => (255, 255, 0),
        "bright-blue" => (0, 0, 255),
        "bright-magenta" => (255, 0, 255),
        "bright-cyan" => (0, 255, 255),
        "bright-white" => (255, 255, 255),
        "transparent" => return Ok(PaintColor::rgba(0, 0, 0, 0)),
        _ => return Err("color is not a supported terminal name or literal".to_owned()),
    };
    Ok(PaintColor::rgb(red, green, blue))
}

fn color_arguments(arguments: Vec<String>) -> Result<([u8; 3], u8), String> {
    let values = if arguments.len() == 1 {
        arguments[0]
            .split_ascii_whitespace()
            .flat_map(|value| value.split('/'))
            .map(str::to_owned)
            .collect::<Vec<_>>()
    } else {
        arguments
    };
    if values.len() != 3 && values.len() != 4 {
        return Err("rgb() requires three channels and optional alpha".to_owned());
    }
    let channels = [
        parse_color_channel(&values[0])?,
        parse_color_channel(&values[1])?,
        parse_color_channel(&values[2])?,
    ];
    let alpha = if let Some(value) = values.get(3) { parse_alpha(value)? } else { 255 };
    Ok((channels, alpha))
}

fn parse_color_channel(value: &str) -> Result<u8, String> {
    if let Some(value) = value.strip_suffix('%') {
        let percent = parse_decimal(value, 0)?;
        let scaled = percent
            .checked_mul(255)
            .and_then(|value| value.checked_add(50))
            .ok_or_else(|| "color percentage overflows".to_owned())?
            / 100;
        return u8::try_from(scaled).map_err(|_| "color percentage is outside 0..=100".to_owned());
    }
    let value = parse_integer(value)?;
    u8::try_from(value).map_err(|_| "color channel is outside 0..=255".to_owned())
}

fn parse_alpha(value: &str) -> Result<u8, String> {
    if let Some(value) = value.strip_suffix('%') {
        let percent = parse_decimal(value, 0)?;
        let percent =
            u8::try_from(percent).map_err(|_| "alpha percentage is outside 0..=100".to_owned())?;
        let scaled = (u16::from(percent) * 255 + 50) / 100;
        return u8::try_from(scaled).map_err(|_| "alpha percentage overflows".to_owned());
    }
    if value.contains('.') {
        let scaled = parse_scaled(value, 3)
            .map_err(|_| "alpha decimal must be between 0 and 1".to_owned())?;
        if !(0..=1_000).contains(&scaled) {
            return Err("alpha decimal must be between 0 and 1".to_owned());
        }
        return u8::try_from(
            scaled
                .checked_mul(255)
                .and_then(|value| value.checked_add(500))
                .ok_or_else(|| "alpha decimal overflows".to_owned())?
                / 1_000,
        )
        .map_err(|_| "alpha decimal must be between 0 and 1".to_owned());
    }
    let value = parse_integer(value)?;
    u8::try_from(value).map_err(|_| "alpha is outside 0..=255".to_owned())
}

fn hex_digit(value: u8) -> Option<u8> {
    match value {
        b'0'..=b'9' => Some(value - b'0'),
        b'a'..=b'f' => Some(value - b'a' + 10),
        b'A'..=b'F' => Some(value - b'A' + 10),
        _ => None,
    }
}

fn hex_pair(high: u8, low: u8) -> Option<u8> {
    Some(hex_digit(high)? * 16 + hex_digit(low)?)
}

fn xterm_color(index: u8) -> PaintColor {
    match index {
        0 => PaintColor::rgb(0, 0, 0),
        1 => PaintColor::rgb(128, 0, 0),
        2 => PaintColor::rgb(0, 128, 0),
        3 => PaintColor::rgb(128, 128, 0),
        4 => PaintColor::rgb(0, 0, 128),
        5 => PaintColor::rgb(128, 0, 128),
        6 => PaintColor::rgb(0, 128, 128),
        7 => PaintColor::rgb(192, 192, 192),
        8 => PaintColor::rgb(128, 128, 128),
        9 => PaintColor::rgb(255, 0, 0),
        10 => PaintColor::rgb(0, 255, 0),
        11 => PaintColor::rgb(255, 255, 0),
        12 => PaintColor::rgb(0, 0, 255),
        13 => PaintColor::rgb(255, 0, 255),
        14 => PaintColor::rgb(0, 255, 255),
        15 => PaintColor::rgb(255, 255, 255),
        16..=231 => {
            let index = index - 16;
            let red = color_cube_component(index / 36);
            let green = color_cube_component((index / 6) % 6);
            let blue = color_cube_component(index % 6);
            PaintColor::rgb(red, green, blue)
        }
        232..=255 => {
            let gray = 8 + (index - 232) * 10;
            PaintColor::rgb(gray, gray, gray)
        }
    }
}

fn color_cube_component(value: u8) -> u8 {
    if value == 0 { 0 } else { 55 + value * 40 }
}

fn is_identifier(value: &str) -> bool {
    !value.is_empty()
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn is_unsigned_decimal(value: &str) -> bool {
    !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit())
}

fn looks_like_length(value: &str) -> bool {
    is_unsigned_decimal(value)
        || value.ends_with('%')
        || ["c", "fr", "px", "vw", "vh", "cqw", "cqh"]
            .iter()
            .any(|suffix| value.strip_suffix(suffix).is_some_and(is_unsigned_decimal))
        || value.starts_with("minmax(")
}

fn looks_like_color(value: &str) -> bool {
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
        || matches!(
            value.to_ascii_lowercase().as_str(),
            "black"
                | "red"
                | "green"
                | "yellow"
                | "blue"
                | "magenta"
                | "purple"
                | "cyan"
                | "white"
                | "gray"
                | "grey"
                | "transparent"
                | "bright-black"
                | "bright-red"
                | "bright-green"
                | "bright-yellow"
                | "bright-blue"
                | "bright-magenta"
                | "bright-cyan"
                | "bright-white"
        )
        || (!is_unsigned_decimal(value) && is_identifier(value))
}

fn compile_error(
    kind: StyleValueCompileErrorKind,
    span: ByteSpan,
    property: Option<StylePropertyId>,
    offending: impl Into<String>,
    detail: impl Into<String>,
) -> StyleValueCompileError {
    StyleValueCompileError::new(kind, span, property, offending, detail)
}

fn extension_error(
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

fn tokenizer_error(error: &UtilityParseError) -> StyleValueCompileError {
    StyleValueCompileError::new(
        StyleValueCompileErrorKind::Tokenizer,
        error.span(),
        None,
        "utility source",
        error.to_string(),
    )
}
