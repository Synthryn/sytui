use super::{
    Revision, StyleCapabilityRequirement, StyleCascadeLayer, StyleCascadeProvenance,
    StyleCatalogDependency, StyleCatalogEntry, StyleContextGeneration, StylePaintCellOutcome,
    StylePaintRichOutcome, StylePropertyId, StyleThemeDiagnosticCode, StyleValueOrigin,
    StyleValueProvenance, fmt,
};
use super::{StyleLengthInspection, StyleValueInspection};
use crate::storage;

/// Revision of the engine inspection projection.
pub const CURRENT_STYLE_INSPECTION_REVISION: Revision = Revision::new(0, 1);

/// Maximum resolved properties retained by one inspection.
pub const MAX_STYLE_INSPECTION_PROPERTIES: usize = crate::MAX_STYLE_REGISTRY_ENTRIES;
/// Maximum variant decisions retained by one inspection.
pub const MAX_STYLE_INSPECTION_VARIANTS: usize = crate::MAX_VARIANT_PREFIXES;
/// Maximum `PaintIR` nodes retained by one inspection.
pub const MAX_STYLE_INSPECTION_NODES: usize = crate::MAX_PAINT_NODES;
/// Maximum stacking contexts retained by one inspection.
pub const MAX_STYLE_INSPECTION_CONTEXTS: usize = crate::MAX_PAINT_CONTEXTS;
/// Maximum damage regions retained by one inspection category.
pub const MAX_STYLE_INSPECTION_REGIONS: usize = crate::MAX_GRAPHICS_FRAME_DAMAGE_REGIONS;
/// Maximum diagnostics retained by one inspection.
pub const MAX_STYLE_INSPECTION_DIAGNOSTICS: usize = 1_024;

/// Stable classification for an inspection projection failure.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum StyleInspectionErrorKind {
    /// The source projection is inconsistent or failed validation.
    InvalidInput,
    /// The projection could not retain a bounded result.
    LimitExceeded,
}

impl StyleInspectionErrorKind {
    /// Return the stable machine-readable classification.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::InvalidInput => "invalid-input",
            Self::LimitExceeded => "limit-exceeded",
        }
    }
}

/// Error returned when a `PaintIR` inspection cannot be produced.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleInspectionError {
    pub(super) kind: StyleInspectionErrorKind,
    pub(super) message: String,
}

impl StyleInspectionError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: StyleInspectionErrorKind::InvalidInput, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: StyleInspectionErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> StyleInspectionErrorKind {
        self.kind
    }

    /// Return the bounded failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleInspectionError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for StyleInspectionError {}

/// Compact source winner evidence for one resolved property.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleWinnerInspection {
    pub(super) layer: StyleCascadeLayer,
    pub(super) order: u16,
    pub(super) default_value: bool,
    pub(super) origin: Option<StyleValueOrigin>,
    pub(super) fallback: bool,
    pub(super) token_source: bool,
    pub(super) selected_declaration_index: Option<usize>,
    pub(super) program_source: Option<StyleProgramSourceInspection>,
}

/// Source status reported by the compiled style program's existing producer.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum StyleProgramSourceKind {
    /// The source was accepted by the primary `StyleDeclarations` map.
    Local,
    /// A runtime slot won the existing program-owned parameter selection.
    Parameter,
    /// The declaration was selected by the existing contextual-length path.
    ContextualLength,
    /// A contextual length exists, but retained lowering does not consume it.
    UnsupportedContextualLength,
    /// A compiled declaration has no supported source-resolution path.
    Unresolved,
}

impl StyleProgramSourceKind {
    /// Return the stable source-kind spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Parameter => "parameter",
            Self::ContextualLength => "contextual-length",
            Self::UnsupportedContextualLength => "unsupported-contextual-length",
            Self::Unresolved => "unresolved",
        }
    }
}

/// Redacted source identity for one compiled style-program property.
///
/// `StylePropertyInspection::value` and its winner origin/fallback describe
/// the scalar map. A supported contextual length is reported separately here.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleProgramSourceInspection {
    pub(super) kind: StyleProgramSourceKind,
    pub(super) declaration_index: usize,
    pub(super) contextual_length: Option<StyleLengthInspection>,
}

impl StyleProgramSourceInspection {
    pub(super) const fn new(
        kind: StyleProgramSourceKind,
        declaration_index: usize,
        contextual_length: Option<StyleLengthInspection>,
    ) -> Self {
        Self { kind, declaration_index, contextual_length }
    }

    /// Return the producer path or unsupported status.
    #[must_use]
    pub const fn kind(self) -> StyleProgramSourceKind {
        self.kind
    }

    /// Return the zero-based source-ordered declaration index.
    ///
    /// The index is bounded by [`crate::MAX_STYLE_PROGRAM_DECLARATIONS`].
    #[must_use]
    pub const fn declaration_index(self) -> usize {
        self.declaration_index
    }

    /// Return the separate bounded value summary for a supported contextual
    /// length. The scalar-map value remains on `StylePropertyInspection`.
    #[must_use]
    pub const fn contextual_length(self) -> Option<StyleLengthInspection> {
        self.contextual_length
    }
}

impl StyleWinnerInspection {
    pub(super) fn from_cascade(provenance: StyleCascadeProvenance) -> Self {
        Self {
            layer: provenance.layer(),
            order: provenance.order(),
            default_value: provenance.is_default(),
            origin: None,
            fallback: false,
            token_source: false,
            selected_declaration_index: None,
            program_source: None,
        }
    }

    pub(super) fn from_theme(provenance: Option<&StyleValueProvenance>) -> Self {
        let Some(provenance) = provenance else {
            return Self {
                layer: StyleCascadeLayer::Defaults,
                order: 0,
                default_value: true,
                origin: None,
                fallback: false,
                token_source: false,
                selected_declaration_index: None,
                program_source: None,
            };
        };
        Self {
            layer: StyleCascadeLayer::Defaults,
            order: 0,
            default_value: matches!(provenance.origin(), StyleValueOrigin::Initial),
            origin: Some(provenance.origin()),
            fallback: provenance.is_fallback(),
            token_source: !provenance.token_chain().is_empty(),
            selected_declaration_index: None,
            program_source: None,
        }
    }

    /// Return the winning cascade layer.
    #[must_use]
    pub const fn layer(self) -> StyleCascadeLayer {
        self.layer
    }

    /// Return the one-based declaration order, or zero for an implicit value.
    #[must_use]
    pub const fn order(self) -> u16 {
        self.order
    }

    /// Return whether the value came from a catalog default.
    #[must_use]
    pub const fn is_default(self) -> bool {
        self.default_value
    }

    /// Return theme-resolution origin, when available.
    #[must_use]
    pub const fn origin(self) -> Option<StyleValueOrigin> {
        self.origin
    }

    /// Return the stable theme-origin code, when theme provenance exists.
    #[must_use]
    pub const fn origin_code(self) -> Option<&'static str> {
        match self.origin {
            Some(StyleValueOrigin::Local) => Some("local"),
            Some(StyleValueOrigin::Parameter) => Some("parameter"),
            Some(StyleValueOrigin::ThemeToken) => Some("theme-token"),
            Some(StyleValueOrigin::Inherited) => Some("inherited"),
            Some(StyleValueOrigin::Initial) => Some("initial"),
            None => None,
        }
    }

    /// Return whether theme resolution selected a fallback.
    #[must_use]
    pub const fn is_fallback(self) -> bool {
        self.fallback
    }

    /// Return whether a theme token or utility token supplied the value.
    #[must_use]
    pub const fn has_token_source(self) -> bool {
        self.token_source
    }

    /// Return the declaration accepted by the primary local-source map.
    ///
    /// This is available only when the style program was compiled with
    /// inspection capture enabled. It remains distinct from resolver fallback.
    #[must_use]
    pub const fn selected_declaration_index(self) -> Option<usize> {
        self.selected_declaration_index
    }

    /// Return non-map producer evidence, when captured.
    ///
    /// `UnsupportedContextualLength` identifies a candidate not consumed by
    /// retained lowering; the scalar-map evidence remains available separately.
    #[must_use]
    pub const fn program_source(self) -> Option<StyleProgramSourceInspection> {
        self.program_source
    }
}

/// Catalog lowering evidence retained beside one resolved property.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleDegradationInspection {
    pub(super) category: crate::StyleFallbackCategory,
    pub(super) rich: StylePaintRichOutcome,
    pub(super) cell: StylePaintCellOutcome,
    pub(super) capability: StyleCapabilityRequirement,
    pub(super) reason_code: &'static str,
    pub(super) reason_text: &'static str,
}

impl StyleDegradationInspection {
    pub(super) fn from_entry(entry: &StyleCatalogEntry) -> Self {
        let degradation = entry.paint_degradation();
        Self {
            category: entry.degradation(),
            rich: degradation.rich(),
            cell: degradation.cell(),
            capability: degradation.capability(),
            reason_code: degradation.reason_code(),
            reason_text: degradation.reason_text(),
        }
    }

    /// Return the lower-tier category.
    #[must_use]
    pub const fn category(self) -> crate::StyleFallbackCategory {
        self.category
    }

    /// Return the stable lower-tier category code.
    #[must_use]
    pub const fn category_code(self) -> &'static str {
        self.category.as_str()
    }

    /// Return the strongest executable rich outcome.
    #[must_use]
    pub const fn rich(self) -> StylePaintRichOutcome {
        self.rich
    }

    /// Return the stable rich-outcome code.
    #[must_use]
    pub const fn rich_code(self) -> &'static str {
        self.rich.as_str()
    }

    /// Return the safe cell outcome.
    #[must_use]
    pub const fn cell(self) -> StylePaintCellOutcome {
        self.cell
    }

    /// Return the stable cell-outcome code.
    #[must_use]
    pub const fn cell_code(self) -> &'static str {
        self.cell.as_str()
    }

    /// Return the required capability predicate.
    #[must_use]
    pub const fn capability(self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Return the stable capability code.
    #[must_use]
    pub const fn capability_code(self) -> &'static str {
        self.capability.as_str()
    }

    /// Return the stable degradation reason code.
    #[must_use]
    pub const fn reason_code(self) -> &'static str {
        self.reason_code
    }

    /// Return the bounded human-readable reason text.
    #[must_use]
    pub const fn reason_text(self) -> &'static str {
        self.reason_text
    }
}

/// One property winner in a resolved-style inspection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StylePropertyInspection {
    pub(super) property: StylePropertyId,
    pub(super) name: String,
    pub(super) family: crate::StylePropertyFamily,
    pub(super) value: StyleValueInspection,
    pub(super) winner: StyleWinnerInspection,
    pub(super) degradation: StyleDegradationInspection,
}

impl StylePropertyInspection {
    /// Return the stable property identifier.
    #[must_use]
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the canonical property name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return the owning catalog family.
    #[must_use]
    pub const fn family(&self) -> crate::StylePropertyFamily {
        self.family
    }

    /// Return the redacted value summary.
    #[must_use]
    pub const fn value(&self) -> StyleValueInspection {
        self.value
    }

    /// Return the winner evidence.
    #[must_use]
    pub const fn winner(&self) -> StyleWinnerInspection {
        self.winner
    }

    /// Return lowering/degradation evidence.
    #[must_use]
    pub const fn degradation(&self) -> StyleDegradationInspection {
        self.degradation
    }
}

/// One bounded canonical style diagnostic.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleInspectionDiagnostic {
    pub(super) code: StyleThemeDiagnosticCode,
    pub(super) property: Option<StylePropertyId>,
}

impl StyleInspectionDiagnostic {
    pub(super) fn new(code: StyleThemeDiagnosticCode, property: Option<StylePropertyId>) -> Self {
        Self { code, property }
    }

    /// Return the stable diagnostic code.
    #[must_use]
    pub const fn code(self) -> StyleThemeDiagnosticCode {
        self.code
    }

    /// Return the affected property, when one exists.
    #[must_use]
    pub const fn property(self) -> Option<StylePropertyId> {
        self.property
    }
}

/// Complete bounded projection of a resolved style.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResolvedStyleInspection {
    pub(super) revision: Revision,
    pub(super) catalog_revision: Revision,
    pub(super) registry_revision: Revision,
    pub(super) properties: Vec<StylePropertyInspection>,
    pub(super) diagnostics: Vec<StyleInspectionDiagnostic>,
    pub(super) truncated: bool,
}

/// Compatibility spelling for a resolved-style inspection snapshot.
pub type StyleInspectionSnapshot = ResolvedStyleInspection;

impl ResolvedStyleInspection {
    /// Return this projection's immutable revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the catalog revision used by the source style.
    #[must_use]
    pub const fn catalog_revision(&self) -> Revision {
        self.catalog_revision
    }

    /// Return the registry revision used by the source style.
    #[must_use]
    pub const fn registry_revision(&self) -> Revision {
        self.registry_revision
    }

    /// Return properties in ascending canonical identifier order.
    #[must_use]
    pub fn properties(&self) -> &[StylePropertyInspection] {
        &self.properties
    }

    /// Return bounded theme diagnostics without raw token paths or messages.
    #[must_use]
    pub fn diagnostics(&self) -> &[StyleInspectionDiagnostic] {
        &self.diagnostics
    }

    /// Return whether any source collection was bounded during projection.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }

    /// Look up one projected property.
    #[must_use]
    pub fn property(&self, property: StylePropertyId) -> Option<&StylePropertyInspection> {
        self.properties.iter().find(|item| item.property == property)
    }

    /// Return the dynamic heap allocation owned by this projection.
    ///
    /// The sum covers the actual capacity of the property and diagnostic
    /// vectors times their element sizes plus each owned property-name
    /// `String` capacity. It excludes the inline `Self` header (already
    /// counted by an enclosing record), borrowed static bytes, and allocator
    /// overhead, and it never allocates or mutates. Every step is checked, so
    /// `None` means the footprint is not representable.
    #[must_use]
    pub fn checked_heap_bytes(&self) -> Option<usize> {
        let mut total = storage::vec_bytes::<StylePropertyInspection>(self.properties.capacity())?;
        total = storage::add(
            total,
            storage::vec_bytes::<StyleInspectionDiagnostic>(self.diagnostics.capacity())?,
        )?;
        for property in &self.properties {
            total = storage::add(total, property.name.capacity())?;
        }
        Some(total)
    }
}

/// Compact source kind for a variant projection.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleVariantInspectionSource {
    /// A capability, route, or motion environment prefix.
    Environment,
    /// A local interaction or data-state token.
    Local,
    /// A viewport/container responsive variant.
    Responsive,
    /// An ancestor/group or sibling/peer relationship variant.
    Relationship,
}

impl StyleVariantInspectionSource {
    /// Return the stable source spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Environment => "environment",
            Self::Local => "local",
            Self::Responsive => "responsive",
            Self::Relationship => "relationship",
        }
    }
}

/// One active/inactive predicate decision with no raw token value.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleVariantInspection {
    pub(super) source: StyleVariantInspectionSource,
    pub(super) ordinal: usize,
    pub(super) variant_id: Option<u64>,
    pub(super) code: &'static str,
    pub(super) active: bool,
    pub(super) dependency: StyleCatalogDependency,
    pub(super) generation: StyleContextGeneration,
    pub(super) capability: StyleCapabilityRequirement,
    pub(super) reason_code: Option<&'static str>,
    pub(super) predicate_count: usize,
}

impl StyleVariantInspection {
    #[expect(
        clippy::too_many_arguments,
        reason = "The compact inspection record is initialized in one bounded constructor."
    )]
    pub(super) fn new(
        source: StyleVariantInspectionSource,
        ordinal: usize,
        variant_id: Option<u64>,
        code: &'static str,
        active: bool,
        dependency: StyleCatalogDependency,
        generation: StyleContextGeneration,
        capability: StyleCapabilityRequirement,
        reason_code: Option<&'static str>,
        predicate_count: usize,
    ) -> Self {
        Self {
            source,
            ordinal,
            variant_id,
            code,
            active,
            dependency,
            generation,
            capability,
            reason_code,
            predicate_count,
        }
    }

    /// Return the variant source family.
    #[must_use]
    pub const fn source(self) -> StyleVariantInspectionSource {
        self.source
    }

    /// Return the source-order ordinal supplied to the inspector.
    #[must_use]
    pub const fn ordinal(self) -> usize {
        self.ordinal
    }

    /// Return a stable variant identity when the source owns one.
    #[must_use]
    pub const fn variant_id(self) -> Option<u64> {
        self.variant_id
    }

    /// Return the canonical code; arbitrary raw token text is never returned.
    #[must_use]
    pub const fn code(self) -> &'static str {
        self.code
    }

    /// Return whether every predicate for this item was active.
    #[must_use]
    pub const fn is_active(self) -> bool {
        self.active
    }

    /// Return the runtime dependency family.
    #[must_use]
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation scope.
    #[must_use]
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return the required capability predicate.
    #[must_use]
    pub const fn capability(self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Return the inactive reason code, when one is available.
    #[must_use]
    pub const fn reason_code(self) -> Option<&'static str> {
        self.reason_code
    }

    /// Return how many predicates were evaluated for this item.
    #[must_use]
    pub const fn predicate_count(self) -> usize {
        self.predicate_count
    }
}

/// Bounded variant decision projection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VariantInspectionSnapshot {
    pub(super) revision: Revision,
    pub(super) source: StyleVariantInspectionSource,
    pub(super) variants: Vec<StyleVariantInspection>,
    pub(super) truncated: bool,
}

/// Compatibility spelling for variant inspection snapshots.
pub type StyleVariantInspectionSnapshot = VariantInspectionSnapshot;

impl VariantInspectionSnapshot {
    /// Return this projection's immutable revision.
    #[must_use]
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the source family represented by this projection.
    #[must_use]
    pub const fn source(&self) -> StyleVariantInspectionSource {
        self.source
    }

    /// Return decisions in deterministic source order.
    #[must_use]
    pub fn variants(&self) -> &[StyleVariantInspection] {
        &self.variants
    }

    /// Return whether input decisions exceeded the hard bound.
    #[must_use]
    pub const fn truncated(&self) -> bool {
        self.truncated
    }

    /// Return the dynamic heap this projection owns, with the checked rules
    /// of `ResolvedStyleInspection::checked_heap_bytes`.
    #[must_use]
    pub fn checked_heap_bytes(&self) -> Option<usize> {
        storage::vec_bytes::<StyleVariantInspection>(self.variants.capacity())
    }
}

#[cfg(test)]
mod storage_tests;
