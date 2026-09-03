//! Bounded ancestor/group and sibling/peer style relationships.
//!
//! The compiler keeps relationship prefixes separate from utility values.
//! [`StyleRelationshipIndex`] owns the retained topology and reverse
//! dependency edges. A state update therefore visits only targets that
//! reference that source; a tree update rewires only the moved subtree and
//! affected sibling lists.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt, mem,
};

use sytui_protocol::{NodeGeneration, NodeId};

use crate::{
    ByteSpan, DirtyFlags, ParsedUtilityList, StyleCapabilityRequirement, StyleCatalog,
    StyleCatalogDependency, StyleContextGeneration, StyleLocalStateKey, StyleLocalVariantContext,
    StyleLocalVariantPredicate, UtilityParseError,
};

/// Maximum nodes retained by one relationship index.
pub const MAX_STYLE_RELATIONSHIP_NODES: usize = crate::MAX_LAYOUT_NODES;
/// Maximum root-to-leaf depth admitted by one relationship index.
pub const MAX_STYLE_RELATIONSHIP_DEPTH: usize = crate::MAX_LAYOUT_DEPTH;
/// Maximum children retained by one indexed parent.
pub const MAX_STYLE_RELATIONSHIP_FANOUT: usize = crate::MAX_CLASS_NAME_TOKENS;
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
    pub const fn id(self) -> NodeId {
        self.id
    }

    /// Return the generation used for stale-reference checks.
    pub const fn generation(self) -> NodeGeneration {
        self.generation
    }

    /// Alias for [`Self::id`].
    pub const fn node_id(self) -> NodeId {
        self.id()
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
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Group => "group",
            Self::Peer => "peer",
        }
    }

    /// Return the explicit dependency label for this relationship family.
    pub const fn dependency_label(self) -> &'static str {
        match self {
            Self::Group => "ancestor-relationship",
            Self::Peer => "sibling-relationship",
        }
    }

    /// Return whether this is an ancestor/group relationship.
    pub const fn is_group(self) -> bool {
        matches!(self, Self::Group)
    }

    /// Return whether this is a sibling/peer relationship.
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
    pub const fn kind(&self) -> StyleRelationshipKind {
        match self {
            Self::Group(_) => StyleRelationshipKind::Group,
            Self::Peer(_) => StyleRelationshipKind::Peer,
        }
    }

    /// Return the local state/data predicate.
    pub const fn local(&self) -> &StyleLocalVariantPredicate {
        match self {
            Self::Group(predicate) | Self::Peer(predicate) => predicate,
        }
    }

    /// Return a local state key, when this predicate is boolean state.
    pub const fn state(&self) -> Option<StyleLocalStateKey> {
        self.local().state()
    }

    /// Return a local data key/value, when this predicate is data state.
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
    pub const fn kind(&self) -> StyleRelationshipKind {
        self.kind
    }

    /// Return the local state/data predicate.
    pub const fn predicate(&self) -> &StyleLocalVariantPredicate {
        &self.predicate
    }

    /// Return the runtime dependency family.
    pub const fn dependency(&self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation.
    pub const fn generation(&self) -> StyleContextGeneration {
        self.generation
    }

    /// Return any capability required by this predicate.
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
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no relationship dependency was compiled.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return whether every dependency is frame-scoped local state.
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
    pub const fn dirty_flags(self) -> DirtyFlags {
        self.flags
    }

    /// Return the runtime dependency family.
    pub const fn dependency(self) -> StyleCatalogDependency {
        self.dependency
    }

    /// Return the invalidating generation.
    pub const fn generation(self) -> StyleContextGeneration {
        self.generation
    }

    /// Return whether this is frame-scoped local state.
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
    pub const fn token_index(&self) -> usize {
        self.token_index
    }

    /// Return the original token spelling.
    pub fn token(&self) -> &str {
        &self.token
    }

    /// Return relationship predicates in source order.
    pub fn predicates(&self) -> &[StyleRelationshipPredicate] {
        &self.predicates
    }

    /// Return whether this token contains a relationship prefix.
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

impl StyleRelationshipProgram {
    /// Compile relationship predicates from an already-tokenized class list.
    ///
    /// Non-relationship prefixes remain in the retained token spelling and
    /// are owned by their respective variant compiler.
    ///
    /// # Errors
    ///
    /// Returns an error when a relationship prefix is malformed or a bound is
    /// exceeded.
    pub fn compile(classes: &ParsedUtilityList) -> Result<Self, StyleRelationshipError> {
        if classes.len() > MAX_STYLE_RELATIONSHIP_VARIANTS {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::VariantLimitExceeded,
                "relationship variant count exceeds its bound",
            ));
        }
        let mut variants = Vec::with_capacity(classes.len());
        for (token_index, token) in classes.iter().enumerate() {
            let mut predicates = Vec::new();
            for prefix in token.prefixes() {
                let Some(predicate) = parse_relationship_prefix(prefix)? else { continue };
                if predicates.len() >= MAX_STYLE_RELATIONSHIP_PREDICATES {
                    return Err(StyleRelationshipError::limit(
                        StyleRelationshipErrorKind::PredicateLimitExceeded,
                        "relationship predicate count exceeds its bound",
                    ));
                }
                predicates.push(predicate);
            }
            variants.push(StyleRelationshipVariant::new(token_index, token.raw(), predicates));
        }
        Self::from_variants(variants)
    }

    /// Build a program from validated source-order variants.
    ///
    /// # Errors
    ///
    /// Returns an error when token indexes, token sizes, or predicate bounds
    /// are invalid.
    pub fn from_variants(
        variants: Vec<StyleRelationshipVariant>,
    ) -> Result<Self, StyleRelationshipError> {
        if variants.len() > MAX_STYLE_RELATIONSHIP_VARIANTS {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::VariantLimitExceeded,
                "relationship variant count exceeds its bound",
            ));
        }
        let mut indexes = BTreeSet::new();
        let mut dependencies = Vec::new();
        for variant in &variants {
            if variant.token().is_empty() || variant.token().len() > crate::MAX_UTILITY_LENGTH {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::InvalidInput,
                    "relationship variant token is outside its byte bound",
                ));
            }
            if !indexes.insert(variant.token_index()) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::DuplicateVariant,
                    "relationship variant token index is duplicated",
                ));
            }
            if variant.token_index() >= MAX_STYLE_RELATIONSHIP_VARIANTS {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::VariantLimitExceeded,
                    "relationship variant token index exceeds its bound",
                ));
            }
            if variant.predicates().len() > MAX_STYLE_RELATIONSHIP_PREDICATES {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::PredicateLimitExceeded,
                    "relationship predicate count exceeds its bound",
                ));
            }
            for predicate in variant.predicates() {
                dependencies.push(StyleRelationshipDependency {
                    kind: predicate.kind(),
                    predicate: predicate.local().clone(),
                    dependency: StyleCatalogDependency::State,
                    generation: StyleContextGeneration::Frame,
                    required_capability: StyleCapabilityRequirement::None,
                });
            }
        }
        dependencies.sort_unstable();
        dependencies.dedup();
        Ok(Self { variants, dependencies: StyleRelationshipDependencies { entries: dependencies } })
    }

    /// Return variants in source order.
    pub fn variants(&self) -> &[StyleRelationshipVariant] {
        &self.variants
    }

    /// Return deterministic runtime dependencies.
    pub const fn dependencies(&self) -> &StyleRelationshipDependencies {
        &self.dependencies
    }

    /// Return the number of source-order variants.
    pub fn len(&self) -> usize {
        self.variants.len()
    }

    /// Return whether no variants are retained.
    pub fn is_empty(&self) -> bool {
        self.variants.is_empty()
    }

    /// Return invalidation metadata for the program.
    pub const fn invalidation(&self) -> StyleRelationshipVariantInvalidation {
        StyleRelationshipVariantInvalidation::frame_state()
    }

    /// Evaluate this program against one indexed target.
    ///
    /// # Errors
    ///
    /// Returns an error when `target` is absent or has a stale generation.
    pub fn evaluate(
        &self,
        index: &StyleRelationshipIndex,
        target: RelationshipNode,
    ) -> Result<StyleRelationshipEvaluation, StyleRelationshipError> {
        index.evaluate_program(target, self)
    }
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
    pub const fn target(&self) -> RelationshipNode {
        self.target
    }

    /// Return whether one source-order token's relationship predicates match.
    pub fn token_is_active(&self, index: usize) -> Option<bool> {
        self.active_tokens.get(index).copied()
    }

    /// Return source-order token decisions.
    pub fn active_tokens(&self) -> &[bool] {
        &self.active_tokens
    }

    /// Return whether one source-order token is active.
    pub fn is_active(&self, index: usize) -> bool {
        self.token_is_active(index).unwrap_or(false)
    }

    /// Return dependencies consulted by this evaluation.
    pub const fn dependencies(&self) -> &StyleRelationshipDependencies {
        &self.dependencies
    }

    /// Return invalidation metadata for this evaluation.
    pub const fn invalidation(&self) -> StyleRelationshipVariantInvalidation {
        self.invalidation
    }

    /// Return retained work flags affected by relationship state changes.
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

impl StyleRelationshipLimits {
    /// Construct and validate custom bounds.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    pub fn new(
        max_nodes: usize,
        max_depth: usize,
        max_fanout: usize,
        max_variants: usize,
    ) -> Result<Self, StyleRelationshipError> {
        let limits = Self {
            max_nodes,
            max_depth,
            max_fanout,
            max_variants,
            max_edges: max_fanout.saturating_mul(MAX_STYLE_RELATIONSHIP_PREDICATES),
        };
        limits.validate()?;
        Ok(limits)
    }

    /// Validate custom bounds against canonical ceilings.
    ///
    /// # Errors
    ///
    /// Returns an error when a bound is zero or exceeds its canonical ceiling.
    pub fn validate(self) -> Result<(), StyleRelationshipError> {
        if self.max_nodes == 0 || self.max_nodes > MAX_STYLE_RELATIONSHIP_NODES {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::NodeLimitExceeded,
                "relationship node limit is outside its bound",
            ));
        }
        if self.max_depth == 0 || self.max_depth > MAX_STYLE_RELATIONSHIP_DEPTH {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::DepthExceeded,
                "relationship depth limit is outside its bound",
            ));
        }
        if self.max_fanout == 0 || self.max_fanout > MAX_STYLE_RELATIONSHIP_FANOUT {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::FanoutExceeded,
                "relationship fanout limit is outside its bound",
            ));
        }
        if self.max_variants == 0 || self.max_variants > MAX_STYLE_RELATIONSHIP_VARIANTS {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::VariantLimitExceeded,
                "relationship variant limit is outside its bound",
            ));
        }
        if self.max_edges == 0 || self.max_edges > MAX_STYLE_RELATIONSHIP_EDGES {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::EdgeLimitExceeded,
                "relationship edge limit is outside its bound",
            ));
        }
        Ok(())
    }
}

impl Default for StyleRelationshipLimits {
    fn default() -> Self {
        Self {
            max_nodes: MAX_STYLE_RELATIONSHIP_NODES,
            max_depth: MAX_STYLE_RELATIONSHIP_DEPTH,
            max_fanout: MAX_STYLE_RELATIONSHIP_FANOUT,
            max_variants: MAX_STYLE_RELATIONSHIP_VARIANTS,
            max_edges: MAX_STYLE_RELATIONSHIP_EDGES,
        }
    }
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
    pub fn targets(&self) -> &[RelationshipNode] {
        &self.targets
    }

    /// Alias for [`Self::targets`].
    pub fn nodes(&self) -> &[RelationshipNode] {
        self.targets()
    }

    /// Return the number of invalidated targets.
    pub fn len(&self) -> usize {
        self.targets.len()
    }

    /// Return whether no target was invalidated.
    pub fn is_empty(&self) -> bool {
        self.targets.is_empty()
    }

    /// Return whether one target was invalidated.
    pub fn contains(&self, target: RelationshipNode) -> bool {
        self.targets.contains(&target)
    }

    /// Return dirty flags, or no flags for a no-op update.
    pub const fn dirty_flags(&self) -> DirtyFlags {
        match self.metadata {
            Some(metadata) => metadata.dirty_flags(),
            None => DirtyFlags::NONE,
        }
    }

    /// Return the dependency family, or `None` for a no-op update.
    pub const fn dependency(&self) -> StyleCatalogDependency {
        match self.metadata {
            Some(metadata) => metadata.dependency(),
            None => StyleCatalogDependency::None,
        }
    }

    /// Return the generation scope, or `Static` for a no-op update.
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
    CreateRoot { node: RelationshipNode },
    /// Create an attached child node.
    CreateChild { node: RelationshipNode, parent: RelationshipNode },
    /// Create a detached node.
    CreateDetached { node: RelationshipNode },
    /// Append or reparent a node.
    Append { parent: RelationshipNode, child: RelationshipNode },
    /// Insert or reparent a node before an existing sibling.
    InsertBefore { parent: RelationshipNode, child: RelationshipNode, before: RelationshipNode },
    /// Detach a child while retaining its subtree.
    Remove { parent: RelationshipNode, child: RelationshipNode },
    /// Delete a node and its descendants.
    Delete { node: RelationshipNode },
    /// Replace committed local state evidence.
    SetState { node: RelationshipNode, context: StyleLocalVariantContext },
    /// Replace a target's relationship program.
    SetProgram { node: RelationshipNode, program: StyleRelationshipProgram },
    /// Remove a target's relationship program.
    RemoveProgram { node: RelationshipNode },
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
    nodes: BTreeMap<NodeId, IndexedNode>,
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
            nodes: BTreeMap::new(),
            reverse: BTreeMap::new(),
            source_keys: BTreeMap::new(),
            visit_stats: StyleRelationshipVisitStats::default(),
        }
    }

    /// Return the active bounds.
    pub const fn limits(&self) -> StyleRelationshipLimits {
        self.limits
    }

    /// Return the indexed node count.
    pub fn len(&self) -> usize {
        self.nodes.len()
    }

    /// Return whether the index is empty.
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Return whether an exact generation-checked node is indexed.
    pub fn contains(&self, node: RelationshipNode) -> bool {
        self.nodes.get(&node.id).is_some_and(|entry| entry.handle == node)
    }

    /// Return reverse-index visit counts from the latest state update.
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

    /// Apply one explicit update.
    ///
    /// # Errors
    ///
    /// Returns an error when identity, topology, or relationship bounds are
    /// invalid. Rejected updates leave the index unchanged.
    pub fn apply(
        &mut self,
        mutation: StyleRelationshipMutation,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        match mutation {
            StyleRelationshipMutation::CreateRoot { node } => self.create_root(node),
            StyleRelationshipMutation::CreateChild { node, parent } => {
                self.create_child(node, parent)
            }
            StyleRelationshipMutation::CreateDetached { node } => self.create_detached(node),
            StyleRelationshipMutation::Append { parent, child } => self.append(parent, child),
            StyleRelationshipMutation::InsertBefore { parent, child, before } => {
                self.insert_before(parent, child, before)
            }
            StyleRelationshipMutation::Remove { parent, child } => self.remove(parent, child),
            StyleRelationshipMutation::Delete { node } => self.delete(node),
            StyleRelationshipMutation::SetState { node, context } => self.set_state(node, context),
            StyleRelationshipMutation::SetProgram { node, program } => {
                self.set_program(node, program)
            }
            StyleRelationshipMutation::RemoveProgram { node } => self.remove_program(node),
        }
    }

    /// Create a root node.
    ///
    /// # Errors
    ///
    /// Returns an error when the node is duplicated or the node bound is full.
    pub fn create_root(
        &mut self,
        node: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.ensure_new(node)?;
        self.nodes.insert(node.id, IndexedNode::new(node, None, true));
        Ok(StyleRelationshipUpdateInvalidation::default())
    }

    /// Create an attached child node.
    ///
    /// # Errors
    ///
    /// Returns an error when the parent is absent/stale or topology bounds are
    /// exceeded.
    pub fn create_child(
        &mut self,
        node: RelationshipNode,
        parent: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.ensure_new(node)?;
        self.require(parent)?;
        self.ensure_attachable(parent.id, node.id, None)?;
        self.nodes.insert(node.id, IndexedNode::new(node, Some(parent.id), false));
        self.nodes
            .get_mut(&parent.id)
            .ok_or_else(|| StyleRelationshipError::missing(parent.id))?
            .children
            .push(node.id);
        Ok(StyleRelationshipUpdateInvalidation::default())
    }

    /// Create a detached node which may be appended later.
    ///
    /// # Errors
    ///
    /// Returns an error when the node is duplicated or the node bound is full.
    pub fn create_detached(
        &mut self,
        node: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.ensure_new(node)?;
        self.nodes.insert(node.id, IndexedNode::new(node, None, false));
        Ok(StyleRelationshipUpdateInvalidation::default())
    }

    /// Append or reparent one retained node.
    ///
    /// # Errors
    ///
    /// Returns an error when an identity is absent/stale or topology bounds are
    /// exceeded.
    pub fn append(
        &mut self,
        parent: RelationshipNode,
        child: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.reparent(parent, child, None)
    }

    /// Insert or reparent a node before an existing sibling.
    ///
    /// # Errors
    ///
    /// Returns an error when an identity is absent/stale, `before` is not a
    /// sibling, or topology bounds are exceeded.
    pub fn insert_before(
        &mut self,
        parent: RelationshipNode,
        child: RelationshipNode,
        before: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.require(before)?;
        if child == before {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::InvalidInput,
                "relationship insert-before nodes must differ",
            ));
        }
        if self.nodes.get(&before.id).and_then(|entry| entry.parent) != Some(parent.id) {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::InvalidInput,
                "relationship before node is not attached to parent",
            ));
        }
        self.reparent(parent, child, Some(before.id))
    }

    /// Detach a child while retaining its subtree.
    ///
    /// # Errors
    ///
    /// Returns an error when an identity is absent/stale or `child` is not
    /// attached to `parent`.
    pub fn remove(
        &mut self,
        parent: RelationshipNode,
        child: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.require(parent)?;
        self.require(child)?;
        if self.nodes.get(&child.id).and_then(|entry| entry.parent) != Some(parent.id) {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::InvalidInput,
                "relationship child is not attached to parent",
            ));
        }
        let subtree = self.subtree_ids(child.id)?;
        let mut affected: BTreeSet<_> = subtree.into_iter().collect();
        affected.extend(self.children_ids(parent.id));
        let mut invalidated = BTreeSet::new();
        self.nodes
            .get_mut(&parent.id)
            .ok_or_else(|| StyleRelationshipError::missing(parent.id))?
            .children
            .retain(|id| *id != child.id);
        self.nodes
            .get_mut(&child.id)
            .ok_or_else(|| StyleRelationshipError::missing(child.id))?
            .parent = None;
        self.refresh_targets(&affected, &mut invalidated);
        Ok(StyleRelationshipUpdateInvalidation::from_set(invalidated))
    }

    /// Delete a node and its retained descendants.
    ///
    /// # Errors
    ///
    /// Returns an error when `node` is absent/stale or a topology bound fails.
    pub fn delete(
        &mut self,
        node: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.require(node)?;
        let subtree = self.subtree_ids(node.id)?;
        let removed: BTreeSet<_> = subtree.iter().copied().collect();
        let parent = self.nodes.get(&node.id).and_then(|entry| entry.parent);
        let mut affected = BTreeSet::new();
        if let Some(parent) = parent {
            affected
                .extend(self.children_ids(parent).into_iter().filter(|id| !removed.contains(id)));
            self.nodes
                .get_mut(&parent)
                .ok_or_else(|| StyleRelationshipError::missing(parent))?
                .children
                .retain(|id| !removed.contains(id));
        }
        let mut invalidated = self
            .reverse_dependents(&removed)
            .into_iter()
            .filter(|target| !removed.contains(&target.id))
            .collect();
        for id in &subtree {
            self.remove_target_edges(*id);
        }
        for id in subtree.iter().rev() {
            self.nodes.remove(id);
        }
        self.refresh_targets(&affected, &mut invalidated);
        Ok(StyleRelationshipUpdateInvalidation::from_set(invalidated))
    }

    /// Replace one node's local state evidence.
    ///
    /// # Errors
    ///
    /// Returns an error when `node` is absent or stale.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "A state update consumes one committed context snapshot."
    )]
    pub fn set_state(
        &mut self,
        node: RelationshipNode,
        context: StyleLocalVariantContext,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        let previous = self.require(node)?.state.clone();
        self.visit_stats = StyleRelationshipVisitStats::default();
        if previous == context {
            return Ok(StyleRelationshipUpdateInvalidation::empty());
        }
        self.nodes
            .get_mut(&node.id)
            .ok_or_else(|| StyleRelationshipError::missing(node.id))?
            .state = context.clone();
        let keys = self.source_keys.get(&node.id).cloned().unwrap_or_default();
        self.visit_stats.reverse_keys = self.visit_stats.reverse_keys.saturating_add(keys.len());
        let mut invalidated = BTreeSet::new();
        for key in keys {
            if predicate_matches(&key.predicate, &previous)
                == predicate_matches(&key.predicate, &context)
            {
                continue;
            }
            if let Some(targets) = self.reverse.get(&key) {
                self.visit_stats.reverse_targets =
                    self.visit_stats.reverse_targets.saturating_add(targets.len());
                invalidated.extend(
                    targets
                        .iter()
                        .filter_map(|target| self.nodes.get(target).map(|entry| entry.handle)),
                );
            }
        }
        Ok(StyleRelationshipUpdateInvalidation::from_set(invalidated))
    }

    /// Replace one local state key while retaining other evidence.
    ///
    /// # Errors
    ///
    /// Returns an error when `node` is absent or stale.
    pub fn set_state_key(
        &mut self,
        node: RelationshipNode,
        key: StyleLocalStateKey,
        value: Option<bool>,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        let mut context = self.require(node)?.state.clone();
        context.set_state(key, value);
        self.set_state(node, context)
    }

    /// Register or replace a target's compiled relationship program.
    ///
    /// # Errors
    ///
    /// Returns an error when `node` is absent/stale or the program exceeds an
    /// active index bound.
    pub fn set_program(
        &mut self,
        node: RelationshipNode,
        program: StyleRelationshipProgram,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.require(node)?;
        if program.len() > self.limits.max_variants {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::VariantLimitExceeded,
                "relationship program exceeds the index variant bound",
            ));
        }
        let edges = self.edges_for_program(node.id, &program)?;
        let old_program = self.nodes.get(&node.id).and_then(|entry| entry.program.clone());
        let old_edges =
            self.nodes.get(&node.id).map_or_else(BTreeSet::new, |entry| entry.edges.clone());
        self.remove_target_edges(node.id);
        self.nodes
            .get_mut(&node.id)
            .ok_or_else(|| StyleRelationshipError::missing(node.id))?
            .program = Some(program);
        self.nodes
            .get_mut(&node.id)
            .ok_or_else(|| StyleRelationshipError::missing(node.id))?
            .edges
            .clone_from(&edges);
        self.add_target_edges(node.id, &edges);
        if old_program == self.nodes.get(&node.id).and_then(|entry| entry.program.clone())
            && old_edges == edges
        {
            return Ok(StyleRelationshipUpdateInvalidation::empty());
        }
        let mut invalidated = BTreeSet::new();
        invalidated.insert(node);
        Ok(StyleRelationshipUpdateInvalidation::from_set(invalidated))
    }

    /// Alias for [`Self::set_program`].
    ///
    /// # Errors
    ///
    /// Returns an error under the same conditions as [`Self::set_program`].
    pub fn register_program(
        &mut self,
        node: RelationshipNode,
        program: StyleRelationshipProgram,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.set_program(node, program)
    }

    /// Remove one target's compiled relationship program.
    ///
    /// # Errors
    ///
    /// Returns an error when `node` is absent or stale.
    pub fn remove_program(
        &mut self,
        node: RelationshipNode,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.require(node)?;
        if self.nodes.get(&node.id).is_some_and(|entry| entry.program.is_none()) {
            return Ok(StyleRelationshipUpdateInvalidation::empty());
        }
        self.remove_target_edges(node.id);
        self.nodes
            .get_mut(&node.id)
            .ok_or_else(|| StyleRelationshipError::missing(node.id))?
            .program = None;
        let mut invalidated = BTreeSet::new();
        invalidated.insert(node);
        Ok(StyleRelationshipUpdateInvalidation::from_set(invalidated))
    }

    /// Return reverse dependents for one source node and family.
    ///
    /// # Errors
    ///
    /// Returns an error when `source` is absent or stale.
    pub fn dependents(
        &self,
        source: RelationshipNode,
        kind: Option<StyleRelationshipKind>,
    ) -> Result<Vec<RelationshipNode>, StyleRelationshipError> {
        self.require(source)?;
        let mut targets = BTreeSet::new();
        if let Some(keys) = self.source_keys.get(&source.id) {
            for key in keys {
                if kind.is_none_or(|expected| expected == key.kind) {
                    if let Some(values) = self.reverse.get(key) {
                        targets.extend(
                            values.iter().filter_map(|target| {
                                self.nodes.get(target).map(|entry| entry.handle)
                            }),
                        );
                    }
                }
            }
        }
        Ok(targets.into_iter().collect())
    }

    /// Evaluate the program registered for one target. An unregistered target
    /// is an empty, inactive result.
    ///
    /// # Errors
    ///
    /// Returns an error when `target` is absent or stale.
    pub fn evaluate(
        &self,
        target: RelationshipNode,
    ) -> Result<StyleRelationshipEvaluation, StyleRelationshipError> {
        let Some(program) = self.nodes.get(&target.id).and_then(|entry| entry.program.as_ref())
        else {
            self.require(target)?;
            return Ok(StyleRelationshipEvaluation {
                target,
                active_tokens: Vec::new(),
                dependencies: StyleRelationshipDependencies::default(),
                invalidation: StyleRelationshipVariantInvalidation::frame_state(),
            });
        };
        self.evaluate_program(target, program)
    }

    fn evaluate_program(
        &self,
        target: RelationshipNode,
        program: &StyleRelationshipProgram,
    ) -> Result<StyleRelationshipEvaluation, StyleRelationshipError> {
        self.require(target)?;
        let ancestors =
            self.ancestor_ids(self.nodes.get(&target.id).and_then(|entry| entry.parent));
        let peers = self.preceding_siblings(target.id);
        let active_tokens = program
            .variants
            .iter()
            .map(|variant| {
                variant.predicates.iter().all(|predicate| {
                    let sources = match predicate.kind() {
                        StyleRelationshipKind::Group => &ancestors,
                        StyleRelationshipKind::Peer => &peers,
                    };
                    sources.iter().any(|source| {
                        self.nodes
                            .get(source)
                            .is_some_and(|entry| predicate_matches(predicate.local(), &entry.state))
                    })
                })
            })
            .collect();
        Ok(StyleRelationshipEvaluation {
            target,
            active_tokens,
            dependencies: program.dependencies.clone(),
            invalidation: program.invalidation(),
        })
    }

    fn reparent(
        &mut self,
        parent: RelationshipNode,
        child: RelationshipNode,
        before: Option<NodeId>,
    ) -> Result<StyleRelationshipUpdateInvalidation, StyleRelationshipError> {
        self.require(parent)?;
        let old_parent = self.require(child)?.parent;
        if self.nodes.get(&child.id).is_some_and(|entry| entry.root) {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::InvalidInput,
                "relationship roots cannot be appended as children",
            ));
        }
        if old_parent == Some(parent.id)
            && before.is_none()
            && self.nodes.get(&parent.id).and_then(|entry| entry.children.last()) == Some(&child.id)
        {
            return Ok(StyleRelationshipUpdateInvalidation::empty());
        }
        self.ensure_attachable(parent.id, child.id, old_parent)?;
        let subtree = self.subtree_ids(child.id)?;
        let mut affected: BTreeSet<_> = subtree.into_iter().collect();
        if let Some(old_parent) = old_parent {
            affected.extend(self.children_ids(old_parent));
        }
        affected.extend(self.children_ids(parent.id));
        let planned =
            self.plan_reparent_edges(&affected, child.id, old_parent, parent.id, before)?;
        if let Some(old_parent) = old_parent {
            self.nodes
                .get_mut(&old_parent)
                .ok_or_else(|| StyleRelationshipError::missing(old_parent))?
                .children
                .retain(|id| *id != child.id);
        }
        self.nodes
            .get_mut(&child.id)
            .ok_or_else(|| StyleRelationshipError::missing(child.id))?
            .parent = Some(parent.id);
        let parent_entry = self
            .nodes
            .get_mut(&parent.id)
            .ok_or_else(|| StyleRelationshipError::missing(parent.id))?;
        let position = before
            .and_then(|before| parent_entry.children.iter().position(|id| *id == before))
            .unwrap_or(parent_entry.children.len());
        parent_entry.children.insert(position, child.id);
        let mut invalidated = BTreeSet::new();
        self.refresh_planned_targets(planned, &mut invalidated);
        Ok(StyleRelationshipUpdateInvalidation::from_set(invalidated))
    }

    fn ensure_new(&self, node: RelationshipNode) -> Result<(), StyleRelationshipError> {
        if self.nodes.len() >= self.limits.max_nodes {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::NodeLimitExceeded,
                "relationship node limit exceeded",
            ));
        }
        if self.nodes.contains_key(&node.id) {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::DuplicateNode,
                "relationship node is already indexed",
            ));
        }
        Ok(())
    }

    fn ensure_attachable(
        &self,
        parent: NodeId,
        child: NodeId,
        old_parent: Option<NodeId>,
    ) -> Result<(), StyleRelationshipError> {
        let Some(parent_entry) = self.nodes.get(&parent) else {
            return Err(StyleRelationshipError::missing(parent));
        };
        if old_parent != Some(parent) && parent_entry.children.len() >= self.limits.max_fanout {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::FanoutExceeded,
                "relationship parent fanout exceeded",
            ));
        }
        if parent == child || self.is_descendant(parent, child)? {
            return Err(StyleRelationshipError::invalid(
                StyleRelationshipErrorKind::CycleDetected,
                "relationship update would create a cycle",
            ));
        }
        let parent_depth = self.depth(parent)?;
        let subtree_height =
            if self.nodes.contains_key(&child) { self.subtree_height(child)? } else { 1 };
        if parent_depth
            .checked_add(1)
            .and_then(|depth| depth.checked_add(subtree_height.saturating_sub(1)))
            .is_none_or(|depth| depth > self.limits.max_depth)
        {
            return Err(StyleRelationshipError::limit(
                StyleRelationshipErrorKind::DepthExceeded,
                "relationship tree depth exceeded",
            ));
        }
        Ok(())
    }

    fn require(&self, node: RelationshipNode) -> Result<&IndexedNode, StyleRelationshipError> {
        let Some(entry) = self.nodes.get(&node.id) else {
            return Err(StyleRelationshipError::missing(node.id));
        };
        if entry.handle.generation != node.generation {
            return Err(StyleRelationshipError::stale(node));
        }
        Ok(entry)
    }

    fn depth(&self, node: NodeId) -> Result<usize, StyleRelationshipError> {
        let mut current = Some(node);
        let mut seen = BTreeSet::new();
        let mut depth = 0usize;
        while let Some(id) = current {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if depth > self.limits.max_depth {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship tree depth exceeded",
                ));
            }
            current = self.nodes.get(&id).and_then(|entry| entry.parent);
            depth = depth.saturating_add(1);
        }
        Ok(depth.saturating_sub(1))
    }

    fn is_descendant(
        &self,
        node: NodeId,
        possible_ancestor: NodeId,
    ) -> Result<bool, StyleRelationshipError> {
        let mut current = Some(node);
        let mut seen = BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if id == possible_ancestor {
                return Ok(true);
            }
            if seen.len() > self.limits.max_depth.saturating_add(1) {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship tree depth exceeded",
                ));
            }
            current = self.nodes.get(&id).and_then(|entry| entry.parent);
        }
        Ok(false)
    }

    fn subtree_ids(&self, root: NodeId) -> Result<Vec<NodeId>, StyleRelationshipError> {
        let mut output = Vec::new();
        let mut stack = vec![(root, 0usize)];
        let mut seen = BTreeSet::new();
        while let Some((id, depth)) = stack.pop() {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if output.len() >= self.limits.max_nodes {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::NodeLimitExceeded,
                    "relationship subtree exceeds the node bound",
                ));
            }
            if depth > self.limits.max_depth {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship subtree depth exceeded",
                ));
            }
            output.push(id);
            let Some(entry) = self.nodes.get(&id) else {
                return Err(StyleRelationshipError::missing(id));
            };
            if entry.children.len() > self.limits.max_fanout {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::FanoutExceeded,
                    "relationship subtree fanout exceeded",
                ));
            }
            for child in entry.children.iter().rev() {
                stack.push((*child, depth.saturating_add(1)));
            }
        }
        Ok(output)
    }

    fn subtree_height(&self, root: NodeId) -> Result<usize, StyleRelationshipError> {
        let mut stack = vec![(root, 1usize)];
        let mut seen = BTreeSet::new();
        let mut height = 1usize;
        while let Some((id, depth)) = stack.pop() {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if depth > self.limits.max_depth.saturating_add(1) {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship subtree depth exceeded",
                ));
            }
            height = height.max(depth);
            let Some(entry) = self.nodes.get(&id) else {
                return Err(StyleRelationshipError::missing(id));
            };
            for child in &entry.children {
                stack.push((*child, depth.saturating_add(1)));
            }
        }
        Ok(height)
    }

    fn children_ids(&self, parent: NodeId) -> Vec<NodeId> {
        self.nodes.get(&parent).map_or_else(Vec::new, |entry| entry.children.clone())
    }

    fn ancestor_ids(&self, mut current: Option<NodeId>) -> Vec<NodeId> {
        let mut ancestors = Vec::new();
        let mut seen = BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) || ancestors.len() >= self.limits.max_depth {
                return Vec::new();
            }
            ancestors.push(id);
            current = self.nodes.get(&id).and_then(|entry| entry.parent);
        }
        ancestors
    }

    fn preceding_siblings(&self, target: NodeId) -> Vec<NodeId> {
        let Some(parent) = self.nodes.get(&target).and_then(|entry| entry.parent) else {
            return Vec::new();
        };
        let Some(parent) = self.nodes.get(&parent) else { return Vec::new() };
        let Some(position) = parent.children.iter().position(|id| *id == target) else {
            return Vec::new();
        };
        parent.children[..position].to_vec()
    }

    fn edges_for_program(
        &self,
        target: NodeId,
        program: &StyleRelationshipProgram,
    ) -> Result<BTreeSet<RelationshipEdge>, StyleRelationshipError> {
        let Some(entry) = self.nodes.get(&target) else {
            return Err(StyleRelationshipError::missing(target));
        };
        let ancestors = self.ancestor_ids(entry.parent);
        let peers = self.preceding_siblings(target);
        self.edges_for_sources(program, &ancestors, &peers)
    }

    fn edges_for_sources(
        &self,
        program: &StyleRelationshipProgram,
        ancestors: &[NodeId],
        peers: &[NodeId],
    ) -> Result<BTreeSet<RelationshipEdge>, StyleRelationshipError> {
        let mut edges = BTreeSet::new();
        for variant in &program.variants {
            for predicate in &variant.predicates {
                let sources = match predicate.kind() {
                    StyleRelationshipKind::Group => ancestors,
                    StyleRelationshipKind::Peer => peers,
                };
                for source in sources {
                    let inserted = edges.insert(RelationshipEdge {
                        kind: predicate.kind(),
                        source: *source,
                        predicate: predicate.local().clone(),
                    });
                    if inserted && edges.len() > self.limits.max_edges {
                        return Err(StyleRelationshipError::limit(
                            StyleRelationshipErrorKind::EdgeLimitExceeded,
                            "relationship target edge bound exceeded",
                        ));
                    }
                }
            }
        }
        Ok(edges)
    }

    fn plan_reparent_edges(
        &self,
        targets: &BTreeSet<NodeId>,
        child: NodeId,
        old_parent: Option<NodeId>,
        new_parent: NodeId,
        before: Option<NodeId>,
    ) -> Result<BTreeMap<NodeId, BTreeSet<RelationshipEdge>>, StyleRelationshipError> {
        let mut planned = BTreeMap::new();
        for target in targets {
            let Some(program) = self.nodes.get(target).and_then(|entry| entry.program.as_ref())
            else {
                continue;
            };
            let ancestors = self.projected_ancestors(*target, child, new_parent)?;
            let peers = self.projected_peers(*target, child, old_parent, new_parent, before);
            planned.insert(*target, self.edges_for_sources(program, &ancestors, &peers)?);
        }
        Ok(planned)
    }

    fn projected_ancestors(
        &self,
        target: NodeId,
        child: NodeId,
        new_parent: NodeId,
    ) -> Result<Vec<NodeId>, StyleRelationshipError> {
        let mut current = if target == child {
            Some(new_parent)
        } else {
            self.nodes.get(&target).and_then(|entry| entry.parent)
        };
        let mut ancestors = Vec::new();
        let mut seen = BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) {
                return Err(StyleRelationshipError::invalid(
                    StyleRelationshipErrorKind::CycleDetected,
                    "relationship tree contains a cycle",
                ));
            }
            if ancestors.len() >= self.limits.max_depth {
                return Err(StyleRelationshipError::limit(
                    StyleRelationshipErrorKind::DepthExceeded,
                    "relationship tree depth exceeded",
                ));
            }
            ancestors.push(id);
            current = if id == child {
                Some(new_parent)
            } else {
                self.nodes.get(&id).and_then(|entry| entry.parent)
            };
        }
        Ok(ancestors)
    }

    fn projected_peers(
        &self,
        target: NodeId,
        child: NodeId,
        old_parent: Option<NodeId>,
        new_parent: NodeId,
        before: Option<NodeId>,
    ) -> Vec<NodeId> {
        let parent = if target == child {
            Some(new_parent)
        } else {
            self.nodes.get(&target).and_then(|entry| entry.parent)
        };
        let Some(parent) = parent else { return Vec::new() };
        let mut children = self.children_ids(parent);
        if old_parent == Some(parent) {
            children.retain(|id| *id != child);
        }
        if new_parent == parent {
            let position = before
                .and_then(|before| children.iter().position(|id| *id == before))
                .unwrap_or(children.len());
            children.insert(position, child);
        }
        children
            .iter()
            .position(|id| *id == target)
            .map_or_else(Vec::new, |position| children[..position].to_vec())
    }

    fn refresh_targets(
        &mut self,
        targets: &BTreeSet<NodeId>,
        invalidated: &mut BTreeSet<RelationshipNode>,
    ) {
        for target in targets {
            self.refresh_target(*target, invalidated);
        }
    }

    fn refresh_planned_targets(
        &mut self,
        planned: BTreeMap<NodeId, BTreeSet<RelationshipEdge>>,
        invalidated: &mut BTreeSet<RelationshipNode>,
    ) {
        for (target, edges) in planned {
            self.replace_target_edges(target, edges, invalidated);
        }
    }

    fn refresh_target(&mut self, target: NodeId, invalidated: &mut BTreeSet<RelationshipNode>) {
        let Some(program) = self.nodes.get(&target).and_then(|entry| entry.program.clone()) else {
            return;
        };
        let Ok(new_edges) = self.edges_for_program(target, &program) else {
            // A topology update can only reduce the old candidate set after
            // validation. If a malformed external state ever violates that
            // invariant, clear the edge set and fail closed.
            self.replace_target_edges(target, BTreeSet::new(), invalidated);
            return;
        };
        self.replace_target_edges(target, new_edges, invalidated);
    }

    fn replace_target_edges(
        &mut self,
        target: NodeId,
        new_edges: BTreeSet<RelationshipEdge>,
        invalidated: &mut BTreeSet<RelationshipNode>,
    ) {
        let old_edges = self
            .nodes
            .get_mut(&target)
            .map_or_else(BTreeSet::new, |entry| mem::take(&mut entry.edges));
        if old_edges == new_edges {
            if let Some(entry) = self.nodes.get_mut(&target) {
                entry.edges = new_edges;
            }
            return;
        }
        for edge in &old_edges {
            self.remove_reverse_edge(target, edge);
        }
        self.add_target_edges(target, &new_edges);
        if let Some(entry) = self.nodes.get_mut(&target) {
            entry.edges = new_edges;
            invalidated.insert(entry.handle);
        }
    }

    fn remove_target_edges(&mut self, target: NodeId) {
        let old_edges = self
            .nodes
            .get_mut(&target)
            .map_or_else(BTreeSet::new, |entry| mem::take(&mut entry.edges));
        for edge in &old_edges {
            self.remove_reverse_edge(target, edge);
        }
    }

    fn add_target_edges(&mut self, target: NodeId, edges: &BTreeSet<RelationshipEdge>) {
        for edge in edges {
            let key = ReverseKey {
                kind: edge.kind,
                source: edge.source,
                predicate: edge.predicate.clone(),
            };
            self.reverse.entry(key.clone()).or_default().insert(target);
            self.source_keys.entry(edge.source).or_default().insert(key);
        }
    }

    fn remove_reverse_edge(&mut self, target: NodeId, edge: &RelationshipEdge) {
        let key =
            ReverseKey { kind: edge.kind, source: edge.source, predicate: edge.predicate.clone() };
        if let Some(targets) = self.reverse.get_mut(&key) {
            targets.remove(&target);
            if targets.is_empty() {
                self.reverse.remove(&key);
                if let Some(keys) = self.source_keys.get_mut(&edge.source) {
                    keys.remove(&key);
                    if keys.is_empty() {
                        self.source_keys.remove(&edge.source);
                    }
                }
            }
        }
    }

    fn reverse_dependents(&self, sources: &BTreeSet<NodeId>) -> BTreeSet<RelationshipNode> {
        sources
            .iter()
            .filter_map(|source| self.source_keys.get(source))
            .flat_map(|keys| keys.iter())
            .filter_map(|key| self.reverse.get(key))
            .flat_map(|targets| targets.iter())
            .filter_map(|target| self.nodes.get(target).map(|entry| entry.handle))
            .collect()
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
pub enum StyleRelationshipError {
    /// Utility tokenization failed.
    Tokenizer(UtilityParseError),
    /// A relationship prefix is unsupported or malformed.
    UnsupportedVariant { span: ByteSpan, prefix: String },
    /// A generic malformed input.
    InvalidInput(String),
    /// A malformed input with a stable specialized classification.
    Invalid { kind: StyleRelationshipErrorKind, message: String },
    /// A duplicate source-order token index.
    DuplicateVariant(String),
    /// A missing node ID.
    MissingNode(NodeId),
    /// A stale generation-checked node.
    StaleGeneration(RelationshipNode),
    /// A bounded relationship collection is full.
    Limit { kind: StyleRelationshipErrorKind, message: String },
}

impl StyleRelationshipError {
    fn invalid(kind: StyleRelationshipErrorKind, message: impl Into<String>) -> Self {
        if matches!(kind, StyleRelationshipErrorKind::DuplicateVariant) {
            Self::DuplicateVariant(message.into())
        } else if matches!(kind, StyleRelationshipErrorKind::InvalidInput) {
            Self::InvalidInput(message.into())
        } else {
            Self::Invalid { kind, message: message.into() }
        }
    }

    fn limit(kind: StyleRelationshipErrorKind, message: impl Into<String>) -> Self {
        Self::Limit { kind, message: message.into() }
    }

    fn missing(node: NodeId) -> Self {
        Self::MissingNode(node)
    }

    fn stale(node: RelationshipNode) -> Self {
        Self::StaleGeneration(node)
    }

    /// Return the stable failure classification.
    pub const fn kind(&self) -> StyleRelationshipErrorKind {
        match self {
            Self::Tokenizer(_) => StyleRelationshipErrorKind::Tokenizer,
            Self::UnsupportedVariant { .. } => StyleRelationshipErrorKind::UnsupportedVariant,
            Self::InvalidInput(_) => StyleRelationshipErrorKind::InvalidInput,
            Self::Invalid { kind, .. } | Self::Limit { kind, .. } => *kind,
            Self::DuplicateVariant(_) => StyleRelationshipErrorKind::DuplicateVariant,
            Self::MissingNode(_) => StyleRelationshipErrorKind::MissingNode,
            Self::StaleGeneration(_) => StyleRelationshipErrorKind::StaleGeneration,
        }
    }

    /// Return the offending source span, when available.
    pub const fn span(&self) -> Option<ByteSpan> {
        match self {
            Self::Tokenizer(error) => Some(error.span()),
            Self::UnsupportedVariant { span, .. } => Some(*span),
            Self::InvalidInput(_)
            | Self::Invalid { .. }
            | Self::DuplicateVariant(_)
            | Self::MissingNode(_)
            | Self::StaleGeneration(_)
            | Self::Limit { .. } => None,
        }
    }
}

impl fmt::Display for StyleRelationshipError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Tokenizer(error) => error.fmt(formatter),
            Self::UnsupportedVariant { prefix, .. } => {
                write!(formatter, "relationship variant {prefix:?} is unsupported")
            }
            Self::InvalidInput(message)
            | Self::Invalid { message, .. }
            | Self::DuplicateVariant(message)
            | Self::Limit { message, .. } => formatter.write_str(message),
            Self::MissingNode(node) => {
                write!(formatter, "relationship node {} is missing", node.get())
            }
            Self::StaleGeneration(node) => write!(
                formatter,
                "relationship node {} generation {} is stale",
                node.id.get(),
                node.generation.get()
            ),
        }
    }
}

impl std::error::Error for StyleRelationshipError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Tokenizer(error) => Some(error),
            Self::UnsupportedVariant { .. }
            | Self::InvalidInput(_)
            | Self::Invalid { .. }
            | Self::DuplicateVariant(_)
            | Self::MissingNode(_)
            | Self::StaleGeneration(_)
            | Self::Limit { .. } => None,
        }
    }
}

impl From<UtilityParseError> for StyleRelationshipError {
    fn from(error: UtilityParseError) -> Self {
        Self::Tokenizer(error)
    }
}

/// Compiler facade matching the other style-variant boundaries.
pub struct StyleRelationshipVariantCompiler<'a> {
    catalog: &'a StyleCatalog,
}

impl<'a> StyleRelationshipVariantCompiler<'a> {
    /// Construct a compiler over a validated style catalog.
    #[must_use]
    pub const fn new(catalog: &'a StyleCatalog) -> Self {
        Self { catalog }
    }

    /// Return the catalog retained by this compiler.
    pub const fn catalog(&self) -> &'a StyleCatalog {
        self.catalog
    }

    /// Compile relationship predicates from a parsed class list.
    ///
    /// # Errors
    ///
    /// Returns an error when a relationship prefix is malformed or a bound is
    /// exceeded.
    pub fn compile(
        &self,
        classes: &ParsedUtilityList,
    ) -> Result<StyleRelationshipProgram, StyleRelationshipError> {
        StyleRelationshipProgram::compile(classes)
    }

    /// Tokenize and compile one class-list source.
    ///
    /// # Errors
    ///
    /// Returns an error when tokenization or relationship admission fails.
    pub fn compile_source(
        &self,
        source: &str,
    ) -> Result<StyleRelationshipProgram, StyleRelationshipError> {
        let classes = crate::tokenize_utility_list(source)?;
        self.compile(&classes)
    }
}

/// Compile relationship predicates from one parsed class list.
///
/// # Errors
///
/// Returns an error when a relationship prefix is malformed or a bound is
/// exceeded.
pub fn compile_style_relationship_variants(
    classes: &ParsedUtilityList,
) -> Result<StyleRelationshipProgram, StyleRelationshipError> {
    StyleRelationshipProgram::compile(classes)
}

/// Tokenize and compile one class-list source's relationship predicates.
///
/// # Errors
///
/// Returns an error when tokenization or relationship admission fails.
pub fn compile_style_relationship_variant_source(
    source: &str,
) -> Result<StyleRelationshipProgram, StyleRelationshipError> {
    let classes = crate::tokenize_utility_list(source)?;
    StyleRelationshipProgram::compile(&classes)
}

fn parse_relationship_prefix(
    prefix: &crate::UtilityVariantPrefix,
) -> Result<Option<StyleRelationshipPredicate>, StyleRelationshipError> {
    let name = prefix.unescaped();
    let (kind, suffix) = if let Some(suffix) = name.strip_prefix("group-") {
        (StyleRelationshipKind::Group, suffix)
    } else if let Some(suffix) = name.strip_prefix("peer-") {
        (StyleRelationshipKind::Peer, suffix)
    } else if name == "group" || name == "peer" {
        return Err(StyleRelationshipError::UnsupportedVariant {
            span: prefix.span(),
            prefix: name,
        });
    } else {
        return Ok(None);
    };
    let local = parse_local_predicate(suffix, prefix.span())?;
    Ok(Some(match kind {
        StyleRelationshipKind::Group => StyleRelationshipPredicate::group(local),
        StyleRelationshipKind::Peer => StyleRelationshipPredicate::peer(local),
    }))
}

fn parse_local_predicate(
    name: &str,
    span: ByteSpan,
) -> Result<StyleLocalVariantPredicate, StyleRelationshipError> {
    if let Some(state) = StyleLocalStateKey::ALL.iter().copied().find(|key| key.as_str() == name) {
        return Ok(StyleLocalVariantPredicate::State(state));
    }
    let Some(inner) = name.strip_prefix("data-[").and_then(|value| value.strip_suffix(']')) else {
        return Err(StyleRelationshipError::UnsupportedVariant { span, prefix: name.to_owned() });
    };
    let Some((key, value)) = inner.split_once('=') else {
        return Err(StyleRelationshipError::UnsupportedVariant { span, prefix: name.to_owned() });
    };
    if key.is_empty()
        || value.is_empty()
        || value.contains('=')
        || key.len() > crate::MAX_STYLE_DATA_STATE_KEY_BYTES
        || value.len() > crate::MAX_STYLE_DATA_STATE_VALUE_BYTES
        || key.chars().any(char::is_control)
        || value.chars().any(char::is_control)
        || !key.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
        || value.bytes().any(|byte| byte.is_ascii_whitespace())
    {
        return Err(StyleRelationshipError::UnsupportedVariant { span, prefix: name.to_owned() });
    }
    Ok(StyleLocalVariantPredicate::Data { key: key.to_owned(), value: value.to_owned() })
}

fn predicate_matches(
    predicate: &StyleLocalVariantPredicate,
    context: &StyleLocalVariantContext,
) -> bool {
    match predicate {
        StyleLocalVariantPredicate::State(key) => {
            context.state(*key) == Some(true)
                && (!matches!(key, StyleLocalStateKey::Hover) || context.mouse == Some(true))
        }
        StyleLocalVariantPredicate::Data { key, value } => {
            context.data_state(key) == Some(value.as_str())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::canonical_style_catalog;

    fn node(id: u64) -> RelationshipNode {
        RelationshipNode::new(
            NodeId::new(id).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn program(source: &str) -> StyleRelationshipProgram {
        compile_style_relationship_variant_source(source).expect("relationship program")
    }

    #[test]
    fn compiler_retains_group_peer_order_and_dependencies() {
        let compiled = program("group-hover:bg-red peer-focus:bg-blue bg-green");
        assert_eq!(compiled.variants().len(), 3);
        assert_eq!(compiled.variants()[0].predicates()[0].kind(), StyleRelationshipKind::Group);
        assert_eq!(compiled.variants()[1].predicates()[0].kind(), StyleRelationshipKind::Peer);
        assert_eq!(compiled.dependencies().len(), 2);
        assert!(compiled.dependencies().is_frame_state_only());
    }

    #[test]
    fn evaluation_requires_matching_ancestor_and_preceding_peer_state() {
        let mut index = StyleRelationshipIndex::new();
        let root = node(1);
        let peer = node(2);
        let target = node(3);
        index.create_root(root).expect("root");
        index.create_child(peer, root).expect("peer");
        index.create_child(target, root).expect("target");
        index
            .set_program(target, program("group-focus:bg-red peer-focus:bg-blue"))
            .expect("program");
        assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[false, false]);
        index.set_state(root, StyleLocalVariantContext::new().with_focus(true)).expect("group");
        index.set_state(peer, StyleLocalVariantContext::new().with_focus(true)).expect("peer");
        assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[true, true]);
    }

    #[test]
    fn state_change_invalidates_only_matching_reverse_dependents() {
        let mut index = StyleRelationshipIndex::new();
        let root = node(1);
        let peer = node(2);
        let target = node(3);
        let unrelated = node(4);
        index.create_root(root).expect("root");
        index.create_child(peer, root).expect("peer");
        index.create_child(target, root).expect("target");
        index.create_child(unrelated, root).expect("unrelated");
        index.set_program(target, program("peer-focus:bg-red")).expect("program");
        let changed =
            index.set_state(peer, StyleLocalVariantContext::new().with_focus(true)).expect("state");
        assert_eq!(changed.targets(), &[target]);
        assert!(!changed.contains(unrelated));
    }

    #[test]
    fn reparenting_removes_stale_peer_dependency_edges() {
        let mut index = StyleRelationshipIndex::new();
        let first_root = node(1);
        let second_root = node(2);
        let source = node(3);
        let target = node(4);
        index.create_root(first_root).expect("first root");
        index.create_root(second_root).expect("second root");
        index.create_child(source, first_root).expect("source");
        index.create_child(target, first_root).expect("target");
        index.set_program(target, program("peer-focus:bg-red")).expect("program");
        index.set_state(source, StyleLocalVariantContext::new().with_focus(true)).expect("state");
        assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[true]);
        index.append(second_root, target).expect("reparent");
        assert!(
            index
                .dependents(source, Some(StyleRelationshipKind::Peer))
                .expect("dependents")
                .is_empty()
        );
        assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[false]);
    }

    #[test]
    fn rejected_cycle_depth_and_fanout_mutations_leave_index_unchanged() {
        let limits = StyleRelationshipLimits::new(8, 2, 2, 8).expect("limits");
        let mut index = StyleRelationshipIndex::with_limits(limits).expect("index");
        let root = node(1);
        let one = node(2);
        let two = node(3);
        let three = node(4);
        index.create_root(root).expect("root");
        index.create_child(one, root).expect("one");
        index.create_child(two, one).expect("two");
        assert!(index.create_child(three, two).is_err());
        assert!(index.append(one, root).is_err());
        assert!(index.create_child(node(5), root).is_ok());
        assert!(index.create_child(node(6), root).is_err());
        assert_eq!(index.parent(one).expect("parent"), Some(root));
    }

    #[test]
    fn edge_limit_rejects_program_before_reverse_index_mutation() {
        let mut limits = StyleRelationshipLimits::new(8, 4, 4, 8).expect("limits");
        limits.max_edges = 1;
        let mut index = StyleRelationshipIndex::with_limits(limits).expect("index");
        let root = node(1);
        let first_peer = node(2);
        let second_peer = node(3);
        let target = node(4);
        index.create_root(root).expect("root");
        index.create_child(first_peer, root).expect("first peer");
        index.create_child(second_peer, root).expect("second peer");
        index.create_child(target, root).expect("target");
        let error = index
            .set_program(target, program("peer-focus:bg-red peer-selected:bg-blue"))
            .expect_err("edge bound");
        assert_eq!(error.kind(), StyleRelationshipErrorKind::EdgeLimitExceeded);
        assert!(
            index
                .dependents(first_peer, Some(StyleRelationshipKind::Peer))
                .expect("dependents")
                .is_empty()
        );
        assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[]);
    }

    #[test]
    fn edge_limit_rejects_reparent_before_topology_or_edges_change() {
        let mut limits = StyleRelationshipLimits::new(8, 4, 4, 8).expect("limits");
        limits.max_edges = 1;
        let mut index = StyleRelationshipIndex::with_limits(limits).expect("index");
        let first_root = node(1);
        let second_root = node(2);
        let first_peer = node(3);
        let second_peer = node(4);
        let target = node(5);
        index.create_root(first_root).expect("first root");
        index.create_root(second_root).expect("second root");
        index.create_child(target, first_root).expect("target");
        index.create_child(first_peer, second_root).expect("first peer");
        index.create_child(second_peer, second_root).expect("second peer");
        index.set_program(target, program("peer-focus:bg-red")).expect("program");
        let error = index.append(second_root, target).expect_err("edge bound");
        assert_eq!(error.kind(), StyleRelationshipErrorKind::EdgeLimitExceeded);
        assert_eq!(index.parent(target).expect("parent"), Some(first_root));
        assert_eq!(index.children(second_root).expect("children"), vec![first_peer, second_peer]);
        assert!(
            index
                .dependents(first_peer, Some(StyleRelationshipKind::Peer))
                .expect("dependents")
                .is_empty()
        );
        assert_eq!(index.evaluate(target).expect("evaluation").active_tokens(), &[false]);
    }

    #[test]
    fn source_secondary_index_skips_unrelated_reverse_keys() {
        let mut index = StyleRelationshipIndex::new();
        let root = node(1);
        let source = node(2);
        let target = node(3);
        let unrelated_root = node(4);
        let unrelated_source = node(5);
        let unrelated_target = node(6);
        index.create_root(root).expect("root");
        index.create_child(source, root).expect("source");
        index.create_child(target, root).expect("target");
        index.create_root(unrelated_root).expect("unrelated root");
        index.create_child(unrelated_source, unrelated_root).expect("unrelated source");
        index.create_child(unrelated_target, unrelated_root).expect("unrelated target");
        index.set_program(target, program("peer-focus:bg-red")).expect("target program");
        index
            .set_program(unrelated_target, program("peer-selected:bg-blue"))
            .expect("unrelated program");
        index.reset_visit_stats();
        let changed = index
            .set_state(source, StyleLocalVariantContext::new().with_focus(true))
            .expect("state");
        assert_eq!(changed.targets(), &[target]);
        assert_eq!(index.visit_stats().reverse_keys(), 1);
        assert_eq!(index.visit_stats().reverse_targets(), 1);
    }

    #[test]
    fn parser_reuses_local_data_state_and_node_generations() {
        let catalog = canonical_style_catalog().expect("catalog");
        let relationship_compiler = StyleRelationshipVariantCompiler::new(catalog);
        let relationship_program = relationship_compiler
            .compile_source(r"group-data-\[state\=open\]:bg-red")
            .expect("data predicate");
        assert_eq!(
            relationship_program.variants()[0].predicates()[0].data(),
            Some(("state", "open"))
        );
        let mut index = StyleRelationshipIndex::new();
        let root = node(1);
        index.create_root(root).expect("root");
        let stale = RelationshipNode::new(root.id(), NodeGeneration::new(2).expect("generation"));
        assert_eq!(
            index.set_state(stale, StyleLocalVariantContext::new()).expect_err("stale").kind(),
            StyleRelationshipErrorKind::StaleGeneration
        );
    }
}
