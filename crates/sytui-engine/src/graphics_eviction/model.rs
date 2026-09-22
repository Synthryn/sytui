use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    num::NonZeroU64,
};

use super::{policy::GraphicsEvictionPolicy, validation::stable_digest};
use crate::{
    GraphicsBudget, GraphicsBudgetError, GraphicsFramePlacement, GraphicsFramePlanError,
    PaintResourceRef,
};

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
    pub(super) token: GraphicsCleanupToken,
    pub(super) placement: GraphicsFramePlacement,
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
    pub(super) token: GraphicsCleanupToken,
    pub(super) resource: PaintResourceRef,
    pub(super) bytes: usize,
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
    pub(super) token: GraphicsCleanupToken,
    pub(super) epoch: u64,
    pub(super) terminal_deletions: Vec<GraphicsTerminalPlacementDeletion>,
    pub(super) resource_reclaims: Vec<GraphicsResourceReclaim>,
}

impl GraphicsEvictionResult {
    pub(super) fn new(token: GraphicsCleanupToken, epoch: u64) -> Self {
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
pub(super) struct ResourceEntry {
    pub(super) content_hash: GraphicsResourceContentHash,
    pub(super) bytes: usize,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) references: usize,
    pub(super) explicit_visible: bool,
    pub(super) last_used: u64,
    pub(super) hidden_since: Option<u64>,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct PlacementEntry {
    pub(super) placement: GraphicsFramePlacement,
}

#[derive(Clone, Debug)]
pub(super) struct AcceptedPlan {
    pub(super) epoch: u64,
    pub(super) revision: u64,
    pub(super) fingerprint: u64,
    pub(super) result: GraphicsEvictionResult,
}

#[derive(Clone, Debug)]
pub(super) struct PendingEviction {
    pub(super) base_state: u64,
    pub(super) token: GraphicsCleanupToken,
    pub(super) epoch: u64,
    pub(super) plan: Option<(u64, u64)>,
    pub(super) candidate: Box<GraphicsEvictionManager>,
    pub(super) result: GraphicsEvictionResult,
    pub(super) acknowledged_terminal: BTreeSet<u64>,
    pub(super) acknowledged_resources: BTreeSet<PaintResourceRef>,
}

/// Bounded, renderer-neutral graphics residency with deterministic eviction.
///
/// The manager stores resource metadata only. Payload ownership remains with
/// the frame or backend ledger that supplied the plan.
#[derive(Clone, Debug)]
pub struct GraphicsEvictionManager {
    pub(super) budget: GraphicsBudget,
    pub(super) policy: GraphicsEvictionPolicy,
    pub(super) epoch: u64,
    pub(super) next_cleanup_generation: u64,
    pub(super) resources: BTreeMap<PaintResourceRef, ResourceEntry>,
    pub(super) placements: BTreeMap<u64, PlacementEntry>,
    pub(super) accepted: Option<AcceptedPlan>,
    pub(super) pending: Option<Box<PendingEviction>>,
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

    fn resource_is_visible(&self, resource: PaintResourceRef) -> bool {
        self.resources
            .get(&resource)
            .is_some_and(|entry| entry.explicit_visible || self.placement_uses_resource(resource))
    }

    pub(super) fn placement_uses_resource(&self, resource: PaintResourceRef) -> bool {
        self.placements.values().any(|entry| entry.placement.resource() == resource)
    }
}
