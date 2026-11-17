use super::parsing::parse_relationship_prefix;
use super::{
    BTreeSet, IndexedNode, MAX_STYLE_RELATIONSHIP_PREDICATES, MAX_STYLE_RELATIONSHIP_VARIANTS,
    RelationshipNode, StyleCapabilityRequirement, StyleCatalogDependency, StyleContextGeneration,
    StyleLocalStateKey, StyleLocalVariantContext, StyleLocalVariantPredicate,
    StyleRelationshipDependencies, StyleRelationshipDependency, StyleRelationshipError,
    StyleRelationshipErrorKind, StyleRelationshipEvaluation, StyleRelationshipIndex,
    StyleRelationshipKind, StyleRelationshipMutation, StyleRelationshipProgram,
    StyleRelationshipUpdateInvalidation, StyleRelationshipVariant,
    StyleRelationshipVariantInvalidation, StyleRelationshipVisitStats,
};
use crate::{ParsedUtilityList, StyleCatalog};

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
    #[must_use]
    pub fn variants(&self) -> &[StyleRelationshipVariant] {
        &self.variants
    }

    /// Return deterministic runtime dependencies.
    #[must_use]
    pub const fn dependencies(&self) -> &StyleRelationshipDependencies {
        &self.dependencies
    }

    /// Return the number of source-order variants.
    #[must_use]
    pub fn len(&self) -> usize {
        self.variants.len()
    }

    /// Return whether no variants are retained.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.variants.is_empty()
    }

    /// Return invalidation metadata for the program.
    #[must_use]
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

impl StyleRelationshipIndex {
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
}

/// Compiler facade matching the other style-variant boundaries.
#[derive(Debug)]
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
    #[must_use]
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

pub(super) fn predicate_matches(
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
