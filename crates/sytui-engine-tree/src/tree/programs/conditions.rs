//! Keeps the condition engine's topology and evidence in step with the retained tree.

use sytui_protocol::PropertyValue;

use super::{
    BTreeMap, BTreeSet, Condition, ConditionError, ConditionState, ConditionTarget, EngineResult,
    EngineState, HostHandle, Mutation, NodeId, NodeKind, ProgramRecord, ROOT_THEME_SCOPE,
    RelationshipNode, StyleRelationshipMutation, Subject, ThemeScopeId, condition_error,
    condition_evidence,
};
use crate::SpacingRounding;
use crate::{
    ConditionNodeEvidence, StyleLocalStateKey, StyleLocalVariantContext, VisitStage, count_visits,
};

/// The states an ancestor takes from a descendant, in the order of `ProgramEval::state_owners`.
const LIFTED_STATES: [ConditionState; 3] =
    [ConditionState::Hover, ConditionState::Active, ConditionState::FocusWithin];

/// What the node with `context` as its own evidence lifts, in the order of [`LIFTED_STATES`].
fn lifted_from(context: &StyleLocalVariantContext) -> [bool; 3] {
    let on = |key| context.state(key) == Some(true);
    [
        on(StyleLocalStateKey::Hover),
        on(StyleLocalStateKey::Active),
        on(StyleLocalStateKey::Focus) || on(StyleLocalStateKey::FocusWithin),
    ]
}

impl EngineState {
    pub(super) fn rebuild_condition_topology(&mut self) -> EngineResult<()> {
        self.program_eval.reset_topology();
        let relation = |state: &Self, id: NodeId| {
            state.nodes.get(&id).map(|node| RelationshipNode::new(id, node.handle.generation()))
        };
        let tops: Vec<NodeId> = self
            .nodes
            .iter()
            .filter(|(_, node)| node.parent.is_none())
            .map(|(id, _)| *id)
            .collect();
        for top in tops {
            let (Some(node), Some(kind)) =
                (relation(self, top), self.nodes.get(&top).map(|n| n.kind))
            else {
                continue;
            };
            let mutation = if kind == NodeKind::Root {
                StyleRelationshipMutation::CreateRoot { node }
            } else {
                StyleRelationshipMutation::CreateDetached { node }
            };
            self.program_eval.conditions.apply_topology(mutation).map_err(condition_error)?;
            let mut stack = vec![top];
            while let Some(parent) = stack.pop() {
                let Some(parent_node) = relation(self, parent) else { continue };
                let children = self.nodes.get(&parent).map_or_default(|n| n.children.clone());
                for child in children {
                    let Some(node) = relation(self, child) else { continue };
                    self.program_eval
                        .conditions
                        .apply_topology(StyleRelationshipMutation::CreateChild {
                            node,
                            parent: parent_node,
                        })
                        .map_err(condition_error)?;
                    self.mark_text_condition(child);
                    stack.push(child);
                }
            }
        }
        Ok(())
    }

    fn mark_text_condition(&mut self, id: NodeId) {
        // A `span` or `p` is a text node too: only the host knows which ones are loose strings.
        if self.nodes.get(&id).is_some_and(|node| {
            node.properties.get("looseText") == Some(&PropertyValue::Bool(true))
        }) {
            self.program_eval.conditions.mark_text(id);
        }
    }

    /// Changes pile up only while the topology is current; past a bound a rebuild is cheaper than
    /// replaying them.
    pub(in super::super) fn log_topology(&mut self, operation: &Mutation) {
        const REPLAY_LIMIT: usize = 4096;
        let eval = &mut self.program_eval;
        if eval.topology_stale {
            return;
        }
        let relation =
            |handle: &HostHandle| RelationshipNode::new(handle.node(), handle.generation());
        let step = match operation {
            Mutation::CreateRoot { handle } => {
                StyleRelationshipMutation::CreateRoot { node: relation(handle) }
            }
            Mutation::CreateView { handle, parent }
            | Mutation::CreateText { handle, parent, .. } => {
                StyleRelationshipMutation::CreateChild {
                    node: relation(handle),
                    parent: relation(parent),
                }
            }
            Mutation::Append { parent, child } => StyleRelationshipMutation::Append {
                parent: relation(parent),
                child: relation(child),
            },
            Mutation::InsertBefore { parent, child, before } => {
                StyleRelationshipMutation::InsertBefore {
                    parent: relation(parent),
                    child: relation(child),
                    before: relation(before),
                }
            }
            Mutation::Remove { parent, child } => StyleRelationshipMutation::Remove {
                parent: relation(parent),
                child: relation(child),
            },
            Mutation::Delete { handle } => {
                StyleRelationshipMutation::Delete { node: relation(handle) }
            }
            _ => return,
        };
        eval.topology_log.push(step);
        if eval.topology_log.len() > REPLAY_LIMIT {
            eval.topology_stale = true;
            eval.topology_log.clear();
        }
    }

    /// Dirties dependents of what moved, forces full restyles of created and moved subtrees and
    /// forgets everything derived for deleted nodes.
    pub(super) fn replay_condition_topology(
        &mut self,
        dirty: &mut BTreeSet<ConditionTarget>,
        forced: &mut BTreeSet<NodeId>,
    ) -> EngineResult<()> {
        let log = std::mem::take(&mut self.program_eval.topology_log);
        for step in log {
            match &step {
                StyleRelationshipMutation::CreateRoot { node }
                | StyleRelationshipMutation::CreateChild { node, .. } => {
                    forced.insert(node.id());
                }
                StyleRelationshipMutation::Append { child, .. }
                | StyleRelationshipMutation::InsertBefore { child, .. }
                | StyleRelationshipMutation::Remove { child, .. } => {
                    let mut subtree = Vec::new();
                    if self.collect_subtree(child.id(), &mut subtree).is_ok() {
                        forced.extend(subtree);
                    }
                }
                _ => {}
            }
            let deleted = match &step {
                StyleRelationshipMutation::Delete { node } => Some(node.id()),
                _ => None,
            };
            let deleted_subtree =
                deleted.map_or_default(|id| self.program_eval.conditions.subtree_ids(id));
            let created = match &step {
                StyleRelationshipMutation::CreateChild { node, .. } => Some(node.id()),
                _ => None,
            };
            let invalidation =
                self.program_eval.conditions.apply_topology(step).map_err(condition_error)?;
            dirty.extend(invalidation.dirty);
            if let Some(id) = created {
                self.mark_text_condition(id);
            }
            for id in deleted_subtree {
                self.program_eval.forget_node(id);
                self.style_evidence.feed_again(id);
                forced.remove(&id);
            }
        }
        Ok(())
    }

    /// Give the condition engine the evidence that changed since it last read any: of the nodes
    /// whose own evidence or container name changed, and of those that gained or lost a state
    /// lifted from a descendant. Reading everything is the same work with every node changed.
    pub(super) fn feed_condition_evidence(
        &mut self,
        dirty: &mut BTreeSet<ConditionTarget>,
    ) -> EngineResult<()> {
        let mut changed = self.style_evidence.take_unfed();
        if !self.program_eval.evidence_synced {
            changed.extend(self.style_evidence.ids());
            changed.extend(self.program_eval.css_containers.keys());
            changed.extend(self.program_eval.fed.iter().map(|(id, _)| *id));
            self.program_eval.state_owners.clear();
        }
        for node in &changed {
            let own = self.style_evidence.get(*node).map(|(_, context)| lifted_from(context));
            match own.filter(|states| states.contains(&true)) {
                Some(states) => self.program_eval.state_owners.insert(*node, states),
                None => self.program_eval.state_owners.remove(node),
            };
        }
        let lifted = self.lifted_states();
        count_visits(VisitStage::Evidence, changed.len() + lifted.len());
        let before = std::mem::take(&mut self.program_eval.lifted_states);
        for node in before.keys().chain(lifted.keys()) {
            if before.get(node) != lifted.get(node) {
                changed.insert(*node);
            }
        }
        self.program_eval.lifted_states = lifted;
        for node in changed {
            self.feed_node_evidence(node, dirty)?;
        }
        self.program_eval.evidence_synced = true;
        Ok(())
    }

    /// CSS `:hover`, `:active` and `:focus-within` also match every ancestor of their owner, and
    /// `:focus-within` the owner itself.
    fn lifted_states(&self) -> BTreeMap<NodeId, [bool; 3]> {
        let mut lifted: BTreeMap<NodeId, [bool; 3]> = BTreeMap::new();
        for (owner, states) in &self.program_eval.state_owners {
            if states[2] {
                lifted.entry(*owner).or_default()[2] = true;
            }
            let mut at = self.nodes.get(owner).and_then(|node| node.parent);
            while let Some(ancestor) = at {
                let held = lifted.entry(ancestor).or_default();
                for (held, state) in held.iter_mut().zip(states) {
                    *held |= state;
                }
                at = self.nodes.get(&ancestor).and_then(|node| node.parent);
            }
        }
        lifted
    }

    /// The evidence `node` has now, or `None` when nothing reports any for it.
    fn node_evidence(&self, node: NodeId) -> EngineResult<Option<ConditionNodeEvidence>> {
        let own = self.style_evidence.get(node);
        let container = self.program_eval.css_containers.get(&node);
        if own.is_none() && container.is_none() {
            return Ok(None);
        }
        let mut evidence = own
            .map(|(_, context)| condition_evidence(context))
            .transpose()
            .map_err(condition_error)?
            .unwrap_or_default();
        if let Some(name) = container {
            evidence.add_container(name).map_err(condition_error)?;
        }
        let lifted = self.program_eval.lifted_states.get(&node).copied().unwrap_or_default();
        for (state, on) in LIFTED_STATES.into_iter().zip(lifted) {
            if on {
                evidence.set_state(state, true).map_err(condition_error)?;
            }
        }
        Ok(Some(evidence))
    }

    fn feed_node_evidence(
        &mut self,
        node: NodeId,
        dirty: &mut BTreeSet<ConditionTarget>,
    ) -> EngineResult<()> {
        let Some(handle) = self.nodes.get(&node).map(|retained| retained.handle) else {
            self.program_eval.fed.remove(&node);
            return Ok(());
        };
        let relation = RelationshipNode::new(handle.node(), handle.generation());
        let evidence = self.node_evidence(node)?;
        let eval = &mut self.program_eval;
        if eval.fed.get(&node) == evidence.as_ref() {
            return Ok(());
        }
        let invalidation = if let Some(evidence) = evidence {
            eval.fed.insert(node, evidence.clone());
            eval.conditions.set_evidence(relation, evidence)
        } else {
            eval.fed.remove(&node);
            eval.conditions.clear_evidence(relation)
        };
        dirty.extend(invalidation.map_err(condition_error)?.dirty);
        Ok(())
    }

    pub(super) fn feed_condition_environment(
        &mut self,
        dirty: &mut BTreeSet<ConditionTarget>,
        new_frame: bool,
    ) -> EngineResult<()> {
        let viewport = self.style_cache_context.viewport();
        let columns = viewport.map(|viewport| viewport.columns);
        // An unmeasured cell is assumed 1:2.
        let (cell_width, cell_height) = self
            .layout_cell()
            .map_or((1, 2), |cell| (u64::from(cell.width()), u64::from(cell.height())));
        let portrait = viewport.map(|viewport| {
            u64::from(viewport.columns) * cell_width < u64::from(viewport.rows) * cell_height
        });
        let environment = self.program_eval.environment;
        let engine = &mut self.program_eval.conditions;
        dirty.extend(engine.set_columns(columns).dirty);
        // A terminal is assumed dark until something says otherwise; the web assumes light.
        dirty.extend(engine.set_dark(environment.dark.or(Some(true))).dirty);
        dirty.extend(engine.set_reduced_motion(environment.reduced_motion).dirty);
        dirty.extend(engine.set_hover_capable(environment.hover_capable).dirty);
        dirty.extend(engine.set_forced_colors(environment.forced_colors).dirty);
        dirty.extend(engine.set_contrast(environment.contrast).dirty);
        dirty.extend(engine.set_portrait(portrait).dirty);
        let grid = self.frame_route == crate::tree::FrameRoute::Cells;
        dirty.extend(engine.set_grid(Some(grid)).dirty);
        self.program_eval.grid_fed = Some(grid);
        self.program_eval.environment_fed = Some((columns, environment));

        let wanted = self.program_eval.container_columns.clone();
        let fed = self.program_eval.container_fed.clone();
        let nodes: BTreeSet<NodeId> = wanted.keys().chain(fed.keys()).copied().collect();
        if new_frame {
            self.program_eval.conditions.begin_frame();
        }
        for node in nodes {
            let value = wanted.get(&node).copied();
            if value == fed.get(&node).copied() {
                continue;
            }
            let Some(handle) = self.nodes.get(&node).map(|n| n.handle) else { continue };
            let relation = RelationshipNode::new(handle.node(), handle.generation());
            let invalidation = self
                .program_eval
                .conditions
                .set_container_columns(relation, value)
                .map_err(condition_error)?;
            dirty.extend(invalidation.dirty);
            let frozen = !invalidation.diagnostics.is_empty();
            for diagnostic in invalidation.diagnostics {
                self.program_eval.report_condition(handle, "", 0, diagnostic);
            }
            if frozen {
                continue;
            }
            match value {
                Some(columns) => self.program_eval.container_fed.insert(node, columns),
                None => self.program_eval.container_fed.remove(&node),
            };
        }
        Ok(())
    }

    pub(in super::super) fn effective_scope(&self, node: NodeId) -> ThemeScopeId {
        let mut current = Some(node);
        while let Some(id) = current {
            let scope = self.programs.scope_of(id);
            if scope != ROOT_THEME_SCOPE {
                return scope;
            }
            current = self.nodes.get(&id).and_then(|retained| retained.parent);
        }
        ROOT_THEME_SCOPE
    }

    pub(super) fn node_depth(&self, node: NodeId) -> usize {
        let mut depth = 0;
        let mut current = self.nodes.get(&node).and_then(|retained| retained.parent);
        while let Some(id) = current {
            depth += 1;
            current = self.nodes.get(&id).and_then(|retained| retained.parent);
        }
        depth
    }

    /// Skips the node's own declarations, which the caller resolves first.
    pub(super) fn inherited_custom_property(&self, node: NodeId, name: &str) -> Option<String> {
        let mut current = self.nodes.get(&node).and_then(|retained| retained.parent);
        while let Some(id) = current {
            if let Some(value) =
                self.program_eval.custom_properties.get(&id).and_then(|own| own.get(name))
            {
                return Some(value.clone());
            }
            current = self.nodes.get(&id).and_then(|retained| retained.parent);
        }
        None
    }

    pub(super) fn program_nodes_below(&self, root: NodeId, out: &mut BTreeSet<NodeId>) {
        let mut stack = vec![root];
        while let Some(id) = stack.pop() {
            if let Some(node) = self.nodes.get(&id) {
                stack.extend(node.children.iter().copied());
            }
            if id != root && self.programs.has_programs(id) {
                out.insert(id);
            }
        }
    }

    pub(super) fn evaluate_condition(
        &mut self,
        handle: HostHandle,
        target: ConditionTarget,
        record: &ProgramRecord<'_>,
        condition: &Condition<'_>,
        dark: Option<bool>,
    ) -> EngineResult<bool> {
        self.program_eval.stats.condition_evaluations += 1;
        match self.program_eval.conditions.evaluate_with_dark(target, condition, dark) {
            Ok(outcome) => {
                for diagnostic in outcome.diagnostics {
                    self.program_eval.report_condition(
                        handle,
                        record.candidate,
                        record.program_id,
                        diagnostic,
                    );
                }
                self.program_eval.outcomes.insert(target, outcome.active);
                Ok(outcome.active)
            }
            Err(ConditionError::ConditionTooLarge) => {
                self.program_eval.outcomes.insert(target, false);
                Ok(false)
            }
            Err(error) => Err(condition_error(error)),
        }
    }

    /// A program-styled view starts from CSS initial values: `display: block`, and
    /// `flex-direction: row` once `display: flex` is set. Nodes without programs keep the flex
    /// column flow, and inline styles stay authoritative.
    pub(super) fn apply_css_initial_flow(
        &self,
        node_id: NodeId,
        styles: &mut BTreeMap<String, sytui_protocol::PropertyValue>,
    ) {
        let Some(node) = self.nodes.get(&node_id) else { return };
        if node.kind != NodeKind::View || !self.programs.has_programs(node_id) {
            return;
        }
        let text = |word: &str| {
            sytui_protocol::BoundedText::try_from_str(word, 16)
                .ok()
                .map(sytui_protocol::PropertyValue::Text)
        };
        let inline = |key: &str| node.inline_styles.contains_key(key);
        if !styles.contains_key("display") && !inline("display") {
            styles.extend(text("block").map(|value| ("display".to_owned(), value)));
        }
        let flex = match styles.get("display").or_else(|| node.inline_styles.get("display")) {
            Some(sytui_protocol::PropertyValue::Text(display)) => {
                matches!(display.as_str(), "flex" | "inline-flex")
            }
            _ => false,
        };
        if flex
            && !["flex-direction", "direction"]
                .iter()
                .any(|key| styles.contains_key(*key) || inline(key))
        {
            styles.extend(text("row").map(|value| ("flex-direction".to_owned(), value)));
        }
    }

    pub(super) fn evaluate_program(
        &mut self,
        handle: HostHandle,
        record: &ProgramRecord<'_>,
        dark: Option<bool>,
    ) -> EngineResult<bool> {
        let target = ConditionTarget {
            node: RelationshipNode::new(handle.node(), handle.generation()),
            program_id: record.program_id,
            filter: false,
        };
        self.evaluate_condition(handle, target, record, &record.conditions, dark)
    }

    pub(super) fn scope_dark(&self, node: NodeId) -> Option<bool> {
        let scope = self.effective_scope(node);
        let mode = self.programs.scopes().resolve_variable(scope, "--sytui-color-scheme").ok()?;
        match mode.value.as_deref() {
            Some("dark") => Some(true),
            Some("light") => Some(false),
            _ => None,
        }
    }

    /// The density `node`'s padding, margin and gap round with.
    pub(crate) fn spacing_rounding(&self, node: NodeId) -> SpacingRounding {
        if !self.programs.scopes().declares(SpacingRounding::VARIABLE) {
            return SpacingRounding::Up;
        }
        self.scope_rounding(self.effective_scope(node))
    }

    pub(in super::super) fn scope_rounding(&self, scope: ThemeScopeId) -> SpacingRounding {
        let density = self.programs.scopes().resolve_variable(scope, SpacingRounding::VARIABLE);
        density
            .ok()
            .and_then(|found| found.value)
            .map_or(SpacingRounding::Up, |value| SpacingRounding::parse(&value))
    }

    /// `None` without child or descendant programs; `Some(true)` when one reaches all descendants.
    pub(super) fn targeting_reach(&self, node: NodeId) -> Option<bool> {
        let mut reach = None;
        for program in self.programs.attached_shared(node) {
            match program.record().map(|record| record.subject) {
                Ok(Subject::Child) => reach = reach.max(Some(false)),
                Ok(Subject::Descendant) => reach = Some(true),
                Ok(Subject::Own) | Err(_) => {}
            }
        }
        reach
    }

    pub(super) fn collect_reach(
        &self,
        owner: NodeId,
        descendants: bool,
        out: &mut BTreeSet<NodeId>,
    ) {
        let mut stack = vec![owner];
        while let Some(id) = stack.pop() {
            let Some(node) = self.nodes.get(&id) else { continue };
            out.extend(node.children.iter().copied());
            if descendants {
                stack.extend(node.children.iter().copied());
            }
        }
    }
}
