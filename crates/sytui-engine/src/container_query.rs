//! Bounded, layout-owned container-query evaluation.
//!
//! Container queries consume solved cell geometry.  They do not parse style
//! text or run a second layout engine: the only size exposed to a query is the
//! final inner content viewport reported by [`LayoutPlacement::content_rect`].

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use crate::{
    LayoutError, LayoutErrorKind, LayoutPlacement, LayoutResult, LayoutSize, MAX_LAYOUT_DIMENSION,
};

/// Maximum query containers retained by one evaluation.
pub const MAX_CONTAINER_QUERY_CONTAINERS: usize = crate::MAX_LAYOUT_NODES;
/// Maximum predicates retained by one evaluation.
pub const MAX_CONTAINER_QUERY_QUERIES: usize = crate::MAX_LAYOUT_NODES;
/// Maximum predicates attached to one query.
pub const MAX_CONTAINER_QUERY_PREDICATES: usize = 16;
/// Maximum layout passes used by stabilization.
pub const MAX_CONTAINER_QUERY_PASSES: usize = 8;
/// Maximum UTF-8 bytes in one container or target name.
pub const MAX_CONTAINER_QUERY_NAME_BYTES: usize = 64;

/// Stable identity for a retained layout node used as a query container.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerIdentity {
    /// Stable retained node identity.
    pub node_id: u64,
    /// Generation paired with the node identity.
    pub generation: u64,
}

impl ContainerIdentity {
    /// Construct an identity.  [`Self::validate`] checks admission-boundary values.
    #[must_use]
    pub const fn new(node_id: u64, generation: u64) -> Self {
        Self { node_id, generation }
    }

    /// Return the retained node identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.node_id
    }

    /// Validate the stable identity.
    ///
    /// # Errors
    ///
    /// Returns an error when either the node identity or generation is zero.
    pub fn validate(self) -> Result<(), ContainerQueryError> {
        if self.node_id == 0 {
            return Err(ContainerQueryError::invalid("container node IDs must be non-zero"));
        }
        if self.generation == 0 {
            return Err(ContainerQueryError::invalid(
                "container node generations must be non-zero",
            ));
        }
        Ok(())
    }
}

/// A query-container declaration attached to one retained node.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerQueryContainer {
    /// Stable node identity and generation.
    pub identity: ContainerIdentity,
    /// Optional name used by a named query target.
    pub name: Option<String>,
}

impl ContainerQueryContainer {
    /// Construct an unnamed query container.
    #[must_use]
    pub const fn new(identity: ContainerIdentity) -> Self {
        Self { identity, name: None }
    }

    /// Construct a named query container.
    #[must_use]
    pub fn named(identity: ContainerIdentity, name: impl Into<String>) -> Self {
        Self { identity, name: Some(name.into()) }
    }

    /// Attach or replace the query-container name.
    #[must_use]
    pub fn with_name(mut self, name: impl Into<String>) -> Self {
        self.name = Some(name.into());
        self
    }

    /// Measure this container from a solved layout.
    ///
    /// The measurement intentionally uses the final content rectangle rather
    /// than [`LayoutPlacement::scroll_extent`].
    ///
    /// # Errors
    ///
    /// Returns an error when the container is absent, stale, malformed, or an overlay.
    pub fn measure(
        &self,
        layout: &LayoutResult,
    ) -> Result<ContainerQueryMeasurement, ContainerQueryError> {
        self.validate()?;
        validate_layout(layout)?;
        let placement = layout
            .placements
            .iter()
            .find(|placement| placement.id == self.identity.node_id)
            .ok_or_else(|| {
                ContainerQueryError::missing(format!(
                    "query container {} is absent from the solved layout",
                    self.identity.node_id
                ))
            })?;
        self.measure_placement(placement)
    }

    fn validate(&self) -> Result<(), ContainerQueryError> {
        self.identity.validate()?;
        validate_name(self.name.as_deref(), "container name")
    }

    fn measure_placement(
        &self,
        placement: &LayoutPlacement,
    ) -> Result<ContainerQueryMeasurement, ContainerQueryError> {
        if placement.is_overlay {
            return Err(ContainerQueryError::invalid("overlays cannot establish query containers"));
        }
        if placement.generation != self.identity.generation {
            return Err(ContainerQueryError::stale(format!(
                "query container {} has generation {}, expected {}",
                self.identity.node_id, placement.generation, self.identity.generation
            )));
        }
        Ok(ContainerQueryMeasurement {
            identity: self.identity,
            name: self.name.clone(),
            inner_size: LayoutSize {
                width: placement.content_rect.width,
                height: placement.content_rect.height,
            },
        })
    }
}

/// A measured query-container inner viewport.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerQueryMeasurement {
    /// Stable container identity.
    pub identity: ContainerIdentity,
    /// Name retained for named-target resolution.
    pub name: Option<String>,
    /// Final inner content viewport in terminal cells.
    pub inner_size: LayoutSize,
}

impl ContainerQueryMeasurement {
    /// Construct a measurement from one solved placement.
    ///
    /// # Errors
    ///
    /// Returns an error when the placement is an overlay or has invalid identity, geometry, or name.
    pub fn from_placement(
        placement: &LayoutPlacement,
        name: Option<String>,
    ) -> Result<Self, ContainerQueryError> {
        if placement.is_overlay {
            return Err(ContainerQueryError::invalid("overlays cannot establish query containers"));
        }
        let identity = ContainerIdentity::new(placement.id, placement.generation);
        identity.validate()?;
        validate_name(name.as_deref(), "container name")?;
        validate_placement_fields(placement)?;
        Ok(Self {
            identity,
            name,
            inner_size: LayoutSize {
                width: placement.content_rect.width,
                height: placement.content_rect.height,
            },
        })
    }

    /// Return the measured inner width.
    #[must_use]
    pub const fn width(&self) -> u32 {
        self.inner_size.width
    }

    /// Return the measured inner height.
    #[must_use]
    pub const fn height(&self) -> u32 {
        self.inner_size.height
    }
}

/// Axis used by a container-size predicate.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryAxis {
    /// Inner content width.
    #[default]
    Width,
    /// Inner content height.
    Height,
}

/// A typed inclusive container-size predicate.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryPredicate {
    /// Require width greater than or equal to the value.
    MinWidth(u32),
    /// Require width less than or equal to the value.
    MaxWidth(u32),
    /// Require height greater than or equal to the value.
    MinHeight(u32),
    /// Require height less than or equal to the value.
    MaxHeight(u32),
}

impl ContainerQueryPredicate {
    /// Construct a minimum-width predicate.
    #[must_use]
    pub const fn min_width(value: u32) -> Self {
        Self::MinWidth(value)
    }

    /// Construct a maximum-width predicate.
    #[must_use]
    pub const fn max_width(value: u32) -> Self {
        Self::MaxWidth(value)
    }

    /// Construct a minimum-height predicate.
    #[must_use]
    pub const fn min_height(value: u32) -> Self {
        Self::MinHeight(value)
    }

    /// Construct a maximum-height predicate.
    #[must_use]
    pub const fn max_height(value: u32) -> Self {
        Self::MaxHeight(value)
    }

    /// Return the predicate axis.
    #[must_use]
    pub const fn axis(self) -> ContainerQueryAxis {
        match self {
            Self::MinWidth(_) | Self::MaxWidth(_) => ContainerQueryAxis::Width,
            Self::MinHeight(_) | Self::MaxHeight(_) => ContainerQueryAxis::Height,
        }
    }

    /// Return the inclusive threshold.
    #[must_use]
    pub const fn value(self) -> u32 {
        match self {
            Self::MinWidth(value)
            | Self::MaxWidth(value)
            | Self::MinHeight(value)
            | Self::MaxHeight(value) => value,
        }
    }

    /// Evaluate against one measured inner size.
    #[must_use]
    pub const fn matches(self, size: LayoutSize) -> bool {
        match self {
            Self::MinWidth(value) => size.width >= value,
            Self::MaxWidth(value) => size.width <= value,
            Self::MinHeight(value) => size.height >= value,
            Self::MaxHeight(value) => size.height <= value,
        }
    }

    fn validate(self) -> Result<(), ContainerQueryError> {
        if self.value() > MAX_LAYOUT_DIMENSION {
            return Err(ContainerQueryError::limit(format!(
                "container query threshold {} exceeds maximum {MAX_LAYOUT_DIMENSION}",
                self.value()
            )));
        }
        Ok(())
    }
}

/// Container selected by a query.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryTarget {
    /// The nearest declared ancestor container.
    Nearest,
    /// The nearest declared ancestor with this name.
    Named(String),
    /// One exact retained container identity.
    Identity(ContainerIdentity),
}

impl ContainerQueryTarget {
    /// Construct a nearest-container target.
    #[must_use]
    pub const fn nearest() -> Self {
        Self::Nearest
    }

    /// Construct a named-container target.
    #[must_use]
    pub fn named(name: impl Into<String>) -> Self {
        Self::Named(name.into())
    }

    /// Construct an identity target.
    #[must_use]
    pub const fn identity(identity: ContainerIdentity) -> Self {
        Self::Identity(identity)
    }
}

/// One query evaluated for a retained node.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerQuery {
    /// Stable query identity.
    pub id: u64,
    /// Node whose style/layout depends on this query.
    pub consumer: ContainerIdentity,
    /// Ancestor container selected by this query.
    pub target: ContainerQueryTarget,
    /// Conjunctive typed predicates.
    pub predicates: Vec<ContainerQueryPredicate>,
}

impl ContainerQuery {
    /// Construct a query with an explicit stable identity.
    #[must_use]
    pub const fn new(
        id: u64,
        consumer: ContainerIdentity,
        target: ContainerQueryTarget,
        predicates: Vec<ContainerQueryPredicate>,
    ) -> Self {
        Self { id, consumer, target, predicates }
    }

    /// Append one predicate while retaining source-order construction ergonomics.
    #[must_use]
    pub fn with_predicate(mut self, predicate: ContainerQueryPredicate) -> Self {
        self.predicates.push(predicate);
        self
    }

    fn validate(&self, limits: ContainerQueryLimits) -> Result<(), ContainerQueryError> {
        if self.id == 0 {
            return Err(ContainerQueryError::invalid("container query IDs must be non-zero"));
        }
        self.consumer.validate()?;
        if self.predicates.len() > limits.max_predicates {
            return Err(ContainerQueryError::limit(format!(
                "query {} has {} predicates, maximum is {}",
                self.id,
                self.predicates.len(),
                limits.max_predicates
            )));
        }
        let mut predicates = BTreeSet::new();
        for predicate in &self.predicates {
            predicate.validate()?;
            if !predicates.insert(*predicate) {
                return Err(ContainerQueryError::invalid(format!(
                    "query {} repeats a predicate",
                    self.id
                )));
            }
        }
        match &self.target {
            ContainerQueryTarget::Nearest => {}
            ContainerQueryTarget::Named(name) => validate_name(Some(name), "query target name")?,
            ContainerQueryTarget::Identity(identity) => identity.validate()?,
        }
        Ok(())
    }
}

/// Limits applied before query evaluation or stabilization.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ContainerQueryLimits {
    /// Maximum query containers.
    pub max_containers: usize,
    /// Maximum queries.
    pub max_queries: usize,
    /// Maximum predicates per query.
    pub max_predicates: usize,
    /// Maximum layout passes in one stabilization request.
    pub max_passes: usize,
}

impl ContainerQueryLimits {
    /// Construct and validate query limits.
    ///
    /// # Errors
    ///
    /// Returns an error when any configured bound is zero or exceeds its hard limit.
    pub fn new(
        max_containers: usize,
        max_queries: usize,
        max_predicates: usize,
        max_passes: usize,
    ) -> Result<Self, ContainerQueryError> {
        let limits = Self { max_containers, max_queries, max_predicates, max_passes };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate query limits.
    ///
    /// # Errors
    ///
    /// Returns an error when any configured bound is zero or exceeds its hard limit.
    pub fn validate(self) -> Result<(), ContainerQueryError> {
        if self.max_containers == 0 || self.max_containers > MAX_CONTAINER_QUERY_CONTAINERS {
            return Err(ContainerQueryError::limit(format!(
                "container limit {} is outside 1..={MAX_CONTAINER_QUERY_CONTAINERS}",
                self.max_containers
            )));
        }
        if self.max_queries == 0 || self.max_queries > MAX_CONTAINER_QUERY_QUERIES {
            return Err(ContainerQueryError::limit(format!(
                "query limit {} is outside 1..={MAX_CONTAINER_QUERY_QUERIES}",
                self.max_queries
            )));
        }
        if self.max_predicates == 0 || self.max_predicates > MAX_CONTAINER_QUERY_PREDICATES {
            return Err(ContainerQueryError::limit(format!(
                "predicate limit {} is outside 1..={MAX_CONTAINER_QUERY_PREDICATES}",
                self.max_predicates
            )));
        }
        if self.max_passes == 0 || self.max_passes > MAX_CONTAINER_QUERY_PASSES {
            return Err(ContainerQueryError::limit(format!(
                "pass limit {} is outside 1..={MAX_CONTAINER_QUERY_PASSES}",
                self.max_passes
            )));
        }
        Ok(())
    }
}

impl Default for ContainerQueryLimits {
    fn default() -> Self {
        Self {
            max_containers: MAX_CONTAINER_QUERY_CONTAINERS,
            max_queries: MAX_CONTAINER_QUERY_QUERIES,
            max_predicates: MAX_CONTAINER_QUERY_PREDICATES,
            max_passes: MAX_CONTAINER_QUERY_PASSES,
        }
    }
}

/// Why a query depends on one measured container or inspected ancestor.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryDependencyKind {
    /// Predicate thresholds depend on the container's inner size.
    Size,
    /// The selected ancestor relationship is structural.
    Nesting,
    /// Named target resolution depends on the container name.
    Name,
    /// Retained identity generation must remain current.
    Generation,
}

/// One typed query dependency edge.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ContainerQueryDependency {
    /// Query identity.
    pub query_id: u64,
    /// Query consumer identity.
    pub consumer: ContainerIdentity,
    /// Measured container or inspected ancestor identity.
    pub container: ContainerIdentity,
    /// Dependency dimension.
    pub kind: ContainerQueryDependencyKind,
}

/// Deterministic dependency index for selective invalidation.
#[derive(Clone, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub struct ContainerQueryDependencies {
    entries: BTreeSet<ContainerQueryDependency>,
    query_consumers: BTreeMap<u64, ContainerIdentity>,
}

impl ContainerQueryDependencies {
    /// Return all edges in stable tuple order.
    pub fn iter(&self) -> impl Iterator<Item = &ContainerQueryDependency> {
        self.entries.iter()
    }

    /// Return the number of indexed dependency edges.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no dependency edges are indexed.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return query IDs whose structural, naming, size, or generation dependency changed.
    pub fn affected_queries(&self, changed: &[ContainerIdentity]) -> BTreeSet<u64> {
        self.entries
            .iter()
            .filter(|entry| {
                changed.iter().any(|identity| identity.node_id == entry.container.node_id)
            })
            .map(|entry| entry.query_id)
            .collect()
    }

    fn affected_queries_for_size(&self, changed: &[ContainerIdentity]) -> BTreeSet<u64> {
        self.entries
            .iter()
            .filter(|entry| {
                entry.kind == ContainerQueryDependencyKind::Size
                    && changed.iter().any(|identity| identity.node_id == entry.container.node_id)
            })
            .map(|entry| entry.query_id)
            .collect()
    }

    /// Return consumer identities affected by changed container sizes.
    pub fn invalidated(&self, changed: &[ContainerIdentity]) -> BTreeSet<ContainerIdentity> {
        self.consumers_for_queries(&self.affected_queries_for_size(changed))
    }

    /// Return consumers affected by a retained node generation change.
    pub fn invalidated_for_generation(&self, node_ids: &[u64]) -> BTreeSet<ContainerIdentity> {
        let queries: BTreeSet<_> = self
            .entries
            .iter()
            .filter(|entry| {
                node_ids.iter().any(|node_id| {
                    *node_id == entry.container.node_id || *node_id == entry.consumer.node_id
                })
            })
            .map(|entry| entry.query_id)
            .collect();
        self.consumers_for_queries(&queries)
    }

    /// Return the indexed consumer for a query ID.
    #[must_use]
    pub fn consumer(&self, query_id: u64) -> Option<ContainerIdentity> {
        self.query_consumers.get(&query_id).copied()
    }

    fn insert_query(&mut self, query: &ContainerQuery) {
        self.query_consumers.insert(query.id, query.consumer);
    }

    fn insert(&mut self, dependency: ContainerQueryDependency) {
        self.entries.insert(dependency);
    }

    fn consumers_for_queries(&self, queries: &BTreeSet<u64>) -> BTreeSet<ContainerIdentity> {
        queries.iter().filter_map(|id| self.consumer(*id)).collect()
    }
}

/// Complete typed query state used for fixed-point equality and diagnostics.
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub struct ContainerQueryState {
    /// Runtime/layout generation that produced this state.
    pub generation: u64,
    /// Measured final inner viewports in stable identity order.
    pub measurements: BTreeMap<ContainerIdentity, LayoutSize>,
    /// Active conjunctive predicates in stable query/predicate order.
    pub active_predicates: BTreeMap<u64, BTreeSet<ContainerQueryPredicate>>,
    /// Resolution dependency edges, including unresolved named/nesting searches.
    pub dependencies: ContainerQueryDependencies,
}

/// One query evaluation against a solved layout.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerQueryEvaluation {
    /// Runtime/layout generation that produced this evaluation.
    pub generation: u64,
    /// Measured final inner viewports.
    pub measurements: BTreeMap<ContainerIdentity, LayoutSize>,
    /// Active query predicates.
    pub active_predicates: BTreeMap<u64, BTreeSet<ContainerQueryPredicate>>,
    /// Dependency index used for selective invalidation.
    pub dependencies: ContainerQueryDependencies,
    /// Queries whose target has no current ancestor container.
    pub unresolved_queries: BTreeSet<u64>,
}

impl ContainerQueryEvaluation {
    /// Return active query identities in deterministic order.
    pub fn active_queries(&self) -> BTreeSet<u64> {
        self.active_predicates.keys().copied().collect()
    }

    /// Return whether one query is active.
    #[must_use]
    pub fn is_active(&self, query_id: u64) -> bool {
        self.active_predicates.contains_key(&query_id)
    }

    /// Return the fixed-point state represented by this evaluation.
    #[must_use]
    pub fn state(&self) -> ContainerQueryState {
        ContainerQueryState {
            generation: self.generation,
            measurements: self.measurements.clone(),
            active_predicates: self.active_predicates.clone(),
            dependencies: self.dependencies.clone(),
        }
    }

    /// Return consumers affected when this evaluation replaces a prior one.
    pub fn invalidated_consumers(&self, previous: &Self) -> BTreeSet<ContainerIdentity> {
        let mut queries = BTreeSet::new();
        if self.generation != previous.generation {
            queries.extend(self.dependencies.query_consumers.keys().copied());
            queries.extend(previous.dependencies.query_consumers.keys().copied());
        }
        for (identity, size) in &self.measurements {
            if previous.measurements.get(identity) != Some(size) {
                queries.extend(self.dependencies.affected_queries_for_size(&[*identity]));
                queries.extend(previous.dependencies.affected_queries_for_size(&[*identity]));
            }
        }
        for identity in previous.measurements.keys() {
            if !self.measurements.contains_key(identity) {
                queries.extend(self.dependencies.affected_queries_for_size(&[*identity]));
                queries.extend(previous.dependencies.affected_queries_for_size(&[*identity]));
            }
        }
        for identity in self.measurements.keys() {
            if previous
                .measurements
                .keys()
                .any(|old| old.node_id == identity.node_id && old.generation != identity.generation)
            {
                queries.extend(
                    self.dependencies
                        .invalidated_for_generation(&[identity.node_id])
                        .iter()
                        .filter_map(|consumer| {
                            self.dependencies
                                .query_consumers
                                .iter()
                                .find_map(|(id, candidate)| (candidate == consumer).then_some(*id))
                        }),
                );
                queries.extend(
                    previous
                        .dependencies
                        .invalidated_for_generation(&[identity.node_id])
                        .iter()
                        .filter_map(|consumer| {
                            previous
                                .dependencies
                                .query_consumers
                                .iter()
                                .find_map(|(id, candidate)| (candidate == consumer).then_some(*id))
                        }),
                );
            }
        }
        let mut query_ids = BTreeSet::new();
        query_ids.extend(self.active_predicates.keys().copied());
        query_ids.extend(previous.active_predicates.keys().copied());
        query_ids.extend(self.dependencies.query_consumers.keys().copied());
        query_ids.extend(previous.dependencies.query_consumers.keys().copied());
        for query_id in query_ids {
            if self.active_predicates.get(&query_id) != previous.active_predicates.get(&query_id) {
                queries.insert(query_id);
            }
            if self.dependencies.entries_for(query_id)
                != previous.dependencies.entries_for(query_id)
            {
                queries.insert(query_id);
            }
        }
        let mut consumers = self.dependencies.consumers_for_queries(&queries);
        consumers.extend(previous.dependencies.consumers_for_queries(&queries));
        consumers
    }
}

impl ContainerQueryDependencies {
    fn entries_for(&self, query_id: u64) -> BTreeSet<ContainerQueryDependency> {
        self.entries.iter().filter(|entry| entry.query_id == query_id).copied().collect()
    }
}

/// Deterministic reason a fixed point was not reached.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum ContainerQueryDiagnostic {
    /// A non-consecutive state repeated.
    Cycle { first_pass: usize, repeated_pass: usize },
    /// A two-state oscillation repeated.
    Oscillation { first_pass: usize, repeated_pass: usize },
    /// The explicit pass cap was reached.
    PassLimit { passes: usize, max_passes: usize },
}

impl ContainerQueryDiagnostic {
    /// Return a stable diagnostic message.
    #[must_use]
    pub fn message(self) -> String {
        self.to_string()
    }
}

impl fmt::Display for ContainerQueryDiagnostic {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cycle { first_pass, repeated_pass } => write!(
                formatter,
                "container-query cycle repeated state from pass {first_pass} at pass {repeated_pass}"
            ),
            Self::Oscillation { first_pass, repeated_pass } => write!(
                formatter,
                "container-query oscillation repeated state from pass {first_pass} at pass {repeated_pass}"
            ),
            Self::PassLimit { passes, max_passes } => write!(
                formatter,
                "container-query stabilization reached pass limit {max_passes} after {passes} passes"
            ),
        }
    }
}

/// Stabilized or fail-closed result returned by the query runtime.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerQueryResult {
    /// Layout selected for the caller.
    pub layout: LayoutResult,
    /// Active predicates selected for that layout.
    pub evaluation: ContainerQueryEvaluation,
    /// Number of evaluations performed.
    pub passes: usize,
    /// Absent for a fixed point; present when fallback was required.
    pub diagnostic: Option<ContainerQueryDiagnostic>,
}

impl ContainerQueryResult {
    /// Return whether a fixed point was reached without fallback.
    #[must_use]
    pub const fn is_stable(&self) -> bool {
        self.diagnostic.is_none()
    }

    /// Return whether this result used fail-closed or last-stable fallback.
    #[must_use]
    pub const fn used_fallback(&self) -> bool {
        self.diagnostic.is_some()
    }
}

#[derive(Clone, Debug)]
struct StableRecord {
    generation: u64,
    initial: LayoutIdentity,
    containers: Vec<ContainerQueryContainer>,
    queries: Vec<ContainerQuery>,
    result: ContainerQueryResult,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct LayoutIdentity {
    viewport: crate::LayoutViewport,
    placements: Vec<LayoutPlacement>,
    active_conditions: Vec<String>,
}

/// Bounded container-query evaluator and fixed-point runtime.
#[derive(Clone, Debug)]
pub struct ContainerQueryRuntime {
    limits: ContainerQueryLimits,
    stable: Option<StableRecord>,
}

impl ContainerQueryRuntime {
    /// Construct a runtime with protocol-aligned defaults.
    #[must_use]
    pub fn new() -> Self {
        Self { limits: ContainerQueryLimits::default(), stable: None }
    }

    /// Construct a runtime with explicit limits.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` contains an unsupported bound.
    pub fn with_limits(limits: ContainerQueryLimits) -> Result<Self, ContainerQueryError> {
        limits.validate()?;
        Ok(Self { limits, stable: None })
    }

    /// Return configured limits.
    #[must_use]
    pub const fn limits(&self) -> ContainerQueryLimits {
        self.limits
    }

    /// Clear the last-stable fallback while retaining limits.
    pub fn clear(&mut self) {
        self.stable = None;
    }

    /// Evaluate typed predicates against final layout content rectangles.
    ///
    /// # Errors
    ///
    /// Returns an error when input identities, bounds, placements, or generations are invalid.
    #[expect(
        clippy::too_many_lines,
        reason = "Admission, target resolution, and deterministic dependency construction stay together."
    )]
    pub fn evaluate(
        &self,
        layout: &LayoutResult,
        containers: &[ContainerQueryContainer],
        queries: &[ContainerQuery],
        generation: u64,
    ) -> Result<ContainerQueryEvaluation, ContainerQueryError> {
        self.limits.validate()?;
        if generation == 0 {
            return Err(ContainerQueryError::invalid(
                "container-query generation must be non-zero",
            ));
        }
        if containers.len() > self.limits.max_containers {
            return Err(ContainerQueryError::limit(format!(
                "query container count {} exceeds maximum {}",
                containers.len(),
                self.limits.max_containers
            )));
        }
        if queries.len() > self.limits.max_queries {
            return Err(ContainerQueryError::limit(format!(
                "query count {} exceeds maximum {}",
                queries.len(),
                self.limits.max_queries
            )));
        }
        let placements = placements_by_id(layout)?;
        let mut measured = BTreeMap::new();
        let mut measurements = BTreeMap::new();
        for container in containers {
            container.validate()?;
            let placement = placements.get(&container.identity.node_id).ok_or_else(|| {
                ContainerQueryError::missing(format!(
                    "query container {} is absent from the solved layout",
                    container.identity.node_id
                ))
            })?;
            let measurement = container.measure_placement(placement)?;
            if measurement.inner_size.width > MAX_LAYOUT_DIMENSION
                || measurement.inner_size.height > MAX_LAYOUT_DIMENSION
            {
                return Err(ContainerQueryError::limit(
                    "query container inner dimensions exceed the layout bound",
                ));
            }
            if measured.insert(measurement.identity, measurement.clone()).is_some() {
                return Err(ContainerQueryError::invalid(format!(
                    "query container {} is duplicated",
                    measurement.identity.node_id
                )));
            }
            measurements.insert(measurement.identity, measurement.inner_size);
        }
        let mut ordered_queries = BTreeMap::new();
        for query in queries {
            query.validate(self.limits)?;
            if ordered_queries.insert(query.id, query).is_some() {
                return Err(ContainerQueryError::invalid(format!(
                    "container query {} is duplicated",
                    query.id
                )));
            }
        }
        let mut dependencies = ContainerQueryDependencies::default();
        let mut active_predicates = BTreeMap::new();
        let mut unresolved_queries = BTreeSet::new();
        for query in ordered_queries.values() {
            dependencies.insert_query(query);
            let consumer = placements.get(&query.consumer.node_id).ok_or_else(|| {
                ContainerQueryError::missing(format!(
                    "query consumer {} is absent from the solved layout",
                    query.consumer.node_id
                ))
            })?;
            if consumer.is_overlay {
                return Err(ContainerQueryError::invalid(
                    "overlays cannot consume container queries",
                ));
            }
            if consumer.generation != query.consumer.generation {
                return Err(ContainerQueryError::stale(format!(
                    "query consumer {} has generation {}, expected {}",
                    query.consumer.node_id, consumer.generation, query.consumer.generation
                )));
            }
            let ancestors = ancestors_of(consumer, &placements)?;
            let resolution = resolve_target(&query.target, &ancestors, &measured);
            for ancestor in &resolution.inspected {
                dependencies.insert(ContainerQueryDependency {
                    query_id: query.id,
                    consumer: query.consumer,
                    container: *ancestor,
                    kind: ContainerQueryDependencyKind::Nesting,
                });
                if matches!(query.target, ContainerQueryTarget::Named(_)) {
                    dependencies.insert(ContainerQueryDependency {
                        query_id: query.id,
                        consumer: query.consumer,
                        container: *ancestor,
                        kind: ContainerQueryDependencyKind::Name,
                    });
                }
            }
            let Some(target) = resolution.selected else {
                unresolved_queries.insert(query.id);
                continue;
            };
            dependencies.insert(ContainerQueryDependency {
                query_id: query.id,
                consumer: query.consumer,
                container: target,
                kind: ContainerQueryDependencyKind::Size,
            });
            dependencies.insert(ContainerQueryDependency {
                query_id: query.id,
                consumer: query.consumer,
                container: target,
                kind: ContainerQueryDependencyKind::Generation,
            });
            let size = measured.get(&target).map(|measurement| measurement.inner_size).ok_or_else(
                || ContainerQueryError::missing("resolved query container measurement is missing"),
            )?;
            let predicates: BTreeSet<_> = query.predicates.iter().copied().collect();
            if query.predicates.iter().all(|predicate| predicate.matches(size)) {
                active_predicates.insert(query.id, predicates);
            }
        }
        Ok(ContainerQueryEvaluation {
            generation,
            measurements,
            active_predicates,
            dependencies,
            unresolved_queries,
        })
    }

    /// Stabilize query-driven layouts with a bounded callback loop.
    ///
    /// The callback receives only typed query state.  A repeated non-adjacent
    /// state returns a deterministic diagnostic and a usable fallback: the
    /// last stable result for the same request, or the initial layout with all
    /// query predicates inactive when no stable result exists.
    ///
    /// # Errors
    ///
    /// Returns an error when query admission fails or the recomputation callback fails.
    pub fn stabilize<F>(
        &mut self,
        initial: LayoutResult,
        containers: &[ContainerQueryContainer],
        queries: &[ContainerQuery],
        generation: u64,
        mut recompute: F,
    ) -> Result<ContainerQueryResult, ContainerQueryError>
    where
        F: FnMut(&ContainerQueryEvaluation) -> Result<LayoutResult, ContainerQueryError>,
    {
        self.limits.validate()?;
        let initial_identity = layout_identity(&initial)?;
        let initial_evaluation = self.evaluate(&initial, containers, queries, generation)?;
        let request_containers = containers.to_vec();
        let request_queries = queries.to_vec();
        if queries.is_empty() {
            let result = ContainerQueryResult {
                layout: initial,
                evaluation: initial_evaluation,
                passes: 1,
                diagnostic: None,
            };
            self.stable = Some(StableRecord {
                generation,
                initial: initial_identity,
                containers: request_containers,
                queries: request_queries,
                result: result.clone(),
            });
            return Ok(result);
        }
        let initial_layout = initial.clone();
        let mut current = initial;
        let mut current_evaluation = initial_evaluation.clone();
        let mut seen = BTreeMap::<ContainerQueryState, usize>::new();
        let mut pass = 0_usize;
        loop {
            let evaluation = current_evaluation;
            let state = evaluation.state();
            if let Some(first_pass) = seen.insert(state, pass) {
                if first_pass.saturating_add(1) == pass {
                    let result = ContainerQueryResult {
                        layout: current,
                        evaluation,
                        passes: pass.saturating_add(1),
                        diagnostic: None,
                    };
                    self.stable = Some(StableRecord {
                        generation,
                        initial: initial_identity,
                        containers: request_containers,
                        queries: request_queries,
                        result: result.clone(),
                    });
                    return Ok(result);
                }
                let diagnostic = if pass.saturating_sub(first_pass) == 2 {
                    ContainerQueryDiagnostic::Oscillation { first_pass, repeated_pass: pass }
                } else {
                    ContainerQueryDiagnostic::Cycle { first_pass, repeated_pass: pass }
                };
                return Ok(self.fallback(
                    initial_layout,
                    initial_evaluation,
                    &initial_identity,
                    generation,
                    containers,
                    queries,
                    pass.saturating_add(1),
                    diagnostic,
                ));
            }
            if pass.saturating_add(1) >= self.limits.max_passes {
                let diagnostic = ContainerQueryDiagnostic::PassLimit {
                    passes: pass.saturating_add(1),
                    max_passes: self.limits.max_passes,
                };
                return Ok(self.fallback(
                    initial_layout,
                    initial_evaluation,
                    &initial_identity,
                    generation,
                    containers,
                    queries,
                    pass.saturating_add(1),
                    diagnostic,
                ));
            }
            current = recompute(&evaluation)?;
            current_evaluation = self.evaluate(&current, containers, queries, generation)?;
            pass = pass.saturating_add(1);
        }
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "Fallback needs the current solve and exact request identity to avoid stale reuse."
    )]
    fn fallback(
        &self,
        initial: LayoutResult,
        initial_evaluation: ContainerQueryEvaluation,
        initial_identity: &LayoutIdentity,
        generation: u64,
        containers: &[ContainerQueryContainer],
        queries: &[ContainerQuery],
        passes: usize,
        diagnostic: ContainerQueryDiagnostic,
    ) -> ContainerQueryResult {
        if let Some(stable) = &self.stable {
            if stable.generation == generation
                && stable.initial == *initial_identity
                && stable.containers == containers
                && stable.queries == queries
            {
                return ContainerQueryResult {
                    layout: stable.result.layout.clone(),
                    evaluation: stable.result.evaluation.clone(),
                    passes,
                    diagnostic: Some(diagnostic),
                };
            }
        }
        let mut evaluation = initial_evaluation;
        evaluation.active_predicates.clear();
        ContainerQueryResult { layout: initial, evaluation, passes, diagnostic: Some(diagnostic) }
    }
}

impl Default for ContainerQueryRuntime {
    fn default() -> Self {
        Self::new()
    }
}

/// Compatibility spelling for the runtime evaluator.
pub type ContainerQueryResolver = ContainerQueryRuntime;
/// Compatibility spelling for a measured query container.
pub type QueryContainerMeasurement = ContainerQueryMeasurement;

fn layout_identity(layout: &LayoutResult) -> Result<LayoutIdentity, ContainerQueryError> {
    validate_layout(layout)?;
    Ok(LayoutIdentity {
        viewport: layout.viewport,
        placements: layout.placements.clone(),
        active_conditions: layout.active_conditions.clone(),
    })
}

fn validate_layout(layout: &LayoutResult) -> Result<(), ContainerQueryError> {
    if layout.viewport.columns > MAX_LAYOUT_DIMENSION || layout.viewport.rows > MAX_LAYOUT_DIMENSION
    {
        return Err(ContainerQueryError::limit(
            "solved layout viewport exceeds the maximum layout dimension",
        ));
    }
    let maximum = MAX_CONTAINER_QUERY_CONTAINERS.saturating_mul(2);
    if layout.placements.len() > maximum {
        return Err(ContainerQueryError::limit(format!(
            "solved layout placement count {} exceeds maximum {maximum}",
            layout.placements.len()
        )));
    }
    if layout.placements.is_empty() {
        return Err(ContainerQueryError::invalid(
            "solved layout must contain one retained root placement",
        ));
    }
    let viewport = crate::LayoutRect {
        x: 0,
        y: 0,
        width: layout.viewport.columns,
        height: layout.viewport.rows,
    };
    let mut ids = BTreeSet::new();
    let mut retained = BTreeSet::new();
    let mut ancestors = Vec::new();
    let mut retained_count = 0_usize;
    let mut overlay_count = 0_usize;
    let mut overlay_started = false;
    for (source_order, placement) in layout.placements.iter().enumerate() {
        validate_placement_fields(placement)?;
        if placement.clipped_rect.is_some_and(|clipped| !contains_rect(viewport, clipped)) {
            return Err(ContainerQueryError::invalid(
                "solved layout clipped rectangle exceeds its viewport",
            ));
        }
        if !ids.insert(placement.id) {
            return Err(ContainerQueryError::invalid(format!(
                "solved layout placement ID {} is duplicated",
                placement.id
            )));
        }
        if placement.source_order != source_order {
            return Err(ContainerQueryError::invalid(
                "solved layout source order must match placement order",
            ));
        }
        if placement.is_overlay {
            overlay_started = true;
            overlay_count = overlay_count.saturating_add(1);
            if overlay_count > MAX_CONTAINER_QUERY_CONTAINERS {
                return Err(ContainerQueryError::limit(format!(
                    "solved layout overlay count {overlay_count} exceeds maximum {MAX_CONTAINER_QUERY_CONTAINERS}"
                )));
            }
            validate_overlay(placement, &retained)?;
        } else {
            retained_count = retained_count.saturating_add(1);
            if retained_count > MAX_CONTAINER_QUERY_CONTAINERS {
                return Err(ContainerQueryError::limit(format!(
                    "solved layout retained count {retained_count} exceeds maximum {MAX_CONTAINER_QUERY_CONTAINERS}"
                )));
            }
            if overlay_started {
                return Err(ContainerQueryError::invalid(
                    "retained placements must precede overlay placements",
                ));
            }
            validate_retained(placement, source_order, &mut ancestors)?;
            retained.insert(placement.id);
        }
    }
    Ok(())
}

fn validate_overlay(
    placement: &LayoutPlacement,
    retained: &BTreeSet<u64>,
) -> Result<(), ContainerQueryError> {
    if placement.generation != 1
        || placement.owner_id.is_none()
        || placement.content_rect != placement.rect
        || placement.scroll_extent
            != (LayoutSize { width: placement.rect.width, height: placement.rect.height })
        || placement.scroll_offset != crate::LayoutScroll::default()
        || placement.scroll_axes != crate::LayoutScrollAxes::default()
    {
        return Err(ContainerQueryError::invalid(
            "overlay placement fields disagree with the solved overlay contract",
        ));
    }
    let owner_id = placement.owner_id.unwrap_or_default();
    if !retained.contains(&owner_id) {
        return Err(ContainerQueryError::invalid(format!(
            "overlay owner {owner_id} is absent from retained placements"
        )));
    }
    Ok(())
}

fn validate_retained(
    placement: &LayoutPlacement,
    source_order: usize,
    ancestors: &mut Vec<u64>,
) -> Result<(), ContainerQueryError> {
    if source_order == 0 {
        ancestors.push(placement.id);
        return Ok(());
    }
    let Some(owner_id) = placement.owner_id else {
        return Err(ContainerQueryError::invalid("non-root retained placements require an owner"));
    };
    let Some(owner_index) = ancestors.iter().rposition(|candidate| *candidate == owner_id) else {
        return Err(ContainerQueryError::invalid(format!(
            "retained owner {owner_id} is absent from the current preorder ancestry"
        )));
    };
    ancestors.truncate(owner_index.saturating_add(1));
    if ancestors.len() >= crate::MAX_LAYOUT_DEPTH {
        return Err(ContainerQueryError::limit(format!(
            "solved layout owner depth {} exceeds maximum {}",
            ancestors.len().saturating_add(1),
            crate::MAX_LAYOUT_DEPTH
        )));
    }
    ancestors.push(placement.id);
    Ok(())
}

fn validate_placement_fields(placement: &LayoutPlacement) -> Result<(), ContainerQueryError> {
    if placement.id == 0 || placement.generation == 0 {
        return Err(ContainerQueryError::invalid(
            "solved layout IDs and generations must be non-zero",
        ));
    }
    if !placement.is_overlay
        && (placement.z_index != 0 || (placement.source_order == 0) != placement.owner_id.is_none())
    {
        return Err(ContainerQueryError::invalid(
            "retained placement ownership or paint order disagrees with its source order",
        ));
    }
    validate_rect(placement.rect, "solved layout rectangle")?;
    validate_rect(placement.content_rect, "solved layout content rectangle")?;
    if !contains_axis(
        placement.rect.x,
        placement.rect.width,
        placement.content_rect.x,
        placement.content_rect.width,
    ) || !contains_axis(
        placement.rect.y,
        placement.rect.height,
        placement.content_rect.y,
        placement.content_rect.height,
    ) {
        return Err(ContainerQueryError::invalid(
            "solved layout content rectangle exceeds its border box",
        ));
    }
    if let Some(clipped) = placement.clipped_rect {
        validate_rect(clipped, "solved layout clipped rectangle")?;
        if clipped.width == 0 || clipped.height == 0 || !contains_rect(placement.rect, clipped) {
            return Err(ContainerQueryError::invalid(
                "solved layout clipped rectangle must be non-empty and within its border box",
            ));
        }
    }
    if placement.visible != placement.clipped_rect.is_some() {
        return Err(ContainerQueryError::invalid(
            "solved layout visibility disagrees with its clipped rectangle",
        ));
    }
    if placement.scroll_extent.width > MAX_LAYOUT_DIMENSION
        || placement.scroll_extent.height > MAX_LAYOUT_DIMENSION
        || placement.scroll_offset.columns > placement.scroll_extent.width
        || placement.scroll_offset.rows > placement.scroll_extent.height
    {
        return Err(ContainerQueryError::limit(
            "solved layout scroll dimensions exceed the query bound",
        ));
    }
    if placement.scroll_extent.width < placement.content_rect.width
        || placement.scroll_extent.height < placement.content_rect.height
    {
        return Err(ContainerQueryError::invalid(
            "solved layout scroll extent is smaller than its content viewport",
        ));
    }
    let invalid_columns = if placement.scroll_axes.columns {
        placement.scroll_offset.columns
            > placement.scroll_extent.width.saturating_sub(placement.content_rect.width)
    } else {
        placement.scroll_offset.columns != 0
    };
    let invalid_rows = if placement.scroll_axes.rows {
        placement.scroll_offset.rows
            > placement.scroll_extent.height.saturating_sub(placement.content_rect.height)
    } else {
        placement.scroll_offset.rows != 0
    };
    if invalid_columns || invalid_rows {
        return Err(ContainerQueryError::invalid(
            "solved layout scroll offset disagrees with its extent and enabled axes",
        ));
    }
    Ok(())
}

fn validate_rect(rect: crate::LayoutRect, label: &str) -> Result<(), ContainerQueryError> {
    if rect.width > MAX_LAYOUT_DIMENSION || rect.height > MAX_LAYOUT_DIMENSION {
        return Err(ContainerQueryError::limit(format!(
            "{label} dimensions exceed maximum {MAX_LAYOUT_DIMENSION}"
        )));
    }
    let max = u64::from(MAX_LAYOUT_DIMENSION);
    if i64::from(rect.x).unsigned_abs() > max || i64::from(rect.y).unsigned_abs() > max {
        return Err(ContainerQueryError::limit(format!("{label} origin exceeds layout bounds")));
    }
    Ok(())
}

fn contains_axis(outer_start: i32, outer_size: u32, inner_start: i32, inner_size: u32) -> bool {
    inner_size == 0
        || (inner_start >= outer_start
            && i64::from(inner_start) + i64::from(inner_size)
                <= i64::from(outer_start) + i64::from(outer_size))
}

fn contains_rect(outer: crate::LayoutRect, inner: crate::LayoutRect) -> bool {
    contains_axis(outer.x, outer.width, inner.x, inner.width)
        && contains_axis(outer.y, outer.height, inner.y, inner.height)
}

fn placements_by_id(
    layout: &LayoutResult,
) -> Result<BTreeMap<u64, &LayoutPlacement>, ContainerQueryError> {
    validate_layout(layout)?;
    let mut placements = BTreeMap::new();
    for placement in &layout.placements {
        if placements.insert(placement.id, placement).is_some() {
            return Err(ContainerQueryError::invalid(format!(
                "solved layout placement ID {} is duplicated",
                placement.id
            )));
        }
    }
    Ok(placements)
}

fn ancestors_of<'a>(
    consumer: &'a LayoutPlacement,
    placements: &BTreeMap<u64, &'a LayoutPlacement>,
) -> Result<Vec<ContainerIdentity>, ContainerQueryError> {
    let mut ancestors = Vec::new();
    let mut current = consumer.owner_id;
    let mut seen = BTreeSet::new();
    while let Some(owner_id) = current {
        if !seen.insert(owner_id) {
            return Err(ContainerQueryError::invalid("solved layout owner chain contains a cycle"));
        }
        let owner = placements.get(&owner_id).ok_or_else(|| {
            ContainerQueryError::invalid(format!(
                "solved layout owner {owner_id} is absent from placements"
            ))
        })?;
        if owner.is_overlay {
            return Err(ContainerQueryError::invalid("overlay cannot own a query consumer"));
        }
        ancestors.push(ContainerIdentity::new(owner.id, owner.generation));
        current = owner.owner_id;
    }
    Ok(ancestors)
}

struct TargetResolution {
    selected: Option<ContainerIdentity>,
    inspected: Vec<ContainerIdentity>,
}

fn resolve_target(
    target: &ContainerQueryTarget,
    ancestors: &[ContainerIdentity],
    containers: &BTreeMap<ContainerIdentity, ContainerQueryMeasurement>,
) -> TargetResolution {
    let mut inspected = Vec::new();
    match target {
        ContainerQueryTarget::Nearest => {
            for identity in ancestors {
                inspected.push(*identity);
                if containers.contains_key(identity) {
                    return TargetResolution { selected: Some(*identity), inspected };
                }
            }
        }
        ContainerQueryTarget::Identity(identity) => {
            for candidate in ancestors {
                inspected.push(*candidate);
                if candidate == identity && containers.contains_key(candidate) {
                    return TargetResolution { selected: Some(*candidate), inspected };
                }
            }
        }
        ContainerQueryTarget::Named(name) => {
            for identity in ancestors {
                inspected.push(*identity);
                if containers
                    .get(identity)
                    .is_some_and(|container| container.name.as_deref() == Some(name.as_str()))
                {
                    return TargetResolution { selected: Some(*identity), inspected };
                }
            }
        }
    }
    TargetResolution { selected: None, inspected }
}

fn validate_name(name: Option<&str>, label: &str) -> Result<(), ContainerQueryError> {
    let Some(name) = name else { return Ok(()) };
    if name.is_empty()
        || name.len() > MAX_CONTAINER_QUERY_NAME_BYTES
        || name.chars().any(|character| character.is_whitespace() || character.is_control())
    {
        return Err(ContainerQueryError::invalid(format!(
            "{label} must be 1..={MAX_CONTAINER_QUERY_NAME_BYTES} non-whitespace bytes"
        )));
    }
    Ok(())
}

/// Classification for query-runtime failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ContainerQueryErrorKind {
    /// The typed query input is malformed.
    InvalidInput,
    /// A bounded query budget was exceeded.
    LimitExceeded,
    /// A referenced container is absent.
    MissingContainer,
    /// A stable identity's generation is stale.
    StaleGeneration,
    /// The layout callback failed.
    LayoutFailure,
}

/// Error returned by query admission, measurement, or callback execution.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContainerQueryError {
    kind: ContainerQueryErrorKind,
    message: String,
}

impl ContainerQueryError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::InvalidInput, message: message.into() }
    }

    fn limit(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::LimitExceeded, message: message.into() }
    }

    fn missing(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::MissingContainer, message: message.into() }
    }

    fn stale(message: impl Into<String>) -> Self {
        Self { kind: ContainerQueryErrorKind::StaleGeneration, message: message.into() }
    }

    /// Return the failure classification.
    #[must_use]
    pub const fn kind(&self) -> ContainerQueryErrorKind {
        self.kind
    }

    /// Return actionable failure text.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for ContainerQueryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for ContainerQueryError {}

impl From<LayoutError> for ContainerQueryError {
    fn from(error: LayoutError) -> Self {
        let kind = match error.kind() {
            LayoutErrorKind::LimitExceeded => ContainerQueryErrorKind::LimitExceeded,
            LayoutErrorKind::InvalidInput => ContainerQueryErrorKind::InvalidInput,
            LayoutErrorKind::ArithmeticOverflow => ContainerQueryErrorKind::LayoutFailure,
        };
        Self { kind, message: error.to_string() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        LayoutAdapter, LayoutAxis, LayoutJustify, LayoutLength, LayoutNode, LayoutOverflow,
        LayoutOverlay, LayoutRequest, LayoutScroll, LayoutViewport,
    };

    fn layout(root: LayoutNode, columns: u32, rows: u32) -> LayoutResult {
        LayoutAdapter::new()
            .solve(&LayoutRequest::new(LayoutViewport { columns, rows }, root))
            .expect("container-query fixture should solve")
    }

    fn row_root(width: u32, height: u32, child: LayoutNode) -> LayoutNode {
        let mut root = LayoutNode::new(1);
        root.direction = LayoutAxis::Row;
        root.width = LayoutLength::fixed(width);
        root.height = LayoutLength::fixed(height);
        root.children.push(child);
        root
    }

    fn child_query(width: u32, generation: u64) -> (LayoutNode, ContainerQuery) {
        let child = LayoutNode::new(2);
        let query = ContainerQuery::new(
            7,
            ContainerIdentity::new(2, generation),
            ContainerQueryTarget::nearest(),
            vec![ContainerQueryPredicate::min_width(width)],
        );
        (child, query)
    }

    #[test]
    fn stable_query_uses_final_inner_viewport() {
        let (child, query) = child_query(4, 1);
        let mut root = row_root(8, 2, child);
        root.padding.left = 1;
        root.padding.right = 1;
        root.overflow = LayoutOverflow::Scroll;
        root.scrollbar_width = 1;
        root.scroll = LayoutScroll { columns: 99, rows: 99 };
        let solved = layout(root, 8, 2);
        let stable_layout = solved.clone();
        let mut runtime = ContainerQueryRuntime::new();
        let result = runtime
            .stabilize(
                solved,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[query],
                1,
                |_| Ok::<_, ContainerQueryError>(stable_layout.clone()),
            )
            .expect("stable query should resolve");
        assert!(result.is_stable());
        assert_eq!(result.passes, 2);
        assert!(result.evaluation.is_active(7));
        assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 5);
    }

    #[test]
    fn resize_rechecks_predicates_and_reports_only_affected_consumer() {
        let (child, query) = child_query(6, 1);
        let wide = layout(row_root(8, 1, child.clone()), 8, 1);
        let narrow = layout(row_root(4, 1, child), 4, 1);
        let runtime = ContainerQueryRuntime::new();
        let container = ContainerQueryContainer::new(ContainerIdentity::new(1, 1));
        let first = runtime
            .evaluate(&wide, &[container.clone()], std::slice::from_ref(&query), 1)
            .expect("wide query should evaluate");
        let second = runtime
            .evaluate(&narrow, &[container], std::slice::from_ref(&query), 1)
            .expect("narrow query should evaluate");
        assert!(first.is_active(7));
        assert!(!second.is_active(7));
        assert!(second.invalidated_consumers(&first).contains(&ContainerIdentity::new(2, 1)));
    }

    #[test]
    fn nearest_and_named_targets_follow_nested_ancestor_order() {
        let mut leaf = LayoutNode::new(3);
        leaf.width = LayoutLength::fixed(1);
        let mut inner = row_root(5, 1, leaf);
        inner.id = 2;
        let mut root = row_root(10, 1, inner);
        let solved = layout(root.clone(), 10, 1);
        let queries = [
            ContainerQuery::new(
                1,
                ContainerIdentity::new(3, 1),
                ContainerQueryTarget::nearest(),
                vec![ContainerQueryPredicate::min_width(5)],
            ),
            ContainerQuery::new(
                2,
                ContainerIdentity::new(3, 1),
                ContainerQueryTarget::named("shell"),
                vec![ContainerQueryPredicate::min_width(10)],
            ),
        ];
        let containers = [
            ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell"),
            ContainerQueryContainer::new(ContainerIdentity::new(2, 1)),
        ];
        let runtime = ContainerQueryRuntime::new();
        let evaluation = runtime
            .evaluate(&solved, &containers, &queries, 1)
            .expect("nested query should evaluate");
        assert!(evaluation.is_active(1));
        assert!(evaluation.is_active(2));
        assert!(
            evaluation
                .dependencies
                .iter()
                .any(|edge| edge.query_id == 2 && edge.container.node_id == 1)
        );
        root.children[0].width = LayoutLength::fixed(3);
        let changed = layout(root, 10, 1);
        let changed_eval = runtime
            .evaluate(&changed, &containers, &queries, 1)
            .expect("changed nested query should evaluate");
        assert!(
            changed_eval.invalidated_consumers(&evaluation).contains(&ContainerIdentity::new(3, 1))
        );
    }

    #[test]
    fn generation_change_invalidates_old_container_dependencies() {
        let (child, query) = child_query(1, 1);
        let solved = layout(row_root(4, 1, child), 4, 1);
        let runtime = ContainerQueryRuntime::new();
        let old = runtime
            .evaluate(
                &solved,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[query],
                1,
            )
            .expect("old generation should evaluate");
        let mut replaced = LayoutNode::new(2);
        replaced.generation = 2;
        let replaced_layout = layout(row_root(4, 1, replaced), 4, 1);
        let mut next_query = child_query(1, 2).1;
        next_query.id = 7;
        let next = runtime
            .evaluate(
                &replaced_layout,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[next_query],
                1,
            )
            .expect("new generation should evaluate");
        assert!(next.invalidated_consumers(&old).contains(&ContainerIdentity::new(2, 2)));
    }

    #[test]
    fn oscillation_returns_fail_closed_fallback_and_diagnostic() {
        let (child, query) = child_query(4, 1);
        let initial = layout(row_root(8, 1, child), 8, 1);
        let mut runtime = ContainerQueryRuntime::with_limits(
            ContainerQueryLimits::new(4, 4, 4, 4).expect("bounded test limits"),
        )
        .expect("runtime limits should validate");
        let mut flip = false;
        let result = runtime
            .stabilize(
                initial.clone(),
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[query],
                1,
                |_evaluation| {
                    flip = !flip;
                    let width = if flip { 3 } else { 8 };
                    Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
                },
            )
            .expect("oscillation should return a fallback result");
        assert!(result.used_fallback());
        assert_eq!(
            result.diagnostic,
            Some(ContainerQueryDiagnostic::Oscillation { first_pass: 0, repeated_pass: 2 })
        );
        assert_eq!(result.passes, 3);
        assert!(result.evaluation.active_queries().is_empty());
        assert_eq!(result.layout.geometry_hash(), initial.geometry_hash());
    }

    #[test]
    fn pass_cap_returns_deterministic_fallback_without_looping() {
        let (child, query) = child_query(1, 1);
        let initial = layout(row_root(4, 1, child), 4, 1);
        let initial_geometry = initial.geometry_hash();
        let limits = ContainerQueryLimits::new(4, 4, 4, 2).expect("bounded pass limits");
        let mut runtime = ContainerQueryRuntime::with_limits(limits).expect("runtime limits");
        let result = runtime
            .stabilize(
                initial,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[query],
                1,
                |_evaluation| Ok(layout(row_root(3, 1, LayoutNode::new(2)), 3, 1)),
            )
            .expect("pass cap should return fallback");
        assert_eq!(
            result.diagnostic,
            Some(ContainerQueryDiagnostic::PassLimit { passes: 2, max_passes: 2 })
        );
        assert_eq!(result.passes, 2);
        assert_eq!(result.layout.geometry_hash(), initial_geometry);
        assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 4);
        assert!(result.evaluation.active_queries().is_empty());
    }

    #[test]
    fn longer_cycle_reports_deterministic_passes_and_initial_fallback() {
        let (child, query) = child_query(1, 1);
        let initial = layout(row_root(4, 1, child), 4, 1);
        let initial_geometry = initial.geometry_hash();
        let mut runtime = ContainerQueryRuntime::with_limits(
            ContainerQueryLimits::new(4, 4, 4, 5).expect("bounded pass limits"),
        )
        .expect("runtime limits");
        let mut pass = 0_usize;
        let result = runtime
            .stabilize(
                initial,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[query],
                1,
                |_| {
                    let width = [3, 2, 4][pass];
                    pass = pass.saturating_add(1);
                    Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
                },
            )
            .expect("cycle should return fallback");
        assert_eq!(
            result.diagnostic,
            Some(ContainerQueryDiagnostic::Cycle { first_pass: 0, repeated_pass: 3 })
        );
        assert_eq!(result.passes, 4);
        assert_eq!(result.layout.geometry_hash(), initial_geometry);
        assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 4);
        assert!(result.evaluation.active_queries().is_empty());
    }

    #[test]
    fn changed_initial_layout_cannot_reuse_same_generation_stable_fallback() {
        let (child, query) = child_query(4, 1);
        let initial = layout(row_root(8, 1, child), 8, 1);
        let mut runtime = ContainerQueryRuntime::new();
        let stable_layout = initial.clone();
        runtime
            .stabilize(
                initial,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                std::slice::from_ref(&query),
                1,
                |_| Ok::<_, ContainerQueryError>(stable_layout.clone()),
            )
            .expect("initial query should stabilize");

        let (resized_child, resized_query) = child_query(4, 1);
        let resized = layout(row_root(5, 1, resized_child), 5, 1);
        let mut flip = false;
        let result = runtime
            .stabilize(
                resized,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[resized_query],
                1,
                |_evaluation| {
                    flip = !flip;
                    let width = if flip { 3 } else { 5 };
                    Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
                },
            )
            .expect("resize oscillation should fall back");
        assert!(result.used_fallback());
        assert_eq!(result.layout.placements[0].rect.width, 5);
        assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 5);
        assert!(result.evaluation.active_queries().is_empty());
    }

    #[test]
    fn changed_active_conditions_cannot_reuse_same_geometry_stable_fallback() {
        let (child, query) = child_query(4, 1);
        let initial = layout(row_root(8, 1, child), 8, 1);
        let mut runtime = ContainerQueryRuntime::new();
        let stable_layout = initial.clone();
        runtime
            .stabilize(
                initial,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                std::slice::from_ref(&query),
                1,
                |_| Ok::<_, ContainerQueryError>(stable_layout.clone()),
            )
            .expect("initial query should stabilize");

        let mut conditioned = stable_layout;
        conditioned.active_conditions.push(String::from("wide"));
        let mut flip = false;
        let result = runtime
            .stabilize(
                conditioned,
                &[ContainerQueryContainer::new(ContainerIdentity::new(1, 1))],
                &[query],
                1,
                |_| {
                    flip = !flip;
                    let width = if flip { 3 } else { 8 };
                    Ok(layout(row_root(width, 1, LayoutNode::new(2)), width, 1))
                },
            )
            .expect("condition change should use the current request fallback");
        assert!(result.used_fallback());
        assert_eq!(result.layout.active_conditions, ["wide"]);
        assert_eq!(result.evaluation.measurements[&ContainerIdentity::new(1, 1)].width, 8);
        assert!(result.evaluation.active_queries().is_empty());
    }

    #[test]
    fn unresolved_named_search_indexes_path_and_later_container_is_invalidation() {
        let mut leaf = LayoutNode::new(3);
        leaf.width = LayoutLength::fixed(1);
        let mut inner = row_root(5, 1, leaf);
        inner.id = 2;
        let root = row_root(10, 1, inner);
        let solved = layout(root, 10, 1);
        let query = ContainerQuery::new(
            11,
            ContainerIdentity::new(3, 1),
            ContainerQueryTarget::named("shell"),
            vec![ContainerQueryPredicate::min_width(5)],
        );
        let runtime = ContainerQueryRuntime::new();
        let unresolved = runtime
            .evaluate(&solved, &[], std::slice::from_ref(&query), 1)
            .expect("unresolved named query should fail closed");
        assert!(unresolved.unresolved_queries.contains(&11));
        assert!(unresolved.dependencies.iter().any(|edge| edge.container.node_id == 1));
        assert!(unresolved.dependencies.iter().any(|edge| edge.container.node_id == 2));

        let mut capped = ContainerQueryRuntime::with_limits(
            ContainerQueryLimits::new(4, 4, 4, 1).expect("one-pass limit"),
        )
        .expect("runtime limits");
        let fallback = capped
            .stabilize(solved.clone(), &[], std::slice::from_ref(&query), 1, |_| {
                Err(ContainerQueryError::invalid("callback must not run at the cap"))
            })
            .expect("one-pass unresolved query should fail closed");
        assert!(fallback.used_fallback());
        assert!(fallback.evaluation.unresolved_queries.contains(&11));
        assert_eq!(fallback.evaluation.measurements, unresolved.measurements);
        assert_eq!(fallback.evaluation.dependencies, unresolved.dependencies);
        assert!(fallback.evaluation.active_queries().is_empty());

        let resolved = runtime
            .evaluate(
                &solved,
                &[ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell")],
                std::slice::from_ref(&query),
                1,
            )
            .expect("named query should resolve after container introduction");
        assert!(resolved.is_active(11));
        assert!(
            resolved.invalidated_consumers(&unresolved).contains(&ContainerIdentity::new(3, 1))
        );

        let nearer = runtime
            .evaluate(
                &solved,
                &[
                    ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell"),
                    ContainerQueryContainer::named(ContainerIdentity::new(2, 1), "shell"),
                ],
                std::slice::from_ref(&query),
                1,
            )
            .expect("nearer named container should resolve");
        assert!(nearer.dependencies.iter().any(|edge| edge.container.node_id == 2));
        assert!(nearer.invalidated_consumers(&resolved).contains(&ContainerIdentity::new(3, 1)));
    }

    #[test]
    fn nearest_introduction_and_reparenting_invalidate_the_consumer() {
        let mut leaf = LayoutNode::new(3);
        leaf.width = LayoutLength::fixed(1);
        let mut inner = row_root(5, 1, leaf.clone());
        inner.id = 2;
        let nested = layout(row_root(10, 1, inner.clone()), 10, 1);
        let query = ContainerQuery::new(
            12,
            ContainerIdentity::new(3, 1),
            ContainerQueryTarget::nearest(),
            vec![ContainerQueryPredicate::min_width(1)],
        );
        let runtime = ContainerQueryRuntime::new();
        let unresolved = runtime
            .evaluate(&nested, &[], std::slice::from_ref(&query), 1)
            .expect("nearest query should be unresolved without declarations");
        let containers = [
            ContainerQueryContainer::new(ContainerIdentity::new(1, 1)),
            ContainerQueryContainer::new(ContainerIdentity::new(2, 1)),
        ];
        let resolved = runtime
            .evaluate(&nested, &containers, std::slice::from_ref(&query), 1)
            .expect("nearest query should resolve after declaration");
        assert!(resolved.invalidated_consumers(&unresolved).contains(&query.consumer));

        inner.children.clear();
        let mut reparented_root = row_root(10, 1, inner);
        reparented_root.children.push(leaf);
        let reparented = layout(reparented_root, 10, 1);
        let moved = runtime
            .evaluate(&reparented, &containers, std::slice::from_ref(&query), 1)
            .expect("reparented query should resolve against the root");
        assert!(moved.invalidated_consumers(&resolved).contains(&query.consumer));
        assert!(moved.dependencies.iter().any(|edge| {
            edge.query_id == query.id
                && edge.container.node_id == 1
                && edge.kind == ContainerQueryDependencyKind::Size
        }));
    }

    #[test]
    fn unselected_ancestor_resize_does_not_invalidate_named_or_identity_queries() {
        let mut leaf = LayoutNode::new(3);
        leaf.width = LayoutLength::fixed(1);
        let mut inner = row_root(5, 1, leaf.clone());
        inner.id = 2;
        let initial = layout(row_root(10, 1, inner), 10, 1);
        let queries = [
            ContainerQuery::new(
                13,
                ContainerIdentity::new(3, 1),
                ContainerQueryTarget::named("shell"),
                vec![ContainerQueryPredicate::min_width(10)],
            ),
            ContainerQuery::new(
                14,
                ContainerIdentity::new(3, 1),
                ContainerQueryTarget::identity(ContainerIdentity::new(1, 1)),
                vec![ContainerQueryPredicate::min_width(10)],
            ),
        ];
        let containers = [
            ContainerQueryContainer::named(ContainerIdentity::new(1, 1), "shell"),
            ContainerQueryContainer::named(ContainerIdentity::new(2, 1), "panel"),
        ];
        let runtime = ContainerQueryRuntime::new();
        let first = runtime
            .evaluate(&initial, &containers, &queries, 1)
            .expect("queries should resolve to the root");

        let mut resized_inner = row_root(3, 1, leaf);
        resized_inner.id = 2;
        let resized = layout(row_root(10, 1, resized_inner), 10, 1);
        let second = runtime
            .evaluate(&resized, &containers, &queries, 1)
            .expect("resized unselected ancestor should remain inspectable");
        assert_ne!(first.measurements, second.measurements);
        assert!(second.dependencies.invalidated(&[ContainerIdentity::new(2, 1)]).is_empty());
        assert_eq!(
            second.dependencies.invalidated(&[ContainerIdentity::new(1, 1)]),
            [ContainerIdentity::new(3, 1)].into_iter().collect()
        );
        assert!(second.invalidated_consumers(&first).is_empty());
    }

    #[test]
    fn public_measurement_boundaries_reject_malformed_layouts_and_placements() {
        let solved = layout(row_root(4, 1, LayoutNode::new(2)), 4, 1);
        let container = ContainerQueryContainer::new(ContainerIdentity::new(1, 1));

        let mut malformed_layout = solved.clone();
        malformed_layout.placements[1].generation = 0;
        assert_eq!(
            container
                .measure(&malformed_layout)
                .expect_err("the complete public layout must be validated")
                .kind(),
            ContainerQueryErrorKind::InvalidInput
        );

        let mut malformed_placement = solved.placements[0];
        malformed_placement.content_rect.width = MAX_LAYOUT_DIMENSION.saturating_add(1);
        assert_eq!(
            ContainerQueryMeasurement::from_placement(&malformed_placement, None)
                .expect_err("standalone placement geometry must be bounded")
                .kind(),
            ContainerQueryErrorKind::LimitExceeded
        );
    }

    #[test]
    fn public_layout_validation_enforces_retained_overlay_and_preorder_contracts() {
        let solved = layout(LayoutNode::new(1), 4, 1);
        let root = solved.placements[0];

        let mut retained = Vec::with_capacity(MAX_CONTAINER_QUERY_CONTAINERS.saturating_add(1));
        for source_order in 0..=MAX_CONTAINER_QUERY_CONTAINERS {
            retained.push(LayoutPlacement {
                id: u64::try_from(source_order).unwrap_or(u64::MAX).saturating_add(1),
                owner_id: (source_order != 0).then_some(1),
                source_order,
                ..root
            });
        }
        let overfull_retained = LayoutResult {
            viewport: solved.viewport,
            placements: retained,
            active_conditions: Vec::new(),
        };
        assert_eq!(
            ContainerQueryRuntime::new()
                .evaluate(&overfull_retained, &[], &[], 1)
                .expect_err("retained placement count must be bounded independently")
                .kind(),
            ContainerQueryErrorKind::LimitExceeded
        );

        let mut request =
            LayoutRequest::new(LayoutViewport { columns: 4, rows: 1 }, LayoutNode::new(1));
        request.overlays.push(LayoutOverlay {
            id: 2,
            owner_id: 1,
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            z_index: 1,
            clip_to_owner: false,
        });
        let with_overlay =
            LayoutAdapter::new().solve(&request).expect("overlay fixture should solve");
        ContainerQueryRuntime::new()
            .evaluate(&with_overlay, &[], &[], 1)
            .expect("valid solved overlay layout should be admitted");
        let overlay = with_overlay.placements[1];
        let mut overlays = vec![root];
        for offset in 0..=MAX_CONTAINER_QUERY_CONTAINERS {
            let source_order = offset.saturating_add(1);
            overlays.push(LayoutPlacement {
                id: u64::try_from(source_order).unwrap_or(u64::MAX).saturating_add(1),
                source_order,
                ..overlay
            });
        }
        let overfull_overlays = LayoutResult {
            viewport: solved.viewport,
            placements: overlays,
            active_conditions: Vec::new(),
        };
        assert_eq!(
            ContainerQueryRuntime::new()
                .evaluate(&overfull_overlays, &[], &[], 1)
                .expect_err("overlay placement count must be bounded independently")
                .kind(),
            ContainerQueryErrorKind::LimitExceeded
        );

        let mut malformed_overlay = with_overlay;
        malformed_overlay.placements[1].generation = 2;
        assert_eq!(
            ContainerQueryRuntime::new()
                .evaluate(&malformed_overlay, &[], &[], 1)
                .expect_err("overlay generation must match the solved contract")
                .kind(),
            ContainerQueryErrorKind::InvalidInput
        );

        let mut malformed_preorder = LayoutResult {
            viewport: solved.viewport,
            placements: vec![root; 4],
            active_conditions: Vec::new(),
        };
        for (source_order, placement) in malformed_preorder.placements.iter_mut().enumerate() {
            placement.id = u64::try_from(source_order).unwrap_or(u64::MAX).saturating_add(1);
            placement.owner_id = match source_order {
                0 => None,
                1 | 2 => Some(1),
                _ => Some(2),
            };
            placement.source_order = source_order;
        }
        assert_eq!(
            ContainerQueryRuntime::new()
                .evaluate(&malformed_preorder, &[], &[], 1)
                .expect_err("ownership must agree with preorder traversal")
                .kind(),
            ContainerQueryErrorKind::InvalidInput
        );
    }

    #[test]
    fn fractional_scroll_viewport_retains_its_local_scroll_range() {
        let mut wide_child = row_root(3, 1, LayoutNode::new(4));
        wide_child.id = 3;
        let mut overflow_child = row_root(1, 1, wide_child);
        overflow_child.id = 2;
        overflow_child.overflow = LayoutOverflow::Scroll;
        overflow_child.scroll.columns = 2;
        let mut fractional_root = row_root(2, 1, overflow_child);
        fractional_root.justify = LayoutJustify::Center;
        let fractional = layout(fractional_root, 2, 1);
        let placement = fractional
            .placements
            .iter()
            .find(|placement| placement.id == 2)
            .expect("fractional scroll placement");
        assert_eq!(placement.content_rect.width, 2);
        assert_eq!(placement.scroll_extent.width, 4);
        assert_eq!(placement.scroll_offset.columns, 2);
        ContainerQueryRuntime::new()
            .evaluate(&fractional, &[], &[], 1)
            .expect("fractional local scroll viewport should remain valid");
    }

    #[test]
    fn public_layout_validation_rejects_incoherent_clip_extent_and_offsets() {
        let runtime = ContainerQueryRuntime::new();
        let mut outside_viewport = layout(row_root(5, 1, LayoutNode::new(2)), 4, 1);
        outside_viewport.placements[0].clipped_rect =
            Some(crate::LayoutRect { x: 4, y: 0, width: 1, height: 1 });

        let solved = layout(row_root(4, 1, LayoutNode::new(2)), 4, 1);
        let mut undersized_extent = solved.clone();
        undersized_extent.placements[0].scroll_extent.width = 3;

        let mut disabled_offset = solved.clone();
        disabled_offset.placements[0].scroll_axes.columns = false;
        disabled_offset.placements[0].scroll_extent.width = 5;
        disabled_offset.placements[0].scroll_offset.columns = 1;

        let mut excessive_offset = solved;
        excessive_offset.placements[0].scroll_axes.columns = true;
        excessive_offset.placements[0].scroll_extent.width = 5;
        excessive_offset.placements[0].scroll_offset.columns = 2;

        for (malformed, expected) in [
            (outside_viewport, "clip must stay inside the viewport"),
            (undersized_extent, "extent must cover the content viewport"),
            (disabled_offset, "disabled axes must have zero offsets"),
            (excessive_offset, "enabled offsets must fit the scroll range"),
        ] {
            assert_eq!(
                runtime.evaluate(&malformed, &[], &[], 1).expect_err(expected).kind(),
                ContainerQueryErrorKind::InvalidInput
            );
        }
    }

    #[test]
    fn malformed_public_layout_is_rejected_before_query_maps() {
        let mut malformed = layout(LayoutNode::new(1), 4, 1);
        malformed.placements[0].generation = 0;
        let error = ContainerQueryRuntime::new()
            .evaluate(&malformed, &[], &[], 1)
            .expect_err("zero placement generation must be rejected");
        assert_eq!(error.kind(), ContainerQueryErrorKind::InvalidInput);
    }
}
