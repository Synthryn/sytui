//! Relationship variant model: nodes, programs, index, limits, mutations and errors.

use std::collections::{BTreeMap, BTreeSet};

use sytui_protocol::{NodeGeneration, NodeId};

use crate::{
    ByteSpan, DirtyFlags, StyleCapabilityRequirement, StyleCatalogDependency,
    StyleContextGeneration, StyleLocalStateKey, StyleLocalVariantContext,
    StyleLocalVariantPredicate, UtilityParseError,
};

/// Maximum nodes retained by one relationship index.
pub const MAX_STYLE_RELATIONSHIP_NODES: usize = crate::MAX_LAYOUT_NODES;
/// Maximum root-to-leaf depth admitted by one relationship index.
pub const MAX_STYLE_RELATIONSHIP_DEPTH: usize = crate::MAX_LAYOUT_DEPTH;
/// Maximum children retained by one indexed parent.
pub const MAX_STYLE_RELATIONSHIP_FANOUT: usize = crate::MAX_LAYOUT_NODES;
/// Maximum source-order utility tokens in one relationship program.
pub const MAX_STYLE_RELATIONSHIP_VARIANTS: usize = crate::MAX_CLASS_NAME_TOKENS;
/// Maximum relationship prefixes in one utility token.
pub const MAX_STYLE_RELATIONSHIP_PREDICATES: usize = crate::MAX_VARIANT_PREFIXES;
/// Maximum relationship edges for one target.
pub const MAX_STYLE_RELATIONSHIP_EDGES: usize =
    MAX_STYLE_RELATIONSHIP_FANOUT * MAX_STYLE_RELATIONSHIP_PREDICATES;

/// A generation-checked retained node identity.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct RelationshipNode {
    id: NodeId,
    generation: NodeGeneration,
}

impl RelationshipNode {
    /// Construct an identity from existing protocol ID and generation values.
    #[must_use]
    pub const fn new(id: NodeId, generation: NodeGeneration) -> Self {
        Self { id, generation }
    }

    /// Return the protocol node ID.
    #[must_use]
    pub const fn id(self) -> NodeId {
        self.id
    }

    /// Return the generation used for stale-reference checks.
    #[must_use]
    pub const fn generation(self) -> NodeGeneration {
        self.generation
    }
}

/// Relationship family represented by a prefix.
#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleRelationshipKind {
    /// An ancestor/group state can activate a descendant.
    #[default]
    Group,
    /// A preceding sibling/peer state can activate a following sibling.
    Peer,
}

impl StyleRelationshipKind {
    /// Return the stable prefix family spelling.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Group => "group",
            Self::Peer => "peer",
        }
    }

    /// Return the explicit dependency label for this relationship family.
    #[must_use]
    pub const fn dependency_label(self) -> &'static str {
        match self {
            Self::Group => "ancestor-relationship",
            Self::Peer => "sibling-relationship",
        }
    }

    /// Return whether this is an ancestor/group relationship.
    #[must_use]
    pub const fn is_group(self) -> bool {
        matches!(self, Self::Group)
    }

    /// Return whether this is a sibling/peer relationship.
    #[must_use]
    pub const fn is_peer(self) -> bool {
        matches!(self, Self::Peer)
    }
}

/// One compiled group or peer predicate.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum StyleRelationshipPredicate {
    /// Match one ancestor/group local state or data value.
    Group(StyleLocalVariantPredicate),
    /// Match one preceding sibling/peer local state or data value.
    Peer(StyleLocalVariantPredicate),
}

impl StyleRelationshipPredicate {
    /// Construct an ancestor/group predicate.
    #[must_use]
    pub const fn group(predicate: StyleLocalVariantPredicate) -> Self {
        Self::Group(predicate)
    }

    /// Construct a preceding sibling/peer predicate.
    #[must_use]
    pub const fn peer(predicate: StyleLocalVariantPredicate) -> Self {
        Self::Peer(predicate)
    }

    /// Return the relationship family.
    #[must_use]
    pub const fn kind(&self) -> StyleRelationshipKind {
        match self {
            Self::Group(_) => StyleRelationshipKind::Group,
            Self::Peer(_) => StyleRelationshipKind::Peer,
        }
    }

    /// Return the local state/data predicate.
    #[must_use]
    pub const fn local(&self) -> &StyleLocalVariantPredicate {
        match self {
            Self::Group(predicate) | Self::Peer(predicate) => predicate,
        }
    }

    /// Return a local state key, when this predicate is boolean state.
    #[must_use]
    pub const fn state(&self) -> Option<StyleLocalStateKey> {
        self.local().state()
    }

    /// Return a local data key/value, when this predicate is data state.
    #[must_use]
    pub fn data(&self) -> Option<(&str, &str)> {
        self.local().data()
    }
}

/// One explicit runtime dependency retained by a relationship program.
#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct StyleRelationshipDependency {
    kind: StyleRelationshipKind,
    predicate: StyleLocalVariantPredicate,
    dependency: StyleCatalogDependency,
    generation: StyleContextGeneration,
    required_capability: StyleCapabilityRequirement,
}

impl StyleRelationshipDependency {
    /// Return the relationship family.
    #[must_use]
    pub const fn kind(&self) -> StyleRelationshipKind {
        self.kind
    }

    /// Return the local state/data predicate.
    #[must_use]
    pub const fn predicate(&self) -> &StyleLocalVariantPredicate {
        &self.predicate
    }

    /// Return the runtime dependency family.
    #[must_use]
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation.
    #[must_use]
    pub const fn generation(&self) -> StyleContextGeneration {
        self.generation
    }

    /// Return any capability required by this predicate.
    #[must_use]
    pub const fn required_capability(&self) -> StyleCapabilityRequirement {
        self.required_capability
    }
}

/// Deterministic deduplicated dependencies retained by one program.
#[derive(Clone, Debug, Default, Eq, Hash, PartialEq)]
pub struct StyleRelationshipDependencies {
    entries: Vec<StyleRelationshipDependency>,
}

impl StyleRelationshipDependencies {
    /// Return dependencies in canonical relationship/predicate order.
    pub fn iter(&self) -> impl Iterator<Item = &StyleRelationshipDependency> {
        self.entries.iter()
    }

    /// Return the dependency count.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no relationship dependency was compiled.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return whether every dependency is frame-scoped local state.
    #[must_use]
    pub fn is_frame_state_only(&self) -> bool {
        self.entries.iter().all(|entry| {
            entry.dependency == StyleCatalogDependency::State
                && entry.generation == StyleContextGeneration::Frame
        })
    }
}

/// Invalidation metadata shared by relationship programs and updates.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleRelationshipVariantInvalidation {
    flags: DirtyFlags,
    dependency: StyleCatalogDependency,
    generation: StyleContextGeneration,
}

impl StyleRelationshipVariantInvalidation {
    const fn frame_state() -> Self {
        Self {
            flags: DirtyFlags::ALL,
            dependency: StyleCatalogDependency::State,
            generation: StyleContextGeneration::Frame,
        }
    }

    /// Return retained work flags affected by relationship state.
    #[must_use]
    pub const fn dirty_flags(self) -> DirtyFlags {
        self.flags
    }

    /// Return the runtime dependency family.
    #[must_use]
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation.
    #[must_use]
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return whether this is frame-scoped local state.
    #[must_use]
    pub const fn is_frame_state_only(self) -> bool {
        matches!(self.dependency, StyleCatalogDependency::State)
            && matches!(self.generation, StyleContextGeneration::Frame)
    }
}

/// One source-order relationship-bearing utility token.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRelationshipVariant {
    token_index: usize,
    token: String,
    predicates: Vec<StyleRelationshipPredicate>,
}

impl StyleRelationshipVariant {
    /// Construct one source-order relationship variant.
    #[must_use]
    pub fn new(
        token_index: usize,
        token: impl Into<String>,
        predicates: Vec<StyleRelationshipPredicate>,
    ) -> Self {
        Self { token_index, token: token.into(), predicates }
    }

    /// Return the source-order token index.
    #[must_use]
    pub const fn token_index(&self) -> usize {
        self.token_index
    }

    /// Return the original token spelling.
    #[must_use]
    pub fn token(&self) -> &str {
        &self.token
    }

    /// Return relationship predicates in source order.
    #[must_use]
    pub fn predicates(&self) -> &[StyleRelationshipPredicate] {
        &self.predicates
    }

    /// Return whether this token contains a relationship prefix.
    #[must_use]
    pub fn has_relationship(&self) -> bool {
        !self.predicates.is_empty()
    }
}

/// Immutable, deterministic compiled relationship predicates.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRelationshipProgram {
    variants: Vec<StyleRelationshipVariant>,
    dependencies: StyleRelationshipDependencies,
}

/// Result of evaluating one relationship program for one target.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct StyleRelationshipEvaluation {
    target: RelationshipNode,
    active_tokens: Vec<bool>,
    dependencies: StyleRelationshipDependencies,
    invalidation: StyleRelationshipVariantInvalidation,
}

impl StyleRelationshipEvaluation {
    /// Return the evaluated target.
    #[must_use]
    pub const fn target(&self) -> RelationshipNode {
        self.target
    }

    /// Return whether one source-order token's relationship predicates match.
    #[must_use]
    pub fn token_is_active(&self, index: usize) -> Option<bool> {
        self.active_tokens.get(index).copied()
    }

    /// Return source-order token decisions.
    #[must_use]
    pub fn active_tokens(&self) -> &[bool] {
        &self.active_tokens
    }

    /// Return whether one source-order token is active.
    #[must_use]
    pub fn is_active(&self, index: usize) -> bool {
        self.token_is_active(index).unwrap_or(false)
    }

    /// Return dependencies consulted by this evaluation.
    #[must_use]
    pub const fn dependencies(&self) -> &StyleRelationshipDependencies {
        &self.dependencies
    }

    /// Return invalidation metadata for this evaluation.
    #[must_use]
    pub const fn invalidation(&self) -> StyleRelationshipVariantInvalidation {
        self.invalidation
    }

    /// Return retained work flags affected by relationship state changes.
    #[must_use]
    pub const fn dirty_flags(&self) -> DirtyFlags {
        self.invalidation.dirty_flags()
    }
}

/// Custom bounds for one relationship index.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct StyleRelationshipLimits {
    /// Maximum indexed nodes.
    pub max_nodes: usize,
    /// Maximum root-to-leaf depth.
    pub max_depth: usize,
    /// Maximum children per parent.
    pub max_fanout: usize,
    /// Maximum source-order variants per program.
    pub max_variants: usize,
    /// Maximum relationship edges per target.
    pub max_edges: usize,
}

/// Targets invalidated by an index update, sorted by node ID/generation.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct StyleRelationshipUpdateInvalidation {
    targets: Vec<RelationshipNode>,
    metadata: Option<StyleRelationshipVariantInvalidation>,
}

/// Counts reverse-index entries visited by the latest state update.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StyleRelationshipVisitStats {
    reverse_keys: usize,
    reverse_targets: usize,
}

impl StyleRelationshipVisitStats {
    /// Return the number of source/predicate keys inspected.
    pub const fn reverse_keys(self) -> usize {
        self.reverse_keys
    }

    /// Return the number of dependent targets inspected.
    pub const fn reverse_targets(self) -> usize {
        self.reverse_targets
    }
}

impl StyleRelationshipUpdateInvalidation {
    fn empty() -> Self {
        Self::default()
    }

    fn from_set(targets: BTreeSet<RelationshipNode>) -> Self {
        Self {
            metadata: (!targets.is_empty()).then(StyleRelationshipVariantInvalidation::frame_state),
            targets: targets.into_iter().collect(),
        }
    }

    /// Return invalidated target identities.
    #[must_use]
    pub fn targets(&self) -> &[RelationshipNode] {
        &self.targets
    }

    /// Return the number of invalidated targets.
    #[must_use]
    pub fn len(&self) -> usize {
        self.targets.len()
    }

    /// Return whether no target was invalidated.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.targets.is_empty()
    }

    /// Return whether one target was invalidated.
    #[must_use]
    pub fn contains(&self, target: RelationshipNode) -> bool {
        self.targets.contains(&target)
    }

    /// Return dirty flags, or no flags for a no-op update.
    #[must_use]
    pub const fn dirty_flags(&self) -> DirtyFlags {
        match self.metadata {
            Some(metadata) => metadata.dirty_flags(),
            None => DirtyFlags::NONE,
        }
    }

    /// Return the dependency family, or `None` for a no-op update.
    #[must_use]
    pub const fn dependency(&self) -> StyleCatalogDependency {
        match self.metadata {
            Some(metadata) => metadata.dependency(),
            None => StyleCatalogDependency::None,
        }
    }

    /// Return the generation scope, or `Static` for a no-op update.
    #[must_use]
    pub const fn generation(&self) -> StyleContextGeneration {
        match self.metadata {
            Some(metadata) => metadata.generation(),
            None => StyleContextGeneration::Static,
        }
    }
}

/// One explicit retained-tree/index update.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum StyleRelationshipMutation {
    /// Create a root node.
    CreateRoot {
        /// Node to create.
        node: RelationshipNode,
    },
    /// Create an attached child node.
    CreateChild {
        /// Node to create.
        node: RelationshipNode,
        /// Parent the node is attached to.
        parent: RelationshipNode,
    },
    /// Create a detached node.
    CreateDetached {
        /// Node to create.
        node: RelationshipNode,
    },
    /// Append or reparent a node.
    Append {
        /// New parent.
        parent: RelationshipNode,
        /// Node appended.
        child: RelationshipNode,
    },
    /// Insert or reparent a node before an existing sibling.
    InsertBefore {
        /// New parent.
        parent: RelationshipNode,
        /// Node inserted.
        child: RelationshipNode,
        /// Sibling the node is inserted before.
        before: RelationshipNode,
    },
    /// Detach a child while retaining its subtree.
    Remove {
        /// Parent the child is detached from.
        parent: RelationshipNode,
        /// Node detached.
        child: RelationshipNode,
    },
    /// Delete a node and its descendants.
    Delete {
        /// Node deleted.
        node: RelationshipNode,
    },
    /// Replace committed local state evidence.
    SetState {
        /// Node whose evidence is replaced.
        node: RelationshipNode,
        /// New committed evidence.
        context: StyleLocalVariantContext,
    },
    /// Replace a target's relationship program.
    SetProgram {
        /// Target node.
        node: RelationshipNode,
        /// Program installed on the node.
        program: StyleRelationshipProgram,
    },
    /// Remove a target's relationship program.
    RemoveProgram {
        /// Target node.
        node: RelationshipNode,
    },
}

#[derive(Clone, Debug)]
struct IndexedNode {
    handle: RelationshipNode,
    parent: Option<NodeId>,
    children: Vec<NodeId>,
    state: StyleLocalVariantContext,
    program: Option<StyleRelationshipProgram>,
    edges: BTreeSet<RelationshipEdge>,
    root: bool,
}

#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct RelationshipEdge {
    kind: StyleRelationshipKind,
    source: NodeId,
    predicate: StyleLocalVariantPredicate,
}

#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
struct ReverseKey {
    kind: StyleRelationshipKind,
    source: NodeId,
    predicate: StyleLocalVariantPredicate,
}

/// Retained relationship topology and reverse dependency index.
#[derive(Clone, Debug)]
pub struct StyleRelationshipIndex {
    limits: StyleRelationshipLimits,
    nodes: sytui_engine_core::ChunkedMap<IndexedNode>,
    reverse: BTreeMap<ReverseKey, BTreeSet<NodeId>>,
    source_keys: BTreeMap<NodeId, BTreeSet<ReverseKey>>,
    visit_stats: StyleRelationshipVisitStats,
}

impl Default for StyleRelationshipIndex {
    fn default() -> Self {
        Self::new()
    }
}

impl StyleRelationshipIndex {
    /// Construct an empty index with canonical bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::with_limits_unchecked(StyleRelationshipLimits::default())
    }

    /// Construct an empty index with explicit bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when `limits` is outside the canonical ceilings.
    pub fn with_limits(limits: StyleRelationshipLimits) -> Result<Self, StyleRelationshipError> {
        limits.validate()?;
        Ok(Self::with_limits_unchecked(limits))
    }

    fn with_limits_unchecked(limits: StyleRelationshipLimits) -> Self {
        Self {
            limits,
            nodes: sytui_engine_core::ChunkedMap::default(),
            reverse: BTreeMap::new(),
            source_keys: BTreeMap::new(),
            visit_stats: StyleRelationshipVisitStats::default(),
        }
    }

    /// Return the active bounds.
    #[must_use]
    pub const fn limits(&self) -> StyleRelationshipLimits {
        self.limits
    }

    /// Return the indexed node count.
    #[must_use]
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Return whether the index is empty.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Return whether an exact generation-checked node is indexed.
    #[must_use]
    pub fn contains(&self, node: RelationshipNode) -> bool {
        self.nodes.get(&node.id).is_some_and(|entry| entry.handle == node)
    }

    /// Return reverse-index visit counts from the latest state update.
    #[must_use]
    pub const fn visit_stats(&self) -> StyleRelationshipVisitStats {
        self.visit_stats
    }

    /// Clear reverse-index visit counters.
    pub const fn reset_visit_stats(&mut self) {
        self.visit_stats = StyleRelationshipVisitStats { reverse_keys: 0, reverse_targets: 0 };
    }

    /// Return one node's current parent.
    ///
    /// # Errors
    ///
    /// Returns an error when `node` is absent or stale.
    pub fn parent(
        &self,
        node: RelationshipNode,
    ) -> Result<Option<RelationshipNode>, StyleRelationshipError> {
        let entry = self.require(node)?;
        Ok(entry.parent.and_then(|parent| self.nodes.get(&parent).map(|entry| entry.handle)))
    }

    /// Return one node's children in retained order.
    ///
    /// # Errors
    ///
    /// Returns an error when `node` is absent or stale.
    pub fn children(
        &self,
        node: RelationshipNode,
    ) -> Result<Vec<RelationshipNode>, StyleRelationshipError> {
        let entry = self.require(node)?;
        Ok(entry
            .children
            .iter()
            .filter_map(|child| self.nodes.get(child).map(|entry| entry.handle))
            .collect())
    }
}

impl IndexedNode {
    fn new(handle: RelationshipNode, parent: Option<NodeId>, root: bool) -> Self {
        Self {
            handle,
            parent,
            children: Vec::new(),
            state: StyleLocalVariantContext::new(),
            program: None,
            edges: BTreeSet::new(),
            root,
        }
    }
}

/// Stable relationship admission/error classification.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
#[non_exhaustive]
pub enum StyleRelationshipErrorKind {
    /// Utility tokenization failed.
    Tokenizer,
    /// A relationship prefix is unsupported or malformed.
    UnsupportedVariant,
    /// A generic input is malformed.
    InvalidInput,
    /// A source-order token index was duplicated.
    DuplicateVariant,
    /// A node was not found.
    MissingNode,
    /// A generation-checked reference is stale.
    StaleGeneration,
    /// An update would create a cycle.
    CycleDetected,
    /// The node bound was exceeded.
    NodeLimitExceeded,
    /// The depth bound was exceeded.
    DepthExceeded,
    /// The parent fanout bound was exceeded.
    FanoutExceeded,
    /// The program variant bound was exceeded.
    VariantLimitExceeded,
    /// A token predicate bound was exceeded.
    PredicateLimitExceeded,
    /// A target edge bound was exceeded.
    EdgeLimitExceeded,
    /// A node ID was already indexed.
    DuplicateNode,
}

/// Error returned by relationship compilation and index updates.
#[derive(Clone, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum StyleRelationshipError {
    /// Utility tokenization failed.
    Tokenizer(UtilityParseError),
    /// A relationship prefix is unsupported or malformed.
    UnsupportedVariant {
        /// Source span of the variant.
        span: ByteSpan,
        /// Unsupported prefix.
        prefix: String,
    },
    /// A generic malformed input.
    InvalidInput(String),
    /// A malformed input with a stable specialized classification.
    Invalid {
        /// Stable classification.
        kind: StyleRelationshipErrorKind,
        /// Human-readable description.
        message: String,
    },
    /// A duplicate source-order token index.
    DuplicateVariant(String),
    /// A missing node ID.
    MissingNode(NodeId),
    /// A stale generation-checked node.
    StaleGeneration(RelationshipNode),
    /// A bounded relationship collection is full.
    Limit {
        /// Stable classification.
        kind: StyleRelationshipErrorKind,
        /// Human-readable description.
        message: String,
    },
}

mod lowering;
mod parsing;
#[cfg(test)]
mod tests;
mod validation;

pub use lowering::{
    StyleRelationshipVariantCompiler, compile_style_relationship_variant_source,
    compile_style_relationship_variants,
};
