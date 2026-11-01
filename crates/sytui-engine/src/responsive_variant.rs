//! Deterministic viewport and container responsive-variant evaluation.
//!
//! This boundary compiles ordered, typed ranges and evaluates them against
//! logical cell geometry only. Container variants consume the measurements
//! and dependency edges produced by [`crate::ContainerQueryRuntime`]; they do
//! not walk or reinterpret layout trees themselves.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::{
    ContainerIdentity, ContainerQuery, ContainerQueryDependency, ContainerQueryDependencyKind,
    ContainerQueryEvaluation, ContainerQueryTarget, LayoutSize, LayoutViewport,
    MAX_LAYOUT_DIMENSION,
};

/// Maximum variants retained by one responsive program.
pub const MAX_RESPONSIVE_VARIANTS: usize = crate::MAX_LAYOUT_NODES;
/// Maximum bytes in one variant name.
pub const MAX_RESPONSIVE_VARIANT_NAME_BYTES: usize = 64;

/// A bounded inclusive range over width and height.
///
/// The same representation is used for viewport cells and measured container
/// cells. One shared range type keeps the viewport and container grammars
/// identical without creating two subtly different representations.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ResponsiveRange {
    /// Inclusive minimum width.
    pub min_width: Option<u32>,
    /// Inclusive maximum width.
    pub max_width: Option<u32>,
    /// Inclusive minimum height.
    pub min_height: Option<u32>,
    /// Inclusive maximum height.
    pub max_height: Option<u32>,
}

impl ResponsiveRange {
    /// Construct a width/height range from inclusive bounds.
    #[must_use]
    pub const fn new(
        min_width: Option<u32>,
        max_width: Option<u32>,
        min_height: Option<u32>,
        max_height: Option<u32>,
    ) -> Self {
        Self { min_width, max_width, min_height, max_height }
    }

    /// Construct a range with no bounds.
    #[must_use]
    pub const fn any() -> Self {
        Self::new(None, None, None, None)
    }

    /// Construct an inclusive width range.
    #[must_use]
    pub const fn width(minimum: Option<u32>, maximum: Option<u32>) -> Self {
        Self::new(minimum, maximum, None, None)
    }

    /// Construct an inclusive height range.
    #[must_use]
    pub const fn height(minimum: Option<u32>, maximum: Option<u32>) -> Self {
        Self::new(None, None, minimum, maximum)
    }

    /// Validate all bounds against the layout dimension ceiling.
    ///
    /// # Errors
    ///
    /// Returns a compile error when a bound is too large or inverted.
    pub fn validate(self) -> Result<(), ResponsiveVariantError> {
        if !self.bounds_within_limit() {
            return Err(ResponsiveVariantError::limit(
                "responsive range exceeds the layout dimension bound",
            ));
        }
        if !self.bounds_ordered() {
            return Err(ResponsiveVariantError::invalid(
                "responsive range minimum cannot exceed its maximum",
            ));
        }
        Ok(())
    }

    pub(crate) fn is_valid(self) -> bool {
        self.bounds_within_limit() && self.bounds_ordered()
    }

    fn bounds_within_limit(self) -> bool {
        [self.min_width, self.max_width, self.min_height, self.max_height]
            .into_iter()
            .flatten()
            .all(|value| value <= MAX_LAYOUT_DIMENSION)
    }

    fn bounds_ordered(self) -> bool {
        self.min_width.zip(self.max_width).is_none_or(|(minimum, maximum)| minimum <= maximum)
            && self
                .min_height
                .zip(self.max_height)
                .is_none_or(|(minimum, maximum)| minimum <= maximum)
    }

    /// Return whether a logical viewport satisfies this range.
    #[must_use]
    pub fn matches_viewport(self, viewport: LayoutViewport) -> bool {
        self.matches_size(LayoutSize { width: viewport.columns, height: viewport.rows })
    }

    /// Return whether a measured size satisfies this range.
    #[must_use]
    pub fn matches_size(self, size: LayoutSize) -> bool {
        self.min_width.is_none_or(|minimum| size.width >= minimum)
            && self.max_width.is_none_or(|maximum| size.width <= maximum)
            && self.min_height.is_none_or(|minimum| size.height >= minimum)
            && self.max_height.is_none_or(|maximum| size.height <= maximum)
    }

    pub(crate) fn matches_current_viewport(
        self,
        viewport: Option<LayoutViewport>,
        generation: u64,
    ) -> bool {
        generation != 0
            && viewport
                .is_some_and(|viewport| valid_viewport(viewport) && self.matches_viewport(viewport))
    }

    fn predicates(self) -> Vec<crate::ContainerQueryPredicate> {
        let mut predicates = Vec::with_capacity(4);
        if let Some(value) = self.min_width {
            predicates.push(crate::ContainerQueryPredicate::min_width(value));
        }
        if let Some(value) = self.max_width {
            predicates.push(crate::ContainerQueryPredicate::max_width(value));
        }
        if let Some(value) = self.min_height {
            predicates.push(crate::ContainerQueryPredicate::min_height(value));
        }
        if let Some(value) = self.max_height {
            predicates.push(crate::ContainerQueryPredicate::max_height(value));
        }
        predicates
    }
}

/// A container range tied to one existing container-query identity.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerVariant {
    /// Query identity used in [`ContainerQueryEvaluation`].
    pub query_id: u64,
    /// Node whose style consumes this variant.
    pub consumer: ContainerIdentity,
    /// Named, nearest, or exact container target.
    pub target: ContainerQueryTarget,
    /// Inclusive measured-size range.
    pub range: ResponsiveRange,
}

impl ContainerVariant {
    /// Construct a container variant condition.
    #[must_use]
    pub const fn new(
        query_id: u64,
        consumer: ContainerIdentity,
        target: ContainerQueryTarget,
        range: ResponsiveRange,
    ) -> Self {
        Self { query_id, consumer, target, range }
    }

    fn validate(&self) -> Result<(), ResponsiveVariantError> {
        if self.query_id == 0 {
            return Err(ResponsiveVariantError::invalid(
                "responsive container query IDs must be non-zero",
            ));
        }
        self.consumer
            .validate()
            .map_err(|error| ResponsiveVariantError::invalid(error.to_string()))?;
        match &self.target {
            ContainerQueryTarget::Nearest => {}
            ContainerQueryTarget::Identity(identity) => identity
                .validate()
                .map_err(|error| ResponsiveVariantError::invalid(error.to_string()))?,
            ContainerQueryTarget::Named(name) => validate_name(name, "container target name")?,
        }
        self.range.validate()
    }

    fn query(&self) -> ContainerQuery {
        ContainerQuery::new(
            self.query_id,
            self.consumer,
            self.target.clone(),
            self.range.predicates(),
        )
    }
}

/// One ordered viewport/container responsive variant.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ResponsiveVariant {
    /// Stable variant identity.
    pub id: u64,
    /// Name retained in source order for diagnostics and cascade consumers.
    pub name: String,
    /// Optional logical viewport condition.
    pub viewport: Option<ResponsiveRange>,
    /// Optional measured-container condition.
    pub container: Option<ContainerVariant>,
}

impl ResponsiveVariant {
    /// Construct a variant with no condition. This is useful for a bounded
    /// default branch when it is intentionally placed after conditional rows.
    #[must_use]
    pub fn new(id: u64, name: impl Into<String>) -> Self {
        Self { id, name: name.into(), viewport: None, container: None }
    }

    /// Construct a viewport-only variant.
    #[must_use]
    pub fn viewport(id: u64, name: impl Into<String>, range: ResponsiveRange) -> Self {
        Self::new(id, name).with_viewport(range)
    }

    /// Construct a container-only variant.
    #[must_use]
    pub fn container(id: u64, name: impl Into<String>, condition: ContainerVariant) -> Self {
        Self::new(id, name).with_container(condition)
    }

    /// Add or replace the viewport condition.
    #[must_use]
    pub const fn with_viewport(mut self, range: ResponsiveRange) -> Self {
        self.viewport = Some(range);
        self
    }

    /// Add or replace the container condition.
    #[must_use]
    pub fn with_container(mut self, condition: ContainerVariant) -> Self {
        self.container = Some(condition);
        self
    }

    fn validate(&self) -> Result<(), ResponsiveVariantError> {
        if self.id == 0 {
            return Err(ResponsiveVariantError::invalid("responsive variant IDs must be non-zero"));
        }
        validate_name(&self.name, "responsive variant name")?;
        if let Some(range) = self.viewport {
            range.validate()?;
        }
        if let Some(condition) = &self.container {
            condition.validate()?;
        }
        Ok(())
    }
}

/// An immutable, ordered responsive-variant program.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResponsiveVariantProgram {
    variants: Vec<ResponsiveVariant>,
    container_queries: Vec<ContainerQuery>,
}

impl ResponsiveVariantProgram {
    /// Compile ordered viewport and container variants.
    ///
    /// Input order is the cascade order and is retained exactly. No sorting
    /// by width is performed, so overlapping ranges remain deterministic.
    ///
    /// # Errors
    ///
    /// Returns an admission error for malformed, duplicate, or oversized input.
    pub fn compile(variants: &[ResponsiveVariant]) -> Result<Self, ResponsiveVariantError> {
        if variants.len() > MAX_RESPONSIVE_VARIANTS {
            return Err(ResponsiveVariantError::limit(
                "responsive variant count exceeds its bound",
            ));
        }
        let mut ids = BTreeSet::new();
        let mut names = BTreeSet::new();
        let mut query_ids = BTreeSet::new();
        let mut compiled = Vec::with_capacity(variants.len());
        let mut container_queries = Vec::new();
        for variant in variants {
            variant.validate()?;
            if !ids.insert(variant.id) {
                return Err(ResponsiveVariantError::invalid(format!(
                    "responsive variant {} is duplicated",
                    variant.id
                )));
            }
            if !names.insert(variant.name.as_str()) {
                return Err(ResponsiveVariantError::invalid(format!(
                    "responsive variant {:?} is duplicated",
                    variant.name
                )));
            }
            if let Some(condition) = &variant.container {
                if !query_ids.insert(condition.query_id) {
                    return Err(ResponsiveVariantError::invalid(format!(
                        "responsive container query {} is duplicated",
                        condition.query_id
                    )));
                }
                container_queries.push(condition.query());
            }
            compiled.push(variant.clone());
        }
        Ok(Self { variants: compiled, container_queries })
    }

    /// Return variants in their original, deterministic order.
    #[must_use]
    pub fn variants(&self) -> &[ResponsiveVariant] {
        &self.variants
    }

    /// Return container queries to pass to [`crate::ContainerQueryRuntime`].
    #[must_use]
    pub fn container_queries(&self) -> &[ContainerQuery] {
        &self.container_queries
    }

    /// Return the number of compiled variants.
    #[must_use]
    pub fn len(&self) -> usize {
        self.variants.len()
    }

    /// Return whether this program has no variants.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.variants.is_empty()
    }

    /// Evaluate against current logical viewport and container-query evidence.
    ///
    /// Missing viewport evidence, missing container evidence, unresolved
    /// targets, and generation-mismatched measurements all fail closed for
    /// only the affected condition. A viewport variant can therefore remain
    /// active when an unrelated container query is unavailable.
    #[must_use]
    pub fn evaluate(&self, context: ResponsiveVariantContext<'_>) -> ResponsiveVariantEvaluation {
        let mut active_variants = Vec::new();
        let mut active_names = Vec::new();
        let mut dependencies = BTreeMap::new();
        let mut measurements = BTreeMap::new();
        let viewport_valid =
            context.generation != 0 && context.viewport.is_some_and(valid_viewport);
        for variant in &self.variants {
            let viewport_matches = variant.viewport.is_none_or(|range| {
                range.matches_current_viewport(context.viewport, context.generation)
            });
            let container_matches = variant.container.as_ref().is_none_or(|condition| {
                let Some(evaluation) = context.container_evaluation else { return false };
                let edges: BTreeSet<_> = evaluation
                    .dependencies
                    .iter()
                    .filter(|edge| {
                        edge.query_id == condition.query_id && edge.consumer == condition.consumer
                    })
                    .copied()
                    .collect();
                dependencies.insert(variant.id, edges.clone());
                for edge in &edges {
                    if let Some(size) = evaluation.measurements.get(&edge.container) {
                        measurements.insert(edge.container, *size);
                    }
                }
                query_matches(condition, evaluation, context.generation, &edges)
            });
            if viewport_matches && container_matches {
                active_variants.push(variant.id);
                active_names.push(variant.name.clone());
            }
        }
        ResponsiveVariantEvaluation {
            generation: context.generation,
            viewport: context
                .viewport
                .filter(|viewport| viewport_valid && valid_viewport(*viewport)),
            active_variants,
            active_names,
            dependencies,
            measurements,
            viewport_variants: self
                .variants
                .iter()
                .filter(|variant| variant.viewport.is_some())
                .map(|variant| variant.id)
                .collect(),
            consumers: self
                .variants
                .iter()
                .filter_map(|variant| {
                    variant.container.as_ref().map(|condition| (variant.id, condition.consumer))
                })
                .collect(),
        }
    }
}

/// Compile an ordered responsive-variant list.
///
/// # Errors
///
/// Returns an admission error when any variant or range is malformed or the
/// bounded program capacity is exceeded.
pub fn compile_responsive_variants(
    variants: &[ResponsiveVariant],
) -> Result<ResponsiveVariantProgram, ResponsiveVariantError> {
    ResponsiveVariantProgram::compile(variants)
}

/// Runtime evidence supplied to responsive evaluation.
#[derive(Clone, Copy, Debug, Default)]
pub struct ResponsiveVariantContext<'evaluation> {
    /// Current logical viewport. `None` disables viewport conditions.
    pub viewport: Option<LayoutViewport>,
    /// Existing typed container-query evidence for this layout generation.
    pub container_evaluation: Option<&'evaluation ContainerQueryEvaluation>,
    /// Current layout generation. Zero is treated as stale evidence.
    pub generation: u64,
}

impl<'evaluation> ResponsiveVariantContext<'evaluation> {
    /// Construct context with current logical viewport and generation.
    #[must_use]
    pub const fn new(viewport: LayoutViewport, generation: u64) -> Self {
        Self { viewport: Some(viewport), container_evaluation: None, generation }
    }

    /// Construct context without viewport evidence.
    #[must_use]
    pub const fn without_viewport(generation: u64) -> Self {
        Self { viewport: None, container_evaluation: None, generation }
    }

    /// Attach existing container-query evaluation evidence.
    #[must_use]
    pub const fn with_container_evaluation(
        mut self,
        evaluation: &'evaluation ContainerQueryEvaluation,
    ) -> Self {
        self.container_evaluation = Some(evaluation);
        self
    }
}

/// Result of one responsive program evaluation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResponsiveVariantEvaluation {
    /// Generation supplied by the caller.
    pub generation: u64,
    /// Current valid viewport, when present.
    pub viewport: Option<LayoutViewport>,
    /// Active variant IDs in compiled/source order.
    pub active_variants: Vec<u64>,
    /// Active variant names in the same order as [`Self::active_variants`].
    pub active_names: Vec<String>,
    /// Existing container dependency edges, indexed by variant identity.
    pub dependencies: BTreeMap<u64, BTreeSet<ContainerQueryDependency>>,
    /// Measured sizes referenced by those dependency edges.
    pub measurements: BTreeMap<ContainerIdentity, LayoutSize>,
    viewport_variants: BTreeSet<u64>,
    consumers: BTreeMap<u64, ContainerIdentity>,
}

impl ResponsiveVariantEvaluation {
    /// Return active variant IDs in deterministic order.
    #[must_use]
    pub fn active_variants(&self) -> &[u64] {
        &self.active_variants
    }

    /// Return whether one variant is active.
    #[must_use]
    pub fn is_active(&self, variant_id: u64) -> bool {
        self.active_variants.contains(&variant_id)
    }

    /// Return active variant names in deterministic order.
    #[must_use]
    pub fn active_names(&self) -> &[String] {
        &self.active_names
    }

    /// Return variants needing reevaluation after a context/evidence change.
    ///
    /// Viewport changes invalidate viewport-dependent variants only. Container
    /// size or generation changes invalidate variants whose existing dependency
    /// edges point at those containers. Active-state and relationship changes
    /// are retained as precise per-variant invalidations.
    pub fn invalidated_variants(&self, previous: &Self) -> BTreeSet<u64> {
        let mut invalidated = BTreeSet::new();
        if self.viewport != previous.viewport {
            invalidated.extend(self.viewport_variants.iter().copied());
            invalidated.extend(previous.viewport_variants.iter().copied());
        }
        if self.generation != previous.generation {
            invalidated.extend(self.consumers.keys().copied());
            invalidated.extend(previous.consumers.keys().copied());
        }
        let changed_nodes = changed_container_nodes(&self.measurements, &previous.measurements);
        for (variant_id, edges) in self.dependencies.iter().chain(previous.dependencies.iter()) {
            if edges.iter().any(|edge| changed_nodes.contains(&edge.container.node_id)) {
                invalidated.insert(*variant_id);
            }
        }
        let dependency_ids: BTreeSet<_> =
            self.dependencies.keys().chain(previous.dependencies.keys()).copied().collect();
        for variant_id in dependency_ids {
            if self.dependencies.get(&variant_id) != previous.dependencies.get(&variant_id) {
                invalidated.insert(variant_id);
            }
        }
        let all_ids: BTreeSet<_> =
            self.active_variants.iter().chain(previous.active_variants.iter()).copied().collect();
        for variant_id in all_ids {
            if self.is_active(variant_id) != previous.is_active(variant_id)
                || self.dependencies.get(&variant_id) != previous.dependencies.get(&variant_id)
            {
                invalidated.insert(variant_id);
            }
        }
        invalidated
    }

    /// Return container consumers affected by a changed evaluation.
    pub fn invalidated_consumers(&self, previous: &Self) -> BTreeSet<ContainerIdentity> {
        self.invalidated_variants(previous)
            .iter()
            .filter_map(|variant_id| {
                self.consumers
                    .get(variant_id)
                    .or_else(|| previous.consumers.get(variant_id))
                    .copied()
            })
            .collect()
    }
}

fn query_matches(
    condition: &ContainerVariant,
    evaluation: &ContainerQueryEvaluation,
    generation: u64,
    edges: &BTreeSet<ContainerQueryDependency>,
) -> bool {
    if generation == 0
        || evaluation.generation == 0
        || evaluation.generation != generation
        || evaluation.unresolved_queries.contains(&condition.query_id)
        || !evaluation.is_active(condition.query_id)
    {
        return false;
    }
    let Some(size_edge) = edges.iter().find(|edge| {
        edge.kind == ContainerQueryDependencyKind::Size && edge.consumer == condition.consumer
    }) else {
        return false;
    };
    if edges.iter().filter(|edge| edge.kind == ContainerQueryDependencyKind::Size).count() != 1 {
        return false;
    }
    let Some(size) = evaluation.measurements.get(&size_edge.container) else { return false };
    if size.width > MAX_LAYOUT_DIMENSION || size.height > MAX_LAYOUT_DIMENSION {
        return false;
    }
    if !edges.iter().any(|edge| {
        edge.kind == ContainerQueryDependencyKind::Generation
            && edge.container == size_edge.container
    }) {
        return false;
    }
    (match &condition.target {
        ContainerQueryTarget::Nearest | ContainerQueryTarget::Named(_) => {
            edges.iter().any(|edge| edge.kind == ContainerQueryDependencyKind::Nesting)
        }
        ContainerQueryTarget::Identity(identity) => size_edge.container == *identity,
    }) && condition.range.matches_size(*size)
}

fn changed_container_nodes(
    current: &BTreeMap<ContainerIdentity, LayoutSize>,
    previous: &BTreeMap<ContainerIdentity, LayoutSize>,
) -> BTreeSet<u64> {
    let identities: BTreeSet<_> = current.keys().chain(previous.keys()).copied().collect();
    identities
        .into_iter()
        .filter(|identity| {
            current.get(identity) != previous.get(identity)
                || current.keys().any(|other| {
                    other.node_id == identity.node_id && other.generation != identity.generation
                })
        })
        .map(|identity| identity.node_id)
        .collect()
}

fn valid_viewport(viewport: LayoutViewport) -> bool {
    viewport.columns <= MAX_LAYOUT_DIMENSION && viewport.rows <= MAX_LAYOUT_DIMENSION
}

fn validate_name(name: &str, label: &str) -> Result<(), ResponsiveVariantError> {
    if name.is_empty()
        || name.len() > MAX_RESPONSIVE_VARIANT_NAME_BYTES
        || name.chars().any(|character| character.is_whitespace() || character.is_control())
    {
        return Err(ResponsiveVariantError::invalid(format!(
            "{label} must be 1..={MAX_RESPONSIVE_VARIANT_NAME_BYTES} non-whitespace bytes"
        )));
    }
    Ok(())
}

/// Stable responsive-variant error classification.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ResponsiveVariantErrorKind {
    /// The variant input is malformed.
    InvalidInput,
    /// A bounded responsive collection is full.
    LimitExceeded,
}

/// Error returned by responsive program admission.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ResponsiveVariantError {
    kind: ResponsiveVariantErrorKind,
    message: String,
}

impl ResponsiveVariantError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: ResponsiveVariantErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: ResponsiveVariantErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> ResponsiveVariantErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for ResponsiveVariantError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ResponsiveVariantError {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        ContainerQueryContainer, ContainerQueryRuntime, LayoutAdapter, LayoutAxis, LayoutLength,
        LayoutNode, LayoutRequest,
    };

    fn identity(node_id: u64, generation: u64) -> ContainerIdentity {
        ContainerIdentity::new(node_id, generation)
    }

    fn layout(root_width: u32, inner_width: u32, viewport: LayoutViewport) -> crate::LayoutResult {
        let mut leaf = LayoutNode::new(3);
        leaf.width = LayoutLength::fixed(1);
        let mut inner = LayoutNode::new(2);
        inner.direction = LayoutAxis::Row;
        inner.width = LayoutLength::fixed(inner_width);
        inner.height = LayoutLength::fixed(1);
        inner.children.push(leaf);
        let mut root = LayoutNode::new(1);
        root.direction = LayoutAxis::Row;
        root.width = LayoutLength::fixed(root_width);
        root.height = LayoutLength::fixed(1);
        root.children.push(inner);
        LayoutAdapter::new()
            .solve(&LayoutRequest::new(viewport, root))
            .expect("responsive fixture should solve")
    }

    fn container_evaluation(
        program: &ResponsiveVariantProgram,
        root_width: u32,
        inner_width: u32,
        viewport: LayoutViewport,
    ) -> ContainerQueryEvaluation {
        let solved = layout(root_width, inner_width, viewport);
        ContainerQueryRuntime::new()
            .evaluate(
                &solved,
                &[
                    ContainerQueryContainer::named(identity(1, 1), "shell"),
                    ContainerQueryContainer::new(identity(2, 1)),
                ],
                program.container_queries(),
                1,
            )
            .expect("responsive container query should evaluate")
    }

    #[test]
    fn ordered_viewport_ranges_and_conjunction_are_deterministic() {
        let consumer = identity(3, 1);
        let variants = [
            ResponsiveVariant::viewport(1, "narrow", ResponsiveRange::width(None, Some(79))),
            ResponsiveVariant::new(2, "wide")
                .with_viewport(ResponsiveRange::width(Some(80), None))
                .with_container(ContainerVariant::new(
                    7,
                    consumer,
                    ContainerQueryTarget::nearest(),
                    ResponsiveRange::width(Some(4), None),
                )),
            ResponsiveVariant::container(
                3,
                "named-shell",
                ContainerVariant::new(
                    8,
                    consumer,
                    ContainerQueryTarget::named("shell"),
                    ResponsiveRange::width(Some(10), None),
                ),
            ),
        ];
        let program = ResponsiveVariantProgram::compile(&variants).expect("valid variants");
        assert_eq!(
            program.variants().iter().map(|variant| variant.id).collect::<Vec<_>>(),
            [1, 2, 3]
        );
        assert_eq!(program.container_queries().len(), 2);
        let evaluation =
            container_evaluation(&program, 10, 5, LayoutViewport { columns: 100, rows: 24 });
        let wide = program.evaluate(
            ResponsiveVariantContext::new(LayoutViewport { columns: 100, rows: 24 }, 1)
                .with_container_evaluation(&evaluation),
        );
        assert_eq!(wide.active_variants(), &[2, 3]);
        let narrow = program.evaluate(
            ResponsiveVariantContext::new(LayoutViewport { columns: 79, rows: 24 }, 1)
                .with_container_evaluation(&evaluation),
        );
        assert_eq!(narrow.active_variants(), &[1, 3]);
    }

    #[test]
    fn range_bounds_and_missing_or_stale_dimensions_fail_closed() {
        let consumer = identity(3, 1);
        let variant = ResponsiveVariant::container(
            1,
            "shell",
            ContainerVariant::new(
                7,
                consumer,
                ContainerQueryTarget::named("shell"),
                ResponsiveRange::width(Some(4), None),
            ),
        );
        let program = ResponsiveVariantProgram::compile(&[variant]).expect("valid variant");
        let missing = program
            .evaluate(ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 1));
        assert!(missing.active_variants().is_empty());
        let stale = container_evaluation(&program, 10, 8, LayoutViewport { columns: 80, rows: 24 });
        let stale = program.evaluate(
            ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 2)
                .with_container_evaluation(&stale),
        );
        assert!(stale.active_variants().is_empty());
        assert!(ResponsiveRange::width(Some(8), Some(4)).validate().is_err());
    }

    #[test]
    fn resize_invalidates_only_dependent_variant() {
        let consumer = identity(3, 1);
        let program = ResponsiveVariantProgram::compile(&[
            ResponsiveVariant::container(
                1,
                "shell",
                ContainerVariant::new(
                    7,
                    consumer,
                    ContainerQueryTarget::nearest(),
                    ResponsiveRange::width(Some(4), None),
                ),
            ),
            ResponsiveVariant::viewport(2, "wide", ResponsiveRange::width(Some(80), None)),
        ])
        .expect("valid variants");
        let first_query =
            container_evaluation(&program, 10, 8, LayoutViewport { columns: 80, rows: 24 });
        let first = program.evaluate(
            ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 1)
                .with_container_evaluation(&first_query),
        );
        let resized_viewport_query =
            container_evaluation(&program, 10, 8, LayoutViewport { columns: 70, rows: 24 });
        let resized_viewport = program.evaluate(
            ResponsiveVariantContext::new(LayoutViewport { columns: 70, rows: 24 }, 1)
                .with_container_evaluation(&resized_viewport_query),
        );
        assert_eq!(resized_viewport.invalidated_variants(&first), [2].into_iter().collect());
        assert!(resized_viewport.invalidated_consumers(&first).is_empty());

        let resized_container_query =
            container_evaluation(&program, 10, 3, LayoutViewport { columns: 80, rows: 24 });
        let resized_container = program.evaluate(
            ResponsiveVariantContext::new(LayoutViewport { columns: 80, rows: 24 }, 1)
                .with_container_evaluation(&resized_container_query),
        );
        assert_eq!(resized_container.invalidated_variants(&first), [1].into_iter().collect());
        assert_eq!(
            resized_container.invalidated_consumers(&first),
            [consumer].into_iter().collect()
        );
    }
}
