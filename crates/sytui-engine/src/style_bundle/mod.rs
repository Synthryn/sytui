//! Deterministic, frontend-neutral artifacts for compiled style programs.
//!
//! The public module is intentionally a small facade over private model,
//! compilation, validation, and canonicalization domains.

use sytui_protocol::Revision;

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

use model::registry_error;
use validation::validate_programs;

mod candidate;
mod canonicalization;
mod codec;
mod compilation;
mod io;
mod model;
#[cfg(test)]
mod rich_tests;
mod source_scan;
mod validation;

pub use compilation::StyleBundleBuilder;
pub use model::{
    StyleBundleDeclaration, StyleBundleDiagnostic, StyleBundleError, StyleBundleErrorKind,
    StyleBundleInputIdentity, StyleBundleParameter, StyleBundleParameterId, StyleBundleProgram,
    StyleBundleProgramId, StyleBundleSourceProvenance, StyleBundleTheme, StyleBundleThemeToken,
    StyleBundleTokenProvenance, StyleBundleValue,
};

/// Magic bytes at the beginning of a canonical style bundle.
pub const STYLE_BUNDLE_MAGIC: [u8; 4] = *b"SYTB";
/// Bundle revision currently emitted and consumed by the engine.
///
/// Revision `0.4` adds typed rich values. The decoder requires this revision;
/// canonical catalog and declarative extension identities remain in the payload.
pub const CURRENT_STYLE_BUNDLE_REVISION: Revision = Revision::new(0, 4);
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
    /// Non-style literals are ignored; operational scanner diagnostics are retained.
    /// Selected constructor traces stay in `SourceScanResult::constructed_fragments`
    /// and paired source reports, not standalone bundle diagnostics. Incomplete
    /// selected scans are rejected; generic partial-scan semantics are unchanged. The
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
        let payload = canonicalization::encode_payload(self, self.input_identity.digest())?;
        let checksum = io::stable_digest(&payload);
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
        let supplied = io::read_u64_at(&bytes[payload_len..]);
        let actual = io::stable_digest(&bytes[..payload_len]);
        if supplied != actual {
            return Err(StyleBundleError::new(
                StyleBundleErrorKind::InvalidChecksum,
                "style bundle checksum does not match its payload",
            ));
        }
        let bundle = canonicalization::decode_bundle_payload(&bytes[..payload_len], supplied)?;
        if bundle.canonical_bytes()? != bytes {
            return Err(StyleBundleError::invalid_encoding(
                "style bundle payload is not canonical",
            ));
        }
        Ok(bundle)
    }
}
