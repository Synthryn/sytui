//! Fixed-point evaluation of container queries: dependencies, passes and cycle diagnostics.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use crate::{LayoutPlacement, LayoutResult, LayoutSize, MAX_LAYOUT_DIMENSION};

use super::model::{
    ContainerIdentity, ContainerQuery, ContainerQueryContainer, ContainerQueryLimits,
    ContainerQueryMeasurement, ContainerQueryPredicate, ContainerQueryTarget,
};
use super::parsing::{
    LayoutIdentity, ancestors_of, layout_identity, placements_by_id, resolve_target,
};
use super::validation::ContainerQueryError;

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
    #[must_use]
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
    #[must_use]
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
#[non_exhaustive]
pub enum ContainerQueryDiagnostic {
    /// A non-consecutive state repeated.
    Cycle {
        /// Pass on which the repeating state first appeared.
        first_pass: usize,
        /// Pass on which the state repeated.
        repeated_pass: usize,
    },
    /// A two-state oscillation repeated.
    Oscillation {
        /// Pass on which the oscillating state first appeared.
        first_pass: usize,
        /// Pass on which the state repeated.
        repeated_pass: usize,
    },
    /// The explicit pass cap was reached.
    PassLimit {
        /// Passes performed.
        passes: usize,
        /// Configured pass cap.
        max_passes: usize,
    },
}

impl ContainerQueryDiagnostic {
    /// Return a stable diagnostic message.
    #[must_use]
    pub fn message(self) -> String {
        self.to_string()
    }
}

impl fmt::Display for ContainerQueryDiagnostic {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Cycle { first_pass, repeated_pass } => write!(
                f,
                "container-query cycle repeated state from pass {first_pass} at pass {repeated_pass}"
            ),
            Self::Oscillation { first_pass, repeated_pass } => write!(
                f,
                "container-query oscillation repeated state from pass {first_pass} at pass {repeated_pass}"
            ),
            Self::PassLimit { passes, max_passes } => write!(
                f,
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
        let (measured, measurements) = measure_containers(containers, &placements)?;
        let mut outcome = QueryOutcome::default();
        for query in queries_by_id(queries, self.limits)?.values() {
            outcome.record(query, &placements, &measured)?;
        }
        Ok(ContainerQueryEvaluation {
            generation,
            measurements,
            active_predicates: outcome.active_predicates,
            dependencies: outcome.dependencies,
            unresolved_queries: outcome.unresolved_queries,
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
        if let Some(stable) = &self.stable
            && stable.generation == generation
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

type Placements<'a> = BTreeMap<u64, &'a LayoutPlacement>;
type Measured = BTreeMap<ContainerIdentity, ContainerQueryMeasurement>;

/// Measures every container's inner viewport; a container may appear once.
fn measure_containers(
    containers: &[ContainerQueryContainer],
    placements: &Placements<'_>,
) -> Result<(Measured, BTreeMap<ContainerIdentity, LayoutSize>), ContainerQueryError> {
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
    Ok((measured, measurements))
}

/// The validated queries by id; an id may appear once.
fn queries_by_id(
    queries: &[ContainerQuery],
    limits: ContainerQueryLimits,
) -> Result<BTreeMap<u64, &ContainerQuery>, ContainerQueryError> {
    let mut ordered_queries = BTreeMap::new();
    for query in queries {
        query.validate(limits)?;
        if ordered_queries.insert(query.id, query).is_some() {
            return Err(ContainerQueryError::invalid(format!(
                "container query {} is duplicated",
                query.id
            )));
        }
    }
    Ok(ordered_queries)
}

/// What the queries resolved to, accumulated query by query in id order.
#[derive(Default)]
struct QueryOutcome {
    dependencies: ContainerQueryDependencies,
    active_predicates: BTreeMap<u64, BTreeSet<ContainerQueryPredicate>>,
    unresolved_queries: BTreeSet<u64>,
}

impl QueryOutcome {
    fn record(
        &mut self,
        query: &ContainerQuery,
        placements: &Placements<'_>,
        measured: &Measured,
    ) -> Result<(), ContainerQueryError> {
        self.dependencies.insert_query(query);
        let consumer = placements.get(&query.consumer.node_id).ok_or_else(|| {
            ContainerQueryError::missing(format!(
                "query consumer {} is absent from the solved layout",
                query.consumer.node_id
            ))
        })?;
        if consumer.is_overlay {
            return Err(ContainerQueryError::invalid("overlays cannot consume container queries"));
        }
        if consumer.generation != query.consumer.generation {
            return Err(ContainerQueryError::stale(format!(
                "query consumer {} has generation {}, expected {}",
                query.consumer.node_id, consumer.generation, query.consumer.generation
            )));
        }
        let ancestors = ancestors_of(consumer, placements)?;
        let resolution = resolve_target(&query.target, &ancestors, measured);
        for ancestor in &resolution.inspected {
            self.dependencies.insert(ContainerQueryDependency {
                query_id: query.id,
                consumer: query.consumer,
                container: *ancestor,
                kind: ContainerQueryDependencyKind::Nesting,
            });
            if matches!(query.target, ContainerQueryTarget::Named(_)) {
                self.dependencies.insert(ContainerQueryDependency {
                    query_id: query.id,
                    consumer: query.consumer,
                    container: *ancestor,
                    kind: ContainerQueryDependencyKind::Name,
                });
            }
        }
        let Some(target) = resolution.selected else {
            self.unresolved_queries.insert(query.id);
            return Ok(());
        };
        self.dependencies.insert(ContainerQueryDependency {
            query_id: query.id,
            consumer: query.consumer,
            container: target,
            kind: ContainerQueryDependencyKind::Size,
        });
        self.dependencies.insert(ContainerQueryDependency {
            query_id: query.id,
            consumer: query.consumer,
            container: target,
            kind: ContainerQueryDependencyKind::Generation,
        });
        let size =
            measured.get(&target).map(|measurement| measurement.inner_size).ok_or_else(|| {
                ContainerQueryError::missing("resolved query container measurement is missing")
            })?;
        let predicates: BTreeSet<_> = query.predicates.iter().copied().collect();
        if query.predicates.iter().all(|predicate| predicate.matches(size)) {
            self.active_predicates.insert(query.id, predicates);
        }
        Ok(())
    }
}
