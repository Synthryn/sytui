use std::fmt;

use crate::{
    ByteSpan, StyleCatalog, StyleExtensionIdentity, StyleLength, StylePropertyId,
    StyleTokenReference, StyleValue, StyleValueKind, StyleValueType,
};

/// Catalog revisions that admitted one typed style compilation.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleCatalogIdentity {
    catalog: sytui_protocol::Revision,
    registry: sytui_protocol::Revision,
    content_digest: u64,
}

impl StyleCatalogIdentity {
    /// Return the catalog revision.
    #[must_use]
    pub const fn catalog_revision(self) -> sytui_protocol::Revision {
        self.catalog
    }

    /// Return the registry revision.
    #[must_use]
    pub const fn registry_revision(self) -> sytui_protocol::Revision {
        self.registry
    }

    /// Return the canonical catalog/registry content digest.
    #[must_use]
    pub const fn content_digest(self) -> u64 {
        self.content_digest
    }

    /// Alias for [`Self::content_digest`].
    #[must_use]
    pub const fn digest(self) -> u64 {
        self.content_digest()
    }

    #[must_use]
    pub const fn from_catalog(catalog: &StyleCatalog) -> Self {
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

/// Stable classification for typed utility compilation failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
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
    #[must_use]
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
    #[must_use]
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
    pub(super) fn new(
        kind: StyleValueCompileErrorKind,
        span: ByteSpan,
        property: Option<StylePropertyId>,
        offending: impl Into<String>,
        detail: impl Into<String>,
    ) -> Self {
        Self { kind, span, property, offending: offending.into(), detail: detail.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> StyleValueCompileErrorKind {
        self.kind
    }

    /// Return the stable diagnostic code.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        self.kind.as_str()
    }

    /// Return the exact UTF-8 byte span retained by the tokenizer.
    #[must_use]
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the source provenance span (an alias for span).
    #[must_use]
    pub const fn provenance(&self) -> ByteSpan {
        self.span
    }

    /// Return the canonical property, when one was resolved before failure.
    #[must_use]
    pub const fn property(&self) -> Option<StylePropertyId> {
        self.property
    }

    /// Return the offending value fragment.
    #[must_use]
    pub fn offending(&self) -> &str {
        &self.offending
    }

    /// Return the stable detail without the source prefix.
    #[must_use]
    pub fn detail(&self) -> &str {
        &self.detail
    }

    /// Return the complete stable source diagnostic.
    #[must_use]
    pub fn message(&self) -> String {
        self.to_string()
    }
}

impl fmt::Display for StyleValueCompileError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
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
    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            Self::Variable(reference) => reference.name(),
            Self::Function { name, .. } => name,
        }
    }

    /// Return function arguments, or an empty slice for a variable.
    #[must_use]
    pub fn arguments(&self) -> &[String] {
        match self {
            Self::Variable(_) => &[],
            Self::Function { arguments, .. } => arguments,
        }
    }

    /// Return the canonical token reference, when this is a variable slot.
    #[must_use]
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
    pub(super) owner: u64,
    pub(super) generation: u32,
    pub(super) index: u32,
}

impl StyleValueSlotId {
    /// Reconstruct a slot identity received from the canonical parameter
    /// mutation boundary.
    ///
    /// # Errors
    ///
    /// Returns `None` for a zero owner or an index outside the slot bound.
    #[must_use]
    pub const fn from_parts(owner: u64, generation: u32, index: u32) -> Option<Self> {
        if owner == 0 || index >= MAX_STYLE_VALUE_SLOTS_U32 {
            None
        } else {
            Some(Self { owner, generation, index })
        }
    }

    /// Return the zero-based slot number.
    #[must_use]
    pub const fn get(self) -> usize {
        self.index as usize
    }

    /// Return the compiler owner that issued this slot.
    #[must_use]
    pub const fn owner(self) -> u64 {
        self.owner
    }

    /// Return the compiler generation that issued this slot.
    #[must_use]
    pub const fn generation(self) -> u32 {
        self.generation
    }
}

/// A typed parameter slot for one late-bound runtime value.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleValueSlot {
    pub(super) id: StyleValueSlotId,
    pub(super) property: StylePropertyId,
    pub(super) value_type: StyleValueType,
    pub(super) source: ByteSpan,
    pub(super) expression: StyleValueSlotExpression,
}

impl StyleValueSlot {
    /// Return the zero-based slot index.
    #[must_use]
    pub const fn index(&self) -> usize {
        self.id.get()
    }

    /// Return the opaque slot identity.
    #[must_use]
    pub const fn id(&self) -> StyleValueSlotId {
        self.id
    }

    /// Return the property receiving the runtime value.
    #[must_use]
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the full schema expected by this slot.
    #[must_use]
    pub const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the schema kind expected by this slot.
    #[must_use]
    pub const fn kind(&self) -> StyleValueKind {
        self.value_type.kind()
    }

    /// Return the source span of the dynamic value.
    #[must_use]
    pub const fn source(&self) -> ByteSpan {
        self.source
    }

    /// Return the structured dynamic expression.
    #[must_use]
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
    #[must_use]
    pub fn static_value(&self) -> Option<&StyleValue> {
        match self {
            Self::Static(value) => Some(value),
            Self::Length(_) | Self::Slot(_) => None,
        }
    }

    /// Return a typed length, when this value carries one.
    #[must_use]
    pub const fn style_length(&self) -> Option<&StyleLength> {
        match self {
            Self::Length(value) => Some(value),
            Self::Static(_) | Self::Slot(_) => None,
        }
    }

    /// Return a runtime slot, when this value is late-bound.
    #[must_use]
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
    pub(super) property: StylePropertyId,
    pub(super) value: CompiledStyleValue,
    pub(super) provenance: crate::UtilityTokenProvenance,
}

impl CompiledStyleDeclaration {
    /// Return the canonical property identity.
    #[must_use]
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the typed compiled value.
    #[must_use]
    pub const fn value(&self) -> &CompiledStyleValue {
        &self.value
    }

    /// Return the exact token/body/prefix source spans.
    #[must_use]
    pub const fn provenance(&self) -> &crate::UtilityTokenProvenance {
        &self.provenance
    }

    /// Return the complete token source span.
    #[must_use]
    pub const fn source_span(&self) -> ByteSpan {
        self.provenance.token()
    }
}

/// A compiled utility list and its typed runtime slots.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleValueCompilation {
    pub(super) declarations: Vec<CompiledStyleDeclaration>,
    pub(super) slots: Vec<StyleValueSlot>,
    pub(super) catalog: StyleCatalogIdentity,
    pub(super) extensions: StyleExtensionIdentity,
}

impl StyleValueCompilation {
    /// Return declarations in tokenizer/source order.
    #[must_use]
    pub fn declarations(&self) -> &[CompiledStyleDeclaration] {
        &self.declarations
    }

    /// Alias for declarations.
    #[must_use]
    pub fn values(&self) -> &[CompiledStyleDeclaration] {
        self.declarations()
    }

    /// Return all dynamic slots in stable allocation order.
    #[must_use]
    pub fn slots(&self) -> &[StyleValueSlot] {
        &self.slots
    }

    /// Return the catalog/registry revisions that admitted this compilation.
    #[must_use]
    pub const fn catalog_identity(&self) -> StyleCatalogIdentity {
        self.catalog
    }

    /// Return the declarative extension identity that admitted this
    /// compilation, or the empty identity for the canonical vocabulary.
    #[must_use]
    pub const fn extension_identity(&self) -> StyleExtensionIdentity {
        self.extensions
    }

    /// Alias for [`Self::extension_identity`].
    #[must_use]
    pub const fn extensions(&self) -> StyleExtensionIdentity {
        self.extension_identity()
    }

    /// Return whether this compilation has no declarations.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }

    /// Return the number of declarations.
    #[must_use]
    pub fn len(&self) -> usize {
        self.declarations.len()
    }

    /// Iterate declarations in source order.
    pub fn iter(&self) -> impl Iterator<Item = &CompiledStyleDeclaration> {
        self.declarations.iter()
    }
}

impl StyleValueCompilation {
    #[must_use]
    pub fn rich_style_bytes(&self, measure: crate::RichStyleMeasure) -> Option<usize> {
        let mut rich = false;
        let mut bytes = 0_usize;
        for declaration in &self.declarations {
            if let CompiledStyleValue::Static(value) = &declaration.value {
                if crate::style_value_residency::is_rich(value) {
                    rich = true;
                    bytes = bytes
                        .checked_add(crate::style_value_residency::value_bytes(value, measure)?)?
                        .checked_add(declaration.provenance.rich_storage_bytes(measure)?)?;
                }
            }
        }
        if rich {
            bytes = bytes.checked_add(crate::vector_bytes(&self.declarations, measure)?)?;
        }
        Some(bytes)
    }
}
