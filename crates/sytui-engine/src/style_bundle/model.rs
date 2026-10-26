//! Public bundle value objects and stable error/identity types.

use std::{fmt, str};
use sytui_protocol::RevisionError;

use super::io::stable_digest;
use super::validation::{validate_contained_span, validate_source_file, validate_span};
use super::{
    ByteSpan, MAX_CLASS_NAME_LENGTH, MAX_STYLE_BUNDLE_PROGRAMS, MAX_STYLE_BUNDLE_SOURCE_BYTES,
    MAX_STYLE_VALUE_SLOTS, SourceCandidate, SourceDiagnostic, SourceDiagnosticKind, StyleLength,
    StylePropertyId, StyleRegistryError, StyleRegistryErrorKind, StyleTheme, StyleThemeIdentity,
    StyleTokenReference, StyleTokenValue, StyleValue, StyleValueSlotExpression, StyleValueType,
    UtilityTokenProvenance,
};

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleBundleErrorKind {
    /// The source root or its filesystem could not be scanned.
    SourceScanFailed,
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
    pub(super) fn new(kind: StyleBundleErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::LimitExceeded, message)
    }

    pub(super) fn invalid_encoding(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::InvalidEncoding, message)
    }

    pub(super) fn invalid_program(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::InvalidProgram, message)
    }

    pub(super) fn invalid_provenance(message: impl Into<String>) -> Self {
        Self::new(StyleBundleErrorKind::InvalidProvenance, message)
    }

    pub(super) fn overflow(message: impl Into<String>) -> Self {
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

pub(super) fn registry_error(error: &StyleRegistryError) -> StyleBundleError {
    let kind = match error.kind() {
        StyleRegistryErrorKind::IncompatibleRevision => StyleBundleErrorKind::IncompatibleRevision,
        StyleRegistryErrorKind::LimitExceeded => StyleBundleErrorKind::LimitExceeded,
        _ => StyleBundleErrorKind::InvalidEncoding,
    };
    StyleBundleError::new(kind, error.to_string())
}

pub(super) fn revision_error(error: RevisionError) -> StyleBundleError {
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
    pub(super) file: String,
    pub(super) span: ByteSpan,
    pub(super) source_digest: u64,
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
    pub(super) token: ByteSpan,
    pub(super) body: ByteSpan,
    pub(super) prefixes: Vec<ByteSpan>,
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
        Self::validate_token_body(token, body)?;
        let mut collected_prefixes = Vec::new();
        for prefix in prefixes {
            if collected_prefixes.len() == crate::MAX_VARIANT_PREFIXES {
                return Err(StyleBundleError::limit("style bundle prefix count exceeds its limit"));
            }
            collected_prefixes.push(prefix);
        }
        let value = Self { token, body, prefixes: collected_prefixes };
        value.validate()?;
        Ok(value)
    }

    pub(super) fn from_utility(
        provenance: &UtilityTokenProvenance,
    ) -> Result<Self, StyleBundleError> {
        Self::new(provenance.token(), provenance.body(), provenance.prefixes().iter().copied())
    }

    pub(super) fn validate(&self) -> Result<(), StyleBundleError> {
        Self::validate_token_body(self.token, self.body)?;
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

    fn validate_token_body(token: ByteSpan, body: ByteSpan) -> Result<(), StyleBundleError> {
        validate_span(token, MAX_CLASS_NAME_LENGTH)
            .and(validate_contained_span(body, token, "body"))
            .map_err(StyleBundleError::invalid_provenance)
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
    pub(super) file: Option<String>,
    pub(super) span: Option<ByteSpan>,
    pub(super) kind: SourceDiagnosticKind,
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
    pub(super) reference: StyleTokenReference,
    pub(super) value: StyleTokenValue,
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
    pub(super) identity: StyleThemeIdentity,
    pub(super) generation: u64,
    pub(super) tokens: Vec<StyleBundleThemeToken>,
}

impl StyleBundleTheme {
    pub(super) fn from_theme(theme: &StyleTheme) -> Self {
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
    pub(super) property: StylePropertyId,
    pub(super) value: StyleBundleValue,
    pub(super) provenance: StyleBundleTokenProvenance,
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
    pub(super) id: StyleBundleParameterId,
    pub(super) property: StylePropertyId,
    pub(super) name: String,
    pub(super) value_type: StyleValueType,
    pub(super) default: StyleValue,
    pub(super) source: ByteSpan,
    pub(super) expression: StyleValueSlotExpression,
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
    pub(super) id: StyleBundleProgramId,
    pub(super) declarations: Vec<StyleBundleDeclaration>,
    pub(super) parameters: Vec<StyleBundleParameter>,
    pub(super) provenance: Vec<StyleBundleSourceProvenance>,
    pub(super) semantic_key: Vec<u8>,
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

#[cfg(test)]
mod tests {
    use super::{ByteSpan, StyleBundleErrorKind, StyleBundleTokenProvenance};
    use std::cell::Cell;

    #[test]
    fn token_provenance_preserves_ordered_prefix_spans() {
        let prefixes = [
            ByteSpan::new(2, 4).expect("span"),
            ByteSpan::new(5, 7).expect("span"),
            ByteSpan::new(8, 11).expect("span"),
        ];
        let provenance = StyleBundleTokenProvenance::new(
            ByteSpan::new(2, 16).expect("token span"),
            ByteSpan::new(12, 16).expect("body span"),
            prefixes,
        )
        .expect("valid provenance");

        assert_eq!(provenance.prefixes(), prefixes);
    }

    #[test]
    fn token_provenance_empty_prefixes_do_not_reserve_capacity() {
        let provenance = StyleBundleTokenProvenance::new(
            ByteSpan::new(0, 8).expect("token span"),
            ByteSpan::new(0, 8).expect("body span"),
            std::iter::empty(),
        )
        .expect("valid provenance");

        assert_eq!(provenance.prefixes.capacity(), 0);
    }

    #[test]
    fn token_provenance_stops_at_the_first_prefix_over_limit() {
        let yielded = Cell::new(0);
        let too_many = std::iter::from_fn(|| {
            let count = yielded.get();
            if count == crate::MAX_VARIANT_PREFIXES + 8 {
                return None;
            }
            yielded.set(count + 1);
            Some(ByteSpan::new(0, 1).expect("prefix span"))
        });

        let error = StyleBundleTokenProvenance::new(
            ByteSpan::new(0, 64).expect("token span"),
            ByteSpan::new(32, 64).expect("body span"),
            too_many,
        )
        .expect_err("prefix count must be bounded");

        assert_eq!(yielded.get(), crate::MAX_VARIANT_PREFIXES + 1);
        assert_eq!(error.kind(), StyleBundleErrorKind::LimitExceeded);
        assert_eq!(error.message(), "style bundle prefix count exceeds its limit");
    }

    #[test]
    fn invalid_token_precedes_excess_prefix_count() {
        let yielded = Cell::new(0);
        let too_many = std::iter::from_fn(|| {
            yielded.set(yielded.get() + 1);
            Some(ByteSpan::new(0, 1).expect("prefix span"))
        });

        let error = StyleBundleTokenProvenance::new(
            ByteSpan::new(0, super::MAX_CLASS_NAME_LENGTH + 1).expect("token span"),
            ByteSpan::new(0, 1).expect("body span"),
            too_many,
        )
        .expect_err("invalid token span must be rejected");

        assert_eq!(yielded.get(), 0);
        assert_eq!(error.kind(), StyleBundleErrorKind::InvalidProvenance);
        assert_eq!(error.message(), "span end exceeds maximum 16384");
    }

    #[test]
    fn invalid_body_precedes_excess_prefix_count() {
        let yielded = Cell::new(0);
        let too_many = std::iter::from_fn(|| {
            yielded.set(yielded.get() + 1);
            Some(ByteSpan::new(0, 1).expect("prefix span"))
        });

        let error = StyleBundleTokenProvenance::new(
            ByteSpan::new(0, 8).expect("token span"),
            ByteSpan::new(7, 9).expect("body span"),
            too_many,
        )
        .expect_err("invalid body span must be rejected");

        assert_eq!(yielded.get(), 0);
        assert_eq!(error.kind(), StyleBundleErrorKind::InvalidProvenance);
        assert_eq!(error.message(), "body span is outside its token span");
    }
}
