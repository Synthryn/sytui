use super::{
    Revision, StyleCapabilityRequirement, StyleCascadeLayer, StyleCascadeProvenance,
    StyleCatalogDependency, StyleCatalogEntry, StyleContextGeneration, StylePaintCellOutcome,
    StylePaintRichOutcome, StylePropertyId, StyleThemeDiagnosticCode, StyleValueKind,
    StyleValueOrigin, StyleValueProvenance, fmt,
};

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
pub const MAX_STYLE_INSPECTION_DIAGNOSTICS: usize = crate::MAX_STYLE_BUNDLE_DIAGNOSTICS;

/// Stable classification for an inspection projection failure.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleInspectionErrorKind {
    /// The source projection is inconsistent or failed validation.
    InvalidInput,
    /// The projection could not retain a bounded result.
    LimitExceeded,
}

impl StyleInspectionErrorKind {
    /// Return the stable machine-readable classification.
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
    pub const fn kind(&self) -> StyleInspectionErrorKind {
        self.kind
    }

    /// Return the bounded failure message.
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for StyleInspectionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for StyleInspectionError {}

/// Bounded summary of a typed style length.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleLengthInspection {
    /// An automatic layout length.
    Auto,
    /// A fixed cell length with its scalar value.
    Fixed(u32),
    /// A percentage with its bounded basis-point scalar.
    Percent(u32),
    /// A flex length with grow and shrink scalars.
    Flex { grow: u32, shrink: u32 },
    /// A logical-pixel length with its scalar value.
    PixelLogical(u32),
    /// A viewport-relative length; the axis and basis are retained.
    Viewport { axis: crate::StyleUnitAxis, basis_points: u32 },
    /// A container-relative length; the axis and basis are retained.
    Container { axis: crate::StyleUnitAxis, basis_points: u32 },
    /// A bounded min/max expression, without recursively exposing its values.
    MinMax,
}

impl StyleLengthInspection {
    /// Return the stable length-kind code.
    pub const fn kind(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Fixed(_) => "fixed",
            Self::Percent(_) => "percent",
            Self::Flex { .. } => "flex",
            Self::PixelLogical(_) => "pixel-logical",
            Self::Viewport { .. } => "viewport",
            Self::Container { .. } => "container",
            Self::MinMax => "minmax",
        }
    }
}

/// Redacted scalar summary of one static or typed style value.
///
/// Text, enum spellings, semantic token names, and opaque bytes are never
/// retained.  Numeric values remain available as bounded scalar evidence.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleValueInspection {
    /// Boolean scalar.
    Boolean(bool),
    /// Signed integer scalar.
    Integer(i64),
    /// Fixed-point scalar and scale.
    FixedPoint { raw: i64, scale: u8 },
    /// Fraction scalar.
    Fraction { numerator: i64, denominator: u64 },
    /// Typed length summary.
    Length(StyleLengthInspection),
    /// Color summary retaining alpha only.
    Color { alpha: u8 },
    /// Semantic color summary; token names are intentionally absent.
    SemanticColor { token: bool },
    /// Gradient summary; zero stops represents explicit absence.
    Gradient { stops: usize },
    /// Shadow presence; colors and geometry are omitted.
    Shadow { present: bool },
    /// Text summary retaining only its UTF-8 byte length.
    Text { bytes: usize },
    /// Opaque-byte summary retaining only its byte length.
    Bytes { bytes: usize },
    /// Enum summary; the member spelling is intentionally absent.
    Enum,
    /// A late-bound runtime slot with no value payload.
    Slot { property: StylePropertyId, index: usize, kind: StyleValueKind },
}

impl StyleValueInspection {
    /// Return the canonical value kind.
    pub const fn kind(self) -> StyleValueKind {
        match self {
            Self::Boolean(_) => StyleValueKind::Boolean,
            Self::Integer(_) => StyleValueKind::Integer,
            Self::FixedPoint { .. } => StyleValueKind::FixedPoint,
            Self::Fraction { .. } => StyleValueKind::Fraction,
            Self::Length(_) => StyleValueKind::Length,
            Self::Color { .. } => StyleValueKind::Color,
            Self::SemanticColor { .. } => StyleValueKind::SemanticColor,
            Self::Gradient { .. } => StyleValueKind::Gradient,
            Self::Shadow { .. } => StyleValueKind::Shadow,
            Self::Text { .. } => StyleValueKind::Text,
            Self::Bytes { .. } => StyleValueKind::Bytes,
            Self::Enum => StyleValueKind::Enum,
            Self::Slot { kind, .. } => kind,
        }
    }

    /// Return the stable value-kind code.
    pub const fn kind_code(self) -> &'static str {
        self.kind().as_str()
    }

    /// Return whether this summary intentionally omits a source value.
    pub const fn is_redacted(self) -> bool {
        matches!(
            self,
            Self::SemanticColor { token: true }
                | Self::Gradient { .. }
                | Self::Shadow { .. }
                | Self::Text { .. }
                | Self::Bytes { .. }
                | Self::Enum
        )
    }
}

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
    pub const fn kind(self) -> StyleProgramSourceKind {
        self.kind
    }

    /// Return the zero-based source-ordered declaration index.
    ///
    /// The index is bounded by [`crate::MAX_STYLE_PROGRAM_DECLARATIONS`].
    pub const fn declaration_index(self) -> usize {
        self.declaration_index
    }

    /// Return the separate bounded value summary for a supported contextual
    /// length. The scalar-map value remains on `StylePropertyInspection`.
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
    pub const fn layer(self) -> StyleCascadeLayer {
        self.layer
    }

    /// Return the one-based declaration order, or zero for an implicit value.
    pub const fn order(self) -> u16 {
        self.order
    }

    /// Return whether the value came from a catalog default.
    pub const fn is_default(self) -> bool {
        self.default_value
    }

    /// Return theme-resolution origin, when available.
    pub const fn origin(self) -> Option<StyleValueOrigin> {
        self.origin
    }

    /// Return the stable theme-origin code, when theme provenance exists.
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
    pub const fn is_fallback(self) -> bool {
        self.fallback
    }

    /// Return whether a theme token or utility token supplied the value.
    pub const fn has_token_source(self) -> bool {
        self.token_source
    }

    /// Return the declaration accepted by the primary local-source map.
    ///
    /// This is available only when the style program was compiled with
    /// inspection capture enabled. It remains distinct from resolver fallback.
    pub const fn selected_declaration_index(self) -> Option<usize> {
        self.selected_declaration_index
    }

    /// Return non-map producer evidence, when captured.
    ///
    /// `UnsupportedContextualLength` identifies a candidate not consumed by
    /// retained lowering; the scalar-map evidence remains available separately.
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
    pub const fn category(self) -> crate::StyleFallbackCategory {
        self.category
    }

    /// Return the stable lower-tier category code.
    pub const fn category_code(self) -> &'static str {
        self.category.as_str()
    }

    /// Return the strongest executable rich outcome.
    pub const fn rich(self) -> StylePaintRichOutcome {
        self.rich
    }

    /// Return the stable rich-outcome code.
    pub const fn rich_code(self) -> &'static str {
        self.rich.as_str()
    }

    /// Return the safe cell outcome.
    pub const fn cell(self) -> StylePaintCellOutcome {
        self.cell
    }

    /// Return the stable cell-outcome code.
    pub const fn cell_code(self) -> &'static str {
        self.cell.as_str()
    }

    /// Return the required capability predicate.
    pub const fn capability(self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Return the stable capability code.
    pub const fn capability_code(self) -> &'static str {
        self.capability.as_str()
    }

    /// Return the stable degradation reason code.
    pub const fn reason_code(self) -> &'static str {
        self.reason_code
    }

    /// Return the bounded human-readable reason text.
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
    pub const fn property(&self) -> StylePropertyId {
        self.property
    }

    /// Return the canonical property name.
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Return the owning catalog family.
    pub const fn family(&self) -> crate::StylePropertyFamily {
        self.family
    }

    /// Return the redacted value summary.
    pub const fn value(&self) -> StyleValueInspection {
        self.value
    }

    /// Return the winner evidence.
    pub const fn winner(&self) -> StyleWinnerInspection {
        self.winner
    }

    /// Return lowering/degradation evidence.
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
    pub const fn code(self) -> StyleThemeDiagnosticCode {
        self.code
    }

    /// Return the affected property, when one exists.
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
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the catalog revision used by the source style.
    pub const fn catalog_revision(&self) -> Revision {
        self.catalog_revision
    }

    /// Return the registry revision used by the source style.
    pub const fn registry_revision(&self) -> Revision {
        self.registry_revision
    }

    /// Return properties in ascending canonical identifier order.
    pub fn properties(&self) -> &[StylePropertyInspection] {
        &self.properties
    }

    /// Return bounded theme diagnostics without raw token paths or messages.
    pub fn diagnostics(&self) -> &[StyleInspectionDiagnostic] {
        &self.diagnostics
    }

    /// Return whether any source collection was bounded during projection.
    pub const fn truncated(&self) -> bool {
        self.truncated
    }

    /// Look up one projected property.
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

/// Checked arithmetic shared by every owned-allocation sizing method.
pub(super) mod storage {
    /// Bytes owned by one `Vec` allocation with `capacity` elements of `T`.
    pub(in crate::inspection) const fn vec_bytes<T>(capacity: usize) -> Option<usize> {
        capacity.checked_mul(core::mem::size_of::<T>())
    }

    /// Checked addition of two allocation sizes.
    pub(in crate::inspection) const fn add(left: usize, right: usize) -> Option<usize> {
        left.checked_add(right)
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
    pub const fn source(self) -> StyleVariantInspectionSource {
        self.source
    }

    /// Return the source-order ordinal supplied to the inspector.
    pub const fn ordinal(self) -> usize {
        self.ordinal
    }

    /// Return a stable variant identity when the source owns one.
    pub const fn variant_id(self) -> Option<u64> {
        self.variant_id
    }

    /// Return the canonical code; arbitrary raw token text is never returned.
    pub const fn code(self) -> &'static str {
        self.code
    }

    /// Return whether every predicate for this item was active.
    pub const fn is_active(self) -> bool {
        self.active
    }

    /// Return the runtime dependency family.
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation scope.
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return the required capability predicate.
    pub const fn capability(self) -> StyleCapabilityRequirement {
        self.capability
    }

    /// Return the inactive reason code, when one is available.
    pub const fn reason_code(self) -> Option<&'static str> {
        self.reason_code
    }

    /// Return how many predicates were evaluated for this item.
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
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return the source family represented by this projection.
    pub const fn source(&self) -> StyleVariantInspectionSource {
        self.source
    }

    /// Return decisions in deterministic source order.
    pub fn variants(&self) -> &[StyleVariantInspection] {
        &self.variants
    }

    /// Return whether input decisions exceeded the hard bound.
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
mod storage_tests {
    use super::*;

    fn catalog() -> &'static crate::StyleCatalog {
        crate::canonical_style_catalog().expect("canonical catalog")
    }

    fn sample() -> ResolvedStyleInspection {
        let catalog = catalog();
        let compilation =
            crate::compile_style_source(catalog, "bg-red-500 p-2 w-4").expect("style source");
        let program = crate::compile_style_program_with_inspection(
            catalog,
            &crate::StyleTheme::tailwind_palette(),
            &compilation,
        )
        .expect("program");
        crate::inspect_style_program(catalog, &program).expect("inspection")
    }

    #[test]
    fn empty_projection_owns_no_heap() {
        let inspection = ResolvedStyleInspection {
            revision: CURRENT_STYLE_INSPECTION_REVISION,
            catalog_revision: CURRENT_STYLE_INSPECTION_REVISION,
            registry_revision: CURRENT_STYLE_INSPECTION_REVISION,
            properties: Vec::new(),
            diagnostics: Vec::new(),
            truncated: false,
        };
        assert_eq!(inspection.checked_heap_bytes(), Some(0));
    }

    #[test]
    fn spare_capacity_counts_actual_allocation_not_length() {
        let mut inspection = sample();
        let property_size = core::mem::size_of::<StylePropertyInspection>();
        let diagnostic_size = core::mem::size_of::<StyleInspectionDiagnostic>();
        inspection.properties.shrink_to_fit();
        inspection.diagnostics.shrink_to_fit();
        let names = inspection.properties.iter().map(|item| item.name.capacity()).sum::<usize>();
        let expected = |inspection: &ResolvedStyleInspection| {
            inspection.properties.capacity() * property_size
                + inspection.diagnostics.capacity() * diagnostic_size
                + names
        };
        assert_eq!(inspection.checked_heap_bytes(), Some(expected(&inspection)));
        let length = inspection.properties.len();
        inspection.properties.reserve_exact(7);
        inspection.diagnostics.reserve_exact(5);
        assert!(inspection.properties.capacity() >= length + 7);
        assert_eq!(inspection.properties.len(), length);
        assert_eq!(inspection.checked_heap_bytes(), Some(expected(&inspection)));
    }

    #[test]
    fn owned_names_with_excess_string_capacity_are_counted() {
        let mut inspection = sample();
        assert!(!inspection.properties.is_empty());
        let before = inspection.checked_heap_bytes().expect("before");
        let name = &mut inspection.properties[0].name;
        let old = name.capacity();
        name.reserve_exact(64);
        let extra = name.capacity() - old;
        assert!(extra >= 64);
        assert_eq!(inspection.checked_heap_bytes(), Some(before + extra));
    }

    #[test]
    fn overflow_is_refused_by_the_shared_helpers_without_allocating() {
        assert_eq!(storage::vec_bytes::<StylePropertyInspection>(usize::MAX), None);
        assert_eq!(storage::vec_bytes::<StylePropertyInspection>(0), Some(0));
        assert_eq!(storage::add(usize::MAX, 1), None);
        assert_eq!(storage::add(3, 4), Some(7));
    }
}
