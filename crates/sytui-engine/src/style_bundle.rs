//! Deterministic, frontend-neutral artifacts for compiled style programs.
//!
//! A bundle is deliberately a data format, not another source compiler.  It
//! records the registry contract, theme metadata, typed program declarations,
//! parameter schemas/defaults, and bounded source witnesses so another
//! runtime can admit the same compiled result without trusting process-local
//! allocator identities.

use std::{fmt, str};

use sytui_protocol::{Revision, RevisionError};

use crate::{
    ByteSpan, CompiledStyleValue, DEFAULT_MAX_DIAGNOSTICS, DEFAULT_MAX_FILE_BYTES,
    MAX_CLASS_NAME_LENGTH, MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES, MAX_STYLE_ENUM_VALUES,
    MAX_STYLE_INITIAL_VALUE_BYTES, MAX_STYLE_PARAMETER_NAME_BYTES, MAX_STYLE_PROGRAM_DECLARATIONS,
    MAX_STYLE_THEME_BYTES_VALUE, MAX_STYLE_THEME_NAMESPACE_BYTES, MAX_STYLE_THEME_TOKEN_NAME_BYTES,
    MAX_STYLE_THEME_TOKENS, MAX_STYLE_THEME_VALUE_BYTES, MAX_STYLE_VALUE_FUNCTION_ARGUMENTS,
    MAX_STYLE_VALUE_SLOTS, PaintColor, SourceCandidate, SourceDiagnostic, SourceDiagnosticKind,
    StyleCatalog, StyleCatalogIdentity, StyleExtensionIdentity, StyleExtensionRegistry,
    StyleLength, StyleProgram, StylePropertyId, StyleRegistry, StyleRegistryError,
    StyleRegistryErrorKind, StyleSemanticColor, StyleSourceContribution, StyleSourceProvenance,
    StyleSourceProvenanceMap, StyleSourceSite, StyleTheme, StyleThemeIdentity, StyleToken,
    StyleTokenReference, StyleTokenValue, StyleValue, StyleValueKind, StyleValueSlotExpression,
    StyleValueType, UtilityTokenProvenance,
};

/// Magic bytes at the beginning of a canonical style bundle.
pub const STYLE_BUNDLE_MAGIC: [u8; 4] = *b"SYTB";
/// Bundle revision currently emitted and consumed by the engine.
///
/// Revision `0.3` adds canonical catalog content and declarative extension
/// identities to the payload; the decoder intentionally does not consume the
/// incompatible `0.2` layout.
pub const CURRENT_STYLE_BUNDLE_REVISION: Revision = Revision::new(0, 3);
/// Maximum deduplicated programs retained by one bundle.
pub const MAX_STYLE_BUNDLE_PROGRAMS: usize = 256;
/// Maximum raw programs or semantically valid scanner candidates admitted before
/// semantic deduplication.
///
/// This separate bound keeps unbounded input iterators from growing the builder
/// without preventing ordinary source repetition from deduplicating successfully.
const MAX_STYLE_BUNDLE_RAW_INPUTS: usize = MAX_STYLE_BUNDLE_PROGRAMS * 4;
/// Maximum source witnesses retained by one program.
pub const MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE: usize = 1_024;
/// Maximum source witnesses retained by one bundle.
pub const MAX_STYLE_BUNDLE_PROVENANCE: usize = 16_384;
/// Maximum diagnostics retained by one bundle.
pub const MAX_STYLE_BUNDLE_DIAGNOSTICS: usize = DEFAULT_MAX_DIAGNOSTICS;
/// Maximum theme tokens retained by one bundle.
pub const MAX_STYLE_BUNDLE_THEME_TOKENS: usize = MAX_STYLE_THEME_TOKENS;
/// Maximum encoded bytes for one complete bundle, including its checksum.
pub const MAX_STYLE_BUNDLE_BYTES: usize = 8 * 1_024 * 1_024;
/// Maximum source-file byte span retained in one provenance record.
pub const MAX_STYLE_BUNDLE_SOURCE_BYTES: usize = DEFAULT_MAX_FILE_BYTES;
/// Maximum source-site records retained by one bundle provenance map.
pub const MAX_STYLE_BUNDLE_SOURCE_SITES: usize = crate::MAX_STYLE_PROVENANCE_SITES;
/// Maximum bytes in one encoded bundle string.
pub const MAX_STYLE_BUNDLE_STRING_BYTES: usize = MAX_CLASS_NAME_LENGTH;

const STYLE_BUNDLE_CHECKSUM_BYTES: usize = 8;
const HASH_OFFSET: u64 = 14_695_981_039_346_656_037;
const HASH_PRIME: u64 = 1_099_511_628_211;

/// Stable classification for bundle construction and decoding failures.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleBundleErrorKind {
    /// The bundle or embedded registry revision is not consumable.
    IncompatibleRevision,
    /// The bundle header magic is not recognized.
    InvalidMagic,
    /// The payload checksum does not match its bytes.
    InvalidChecksum,
    /// The payload is malformed or not canonical.
    InvalidEncoding,
    /// The bundle catalog identity differs from the requested catalog.
    CatalogMismatch,
    /// A program was compiled against a different theme generation/identity.
    ThemeMismatch,
    /// The embedded registry identity differs from the catalog identity.
    RegistryMismatch,
    /// A program or typed value is not valid for the catalog.
    InvalidProgram,
    /// Theme metadata cannot be admitted or validated.
    InvalidTheme,
    /// A source witness is malformed.
    InvalidProvenance,
    /// A collection or encoded payload exceeds a hard bound.
    LimitExceeded,
    /// A checked size or identity calculation overflowed.
    ArithmeticOverflow,
}

/// Error returned when a style bundle cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleBundleError {
    kind: StyleBundleErrorKind,
    message: String,
}

impl StyleBundleError {
    fn new(kind: StyleBundleErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::LimitExceeded, message)
    }

    fn invalid_encoding(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::InvalidEncoding, message)
    }

    fn invalid_program(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::InvalidProgram, message)
    }

    fn invalid_provenance(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::InvalidProvenance, message)
    }

    fn overflow(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::ArithmeticOverflow, message)
    }

    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleBundleErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleBundleError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleBundleError {}

fn registry_error(error: &StyleRegistryError) -> StyleBundleError {
    let kind = match error.kind() {
        StyleRegistryErrorKind::IncompatibleRevision => StyleBundleErrorKind::IncompatibleRevision,
        StyleRegistryErrorKind::LimitExceeded => StyleBundleErrorKind::LimitExceeded,
        _ => StyleBundleErrorKind::InvalidEncoding,
    };
    StyleBundleError::new(kind, error.to_string())
}

fn revision_error(error: RevisionError) -> StyleBundleError {
    StyleBundleError::new(
        StyleBundleErrorKind::IncompatibleRevision,
        format!("style bundle revision is incompatible: {error}"),
    )
}

/// Deterministic identity for one bundle's source and contract inputs.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleBundleInputIdentity(u64);

impl StyleBundleInputIdentity {
    /// Construct an identity from a non-zero digest.
    pub const fn new(digest: u64) -> Option<Self> {
        if digest == 0 { None } else { Some(Self(digest)) }
    }

    /// Return the stable input digest.
    pub const fn digest(self) -> u64 {
        self.0
    }

    /// Alias for [`Self::digest`].
    pub const fn get(self) -> u64 {
        self.digest()
    }
}

/// Deterministic identifier assigned to a program within one bundle.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleBundleProgramId(u32);

impl StyleBundleProgramId {
    /// Construct a bounded one-based program identifier.
    pub fn new(value: u32) -> Option<Self> {
        if value == 0 || value > u32::try_from(MAX_STYLE_BUNDLE_PROGRAMS).unwrap_or(u32::MAX) {
            None
        } else {
            Some(Self(value))
        }
    }

    /// Return the one-based identifier.
    pub const fn get(self) -> u32 {
        self.0
    }
}

/// Deterministic parameter identity within one bundle program.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleBundleParameterId {
    program: StyleBundleProgramId,
    slot: u32,
}

impl StyleBundleParameterId {
    /// Construct a parameter identity for one bounded slot.
    pub fn new(program: StyleBundleProgramId, slot: u32) -> Option<Self> {
        if slot < u32::try_from(MAX_STYLE_VALUE_SLOTS).unwrap_or(u32::MAX) {
            Some(Self { program, slot })
        } else {
            None
        }
    }

    /// Return the owning bundle program.
    pub const fn program(self) -> StyleBundleProgramId {
        self.program
    }

    /// Return the zero-based slot index.
    pub const fn slot(self) -> u32 {
        self.slot
    }
}

/// Source-file witness attached to one deduplicated program.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleBundleSourceProvenance {
    file: String,
    span: ByteSpan,
    source_digest: u64,
}

impl StyleBundleSourceProvenance {
    /// Construct a source witness without a source-content digest.
    ///
    /// # Errors
    ///
    /// Returns an error when the path or span exceeds the bundle bounds.
    pub fn new(file: impl Into<String>, span: ByteSpan) -> Result<Self, StyleBundleError> {
        Self::with_digest(file, span, 0)
    }

    /// Construct a source witness with an incremental source-content digest.
    ///
    /// # Errors
    ///
    /// Returns an error when the path or span exceeds the bundle bounds.
    pub fn with_digest(
        file: impl Into<String>,
        span: ByteSpan,
        source_digest: u64,
    ) -> Result<Self, StyleBundleError> {
        let file = file.into();
        validate_source_file(&file)?;
        validate_span(span, MAX_STYLE_BUNDLE_SOURCE_BYTES).map_err(|message| {
            StyleBundleError::invalid_provenance(format!("source span: {message}"))
        })?;
        Ok(Self { file, span, source_digest })
    }

    /// Construct a witness directly from one scanner candidate.
    ///
    /// # Errors
    ///
    /// Returns an error when the candidate path or span exceeds the bundle bounds.
    pub fn from_candidate(candidate: &SourceCandidate) -> Result<Self, StyleBundleError> {
        Self::with_digest(
            candidate.file(),
            candidate.span(),
            stable_digest(candidate.source().as_bytes()),
        )
    }

    /// Return the normalized source-file identity.
    pub fn file(&self) -> &str {
        &self.file
    }

    /// Alias for [`Self::file`].
    pub fn path(&self) -> &str {
        self.file()
    }

    /// Return the source-file byte span.
    pub const fn span(&self) -> ByteSpan {
        self.span
    }

    /// Return the incremental source-content digest, or zero when omitted.
    pub const fn source_digest(&self) -> u64 {
        self.source_digest
    }
}

/// Token/body/prefix spans retained for one bundle declaration.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleBundleTokenProvenance {
    token: ByteSpan,
    body: ByteSpan,
    prefixes: Vec<ByteSpan>,
}

impl StyleBundleTokenProvenance {
    /// Construct and validate token provenance spans.
    ///
    /// # Errors
    ///
    /// Returns an error when spans are outside the bounded token region.
    pub fn new<I>(token: ByteSpan, body: ByteSpan, prefixes: I) -> Result<Self, StyleBundleError>
    where
        I: IntoIterator<Item = ByteSpan>,
    {
        let prefixes = prefixes.into_iter().collect::<Vec<_>>();
        let value = Self { token, body, prefixes };
        value.validate()?;
        Ok(value)
    }

    fn from_utility(provenance: &UtilityTokenProvenance) -> Result<Self, StyleBundleError> {
        Self::new(provenance.token(), provenance.body(), provenance.prefixes().iter().copied())
    }

    fn validate(&self) -> Result<(), StyleBundleError> {
        validate_span(self.token, MAX_CLASS_NAME_LENGTH)
            .and(validate_contained_span(self.body, self.token, "body"))
            .map_err(StyleBundleError::invalid_provenance)?;
        if self.prefixes.len() > crate::MAX_VARIANT_PREFIXES {
            return Err(StyleBundleError::limit("style bundle prefix count exceeds its limit"));
        }
        for prefix in &self.prefixes {
            validate_contained_span(*prefix, self.token, "prefix")
                .map_err(StyleBundleError::invalid_provenance)?;
        }
        if self.prefixes.windows(2).any(|pair| pair[0] >= pair[1]) {
            return Err(StyleBundleError::invalid_provenance(
                "style bundle prefix spans are not in source order",
            ));
        }
        Ok(())
    }

    /// Return the complete token span.
    pub const fn token(&self) -> ByteSpan {
        self.token
    }

    /// Return the utility body span.
    pub const fn body(&self) -> ByteSpan {
        self.body
    }

    /// Return variant prefix spans in source order.
    pub fn prefixes(&self) -> &[ByteSpan] {
        &self.prefixes
    }
}

/// Bounded source diagnostic retained by a bundle.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleBundleDiagnostic {
    file: Option<String>,
    span: Option<ByteSpan>,
    kind: SourceDiagnosticKind,
}

impl StyleBundleDiagnostic {
    /// Copy one scanner diagnostic into bundle-owned metadata.
    ///
    /// # Errors
    ///
    /// Returns an error when its path or span exceeds the bundle bounds.
    pub fn from_source(diagnostic: &SourceDiagnostic) -> Result<Self, StyleBundleError> {
        let file = diagnostic.file().map(str::to_owned);
        if let Some(file) = &file {
            validate_source_file(file)?;
        }
        if let Some(span) = diagnostic.span() {
            validate_span(span, MAX_STYLE_BUNDLE_SOURCE_BYTES)
                .map_err(StyleBundleError::invalid_provenance)?;
        }
        Ok(Self { file, span: diagnostic.span(), kind: diagnostic.kind() })
    }

    /// Construct a bundle diagnostic from scanner-compatible parts.
    ///
    /// # Errors
    ///
    /// Returns an error when its path or span exceeds the bundle bounds.
    pub fn new(
        kind: SourceDiagnosticKind,
        file: Option<String>,
        span: Option<ByteSpan>,
    ) -> Result<Self, StyleBundleError> {
        let value = Self { file, span, kind };
        if let Some(file) = &value.file {
            validate_source_file(file)?;
        }
        if let Some(span) = value.span {
            validate_span(span, MAX_STYLE_BUNDLE_SOURCE_BYTES)
                .map_err(StyleBundleError::invalid_provenance)?;
        }
        Ok(value)
    }

    /// Return the normalized source-file identity, when file-local.
    pub fn file(&self) -> Option<&str> {
        self.file.as_deref()
    }

    /// Alias for [`Self::file`].
    pub fn source(&self) -> Option<&str> {
        self.file()
    }

    /// Return the diagnostic byte span, when present.
    pub const fn span(&self) -> Option<ByteSpan> {
        self.span
    }

    /// Return the scanner diagnostic category.
    pub const fn kind(&self) -> SourceDiagnosticKind {
        self.kind
    }

    /// Return the stable diagnostic message.
    pub const fn message(&self) -> &'static str {
        self.kind.message()
    }
}

/// Theme token metadata copied into a bundle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleBundleThemeToken {
    reference: StyleTokenReference,
    value: StyleTokenValue,
}

impl StyleBundleThemeToken {
    /// Return the namespaced token identity.
    pub const fn reference(&self) -> &StyleTokenReference {
        &self.reference
    }

    /// Return the token value or late-bound reference.
    pub const fn value(&self) -> &StyleTokenValue {
        &self.value
    }
}

/// Theme identity and deterministic token metadata retained by a bundle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleBundleTheme {
    identity: StyleThemeIdentity,
    generation: u64,
    tokens: Vec<StyleBundleThemeToken>,
}

impl StyleBundleTheme {
    fn from_theme(theme: &StyleTheme) -> Self {
        let tokens = theme
            .tokens()
            .iter()
            .map(|(reference, value)| StyleBundleThemeToken {
                reference: reference.clone(),
                value: value.clone(),
            })
            .collect();
        Self { identity: theme.identity(), generation: theme.generation(), tokens }
    }

    /// Return the stable theme lineage/content identity.
    pub const fn identity(&self) -> StyleThemeIdentity {
        self.identity
    }

    /// Return the theme mutation generation.
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Return tokens in namespace/name order.
    pub fn tokens(&self) -> &[StyleBundleThemeToken] {
        &self.tokens
    }
}

/// A typed value retained by a bundle declaration.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleBundleValue {
    /// A canonical registry value.
    Static(StyleValue),
    /// A context-bearing typed length.
    Length(StyleLength),
    /// A deterministic parameter identity.
    Parameter(StyleBundleParameterId),
}

impl StyleBundleValue {
    /// Return the static value, if this declaration is static.
    pub const fn static_value(&self) -> Option<&StyleValue> {
        match self {
            Self::Static(value) => Some(value),
            Self::Length(_) | Self::Parameter(_) => None,
        }
    }

    /// Return the typed length, if this declaration is context-bearing.
    pub const fn length(&self) -> Option<&StyleLength> {
        match self {
            Self::Length(value) => Some(value),
            Self::Static(_) | Self::Parameter(_) => None,
        }
    }

    /// Return the parameter identity, if this declaration is dynamic.
    pub const fn parameter(&self) -> Option<StyleBundleParameterId> {
        match self {
            Self::Parameter(value) => Some(*value),
            Self::Static(_) | Self::Length(_) => None,
        }
    }
}

/// A declaration and its exact utility-token provenance.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleBundleDeclaration {
    property: StylePropertyId,
    value: StyleBundleValue,
    provenance: StyleBundleTokenProvenance,
}

impl StyleBundleDeclaration {
    /// Return the canonical property identity.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the typed declaration value.
    pub const fn value(&self) -> &StyleBundleValue {
        &self.value
    }

    /// Return token/body/prefix source spans.
    pub const fn provenance(&self) -> &StyleBundleTokenProvenance {
        &self.provenance
    }
}

/// One parameter schema/default retained by a bundle program.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleBundleParameter {
    id: StyleBundleParameterId,
    property: StylePropertyId,
    name: String,
    value_type: StyleValueType,
    default: StyleValue,
    source: ByteSpan,
    expression: StyleValueSlotExpression,
}

impl StyleBundleParameter {
    /// Return the deterministic parameter identity.
    pub const fn id(&self) -> StyleBundleParameterId {
        self.id
    }

    /// Return the property receiving this parameter.
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the stable parameter/custom-property name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return the complete parameter schema.
    pub const fn value_type(&self) -> &StyleValueType {
        &self.value_type
    }

    /// Return the declared runtime default.
    pub const fn default_value(&self) -> &StyleValue {
        &self.default
    }

    /// Return the dynamic value source span.
    pub const fn source(&self) -> ByteSpan {
        self.source
    }

    /// Return the structured dynamic expression.
    pub const fn expression(&self) -> &StyleValueSlotExpression {
        &self.expression
    }
}

/// One deduplicated typed style program in a bundle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleBundleProgram {
    id: StyleBundleProgramId,
    declarations: Vec<StyleBundleDeclaration>,
    parameters: Vec<StyleBundleParameter>,
    provenance: Vec<StyleBundleSourceProvenance>,
    semantic_key: Vec<u8>,
}

impl StyleBundleProgram {
    /// Return the deterministic bundle-local identifier.
    pub const fn id(&self) -> StyleBundleProgramId {
        self.id
    }

    /// Return declarations in source order.
    pub fn declarations(&self) -> &[StyleBundleDeclaration] {
        &self.declarations
    }

    /// Return parameter schemas in slot order.
    pub fn parameters(&self) -> &[StyleBundleParameter] {
        &self.parameters
    }

    /// Return source witnesses in deterministic file/span order.
    pub fn provenance(&self) -> &[StyleBundleSourceProvenance] {
        &self.provenance
    }

    /// Return whether the program has no declarations.
    pub fn is_empty(&self) -> bool {
        self.declarations.is_empty()
    }

    /// Return the declaration count.
    pub fn len(&self) -> usize {
        self.declarations.len()
    }
}

/// Deterministic compiled style bundle.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleBundle {
    revision: Revision,
    catalog: StyleCatalogIdentity,
    extensions: StyleExtensionIdentity,
    registry: Vec<u8>,
    theme: StyleBundleTheme,
    programs: Vec<StyleBundleProgram>,
    provenance: StyleSourceProvenanceMap,
    diagnostics: Vec<StyleBundleDiagnostic>,
    input_identity: StyleBundleInputIdentity,
    checksum: u64,
}

impl StyleBundle {
    /// Build a bundle from already compiled programs without provenance.
    ///
    /// # Errors
    ///
    /// Returns an error when a program, theme, or bundle bound is invalid.
    pub fn from_programs<I>(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        programs: I,
    ) -> Result<Self, StyleBundleError>
    where
        I: IntoIterator<Item = StyleProgram>,
    {
        let mut builder = StyleBundleBuilder::new(catalog, theme);
        for program in programs {
            builder.add_program(program)?;
        }
        builder.finish()
    }

    /// Build a bundle from programs admitted by a declarative extension set.
    ///
    /// # Errors
    ///
    /// Returns an error when extension, program, theme, or bundle validation
    /// fails.
    pub fn from_programs_with_extensions<I>(
        catalog: &StyleCatalog,
        extensions: &StyleExtensionRegistry,
        theme: &StyleTheme,
        programs: I,
    ) -> Result<Self, StyleBundleError>
    where
        I: IntoIterator<Item = StyleProgram>,
    {
        let mut builder = StyleBundleBuilder::new_with_extensions(catalog, extensions, theme)?;
        for program in programs {
            builder.add_program(program)?;
        }
        builder.finish()
    }

    /// Alias for [`Self::from_programs`].
    ///
    /// # Errors
    ///
    /// Returns an error when a program, theme, or bundle bound is invalid.
    pub fn build<I>(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        programs: I,
    ) -> Result<Self, StyleBundleError>
    where
        I: IntoIterator<Item = StyleProgram>,
    {
        Self::from_programs(catalog, theme, programs)
    }

    /// Build a bundle from the valid style candidates in one scanner result.
    ///
    /// Non-style literals are ignored; scanner diagnostics are retained. The
    /// scanner remains lexical and the canonical utility compiler remains the
    /// only source of property/value admission.
    ///
    /// # Errors
    ///
    /// Returns an error when a bounded bundle collection or source map is full.
    pub fn from_source_scan(
        catalog: &StyleCatalog,
        theme: &StyleTheme,
        scan: &crate::SourceScanResult,
    ) -> Result<Self, StyleBundleError> {
        let mut builder = StyleBundleBuilder::new(catalog, theme);
        builder.add_source_scan(scan)?;
        builder.finish()
    }

    /// Build a bundle from a source scan using declarative extensions.
    ///
    /// # Errors
    ///
    /// Returns an error when extension, source, theme, or bundle validation
    /// fails.
    pub fn from_source_scan_with_extensions(
        catalog: &StyleCatalog,
        extensions: &StyleExtensionRegistry,
        theme: &StyleTheme,
        scan: &crate::SourceScanResult,
    ) -> Result<Self, StyleBundleError> {
        let mut builder = StyleBundleBuilder::new_with_extensions(catalog, extensions, theme)?;
        builder.add_source_scan(scan)?;
        builder.finish()
    }

    /// Return the bundle format revision.
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the catalog/registry revisions that admitted this bundle.
    pub const fn catalog_identity(&self) -> StyleCatalogIdentity {
        self.catalog
    }

    /// Return the declarative extension identity that admitted this bundle.
    pub const fn extension_identity(&self) -> StyleExtensionIdentity {
        self.extensions
    }

    /// Alias for [`Self::extension_identity`].
    pub const fn extensions(&self) -> StyleExtensionIdentity {
        self.extension_identity()
    }

    /// Return the canonical embedded registry bytes.
    pub fn registry_bytes(&self) -> &[u8] {
        &self.registry
    }

    /// Return deterministic theme metadata.
    pub const fn theme(&self) -> &StyleBundleTheme {
        &self.theme
    }

    /// Return deduplicated programs in deterministic identity order.
    pub fn programs(&self) -> &[StyleBundleProgram] {
        &self.programs
    }

    /// Return source-to-declaration provenance in deterministic order.
    pub fn provenance(&self) -> &StyleSourceProvenanceMap {
        &self.provenance
    }

    /// Alias emphasizing the source-oriented nature of the map.
    pub fn source_provenance(&self) -> &StyleSourceProvenanceMap {
        self.provenance()
    }

    /// Look up one bundle-local program.
    pub fn program(&self, id: StyleBundleProgramId) -> Option<&StyleBundleProgram> {
        self.programs.get(usize::try_from(id.get()).ok()?.checked_sub(1)?)
    }

    /// Return bounded source diagnostics in deterministic order.
    pub fn diagnostics(&self) -> &[StyleBundleDiagnostic] {
        &self.diagnostics
    }

    /// Return the incremental identity of the bundle inputs.
    pub const fn input_identity(&self) -> StyleBundleInputIdentity {
        self.input_identity
    }

    /// Return the checksum over the canonical payload preceding its checksum.
    pub const fn checksum(&self) -> u64 {
        self.checksum
    }

    /// Verify that this bundle can be consumed by one catalog instance.
    ///
    /// # Errors
    ///
    /// Returns an error when catalog bytes, identities, or program metadata differ.
    pub fn validate_against(&self, catalog: &StyleCatalog) -> Result<(), StyleBundleError> {
        if !self.extensions.is_empty() {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::CatalogMismatch,
                "style bundle carries extensions; use the registry-aware validation path",
            ));
        }
        self.validate_against_catalog(catalog)
    }

    fn validate_against_catalog(&self, catalog: &StyleCatalog) -> Result<(), StyleBundleError> {
        let identity = StyleCatalogIdentity::from_catalog(catalog);
        if self.catalog != identity {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::CatalogMismatch,
                "style bundle catalog identity does not match the runtime catalog",
            ));
        }
        let registry = catalog.canonical_bytes().map_err(|error| registry_error(&error))?;
        if registry != self.registry {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::RegistryMismatch,
                "style bundle registry bytes do not match the runtime catalog",
            ));
        }
        validate_programs(catalog, &self.programs)?;
        Ok(())
    }

    /// Verify this bundle against both its catalog and extension registry.
    ///
    /// # Errors
    ///
    /// Returns an error when either identity, registry metadata, or extension
    /// declarations differ from the bundle.
    pub fn validate_against_extensions(
        &self,
        catalog: &StyleCatalog,
        extensions: &StyleExtensionRegistry,
    ) -> Result<(), StyleBundleError> {
        extensions.validate_against(catalog).map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::CatalogMismatch, error.to_string())
        })?;
        if self.extensions != extensions.identity() {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::CatalogMismatch,
                "style bundle extension identity does not match the runtime extension registry",
            ));
        }
        self.validate_against_catalog(catalog)
    }

    /// Encode the bundle using its canonical binary format.
    ///
    /// # Errors
    ///
    /// Returns an error when immutable bundle metadata no longer matches its checksum.
    pub fn canonical_bytes(&self) -> Result<Vec<u8>, StyleBundleError> {
        let payload = encode_payload(self, self.input_identity.digest())?;
        let checksum = stable_digest(&payload);
        if checksum != self.checksum {
            return Err(StyleBundleError::invalid_encoding(
                "style bundle checksum no longer matches its immutable payload",
            ));
        }
        let mut bytes = payload;
        bytes.extend_from_slice(&self.checksum.to_le_bytes());
        Ok(bytes)
    }

    /// Decode and validate a canonical bundle payload.
    ///
    /// # Errors
    ///
    /// Returns an error for an incompatible revision, malformed payload, checksum mismatch,
    /// or violated bound.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, StyleBundleError> {
        if bytes.len() > MAX_STYLE_BUNDLE_BYTES {
            return Err(StyleBundleError::limit("style bundle payload exceeds its byte limit"));
        }
        if bytes.len() < STYLE_BUNDLE_MAGIC.len() + STYLE_BUNDLE_CHECKSUM_BYTES {
            return Err(StyleBundleError::invalid_encoding("style bundle payload is truncated"));
        }
        if bytes[..STYLE_BUNDLE_MAGIC.len()] != STYLE_BUNDLE_MAGIC {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::InvalidMagic,
                "style bundle magic is invalid",
            ));
        }
        let payload_len = bytes.len() - STYLE_BUNDLE_CHECKSUM_BYTES;
        let supplied = read_u64_at(&bytes[payload_len..]);
        let actual = stable_digest(&bytes[..payload_len]);
        if supplied != actual {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::InvalidChecksum,
                "style bundle checksum does not match its payload",
            ));
        }
        let bundle = decode_bundle_payload(&bytes[..payload_len], supplied)?;
        if bundle.canonical_bytes()? != bytes {
            return Err(StyleBundleError::invalid_encoding(
                "style bundle payload is not canonical",
            ));
        }
        Ok(bundle)
    }
}

fn decode_bundle_payload(payload: &[u8], supplied: u64) -> Result<StyleBundle, StyleBundleError> {
    let mut reader = Reader::new(payload);
    let _ = reader.take(STYLE_BUNDLE_MAGIC.len())?;
    let revision = Revision::new(reader.u16()?, reader.u16()?);
    if revision != CURRENT_STYLE_BUNDLE_REVISION {
        return Err(revision_error(RevisionError::Incompatible {
            supported: CURRENT_STYLE_BUNDLE_REVISION,
            requested: revision,
        }));
    }
    let catalog_revision = Revision::new(reader.u16()?, reader.u16()?);
    let registry_revision = Revision::new(reader.u16()?, reader.u16()?);
    let catalog_content_digest = reader.u64()?;
    if catalog_content_digest == 0 {
        return Err(StyleBundleError::invalid_encoding(
            "style bundle catalog content digest is zero",
        ));
    }
    let catalog = StyleCatalogIdentity::from_parts_with_digest(
        catalog_revision,
        registry_revision,
        catalog_content_digest,
    );
    let extension_revision = Revision::new(reader.u16()?, reader.u16()?);
    let extension_digest = reader.u64()?;
    let extensions = if extension_digest == 0 {
        if extension_revision != Revision::new(0, 0) {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::InvalidEncoding,
                "empty style extension identity has a non-empty revision",
            ));
        }
        StyleExtensionIdentity::empty()
    } else {
        crate::CURRENT_STYLE_EXTENSION_REVISION.require_compatible(extension_revision).map_err(
            |error| {
                StyleBundleError::new(
                    StyleBundleErrorKind::IncompatibleRevision,
                    format!("style extension revision is incompatible: {error}"),
                )
            },
        )?;
        StyleExtensionIdentity::new(extension_revision, extension_digest).ok_or_else(|| {
            StyleBundleError::invalid_encoding("style extension identity is invalid")
        })?
    };
    let registry_len = usize::try_from(reader.u32()?)
        .map_err(|_| StyleBundleError::invalid_encoding("registry length is unrepresentable"))?;
    if registry_len > crate::MAX_STYLE_REGISTRY_BYTES {
        return Err(StyleBundleError::limit("embedded style registry exceeds its byte limit"));
    }
    let identity = StyleThemeIdentity::from_parts(reader.u64()?, reader.u64()?);
    let theme_generation = reader.u64()?;
    let theme_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_THEME_TOKENS)?;
    let program_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_PROGRAMS)?;
    let diagnostic_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_DIAGNOSTICS)?;
    let provenance_count = bounded_count(reader.u32()?, crate::MAX_STYLE_PROVENANCE_ENTRIES)?;
    let input_digest = reader.u64()?;
    let registry = reader.take(registry_len)?.to_vec();
    let decoded_registry =
        StyleRegistry::from_bytes(&registry).map_err(|error| registry_error(&error))?;
    if decoded_registry.revision() != catalog.registry_revision() {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::RegistryMismatch,
            "embedded style registry revision differs from the bundle catalog identity",
        ));
    }
    let theme = read_theme(&mut reader, identity, theme_generation, theme_count)?;
    let programs = read_programs(&mut reader, catalog, program_count)?;
    validate_programs_against_registry(&decoded_registry, &programs)?;
    let diagnostics = read_diagnostics(&mut reader, diagnostic_count)?;
    let provenance = read_provenance(&mut reader, provenance_count)?;
    if !reader.is_empty() {
        return Err(StyleBundleError::invalid_encoding("style bundle payload has trailing bytes"));
    }
    let input_identity = StyleBundleInputIdentity::new(input_digest)
        .ok_or_else(|| StyleBundleError::invalid_encoding("style bundle input digest is zero"))?;
    let bundle = StyleBundle {
        revision,
        catalog,
        extensions,
        registry,
        theme,
        programs,
        provenance,
        diagnostics,
        input_identity,
        checksum: supplied,
    };
    validate_theme_metadata(&bundle.theme)?;
    validate_program_records(&bundle.programs)?;
    validate_provenance_map(&bundle.programs, &bundle.provenance)?;
    let expected_input = compute_input_identity(&bundle)?;
    if expected_input != bundle.input_identity {
        return Err(StyleBundleError::invalid_encoding(
            "style bundle input identity does not match its canonical records",
        ));
    }
    Ok(bundle)
}

/// Builder for one deterministic bundle.
pub struct StyleBundleBuilder<'catalog> {
    catalog: &'catalog StyleCatalog,
    extensions_input: Option<StyleExtensionRegistry>,
    extensions: Option<StyleExtensionIdentity>,
    theme_input: StyleTheme,
    theme: StyleBundleTheme,
    raw_inputs: usize,
    programs: Vec<ProgramInput>,
    diagnostics: Vec<StyleBundleDiagnostic>,
}

impl<'catalog> StyleBundleBuilder<'catalog> {
    /// Construct an empty builder over a validated catalog/theme pair.
    pub fn new(catalog: &'catalog StyleCatalog, theme: &StyleTheme) -> Self {
        Self {
            catalog,
            extensions_input: None,
            extensions: Some(StyleExtensionIdentity::empty()),
            theme_input: theme.clone(),
            theme: StyleBundleTheme::from_theme(theme),
            raw_inputs: 0,
            programs: Vec::new(),
            diagnostics: Vec::new(),
        }
    }

    /// Construct a bundle builder with an explicit declarative extension set.
    ///
    /// # Errors
    ///
    /// Returns an error when the extension registry is invalid for the
    /// catalog.
    pub fn new_with_extensions(
        catalog: &'catalog StyleCatalog,
        extensions: &StyleExtensionRegistry,
        theme: &StyleTheme,
    ) -> Result<Self, StyleBundleError> {
        extensions.validate_against(catalog).map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::CatalogMismatch, error.to_string())
        })?;
        Ok(Self {
            catalog,
            extensions_input: Some(extensions.clone()),
            extensions: Some(extensions.identity()),
            theme_input: theme.clone(),
            theme: StyleBundleTheme::from_theme(theme),
            raw_inputs: 0,
            programs: Vec::new(),
            diagnostics: Vec::new(),
        })
    }

    /// Compatibility alias for [`Self::new_with_extensions`].
    ///
    /// # Errors
    ///
    /// Returns an error when the extension registry is invalid for the
    /// catalog.
    pub fn new_with_extension_registry(
        catalog: &'catalog StyleCatalog,
        extensions: &StyleExtensionRegistry,
        theme: &StyleTheme,
    ) -> Result<Self, StyleBundleError> {
        Self::new_with_extensions(catalog, extensions, theme)
    }

    /// Attach a declarative extension registry to an existing builder.
    ///
    /// # Errors
    ///
    /// Returns an error when the extension registry is invalid for the
    /// catalog.
    pub fn with_extensions(
        mut self,
        extensions: &StyleExtensionRegistry,
    ) -> Result<Self, StyleBundleError> {
        extensions.validate_against(self.catalog).map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::CatalogMismatch, error.to_string())
        })?;
        self.extensions_input = Some(extensions.clone());
        self.extensions = Some(extensions.identity());
        Ok(self)
    }

    /// Add one compiled program without source witnesses.
    ///
    /// # Errors
    ///
    /// Returns an error when the program belongs to another catalog or a bound is exceeded.
    pub fn add_program(&mut self, program: StyleProgram) -> Result<(), StyleBundleError> {
        self.add_program_with_provenance(program, std::iter::empty())
    }

    /// Add one compiled program and its source witnesses.
    ///
    /// # Errors
    ///
    /// Returns an error when the program belongs to another catalog or a bound is exceeded.
    pub fn add_program_with_provenance<I>(
        &mut self,
        program: StyleProgram,
        provenance: I,
    ) -> Result<(), StyleBundleError>
    where
        I: IntoIterator<Item = StyleBundleSourceProvenance>,
    {
        self.admit_raw_input()?;
        if program.catalog_identity() != StyleCatalogIdentity::from_catalog(self.catalog) {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::CatalogMismatch,
                "style program catalog identity does not match the bundle catalog",
            ));
        }
        let actual_extensions = program.extension_identity();
        if let Some(expected_extensions) = self.extensions {
            if expected_extensions != actual_extensions {
                return Err(StyleBundleError::new(
                    StyleBundleErrorKind::CatalogMismatch,
                    "style program extension identity does not match the bundle extension set",
                ));
            }
        }
        if program.theme_identity() != self.theme.identity
            || program.theme_generation() != self.theme.generation
        {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::ThemeMismatch,
                "style program theme identity or generation does not match the bundle theme",
            ));
        }
        let provenance = collect_bounded(
            provenance,
            MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE,
            "style bundle program provenance limit exceeded",
        )?;
        self.programs.push(ProgramInput { program, provenance, source_map: Vec::new() });
        Ok(())
    }

    /// Add one scanner candidate after compiling it through the canonical
    /// utility and style-program boundaries.
    ///
    /// # Errors
    ///
    /// Returns an error when the candidate is valid source but cannot be
    /// represented by the bounded bundle.
    pub fn add_source_candidate(
        &mut self,
        candidate: &SourceCandidate,
    ) -> Result<(), StyleBundleError> {
        let compilation = candidate
            .tokenize()
            .map_err(|error| StyleBundleError::invalid_provenance(error.to_string()))?;
        let compilation = if let Some(extensions) = self.extensions_input.as_ref() {
            crate::compile_style_utilities_with_extensions(self.catalog, extensions, &compilation)
        } else {
            crate::compile_style_utilities(self.catalog, &compilation)
        }
        .map_err(|error| {
            if error.kind() == crate::StyleValueCompileErrorKind::LimitExceeded {
                StyleBundleError::limit(error.to_string())
            } else {
                StyleBundleError::invalid_provenance(error.to_string())
            }
        })?;
        let program = if let Some(extensions) = self.extensions_input.as_ref() {
            crate::compile_style_program_with_extensions(
                self.catalog,
                extensions,
                &self.theme_input,
                &compilation,
            )
        } else {
            crate::compile_style_program(self.catalog, &self.theme_input, &compilation)
        }
        .map_err(|error| StyleBundleError::invalid_provenance(error.to_string()))?;
        self.admit_raw_input()?;
        let temporary_id = StyleBundleProgramId::new(1)
            .ok_or_else(|| StyleBundleError::overflow("temporary provenance ID is invalid"))?;
        let source_map = crate::map_candidate(temporary_id, &program, candidate)
            .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
        self.add_program_with_mapped_source(
            program,
            [StyleBundleSourceProvenance::from_candidate(candidate)?],
            source_map.entries().iter().cloned(),
        )
    }

    /// Add a precompiled program and its already translated source map.
    ///
    /// The map's program IDs are rebound to the bundle-local ID during
    /// canonicalization. File-backed sites are also retained in the legacy
    /// program-level provenance list.
    ///
    /// # Errors
    ///
    /// Returns an error when program identity or bounded provenance admission
    /// fails.
    pub fn add_program_with_provenance_map(
        &mut self,
        program: StyleProgram,
        map: &StyleSourceProvenanceMap,
    ) -> Result<(), StyleBundleError> {
        self.admit_raw_input()?;
        let mut source_sites = Vec::new();
        for entry in map.entries() {
            let StyleSourceSite::File { file, span } = entry.site() else { continue };
            source_sites.push(StyleBundleSourceProvenance::new(file, *span)?);
        }
        source_sites.sort_unstable();
        source_sites.dedup();
        let temporary_id = StyleBundleProgramId::new(1)
            .ok_or_else(|| StyleBundleError::overflow("temporary provenance ID is invalid"))?;
        self.add_program_with_mapped_source(
            program,
            source_sites,
            map.entries().iter().cloned().map(|entry| entry.rebind_program(temporary_id)),
        )
    }

    /// Compatibility alias for [`Self::add_program_with_provenance_map`].
    ///
    /// # Errors
    ///
    /// Returns an error when program identity or bounded provenance admission
    /// fails.
    pub fn add_program_with_source_map(
        &mut self,
        program: StyleProgram,
        map: &StyleSourceProvenanceMap,
    ) -> Result<(), StyleBundleError> {
        self.add_program_with_provenance_map(program, map)
    }

    /// Add all valid style candidates from one scanner result.
    ///
    /// Scanner diagnostics are copied into the bundle. Candidates which are
    /// ordinary non-style or malformed literals are ignored; scanner
    /// diagnostics remain available in the resulting bundle.
    ///
    /// # Errors
    ///
    /// Returns an error when scanner diagnostics or a bundle collection exceeds
    /// its bound.
    pub fn add_source_scan(
        &mut self,
        scan: &crate::SourceScanResult,
    ) -> Result<(), StyleBundleError> {
        for diagnostic in scan.diagnostics() {
            self.add_source_diagnostic(diagnostic)?;
        }
        for candidate in scan.candidates() {
            match self.add_source_candidate(candidate) {
                Ok(()) => {}
                Err(error) if error.kind() == StyleBundleErrorKind::InvalidProvenance => continue,
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    fn add_program_with_mapped_source<I, J>(
        &mut self,
        program: StyleProgram,
        provenance: I,
        source_map: J,
    ) -> Result<(), StyleBundleError>
    where
        I: IntoIterator<Item = StyleBundleSourceProvenance>,
        J: IntoIterator<Item = StyleSourceProvenance>,
    {
        if program.catalog_identity() != StyleCatalogIdentity::from_catalog(self.catalog) {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::CatalogMismatch,
                "style program catalog identity does not match the bundle catalog",
            ));
        }
        let actual_extensions = program.extension_identity();
        if let Some(expected_extensions) = self.extensions {
            if expected_extensions != actual_extensions {
                return Err(StyleBundleError::new(
                    StyleBundleErrorKind::CatalogMismatch,
                    "style program extension identity does not match the bundle extension set",
                ));
            }
        }
        if program.theme_identity() != self.theme.identity
            || program.theme_generation() != self.theme.generation
        {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::ThemeMismatch,
                "style program theme identity or generation does not match the bundle theme",
            ));
        }
        let provenance = collect_bounded(
            provenance,
            MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE,
            "style bundle program provenance limit exceeded",
        )?;
        let source_map = collect_bounded(
            source_map,
            MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE.saturating_mul(MAX_STYLE_PROGRAM_DECLARATIONS),
            "style bundle program source-map limit exceeded",
        )?;
        self.programs.push(ProgramInput { program, provenance, source_map });
        Ok(())
    }

    fn admit_raw_input(&mut self) -> Result<(), StyleBundleError> {
        if self.raw_inputs >= MAX_STYLE_BUNDLE_RAW_INPUTS {
            return Err(StyleBundleError::limit("style bundle raw input limit exceeded"));
        }
        self.raw_inputs += 1;
        Ok(())
    }

    /// Add one scanner diagnostic to the bundle.
    ///
    /// # Errors
    ///
    /// Returns an error when the diagnostic bound is exceeded.
    pub fn add_diagnostic(
        &mut self,
        diagnostic: StyleBundleDiagnostic,
    ) -> Result<(), StyleBundleError> {
        if self.diagnostics.len() >= MAX_STYLE_BUNDLE_DIAGNOSTICS {
            return Err(StyleBundleError::limit("style bundle diagnostic limit exceeded"));
        }
        self.diagnostics.push(diagnostic);
        Ok(())
    }

    /// Copy all diagnostics from one scanner result.
    ///
    /// # Errors
    ///
    /// Returns an error when the diagnostic or collection bound is exceeded.
    pub fn add_source_diagnostic(
        &mut self,
        diagnostic: &SourceDiagnostic,
    ) -> Result<(), StyleBundleError> {
        self.add_diagnostic(StyleBundleDiagnostic::from_source(diagnostic)?)
    }

    /// Finish and canonicalize the bundle.
    ///
    /// # Errors
    ///
    /// Returns an error when a program, theme, registry, or bundle bound is invalid.
    pub fn finish(self) -> Result<StyleBundle, StyleBundleError> {
        let registry = self.catalog.canonical_bytes().map_err(|error| registry_error(&error))?;
        let catalog = StyleCatalogIdentity::from_catalog(self.catalog);
        validate_theme_metadata(&self.theme)?;
        let mut candidates = Vec::with_capacity(self.programs.len());
        for input in self.programs {
            candidates.push(candidate_from_program(
                self.catalog,
                self.theme.identity,
                self.theme.generation,
                input,
            )?);
        }
        candidates.sort_by(|left, right| left.semantic_key.cmp(&right.semantic_key));
        let mut deduplicated: Vec<CandidateProgram> = Vec::with_capacity(candidates.len());
        for candidate in candidates {
            if let Some(previous) = deduplicated.last_mut() {
                if previous.semantic_key == candidate.semantic_key {
                    if encode_candidate_provenance(&candidate)?
                        < encode_candidate_provenance(previous)?
                    {
                        previous.declarations.clone_from(&candidate.declarations);
                        previous.parameters.clone_from(&candidate.parameters);
                    }
                    previous.provenance.extend(candidate.provenance);
                    previous.provenance.sort_unstable();
                    previous.provenance.dedup();
                    previous.source_map.extend(candidate.source_map);
                    previous.source_map.sort_unstable();
                    previous.source_map.dedup();
                    continue;
                }
            }
            deduplicated.push(candidate);
        }
        if deduplicated.len() > MAX_STYLE_BUNDLE_PROGRAMS {
            return Err(StyleBundleError::limit("style bundle program limit exceeded"));
        }
        for (index, candidate) in deduplicated.iter_mut().enumerate() {
            let id = StyleBundleProgramId::new(
                u32::try_from(index + 1)
                    .map_err(|_| StyleBundleError::overflow("bundle program ID overflowed"))?,
            )
            .ok_or_else(|| StyleBundleError::overflow("bundle program ID is invalid"))?;
            candidate.assign_id(id);
        }
        let mut diagnostics = self.diagnostics;
        diagnostics.sort_unstable();
        diagnostics.dedup();
        let mut provenance = StyleSourceProvenanceMap::new();
        for candidate in &mut deduplicated {
            let id = candidate.id.ok_or_else(|| {
                StyleBundleError::invalid_program("bundle program ID was not assigned")
            })?;
            if candidate.source_map.is_empty() {
                for declaration in &candidate.declarations {
                    provenance
                        .push(
                            StyleSourceProvenance::synthetic(
                                id,
                                "runtime",
                                declaration.property,
                                declaration.contribution,
                            )
                            .map_err(|error| {
                                map_provenance_error(error.kind(), error.to_string())
                            })?,
                        )
                        .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
                }
            } else {
                for entry in candidate.source_map.drain(..) {
                    provenance
                        .push(entry.rebind_program(id))
                        .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
                }
            }
        }
        let programs = deduplicated
            .into_iter()
            .map(CandidateProgram::into_public)
            .collect::<Result<Vec<_>, _>>()?;
        let mut bundle = StyleBundle {
            revision: CURRENT_STYLE_BUNDLE_REVISION,
            catalog,
            extensions: self.extensions.unwrap_or_else(StyleExtensionIdentity::empty),
            registry,
            theme: self.theme,
            programs,
            provenance,
            diagnostics,
            input_identity: StyleBundleInputIdentity::new(1)
                .ok_or_else(|| StyleBundleError::overflow("bundle input identity is invalid"))?,
            checksum: 0,
        };
        bundle.input_identity = compute_input_identity(&bundle)?;
        let payload = encode_payload(&bundle, bundle.input_identity.digest())?;
        bundle.checksum = stable_digest(&payload);
        Ok(bundle)
    }
}

struct ProgramInput {
    program: StyleProgram,
    provenance: Vec<StyleBundleSourceProvenance>,
    source_map: Vec<StyleSourceProvenance>,
}

#[derive(Clone)]
struct CandidateProgram {
    semantic_key: Vec<u8>,
    declarations: Vec<CandidateDeclaration>,
    parameters: Vec<CandidateParameter>,
    provenance: Vec<StyleBundleSourceProvenance>,
    source_map: Vec<StyleSourceProvenance>,
    id: Option<StyleBundleProgramId>,
}

#[derive(Clone)]
struct CandidateDeclaration {
    property: StylePropertyId,
    value: CandidateValue,
    provenance: StyleBundleTokenProvenance,
    contribution: StyleSourceContribution,
}

#[derive(Clone)]
enum CandidateValue {
    Static(StyleValue),
    Length(StyleLength),
    Slot(usize),
}

#[derive(Clone)]
struct CandidateParameter {
    slot: usize,
    property: StylePropertyId,
    name: String,
    value_type: StyleValueType,
    default: StyleValue,
    source: ByteSpan,
    expression: StyleValueSlotExpression,
}

impl CandidateProgram {
    fn assign_id(&mut self, id: StyleBundleProgramId) {
        self.id = Some(id);
    }

    fn into_public(self) -> Result<StyleBundleProgram, StyleBundleError> {
        let id = self.id.ok_or_else(|| {
            StyleBundleError::invalid_program("bundle program ID was not assigned")
        })?;
        let parameters = self
            .parameters
            .into_iter()
            .map(|parameter| {
                let slot = u32::try_from(parameter.slot)
                    .map_err(|_| StyleBundleError::overflow("parameter slot overflowed"))?;
                let id = StyleBundleParameterId::new(id, slot).ok_or_else(|| {
                    StyleBundleError::invalid_program("bundle parameter ID is invalid")
                })?;
                Ok(StyleBundleParameter {
                    id,
                    property: parameter.property,
                    name: parameter.name,
                    value_type: parameter.value_type,
                    default: parameter.default,
                    source: parameter.source,
                    expression: parameter.expression,
                })
            })
            .collect::<Result<Vec<_>, StyleBundleError>>()?;
        let declarations = self
            .declarations
            .into_iter()
            .map(|declaration| {
                let value = match declaration.value {
                    CandidateValue::Static(value) => StyleBundleValue::Static(value),
                    CandidateValue::Length(value) => StyleBundleValue::Length(value),
                    CandidateValue::Slot(slot) => {
                        let slot = u32::try_from(slot)
                            .map_err(|_| StyleBundleError::overflow("slot index overflowed"))?;
                        StyleBundleValue::Parameter(
                            StyleBundleParameterId::new(id, slot).ok_or_else(|| {
                                StyleBundleError::invalid_program(
                                    "bundle declaration parameter ID is invalid",
                                )
                            })?,
                        )
                    }
                };
                Ok(StyleBundleDeclaration {
                    property: declaration.property,
                    value,
                    provenance: declaration.provenance,
                })
            })
            .collect::<Result<Vec<_>, StyleBundleError>>()?;
        Ok(StyleBundleProgram {
            id,
            declarations,
            parameters,
            provenance: self.provenance,
            semantic_key: self.semantic_key,
        })
    }
}

fn candidate_from_program(
    catalog: &StyleCatalog,
    theme_identity: StyleThemeIdentity,
    theme_generation: u64,
    input: ProgramInput,
) -> Result<CandidateProgram, StyleBundleError> {
    let program = input.program;
    if program.theme_identity() != theme_identity || program.theme_generation() != theme_generation
    {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::ThemeMismatch,
            "style program theme identity or generation does not match the bundle theme",
        ));
    }
    if program.len() > MAX_STYLE_PROGRAM_DECLARATIONS {
        return Err(StyleBundleError::limit("style program declaration limit exceeded"));
    }
    let slots = program.slots();
    if slots.len() > MAX_STYLE_VALUE_SLOTS {
        return Err(StyleBundleError::limit("style program slot limit exceeded"));
    }
    let store = program.parameters();
    if store.declarations().len() != slots.len() {
        return Err(StyleBundleError::invalid_program(
            "style program parameter declarations do not match its slots",
        ));
    }
    let parameters = candidate_parameters(catalog, slots, store)?;
    let declarations = candidate_declarations(catalog, &program, slots)?;
    let mut provenance = input.provenance;
    for source in &provenance {
        validate_source_provenance(source)?;
    }
    provenance.sort_unstable();
    provenance.dedup();
    let mut source_map = input.source_map;
    source_map.sort_unstable();
    source_map.dedup();
    if source_map.is_empty() && !provenance.is_empty() {
        for source in &provenance {
            let site = StyleSourceSite::file(source.file(), source.span())
                .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
            for declaration in &declarations {
                source_map.push(StyleSourceProvenance::from_site(
                    StyleBundleProgramId::new(1).ok_or_else(|| {
                        StyleBundleError::overflow("temporary provenance ID is invalid")
                    })?,
                    site.clone(),
                    declaration.property,
                    declaration.contribution,
                ));
            }
        }
    }
    let mut candidate = CandidateProgram {
        semantic_key: Vec::new(),
        declarations,
        parameters,
        provenance,
        source_map,
        id: None,
    };
    candidate.semantic_key = encode_candidate_semantic(&candidate)?;
    Ok(candidate)
}

fn candidate_parameters(
    catalog: &StyleCatalog,
    slots: &[crate::StyleValueSlot],
    store: &crate::style_parameters::StyleParameterStore,
) -> Result<Vec<CandidateParameter>, StyleBundleError> {
    let mut parameters = Vec::with_capacity(slots.len());
    for (slot, declaration) in slots.iter().zip(store.declarations()) {
        validate_slot(
            catalog,
            slot.property(),
            slot.value_type(),
            slot.source(),
            slot.expression(),
        )?;
        crate::style_parameters::validate_parameter_name(declaration.name())
            .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
        if declaration.name() != slot.expression().name() {
            return Err(StyleBundleError::invalid_program(
                "style parameter name differs from its structured expression",
            ));
        }
        if declaration.value_type() != slot.value_type() {
            return Err(StyleBundleError::invalid_program(
                "style program parameter schema differs from its slot schema",
            ));
        }
        slot.value_type()
            .validate_value(declaration.default_value())
            .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
        parameters.push(CandidateParameter {
            slot: parameters.len(),
            property: slot.property(),
            name: declaration.name().to_owned(),
            value_type: declaration.value_type().clone(),
            default: declaration.default_value().clone(),
            source: slot.source(),
            expression: slot.expression().clone(),
        });
    }
    Ok(parameters)
}

fn candidate_declarations(
    catalog: &StyleCatalog,
    program: &StyleProgram,
    slots: &[crate::StyleValueSlot],
) -> Result<Vec<CandidateDeclaration>, StyleBundleError> {
    let mut declarations = Vec::with_capacity(program.len());
    for (index, declaration) in program.declarations().iter().enumerate() {
        let property = declaration.property();
        let entry = catalog.get(property).ok_or_else(|| {
            StyleBundleError::invalid_program(format!(
                "style program property {} is absent from the catalog",
                property.get()
            ))
        })?;
        if !entry.is_supported() || !entry.is_authorable() {
            return Err(StyleBundleError::invalid_program(
                "style program declaration targets a non-authorable catalog property",
            ));
        }
        let value = match declaration.value() {
            CompiledStyleValue::Static(value) => {
                entry
                    .validate_value(value)
                    .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
                CandidateValue::Static(value.clone())
            }
            CompiledStyleValue::Length(value) => {
                validate_compiled_length(entry, value)?;
                CandidateValue::Length(value.clone())
            }
            CompiledStyleValue::Slot(slot) => {
                let index = slots
                    .iter()
                    .position(|candidate| candidate.id() == slot.id())
                    .ok_or_else(|| {
                        StyleBundleError::invalid_program(
                            "style declaration references an unknown slot",
                        )
                    })?;
                if slot.property() != property {
                    return Err(StyleBundleError::invalid_program(
                        "style declaration property differs from its slot property",
                    ));
                }
                CandidateValue::Slot(index)
            }
        };
        let provenance = StyleBundleTokenProvenance::from_utility(declaration.provenance())?;
        let contribution = if program
            .declarations()
            .iter()
            .rposition(|candidate| candidate.property() == property)
            == Some(index)
        {
            StyleSourceContribution::Winner
        } else {
            StyleSourceContribution::Overridden
        };
        declarations.push(CandidateDeclaration { property, value, provenance, contribution });
    }
    Ok(declarations)
}

fn validate_slot(
    catalog: &StyleCatalog,
    property: StylePropertyId,
    schema: &StyleValueType,
    source: ByteSpan,
    expression: &StyleValueSlotExpression,
) -> Result<(), StyleBundleError> {
    let entry = catalog.get(property).ok_or_else(|| {
        StyleBundleError::invalid_program("style parameter property is absent from the catalog")
    })?;
    if entry.value_type() != schema {
        return Err(StyleBundleError::invalid_program(
            "style parameter schema differs from the catalog property schema",
        ));
    }
    validate_span(source, MAX_CLASS_NAME_LENGTH).map_err(StyleBundleError::invalid_program)?;
    validate_expression(expression)?;
    Ok(())
}

fn validate_expression(expression: &StyleValueSlotExpression) -> Result<(), StyleBundleError> {
    match expression {
        StyleValueSlotExpression::Variable(reference) => {
            if reference.name().len() > MAX_STYLE_CUSTOM_PROPERTY_NAME_BYTES {
                return Err(StyleBundleError::invalid_program(
                    "style parameter variable name exceeds its limit",
                ));
            }
        }
        StyleValueSlotExpression::Function { name, arguments } => {
            if name.is_empty()
                || name.len() > crate::MAX_UTILITY_LENGTH
                || !name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
            {
                return Err(StyleBundleError::invalid_program(
                    "style parameter function name exceeds its limit",
                ));
            }
            if arguments.is_empty() || arguments.len() > MAX_STYLE_VALUE_FUNCTION_ARGUMENTS {
                return Err(StyleBundleError::limit(
                    "style parameter function argument count exceeds its limit",
                ));
            }
            if arguments.iter().any(|argument| {
                argument.is_empty()
                    || argument.len() > crate::MAX_UTILITY_LENGTH
                    || argument.chars().any(char::is_control)
            }) {
                return Err(StyleBundleError::invalid_program(
                    "style parameter function argument is outside its bound",
                ));
            }
        }
    }
    Ok(())
}

fn validate_compiled_length(
    entry: &crate::StyleCatalogEntry,
    value: &StyleLength,
) -> Result<(), StyleBundleError> {
    value.validate().map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
    if let Some(layout) = value.layout_length() {
        entry
            .validate_value(&StyleValue::Length(layout))
            .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
    } else if !matches!(entry.value_policy(), crate::StyleCatalogValuePolicy::Registry) {
        return Err(StyleBundleError::invalid_program(
            "context-bearing length is not admitted by the property policy",
        ));
    }
    Ok(())
}

fn validate_programs(
    catalog: &StyleCatalog,
    programs: &[StyleBundleProgram],
) -> Result<(), StyleBundleError> {
    if programs.len() > MAX_STYLE_BUNDLE_PROGRAMS {
        return Err(StyleBundleError::limit("style bundle program limit exceeded"));
    }
    for (index, program) in programs.iter().enumerate() {
        if usize::try_from(program.id().get()).ok() != Some(index + 1) {
            return Err(StyleBundleError::invalid_program(
                "style bundle program IDs are not contiguous",
            ));
        }
        if program.declarations.len() > MAX_STYLE_PROGRAM_DECLARATIONS
            || program.parameters.len() > MAX_STYLE_VALUE_SLOTS
        {
            return Err(StyleBundleError::limit(
                "style bundle program collection exceeds its limit",
            ));
        }
        for source in &program.provenance {
            validate_source_provenance(source)?;
        }
        if program.parameters.iter().enumerate().any(|(slot, parameter)| {
            parameter.id.program() != program.id
                || usize::try_from(parameter.id.slot()).ok() != Some(slot)
        }) {
            return Err(StyleBundleError::invalid_program(
                "style bundle parameter IDs are not contiguous",
            ));
        }
        for parameter in &program.parameters {
            crate::style_parameters::validate_parameter_name(&parameter.name)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            if parameter.name != parameter.expression.name() {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter name differs from its structured expression",
                ));
            }
            let Some(entry) = catalog.get(parameter.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter property is absent from the catalog",
                ));
            };
            if entry.value_type() != &parameter.value_type {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter schema differs from the catalog",
                ));
            }
            parameter
                .value_type
                .validate_value(&parameter.default)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            validate_slot(
                catalog,
                parameter.property,
                &parameter.value_type,
                parameter.source,
                &parameter.expression,
            )?;
        }
        for declaration in &program.declarations {
            let Some(entry) = catalog.get(declaration.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle declaration property is absent from the catalog",
                ));
            };
            match &declaration.value {
                StyleBundleValue::Static(value) => entry
                    .validate_value(value)
                    .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?,
                StyleBundleValue::Length(value) => validate_compiled_length(entry, value)?,
                StyleBundleValue::Parameter(parameter) => {
                    let index = usize::try_from(parameter.slot()).map_err(|_| {
                        StyleBundleError::invalid_program("style bundle parameter index is invalid")
                    })?;
                    let Some(schema) = program.parameters.get(index) else {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration references an unknown parameter",
                        ));
                    };
                    if parameter.program() != program.id || schema.property != declaration.property
                    {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration parameter identity is inconsistent",
                        ));
                    }
                }
            }
            declaration.provenance.validate()?;
        }
        if program.semantic_key != encode_public_semantic(program)? {
            return Err(StyleBundleError::invalid_program(
                "style bundle program semantic identity is not canonical",
            ));
        }
    }
    Ok(())
}

fn validate_programs_against_registry(
    registry: &StyleRegistry,
    programs: &[StyleBundleProgram],
) -> Result<(), StyleBundleError> {
    for program in programs {
        for parameter in &program.parameters {
            crate::style_parameters::validate_parameter_name(&parameter.name)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            if parameter.name != parameter.expression.name() {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter name differs from its structured expression",
                ));
            }
            let Some(entry) = registry.get(parameter.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter property is absent from the registry",
                ));
            };
            if entry.value_type() != &parameter.value_type {
                return Err(StyleBundleError::invalid_program(
                    "style bundle parameter schema differs from the registry",
                ));
            }
            parameter
                .value_type
                .validate_value(&parameter.default)
                .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
            validate_span(parameter.source, MAX_CLASS_NAME_LENGTH)
                .map_err(StyleBundleError::invalid_program)?;
            validate_expression(&parameter.expression)?;
        }
        for declaration in &program.declarations {
            let Some(entry) = registry.get(declaration.property) else {
                return Err(StyleBundleError::invalid_program(
                    "style bundle declaration property is absent from the registry",
                ));
            };
            match &declaration.value {
                StyleBundleValue::Static(value) => entry
                    .validate_value(value)
                    .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?,
                StyleBundleValue::Length(value) => {
                    value
                        .validate()
                        .map_err(|error| StyleBundleError::invalid_program(error.to_string()))?;
                    if let Some(layout) = value.layout_length() {
                        entry.validate_value(&StyleValue::Length(layout)).map_err(|error| {
                            StyleBundleError::invalid_program(error.to_string())
                        })?;
                    } else if !matches!(entry.value_type(), StyleValueType::Length { .. }) {
                        return Err(StyleBundleError::invalid_program(
                            "context-bearing length property schema is not a length",
                        ));
                    }
                }
                StyleBundleValue::Parameter(parameter) => {
                    let index = usize::try_from(parameter.slot()).map_err(|_| {
                        StyleBundleError::invalid_program("style bundle parameter index is invalid")
                    })?;
                    let Some(schema) = program.parameters.get(index) else {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration references an unknown parameter",
                        ));
                    };
                    if parameter.program() != program.id || schema.property != declaration.property
                    {
                        return Err(StyleBundleError::invalid_program(
                            "style bundle declaration parameter identity is inconsistent",
                        ));
                    }
                }
            }
        }
    }
    Ok(())
}

fn validate_program_records(programs: &[StyleBundleProgram]) -> Result<(), StyleBundleError> {
    if programs.windows(2).any(|pair| pair[0].semantic_key >= pair[1].semantic_key) {
        return Err(StyleBundleError::invalid_program(
            "style bundle programs are not in strict semantic order",
        ));
    }
    let mut provenance_count = 0_usize;
    for (index, program) in programs.iter().enumerate() {
        if usize::try_from(program.id.get()).ok() != Some(index + 1) {
            return Err(StyleBundleError::invalid_program(
                "style bundle program IDs are not contiguous",
            ));
        }
        if program.provenance.len() > MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE {
            return Err(StyleBundleError::limit("style bundle provenance limit exceeded"));
        }
        provenance_count =
            provenance_count.checked_add(program.provenance.len()).ok_or_else(|| {
                StyleBundleError::overflow("style bundle provenance count overflowed")
            })?;
        if provenance_count > MAX_STYLE_BUNDLE_PROVENANCE {
            return Err(StyleBundleError::limit("style bundle provenance limit exceeded"));
        }
        if program.provenance.windows(2).any(|pair| pair[0] >= pair[1]) {
            return Err(StyleBundleError::invalid_provenance(
                "style bundle provenance is not in strict file/span order",
            ));
        }
        if program.semantic_key != encode_public_semantic(program)? {
            return Err(StyleBundleError::invalid_program(
                "style bundle program semantic identity is not canonical",
            ));
        }
    }
    Ok(())
}

fn validate_provenance_map(
    programs: &[StyleBundleProgram],
    provenance: &StyleSourceProvenanceMap,
) -> Result<(), StyleBundleError> {
    provenance.validate().map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
    for entry in provenance.entries() {
        let Some(program) = programs.get(
            usize::try_from(entry.program_id().get())
                .ok()
                .and_then(|value| value.checked_sub(1))
                .unwrap_or(usize::MAX),
        ) else {
            return Err(StyleBundleError::invalid_provenance(
                "style provenance references an unknown bundle program",
            ));
        };
        if !program.declarations.iter().any(|declaration| declaration.property == entry.property())
        {
            return Err(StyleBundleError::invalid_provenance(
                "style provenance property or contribution is not in its program",
            ));
        }
        if let Some(token) = entry.token_span() {
            let winner = provenance
                .entries()
                .iter()
                .filter(|candidate| {
                    candidate.program_id() == entry.program_id()
                        && candidate.site() == entry.site()
                        && candidate.property() == entry.property()
                        && candidate.token_span().is_some()
                })
                .filter_map(|candidate| candidate.token_span().map(|span| (span, candidate)))
                .max_by_key(|(span, _)| *span)
                .is_some_and(|(span, candidate)| span == token && candidate.is_winner());
            if entry.is_winner() != winner {
                return Err(StyleBundleError::invalid_provenance(
                    "style provenance winner status is not canonical",
                ));
            }
        }
    }
    Ok(())
}

fn validate_theme_metadata(theme: &StyleBundleTheme) -> Result<(), StyleBundleError> {
    if theme.tokens.len() > MAX_STYLE_BUNDLE_THEME_TOKENS {
        return Err(StyleBundleError::limit("style bundle theme token limit exceeded"));
    }
    if theme.tokens.windows(2).any(|pair| pair[0].reference >= pair[1].reference) {
        return Err(StyleBundleError::invalid_encoding(
            "style bundle theme tokens are not in strict identity order",
        ));
    }
    let mut tokens = Vec::with_capacity(theme.tokens.len());
    for token in &theme.tokens {
        tokens.push(
            StyleToken::new(
                token.reference.namespace(),
                token.reference.name(),
                token.value.clone(),
            )
            .map_err(|error| {
                StyleBundleError::new(StyleBundleErrorKind::InvalidTheme, error.to_string())
            })?,
        );
    }
    let rebuilt = StyleTheme::from_tokens(tokens).map_err(|error| {
        StyleBundleError::new(StyleBundleErrorKind::InvalidTheme, error.to_string())
    })?;
    if rebuilt.content_revision() != theme.identity.content_revision() {
        return Err(StyleBundleError::new(
            StyleBundleErrorKind::InvalidTheme,
            "style bundle theme content identity does not match its token metadata",
        ));
    }
    Ok(())
}

fn validate_source_provenance(
    source: &StyleBundleSourceProvenance,
) -> Result<(), StyleBundleError> {
    validate_source_file(&source.file)?;
    validate_span(source.span, MAX_STYLE_BUNDLE_SOURCE_BYTES)
        .map_err(StyleBundleError::invalid_provenance)
}

fn validate_source_file(file: &str) -> Result<(), StyleBundleError> {
    if file.is_empty() || file.len() > crate::DEFAULT_MAX_PATH_BYTES {
        return Err(StyleBundleError::invalid_provenance(
            "style bundle source file identity is empty or oversized",
        ));
    }
    if file.chars().any(char::is_control) {
        return Err(StyleBundleError::invalid_provenance(
            "style bundle source file identity contains a control character",
        ));
    }
    Ok(())
}

fn map_provenance_error(
    kind: crate::StyleProvenanceErrorKind,
    message: String,
) -> StyleBundleError {
    let kind = match kind {
        crate::StyleProvenanceErrorKind::LimitExceeded => StyleBundleErrorKind::LimitExceeded,
        crate::StyleProvenanceErrorKind::ArithmeticOverflow => {
            StyleBundleErrorKind::ArithmeticOverflow
        }
        crate::StyleProvenanceErrorKind::InvalidSource => StyleBundleErrorKind::InvalidProvenance,
    };
    StyleBundleError::new(kind, message)
}

fn validate_span(span: ByteSpan, maximum: usize) -> Result<(), String> {
    if span.end() > maximum { Err(format!("span end exceeds maximum {maximum}")) } else { Ok(()) }
}

fn validate_contained_span(span: ByteSpan, outer: ByteSpan, label: &str) -> Result<(), String> {
    if span.start() < outer.start() || span.end() > outer.end() {
        Err(format!("{label} span is outside its token span"))
    } else {
        Ok(())
    }
}

fn collect_bounded<T, I>(
    values: I,
    maximum: usize,
    message: &'static str,
) -> Result<Vec<T>, StyleBundleError>
where
    I: IntoIterator<Item = T>,
{
    let mut iterator = values.into_iter();
    let (lower, upper) = iterator.size_hint();
    if lower > maximum || upper.is_some_and(|value| value > maximum) {
        return Err(StyleBundleError::limit(message));
    }
    let mut collected = Vec::with_capacity(lower.min(maximum));
    for _ in 0..maximum {
        let Some(value) = iterator.next() else { return Ok(collected) };
        collected.push(value);
    }
    if iterator.next().is_some() {
        return Err(StyleBundleError::limit(message));
    }
    Ok(collected)
}

fn bounded_count(value: u32, maximum: usize) -> Result<usize, StyleBundleError> {
    let value = usize::try_from(value)
        .map_err(|_| StyleBundleError::invalid_encoding("bundle count is unrepresentable"))?;
    if value > maximum {
        Err(StyleBundleError::limit("style bundle count exceeds its bound"))
    } else {
        Ok(value)
    }
}

fn encode_candidate_semantic(candidate: &CandidateProgram) -> Result<Vec<u8>, StyleBundleError> {
    let mut writer = Writer::new();
    write_semantic_candidate(&mut writer, candidate)?;
    Ok(writer.finish())
}

fn encode_candidate_provenance(candidate: &CandidateProgram) -> Result<Vec<u8>, StyleBundleError> {
    let mut writer = Writer::new();
    writer.u32(
        u32::try_from(candidate.parameters.len())
            .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
    );
    for parameter in &candidate.parameters {
        write_span(&mut writer, parameter.source)?;
    }
    writer.u32(
        u32::try_from(candidate.declarations.len())
            .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
    );
    for declaration in &candidate.declarations {
        write_token_provenance(&mut writer, &declaration.provenance)?;
    }
    Ok(writer.finish())
}

fn encode_public_semantic(program: &StyleBundleProgram) -> Result<Vec<u8>, StyleBundleError> {
    let mut writer = Writer::new();
    writer.u32(
        u32::try_from(program.parameters.len())
            .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
    );
    for parameter in &program.parameters {
        writer.u32(parameter.id.slot());
        writer.u32(parameter.property.get());
        writer.string(&parameter.name)?;
        write_value_type(&mut writer, &parameter.value_type)?;
        write_style_value(&mut writer, &parameter.default)?;
        write_expression(&mut writer, &parameter.expression)?;
    }
    writer.u32(
        u32::try_from(program.declarations.len())
            .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
    );
    for declaration in &program.declarations {
        writer.u32(declaration.property.get());
        write_semantic_bundle_value(&mut writer, &declaration.value)?;
    }
    Ok(writer.finish())
}

fn write_semantic_candidate(
    writer: &mut Writer,
    candidate: &CandidateProgram,
) -> Result<(), StyleBundleError> {
    writer.u32(
        u32::try_from(candidate.parameters.len())
            .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
    );
    for parameter in &candidate.parameters {
        writer.u32(
            u32::try_from(parameter.slot)
                .map_err(|_| StyleBundleError::overflow("parameter slot overflowed"))?,
        );
        writer.u32(parameter.property.get());
        writer.string(&parameter.name)?;
        write_value_type(writer, &parameter.value_type)?;
        write_style_value(writer, &parameter.default)?;
        write_expression(writer, &parameter.expression)?;
    }
    writer.u32(
        u32::try_from(candidate.declarations.len())
            .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
    );
    for declaration in &candidate.declarations {
        writer.u32(declaration.property.get());
        match &declaration.value {
            CandidateValue::Static(value) => {
                writer.u8(0);
                write_style_value(writer, value)?;
            }
            CandidateValue::Length(value) => {
                writer.u8(1);
                write_style_length(writer, value)?;
            }
            CandidateValue::Slot(slot) => {
                writer.u8(2);
                writer.u32(
                    u32::try_from(*slot)
                        .map_err(|_| StyleBundleError::overflow("slot index overflowed"))?,
                );
            }
        }
    }
    Ok(())
}

fn write_semantic_bundle_value(
    writer: &mut Writer,
    value: &StyleBundleValue,
) -> Result<(), StyleBundleError> {
    match value {
        StyleBundleValue::Static(value) => {
            writer.u8(0);
            write_style_value(writer, value)?;
        }
        StyleBundleValue::Length(value) => {
            writer.u8(1);
            write_style_length(writer, value)?;
        }
        StyleBundleValue::Parameter(parameter) => {
            writer.u8(2);
            writer.u32(parameter.slot());
        }
    }
    Ok(())
}

fn encode_payload(bundle: &StyleBundle, input_digest: u64) -> Result<Vec<u8>, StyleBundleError> {
    validate_theme_metadata(&bundle.theme)?;
    validate_program_records(&bundle.programs)?;
    validate_provenance_map(&bundle.programs, &bundle.provenance)?;
    let mut writer = Writer::new();
    writer.bytes(&STYLE_BUNDLE_MAGIC);
    writer.u16(bundle.revision.major());
    writer.u16(bundle.revision.minor());
    writer.u16(bundle.catalog.catalog_revision().major());
    writer.u16(bundle.catalog.catalog_revision().minor());
    writer.u16(bundle.catalog.registry_revision().major());
    writer.u16(bundle.catalog.registry_revision().minor());
    writer.u64(bundle.catalog.content_digest());
    writer.u16(bundle.extensions.revision().major());
    writer.u16(bundle.extensions.revision().minor());
    writer.u64(bundle.extensions.digest());
    writer.u32(
        u32::try_from(bundle.registry.len())
            .map_err(|_| StyleBundleError::overflow("registry length overflowed"))?,
    );
    writer.u64(bundle.theme.identity.lineage());
    writer.u64(bundle.theme.identity.content_revision());
    writer.u64(bundle.theme.generation);
    writer.u32(
        u32::try_from(bundle.theme.tokens.len())
            .map_err(|_| StyleBundleError::overflow("theme token count overflowed"))?,
    );
    writer.u32(
        u32::try_from(bundle.programs.len())
            .map_err(|_| StyleBundleError::overflow("program count overflowed"))?,
    );
    writer.u32(
        u32::try_from(bundle.diagnostics.len())
            .map_err(|_| StyleBundleError::overflow("diagnostic count overflowed"))?,
    );
    writer.u32(
        u32::try_from(bundle.provenance.len())
            .map_err(|_| StyleBundleError::overflow("provenance count overflowed"))?,
    );
    writer.u64(input_digest);
    writer.bytes(&bundle.registry);
    for token in &bundle.theme.tokens {
        writer.string(token.reference.namespace())?;
        writer.string(token.reference.name())?;
        write_token_value(&mut writer, &token.value)?;
    }
    for program in &bundle.programs {
        writer.u32(program.id.get());
        writer.u32(
            u32::try_from(program.provenance.len())
                .map_err(|_| StyleBundleError::overflow("provenance count overflowed"))?,
        );
        writer.u32(
            u32::try_from(program.parameters.len())
                .map_err(|_| StyleBundleError::overflow("parameter count overflowed"))?,
        );
        writer.u32(
            u32::try_from(program.declarations.len())
                .map_err(|_| StyleBundleError::overflow("declaration count overflowed"))?,
        );
        for source in &program.provenance {
            writer.string(&source.file)?;
            write_span(&mut writer, source.span)?;
            writer.u64(source.source_digest);
        }
        for parameter in &program.parameters {
            writer.u32(parameter.id.slot());
            writer.u32(parameter.property.get());
            writer.string(&parameter.name)?;
            write_value_type(&mut writer, &parameter.value_type)?;
            write_style_value(&mut writer, &parameter.default)?;
            write_span(&mut writer, parameter.source)?;
            write_expression(&mut writer, &parameter.expression)?;
        }
        for declaration in &program.declarations {
            writer.u32(declaration.property.get());
            write_semantic_bundle_value(&mut writer, &declaration.value)?;
            write_token_provenance(&mut writer, &declaration.provenance)?;
        }
    }
    for diagnostic in &bundle.diagnostics {
        writer.u8(diagnostic_kind_tag(diagnostic.kind));
        write_optional_string(&mut writer, diagnostic.file.as_deref())?;
        write_optional_span(&mut writer, diagnostic.span)?;
    }
    for entry in bundle.provenance.entries() {
        write_provenance(&mut writer, entry)?;
    }
    let bytes = writer.finish();
    if bytes.len() > MAX_STYLE_BUNDLE_BYTES.saturating_sub(STYLE_BUNDLE_CHECKSUM_BYTES) {
        return Err(StyleBundleError::limit("style bundle payload exceeds its byte limit"));
    }
    Ok(bytes)
}

fn compute_input_identity(
    bundle: &StyleBundle,
) -> Result<StyleBundleInputIdentity, StyleBundleError> {
    let bytes = encode_payload(bundle, 0)?;
    StyleBundleInputIdentity::new(stable_digest(&bytes))
        .ok_or_else(|| StyleBundleError::overflow("style bundle input digest is zero"))
}

fn read_theme(
    reader: &mut Reader<'_>,
    identity: StyleThemeIdentity,
    generation: u64,
    count: usize,
) -> Result<StyleBundleTheme, StyleBundleError> {
    let mut tokens = Vec::with_capacity(count);
    for _ in 0..count {
        let namespace = reader.string(MAX_STYLE_THEME_NAMESPACE_BYTES)?;
        let name = reader.string(MAX_STYLE_THEME_TOKEN_NAME_BYTES)?;
        let reference = StyleTokenReference::new(namespace, name).map_err(|error| {
            StyleBundleError::new(StyleBundleErrorKind::InvalidTheme, error.to_string())
        })?;
        let value = read_token_value(reader)?;
        tokens.push(StyleBundleThemeToken { reference, value });
    }
    let theme = StyleBundleTheme { identity, generation, tokens };
    validate_theme_metadata(&theme)?;
    Ok(theme)
}

fn read_programs(
    reader: &mut Reader<'_>,
    _catalog: StyleCatalogIdentity,
    count: usize,
) -> Result<Vec<StyleBundleProgram>, StyleBundleError> {
    let mut programs = Vec::with_capacity(count);
    for _ in 0..count {
        let id = StyleBundleProgramId::new(reader.u32()?)
            .ok_or_else(|| StyleBundleError::invalid_encoding("bundle program ID is invalid"))?;
        let provenance_count = bounded_count(reader.u32()?, MAX_STYLE_BUNDLE_PROGRAM_PROVENANCE)?;
        let parameter_count = bounded_count(reader.u32()?, MAX_STYLE_VALUE_SLOTS)?;
        let declaration_count = bounded_count(reader.u32()?, MAX_STYLE_PROGRAM_DECLARATIONS)?;
        let mut provenance = Vec::with_capacity(provenance_count);
        for _ in 0..provenance_count {
            let file = reader.string(crate::DEFAULT_MAX_PATH_BYTES)?;
            let span = read_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
            let source_digest = reader.u64()?;
            provenance.push(StyleBundleSourceProvenance { file, span, source_digest });
        }
        let mut parameters = Vec::with_capacity(parameter_count);
        for slot in 0..parameter_count {
            let encoded_slot = reader.u32()?;
            if usize::try_from(encoded_slot).ok() != Some(slot) {
                return Err(StyleBundleError::invalid_encoding(
                    "bundle parameter slots are not ordered",
                ));
            }
            let property =
                StylePropertyId::new(reader.u32()?).map_err(|error| registry_error(&error))?;
            let name = reader.string(MAX_STYLE_PARAMETER_NAME_BYTES)?;
            let value_type = read_value_type(reader)?;
            let default = read_style_value(reader)?;
            let source = read_span(reader, MAX_CLASS_NAME_LENGTH)?;
            let expression = read_expression(reader)?;
            let parameter_id = StyleBundleParameterId::new(id, encoded_slot).ok_or_else(|| {
                StyleBundleError::invalid_encoding("bundle parameter ID is invalid")
            })?;
            parameters.push(StyleBundleParameter {
                id: parameter_id,
                property,
                name,
                value_type,
                default,
                source,
                expression,
            });
        }
        let mut declarations = Vec::with_capacity(declaration_count);
        for _ in 0..declaration_count {
            let property =
                StylePropertyId::new(reader.u32()?).map_err(|error| registry_error(&error))?;
            let value = read_bundle_value(reader, id, parameter_count)?;
            let provenance = read_token_provenance(reader)?;
            declarations.push(StyleBundleDeclaration { property, value, provenance });
        }
        let mut program = StyleBundleProgram {
            id,
            declarations,
            parameters,
            provenance,
            semantic_key: Vec::new(),
        };
        program.semantic_key = encode_public_semantic(&program)?;
        programs.push(program);
    }
    validate_program_records(&programs)?;
    Ok(programs)
}

fn read_bundle_value(
    reader: &mut Reader<'_>,
    program: StyleBundleProgramId,
    parameter_count: usize,
) -> Result<StyleBundleValue, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(StyleBundleValue::Static(read_style_value(reader)?)),
        1 => Ok(StyleBundleValue::Length(read_style_length(reader)?)),
        2 => {
            let slot = reader.u32()?;
            if usize::try_from(slot).ok().is_none_or(|value| value >= parameter_count) {
                return Err(StyleBundleError::invalid_encoding(
                    "bundle declaration parameter is out of bounds",
                ));
            }
            let parameter = StyleBundleParameterId::new(program, slot).ok_or_else(|| {
                StyleBundleError::invalid_encoding("bundle declaration parameter ID is invalid")
            })?;
            Ok(StyleBundleValue::Parameter(parameter))
        }
        _ => Err(StyleBundleError::invalid_encoding("unknown bundle declaration value tag")),
    }
}

fn read_diagnostics(
    reader: &mut Reader<'_>,
    count: usize,
) -> Result<Vec<StyleBundleDiagnostic>, StyleBundleError> {
    let mut diagnostics = Vec::with_capacity(count);
    for _ in 0..count {
        let kind = diagnostic_kind_from_tag(reader.u8()?)?;
        let file = read_optional_string(reader, crate::DEFAULT_MAX_PATH_BYTES)?;
        let span = read_optional_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
        diagnostics.push(StyleBundleDiagnostic { file, span, kind });
    }
    if diagnostics.windows(2).any(|pair| pair[0] >= pair[1]) {
        return Err(StyleBundleError::invalid_encoding(
            "bundle diagnostics are not in strict order",
        ));
    }
    Ok(diagnostics)
}

fn write_provenance(
    writer: &mut Writer,
    entry: &StyleSourceProvenance,
) -> Result<(), StyleBundleError> {
    writer.u32(entry.program_id().get());
    match entry.site() {
        StyleSourceSite::File { file, span } => {
            writer.u8(0);
            writer.string(file)?;
            write_span(writer, *span)?;
        }
        StyleSourceSite::Synthetic { identity } => {
            writer.u8(1);
            writer.string(identity)?;
        }
    }
    write_optional_span(writer, entry.token_span())?;
    write_optional_span(writer, entry.body_span())?;
    write_optional_string(writer, entry.token_text())?;
    writer.u32(entry.property().get());
    writer.u8(u8::from(!entry.is_winner()));
    Ok(())
}

fn read_provenance(
    reader: &mut Reader<'_>,
    count: usize,
) -> Result<StyleSourceProvenanceMap, StyleBundleError> {
    let mut map = StyleSourceProvenanceMap::new();
    for _ in 0..count {
        let program = StyleBundleProgramId::new(reader.u32()?).ok_or_else(|| {
            StyleBundleError::invalid_encoding("provenance program ID is invalid")
        })?;
        let site = match reader.u8()? {
            0 => StyleSourceSite::file(
                reader.string(crate::DEFAULT_MAX_PATH_BYTES)?,
                read_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?,
            )
            .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?,
            1 => StyleSourceSite::synthetic(reader.string(crate::MAX_STYLE_PROVENANCE_ID_BYTES)?)
                .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?,
            _ => return Err(StyleBundleError::invalid_encoding("unknown provenance site tag")),
        };
        let token = read_optional_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
        let body = read_optional_span(reader, MAX_STYLE_BUNDLE_SOURCE_BYTES)?;
        let token_text = read_optional_string(reader, crate::MAX_STYLE_BUNDLE_STRING_BYTES)?;
        let property =
            StylePropertyId::new(reader.u32()?).map_err(|error| registry_error(&error))?;
        let contribution = match reader.u8()? {
            0 => StyleSourceContribution::Winner,
            1 => StyleSourceContribution::Overridden,
            _ => return Err(StyleBundleError::invalid_encoding("unknown provenance contribution")),
        };
        let entry = StyleSourceProvenance::from_encoded(
            program,
            site,
            token,
            body,
            token_text,
            property,
            contribution,
        )
        .map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
        map.push(entry).map_err(|error| map_provenance_error(error.kind(), error.to_string()))?;
    }
    Ok(map)
}

fn write_token_provenance(
    writer: &mut Writer,
    provenance: &StyleBundleTokenProvenance,
) -> Result<(), StyleBundleError> {
    write_span(writer, provenance.token)?;
    write_span(writer, provenance.body)?;
    writer.u32(
        u32::try_from(provenance.prefixes.len())
            .map_err(|_| StyleBundleError::overflow("prefix count overflowed"))?,
    );
    for prefix in &provenance.prefixes {
        write_span(writer, *prefix)?;
    }
    Ok(())
}

fn read_token_provenance(
    reader: &mut Reader<'_>,
) -> Result<StyleBundleTokenProvenance, StyleBundleError> {
    let token = read_span(reader, MAX_CLASS_NAME_LENGTH)?;
    let body = read_span(reader, MAX_CLASS_NAME_LENGTH)?;
    let count = bounded_count(reader.u32()?, crate::MAX_VARIANT_PREFIXES)?;
    let mut prefixes = Vec::with_capacity(count);
    for _ in 0..count {
        prefixes.push(read_span(reader, MAX_CLASS_NAME_LENGTH)?);
    }
    StyleBundleTokenProvenance::new(token, body, prefixes)
}

fn write_span(writer: &mut Writer, span: ByteSpan) -> Result<(), StyleBundleError> {
    writer.u64(
        u64::try_from(span.start())
            .map_err(|_| StyleBundleError::overflow("span start overflowed"))?,
    );
    writer.u64(
        u64::try_from(span.end()).map_err(|_| StyleBundleError::overflow("span end overflowed"))?,
    );
    Ok(())
}

fn read_span(reader: &mut Reader<'_>, maximum: usize) -> Result<ByteSpan, StyleBundleError> {
    let start = usize::try_from(reader.u64()?)
        .map_err(|_| StyleBundleError::invalid_encoding("span start is unrepresentable"))?;
    let end = usize::try_from(reader.u64()?)
        .map_err(|_| StyleBundleError::invalid_encoding("span end is unrepresentable"))?;
    let span = ByteSpan::new(start, end)
        .ok_or_else(|| StyleBundleError::invalid_encoding("span is reversed"))?;
    validate_span(span, maximum).map_err(StyleBundleError::invalid_provenance)?;
    Ok(span)
}

fn write_optional_span(
    writer: &mut Writer,
    span: Option<ByteSpan>,
) -> Result<(), StyleBundleError> {
    writer.u8(u8::from(span.is_some()));
    if let Some(span) = span {
        write_span(writer, span)?;
    }
    Ok(())
}

fn read_optional_span(
    reader: &mut Reader<'_>,
    maximum: usize,
) -> Result<Option<ByteSpan>, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(None),
        1 => read_span(reader, maximum).map(Some),
        _ => Err(StyleBundleError::invalid_encoding("optional span tag is invalid")),
    }
}

fn write_optional_string(writer: &mut Writer, value: Option<&str>) -> Result<(), StyleBundleError> {
    writer.u8(u8::from(value.is_some()));
    if let Some(value) = value {
        writer.string(value)?;
    }
    Ok(())
}

fn read_optional_string(
    reader: &mut Reader<'_>,
    maximum: usize,
) -> Result<Option<String>, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(None),
        1 => reader.string(maximum).map(Some),
        _ => Err(StyleBundleError::invalid_encoding("optional string tag is invalid")),
    }
}

fn write_expression(
    writer: &mut Writer,
    expression: &StyleValueSlotExpression,
) -> Result<(), StyleBundleError> {
    match expression {
        StyleValueSlotExpression::Variable(reference) => {
            writer.u8(0);
            writer.string(reference.namespace())?;
            writer.string(reference.name())?;
        }
        StyleValueSlotExpression::Function { name, arguments } => {
            writer.u8(1);
            writer.string(name)?;
            writer.u32(
                u32::try_from(arguments.len()).map_err(|_| {
                    StyleBundleError::overflow("function argument count overflowed")
                })?,
            );
            for argument in arguments {
                writer.string(argument)?;
            }
        }
    }
    Ok(())
}

fn read_expression(reader: &mut Reader<'_>) -> Result<StyleValueSlotExpression, StyleBundleError> {
    match reader.u8()? {
        0 => {
            let namespace = reader.string(MAX_STYLE_THEME_NAMESPACE_BYTES)?;
            let name = reader.string(MAX_STYLE_PARAMETER_NAME_BYTES)?;
            let reference = StyleTokenReference::new(namespace, name)
                .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?;
            Ok(StyleValueSlotExpression::Variable(reference))
        }
        1 => {
            let name = reader.string(crate::MAX_UTILITY_LENGTH)?;
            let count = bounded_count(reader.u32()?, MAX_STYLE_VALUE_FUNCTION_ARGUMENTS)?;
            let mut arguments = Vec::with_capacity(count);
            for _ in 0..count {
                arguments.push(reader.string(crate::MAX_UTILITY_LENGTH)?);
            }
            Ok(StyleValueSlotExpression::Function { name, arguments })
        }
        _ => Err(StyleBundleError::invalid_encoding("unknown style expression tag")),
    }
}

fn write_value_type(
    writer: &mut Writer,
    value_type: &StyleValueType,
) -> Result<(), StyleBundleError> {
    writer.u8(match value_type.kind() {
        StyleValueKind::Boolean => 0,
        StyleValueKind::Integer => 1,
        StyleValueKind::FixedPoint => 2,
        StyleValueKind::Fraction => 3,
        StyleValueKind::Length => 4,
        StyleValueKind::Color => 5,
        StyleValueKind::Text => 6,
        StyleValueKind::Bytes => 7,
        StyleValueKind::Enum => 8,
        StyleValueKind::SemanticColor => 9,
    });
    match value_type {
        StyleValueType::Boolean | StyleValueType::Color | StyleValueType::SemanticColor => {}
        StyleValueType::Integer { min, max } => {
            writer.i64(*min);
            writer.i64(*max);
        }
        StyleValueType::FixedPoint { scale, min_raw, max_raw } => {
            writer.u8(*scale);
            writer.i64(*min_raw);
            writer.i64(*max_raw);
        }
        StyleValueType::Fraction { max_denominator, min_numerator, max_numerator } => {
            writer.u64(*max_denominator);
            writer.i64(*min_numerator);
            writer.i64(*max_numerator);
        }
        StyleValueType::Length { max_fixed, max_percent, max_flex_weight } => {
            writer.u32(*max_fixed);
            writer.u32(*max_percent);
            writer.u32(*max_flex_weight);
        }
        StyleValueType::Text { max_bytes } | StyleValueType::Bytes { max_bytes } => {
            writer.u32(*max_bytes);
        }
        StyleValueType::Enum { values } => {
            writer.u16(
                u16::try_from(values.len())
                    .map_err(|_| StyleBundleError::limit("enum vocabulary exceeds its limit"))?,
            );
            for value in values {
                writer.string(value)?;
            }
        }
    }
    Ok(())
}

fn read_value_type(reader: &mut Reader<'_>) -> Result<StyleValueType, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(StyleValueType::Boolean),
        1 => StyleValueType::integer(reader.i64()?, reader.i64()?)
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        2 => StyleValueType::fixed_point(reader.u8()?, reader.i64()?, reader.i64()?)
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        3 => StyleValueType::fraction(reader.u64()?, reader.i64()?, reader.i64()?)
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        4 => Ok(StyleValueType::Length {
            max_fixed: reader.u32()?,
            max_percent: reader.u32()?,
            max_flex_weight: reader.u32()?,
        }),
        5 => Ok(StyleValueType::Color),
        6 => StyleValueType::text(usize::try_from(reader.u32()?).unwrap_or(usize::MAX))
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        7 => StyleValueType::bytes(usize::try_from(reader.u32()?).unwrap_or(usize::MAX))
            .map_err(|error| StyleBundleError::invalid_encoding(error.to_string())),
        8 => {
            let count = bounded_count(u32::from(reader.u16()?), MAX_STYLE_ENUM_VALUES)?;
            let mut values = Vec::with_capacity(count);
            for _ in 0..count {
                values.push(reader.string(MAX_STYLE_INITIAL_VALUE_BYTES)?);
            }
            StyleValueType::enumeration(values)
                .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))
        }
        9 => Ok(StyleValueType::SemanticColor),
        _ => Err(StyleBundleError::invalid_encoding("unknown style value-type tag")),
    }
}

fn write_token_value(writer: &mut Writer, value: &StyleTokenValue) -> Result<(), StyleBundleError> {
    match value {
        StyleTokenValue::Literal(value) => {
            writer.u8(0);
            write_style_value(writer, value)?;
        }
        StyleTokenValue::Reference(reference) => {
            writer.u8(1);
            writer.string(reference.namespace())?;
            writer.string(reference.name())?;
        }
    }
    Ok(())
}

fn read_token_value(reader: &mut Reader<'_>) -> Result<StyleTokenValue, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(StyleTokenValue::Literal(read_style_value(reader)?)),
        1 => {
            let namespace = reader.string(MAX_STYLE_THEME_NAMESPACE_BYTES)?;
            let name = reader.string(MAX_STYLE_THEME_TOKEN_NAME_BYTES)?;
            Ok(StyleTokenValue::Reference(
                StyleTokenReference::new(namespace, name)
                    .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?,
            ))
        }
        _ => Err(StyleBundleError::invalid_encoding("unknown style token-value tag")),
    }
}

fn write_style_value(writer: &mut Writer, value: &StyleValue) -> Result<(), StyleBundleError> {
    match value {
        StyleValue::Boolean(value) => {
            writer.u8(0);
            writer.u8(u8::from(*value));
        }
        StyleValue::Integer(value) => {
            writer.u8(1);
            writer.i64(*value);
        }
        StyleValue::FixedPoint { raw, scale } => {
            writer.u8(2);
            writer.i64(*raw);
            writer.u8(*scale);
        }
        StyleValue::Fraction { numerator, denominator } => {
            writer.u8(3);
            writer.i64(*numerator);
            writer.u64(*denominator);
        }
        StyleValue::Length(value) => {
            writer.u8(4);
            write_layout_length(writer, *value);
        }
        StyleValue::Color(value) => {
            writer.u8(5);
            write_color(writer, *value);
        }
        StyleValue::SemanticColor(value) => {
            writer.u8(6);
            match value {
                StyleSemanticColor::TerminalDefault => writer.u8(0),
                StyleSemanticColor::Token(token) => {
                    writer.u8(1);
                    writer.string(token)?;
                }
            }
        }
        StyleValue::Text(value) => {
            writer.u8(7);
            writer.string(value)?;
        }
        StyleValue::Bytes(value) => {
            writer.u8(8);
            writer.u32(
                u32::try_from(value.len())
                    .map_err(|_| StyleBundleError::overflow("style byte length overflowed"))?,
            );
            writer.bytes(value);
        }
        StyleValue::Enum(value) => {
            writer.u8(9);
            writer.string(value)?;
        }
    }
    Ok(())
}

fn read_style_value(reader: &mut Reader<'_>) -> Result<StyleValue, StyleBundleError> {
    match reader.u8()? {
        0 => match reader.u8()? {
            0 => Ok(StyleValue::Boolean(false)),
            1 => Ok(StyleValue::Boolean(true)),
            _ => Err(StyleBundleError::invalid_encoding("boolean value tag is not canonical")),
        },
        1 => Ok(StyleValue::Integer(reader.i64()?)),
        2 => Ok(StyleValue::fixed_point(reader.i64()?, reader.u8()?)),
        3 => Ok(StyleValue::fraction(reader.i64()?, reader.u64()?)),
        4 => Ok(StyleValue::Length(read_layout_length(reader)?)),
        5 => Ok(StyleValue::Color(read_color(reader)?)),
        6 => match reader.u8()? {
            0 => Ok(StyleValue::SemanticColor(StyleSemanticColor::TerminalDefault)),
            1 => Ok(StyleValue::SemanticColor(
                StyleSemanticColor::token(reader.string(MAX_STYLE_THEME_TOKEN_NAME_BYTES)?)
                    .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?,
            )),
            _ => Err(StyleBundleError::invalid_encoding("semantic color tag is invalid")),
        },
        7 => Ok(StyleValue::Text(reader.string(MAX_STYLE_THEME_VALUE_BYTES)?)),
        8 => {
            let length = bounded_count(reader.u32()?, MAX_STYLE_THEME_BYTES_VALUE)?;
            Ok(StyleValue::Bytes(reader.take(length)?.to_vec()))
        }
        9 => Ok(StyleValue::Enum(reader.string(MAX_STYLE_THEME_VALUE_BYTES)?)),
        _ => Err(StyleBundleError::invalid_encoding("unknown style value tag")),
    }
}

fn write_style_length(writer: &mut Writer, value: &StyleLength) -> Result<(), StyleBundleError> {
    match value {
        StyleLength::Layout(value) => {
            writer.u8(0);
            write_layout_length(writer, *value);
        }
        StyleLength::PixelLogical(value) => {
            writer.u8(1);
            writer.u32(*value);
        }
        StyleLength::Viewport { axis, basis_points } => {
            writer.u8(2);
            writer.u8(axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::Container { axis, basis_points } => {
            writer.u8(3);
            writer.u8(axis_tag(*axis));
            writer.u32(*basis_points);
        }
        StyleLength::MinMax { minimum, maximum } => {
            writer.u8(4);
            write_style_length(writer, minimum)?;
            write_style_length(writer, maximum)?;
        }
    }
    Ok(())
}

fn read_style_length(reader: &mut Reader<'_>) -> Result<StyleLength, StyleBundleError> {
    read_style_length_at(reader, 0)
}

fn read_style_length_at(
    reader: &mut Reader<'_>,
    depth: usize,
) -> Result<StyleLength, StyleBundleError> {
    if depth > crate::MAX_STYLE_UNIT_DEPTH {
        return Err(StyleBundleError::limit("style bundle length nesting exceeds its limit"));
    }
    let value = match reader.u8()? {
        0 => StyleLength::Layout(read_layout_length(reader)?),
        1 => StyleLength::PixelLogical(reader.u32()?),
        2 => StyleLength::Viewport {
            axis: axis_from_tag(reader.u8()?)?,
            basis_points: reader.u32()?,
        },
        3 => StyleLength::Container {
            axis: axis_from_tag(reader.u8()?)?,
            basis_points: reader.u32()?,
        },
        4 => StyleLength::try_minmax(
            read_style_length_at(reader, depth + 1)?,
            read_style_length_at(reader, depth + 1)?,
        )
        .map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?,
        _ => return Err(StyleBundleError::invalid_encoding("unknown style length tag")),
    };
    value.validate().map_err(|error| StyleBundleError::invalid_encoding(error.to_string()))?;
    Ok(value)
}

fn write_layout_length(writer: &mut Writer, value: crate::LayoutLength) {
    match value {
        crate::LayoutLength::Fixed(value) => {
            writer.u8(0);
            writer.u32(value);
        }
        crate::LayoutLength::Percent(value) => {
            writer.u8(1);
            writer.u32(value);
        }
        crate::LayoutLength::Auto => writer.u8(2),
        crate::LayoutLength::Flex { grow, shrink } => {
            writer.u8(3);
            writer.u32(grow);
            writer.u32(shrink);
        }
    }
}

fn read_layout_length(reader: &mut Reader<'_>) -> Result<crate::LayoutLength, StyleBundleError> {
    match reader.u8()? {
        0 => Ok(crate::LayoutLength::Fixed(reader.u32()?)),
        1 => Ok(crate::LayoutLength::Percent(reader.u32()?)),
        2 => Ok(crate::LayoutLength::Auto),
        3 => Ok(crate::LayoutLength::Flex { grow: reader.u32()?, shrink: reader.u32()? }),
        _ => Err(StyleBundleError::invalid_encoding("unknown layout length tag")),
    }
}

fn write_color(writer: &mut Writer, value: PaintColor) {
    writer.u8(value.red);
    writer.u8(value.green);
    writer.u8(value.blue);
    writer.u8(value.alpha);
}

fn read_color(reader: &mut Reader<'_>) -> Result<PaintColor, StyleBundleError> {
    Ok(PaintColor::rgba(reader.u8()?, reader.u8()?, reader.u8()?, reader.u8()?))
}

fn axis_tag(axis: crate::StyleUnitAxis) -> u8 {
    match axis {
        crate::StyleUnitAxis::Width => 0,
        crate::StyleUnitAxis::Height => 1,
    }
}

fn axis_from_tag(tag: u8) -> Result<crate::StyleUnitAxis, StyleBundleError> {
    match tag {
        0 => Ok(crate::StyleUnitAxis::Width),
        1 => Ok(crate::StyleUnitAxis::Height),
        _ => Err(StyleBundleError::invalid_encoding("unknown style unit axis tag")),
    }
}

fn diagnostic_kind_tag(kind: SourceDiagnosticKind) -> u8 {
    match kind {
        SourceDiagnosticKind::FileTooLarge => 0,
        SourceDiagnosticKind::InvalidUtf8 => 1,
        SourceDiagnosticKind::TooManyCandidates => 2,
        SourceDiagnosticKind::TokenTooLong => 3,
        SourceDiagnosticKind::IncompleteString => 4,
        SourceDiagnosticKind::ConstructedFragment => 5,
        SourceDiagnosticKind::EmptyGlob => 6,
        SourceDiagnosticKind::InvalidRoot => 7,
        SourceDiagnosticKind::ScanLimitExceeded => 8,
    }
}

fn diagnostic_kind_from_tag(tag: u8) -> Result<SourceDiagnosticKind, StyleBundleError> {
    match tag {
        0 => Ok(SourceDiagnosticKind::FileTooLarge),
        1 => Ok(SourceDiagnosticKind::InvalidUtf8),
        2 => Ok(SourceDiagnosticKind::TooManyCandidates),
        3 => Ok(SourceDiagnosticKind::TokenTooLong),
        4 => Ok(SourceDiagnosticKind::IncompleteString),
        5 => Ok(SourceDiagnosticKind::ConstructedFragment),
        6 => Ok(SourceDiagnosticKind::EmptyGlob),
        7 => Ok(SourceDiagnosticKind::InvalidRoot),
        8 => Ok(SourceDiagnosticKind::ScanLimitExceeded),
        _ => Err(StyleBundleError::invalid_encoding("unknown source diagnostic tag")),
    }
}

struct Writer {
    bytes: Vec<u8>,
}

impl Writer {
    fn new() -> Self {
        Self { bytes: Vec::new() }
    }

    fn bytes(&mut self, value: &[u8]) {
        self.bytes.extend_from_slice(value);
    }

    fn u8(&mut self, value: u8) {
        self.bytes.push(value);
    }

    fn u16(&mut self, value: u16) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u32(&mut self, value: u32) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn u64(&mut self, value: u64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn i64(&mut self, value: i64) {
        self.bytes.extend_from_slice(&value.to_le_bytes());
    }

    fn string(&mut self, value: &str) -> Result<(), StyleBundleError> {
        if value.len() > MAX_STYLE_BUNDLE_STRING_BYTES {
            return Err(StyleBundleError::limit("style bundle string exceeds its byte limit"));
        }
        self.u32(
            u32::try_from(value.len())
                .map_err(|_| StyleBundleError::overflow("string length overflowed"))?,
        );
        self.bytes(value.as_bytes());
        Ok(())
    }

    fn finish(self) -> Vec<u8> {
        self.bytes
    }
}

struct Reader<'a> {
    bytes: &'a [u8],
    cursor: usize,
}

impl<'a> Reader<'a> {
    const fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, cursor: 0 }
    }

    fn take(&mut self, length: usize) -> Result<&'a [u8], StyleBundleError> {
        let end = self
            .cursor
            .checked_add(length)
            .ok_or_else(|| StyleBundleError::invalid_encoding("style bundle cursor overflowed"))?;
        let value = self.bytes.get(self.cursor..end).ok_or_else(|| {
            StyleBundleError::invalid_encoding("style bundle payload is truncated")
        })?;
        self.cursor = end;
        Ok(value)
    }

    fn u8(&mut self) -> Result<u8, StyleBundleError> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, StyleBundleError> {
        let value = self.take(2)?;
        Ok(u16::from_le_bytes([value[0], value[1]]))
    }

    fn u32(&mut self) -> Result<u32, StyleBundleError> {
        let value = self.take(4)?;
        Ok(u32::from_le_bytes([value[0], value[1], value[2], value[3]]))
    }

    fn u64(&mut self) -> Result<u64, StyleBundleError> {
        let value = self.take(8)?;
        Ok(u64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    fn i64(&mut self) -> Result<i64, StyleBundleError> {
        let value = self.take(8)?;
        Ok(i64::from_le_bytes([
            value[0], value[1], value[2], value[3], value[4], value[5], value[6], value[7],
        ]))
    }

    fn string(&mut self, maximum: usize) -> Result<String, StyleBundleError> {
        let length = usize::try_from(self.u32()?)
            .map_err(|_| StyleBundleError::invalid_encoding("string length is unrepresentable"))?;
        if length > maximum || length > MAX_STYLE_BUNDLE_STRING_BYTES {
            return Err(StyleBundleError::limit("style bundle string exceeds its byte limit"));
        }
        str::from_utf8(self.take(length)?)
            .map(str::to_owned)
            .map_err(|_| StyleBundleError::invalid_encoding("style bundle string is not UTF-8"))
    }

    fn is_empty(&self) -> bool {
        self.cursor == self.bytes.len()
    }
}

fn read_u64_at(bytes: &[u8]) -> u64 {
    let start = bytes.len() - STYLE_BUNDLE_CHECKSUM_BYTES;
    u64::from_le_bytes([
        bytes[start],
        bytes[start + 1],
        bytes[start + 2],
        bytes[start + 3],
        bytes[start + 4],
        bytes[start + 5],
        bytes[start + 6],
        bytes[start + 7],
    ])
}

fn stable_digest(bytes: &[u8]) -> u64 {
    let mut hash = HASH_OFFSET;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(HASH_PRIME);
    }
    hash
}
