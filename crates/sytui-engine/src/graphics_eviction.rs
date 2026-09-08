//! Deterministic residency for renderer-neutral graphics resources.
//!
//! The engine owns this policy, not terminal identifiers. A reconciliation
//! returns terminal-placement deletion intents separately from
//! application-resource reclamation so a backend can order those operations.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    num::NonZeroU64,
};

use crate::{
    GraphicsBudget, GraphicsBudgetError, GraphicsFramePlacement, GraphicsFramePlan,
    GraphicsFramePlanError, PaintResourceRef,
};

/// Default number of reconciliations for which an unused resource stays warm.
pub const DEFAULT_GRAPHICS_EVICTION_GRACE_FRAMES: u64 = 2;
/// Maximum configurable grace window for a graphics resource.
pub const MAX_GRAPHICS_EVICTION_GRACE_FRAMES: u64 = 1_024;
/// Number of bytes in the canonical graphics-resource content digest.
pub const GRAPHICS_RESOURCE_DIGEST_BYTES: usize = 32;
/// Deprecated compatibility alias for the maximum representable cleanup generation.
///
/// Cleanup tokens use the full non-zero `u64` namespace. This alias remains
/// for source compatibility and will be removed in a future breaking release.
#[deprecated(note = "cleanup generations use the full non-zero u64 namespace; use u64::MAX")]
pub const MAX_GRAPHICS_CLEANUP_GENERATION: u64 = u64::MAX;

/// Checked token for one prepared cleanup transaction.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct GraphicsCleanupToken(NonZeroU64);

impl GraphicsCleanupToken {
    /// Construct a non-zero token generation.
    ///
    /// # Errors
    ///
    /// Returns an error for zero.
    pub const fn new(generation: u64) -> Result<Self, GraphicsEvictionError> {
        match NonZeroU64::new(generation) {
            Some(generation) => Ok(Self(generation)),
            None => Err(GraphicsEvictionError::InvalidCleanupToken { generation: 0 }),
        }
    }

    /// Return the transaction generation.
    #[must_use]
    pub const fn generation(self) -> u64 {
        self.0.get()
    }
}

/// Stable digest retained as a content witness without retaining payload bytes.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub struct GraphicsResourceContentHash([u8; GRAPHICS_RESOURCE_DIGEST_BYTES]);

impl GraphicsResourceContentHash {
    /// Hash exact bytes with the engine's deterministic digest.
    #[must_use]
    pub fn from_bytes(bytes: &[u8]) -> Self {
        Self(stable_digest(bytes))
    }

    /// Return the digest bytes.
    #[must_use]
    pub const fn as_bytes(self) -> [u8; GRAPHICS_RESOURCE_DIGEST_BYTES] {
        self.0
    }
}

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
    /// An application reference count cannot be incremented.
    ReferenceOverflow,
    /// A resource identity was reused with different content.
    IdentityCollision,
    /// The epoch namespace is exhausted.
    EpochOverflow,
    /// A different plan was submitted for an already accepted epoch.
    ConflictingEpoch,
    /// A cleanup transaction is already prepared.
    PendingCleanup,
    /// No cleanup transaction is prepared.
    MissingCleanup,
    /// A cleanup transaction has unacknowledged intents.
    UnacknowledgedCleanup,
    /// A cleanup transaction no longer matches manager state.
    StaleCleanup,
    /// An acknowledgement does not name a prepared intent.
    UnknownIntent,
    /// A cleanup token is zero.
    InvalidCleanupToken,
    /// A cleanup acknowledgement uses an old or different token.
    StaleCleanupToken,
    /// A cleanup cannot be discarded after any acknowledgement.
    DiscardAfterAcknowledgement,
    /// The cleanup-generation namespace is exhausted.
    CleanupGenerationExhausted,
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
    /// An application reference count would overflow.
    ReferenceOverflow { resource: PaintResourceRef },
    /// A resource identity was reused with different content.
    IdentityCollision { resource: PaintResourceRef },
    /// The reconciliation epoch cannot advance.
    EpochOverflow,
    /// A different plan was submitted for an already accepted epoch.
    ConflictingEpoch { epoch: u64 },
    /// A cleanup transaction is already prepared.
    PendingCleanup,
    /// No cleanup transaction is prepared.
    MissingCleanup,
    /// A cleanup transaction has not received all required acknowledgements.
    UnacknowledgedCleanup { terminal: usize, resources: usize },
    /// A cleanup transaction no longer matches manager state.
    StaleCleanup,
    /// An acknowledgement does not name a prepared intent.
    UnknownIntent,
    /// A cleanup token is zero.
    InvalidCleanupToken { generation: u64 },
    /// A cleanup acknowledgement uses an old or different token.
    StaleCleanupToken {
        /// Expected current cleanup token, when one exists.
        expected: Option<GraphicsCleanupToken>,
        /// Supplied cleanup token.
        actual: GraphicsCleanupToken,
    },
    /// A cleanup cannot be discarded after any acknowledgement.
    DiscardAfterAcknowledgement,
    /// The cleanup-generation namespace is exhausted.
    CleanupGenerationExhausted,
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
            Self::ReferenceOverflow { .. } => GraphicsEvictionErrorKind::ReferenceOverflow,
            Self::IdentityCollision { .. } => GraphicsEvictionErrorKind::IdentityCollision,
            Self::EpochOverflow => GraphicsEvictionErrorKind::EpochOverflow,
            Self::ConflictingEpoch { .. } => GraphicsEvictionErrorKind::ConflictingEpoch,
            Self::PendingCleanup => GraphicsEvictionErrorKind::PendingCleanup,
            Self::MissingCleanup => GraphicsEvictionErrorKind::MissingCleanup,
            Self::UnacknowledgedCleanup { .. } => GraphicsEvictionErrorKind::UnacknowledgedCleanup,
            Self::StaleCleanup => GraphicsEvictionErrorKind::StaleCleanup,
            Self::UnknownIntent => GraphicsEvictionErrorKind::UnknownIntent,
            Self::InvalidCleanupToken { .. } => GraphicsEvictionErrorKind::InvalidCleanupToken,
            Self::StaleCleanupToken { .. } => GraphicsEvictionErrorKind::StaleCleanupToken,
            Self::DiscardAfterAcknowledgement => {
                GraphicsEvictionErrorKind::DiscardAfterAcknowledgement
            }
            Self::CleanupGenerationExhausted => {
                GraphicsEvictionErrorKind::CleanupGenerationExhausted
            }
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
            | Self::ReferenceOverflow { .. }
            | Self::IdentityCollision { .. }
            | Self::EpochOverflow
            | Self::ConflictingEpoch { .. }
            | Self::PendingCleanup
            | Self::MissingCleanup
            | Self::UnacknowledgedCleanup { .. }
            | Self::StaleCleanup
            | Self::UnknownIntent
            | Self::InvalidCleanupToken { .. }
            | Self::StaleCleanupToken { .. }
            | Self::DiscardAfterAcknowledgement
            | Self::CleanupGenerationExhausted => None,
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
            Self::ReferenceOverflow { resource } => {
                write!(formatter, "graphics resource {resource:?} reference count overflowed")
            }
            Self::IdentityCollision { resource } => {
                write!(formatter, "graphics resource {resource:?} identity collides")
            }
            Self::EpochOverflow => formatter.write_str("graphics eviction epoch overflowed"),
            Self::ConflictingEpoch { epoch } => {
                write!(
                    formatter,
                    "graphics eviction epoch {epoch} already accepted a different plan"
                )
            }
            Self::PendingCleanup => {
                formatter.write_str("graphics eviction cleanup is already prepared")
            }
            Self::MissingCleanup => {
                formatter.write_str("graphics eviction cleanup is not prepared")
            }
            Self::UnacknowledgedCleanup { terminal, resources } => write!(
                formatter,
                "graphics eviction cleanup awaits {terminal} terminal and {resources} resource acknowledgements"
            ),
            Self::StaleCleanup => {
                formatter.write_str("graphics eviction cleanup no longer matches manager state")
            }
            Self::UnknownIntent => formatter
                .write_str("graphics eviction acknowledgement does not match a prepared intent"),
            Self::InvalidCleanupToken { generation } => {
                write!(formatter, "graphics cleanup token generation {generation} is invalid")
            }
            Self::StaleCleanupToken { expected, actual } => write!(
                formatter,
                "graphics cleanup token generation {} is stale; expected {expected:?}",
                actual.generation()
            ),
            Self::DiscardAfterAcknowledgement => formatter
                .write_str("graphics eviction cleanup cannot be discarded after acknowledgement"),
            Self::CleanupGenerationExhausted => {
                formatter.write_str("graphics cleanup transaction generation is exhausted")
            }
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
    content_hash: GraphicsResourceContentHash,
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
    /// Return the canonical content digest used for identity checks.
    #[must_use]
    pub const fn content_hash(self) -> GraphicsResourceContentHash {
        self.content_hash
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
    token: GraphicsCleanupToken,
    placement: GraphicsFramePlacement,
}

impl GraphicsTerminalPlacementDeletion {
    /// Return the cleanup transaction token.
    #[must_use]
    pub const fn token(self) -> GraphicsCleanupToken {
        self.token
    }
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
    token: GraphicsCleanupToken,
    resource: PaintResourceRef,
    bytes: usize,
}

impl GraphicsResourceReclaim {
    /// Return the cleanup transaction token.
    #[must_use]
    pub const fn token(self) -> GraphicsCleanupToken {
        self.token
    }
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
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsEvictionResult {
    token: GraphicsCleanupToken,
    epoch: u64,
    terminal_deletions: Vec<GraphicsTerminalPlacementDeletion>,
    resource_reclaims: Vec<GraphicsResourceReclaim>,
}

impl GraphicsEvictionResult {
    fn new(token: GraphicsCleanupToken, epoch: u64) -> Self {
        Self { token, epoch, terminal_deletions: Vec::new(), resource_reclaims: Vec::new() }
    }

    /// Return the idempotency token for this cleanup transaction.
    #[must_use]
    pub const fn token(&self) -> GraphicsCleanupToken {
        self.token
    }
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

/// Current bounded residency counts.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct GraphicsEvictionStats {
    /// Number of retained application resources.
    pub resources: usize,
    /// Number of active terminal placements.
    pub placements: usize,
    /// Number of visible retained resources.
    pub visible: usize,
}

#[derive(Clone, Debug)]
struct ResourceEntry {
    content_hash: GraphicsResourceContentHash,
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

#[derive(Clone, Debug)]
struct AcceptedPlan {
    epoch: u64,
    revision: u64,
    fingerprint: u64,
    result: GraphicsEvictionResult,
}

#[derive(Clone, Debug)]
struct PendingEviction {
    base_state: u64,
    token: GraphicsCleanupToken,
    epoch: u64,
    plan: Option<(u64, u64)>,
    candidate: Box<GraphicsEvictionManager>,
    result: GraphicsEvictionResult,
    acknowledged_terminal: BTreeSet<u64>,
    acknowledged_resources: BTreeSet<PaintResourceRef>,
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
    next_cleanup_generation: u64,
    resources: BTreeMap<PaintResourceRef, ResourceEntry>,
    placements: BTreeMap<u64, PlacementEntry>,
    accepted: Option<AcceptedPlan>,
    pending: Option<Box<PendingEviction>>,
}

impl Default for GraphicsEvictionManager {
    fn default() -> Self {
        Self {
            budget: GraphicsBudget::default_budget(),
            policy: GraphicsEvictionPolicy::default(),
            epoch: 0,
            next_cleanup_generation: 1,
            resources: BTreeMap::new(),
            placements: BTreeMap::new(),
            accepted: None,
            pending: None,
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

    /// Return current bounded residency accounting.
    #[must_use]
    pub fn stats(&self) -> GraphicsEvictionStats {
        GraphicsEvictionStats {
            resources: self.resources.len(),
            placements: self.placements.len(),
            visible: self
                .resources
                .keys()
                .filter(|resource| self.resource_is_visible(**resource))
                .count(),
        }
    }

    /// Return checked aggregate bytes retained by the manager.
    ///
    /// # Errors
    ///
    /// Returns an arithmetic budget error only if internal accounting cannot
    /// represent the aggregate.
    pub fn resident_bytes(&self) -> Result<usize, GraphicsEvictionError> {
        self.resident_bytes_checked()
    }

    /// Return retained metadata in stable resource order.
    pub fn resources(&self) -> impl Iterator<Item = GraphicsResidencyResource> + '_ {
        self.resources.iter().map(|(resource, entry)| GraphicsResidencyResource {
            resource: *resource,
            content_hash: entry.content_hash,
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

    /// Return cleanup intents waiting for acknowledgements.
    #[must_use]
    pub fn pending_result(&self) -> Option<&GraphicsEvictionResult> {
        self.pending.as_ref().map(|pending| &pending.result)
    }

    /// Return whether a prepared cleanup has received every acknowledgement.
    #[must_use]
    pub fn pending_is_complete(&self) -> bool {
        self.pending.as_ref().is_some_and(|pending| {
            pending
                .result
                .terminal_deletions()
                .iter()
                .all(|deletion| pending.acknowledged_terminal.contains(&deletion.id()))
                && pending
                    .result
                    .resource_reclaims()
                    .iter()
                    .all(|reclaim| pending.acknowledged_resources.contains(&reclaim.resource()))
        })
    }

    /// Prepare a frame reconciliation without changing authoritative state.
    ///
    /// The caller must acknowledge every returned terminal deletion and
    /// resource reclaim before calling [`Self::commit_reconcile`].
    ///
    /// # Errors
    ///
    /// Returns an error when a cleanup is pending, the plan is malformed, or
    /// protected content prevents the configured budget from being met.
    pub fn prepare_reconcile(
        &mut self,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let epoch = self.epoch.checked_add(1).ok_or(GraphicsEvictionError::EpochOverflow)?;
        self.prepare_reconcile_at(epoch, plan)
    }

    /// Prepare a frame reconciliation at an explicit epoch.
    ///
    /// Equal-epoch exact replays return the original result. A different plan
    /// for that epoch is rejected so cleanup cannot be applied twice or lost.
    ///
    /// # Errors
    ///
    /// Returns an error when the epoch or plan is stale, a cleanup is pending,
    /// or protected content prevents the configured budget from being met.
    pub fn prepare_reconcile_at(
        &mut self,
        epoch: u64,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let fingerprint = plan_fingerprint(plan);
        if let Some(pending) = &self.pending {
            let Some((revision, pending_fingerprint)) = pending.plan else {
                return Err(GraphicsEvictionError::PendingCleanup);
            };
            if pending.epoch == epoch
                && revision == plan.revision()
                && pending_fingerprint == fingerprint
            {
                return Ok(pending.result.clone());
            }
            return Err(GraphicsEvictionError::PendingCleanup);
        }
        if epoch < self.epoch {
            return Err(GraphicsEvictionError::StaleEpoch {
                current: self.epoch,
                requested: epoch,
            });
        }
        if epoch == self.epoch {
            if let Some(accepted) = &self.accepted {
                if accepted.epoch == epoch
                    && accepted.revision == plan.revision()
                    && accepted.fingerprint == fingerprint
                {
                    return Ok(accepted.result.clone());
                }
                return Err(GraphicsEvictionError::ConflictingEpoch { epoch });
            }
            if self.resources.is_empty() && self.placements.is_empty() {
                // Permit an explicit zero-epoch first frame on a fresh manager.
            } else {
                return Err(GraphicsEvictionError::ConflictingEpoch { epoch });
            }
        }
        plan.validate().map_err(GraphicsEvictionError::Plan)?;
        let token = self.next_cleanup_token()?;
        let base_state = self.state_fingerprint();
        let mut candidate = self.clone_without_pending();
        let result = candidate.apply_plan(epoch, plan, token)?;
        self.advance_cleanup_token(token);
        candidate.next_cleanup_generation = self.next_cleanup_generation;
        self.pending = Some(Box::new(PendingEviction {
            base_state,
            token,
            epoch,
            plan: Some((plan.revision(), fingerprint)),
            candidate: Box::new(candidate),
            result: result.clone(),
            acknowledged_terminal: BTreeSet::new(),
            acknowledged_resources: BTreeSet::new(),
        }));
        Ok(result)
    }

    /// Acknowledge one terminal placement deletion in the prepared cleanup.
    ///
    /// Repeated acknowledgements are idempotent, allowing a failed terminal
    /// write to be retried by the adapter before committing.
    ///
    /// # Errors
    ///
    /// Returns an error when no cleanup is pending or `id` is not an intent.
    pub fn acknowledge_terminal_deletion(
        &mut self,
        token: GraphicsCleanupToken,
        id: u64,
    ) -> Result<bool, GraphicsEvictionError> {
        let Some(pending) = self.pending.as_mut() else {
            let expected = self.accepted.as_ref().map(|accepted| accepted.result.token());
            return Err(GraphicsEvictionError::StaleCleanupToken { expected, actual: token });
        };
        let expected = pending.token;
        if expected != token {
            return Err(GraphicsEvictionError::StaleCleanupToken {
                expected: Some(expected),
                actual: token,
            });
        }
        if !pending.result.terminal_deletions().iter().any(|deletion| deletion.id() == id) {
            return Err(GraphicsEvictionError::UnknownIntent);
        }
        Ok(pending.acknowledged_terminal.insert(id))
    }

    /// Acknowledge one application-resource reclaim in the prepared cleanup.
    ///
    /// # Errors
    ///
    /// Returns an error when no cleanup is pending or `resource` is not an
    /// intent.
    pub fn acknowledge_resource_reclaim(
        &mut self,
        token: GraphicsCleanupToken,
        resource: PaintResourceRef,
    ) -> Result<bool, GraphicsEvictionError> {
        let Some(pending) = self.pending.as_mut() else {
            let expected = self.accepted.as_ref().map(|accepted| accepted.result.token());
            return Err(GraphicsEvictionError::StaleCleanupToken { expected, actual: token });
        };
        let expected = pending.token;
        if expected != token {
            return Err(GraphicsEvictionError::StaleCleanupToken {
                expected: Some(expected),
                actual: token,
            });
        }
        if !pending.result.resource_reclaims().iter().any(|reclaim| reclaim.resource() == resource)
        {
            return Err(GraphicsEvictionError::UnknownIntent);
        }
        Ok(pending.acknowledged_resources.insert(resource))
    }

    /// Commit the prepared cleanup after every required acknowledgement.
    ///
    /// Until this succeeds, authoritative resource and placement state is
    /// unchanged. Terminal and application acknowledgements may arrive in any
    /// order and can be retried independently.
    ///
    /// # Errors
    ///
    /// Returns an error when no cleanup is pending, an intent is unacknowledged,
    /// or manager state changed since preparation.
    pub fn commit_reconcile(&mut self) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let Some(pending) = self.pending.take() else {
            return Err(GraphicsEvictionError::MissingCleanup);
        };
        let terminal = pending
            .result
            .terminal_deletions()
            .iter()
            .filter(|deletion| !pending.acknowledged_terminal.contains(&deletion.id()))
            .count();
        let resources = pending
            .result
            .resource_reclaims()
            .iter()
            .filter(|reclaim| !pending.acknowledged_resources.contains(&reclaim.resource()))
            .count();
        if terminal != 0 || resources != 0 {
            self.pending = Some(pending);
            return Err(GraphicsEvictionError::UnacknowledgedCleanup { terminal, resources });
        }
        if pending.base_state != self.state_fingerprint() {
            self.pending = Some(pending);
            return Err(GraphicsEvictionError::StaleCleanup);
        }
        let plan = pending.plan;
        let result = pending.result.clone();
        let epoch = pending.epoch;
        let mut candidate = *pending.candidate;
        candidate.pending = None;
        candidate.accepted = match plan {
            Some((revision, fingerprint)) => {
                Some(AcceptedPlan { epoch, revision, fingerprint, result: result.clone() })
            }
            None if result.is_empty() => self.accepted.clone(),
            None => None,
        };
        *self = candidate;
        Ok(result)
    }

    /// Discard a prepared cleanup before any acknowledgement.
    ///
    /// # Errors
    ///
    /// Returns an error after any terminal or resource acknowledgement so a
    /// partially completed cleanup cannot lose its retry state.
    pub fn discard_reconcile(&mut self) -> Result<bool, GraphicsEvictionError> {
        let Some(pending) = self.pending.take() else {
            return Ok(false);
        };
        if pending.acknowledged_terminal.is_empty() && pending.acknowledged_resources.is_empty() {
            Ok(true)
        } else {
            self.pending = Some(pending);
            Err(GraphicsEvictionError::DiscardAfterAcknowledgement)
        }
    }

    /// Prepare pressure cleanup without changing authoritative state.
    ///
    /// The returned intents use the same acknowledgement and commit protocol
    /// as frame reconciliation.
    ///
    /// # Errors
    ///
    /// Returns an error when another cleanup is pending or protected content
    /// prevents the configured budget from being met.
    pub fn prepare_eviction(&mut self) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        if self.pending.is_some() {
            return Err(GraphicsEvictionError::PendingCleanup);
        }
        let token = self.next_cleanup_token()?;
        let base_state = self.state_fingerprint();
        let mut candidate = self.clone_without_pending();
        let mut result = GraphicsEvictionResult::new(token, self.epoch);
        candidate.enforce_budget(&mut result)?;
        result.resource_reclaims.sort_by_key(|reclaim| reclaim.resource);
        self.advance_cleanup_token(token);
        candidate.next_cleanup_generation = self.next_cleanup_generation;
        self.pending = Some(Box::new(PendingEviction {
            base_state,
            token,
            epoch: self.epoch,
            plan: None,
            candidate: Box::new(candidate),
            result: result.clone(),
            acknowledged_terminal: BTreeSet::new(),
            acknowledged_resources: BTreeSet::new(),
        }));
        Ok(result)
    }

    /// Prepare teardown for one owned placement and resource only.
    ///
    /// Other placements and resources remain in the candidate state. The
    /// caller must acknowledge the returned intents before committing, just
    /// as with ordinary reconciliation. Whole-session cleanup remains the
    /// responsibility of [`Self::prepare_eviction`] or reconciliation.
    ///
    /// # Errors
    ///
    /// Returns an error when the epoch is stale, cleanup is pending, or the
    /// placement/resource pair is not retained by this manager.
    pub fn prepare_surface_cleanup(
        &mut self,
        epoch: u64,
        resource: PaintResourceRef,
        placement_id: u64,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        self.ensure_no_pending()?;
        if epoch < self.epoch {
            return Err(GraphicsEvictionError::StaleEpoch {
                current: self.epoch,
                requested: epoch,
            });
        }
        let placement = self
            .placements
            .get(&placement_id)
            .copied()
            .ok_or(GraphicsEvictionError::UnknownIntent)?
            .placement;
        if placement.resource() != resource {
            return Err(GraphicsEvictionError::UnknownIntent);
        }
        if !self.resources.contains_key(&resource) {
            return Err(GraphicsEvictionError::MissingResource { resource });
        }

        let token = self.next_cleanup_token()?;
        let base_state = self.state_fingerprint();
        let mut candidate = self.clone_without_pending();
        candidate.epoch = epoch;
        candidate.placements.remove(&placement_id);
        let mut result = GraphicsEvictionResult::new(token, epoch);
        result.terminal_deletions.push(GraphicsTerminalPlacementDeletion { token, placement });
        let reclaimable = candidate.resources.get(&resource).is_some_and(|entry| {
            entry.references == 0
                && !entry.explicit_visible
                && !candidate.placement_uses_resource(resource)
        });
        if reclaimable {
            let entry = candidate
                .resources
                .remove(&resource)
                .ok_or(GraphicsEvictionError::MissingResource { resource })?;
            result.resource_reclaims.push(GraphicsResourceReclaim {
                token,
                resource,
                bytes: entry.bytes,
            });
        }
        self.advance_cleanup_token(token);
        candidate.next_cleanup_generation = self.next_cleanup_generation;
        self.pending = Some(Box::new(PendingEviction {
            base_state,
            token,
            epoch,
            plan: None,
            candidate: Box::new(candidate),
            result: result.clone(),
            acknowledged_terminal: BTreeSet::new(),
            acknowledged_resources: BTreeSet::new(),
        }));
        Ok(result)
    }

    fn ensure_no_pending(&self) -> Result<(), GraphicsEvictionError> {
        self.pending.as_ref().map_or(Ok(()), |_| Err(GraphicsEvictionError::PendingCleanup))
    }

    fn clone_without_pending(&self) -> Self {
        let mut clone = self.clone();
        clone.pending = None;
        clone
    }

    fn next_cleanup_token(&self) -> Result<GraphicsCleanupToken, GraphicsEvictionError> {
        if self.next_cleanup_generation == 0 {
            return Err(GraphicsEvictionError::CleanupGenerationExhausted);
        }
        GraphicsCleanupToken::new(self.next_cleanup_generation)
    }

    fn advance_cleanup_token(&mut self, token: GraphicsCleanupToken) {
        self.next_cleanup_generation = token.generation().checked_add(1).unwrap_or(0);
    }

    fn state_fingerprint(&self) -> u64 {
        let mut fingerprint = FNV_OFFSET;
        feed_u64(&mut fingerprint, self.epoch);
        feed_u64(&mut fingerprint, u64::try_from(self.resources.len()).unwrap_or(u64::MAX));
        for (identity, entry) in &self.resources {
            feed_resource(&mut fingerprint, *identity);
            feed_bytes(&mut fingerprint, &entry.content_hash.as_bytes());
            feed_u64(&mut fingerprint, u64::try_from(entry.bytes).unwrap_or(u64::MAX));
            feed_u64(&mut fingerprint, u64::from(entry.width));
            feed_u64(&mut fingerprint, u64::from(entry.height));
            feed_u64(&mut fingerprint, u64::try_from(entry.references).unwrap_or(u64::MAX));
            feed_u64(&mut fingerprint, u64::from(entry.explicit_visible));
            feed_u64(&mut fingerprint, entry.last_used);
            feed_option_u64(&mut fingerprint, entry.hidden_since);
        }
        feed_u64(&mut fingerprint, u64::try_from(self.placements.len()).unwrap_or(u64::MAX));
        for (id, entry) in &self.placements {
            feed_u64(&mut fingerprint, *id);
            feed_placement(&mut fingerprint, entry.placement);
        }
        fingerprint
    }

    /// Retain one active application reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is missing or its count overflows.
    pub fn retain(&mut self, resource: PaintResourceRef) -> Result<(), GraphicsEvictionError> {
        self.ensure_no_pending()?;
        let epoch = self.epoch;
        let entry = self
            .resources
            .get_mut(&resource)
            .ok_or(GraphicsEvictionError::MissingResource { resource })?;
        entry.references = entry
            .references
            .checked_add(1)
            .ok_or(GraphicsEvictionError::ReferenceOverflow { resource })?;
        entry.last_used = epoch;
        entry.hidden_since = None;
        self.accepted = None;
        Ok(())
    }

    /// Release one active application reference.
    ///
    /// # Errors
    ///
    /// Returns an error when the resource is missing or has no reference.
    pub fn release(&mut self, resource: PaintResourceRef) -> Result<(), GraphicsEvictionError> {
        self.ensure_no_pending()?;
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
        self.accepted = None;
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
        self.ensure_no_pending()?;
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
        self.accepted = None;
        Ok(())
    }

    fn apply_plan(
        &mut self,
        epoch: u64,
        plan: &GraphicsFramePlan,
        token: GraphicsCleanupToken,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        self.epoch = epoch;
        let mut result = GraphicsEvictionResult::new(token, epoch);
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
                    || existing.content_hash
                        != GraphicsResourceContentHash::from_bytes(resource.rgba())
                {
                    return Err(GraphicsEvictionError::IdentityCollision { resource: *identity });
                }
            } else {
                self.resources.insert(
                    *identity,
                    ResourceEntry {
                        content_hash: GraphicsResourceContentHash::from_bytes(resource.rgba()),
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
        let old_ids = self.placements.keys().copied().collect::<Vec<_>>();
        for id in old_ids {
            let Some(old) = self.placements.get(&id).copied() else { continue };
            if desired.get(&id).is_none_or(|next| *next != old.placement) {
                result
                    .terminal_deletions
                    .push(GraphicsTerminalPlacementDeletion { token, placement: old.placement });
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
            } else {
                entry.hidden_since.get_or_insert(epoch);
            }
        }
        self.budget
            .check_placements(self.placements.len())
            .map_err(GraphicsEvictionError::Budget)?;
        self.enforce_budget(&mut result)?;
        result.terminal_deletions.sort_by_key(|deletion| deletion.id());
        result.resource_reclaims.sort_by_key(|reclaim| reclaim.resource);
        Ok(result)
    }

    fn enforce_budget(
        &mut self,
        result: &mut GraphicsEvictionResult,
    ) -> Result<(), GraphicsEvictionError> {
        let mut bytes = self.resident_bytes_checked()?;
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
                (!visible && entry.references == 0).then_some((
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
        loop {
            let pressure = over_budget(self.resources.len(), bytes, self.budget);
            let Some((identity, _, hidden_since)) = candidates.get(index).copied() else {
                if !pressure {
                    break;
                }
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
            let expired = hidden_since.is_some_and(|hidden| {
                self.epoch.checked_sub(hidden).is_some_and(|age| age >= self.policy.grace_frames)
            });
            if !pressure && !expired {
                break;
            }
            index += 1;
            let Some(entry) = self.resources.remove(&identity) else { continue };
            bytes = bytes.checked_sub(entry.bytes).ok_or(GraphicsEvictionError::Budget(
                GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
                },
            ))?;
            result.resource_reclaims.push(GraphicsResourceReclaim {
                token: result.token,
                resource: identity,
                bytes: entry.bytes,
            });
        }
        Ok(())
    }

    fn resident_bytes_checked(&self) -> Result<usize, GraphicsEvictionError> {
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
}

const FNV_OFFSET: u64 = 14_695_981_039_346_656_037;
const FNV_PRIME: u64 = 1_099_511_628_211;

fn plan_fingerprint(plan: &GraphicsFramePlan) -> u64 {
    let mut fingerprint = FNV_OFFSET;
    feed_u64(&mut fingerprint, plan.revision());
    feed_u64(&mut fingerprint, u64::try_from(plan.resources().len()).unwrap_or(u64::MAX));
    for resource in plan.resources() {
        feed_resource(&mut fingerprint, resource.resource());
        feed_u64(&mut fingerprint, u64::from(resource.width()));
        feed_u64(&mut fingerprint, u64::from(resource.height()));
        let content_hash = GraphicsResourceContentHash::from_bytes(resource.rgba());
        feed_bytes(&mut fingerprint, &content_hash.as_bytes());
    }
    feed_u64(&mut fingerprint, u64::try_from(plan.placements().len()).unwrap_or(u64::MAX));
    for placement in plan.placements() {
        feed_placement(&mut fingerprint, *placement);
    }
    feed_u64(&mut fingerprint, u64::try_from(plan.damage().len()).unwrap_or(u64::MAX));
    for damage in plan.damage() {
        feed_rect(&mut fingerprint, *damage);
    }
    fingerprint
}

fn feed_placement(fingerprint: &mut u64, placement: crate::GraphicsFramePlacement) {
    feed_u64(fingerprint, placement.id());
    feed_resource(fingerprint, placement.resource());
    feed_rect(fingerprint, placement.destination());
    feed_option_rect(fingerprint, placement.visible_destination());
    feed_option_crop(fingerprint, placement.crop());
    feed_u64(fingerprint, u64::from_ne_bytes(i64::from(placement.z_index()).to_ne_bytes()));
    feed_u64(fingerprint, u64::try_from(placement.source_order()).unwrap_or(u64::MAX));
}

fn feed_resource(fingerprint: &mut u64, resource: PaintResourceRef) {
    feed_u64(
        fingerprint,
        match resource.kind() {
            crate::PaintResourceKind::Any => 0,
            crate::PaintResourceKind::NativeText => 1,
            crate::PaintResourceKind::CellSurface => 2,
            crate::PaintResourceKind::Image => 3,
        },
    );
    feed_u64(fingerprint, resource.get());
    feed_u64(fingerprint, resource.generation());
}

fn feed_rect(fingerprint: &mut u64, rect: crate::PaintRect) {
    feed_u64(fingerprint, u64::from_ne_bytes(i64::from(rect.x).to_ne_bytes()));
    feed_u64(fingerprint, u64::from_ne_bytes(i64::from(rect.y).to_ne_bytes()));
    feed_u64(fingerprint, u64::from(rect.width));
    feed_u64(fingerprint, u64::from(rect.height));
}

fn feed_option_rect(fingerprint: &mut u64, rect: Option<crate::PaintRect>) {
    match rect {
        Some(rect) => {
            feed_u64(fingerprint, 1);
            feed_rect(fingerprint, rect);
        }
        None => feed_u64(fingerprint, 0),
    }
}

fn feed_option_crop(fingerprint: &mut u64, crop: Option<crate::GraphicsFrameCrop>) {
    match crop {
        Some(crop) => {
            feed_u64(fingerprint, 1);
            feed_u64(fingerprint, u64::from(crop.x));
            feed_u64(fingerprint, u64::from(crop.y));
            feed_u64(fingerprint, u64::from(crop.width));
            feed_u64(fingerprint, u64::from(crop.height));
        }
        None => feed_u64(fingerprint, 0),
    }
}

fn feed_option_u64(fingerprint: &mut u64, value: Option<u64>) {
    feed_u64(fingerprint, value.is_some().into());
    if let Some(value) = value {
        feed_u64(fingerprint, value);
    }
}

fn feed_bytes(fingerprint: &mut u64, bytes: &[u8]) {
    let length = u64::try_from(bytes.len()).unwrap_or(u64::MAX);
    for byte in length.to_le_bytes() {
        *fingerprint = (*fingerprint ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
    for byte in bytes {
        *fingerprint = (*fingerprint ^ u64::from(*byte)).wrapping_mul(FNV_PRIME);
    }
}

fn feed_u64(fingerprint: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *fingerprint = (*fingerprint ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
}

fn stable_digest(bytes: &[u8]) -> [u8; GRAPHICS_RESOURCE_DIGEST_BYTES] {
    let mut lanes = [
        0xcbf2_9ce4_8422_2325_u64,
        0x8422_2325_cbf2_9ce4_u64,
        0x9e37_79b1_85eb_ca87_u64,
        0xd6e8_feb8_6659_fd93_u64,
    ];
    for byte in bytes {
        for lane in &mut lanes {
            *lane = (*lane ^ u64::from(*byte)).wrapping_mul(0x0100_0000_01b3);
        }
    }
    let mut digest = [0_u8; GRAPHICS_RESOURCE_DIGEST_BYTES];
    for (index, lane) in lanes.into_iter().enumerate() {
        digest[index * 8..(index + 1) * 8].copy_from_slice(&lane.to_le_bytes());
    }
    digest
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::GraphicsFrameResource;

    const CONTENT_HASH_VECTORS: &[(&[u8], [u8; GRAPHICS_RESOURCE_DIGEST_BYTES])] = &[
        (
            b"",
            [
                0x25, 0x23, 0x22, 0x84, 0xe4, 0x9c, 0xf2, 0xcb, 0xe4, 0x9c, 0xf2, 0xcb, 0x25, 0x23,
                0x22, 0x84, 0x87, 0xca, 0xeb, 0x85, 0xb1, 0x79, 0x37, 0x9e, 0x93, 0xfd, 0x59, 0x66,
                0xb8, 0xfe, 0xe8, 0xd6,
            ],
        ),
        (
            b"abc",
            [
                0x4b, 0x57, 0x41, 0x05, 0x19, 0xa2, 0x1f, 0xe7, 0xac, 0x51, 0x42, 0x41, 0xf7, 0x84,
                0xab, 0x7b, 0x69, 0x38, 0xf9, 0x14, 0x64, 0x4c, 0xf3, 0xba, 0xed, 0x96, 0xc7, 0x95,
                0xe5, 0x3a, 0x86, 0xe6,
            ],
        ),
        (
            &[1, 2, 3, 4],
            [
                0x5d, 0x78, 0x65, 0x51, 0x77, 0x5e, 0x7a, 0xbe, 0x18, 0x5c, 0x33, 0x0f, 0x46, 0xfb,
                0xbf, 0xa4, 0xd7, 0xd0, 0x3e, 0xeb, 0xef, 0xd7, 0x8b, 0xba, 0x0b, 0x7d, 0xa2, 0x90,
                0xfc, 0x59, 0x10, 0x6a,
            ],
        ),
    ];

    #[test]
    fn content_hash_vectors_are_stable() {
        for (bytes, expected) in CONTENT_HASH_VECTORS {
            assert_eq!(GraphicsResourceContentHash::from_bytes(bytes).as_bytes(), *expected);
        }
    }

    fn reconcile(
        manager: &mut GraphicsEvictionManager,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let result = manager.prepare_reconcile(plan)?;
        let token = result.token();
        for deletion in result.terminal_deletions() {
            manager.acknowledge_terminal_deletion(token, deletion.id())?;
        }
        for reclaim in result.resource_reclaims() {
            manager.acknowledge_resource_reclaim(token, reclaim.resource())?;
        }
        manager.commit_reconcile()
    }

    fn reconcile_at(
        manager: &mut GraphicsEvictionManager,
        epoch: u64,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let result = manager.prepare_reconcile_at(epoch, plan)?;
        let token = result.token();
        for deletion in result.terminal_deletions() {
            manager.acknowledge_terminal_deletion(token, deletion.id())?;
        }
        for reclaim in result.resource_reclaims() {
            manager.acknowledge_resource_reclaim(token, reclaim.resource())?;
        }
        manager.commit_reconcile()
    }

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
            GraphicsEvictionPolicy::new(2).expect("policy"),
        )
        .expect("manager");
        reconcile(&mut manager, &plan(&[one.clone(), two.clone()], &[])).expect("warm resources");
        let first =
            reconcile(&mut manager, &plan(&[two.clone(), three.clone()], &[])).expect("grace");
        assert!(first.resource_reclaims().is_empty());
        assert_eq!(manager.stats().resources, 3);
        let second = reconcile(&mut manager, &plan(&[two, three], &[])).expect("expiry");
        assert_eq!(
            second.resource_reclaims().iter().map(|reclaim| reclaim.resource()).collect::<Vec<_>>(),
            vec![one.resource()]
        );
    }

    #[test]
    fn hard_pressure_evicts_hidden_content_before_grace_expires() {
        let first = resource(1, 1);
        let second = resource(2, 2);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(MAX_GRAPHICS_EVICTION_GRACE_FRAMES).expect("policy"),
        )
        .expect("manager");
        reconcile(&mut manager, &plan(std::slice::from_ref(&first), &[])).expect("initial");
        let pressure =
            reconcile(&mut manager, &plan(std::slice::from_ref(&second), &[])).expect("pressure");
        assert_eq!(
            pressure
                .resource_reclaims()
                .iter()
                .map(|reclaim| reclaim.resource())
                .collect::<Vec<_>>(),
            vec![first.resource()]
        );
        assert!(manager.resources().all(|entry| entry.resource() != first.resource()));
    }

    #[test]
    fn same_identity_shape_and_size_with_changed_payload_is_rejected() {
        let first = resource(1, 1);
        let changed = resource(1, 2);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
        reconcile(&mut manager, &plan(std::slice::from_ref(&first), &[])).expect("initial");
        let error = manager
            .prepare_reconcile(&plan(std::slice::from_ref(&changed), &[]))
            .expect_err("changed payload");
        assert_eq!(error.kind(), GraphicsEvictionErrorKind::IdentityCollision);
        assert_eq!(manager.resources().count(), 1);
        assert_eq!(
            manager.resources().next().expect("resource").content_hash(),
            GraphicsResourceContentHash::from_bytes(first.rgba())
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
        reconcile(
            &mut manager,
            &plan(
                &[visible_resource.clone(), referenced_resource.clone()],
                &[
                    visible(1, visible_resource.resource()),
                    visible(2, referenced_resource.resource()),
                ],
            ),
        )
        .expect("initial");
        manager.retain(referenced_resource.resource()).expect("reference");
        let pressure = reconcile(
            &mut manager,
            &plan(
                &[visible_resource.clone(), referenced_resource.clone(), incoming],
                &[visible(1, visible_resource.resource())],
            ),
        )
        .expect("hard pressure evicts only unprotected content");
        assert_eq!(
            pressure
                .resource_reclaims()
                .iter()
                .map(|reclaim| reclaim.resource())
                .collect::<Vec<_>>(),
            vec![PaintResourceRef::image(3, 1).expect("resource")]
        );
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
        reconcile(
            &mut manager,
            &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]),
        )
        .expect("visible");
        let hidden =
            reconcile(&mut manager, &plan(std::slice::from_ref(&image), &[])).expect("hidden");
        assert_eq!(
            hidden.terminal_deletions().iter().map(|delete| delete.id()).collect::<Vec<_>>(),
            vec![7]
        );
        assert!(hidden.resource_reclaims().is_empty());
        let reclaimed = reconcile(&mut manager, &plan(&[], &[])).expect("reclaim");
        assert!(reclaimed.terminal_deletions().is_empty());
        assert_eq!(reclaimed.resource_reclaims().len(), 1);
    }

    #[test]
    fn cleanup_prepare_commit_keeps_state_until_independent_acks_arrive() {
        let image = resource(1, 1);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(0).expect("policy"),
        )
        .expect("manager");
        reconcile(
            &mut manager,
            &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]),
        )
        .expect("visible");

        let hidden = plan(std::slice::from_ref(&image), &[]);
        let prepared = manager.prepare_reconcile(&hidden).expect("prepare");
        assert_eq!(manager.stats().placements, 1);
        assert_eq!(manager.stats().resources, 1);
        assert!(
            prepared
                .terminal_deletions()
                .iter()
                .all(|deletion| deletion.token() == prepared.token())
        );
        assert!(
            prepared.resource_reclaims().iter().all(|reclaim| reclaim.token() == prepared.token())
        );
        assert_eq!(manager.prepare_reconcile(&hidden).expect("replay prepare"), prepared);

        manager
            .acknowledge_resource_reclaim(prepared.token(), image.resource())
            .expect("resource acknowledgement");
        let error = manager.commit_reconcile().expect_err("terminal acknowledgement");
        assert_eq!(error.kind(), GraphicsEvictionErrorKind::UnacknowledgedCleanup);
        assert_eq!(manager.stats().placements, 1);
        manager.acknowledge_terminal_deletion(prepared.token(), 7).expect("terminal retry");
        manager.commit_reconcile().expect("commit");
        assert_eq!(manager.stats().placements, 0);
        assert_eq!(manager.stats().resources, 0);

        assert_eq!(manager.prepare_reconcile_at(2, &hidden).expect("exact replay"), prepared);
        let conflict = plan(
            std::slice::from_ref(&image),
            &[visible(7, image.resource()).with_source_order(1)],
        );
        assert_eq!(
            manager.prepare_reconcile_at(2, &conflict).expect_err("conflicting epoch").kind(),
            GraphicsEvictionErrorKind::ConflictingEpoch
        );
    }

    #[test]
    fn stale_cleanup_token_cannot_delete_a_reused_placement() {
        let first = resource(1, 1);
        let second = resource(2, 2);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(0).expect("policy"),
        )
        .expect("manager");
        let initial = plan(std::slice::from_ref(&first), &[visible(7, first.resource())]);
        let initial_result = manager.prepare_reconcile(&initial).expect("initial prepare");
        manager.commit_reconcile().expect("initial commit");

        let hidden =
            manager.prepare_reconcile(&plan(std::slice::from_ref(&first), &[])).expect("hidden");
        for deletion in hidden.terminal_deletions() {
            manager.acknowledge_terminal_deletion(hidden.token(), deletion.id()).expect("delete");
        }
        for reclaim in hidden.resource_reclaims() {
            manager
                .acknowledge_resource_reclaim(hidden.token(), reclaim.resource())
                .expect("reclaim");
        }
        manager.commit_reconcile().expect("hidden commit");

        let replacement = plan(std::slice::from_ref(&second), &[visible(7, second.resource())]);
        let replacement_result = manager.prepare_reconcile(&replacement).expect("replacement");
        assert_ne!(replacement_result.token(), initial_result.token());
        assert_eq!(
            manager
                .acknowledge_terminal_deletion(hidden.token(), 7)
                .expect_err("late acknowledgement")
                .kind(),
            GraphicsEvictionErrorKind::StaleCleanupToken
        );
        manager.commit_reconcile().expect("replacement commit");
        assert_eq!(manager.placements().next().expect("replacement").resource(), second.resource());
        assert_eq!(
            manager
                .acknowledge_terminal_deletion(hidden.token(), 7)
                .expect_err("late acknowledgement after commit")
                .kind(),
            GraphicsEvictionErrorKind::StaleCleanupToken
        );
    }

    #[test]
    fn discard_after_partial_ack_keeps_cleanup_retryable() {
        let image = resource(1, 1);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 2, 8, 2, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(0).expect("policy"),
        )
        .expect("manager");
        reconcile(
            &mut manager,
            &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]),
        )
        .expect("visible");
        let prepared =
            manager.prepare_reconcile(&plan(std::slice::from_ref(&image), &[])).expect("prepare");
        manager
            .acknowledge_resource_reclaim(prepared.token(), image.resource())
            .expect("resource ack");
        assert_eq!(
            manager.discard_reconcile().expect_err("partial discard").kind(),
            GraphicsEvictionErrorKind::DiscardAfterAcknowledgement
        );
        assert!(manager.pending_result().is_some());
        manager.acknowledge_terminal_deletion(prepared.token(), 7).expect("terminal retry");
        manager.commit_reconcile().expect("commit retry");
        assert_eq!(manager.stats().resources, 0);
    }

    #[test]
    fn planless_noop_pressure_preserves_replay_record() {
        let image = resource(1, 1);
        let second = resource(2, 2);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
        let initial = plan(std::slice::from_ref(&image), &[visible(7, image.resource())]);
        let initial_result = reconcile(&mut manager, &initial).expect("initial");

        let pressure = manager.prepare_eviction().expect("noop pressure");
        assert!(pressure.is_empty());
        manager.commit_reconcile().expect("noop commit");
        assert_eq!(manager.prepare_reconcile_at(1, &initial).expect("replay"), initial_result);

        let changed = plan(&[image.clone(), second.clone()], &[visible(7, image.resource())]);
        let changed_result = manager.prepare_reconcile_at(2, &changed).expect("pressure change");
        assert_eq!(changed_result.resource_reclaims().len(), 1);
        manager
            .acknowledge_resource_reclaim(changed_result.token(), second.resource())
            .expect("pressure reclaim");
        manager.commit_reconcile().expect("pressure commit");
        assert_eq!(
            manager.prepare_reconcile_at(2, &changed).expect("changed replay"),
            changed_result
        );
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
        reconcile_at(&mut left, 4, &initial).expect("initial");
        reconcile_at(&mut right, 4, &initial).expect("initial");
        assert_eq!(
            reconcile_at(&mut left, 5, &pressure).expect("pressure"),
            reconcile_at(&mut right, 5, &pressure).expect("pressure")
        );
    }

    #[test]
    fn lifecycle_overflow_is_rejected_without_mutation() {
        let image = resource(1, 1);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
        manager.epoch = u64::MAX;
        let error = manager
            .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
            .expect_err("overflow");
        assert_eq!(error.kind(), GraphicsEvictionErrorKind::EpochOverflow);
        assert!(manager.resources.is_empty());
        assert!(manager.pending.is_none());
    }

    #[test]
    fn cleanup_generation_rejects_zero_and_exhausts_after_u64_max() {
        let image = resource(1, 1);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
        manager.next_cleanup_generation = 0;
        let error = manager
            .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
            .expect_err("generation");
        assert_eq!(error.kind(), GraphicsEvictionErrorKind::CleanupGenerationExhausted);
        assert_eq!(manager.epoch, 0);
        assert!(GraphicsCleanupToken::new(0).is_err());
        assert!(GraphicsCleanupToken::new(u64::MAX).is_ok());

        manager.next_cleanup_generation = u64::MAX;
        let result = manager
            .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
            .expect("maximum generation");
        assert_eq!(result.token().generation(), u64::MAX);
        manager.commit_reconcile().expect("maximum generation commit");
        let error = manager
            .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
            .expect_err("exhausted generation");
        assert_eq!(error.kind(), GraphicsEvictionErrorKind::CleanupGenerationExhausted);
    }

    #[test]
    fn cleanup_generation_survives_old_limit_and_rejects_stale_tokens() {
        let image = resource(1, 1);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::with_policy(
            budget,
            GraphicsEvictionPolicy::new(0).expect("policy"),
        )
        .expect("manager");
        manager.next_cleanup_generation = 1_000_001;

        let initial = manager
            .prepare_reconcile(&plan(std::slice::from_ref(&image), &[visible(7, image.resource())]))
            .expect("post-limit reconcile");
        assert_eq!(initial.token().generation(), 1_000_001);
        manager.commit_reconcile().expect("initial commit");

        let hidden = manager
            .prepare_reconcile(&plan(std::slice::from_ref(&image), &[]))
            .expect("second reconcile");
        assert_eq!(hidden.token().generation(), 1_000_002);
        assert_eq!(
            manager
                .acknowledge_terminal_deletion(initial.token(), 7)
                .expect_err("stale acknowledgement"),
            GraphicsEvictionError::StaleCleanupToken {
                expected: Some(hidden.token()),
                actual: initial.token(),
            }
        );
        manager.acknowledge_terminal_deletion(hidden.token(), 7).expect("deletion");
        for reclaim in hidden.resource_reclaims() {
            manager
                .acknowledge_resource_reclaim(hidden.token(), reclaim.resource())
                .expect("reclaim");
        }
        manager.commit_reconcile().expect("hidden commit");

        let pressure = manager.prepare_eviction().expect("post-limit eviction");
        assert_eq!(pressure.token().generation(), 1_000_003);
        manager.commit_reconcile().expect("pressure commit");

        let mut surface_manager = GraphicsEvictionManager::new(budget).expect("manager");
        surface_manager.next_cleanup_generation = 1_000_001;
        let initial = reconcile(
            &mut surface_manager,
            &plan(std::slice::from_ref(&image), &[visible(7, image.resource())]),
        )
        .expect("surface setup");
        assert_eq!(initial.token().generation(), 1_000_001);
        let cleanup = surface_manager
            .prepare_surface_cleanup(1, image.resource(), 7)
            .expect("post-limit surface cleanup");
        assert_eq!(cleanup.token().generation(), 1_000_002);
        surface_manager
            .acknowledge_terminal_deletion(cleanup.token(), 7)
            .expect("surface deletion");
        surface_manager
            .acknowledge_resource_reclaim(cleanup.token(), image.resource())
            .expect("surface reclaim");
        surface_manager.commit_reconcile().expect("surface commit");
    }

    #[test]
    fn reference_overflow_is_rejected_without_mutation() {
        let image = resource(1, 1);
        let budget = GraphicsBudget::with_bounds(8, 64, 4, 4, 16, 1, 8, 1, 1).expect("budget");
        let mut manager = GraphicsEvictionManager::new(budget).expect("manager");
        reconcile(&mut manager, &plan(std::slice::from_ref(&image), &[])).expect("initial");
        manager.resources.get_mut(&image.resource()).expect("resource").references = usize::MAX;
        let error = manager.retain(image.resource()).expect_err("overflow");
        assert_eq!(error.kind(), GraphicsEvictionErrorKind::ReferenceOverflow);
        assert_eq!(
            manager.resources.get(&image.resource()).expect("resource").references,
            usize::MAX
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
            reconcile(&mut manager, &plan(visible_resources, &placements)).expect("scroll");
            assert!(manager.stats().resources <= 6);
            assert_eq!(manager.stats().placements, 4);
        }
    }
}
