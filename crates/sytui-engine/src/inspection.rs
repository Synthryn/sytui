//! Bounded, redacted inspection projections for style and paint decisions.
//!
//! Inspection is deliberately a projection rather than a debug dump.  It
//! retains stable identities, decision codes, and small scalar summaries while
//! omitting source tokens, theme values, paint payloads, resource bytes, and
//! terminal protocol data.  Every collection is hard bounded so this API is
//! safe to leave available in production builds.

use std::{collections::BTreeMap, fmt};

use sytui_protocol::Revision;

use crate::{
    CompiledStyleValue, ComputedStyle, CrossPlaneDamage, CrossPlaneDamagePlan, GraphicsFramePlan,
    LayoutLength, PaintIR, PaintNode, PaintNodeKind, PaintOrder, PaintRect, PaintResourceKind,
    PaintResourceRef, RasterPromotionFallback, RasterPromotionPlan, RendererBackendKind,
    RendererBackendPlan, RendererFallbackReason, RendererNodeOutcome, StyleCapabilityRequirement,
    StyleCascadeLayer, StyleCascadeProvenance, StyleCatalog, StyleCatalogDependency,
    StyleCatalogEntry, StyleContextGeneration, StyleEnvironment, StyleLocalVariantResult,
    StylePaintCellOutcome, StylePaintRichOutcome, StylePropertyId, StyleRelationshipEvaluation,
    StyleRelationshipProgram, StyleThemeDiagnosticCode, StyleValue, StyleValueKind,
    StyleValueOrigin, StyleValueProvenance, StyleVariantReasonCode, ThemeComputedStyle,
    TypedComputedStyle,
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
    kind: StyleInspectionErrorKind,
    message: String,
}

impl StyleInspectionError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: StyleInspectionErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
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
                | Self::Text { .. }
                | Self::Bytes { .. }
                | Self::Enum
        )
    }
}

/// Compact source winner evidence for one resolved property.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleWinnerInspection {
    layer: StyleCascadeLayer,
    order: u16,
    default_value: bool,
    origin: Option<StyleValueOrigin>,
    fallback: bool,
    token_source: bool,
}

impl StyleWinnerInspection {
    fn from_cascade(provenance: StyleCascadeProvenance) -> Self {
        Self {
            layer: provenance.layer(),
            order: provenance.order(),
            default_value: provenance.is_default(),
            origin: None,
            fallback: false,
            token_source: false,
        }
    }

    fn from_theme(provenance: Option<&StyleValueProvenance>) -> Self {
        let Some(provenance) = provenance else {
            return Self {
                layer: StyleCascadeLayer::Defaults,
                order: 0,
                default_value: true,
                origin: None,
                fallback: false,
                token_source: false,
            };
        };
        Self {
            layer: StyleCascadeLayer::Defaults,
            order: 0,
            default_value: matches!(provenance.origin(), StyleValueOrigin::Initial),
            origin: Some(provenance.origin()),
            fallback: provenance.is_fallback(),
            token_source: !provenance.token_chain().is_empty(),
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
}

/// Catalog lowering evidence retained beside one resolved property.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleDegradationInspection {
    category: crate::StyleFallbackCategory,
    rich: StylePaintRichOutcome,
    cell: StylePaintCellOutcome,
    capability: StyleCapabilityRequirement,
    reason_code: &'static str,
    reason_text: &'static str,
}

impl StyleDegradationInspection {
    fn from_entry(entry: &StyleCatalogEntry) -> Self {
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
    property: StylePropertyId,
    name: String,
    family: crate::StylePropertyFamily,
    value: StyleValueInspection,
    winner: StyleWinnerInspection,
    degradation: StyleDegradationInspection,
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
    code: StyleThemeDiagnosticCode,
    property: Option<StylePropertyId>,
}

impl StyleInspectionDiagnostic {
    fn new(code: StyleThemeDiagnosticCode, property: Option<StylePropertyId>) -> Self {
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
    revision: Revision,
    catalog_revision: Revision,
    registry_revision: Revision,
    properties: Vec<StylePropertyInspection>,
    diagnostics: Vec<StyleInspectionDiagnostic>,
    truncated: bool,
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
}

impl StyleVariantInspection {
    #[expect(
        clippy::too_many_arguments,
        reason = "The compact inspection record is initialized in one bounded constructor."
    )]
    fn new(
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
    revision: Revision,
    source: StyleVariantInspectionSource,
    variants: Vec<StyleVariantInspection>,
    truncated: bool,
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
}

/// Redacted resource identity retained by a `PaintIR` node projection.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct PaintResourceInspection {
    kind: PaintResourceKind,
    id: u64,
    generation: u64,
}

impl PaintResourceInspection {
    fn from_ref(resource: PaintResourceRef) -> Self {
        Self { kind: resource.kind(), id: resource.get(), generation: resource.generation() }
    }

    /// Return the resource kind.
    pub const fn kind(self) -> PaintResourceKind {
        self.kind
    }

    /// Return the stable resource-kind code.
    pub const fn kind_code(self) -> &'static str {
        paint_resource_kind_code(self.kind)
    }

    /// Return the stable resource identity.
    pub const fn id(self) -> u64 {
        self.id
    }

    /// Return the resource generation.
    pub const fn generation(self) -> u64 {
        self.generation
    }
}

/// Semantic source category for a native or promoted text anchor.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum PaintTextSourceCategory {
    /// No source metadata was attached.
    Missing,
    /// Display metadata exists but semantic text is empty.
    DisplayOnly,
    /// Semantic source metadata exists.
    Semantic,
}

impl PaintTextSourceCategory {
    /// Return the stable source category code.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Missing => "missing",
            Self::DisplayOnly => "display-only",
            Self::Semantic => "semantic",
        }
    }
}

/// One bounded raster-promotion decision for native text.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintPromotionInspection {
    source_order: usize,
    context: Option<usize>,
    bounds: PaintRect,
    policy: crate::NativeTextPolicy,
    reasons: Vec<&'static str>,
    source: PaintTextSourceCategory,
}

impl PaintPromotionInspection {
    /// Return the canonical `PaintIR` source order.
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return the promoted stacking-context identity, when selected.
    pub const fn context(&self) -> Option<usize> {
        self.context
    }

    /// Return text bounds without text payload.
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the native-versus-raster policy.
    pub const fn policy(&self) -> crate::NativeTextPolicy {
        self.policy
    }

    /// Return stable promotion reason codes.
    pub fn reasons(&self) -> &[&'static str] {
        &self.reasons
    }

    /// Return the semantic source category.
    pub const fn source(&self) -> PaintTextSourceCategory {
        self.source
    }
}

/// One text candidate retained on a cell fallback path.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintPromotionFallbackInspection {
    source_order: usize,
    context: usize,
    reason: crate::RasterPromotionFallbackReason,
    source: PaintTextSourceCategory,
}

impl PaintPromotionFallbackInspection {
    /// Return the canonical `PaintIR` source order.
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return the target context identity.
    pub const fn context(self) -> usize {
        self.context
    }

    /// Return the stable fallback reason.
    pub const fn reason(self) -> crate::RasterPromotionFallbackReason {
        self.reason
    }

    /// Return the stable fallback reason code.
    pub const fn reason_code(self) -> &'static str {
        self.reason.code()
    }

    /// Return the semantic source category.
    pub const fn source(self) -> PaintTextSourceCategory {
        self.source
    }
}

/// One `PaintIR` node's bounded geometry and lowering evidence.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintNodeInspection {
    source_order: usize,
    depth: usize,
    kind: PaintNodeKind,
    bounds: PaintRect,
    resource: Option<PaintResourceInspection>,
    text_source: Option<PaintTextSourceCategory>,
    promotion_reasons: Vec<&'static str>,
    stacking: crate::StackingMetadata,
}

impl PaintNodeInspection {
    /// Return canonical preorder source order.
    pub const fn source_order(&self) -> usize {
        self.source_order
    }

    /// Return structural depth.
    pub const fn depth(&self) -> usize {
        self.depth
    }

    /// Return source node kind.
    pub const fn kind(&self) -> PaintNodeKind {
        self.kind
    }

    /// Return the stable node-kind code.
    pub const fn kind_code(&self) -> &'static str {
        paint_node_kind_code(self.kind)
    }

    /// Return unchanged source bounds.
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return redacted resource identity, when one is referenced.
    pub const fn resource(&self) -> Option<PaintResourceInspection> {
        self.resource
    }

    /// Return semantic source category for text nodes.
    pub const fn text_source(&self) -> Option<PaintTextSourceCategory> {
        self.text_source
    }

    /// Return promotion reason codes for a text node.
    pub fn promotion_reasons(&self) -> &[&'static str] {
        &self.promotion_reasons
    }

    /// Return source stacking metadata.
    pub const fn stacking(&self) -> crate::StackingMetadata {
        self.stacking
    }
}

/// One `PaintIR` stacking context with payload-free ordering metadata.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PaintContextInspection {
    id: usize,
    parent: Option<usize>,
    kind: crate::PaintStackingContextKind,
    depth: usize,
    z_index: i32,
    order: u64,
    source_order: usize,
    opacity: u8,
    isolated: bool,
    requires_group: bool,
    item_count: usize,
}

impl PaintContextInspection {
    /// Return context identity.
    pub const fn id(self) -> usize {
        self.id
    }

    /// Return parent context identity.
    pub const fn parent(self) -> Option<usize> {
        self.parent
    }

    /// Return structural context kind.
    pub const fn kind(self) -> crate::PaintStackingContextKind {
        self.kind
    }

    /// Return the stable context-kind code.
    pub const fn kind_code(self) -> &'static str {
        paint_context_kind_code(self.kind)
    }

    /// Return structural depth.
    pub const fn depth(self) -> usize {
        self.depth
    }

    /// Return signed z-index.
    pub const fn z_index(self) -> i32 {
        self.z_index
    }

    /// Return explicit source-order hint.
    pub const fn order(self) -> u64 {
        self.order
    }

    /// Return generated context source order.
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return local opacity scalar.
    pub const fn opacity(self) -> u8 {
        self.opacity
    }

    /// Return whether the context is isolated.
    pub const fn is_isolated(self) -> bool {
        self.isolated
    }

    /// Return whether the context must remain grouped.
    pub const fn requires_group(self) -> bool {
        self.requires_group
    }

    /// Return direct item count.
    pub const fn item_count(self) -> usize {
        self.item_count
    }
}

/// A bounded projection of one `PaintIR` and its promotion analysis.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PaintInspectionSnapshot {
    revision: Revision,
    nodes: Vec<PaintNodeInspection>,
    contexts: Vec<PaintContextInspection>,
    promotions: Vec<PaintPromotionInspection>,
    promotion_fallbacks: Vec<PaintPromotionFallbackInspection>,
    effective_bounds: Option<PaintRect>,
    node_count: usize,
    resource_count: usize,
    truncated: bool,
    graphics: Option<GraphicsInspectionSnapshot>,
    backend: Option<RendererInspectionSnapshot>,
}

/// Compatibility spelling for `PaintIR` inspection snapshots.
pub type PaintIRInspectionSnapshot = PaintInspectionSnapshot;

impl PaintInspectionSnapshot {
    /// Return this projection's immutable revision.
    pub const fn revision(&self) -> Revision {
        self.revision
    }

    /// Return bounded `PaintIR` nodes in canonical preorder.
    pub fn nodes(&self) -> &[PaintNodeInspection] {
        &self.nodes
    }

    /// Return bounded stacking contexts in analyzer identity order.
    pub fn contexts(&self) -> &[PaintContextInspection] {
        &self.contexts
    }

    /// Return selected raster promotions in source order.
    pub fn promotions(&self) -> &[PaintPromotionInspection] {
        &self.promotions
    }

    /// Return blocked promotion candidates in source order.
    pub fn promotion_fallbacks(&self) -> &[PaintPromotionFallbackInspection] {
        &self.promotion_fallbacks
    }

    /// Return checked effective `PaintIR` bounds.
    pub const fn effective_bounds(&self) -> Option<PaintRect> {
        self.effective_bounds
    }

    /// Return total `PaintIR` node count before projection.
    pub const fn node_count(&self) -> usize {
        self.node_count
    }

    /// Return total distinct resource count before projection.
    pub const fn resource_count(&self) -> usize {
        self.resource_count
    }

    /// Return optional graphics-frame damage and promotion projection.
    pub const fn graphics(&self) -> Option<&GraphicsInspectionSnapshot> {
        self.graphics.as_ref()
    }

    /// Return optional backend lowering projection.
    pub const fn backend(&self) -> Option<&RendererInspectionSnapshot> {
        self.backend.as_ref()
    }

    /// Return whether any source collection was bounded.
    pub const fn truncated(&self) -> bool {
        self.truncated
    }
}

/// One bounded damage category projection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DamageInspection {
    changed: bool,
    noop: bool,
    clears_stale_pixels: bool,
    previous: Option<PaintRect>,
    current: Option<PaintRect>,
    bounds: Option<PaintRect>,
    regions: Vec<PaintRect>,
}

impl DamageInspection {
    fn from_damage(damage: CrossPlaneDamage) -> Self {
        Self {
            changed: !damage.is_noop(),
            noop: damage.is_noop(),
            clears_stale_pixels: damage.clears_stale_pixels(),
            previous: damage.previous(),
            current: damage.current(),
            bounds: damage.bounds(),
            regions: damage.regions().iter().copied().take(MAX_STYLE_INSPECTION_REGIONS).collect(),
        }
    }

    fn from_regions(regions: &[PaintRect]) -> Self {
        Self {
            changed: !regions.is_empty(),
            noop: regions.is_empty(),
            clears_stale_pixels: false,
            previous: None,
            current: None,
            bounds: union_region_bounds(regions),
            regions: regions.iter().copied().take(MAX_STYLE_INSPECTION_REGIONS).collect(),
        }
    }

    /// Return whether this category changed.
    pub const fn changed(&self) -> bool {
        self.changed
    }

    /// Return whether this category is a no-op.
    pub const fn is_noop(&self) -> bool {
        self.noop
    }

    /// Return whether stale old pixels must be cleared.
    pub const fn clears_stale_pixels(&self) -> bool {
        self.clears_stale_pixels
    }

    /// Return previous visible bounds.
    pub const fn previous(&self) -> Option<PaintRect> {
        self.previous
    }

    /// Return current visible bounds.
    pub const fn current(&self) -> Option<PaintRect> {
        self.current
    }

    /// Return the conservative repaint bounds.
    pub const fn bounds(&self) -> Option<PaintRect> {
        self.bounds
    }

    /// Return bounded old/new regions.
    pub fn regions(&self) -> &[PaintRect] {
        &self.regions
    }
}

/// Graphics-frame damage, promotion, and resource-count projection.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The snapshot mirrors independent immutable damage predicates."
)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsInspectionSnapshot {
    revision: u64,
    geometry_bound: bool,
    cell: DamageInspection,
    raster: DamageInspection,
    effect_outset: DamageInspection,
    placement: DamageInspection,
    cleanup: DamageInspection,
    all: DamageInspection,
    resources_changed: bool,
    full_viewport: bool,
    viewport: Option<PaintRect>,
    resource_count: usize,
    surface_count: usize,
    placement_count: usize,
    damage_region_count: usize,
    promotion_count: usize,
    promotion_fallback_count: usize,
    truncated: bool,
}

impl GraphicsInspectionSnapshot {
    /// Return the engine revision that produced this graphics plan.
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return whether the plan has a geometry witness.
    pub const fn geometry_bound(&self) -> bool {
        self.geometry_bound
    }

    /// Return aggregate damage.
    pub const fn all(&self) -> &DamageInspection {
        &self.all
    }

    /// Return cell damage.
    pub const fn cell(&self) -> &DamageInspection {
        &self.cell
    }

    /// Return raster damage.
    pub const fn raster(&self) -> &DamageInspection {
        &self.raster
    }

    /// Return effect-outset damage.
    pub const fn effect_outset(&self) -> &DamageInspection {
        &self.effect_outset
    }

    /// Return placement damage.
    pub const fn placement(&self) -> &DamageInspection {
        &self.placement
    }

    /// Return cleanup damage.
    pub const fn cleanup(&self) -> &DamageInspection {
        &self.cleanup
    }

    /// Return whether immutable resource contents changed.
    pub const fn resources_changed(&self) -> bool {
        self.resources_changed
    }

    /// Return whether an explicit full viewport invalidation was requested.
    pub const fn is_full_viewport(&self) -> bool {
        self.full_viewport
    }

    /// Return the explicit invalidated viewport, when present.
    pub const fn viewport(&self) -> Option<PaintRect> {
        self.viewport
    }

    /// Return retained raster resource count; payload bytes are omitted.
    pub const fn resource_count(&self) -> usize {
        self.resource_count
    }

    /// Return retained surface count.
    pub const fn surface_count(&self) -> usize {
        self.surface_count
    }

    /// Return placement count.
    pub const fn placement_count(&self) -> usize {
        self.placement_count
    }

    /// Return aggregate damage-region count.
    pub const fn damage_region_count(&self) -> usize {
        self.damage_region_count
    }

    /// Return selected promotion-context count.
    pub const fn promotion_count(&self) -> usize {
        self.promotion_count
    }

    /// Return blocked promotion-candidate count.
    pub const fn promotion_fallback_count(&self) -> usize {
        self.promotion_fallback_count
    }

    /// Return whether any damage or collection was bounded.
    pub const fn truncated(&self) -> bool {
        self.truncated
    }
}

/// One backend node result with stable outcome codes and no payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererNodeInspection {
    source_order: usize,
    kind: PaintNodeKind,
    outcome: RendererNodeOutcome,
}

impl RendererNodeInspection {
    /// Return canonical source order.
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return source node kind.
    pub const fn kind(self) -> PaintNodeKind {
        self.kind
    }

    /// Return the stable node-kind code.
    pub const fn kind_code(self) -> &'static str {
        paint_node_kind_code(self.kind)
    }

    /// Return selected lowering outcome.
    pub const fn outcome(self) -> RendererNodeOutcome {
        self.outcome
    }

    /// Return the stable lowering-outcome code.
    pub const fn outcome_code(self) -> &'static str {
        renderer_outcome_code(self.outcome)
    }

    /// Return the stable outcome reason code, when one was recorded.
    pub const fn outcome_reason_code(self) -> Option<&'static str> {
        match self.outcome {
            RendererNodeOutcome::Fallback { reason, .. } => Some(reason.as_str()),
            RendererNodeOutcome::Unsupported { reason } => Some(reason.as_str()),
            RendererNodeOutcome::Cell | RendererNodeOutcome::Graphics => None,
        }
    }
}

/// One backend fallback record with stable scalar metadata.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererFallbackInspection {
    source_order: Option<usize>,
    node_kind: Option<PaintNodeKind>,
    from: RendererBackendKind,
    target: RendererBackendKind,
    reason: RendererFallbackReason,
}

impl RendererFallbackInspection {
    /// Return affected source order, if node-local.
    pub const fn source_order(self) -> Option<usize> {
        self.source_order
    }

    /// Return affected node kind, if node-local.
    pub const fn node_kind(self) -> Option<PaintNodeKind> {
        self.node_kind
    }

    /// Return requested backend.
    pub const fn from(self) -> RendererBackendKind {
        self.from
    }

    /// Return selected backend.
    pub const fn target(self) -> RendererBackendKind {
        self.target
    }

    /// Return stable fallback reason.
    pub const fn reason(self) -> RendererFallbackReason {
        self.reason
    }
}

/// Backend lowering projection for one renderer-neutral plan.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererInspectionSnapshot {
    revision: u64,
    requested: RendererBackendKind,
    selected: RendererBackendKind,
    fallback: bool,
    graphics_cleanup: bool,
    nodes: Vec<RendererNodeInspection>,
    fallbacks: Vec<RendererFallbackInspection>,
    cell_nodes: usize,
    resource_requests: usize,
    graphics_resource_requests: usize,
    placement_commands: usize,
    truncated: bool,
}

impl RendererInspectionSnapshot {
    /// Return graphics-plan revision.
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return originally requested backend.
    pub const fn requested_backend(&self) -> RendererBackendKind {
        self.requested
    }

    /// Return backend selected after capability/fallback decisions.
    pub const fn selected_backend(&self) -> RendererBackendKind {
        self.selected
    }

    /// Return whether backend selection was reduced.
    pub const fn is_fallback(&self) -> bool {
        self.fallback
    }

    /// Return whether stale graphics state must be cleaned up.
    pub const fn requires_graphics_cleanup(&self) -> bool {
        self.graphics_cleanup
    }

    /// Return per-node lowering outcomes.
    pub fn nodes(&self) -> &[RendererNodeInspection] {
        &self.nodes
    }

    /// Return explicit fallback records.
    pub fn fallbacks(&self) -> &[RendererFallbackInspection] {
        &self.fallbacks
    }

    /// Return cell-artifact node count.
    pub const fn cell_nodes(&self) -> usize {
        self.cell_nodes
    }

    /// Return immutable resource-request count.
    pub const fn resource_requests(&self) -> usize {
        self.resource_requests
    }

    /// Return graphics resource-request count.
    pub const fn graphics_resource_requests(&self) -> usize {
        self.graphics_resource_requests
    }

    /// Return placement-command count.
    pub const fn placement_commands(&self) -> usize {
        self.placement_commands
    }

    /// Return whether a backend collection was bounded.
    pub const fn truncated(&self) -> bool {
        self.truncated
    }
}

/// Inspect a canonical cascade result without exposing raw value payloads.
#[must_use]
pub fn inspect_resolved_style(
    catalog: &StyleCatalog,
    style: &ComputedStyle,
) -> ResolvedStyleInspection {
    let mut properties = Vec::new();
    let mut truncated = false;
    for (property, value) in style.values() {
        if properties.len() >= MAX_STYLE_INSPECTION_PROPERTIES {
            truncated = true;
            break;
        }
        let Some(entry) = catalog.get(*property) else {
            truncated = true;
            continue;
        };
        properties.push(property_inspection(
            entry,
            value.value(),
            StyleWinnerInspection::from_cascade(value.provenance()),
        ));
    }
    ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics: Vec::new(),
        truncated,
    }
}

/// Inspect a typed cascade result without exposing token expressions.
#[must_use]
pub fn inspect_typed_style(
    catalog: &StyleCatalog,
    style: &TypedComputedStyle,
) -> ResolvedStyleInspection {
    let mut properties = Vec::new();
    let mut truncated = false;
    for (property, value) in style.values() {
        if properties.len() >= MAX_STYLE_INSPECTION_PROPERTIES {
            truncated = true;
            break;
        }
        let Some(entry) = catalog.get(*property) else {
            truncated = true;
            continue;
        };
        properties.push(property_inspection_typed(
            entry,
            value.value(),
            StyleWinnerInspection {
                token_source: value.token_provenance().is_some(),
                ..StyleWinnerInspection::from_cascade(value.provenance())
            },
        ));
    }
    ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics: Vec::new(),
        truncated,
    }
}

/// Inspect a theme-resolved style, including source origin and fallback state.
#[must_use]
pub fn inspect_theme_style(
    catalog: &StyleCatalog,
    style: &ThemeComputedStyle,
) -> ResolvedStyleInspection {
    let mut properties = Vec::new();
    let mut truncated = false;
    for (property, value) in style.values() {
        if properties.len() >= MAX_STYLE_INSPECTION_PROPERTIES {
            truncated = true;
            break;
        }
        let Some(entry) = catalog.get(*property) else {
            truncated = true;
            continue;
        };
        properties.push(property_inspection(
            entry,
            value,
            StyleWinnerInspection::from_theme(style.provenance(*property)),
        ));
    }
    let mut diagnostics = Vec::new();
    for diagnostic in style.diagnostics().iter().take(MAX_STYLE_INSPECTION_DIAGNOSTICS) {
        diagnostics.push(StyleInspectionDiagnostic::new(diagnostic.code(), diagnostic.property()));
    }
    truncated |= style.diagnostics().len() > diagnostics.len();
    ResolvedStyleInspection {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        catalog_revision: catalog.revision(),
        registry_revision: catalog.registry_revision(),
        properties,
        diagnostics,
        truncated,
    }
}

/// Compatibility spelling for callers that name this projection `inspect_style`.
#[must_use]
pub fn inspect_style(catalog: &StyleCatalog, style: &ComputedStyle) -> ResolvedStyleInspection {
    inspect_resolved_style(catalog, style)
}

/// Resolve and inspect one untyped cascade input.
///
/// # Errors
///
/// Returns an error when the cascade input is rejected by the canonical
/// catalog. The projection itself never copies rejected values.
pub fn inspect_style_cascade(
    catalog: &StyleCatalog,
    input: &crate::StyleCascadeInput,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    let resolved = crate::StyleCascade::new(catalog)
        .resolve(input)
        .map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    Ok(inspect_resolved_style(catalog, &resolved))
}

/// Resolve and inspect one typed cascade input.
///
/// # Errors
///
/// Returns an error when the typed cascade input or its runtime slots is
/// rejected by the canonical catalog. Slot expressions remain redacted.
pub fn inspect_typed_cascade(
    catalog: &StyleCatalog,
    input: &crate::StyleCascadeTypedInput,
) -> Result<ResolvedStyleInspection, StyleInspectionError> {
    let resolved = crate::StyleCascade::new(catalog)
        .resolve_typed(input)
        .map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    Ok(inspect_typed_style(catalog, &resolved))
}

/// Inspect capability, route, and motion variant prefixes in input order.
///
/// Prefix text is used only to select canonical inventory metadata and is not
/// copied into the result. Unknown prefixes become the stable `unknown` code.
#[must_use]
pub fn inspect_environment_variants(
    environment: StyleEnvironment,
    prefixes: &[&str],
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, prefix) in prefixes.iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let decision = environment.evaluate(prefix);
        let contract = crate::STYLE_VARIANT_INVENTORY
            .iter()
            .copied()
            .find(|contract| contract.prefix() == *prefix);
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Environment,
            ordinal,
            contract.map(|_| ordinal as u64),
            contract.map_or("unknown", crate::StyleVariantContract::prefix),
            decision.is_active(),
            decision.dependency(),
            decision.generation(),
            contract.map_or(
                StyleCapabilityRequirement::None,
                crate::StyleVariantContract::required_capability,
            ),
            decision.reason().map(StyleVariantReasonCode::as_str),
            usize::from(contract.is_some()),
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Environment,
        variants,
        truncated,
    }
}

/// Inspect local interaction/data predicates and their activation decisions.
#[must_use]
pub fn inspect_local_variants(
    classes: &crate::ParsedUtilityList,
    result: &StyleLocalVariantResult,
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, token) in classes.iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let active = result.token_is_active(ordinal).unwrap_or(false);
        let codes = token
            .prefixes()
            .iter()
            .map(|prefix| canonical_variant_code(&prefix.unescaped()))
            .collect::<Vec<_>>();
        let code = codes.first().copied().unwrap_or("local");
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Local,
            ordinal,
            Some(ordinal as u64),
            code,
            active,
            if token.prefixes().is_empty() {
                StyleCatalogDependency::None
            } else {
                StyleCatalogDependency::State
            },
            if token.prefixes().is_empty() {
                StyleContextGeneration::Static
            } else {
                StyleContextGeneration::Frame
            },
            StyleCapabilityRequirement::None,
            (!active && !token.prefixes().is_empty()).then_some("predicate-inactive"),
            token.prefixes().len(),
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Local,
        variants,
        truncated,
    }
}

/// Inspect viewport/container responsive variants and active IDs.
#[must_use]
pub fn inspect_responsive_variants(
    program: &crate::ResponsiveVariantProgram,
    evaluation: &crate::ResponsiveVariantEvaluation,
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, variant) in program.variants().iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let (dependency, generation, code, predicate_count) =
            match (&variant.viewport, &variant.container) {
                (_, Some(_)) => (
                    StyleCatalogDependency::Container,
                    StyleContextGeneration::Container,
                    "container",
                    usize::from(variant.viewport.is_some()) + 1,
                ),
                (Some(_), None) => (
                    StyleCatalogDependency::Viewport,
                    StyleContextGeneration::Viewport,
                    "viewport",
                    1,
                ),
                (None, None) => {
                    (StyleCatalogDependency::None, StyleContextGeneration::Static, "responsive", 0)
                }
            };
        let active = evaluation.is_active(variant.id);
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Responsive,
            ordinal,
            Some(variant.id),
            code,
            active,
            dependency,
            generation,
            StyleCapabilityRequirement::None,
            (!active && predicate_count != 0).then_some("predicate-inactive"),
            predicate_count,
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Responsive,
        variants,
        truncated,
    }
}

/// Inspect relationship variant activation decisions.
#[must_use]
pub fn inspect_relationship_variants(
    program: &StyleRelationshipProgram,
    evaluation: &StyleRelationshipEvaluation,
) -> VariantInspectionSnapshot {
    let mut variants = Vec::new();
    let mut truncated = false;
    for (ordinal, variant) in program.variants().iter().enumerate() {
        if variants.len() >= MAX_STYLE_INSPECTION_VARIANTS {
            truncated = true;
            break;
        }
        let active = evaluation.is_active(ordinal);
        let code = variant
            .predicates()
            .first()
            .map_or("relationship", |predicate| predicate.kind().as_str());
        variants.push(StyleVariantInspection::new(
            StyleVariantInspectionSource::Relationship,
            ordinal,
            Some(variant.token_index() as u64),
            code,
            active,
            StyleCatalogDependency::State,
            StyleContextGeneration::Frame,
            StyleCapabilityRequirement::None,
            (!active && !variant.predicates().is_empty()).then_some("predicate-inactive"),
            variant.predicates().len(),
        ));
    }
    VariantInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        source: StyleVariantInspectionSource::Relationship,
        variants,
        truncated,
    }
}

/// Compatibility spelling for environment predicate inspection.
#[must_use]
pub fn inspect_variants(
    environment: StyleEnvironment,
    prefixes: &[&str],
) -> VariantInspectionSnapshot {
    inspect_environment_variants(environment, prefixes)
}

/// Inspect a `PaintIR` with promotion and stacking metadata.
///
/// # Errors
///
/// Returns an error when validation, stacking analysis, or promotion planning
/// cannot produce a bounded projection.
pub fn inspect_paint_ir(paint: &PaintIR) -> Result<PaintInspectionSnapshot, StyleInspectionError> {
    inspect_paint_ir_with_outputs(paint, None, None)
}

/// Compatibility spelling for `PaintIR` inspection.
///
/// # Errors
///
/// Returns an error when validation, stacking analysis, or promotion planning
/// cannot produce a bounded projection.
pub fn inspect_paint(paint: &PaintIR) -> Result<PaintInspectionSnapshot, StyleInspectionError> {
    inspect_paint_ir(paint)
}

/// Inspect `PaintIR` together with optional graphics and backend projections.
///
/// # Errors
///
/// Returns an error when validation, stacking analysis, or promotion planning
/// cannot produce a bounded projection.
pub fn inspect_paint_ir_with_outputs(
    paint: &PaintIR,
    graphics: Option<&GraphicsFramePlan>,
    backend: Option<&RendererBackendPlan>,
) -> Result<PaintInspectionSnapshot, StyleInspectionError> {
    validate_output_bindings(paint, graphics, backend)?;
    paint.validate().map_err(|error| map_paint_error(error.kind(), error.message()))?;
    let order = paint
        .analyze_stacking()
        .map_err(|error| map_paint_order_error(error.kind(), error.message()))?;
    let planned_promotion = paint
        .plan_raster_promotions()
        .map_err(|error| map_promotion_error(error.kind(), error.message()))?;
    let promotion = graphics
        .filter(|plan| plan.paint().is_some_and(|value| value == paint))
        .and_then(GraphicsFramePlan::promotion)
        .unwrap_or(&planned_promotion);
    let mut promotions = promotion_inspections(promotion);
    let mut promotion_fallbacks = promotion_fallback_inspections(promotion);
    let mut reasons_by_order = BTreeMap::<usize, Vec<&'static str>>::new();
    for item in &promotions {
        reasons_by_order.insert(item.source_order, item.reasons.clone());
    }
    for fallback in &promotion_fallbacks {
        reasons_by_order.entry(fallback.source_order()).or_default();
    }
    let mut nodes = Vec::new();
    let mut truncated = false;
    for event in paint.events().filter(|event| event.is_enter()) {
        if nodes.len() >= MAX_STYLE_INSPECTION_NODES {
            truncated = true;
            break;
        }
        let node = event.node();
        let resource = resource_for_node(node).map(PaintResourceInspection::from_ref);
        let text_source = node.text_source().map(text_source_category);
        let promotion_reasons =
            reasons_by_order.get(&event.source_order()).cloned().unwrap_or_default();
        nodes.push(PaintNodeInspection {
            source_order: event.source_order(),
            depth: event.depth(),
            kind: node.kind(),
            bounds: node.bounds(),
            resource,
            text_source,
            promotion_reasons,
            stacking: node.stacking(),
        });
    }
    let contexts = inspect_order_contexts(&order, &mut truncated);
    if promotions.len() > MAX_STYLE_INSPECTION_NODES {
        promotions.truncate(MAX_STYLE_INSPECTION_NODES);
        truncated = true;
    }
    if promotion_fallbacks.len() > MAX_STYLE_INSPECTION_NODES {
        promotion_fallbacks.truncate(MAX_STYLE_INSPECTION_NODES);
        truncated = true;
    }
    let graphics = graphics.map(inspect_graphics_frame);
    let backend = backend.map(inspect_renderer_backend);
    Ok(PaintInspectionSnapshot {
        revision: CURRENT_STYLE_INSPECTION_REVISION,
        nodes,
        contexts,
        promotions,
        promotion_fallbacks,
        effective_bounds: paint.effective_bounds(),
        node_count: paint.node_count(),
        resource_count: paint.resource_count(),
        truncated,
        graphics,
        backend,
    })
}

fn validate_output_bindings(
    paint: &PaintIR,
    graphics: Option<&GraphicsFramePlan>,
    backend: Option<&RendererBackendPlan>,
) -> Result<(), StyleInspectionError> {
    let Some(graphics) = graphics else {
        if backend.is_some() {
            return Err(StyleInspectionError::invalid(
                "renderer inspection requires its matching graphics frame",
            ));
        }
        return Ok(());
    };
    graphics.validate().map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    if graphics.paint() != Some(paint) {
        return Err(StyleInspectionError::invalid(
            "graphics inspection artifact is not bound to the inspected paint",
        ));
    }
    let Some(backend) = backend else {
        return Ok(());
    };
    backend.validate().map_err(|error| StyleInspectionError::invalid(error.to_string()))?;
    if backend.revision() != graphics.revision() {
        return Err(StyleInspectionError::invalid(
            "renderer inspection artifact has a stale frame revision",
        ));
    }
    if backend.geometry_identity() != graphics.geometry() {
        return Err(StyleInspectionError::invalid(
            "renderer inspection artifact has a stale geometry identity",
        ));
    }
    if backend.paint_identity() != crate::renderer_backend::paint_identity(paint) {
        return Err(StyleInspectionError::invalid(
            "renderer inspection artifact is not bound to the inspected paint",
        ));
    }
    Ok(())
}

/// Inspect an admitted graphics plan without exposing resource or text bytes.
#[must_use]
pub fn inspect_graphics_frame(plan: &GraphicsFramePlan) -> GraphicsInspectionSnapshot {
    let damage_plan = plan.damage_plan().copied();
    let all = damage_plan.map_or_else(
        || DamageInspection::from_regions(plan.damage()),
        |value| DamageInspection::from_damage(value.all()),
    );
    let category_regions = damage_plan.map_or(0, |value| {
        [value.cell(), value.raster(), value.effect_outset(), value.placement(), value.cleanup()]
            .into_iter()
            .map(|damage| damage.regions().len())
            .sum::<usize>()
    });
    let promotion = plan.promotion();
    GraphicsInspectionSnapshot {
        revision: plan.revision(),
        geometry_bound: plan.geometry().is_some(),
        cell: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.cell()),
        ),
        raster: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.raster()),
        ),
        effect_outset: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.effect_outset()),
        ),
        placement: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.placement()),
        ),
        cleanup: damage_plan.map_or_else(
            || DamageInspection::from_regions(&[]),
            |value| DamageInspection::from_damage(value.cleanup()),
        ),
        all,
        resources_changed: damage_plan.is_some_and(CrossPlaneDamagePlan::resources_changed),
        full_viewport: damage_plan.is_some_and(CrossPlaneDamagePlan::is_full_viewport),
        viewport: damage_plan.and_then(CrossPlaneDamagePlan::viewport),
        resource_count: plan.resources().len(),
        surface_count: plan.surface_count(),
        placement_count: plan.placements().len(),
        damage_region_count: plan.damage().len(),
        promotion_count: promotion.map_or(0, |value| value.promotions().len()),
        promotion_fallback_count: promotion.map_or(0, |value| value.fallbacks().len()),
        truncated: plan.damage().len() > MAX_STYLE_INSPECTION_REGIONS
            || category_regions > MAX_STYLE_INSPECTION_REGIONS,
    }
}

/// Inspect backend selection and per-node lowering.
#[must_use]
pub fn inspect_renderer_backend(plan: &RendererBackendPlan) -> RendererInspectionSnapshot {
    let nodes = plan
        .node_results()
        .iter()
        .take(MAX_STYLE_INSPECTION_NODES)
        .map(|node| RendererNodeInspection {
            source_order: node.source_order(),
            kind: node.kind(),
            outcome: node.outcome(),
        })
        .collect::<Vec<_>>();
    let fallbacks = plan
        .fallbacks()
        .iter()
        .take(MAX_STYLE_INSPECTION_NODES)
        .map(|fallback| RendererFallbackInspection {
            source_order: fallback.source_order(),
            node_kind: fallback.node_kind(),
            from: fallback.from(),
            target: fallback.target(),
            reason: fallback.reason(),
        })
        .collect::<Vec<_>>();
    let truncated =
        plan.node_results().len() > nodes.len() || plan.fallbacks().len() > fallbacks.len();
    RendererInspectionSnapshot {
        revision: plan.revision(),
        requested: plan.requested_backend(),
        selected: plan.selected_backend(),
        fallback: plan.is_fallback(),
        graphics_cleanup: plan.requires_graphics_cleanup(),
        nodes,
        fallbacks,
        cell_nodes: plan.cell().nodes().len(),
        resource_requests: plan.resource_requests().len(),
        graphics_resource_requests: plan
            .resource_requests()
            .iter()
            .filter(|request| request.class() == crate::RendererResourceClass::Graphics)
            .count(),
        placement_commands: plan.placement_commands().len(),
        truncated,
    }
}

fn property_inspection(
    entry: &StyleCatalogEntry,
    value: &StyleValue,
    winner: StyleWinnerInspection,
) -> StylePropertyInspection {
    StylePropertyInspection {
        property: entry.id(),
        name: entry.name().to_owned(),
        family: entry.family(),
        value: inspect_static_value(value),
        winner,
        degradation: StyleDegradationInspection::from_entry(entry),
    }
}

fn property_inspection_typed(
    entry: &StyleCatalogEntry,
    value: &CompiledStyleValue,
    winner: StyleWinnerInspection,
) -> StylePropertyInspection {
    StylePropertyInspection {
        property: entry.id(),
        name: entry.name().to_owned(),
        family: entry.family(),
        value: inspect_compiled_value(value),
        winner,
        degradation: StyleDegradationInspection::from_entry(entry),
    }
}

fn inspect_static_value(value: &StyleValue) -> StyleValueInspection {
    match value {
        StyleValue::Boolean(value) => StyleValueInspection::Boolean(*value),
        StyleValue::Integer(value) => StyleValueInspection::Integer(*value),
        StyleValue::FixedPoint { raw, scale } => {
            StyleValueInspection::FixedPoint { raw: *raw, scale: *scale }
        }
        StyleValue::Fraction { numerator, denominator } => {
            StyleValueInspection::Fraction { numerator: *numerator, denominator: *denominator }
        }
        StyleValue::Length(value) => StyleValueInspection::Length(inspect_layout_length(*value)),
        StyleValue::Color(value) => StyleValueInspection::Color { alpha: value.alpha },
        StyleValue::SemanticColor(value) => StyleValueInspection::SemanticColor {
            token: matches!(value, crate::StyleSemanticColor::Token(_)),
        },
        StyleValue::Text(value) => StyleValueInspection::Text { bytes: value.len() },
        StyleValue::Bytes(value) => StyleValueInspection::Bytes { bytes: value.len() },
        StyleValue::Enum(_) => StyleValueInspection::Enum,
    }
}

fn inspect_compiled_value(value: &CompiledStyleValue) -> StyleValueInspection {
    match value {
        CompiledStyleValue::Static(value) => inspect_static_value(value),
        CompiledStyleValue::Length(value) => StyleValueInspection::Length(match value {
            crate::StyleLength::Layout(length) => inspect_layout_length(*length),
            crate::StyleLength::PixelLogical(value) => StyleLengthInspection::PixelLogical(*value),
            crate::StyleLength::Viewport { axis, basis_points } => {
                StyleLengthInspection::Viewport { axis: *axis, basis_points: *basis_points }
            }
            crate::StyleLength::Container { axis, basis_points } => {
                StyleLengthInspection::Container { axis: *axis, basis_points: *basis_points }
            }
            crate::StyleLength::MinMax { .. } => StyleLengthInspection::MinMax,
        }),
        CompiledStyleValue::Slot(slot) => StyleValueInspection::Slot {
            property: slot.property(),
            index: slot.index(),
            kind: slot.kind(),
        },
    }
}

fn inspect_layout_length(value: LayoutLength) -> StyleLengthInspection {
    match value {
        LayoutLength::Fixed(value) => StyleLengthInspection::Fixed(value),
        LayoutLength::Percent(value) => StyleLengthInspection::Percent(value),
        LayoutLength::Auto => StyleLengthInspection::Auto,
        LayoutLength::Flex { grow, shrink } => StyleLengthInspection::Flex { grow, shrink },
    }
}

fn canonical_variant_code(prefix: &str) -> &'static str {
    crate::STYLE_VARIANT_INVENTORY
        .iter()
        .find(|contract| contract.prefix() == prefix)
        .map_or("unknown", |value| value.prefix())
}

fn resource_for_node(node: &PaintNode) -> Option<PaintResourceRef> {
    match node {
        PaintNode::NativeTextAnchor(value) => Some(value.resource),
        PaintNode::CellSurface(value) => Some(value.resource),
        PaintNode::Image(value) => Some(value.resource),
        PaintNode::Custom(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Transform(_)
        | PaintNode::OpacityGroup(_) => None,
    }
}

fn text_source_category(source: &crate::NativeTextSource) -> PaintTextSourceCategory {
    if !source.semantic_text().is_empty() {
        PaintTextSourceCategory::Semantic
    } else if !source.display_text().is_empty() {
        PaintTextSourceCategory::DisplayOnly
    } else {
        PaintTextSourceCategory::Missing
    }
}

fn union_region_bounds(regions: &[PaintRect]) -> Option<PaintRect> {
    let mut bounds: Option<PaintRect> = None;
    for region in regions {
        let right = i64::from(region.x).checked_add(i64::from(region.width))?;
        let bottom = i64::from(region.y).checked_add(i64::from(region.height))?;
        bounds = Some(match bounds {
            None => *region,
            Some(previous) => {
                let previous_right =
                    i64::from(previous.x).checked_add(i64::from(previous.width))?;
                let previous_bottom =
                    i64::from(previous.y).checked_add(i64::from(previous.height))?;
                let x = i64::from(previous.x).min(i64::from(region.x));
                let y = i64::from(previous.y).min(i64::from(region.y));
                let right = previous_right.max(right);
                let bottom = previous_bottom.max(bottom);
                PaintRect::new(
                    i32::try_from(x).ok()?,
                    i32::try_from(y).ok()?,
                    u32::try_from(right - x).ok()?,
                    u32::try_from(bottom - y).ok()?,
                )
            }
        });
    }
    bounds
}

const fn paint_node_kind_code(kind: PaintNodeKind) -> &'static str {
    match kind {
        PaintNodeKind::Custom => "custom",
        PaintNodeKind::NativeTextAnchor => "native-text",
        PaintNodeKind::CellSurface => "cell-surface",
        PaintNodeKind::Rect => "rect",
        PaintNodeKind::RoundedRect => "rounded-rect",
        PaintNodeKind::Gradient => "gradient",
        PaintNodeKind::Shadow => "shadow",
        PaintNodeKind::Image => "image",
        PaintNodeKind::Clip => "clip",
        PaintNodeKind::ClipChain => "clip-chain",
        PaintNodeKind::Transform => "transform",
        PaintNodeKind::OpacityGroup => "opacity-group",
    }
}

const fn paint_resource_kind_code(kind: PaintResourceKind) -> &'static str {
    match kind {
        PaintResourceKind::Any => "any",
        PaintResourceKind::NativeText => "native-text",
        PaintResourceKind::CellSurface => "cell-surface",
        PaintResourceKind::Image => "image",
    }
}

const fn paint_context_kind_code(kind: crate::PaintStackingContextKind) -> &'static str {
    match kind {
        crate::PaintStackingContextKind::Root => "root",
        crate::PaintStackingContextKind::Explicit => "explicit",
        crate::PaintStackingContextKind::Opacity => "opacity",
        crate::PaintStackingContextKind::Transform => "transform",
        crate::PaintStackingContextKind::Clip => "clip",
        crate::PaintStackingContextKind::ClipChain => "clip-chain",
    }
}

const fn renderer_outcome_code(outcome: RendererNodeOutcome) -> &'static str {
    match outcome {
        RendererNodeOutcome::Cell => "cell",
        RendererNodeOutcome::Graphics => "graphics",
        RendererNodeOutcome::Fallback { .. } => "fallback",
        RendererNodeOutcome::Unsupported { .. } => "unsupported",
    }
}

fn promotion_inspections(plan: &RasterPromotionPlan) -> Vec<PaintPromotionInspection> {
    let mut output = Vec::new();
    for context in plan.promotions() {
        for text in context.texts() {
            output.push(PaintPromotionInspection {
                source_order: text.source_order(),
                context: Some(context.context().get()),
                bounds: text.bounds(),
                policy: text.policy(),
                reasons: context.reasons().reason_codes().collect(),
                source: text_source_category(text.source()),
            });
        }
    }
    output.sort_by_key(|item| item.source_order);
    output
}

fn promotion_fallback_inspections(
    plan: &RasterPromotionPlan,
) -> Vec<PaintPromotionFallbackInspection> {
    let mut output = plan
        .fallbacks()
        .iter()
        .map(|fallback: &RasterPromotionFallback| PaintPromotionFallbackInspection {
            source_order: fallback.source_order(),
            context: fallback.context().get(),
            reason: fallback.reason(),
            source: fallback
                .source()
                .map_or(PaintTextSourceCategory::Missing, text_source_category),
        })
        .collect::<Vec<_>>();
    output.sort_by_key(|item| (item.source_order, item.context, item.reason));
    output
}

fn inspect_order_contexts(
    order: &PaintOrder<'_>,
    truncated: &mut bool,
) -> Vec<PaintContextInspection> {
    let mut contexts = Vec::new();
    for context in order.contexts() {
        if contexts.len() >= MAX_STYLE_INSPECTION_CONTEXTS {
            *truncated = true;
            break;
        }
        contexts.push(PaintContextInspection {
            id: context.id().get(),
            parent: context.parent().map(crate::PaintContextId::get),
            kind: context.kind(),
            depth: context.depth(),
            z_index: context.z_index(),
            order: context.order(),
            source_order: context.source_order(),
            opacity: context.opacity(),
            isolated: context.is_isolated(),
            requires_group: context.requires_group(),
            item_count: context.items().len(),
        });
    }
    contexts
}

fn map_paint_error(kind: crate::PaintErrorKind, message: &str) -> StyleInspectionError {
    match kind {
        crate::PaintErrorKind::LimitExceeded => StyleInspectionError::limit(message),
        crate::PaintErrorKind::InvalidInput
        | crate::PaintErrorKind::InvalidGeometry
        | crate::PaintErrorKind::InvalidResource
        | crate::PaintErrorKind::ArithmeticOverflow => StyleInspectionError::invalid(message),
    }
}

fn map_paint_order_error(kind: crate::PaintOrderErrorKind, message: &str) -> StyleInspectionError {
    match kind {
        crate::PaintOrderErrorKind::LimitExceeded => StyleInspectionError::limit(message),
        crate::PaintOrderErrorKind::Unsupported
        | crate::PaintOrderErrorKind::ArithmeticOverflow => StyleInspectionError::invalid(message),
    }
}

fn map_promotion_error(
    kind: crate::RasterPromotionErrorKind,
    message: &str,
) -> StyleInspectionError {
    match kind {
        crate::RasterPromotionErrorKind::LimitExceeded => StyleInspectionError::limit(message),
        crate::RasterPromotionErrorKind::InvalidInput
        | crate::RasterPromotionErrorKind::PaintOrder => StyleInspectionError::invalid(message),
    }
}
