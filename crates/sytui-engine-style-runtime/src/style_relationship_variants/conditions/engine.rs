//! Condition engine: committed node evidence, topology and incremental invalidation.

use crate::ContrastPreference;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use sytui_protocol::NodeId;

use super::{
    ConditionDependency as Dep, ConditionDiagnostic, ConditionDiagnosticCode, ConditionError,
    ConditionNodeEvidence, ConditionState, MAX_CONDITION_TREE_DEPTH, MAX_CONDITION_TREE_NODES,
    MAX_CONTAINER_UPDATES_PER_FRAME,
    evaluate::{Tri, Walk},
};
use crate::{
    RelationshipNode, StyleRelationshipError, StyleRelationshipErrorKind, StyleRelationshipIndex,
    StyleRelationshipMutation, style_css::contract::Condition,
};

/// One attached program on one retained node, or one program's filter on a node it targets.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ConditionTarget {
    /// Generation-checked node.
    pub node: RelationshipNode,
    /// Registered program identity.
    pub program_id: u32,
    /// Whether this is the target-side filter of a program attached to an ancestor.
    pub filter: bool,
}

/// Result of one condition evaluation.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConditionOutcome {
    /// Whether the program's declarations apply. Unknown evidence is inactive.
    pub active: bool,
    /// Whether the decision rests on missing evidence (inactive either way).
    pub unknown: bool,
    /// Why parts of the condition could not be decided.
    pub diagnostics: Vec<ConditionDiagnostic>,
    /// Engine generation the decision was made at.
    pub generation: u64,
    /// Number of distinct evidence items this decision depends on.
    pub dependencies: usize,
}

/// Targets that must be re-evaluated after one evidence change.
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ConditionInvalidation {
    /// Dependents in stable order. Nodes that were deleted never appear.
    pub dirty: Vec<ConditionTarget>,
    /// Engine generation after the change; unchanged when nothing changed.
    pub generation: u64,
    /// Diagnostics raised by the update itself.
    pub diagnostics: Vec<ConditionDiagnostic>,
}

#[derive(Clone, Debug)]
struct NodeRecord {
    handle: RelationshipNode,
    evidence: Option<ConditionNodeEvidence>,
    container_columns: Option<u32>,
    container_frame: u64,
    container_updates: u8,
    /// Loose text, which sibling selectors do not count.
    text: bool,
}

#[derive(Clone, Debug, Default)]
pub(super) struct Environment {
    pub(super) columns: Option<u32>,
    pub(super) reduced_motion: Option<bool>,
    pub(super) dark: Option<bool>,
    pub(super) hover_capable: Option<bool>,
    pub(super) portrait: Option<bool>,
    pub(super) grid: Option<bool>,
    pub(super) forced_colors: Option<bool>,
    pub(super) contrast: Option<ContrastPreference>,
    supports: BTreeMap<String, bool>,
}

/// What each target's last evaluation read, and who read each item. Both are grouped by node in
/// shared chunks, so a clone shares them and an edit copies only what it touches.
#[derive(Clone, Debug, Default)]
struct Dependencies {
    /// Reads by the target's node.
    targets: sytui_engine_core::ChunkedMap<BTreeMap<ConditionTarget, BTreeSet<Dep>>>,
    /// Readers of the items that belong to a node, by that node.
    of_nodes: sytui_engine_core::ChunkedMap<Readers>,
    /// Readers of the viewport and environment items.
    of_environment: Readers,
}

/// The targets that read each item.
type Readers = BTreeMap<Dep, Arc<BTreeSet<ConditionTarget>>>;

impl Dependencies {
    fn readers(&self, dep: &Dep) -> Option<&BTreeSet<ConditionTarget>> {
        let readers = match dep.node() {
            Some(node) => self.of_nodes.get(&node)?,
            None => &self.of_environment,
        };
        readers.get(dep).map(|targets| &**targets)
    }

    /// Record that `target` reads exactly `deps`; no reads forgets it.
    fn install(&mut self, target: ConditionTarget, deps: BTreeSet<Dep>) {
        let id = target.node.id();
        if self.targets.get(&id).and_then(|own| own.get(&target)).is_some_and(|old| *old == deps) {
            return;
        }
        let old = self.take_target(&target).unwrap_or_default();
        for dep in old.difference(&deps) {
            self.forget_reader(dep, &target);
        }
        for dep in deps.difference(&old) {
            let readers = match dep.node() {
                Some(node) => {
                    if !self.of_nodes.contains_key(&node) {
                        self.of_nodes.insert(node, Readers::new());
                    }
                    self.of_nodes.get_mut(&node)
                }
                None => Some(&mut self.of_environment),
            };
            if let Some(readers) = readers {
                Arc::make_mut(readers.entry(dep.clone()).or_default()).insert(target);
            }
        }
        if deps.is_empty() {
            return;
        }
        if let Some(own) = self.targets.get_mut(&id) {
            own.insert(target, deps);
        } else {
            self.targets.insert(id, BTreeMap::from([(target, deps)]));
        }
    }

    fn take_target(&mut self, target: &ConditionTarget) -> Option<BTreeSet<Dep>> {
        let id = target.node.id();
        self.targets.get(&id)?.get(target)?;
        let own = self.targets.get_mut(&id)?;
        let deps = own.remove(target);
        if own.is_empty() {
            self.targets.remove(&id);
        }
        deps
    }

    fn forget_reader(&mut self, dep: &Dep, target: &ConditionTarget) {
        let node = dep.node();
        let readers = match node {
            Some(node) => self.of_nodes.get_mut(&node),
            None => Some(&mut self.of_environment),
        };
        let Some(readers) = readers else { return };
        if let Some(targets) = readers.get_mut(dep) {
            let targets = Arc::make_mut(targets);
            targets.remove(target);
            if targets.is_empty() {
                readers.remove(dep);
            }
        }
        if let Some(node) = node.filter(|_| readers.is_empty()) {
            self.of_nodes.remove(&node);
        }
    }
}

/// Condition evaluator with committed-evidence storage and reverse dependencies.
#[derive(Clone, Debug, Default)]
pub struct StyleConditionEngine {
    index: StyleRelationshipIndex,
    nodes: sytui_engine_core::ChunkedMap<NodeRecord>,
    environment: Environment,
    generation: u64,
    frame: u64,
    dependencies: Dependencies,
    dependent_visits: usize,
}

fn count_condition(condition: &Condition<'_>, depth: usize, nodes: &mut usize) -> bool {
    *nodes += 1;
    if depth > MAX_CONDITION_TREE_DEPTH || *nodes > MAX_CONDITION_TREE_NODES {
        return false;
    }
    match condition {
        Condition::And(children) | Condition::Or(children) => {
            children.iter().all(|child| count_condition(child, depth + 1, nodes))
        }
        Condition::Not(inner) | Condition::Relation { inner, .. } => {
            count_condition(inner, depth + 1, nodes)
        }
        _ => true,
    }
}

fn topology_error(error: &StyleRelationshipError) -> ConditionError {
    match error {
        StyleRelationshipError::StaleGeneration(_) => ConditionError::Stale,
        StyleRelationshipError::MissingNode(_) => ConditionError::Missing,
        StyleRelationshipError::Limit { .. } => ConditionError::Limit,
        StyleRelationshipError::Invalid { kind, .. }
            if *kind == StyleRelationshipErrorKind::StaleGeneration =>
        {
            ConditionError::Stale
        }
        _ => ConditionError::Topology,
    }
}

impl StyleConditionEngine {
    /// Empty engine with canonical topology bounds.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Monotonic count of evidence changes that were not no-ops.
    #[must_use]
    pub const fn generation(&self) -> u64 {
        self.generation
    }

    /// Number of dependent targets visited by reverse lookups so far.
    #[must_use]
    pub const fn dependent_visits(&self) -> usize {
        self.dependent_visits
    }

    /// Whether `outcome` still describes the current evidence.
    #[must_use]
    pub const fn is_current(&self, outcome: &ConditionOutcome) -> bool {
        outcome.generation == self.generation
    }

    pub(super) fn evidence(&self, node: NodeId) -> Option<&ConditionNodeEvidence> {
        self.nodes.get(&node)?.evidence.as_ref()
    }

    pub(super) fn container_columns(&self, node: NodeId) -> Option<u32> {
        self.nodes.get(&node)?.container_columns
    }

    pub(super) const fn environment(&self) -> &Environment {
        &self.environment
    }

    pub(super) fn supports_verdict(&self, query: &str) -> Option<bool> {
        // A published verdict wins; otherwise lowering decides what it can represent.
        self.environment
            .supports
            .get(query)
            .copied()
            .or_else(|| crate::style_css::supports_query(query))
    }

    pub(super) fn parent_of(&self, node: NodeId) -> Option<NodeId> {
        let handle = self.nodes.get(&node)?.handle;
        self.index.parent(handle).ok().flatten().map(RelationshipNode::id)
    }

    pub(super) fn children_of(&self, node: NodeId) -> Vec<NodeId> {
        let Some(record) = self.nodes.get(&node) else { return Vec::new() };
        self.index
            .children(record.handle)
            .map_or_default(|children| children.into_iter().map(RelationshipNode::id).collect())
    }

    /// Apply one retained-tree mutation from the shared relationship topology.
    ///
    /// Only `Create*`, `Append`, `InsertBefore`, `Remove` and `Delete` are
    /// topology; state and program mutations belong to the class-variant index.
    ///
    /// # Errors
    /// Stale, missing, limit or topology failures; a rejected update changes nothing.
    #[expect(
        clippy::needless_pass_by_value,
        reason = "Mirrors StyleRelationshipIndex::apply, which consumes one mutation."
    )]
    pub fn apply_topology(
        &mut self,
        mutation: StyleRelationshipMutation,
    ) -> Result<ConditionInvalidation, ConditionError> {
        match mutation {
            StyleRelationshipMutation::CreateRoot { node } => {
                self.index.create_root(node).map_err(|e| topology_error(&e))?;
                self.insert_record(node);
                Ok(self.finish([]))
            }
            StyleRelationshipMutation::CreateDetached { node } => {
                self.index.create_detached(node).map_err(|e| topology_error(&e))?;
                self.insert_record(node);
                Ok(self.finish([]))
            }
            StyleRelationshipMutation::CreateChild { node, parent } => {
                self.index.create_child(node, parent).map_err(|e| topology_error(&e))?;
                self.insert_record(node);
                Ok(self.finish([Dep::Children(parent.id())]))
            }
            StyleRelationshipMutation::Append { parent, child } => {
                self.reparent(parent, child, |index| index.append(parent, child))
            }
            StyleRelationshipMutation::InsertBefore { parent, child, before } => {
                self.reparent(parent, child, |index| index.insert_before(parent, child, before))
            }
            StyleRelationshipMutation::Remove { parent, child } => {
                let subtree = self.subtree(child);
                self.index.remove(parent, child).map_err(|e| topology_error(&e))?;
                let mut deps = vec![Dep::Children(parent.id())];
                deps.extend(subtree.into_iter().map(Dep::Ancestry));
                Ok(self.finish(deps))
            }
            StyleRelationshipMutation::Delete { node } => self.delete(node),
            StyleRelationshipMutation::SetState { .. }
            | StyleRelationshipMutation::SetProgram { .. }
            | StyleRelationshipMutation::RemoveProgram { .. } => Err(ConditionError::Invalid),
        }
    }

    fn insert_record(&mut self, handle: RelationshipNode) {
        self.nodes.insert(
            handle.id(),
            NodeRecord {
                handle,
                evidence: None,
                container_columns: None,
                container_frame: 0,
                container_updates: 0,
                text: false,
            },
        );
    }

    /// Records that a node is loose text, which `first:`, `last:`, `odd:` and `even:` skip over.
    pub fn mark_text(&mut self, node: NodeId) {
        if let Some(record) = self.nodes.get_mut(&node) {
            record.text = true;
        }
    }

    pub(super) fn is_text(&self, node: NodeId) -> bool {
        self.nodes.get(&node).is_some_and(|record| record.text)
    }

    /// The node and its descendants as the condition topology holds them.
    #[must_use]
    pub fn subtree_ids(&self, root: NodeId) -> Vec<NodeId> {
        self.nodes.get(&root).map_or_else(Vec::new, |record| self.subtree(record.handle))
    }

    fn subtree(&self, root: RelationshipNode) -> Vec<NodeId> {
        let mut ids = Vec::new();
        let mut stack = vec![root];
        while let Some(node) = stack.pop() {
            ids.push(node.id());
            if let Ok(children) = self.index.children(node) {
                stack.extend(children);
            }
        }
        ids
    }

    fn reparent(
        &mut self,
        parent: RelationshipNode,
        child: RelationshipNode,
        apply: impl FnOnce(
            &mut StyleRelationshipIndex,
        )
            -> Result<crate::StyleRelationshipUpdateInvalidation, StyleRelationshipError>,
    ) -> Result<ConditionInvalidation, ConditionError> {
        let old_parent = self.parent_of(child.id());
        let subtree = self.subtree(child);
        apply(&mut self.index).map_err(|e| topology_error(&e))?;
        let mut deps = vec![Dep::Children(parent.id())];
        deps.extend(old_parent.map(Dep::Children));
        deps.extend(subtree.into_iter().map(Dep::Ancestry));
        Ok(self.finish(deps))
    }

    fn delete(&mut self, node: RelationshipNode) -> Result<ConditionInvalidation, ConditionError> {
        let parent = self.parent_of(node.id());
        let subtree = self.subtree(node);
        self.index.delete(node).map_err(|e| topology_error(&e))?;
        let mut deps: Vec<Dep> = parent.map(Dep::Children).into_iter().collect();
        for id in &subtree {
            deps.extend([
                Dep::Evidence(*id),
                Dep::Marker(*id),
                Dep::Children(*id),
                Dep::Ancestry(*id),
                Dep::ContainerColumns(*id),
            ]);
        }
        let mut invalidation = self.finish(deps);
        for id in &subtree {
            if let Some(record) = self.nodes.remove(id) {
                self.release_node_targets(record.handle);
            }
        }
        invalidation.dirty.retain(|target| !subtree.contains(&target.node.id()));
        Ok(invalidation)
    }

    fn record_mut(&mut self, node: RelationshipNode) -> Result<&mut NodeRecord, ConditionError> {
        let record = self.nodes.get_mut(&node.id()).ok_or(ConditionError::Missing)?;
        if record.handle != node {
            return Err(ConditionError::Stale);
        }
        Ok(record)
    }

    /// Commit one node's evidence; only dependents of what changed are dirtied.
    ///
    /// # Errors
    /// Missing or stale node.
    pub fn set_evidence(
        &mut self,
        node: RelationshipNode,
        evidence: ConditionNodeEvidence,
    ) -> Result<ConditionInvalidation, ConditionError> {
        let id = node.id();
        let record = self.record_mut(node)?;
        let old = record.evidence.take();
        let new = record.evidence.insert(evidence);
        let Some(old) = old else {
            return Ok(self.finish([Dep::Evidence(id), Dep::Marker(id)]));
        };
        let mut deps = Vec::new();
        for state in STATES {
            if old.state(state) != new.state(state) {
                deps.push(Dep::State(id, state));
            }
        }
        for namespace in
            [super::ConditionAttributeNamespace::Aria, super::ConditionAttributeNamespace::Data]
        {
            let (before, after) = (old.attribute(namespace), new.attribute(namespace));
            for key in before.keys().chain(after.keys()) {
                if before.get(key) != after.get(key) {
                    deps.push(Dep::Attribute(id, namespace, key.clone()));
                }
            }
        }
        if old.groups != new.groups
            || old.peers != new.peers
            || old.containers != new.containers
            || old.rtl != new.rtl
        {
            deps.push(Dep::Marker(id));
        }
        Ok(self.finish(deps))
    }

    /// Withdraw a node's committed evidence (its states become unknown again).
    ///
    /// # Errors
    /// Missing or stale node.
    pub fn clear_evidence(
        &mut self,
        node: RelationshipNode,
    ) -> Result<ConditionInvalidation, ConditionError> {
        let id = node.id();
        let had = self.record_mut(node)?.evidence.take().is_some();
        Ok(self.finish(if had { vec![Dep::Evidence(id), Dep::Marker(id)] } else { Vec::new() }))
    }

    /// Start a frame: per-container update budgets reset.
    pub const fn begin_frame(&mut self) {
        self.frame += 1;
    }

    /// Commit a container's content-box columns from solved layout.
    ///
    /// A container updated more than [`MAX_CONTAINER_UPDATES_PER_FRAME`] times
    /// in one frame is frozen at its last value until the next frame, which
    /// ends style/layout oscillation; the update is reported as a diagnostic.
    ///
    /// # Errors
    /// Missing or stale node.
    pub fn set_container_columns(
        &mut self,
        node: RelationshipNode,
        columns: Option<u32>,
    ) -> Result<ConditionInvalidation, ConditionError> {
        let frame = self.frame;
        let record = self.record_mut(node)?;
        if record.container_columns == columns {
            return Ok(self.finish([]));
        }
        if record.container_frame != frame {
            record.container_frame = frame;
            record.container_updates = 0;
        }
        if record.container_updates >= MAX_CONTAINER_UPDATES_PER_FRAME {
            let mut invalidation = self.finish([]);
            invalidation.diagnostics.push(ConditionDiagnostic {
                code: ConditionDiagnosticCode::ContainerLoopSuppressed,
                subject: format!("{}", node.id().get()),
            });
            return Ok(invalidation);
        }
        record.container_updates += 1;
        record.container_columns = columns;
        Ok(self.finish([Dep::ContainerColumns(node.id())]))
    }

    /// Commit the viewport width in columns.
    pub fn set_columns(&mut self, columns: Option<u32>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.columns, columns) != columns;
        self.finish(changed.then_some(Dep::Columns))
    }

    /// Commit the reduced-motion preference.
    pub fn set_reduced_motion(&mut self, value: Option<bool>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.reduced_motion, value) != value;
        self.finish(changed.then_some(Dep::ReducedMotion))
    }

    /// Commit the dark color-scheme preference.
    pub fn set_dark(&mut self, value: Option<bool>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.dark, value) != value;
        self.finish(changed.then_some(Dep::Dark))
    }

    /// Commit whether a hover-capable pointer exists.
    pub fn set_hover_capable(&mut self, value: Option<bool>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.hover_capable, value) != value;
        self.finish(changed.then_some(Dep::HoverCapable))
    }

    /// Commit whether the viewport is taller than wide in pixels.
    pub fn set_portrait(&mut self, value: Option<bool>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.portrait, value) != value;
        self.finish(changed.then_some(Dep::Orientation))
    }

    /// Commit whether frames are drawn on the character grid rather than as pixels.
    pub fn set_grid(&mut self, value: Option<bool>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.grid, value) != value;
        self.finish(changed.then_some(Dep::Grid))
    }

    /// Commit the host's forced-colors state.
    pub fn set_forced_colors(&mut self, value: Option<bool>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.forced_colors, value) != value;
        self.finish(changed.then_some(Dep::ForcedColors))
    }

    /// Commit the host's contrast preference.
    pub fn set_contrast(&mut self, value: Option<ContrastPreference>) -> ConditionInvalidation {
        let changed = std::mem::replace(&mut self.environment.contrast, value) != value;
        self.finish(changed.then_some(Dep::Contrast))
    }

    /// Commit native lowering's verdict for one `@supports` query (`None`
    /// withdraws it).
    pub fn set_supports(&mut self, query: &str, verdict: Option<bool>) -> ConditionInvalidation {
        let query = query.trim();
        let before = match verdict {
            Some(value) => self.environment.supports.insert(query.to_owned(), value),
            None => self.environment.supports.remove(query),
        };
        self.finish((before != verdict).then(|| Dep::Supports(query.to_owned())))
    }

    /// Evaluate `condition` for `target`, replacing the target's recorded dependencies.
    ///
    /// # Errors
    /// Stale/missing node or a condition beyond the contract node/depth limits.
    pub fn evaluate(
        &mut self,
        target: ConditionTarget,
        condition: &Condition<'_>,
    ) -> Result<ConditionOutcome, ConditionError> {
        self.evaluate_with_dark(target, condition, None)
    }

    /// Like [`Self::evaluate`], with `dark` overriding the environment's color scheme.
    ///
    /// # Errors
    ///
    /// Same as [`Self::evaluate`].
    pub fn evaluate_with_dark(
        &mut self,
        target: ConditionTarget,
        condition: &Condition<'_>,
        dark: Option<bool>,
    ) -> Result<ConditionOutcome, ConditionError> {
        self.record_mut(target.node)?;
        let mut nodes = 0;
        if !count_condition(condition, 1, &mut nodes) {
            return Err(ConditionError::ConditionTooLarge);
        }
        let mut walk = Walk::new(self, dark);
        let result = walk.eval(target.node.id(), condition);
        let (deps, diagnostics) = (walk.deps, walk.diagnostics);
        let dependencies = deps.len();
        self.dependencies.install(target, deps);
        Ok(ConditionOutcome {
            active: result == Tri::True,
            unknown: result == Tri::Unknown,
            diagnostics,
            generation: self.generation,
            dependencies,
        })
    }

    /// Drop one target's dependencies (program detached).
    pub fn release(&mut self, target: ConditionTarget) {
        self.dependencies.install(target, BTreeSet::new());
    }

    fn release_node_targets(&mut self, node: RelationshipNode) {
        let owned: Vec<_> = self
            .dependencies
            .targets
            .get(&node.id())
            .into_iter()
            .flat_map(BTreeMap::keys)
            .filter(|target| target.node == node)
            .copied()
            .collect();
        for target in owned {
            self.release(target);
        }
    }

    /// Bump the generation and collect dependents of `deps`; no deps is a no-op.
    fn finish(&mut self, deps: impl IntoIterator<Item = Dep>) -> ConditionInvalidation {
        let mut dirty = BTreeSet::new();
        let mut changed = false;
        for dep in deps {
            changed = true;
            if let Some(targets) = self.dependencies.readers(&dep) {
                self.dependent_visits += targets.len();
                dirty.extend(targets.iter().copied());
            }
        }
        if changed {
            self.generation += 1;
        }
        ConditionInvalidation {
            dirty: dirty.into_iter().collect(),
            generation: self.generation,
            diagnostics: Vec::new(),
        }
    }
}

const STATES: [ConditionState; 16] = [
    ConditionState::Hover,
    ConditionState::Focus,
    ConditionState::FocusVisible,
    ConditionState::FocusWithin,
    ConditionState::Active,
    ConditionState::Disabled,
    ConditionState::Selected,
    ConditionState::Checked,
    ConditionState::Expanded,
    ConditionState::Visited,
    ConditionState::Required,
    ConditionState::Invalid,
    ConditionState::Valid,
    ConditionState::Optional,
    ConditionState::UserInvalid,
    ConditionState::UserValid,
];
