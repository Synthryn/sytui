//! Deterministic residency for renderer-neutral graphics resources.
//!
//! The engine owns this policy, not terminal identifiers. A reconciliation
//! returns terminal-placement deletion intents separately from
//! application-resource reclamation so a backend can order those operations.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::{
    GraphicsBudget, GraphicsBudgetError, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, PaintResourceRef,
};

/// Default number of reconciliations for which an unused resource stays warm.
pub const DEFAULT_GRAPHICS_EVICTION_GRACE_FRAMES: u64 = 2;
/// Maximum configurable grace window for a graphics resource.
pub const MAX_GRAPHICS_EVICTION_GRACE_FRAMES: u64 = 1_024;

/// Bounded grace policy for hidden graphics resources.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsEvictionPolicy {
    grace_frames: u64,
}

impl GraphicsEvictionPolicy {
    /// Construct a policy with an explicit grace window. Zero is valid.
    ///
    /// # Errors
    ///
    /// Returns an error when `grace_frames` exceeds the engine bound.
    pub const fn new(grace_frames: u64) -> Result<Self, GraphicsEvictionError> {
        if grace_frames > MAX_GRAPHICS_EVICTION_GRACE_FRAMES {
            return Err(GraphicsEvictionError::InvalidGrace {
                actual: grace_frames,
                maximum: MAX_GRAPHICS_EVICTION_GRACE_FRAMES,
            });
        }
        Ok(Self { grace_frames })
    }

    /// Return the number of warm reconciliations.
    #[must_use]
    pub const fn grace_frames(self) -> u64 {
        self.grace_frames
    }
}

impl Default for GraphicsEvictionPolicy {
    fn default() -> Self {
        Self { grace_frames: DEFAULT_GRAPHICS_EVICTION_GRACE_FRAMES }
    }
}

/// Stable graphics eviction failure classification.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum GraphicsEvictionErrorKind {
    /// The grace window is outside its bound.
    InvalidGrace,
    /// The configured graphics budget rejected retained state.
    Budget,
    /// The input graphics plan is malformed or stale.
    Plan,
    /// A reconciliation moved backwards in its epoch.
    StaleEpoch,
    /// A resource identity is not retained.
    MissingResource,
    /// A release has no matching active reference.
    ReferenceUnderflow,
    /// A resource identity was reused with different content.
    IdentityCollision,
    /// The epoch namespace is exhausted.
    EpochOverflow,
}

/// Error returned by graphics residency reconciliation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GraphicsEvictionError {
    /// The grace window exceeds the engine bound.
    InvalidGrace { actual: u64, maximum: u64 },
    /// A retained resource, placement, or byte total exceeds the budget.
    Budget(GraphicsBudgetError),
    /// The graphics plan cannot be reconciled.
    Plan(GraphicsFramePlanError),
    /// The requested epoch precedes the current epoch.
    StaleEpoch { current: u64, requested: u64 },
    /// No resource with this identity is retained.
    MissingResource { resource: PaintResourceRef },
    /// A release was requested without an outstanding application reference.
    ReferenceUnderflow { resource: PaintResourceRef },
    /// A resource identity was reused with different content.
    IdentityCollision { resource: PaintResourceRef },
    /// The reconciliation epoch cannot advance.
    EpochOverflow,
}

impl GraphicsEvictionError {
    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> GraphicsEvictionErrorKind {
        match self {
            Self::InvalidGrace { .. } => GraphicsEvictionErrorKind::InvalidGrace,
            Self::Budget(_) => GraphicsEvictionErrorKind::Budget,
            Self::Plan(_) => GraphicsEvictionErrorKind::Plan,
            Self::StaleEpoch { .. } => GraphicsEvictionErrorKind::StaleEpoch,
            Self::MissingResource { .. } => GraphicsEvictionErrorKind::MissingResource,
            Self::ReferenceUnderflow { .. } => GraphicsEvictionErrorKind::ReferenceUnderflow,
            Self::IdentityCollision { .. } => GraphicsEvictionErrorKind::IdentityCollision,
            Self::EpochOverflow => GraphicsEvictionErrorKind::EpochOverflow,
        }
    }

    /// Return the structured budget failure, if budget pressure caused this error.
    #[must_use]
    pub const fn budget_error(&self) -> Option<GraphicsBudgetError> {
        match self {
            Self::Budget(error) => Some(*error),
            Self::InvalidGrace { .. }
            | Self::Plan(_)
            | Self::StaleEpoch { .. }
            | Self::MissingResource { .. }
            | Self::ReferenceUnderflow { .. }
            | Self::IdentityCollision { .. }
            | Self::EpochOverflow => None,
        }
    }
}

impl fmt::Display for GraphicsEvictionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidGrace { actual, maximum } => {
                write!(formatter, "graphics eviction grace {actual} exceeds maximum {maximum}")
            }
            Self::Budget(error) => error.fmt(formatter),
            Self::Plan(error) => error.fmt(formatter),
            Self::StaleEpoch { current, requested } => write!(
                formatter,
                "graphics eviction epoch {requested} is older than current epoch {current}"
            ),
            Self::MissingResource { resource } => {
                write!(formatter, "graphics resource {resource:?} is not retained")
            }
            Self::ReferenceUnderflow { resource } => {
                write!(formatter, "graphics resource {resource:?} reference count underflowed")
            }
            Self::IdentityCollision { resource } => {
                write!(formatter, "graphics resource {resource:?} identity collides")
            }
            Self::EpochOverflow => formatter.write_str("graphics eviction epoch overflowed"),
        }
    }
}

impl std::error::Error for GraphicsEvictionError {}

impl From<GraphicsBudgetError> for GraphicsEvictionError {
    fn from(error: GraphicsBudgetError) -> Self {
        Self::Budget(error)
    }
}

impl From<GraphicsFramePlanError> for GraphicsEvictionError {
    fn from(error: GraphicsFramePlanError) -> Self {
        Self::Plan(error)
    }
}

/// Snapshot of one retained resource.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsResidencyResource {
    resource: PaintResourceRef,
    bytes: usize,
    references: usize,
    visible: bool,
    last_used: u64,
    hidden_since: Option<u64>,
}

impl GraphicsResidencyResource {
    /// Return the renderer-neutral resource identity.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        self.resource
    }
    /// Return the retained byte count.
    #[must_use]
    pub const fn bytes(self) -> usize {
        self.bytes
    }
    /// Return active application references.
    #[must_use]
    pub const fn references(self) -> usize {
        self.references
    }
    /// Return whether a placement or explicit visibility protects this resource.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible
    }
    /// Return the last reconciliation epoch that used this resource.
    #[must_use]
    pub const fn last_used(self) -> u64 {
        self.last_used
    }
    /// Return when the resource became hidden, if known.
    #[must_use]
    pub const fn hidden_since(self) -> Option<u64> {
        self.hidden_since
    }
    /// Return whether this resource is protected from eviction.
    #[must_use]
    pub const fn is_protected(self) -> bool {
        self.visible || self.references != 0
    }
}

/// Intent to delete one terminal placement.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsTerminalPlacementDeletion {
    placement: GraphicsFramePlacement,
}

impl GraphicsTerminalPlacementDeletion {
    /// Return the placement that a terminal adapter should delete.
    #[must_use]
    pub const fn placement(self) -> GraphicsFramePlacement {
        self.placement
    }
    /// Return the stable placement identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.placement.id()
    }
    /// Return the resource formerly displayed by this placement.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        self.placement.resource()
    }
}

/// Intent to release an application-owned graphics resource.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsResourceReclaim {
    resource: PaintResourceRef,
    bytes: usize,
}

impl GraphicsResourceReclaim {
    /// Return the resource that can be reclaimed.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        self.resource
    }
    /// Return bytes that become reclaimable.
    #[must_use]
    pub const fn bytes(self) -> usize {
        self.bytes
    }
}

/// Results produced by one reconciliation or pressure pass.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct GraphicsEvictionResult {
    epoch: u64,
    terminal_deletions: Vec<GraphicsTerminalPlacementDeletion>,
    resource_reclaims: Vec<GraphicsResourceReclaim>,
}

impl GraphicsEvictionResult {
    /// Return the epoch represented by this result.
    #[must_use]
    pub const fn epoch(&self) -> u64 {
        self.epoch
    }
    /// Return terminal deletion intents in stable placement-id order.
    #[must_use]
    pub fn terminal_deletions(&self) -> &[GraphicsTerminalPlacementDeletion] {
        &self.terminal_deletions
    }
    /// Return application-resource reclamation intents in stable resource order.
    #[must_use]
    pub fn resource_reclaims(&self) -> &[GraphicsResourceReclaim] {
        &self.resource_reclaims
    }
    /// Return whether this pass produced no cleanup intents.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.terminal_deletions.is_empty() && self.resource_reclaims.is_empty()
    }
}

/// Current bounded residency and cumulative cleanup counters.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct GraphicsEvictionStats {
    /// Number of retained application resources.
    pub resources: usize,
    /// Number of active terminal placements.
    pub placements: usize,
    /// Total retained resource bytes.
    pub bytes: usize,
    /// Number of visible retained resources.
    pub visible: usize,
    /// Number of active application references.
    pub references: usize,
    /// Number of resources reclaimed by pressure.
    pub evictions: usize,
    /// Number of terminal placement deletion intents emitted.
    pub terminal_deletions: usize,
    /// Number of application-resource reclamation intents emitted.
    pub resource_reclaims: usize,
}

#[derive(Clone, Debug)]
struct ResourceEntry {
    bytes: usize,
    width: u32,
    height: u32,
    references: usize,
    explicit_visible: bool,
    last_used: u64,
    hidden_since: Option<u64>,
}

#[derive(Clone, Copy, Debug)]
struct PlacementEntry {
    placement: GraphicsFramePlacement,
}

/// Bounded, renderer-neutral graphics residency with deterministic eviction.
///
/// The manager stores resource metadata only. Payload ownership remains with
/// the frame or backend ledger that supplied the plan.
#[derive(Clone, Debug)]
pub struct GraphicsEvictionManager {
    budget: GraphicsBudget,
    policy: GraphicsEvictionPolicy,
    epoch: u64,
    resources: BTreeMap<PaintResourceRef, ResourceEntry>,
    placements: BTreeMap<u64, PlacementEntry>,
    totals: GraphicsEvictionStats,
}

impl Default for GraphicsEvictionManager {
    fn default() -> Self {
        Self {
            budget: GraphicsBudget::default_budget(),
            policy: GraphicsEvictionPolicy::default(),
            epoch: 0,
            resources: BTreeMap::new(),
            placements: BTreeMap::new(),
            totals: GraphicsEvictionStats::default(),
        }
    }
}

impl GraphicsEvictionManager {
    /// Construct an empty manager under `budget`.
    ///
    /// # Errors
    ///
    /// Returns an error when `budget` is invalid.
    pub fn new(budget: GraphicsBudget) -> Result<Self, GraphicsEvictionError> {
        Self::with_policy(budget, GraphicsEvictionPolicy::default())
    }

    /// Construct an empty manager with a grace policy.
    ///
    /// # Errors
    ///
    /// Returns an error when `budget` or `policy` is invalid.
    pub fn with_policy(
        budget: GraphicsBudget,
        policy: GraphicsEvictionPolicy,
    ) -> Result<Self, GraphicsEvictionError> {
        budget.validate()?;
        GraphicsEvictionPolicy::new(policy.grace_frames)?;
        Ok(Self { budget, policy, ..Self::default() })
    }

    /// Return the configured graphics budget.
    #[must_use]
    pub const fn budget(&self) -> GraphicsBudget {
        self.budget
    }
    /// Return the configured grace policy.
    #[must_use]
    pub const fn policy(&self) -> GraphicsEvictionPolicy {
        self.policy
    }
    /// Return the current reconciliation epoch.
    #[must_use]
    pub const fn epoch(&self) -> u64 {
        self.epoch
    }

    /// Return current bounded accounting and cumulative cleanup counters.
    #[must_use]
    pub fn stats(&self) -> GraphicsEvictionStats {
        let mut stats = self.totals;
        stats.resources = self.resources.len();
        stats.placements = self.placements.len();
        stats.bytes =
            self.resources.values().fold(0, |total, entry| total.saturating_add(entry.bytes));
        stats.visible =
            self.resources.keys().filter(|resource| self.resource_is_visible(**resource)).count();
        stats.references =
            self.resources.values().fold(0, |total, entry| total.saturating_add(entry.references));
        stats
    }

    /// Return retained metadata in stable resource order.
    pub fn resources(&self) -> impl Iterator<Item = GraphicsResidencyResource> + '_ {
        self.resources.iter().map(|(resource, entry)| GraphicsResidencyResource {
            resource: *resource,
            bytes: entry.bytes,
            references: entry.references,
            visible: self.resource_is_visible(*resource),
            last_used: entry.last_used,
            hidden_since: entry.hidden_since,
        })
    }

    /// Return active placements in stable placement-id order.
    pub fn placements(&self) -> impl Iterator<Item = GraphicsFramePlacement> + '_ {
        self.placements.values().map(|entry| entry.placement)
    }

    /// Retain one active application reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is missing or its count overflows.
    pub fn retain(&mut self, resource: PaintResourceRef) -> Result<(), GraphicsEvictionError> {
        let epoch = self.epoch;
        let entry = self
            .resources
            .get_mut(&resource)
            .ok_or(GraphicsEvictionError::MissingResource { resource })?;
        entry.references = entry.references.checked_add(1).ok_or(GraphicsEvictionError::Budget(
            GraphicsBudgetError::ResourceLimitExceeded {
                actual: usize::MAX,
                maximum: self.budget.max_resources,
            },
        ))?;
        entry.last_used = epoch;
        entry.hidden_since = None;
        Ok(())
    }

    /// Release one active application reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is missing or has no reference.
    pub fn release(&mut self, resource: PaintResourceRef) -> Result<(), GraphicsEvictionError> {
        let placement_uses_resource = self.placement_uses_resource(resource);
        let epoch = self.epoch;
        let entry = self
            .resources
            .get_mut(&resource)
            .ok_or(GraphicsEvictionError::MissingResource { resource })?;
        if entry.references == 0 {
            return Err(GraphicsEvictionError::ReferenceUnderflow { resource });
        }
        entry.references -= 1;
        if entry.references == 0 && !entry.explicit_visible && !placement_uses_resource {
            entry.hidden_since = Some(epoch);
        }
        Ok(())
    }

    /// Mark a resource explicitly visible or hidden without changing references.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is missing.
    pub fn set_visible(
        &mut self,
        resource: PaintResourceRef,
        visible: bool,
    ) -> Result<(), GraphicsEvictionError> {
        let placement_uses_resource = self.placement_uses_resource(resource);
        let epoch = self.epoch;
        let entry = self
            .resources
            .get_mut(&resource)
            .ok_or(GraphicsEvictionError::MissingResource { resource })?;
        entry.explicit_visible = visible;
        if visible {
            entry.hidden_since = None;
        } else if entry.references == 0 && !placement_uses_resource {
            entry.hidden_since.get_or_insert(epoch);
        }
        Ok(())
    }

    /// Reconcile one frame at the next deterministic epoch.
    ///
    /// # Errors
    ///
    /// Returns an error when the plan is malformed or protected content
    /// prevents the configured budget from being met.
    pub fn reconcile(
        &mut self,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let epoch = self.epoch.checked_add(1).ok_or(GraphicsEvictionError::EpochOverflow)?;
        self.reconcile_at(epoch, plan)
    }

    /// Reconcile one frame at an explicit monotonic epoch.
    ///
    /// Equal epochs are idempotent; older epochs are rejected.
    ///
    /// # Errors
    ///
    /// Returns an error when the epoch is stale, the plan is malformed, or
    /// protected content prevents the configured budget from being met.
    pub fn reconcile_at(
        &mut self,
        epoch: u64,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        if epoch < self.epoch {
            return Err(GraphicsEvictionError::StaleEpoch {
                current: self.epoch,
                requested: epoch,
            });
        }
        plan.validate().map_err(GraphicsEvictionError::Plan)?;
        let mut candidate = self.clone();
        let result = candidate.apply_plan(epoch, plan)?;
        *self = candidate;
        Ok(result)
    }

    /// Run pressure cleanup without changing the epoch.
    ///
    /// # Errors
    ///
    /// Returns an error when protected content prevents the configured budget
    /// from being met.
    pub fn evict(&mut self) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let mut candidate = self.clone();
        let mut result = GraphicsEvictionResult { epoch: self.epoch, ..Default::default() };
        candidate.enforce_budget(&mut result)?;
        result.resource_reclaims.sort_by_key(|reclaim| reclaim.resource);
        candidate.record_result(&result);
        *self = candidate;
        Ok(result)
    }

    fn apply_plan(
        &mut self,
        epoch: u64,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        self.epoch = epoch;
        let mut result = GraphicsEvictionResult { epoch, ..Default::default() };
        let incoming = plan
            .resources()
            .iter()
            .map(|resource| (resource.resource(), resource))
            .collect::<BTreeMap<_, _>>();
        for (identity, resource) in &incoming {
            self.budget
                .check_resource(resource.width(), resource.height(), resource.byte_len())
                .map_err(GraphicsEvictionError::Budget)?;
            if let Some(existing) = self.resources.get(identity) {
                if existing.width != resource.width()
                    || existing.height != resource.height()
                    || existing.bytes != resource.byte_len()
                {
                    return Err(GraphicsEvictionError::IdentityCollision { resource: *identity });
                }
            } else {
                self.resources.insert(
                    *identity,
                    ResourceEntry {
                        bytes: resource.byte_len(),
                        width: resource.width(),
                        height: resource.height(),
                        references: 0,
                        explicit_visible: false,
                        last_used: epoch,
                        hidden_since: None,
                    },
                );
            }
            if let Some(entry) = self.resources.get_mut(identity) {
                entry.last_used = epoch;
                entry.hidden_since = None;
            }
        }

        let desired = plan
            .placements()
            .iter()
            .filter(|placement| placement.is_visible())
            .map(|placement| (placement.id(), *placement))
            .collect::<BTreeMap<_, _>>();
        let previous_visible_resources = self
            .placements
            .values()
            .map(|entry| entry.placement.resource())
            .collect::<BTreeSet<_>>();
        let old_ids = self.placements.keys().copied().collect::<Vec<_>>();
        for id in old_ids {
            let Some(old) = self.placements.get(&id).copied() else { continue };
            if desired.get(&id).is_none_or(|next| *next != old.placement) {
                result
                    .terminal_deletions
                    .push(GraphicsTerminalPlacementDeletion { placement: old.placement });
                self.placements.remove(&id);
            }
        }
        for (id, placement) in desired {
            self.placements.insert(id, PlacementEntry { placement });
            if let Some(entry) = self.resources.get_mut(&placement.resource()) {
                entry.last_used = epoch;
                entry.hidden_since = None;
            }
        }
        let visible_resources = self
            .placements
            .values()
            .map(|entry| entry.placement.resource())
            .collect::<BTreeSet<_>>();
        for (identity, entry) in &mut self.resources {
            let visible = entry.explicit_visible || visible_resources.contains(identity);
            if visible || entry.references != 0 {
                entry.hidden_since = None;
            } else if previous_visible_resources.contains(identity)
                || !incoming.contains_key(identity)
            {
                entry.hidden_since.get_or_insert(epoch);
            }
        }
        self.budget
            .check_placements(self.placements.len())
            .map_err(GraphicsEvictionError::Budget)?;
        self.enforce_budget(&mut result)?;
        result.terminal_deletions.sort_by_key(|deletion| deletion.id());
        result.resource_reclaims.sort_by_key(|reclaim| reclaim.resource);
        self.record_result(&result);
        Ok(result)
    }

    fn enforce_budget(
        &mut self,
        result: &mut GraphicsEvictionResult,
    ) -> Result<(), GraphicsEvictionError> {
        let mut bytes = self.resident_bytes()?;
        let over_budget = |resources: usize, bytes: usize, budget: GraphicsBudget| {
            resources > budget.max_resources
                || resources > budget.max_surfaces
                || bytes > budget.max_decoded_bytes
        };
        let mut candidates = self
            .resources
            .iter()
            .filter_map(|(identity, entry)| {
                let visible = entry.explicit_visible || self.placement_uses_resource(*identity);
                let expired = entry.hidden_since.is_some_and(|hidden| {
                    self.epoch.saturating_sub(hidden) >= self.policy.grace_frames
                });
                (!visible && entry.references == 0 && expired).then_some((
                    *identity,
                    entry.last_used,
                    entry.hidden_since,
                ))
            })
            .collect::<Vec<_>>();
        // Oldest hidden content wins; the complete identity is the tie-breaker.
        candidates.sort_by_key(|(identity, last_used, hidden_since)| {
            (hidden_since.unwrap_or(*last_used), *last_used, *identity)
        });
        let mut index = 0;
        while over_budget(self.resources.len(), bytes, self.budget) || index < candidates.len() {
            let Some((identity, _, _)) = candidates.get(index).copied() else {
                if self.resources.len() > self.budget.max_resources {
                    return Err(GraphicsEvictionError::Budget(
                        GraphicsBudgetError::ResourceLimitExceeded {
                            actual: self.resources.len(),
                            maximum: self.budget.max_resources,
                        },
                    ));
                }
                if self.resources.len() > self.budget.max_surfaces {
                    return Err(GraphicsEvictionError::Budget(
                        GraphicsBudgetError::SurfaceLimitExceeded {
                            actual: self.resources.len(),
                            maximum: self.budget.max_surfaces,
                        },
                    ));
                }
                return Err(GraphicsEvictionError::Budget(
                    GraphicsBudgetError::DecodedBytesLimitExceeded {
                        actual: bytes,
                        maximum: self.budget.max_decoded_bytes,
                    },
                ));
            };
            index += 1;
            let Some(entry) = self.resources.remove(&identity) else { continue };
            bytes = bytes.saturating_sub(entry.bytes);
            result
                .resource_reclaims
                .push(GraphicsResourceReclaim { resource: identity, bytes: entry.bytes });
        }
        Ok(())
    }

    fn resident_bytes(&self) -> Result<usize, GraphicsEvictionError> {
        self.resources.values().try_fold(0_usize, |bytes, entry| {
            bytes.checked_add(entry.bytes).ok_or({
                GraphicsEvictionError::Budget(GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                })
            })
        })
    }

    fn resource_is_visible(&self, resource: PaintResourceRef) -> bool {
        self.resources
            .get(&resource)
            .is_some_and(|entry| entry.explicit_visible || self.placement_uses_resource(resource))
    }

    fn placement_uses_resource(&self, resource: PaintResourceRef) -> bool {
        self.placements.values().any(|entry| entry.placement.resource() == resource)
    }

    fn record_result(&mut self, result: &GraphicsEvictionResult) {
        self.totals.terminal_deletions =
            self.totals.terminal_deletions.saturating_add(result.terminal_deletions.len());
        self.totals.resource_reclaims =
            self.totals.resource_reclaims.saturating_add(result.resource_reclaims.len());
        self.totals.evictions =
            self.totals.evictions.saturating_add(result.resource_reclaims.len());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GraphicsFrameResource;

    fn resource(id: u64, byte: u8) -> GraphicsFrameResource {
        let identity = PaintResourceRef::image(id, 1).expect("resource identity");
        GraphicsFrameResource::new(identity, 1, 1, [byte; 4]).expect("resource")
    }

    fn plan(
        resources: &[GraphicsFrameResource],
        placements: &[GraphicsFramePlacement],
    ) -> GraphicsFramePlan {
        let mut plan = GraphicsFramePlan::empty_with_budget(
            GraphicsBudget::with_bounds(32, 64, 4, 4, 16, 8, 8, 8, 1).expect("budget"),
        )
        .expect("plan");
        for resource in resources {
            plan.push_resource(resource.clone()).expect("resource admission");
        }
        for placement in placements {
            plan.push_placement(*placement).expect("placement admission");
        }
        plan.set_damage([crate::PaintRect::new(0, 0, 1, 1)]).expect("damage");
        plan.validate().expect("valid plan");
        plan
    }

    fn visible(id: u64, resource: PaintResourceRef) -> GraphicsFramePlacement {
        GraphicsFramePlacement::new(id, resource, crate::PaintRect::new(0, 0, 1, 1))
    }

    #[test]
    fn grace_keeps_hidden_resources_warm_then_reclaims_oldest_first() {
        let one = resource(1, 1);
        let two = resource(2, 2);
        let three = resource(3, 3);
        let budget = GraphicsBudget::with_bounds(12, 64, 4, 4, 16, 3, 8, 3, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(1).expect("policy"),
        )
        .expect("manager");
        manager.reconcile(&plan(&[one.clone(), two.clone()], &[])).expect("warm resources");
        let first = manager.reconcile(&plan(&[two.clone(), three.clone()], &[])).expect("grace");
        assert!(first.resource_reclaims().is_empty());
        assert_eq!(manager.stats().resources, 3);
        let second = manager.reconcile(&plan(&[two, three], &[])).expect("expiry");
        assert_eq!(
            second.resource_reclaims().iter().map(|reclaim| reclaim.resource()).collect::<Vec<_>>(),
            vec![one.resource()]
        );
    }

    #[test]
    fn visible_and_referenced_resources_are_never_evicted() {
        let visible_resource = resource(1, 1);
        let referenced_resource = resource(2, 2);
        let incoming = resource(3, 3);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(0).expect("policy"),
        )
        .expect("manager");
        manager
            .reconcile(&plan(
                &[visible_resource.clone(), referenced_resource.clone()],
                &[visible(1, visible_resource.resource())],
            ))
            .expect("initial");
        manager.retain(referenced_resource.resource()).expect("reference");
        let error = manager
            .reconcile(&plan(
                &[visible_resource.clone(), referenced_resource.clone(), incoming],
                &[visible(1, visible_resource.resource())],
            ))
            .expect_err("protected resources");
        assert_eq!(error.kind(), GraphicsEvictionErrorKind::Budget);
        assert!(manager.resources().any(|entry| entry.resource() == visible_resource.resource()));
        assert!(
            manager.resources().any(|entry| entry.resource() == referenced_resource.resource())
        );
    }

    #[test]
    fn terminal_deletion_is_separate_from_resource_reclamation() {
        let image = resource(1, 1);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(1).expect("policy"),
        )
        .expect("manager");
        manager
            .reconcile(&plan(std::slice::from_ref(&image), &[visible(7, image.resource())]))
            .expect("visible");
        let hidden = manager.reconcile(&plan(std::slice::from_ref(&image), &[])).expect("hidden");
        assert_eq!(
            hidden.terminal_deletions().iter().map(|delete| delete.id()).collect::<Vec<_>>(),
            vec![7]
        );
        assert!(hidden.resource_reclaims().is_empty());
        let reclaimed = manager.reconcile(&plan(&[], &[])).expect("reclaim");
        assert!(reclaimed.terminal_deletions().is_empty());
        assert_eq!(reclaimed.resource_reclaims().len(), 1);
    }

    #[test]
    fn explicit_epoch_makes_reconciliation_order_reproducible() {
        let first = resource(1, 1);
        let second = resource(2, 2);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
        let policy = GraphicsEvictionPolicy::new(0).expect("policy");
        let mut left = GraphicsEvictionManager::with_policy(budget, policy).expect("manager");
        let mut right = GraphicsEvictionManager::with_policy(budget, policy).expect("manager");
        let initial = plan(&[first], &[]);
        let pressure = plan(&[second], &[]);
        left.reconcile_at(4, &initial).expect("initial");
        right.reconcile_at(4, &initial).expect("initial");
        assert_eq!(
            left.reconcile_at(5, &pressure).expect("pressure"),
            right.reconcile_at(5, &pressure).expect("pressure")
        );
    }

    #[test]
    fn virtualized_scroll_reaches_a_bounded_residency_plateau() {
        let budget = GraphicsBudget::with_bounds(32, 64, 4, 4, 16, 8, 8, 8, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(2).expect("policy"),
        )
        .expect("manager");
        let resources = (0_u64..128)
            .map(|id| resource(id + 1, u8::try_from(id).unwrap_or(u8::MAX)))
            .collect::<Vec<_>>();
        for offset in 0..100 {
            let visible_resources = &resources[offset..offset + 4];
            let placements = visible_resources
                .iter()
                .enumerate()
                .map(|(index, resource)| visible(index as u64 + 1, resource.resource()))
                .collect::<Vec<_>>();
            manager.reconcile(&plan(visible_resources, &placements)).expect("scroll");
            assert!(manager.stats().resources <= 6);
            assert_eq!(manager.stats().placements, 4);
        }
    }
}
