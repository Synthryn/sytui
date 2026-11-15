//! Program and theme-scope mutations applied to the candidate engine state, and the evaluation
//! of attached official Tailwind programs into retained class styles.
use std::{cell::RefCell, sync::Arc};

use super::{
    BTreeMap, BTreeSet, DirtyFlags, EngineError, EngineResult, EngineState, HostHandle, Mutation,
    NodeGeneration, NodeId, NodeKind, RelationshipNode, STYLE_CLASS_DIRTY_FLAGS,
    mutation::rebuild_styles, rich_residency::rich_map_bytes,
};
use crate::{
    ConditionError, ConditionState, ConditionTarget, ROOT_THEME_SCOPE, RichStyleBudget,
    StyleRelationshipMutation, ThemeScopeId,
    rich_style_budget::{RichStyleMeasure, release_rich, reserve_rich},
    style_css::{
        LoweredDeclaration, LoweredSet,
        contract::{Condition, ProgramRecord, Subject},
        declared_custom_properties, lower_programs,
    },
    style_programs::{
        FLEX_ONLY_PROPERTIES, InheritedPrograms, OwnedProgramRecord, cascade_rank,
        condition_evidence, project_winners,
    },
};

fn condition_error(error: ConditionError) -> EngineError {
    EngineError::invalid_state(error.code())
}

impl EngineState {
    /// `prefers-color-scheme: dark` as the host last published it.
    pub(crate) const fn dark_scheme(&self) -> Option<bool> {
        self.program_eval.environment.dark
    }

    pub(super) fn register_programs(&mut self, packets: &[Vec<u8>]) -> EngineResult<bool> {
        self.programs.register(packets)
    }

    pub(super) fn attach_programs(
        &mut self,
        handle: HostHandle,
        program_ids: &[u32],
        theme_scope_id: u32,
    ) -> EngineResult<bool> {
        let node = self.require_handle(handle)?;
        if !program_ids.is_empty()
            && self.nodes.get(&node).is_some_and(|n| !n.class_source.is_empty())
        {
            return Err(EngineError::invalid_state(
                "a node authored with style classes cannot also carry official programs",
            ));
        }
        self.programs.attach(node, program_ids, theme_scope_id)
    }

    /// Nodes whose style an operation re-evaluates, found before it applies.
    pub(super) fn program_operation_nodes(&self, operation: &Mutation) -> Vec<NodeId> {
        match operation {
            Mutation::RegisterPrograms { packets } => {
                packets.iter().flat_map(|packet| self.programs.nodes_of_packet(packet)).collect()
            }
            Mutation::SetThemeScope { scope_id, .. } => {
                self.programs.nodes_under_scope(crate::ThemeScopeId::new(*scope_id))
            }
            _ => Vec::new(),
        }
    }

    /// Drop the attachments of a subtree about to be deleted; an invalid delete fails later.
    pub(super) fn forget_deleted_programs(&mut self, operation: &Mutation) {
        let Mutation::Delete { handle } = operation else { return };
        if self.require_handle(*handle).is_err() {
            return;
        }
        let mut subtree = Vec::new();
        if self.collect_subtree(handle.node(), &mut subtree).is_ok() {
            for id in subtree {
                self.programs.forget_node(id);
                self.program_eval.projected.remove(&id);
                self.program_eval.scope_seen.remove(&id);
                self.program_eval.targeting.remove(&id);
                self.program_eval.inherited.remove(&id);
                self.program_eval.custom_properties.remove(&id);
            }
        }
    }

    /// Rebuild the condition engine's topology from the retained tree.
    fn rebuild_condition_topology(&mut self) -> EngineResult<()> {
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
                let children =
                    self.nodes.get(&parent).map(|n| n.children.clone()).unwrap_or_default();
                for child in children {
                    let Some(node) = relation(self, child) else { continue };
                    self.program_eval
                        .conditions
                        .apply_topology(StyleRelationshipMutation::CreateChild {
                            node,
                            parent: parent_node,
                        })
                        .map_err(condition_error)?;
                    stack.push(child);
                }
            }
        }
        Ok(())
    }

    /// Commit the node evidence differences to the condition engine.
    fn feed_condition_evidence(
        &mut self,
        dirty: &mut BTreeSet<ConditionTarget>,
    ) -> EngineResult<()> {
        let mut next = BTreeMap::new();
        for (id, (_, context)) in &self.style_state_evidence {
            let node = NodeId::new(*id).map_err(|_| {
                EngineError::invalid_input("style state evidence node ID is invalid")
            })?;
            next.insert(node, condition_evidence(context).map_err(condition_error)?);
        }
        // CSS `:hover`, `:active` and `:focus-within` also match every ancestor of the owner.
        let owners: Vec<(NodeId, [bool; 3])> = next
            .iter()
            .map(|(id, e)| {
                (
                    *id,
                    [
                        e.state(ConditionState::Hover),
                        e.state(ConditionState::Active),
                        e.state(ConditionState::Focus) || e.state(ConditionState::FocusWithin),
                    ],
                )
            })
            .filter(|(_, flags)| flags.iter().any(|flag| *flag))
            .collect();
        for (owner, flags) in owners {
            let mut at = self.nodes.get(&owner).and_then(|n| n.parent);
            while let Some(ancestor) = at {
                if let Some(evidence) = next.get_mut(&ancestor) {
                    for (flag, state) in flags.iter().zip([
                        ConditionState::Hover,
                        ConditionState::Active,
                        ConditionState::FocusWithin,
                    ]) {
                        if *flag {
                            evidence.set_state(state, true).map_err(condition_error)?;
                        }
                    }
                }
                at = self.nodes.get(&ancestor).and_then(|n| n.parent);
            }
            if flags[2] {
                if let Some(evidence) = next.get_mut(&owner) {
                    evidence
                        .set_state(ConditionState::FocusWithin, true)
                        .map_err(condition_error)?;
                }
            }
        }
        for (node, evidence) in &next {
            if self.program_eval.fed.get(node) == Some(evidence) {
                continue;
            }
            let Some(handle) = self.nodes.get(node).map(|n| n.handle) else { continue };
            let relation = RelationshipNode::new(handle.node(), handle.generation());
            let invalidation = self
                .program_eval
                .conditions
                .set_evidence(relation, evidence.clone())
                .map_err(condition_error)?;
            dirty.extend(invalidation.dirty);
        }
        let removed: Vec<NodeId> =
            self.program_eval.fed.keys().filter(|node| !next.contains_key(node)).copied().collect();
        for node in removed {
            if let Some(handle) = self.nodes.get(&node).map(|n| n.handle) {
                let relation = RelationshipNode::new(handle.node(), handle.generation());
                let invalidation = self
                    .program_eval
                    .conditions
                    .clear_evidence(relation)
                    .map_err(condition_error)?;
                dirty.extend(invalidation.dirty);
            }
        }
        self.program_eval.fed = next;
        self.program_eval.evidence_synced = true;
        Ok(())
    }

    /// Commit viewport, host environment and measured container evidence.
    fn feed_condition_environment(
        &mut self,
        dirty: &mut BTreeSet<ConditionTarget>,
        new_frame: bool,
    ) -> EngineResult<()> {
        let viewport = self.style_cache_context.viewport();
        let columns = viewport.map(|viewport| viewport.columns);
        // Pixel aspect of the viewport; an unmeasured cell is the conventional 1:2.
        let (cell_width, cell_height) = self
            .cell_pixel_metrics
            .map_or((1, 2), |cell| (u64::from(cell.width()), u64::from(cell.height())));
        let portrait = viewport.map(|viewport| {
            u64::from(viewport.columns) * cell_width < u64::from(viewport.rows) * cell_height
        });
        let environment = self.program_eval.environment;
        let engine = &mut self.program_eval.conditions;
        dirty.extend(engine.set_columns(columns).dirty);
        dirty.extend(engine.set_dark(environment.dark).dirty);
        dirty.extend(engine.set_reduced_motion(environment.reduced_motion).dirty);
        dirty.extend(engine.set_hover_capable(environment.hover_capable).dirty);
        dirty.extend(engine.set_high_contrast(environment.high_contrast).dirty);
        dirty.extend(engine.set_portrait(portrait).dirty);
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

    /// Nearest theme scope assigned at or above `node`; the root scope when none is.
    fn effective_scope(&self, node: NodeId) -> ThemeScopeId {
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

    fn node_depth(&self, node: NodeId) -> usize {
        let mut depth = 0;
        let mut current = self.nodes.get(&node).and_then(|retained| retained.parent);
        while let Some(id) = current {
            depth += 1;
            current = self.nodes.get(&id).and_then(|retained| retained.parent);
        }
        depth
    }

    /// Nearest ancestor value of an inheritable custom property (CSS inheritance over the
    /// retained tree; the node's own declarations are resolved before this is consulted).
    fn inherited_custom_property(&self, node: NodeId, name: &str) -> Option<String> {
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

    fn program_nodes_below(&self, root: NodeId, out: &mut BTreeSet<NodeId>) {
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

    /// Evaluate one condition tree of a program at `target`; unknown evidence is inactive.
    fn evaluate_condition(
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

    /// CSS initial values a program-styled view starts from (D-30): `display: block`, and the
    /// initial `flex-direction: row` once `display: flex` is authored. Legacy nodes carry no
    /// programs and keep the retained flex-column flow; inline legacy styles stay authoritative.
    fn apply_css_initial_flow(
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
            Some(sytui_protocol::PropertyValue::Text(display)) => display.as_str() == "flex",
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

    /// Evaluate one attached program's conditions at its own node.
    fn evaluate_program(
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

    /// The nearest theme scope's `--sytui-color-scheme` (`dark`/`light`), if any.
    fn scope_dark(&self, node: NodeId) -> Option<bool> {
        let scope = self.effective_scope(node);
        let mode = self.programs.scopes().resolve_variable(scope, "--sytui-color-scheme").ok()?;
        match mode.value.as_deref() {
            Some("dark") => Some(true),
            Some("light") => Some(false),
            _ => None,
        }
    }

    /// Owners with child/descendant-targeting programs: whether any reaches all descendants.
    fn targeting_reach(&self, node: NodeId) -> Option<bool> {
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

    /// The children (or every descendant) of `owner`.
    fn collect_reach(&self, owner: NodeId, descendants: bool, out: &mut BTreeSet<NodeId>) {
        let mut stack = vec![owner];
        while let Some(id) = stack.pop() {
            let Some(node) = self.nodes.get(&id) else { continue };
            out.extend(node.children.iter().copied());
            if descendants {
                stack.extend(node.children.iter().copied());
            }
        }
    }

    /// Programs attached to ancestors of `node` whose subject reaches it, nearest ancestor first.
    fn inherited_shared(&self, node: NodeId) -> Vec<(NodeId, Arc<OwnedProgramRecord>)> {
        let parent = self.nodes.get(&node).and_then(|n| n.parent);
        let mut found = Vec::new();
        let mut at = parent;
        while let Some(owner) = at {
            if self.program_eval.targeting.contains_key(&owner) {
                for program in self.programs.attached_shared(owner) {
                    let reaches = match program.record().map(|record| record.subject) {
                        Ok(Subject::Child) => Some(owner) == parent,
                        Ok(Subject::Descendant) => true,
                        Ok(Subject::Own) | Err(_) => false,
                    };
                    if reaches {
                        found.push((owner, program));
                    }
                }
            }
            at = self.nodes.get(&owner).and_then(|n| n.parent);
        }
        found
    }

    /// Recompute one node's retained styles from its attached programs.
    ///
    /// Without `force`, only programs in `dirty` are re-evaluated and nothing is recomputed
    /// when none of their outcomes changed.
    fn restyle_program_node(
        &mut self,
        node_id: NodeId,
        force: bool,
        dirty: &BTreeSet<ConditionTarget>,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let Some(handle) = self.nodes.get(&node_id).map(|node| node.handle) else {
            return Ok(false);
        };
        let relation = RelationshipNode::new(handle.node(), handle.generation());
        let shared = self.programs.attached_shared(node_id);
        let ids: BTreeSet<u32> = shared.iter().map(|program| program.program_id()).collect();
        let previous = self.program_eval.evaluated.remove(&node_id).unwrap_or_default();
        let mut changed = force || previous != ids;
        for gone in previous.difference(&ids) {
            let target = ConditionTarget { node: relation, program_id: *gone, filter: false };
            self.program_eval.conditions.release(target);
            self.program_eval.outcomes.remove(&target);
        }
        let mut parsed: Vec<ProgramRecord<'_>> = Vec::with_capacity(shared.len());
        for program in &shared {
            parsed
                .push(program.record().map_err(|error| EngineError::invalid_state(error.code()))?);
        }
        let scope = self.effective_scope(node_id);
        let mode = self.programs.scopes().resolve_variable(scope, "--sytui-color-scheme").ok();
        let dark = mode.as_ref().and_then(|resolution| match resolution.value.as_deref() {
            Some("dark") => Some(true),
            Some("light") => Some(false),
            _ => None,
        });
        let reads = RefCell::new(mode.map_or_else(Vec::new, |resolution| resolution.reads));
        let mut active = Vec::with_capacity(parsed.len());
        for record in &parsed {
            let target =
                ConditionTarget { node: relation, program_id: record.program_id, filter: false };
            let cached = self.program_eval.outcomes.get(&target).copied();
            let on = if force || cached.is_none() || dirty.contains(&target) {
                let on = self.evaluate_program(handle, record, dark)?;
                changed |= cached != Some(on);
                on
            } else {
                cached.unwrap_or(false)
            };
            active.push(on);
        }
        if !ids.is_empty() {
            self.program_eval.evaluated.insert(node_id, ids);
        }

        // Programs ancestors attach to style this node when their owner conditions hold at the
        // owner and their filter holds here.
        let inherited_shared = self.inherited_shared(node_id);
        let mut inherited: Vec<(NodeId, ProgramRecord<'_>)> =
            Vec::with_capacity(inherited_shared.len());
        for (owner, program) in &inherited_shared {
            inherited.push((
                *owner,
                program.record().map_err(|error| EngineError::invalid_state(error.code()))?,
            ));
        }
        let before = self.program_eval.inherited.remove(&node_id).unwrap_or_default();
        let filtered: BTreeSet<u32> =
            inherited.iter().map(|(_, record)| record.program_id).collect();
        for gone in before.filtered.difference(&filtered) {
            let target = ConditionTarget { node: relation, program_id: *gone, filter: true };
            self.program_eval.conditions.release(target);
            self.program_eval.outcomes.remove(&target);
        }
        let mut applied = Vec::new();
        let mut inherited_active = Vec::new();
        for (owner, record) in &inherited {
            let Some(owner_handle) = self.nodes.get(owner).map(|n| n.handle) else { continue };
            let owner_target = ConditionTarget {
                node: RelationshipNode::new(owner_handle.node(), owner_handle.generation()),
                program_id: record.program_id,
                filter: false,
            };
            let owner_dark = self.scope_dark(*owner);
            let mut on = if force || dirty.contains(&owner_target) {
                self.evaluate_condition(
                    owner_handle,
                    owner_target,
                    record,
                    &record.conditions,
                    owner_dark,
                )?
            } else if let Some(cached) = self.program_eval.outcomes.get(&owner_target).copied() {
                cached
            } else {
                self.evaluate_condition(
                    owner_handle,
                    owner_target,
                    record,
                    &record.conditions,
                    owner_dark,
                )?
            };
            if on {
                let target =
                    ConditionTarget { node: relation, program_id: record.program_id, filter: true };
                let cached = self.program_eval.outcomes.get(&target).copied();
                on = match cached {
                    Some(cached) if !force && !dirty.contains(&target) => cached,
                    _ => self.evaluate_condition(handle, target, record, &record.filter, dark)?,
                };
            }
            if on {
                applied.push((*owner, record.program_id));
            }
            inherited_active.push(on);
        }
        changed |= before.applied != applied;
        if !filtered.is_empty() || !applied.is_empty() {
            self.program_eval.inherited.insert(node_id, InheritedPrograms { filtered, applied });
        }
        if !changed {
            return Ok(false);
        }
        self.program_eval.stats.node_restyles += 1;

        let mut groups: Vec<(&str, Vec<&ProgramRecord<'_>>)> = Vec::new();
        let own = parsed.iter().zip(&active).filter(|(record, _)| record.subject == Subject::Own);
        let theirs = inherited.iter().map(|(_, record)| record).zip(&inherited_active);
        for (record, on) in own.chain(theirs) {
            if !on {
                continue;
            }
            match groups.iter_mut().find(|(candidate, _)| *candidate == record.candidate) {
                Some((_, members)) => {
                    if !members.iter().any(|member| member.program_id == record.program_id) {
                        members.push(record);
                    }
                }
                None => groups.push((record.candidate, vec![record])),
            }
        }
        // One variable environment per node: Tailwind composes `--tw-*` across candidates.
        let members: Vec<&ProgramRecord<'_>> =
            groups.iter().flat_map(|(_, members)| members.iter().copied()).collect();
        let own_properties = declared_custom_properties(&members);
        let custom_changed = if own_properties.is_empty() {
            self.program_eval.custom_properties.remove(&node_id).is_some()
        } else {
            self.program_eval.custom_properties.insert(node_id, own_properties.clone())
                != Some(own_properties)
        };
        // `@property` registrations with `inherits: false` never take an ancestor's value.
        let isolated: BTreeSet<&str> = members
            .iter()
            .flat_map(|record| record.custom_property_defaults.iter())
            .filter(|default| !default.inherits)
            .map(|default| default.name)
            .collect();
        let set: LoweredSet = {
            let scopes = self.programs.scopes();
            // Precedence: the node's own declarations (the evaluator's environment), the
            // nearest ancestor's, the theme scope, then the `@property` initial value.
            let lookup = |name: &str| -> Option<String> {
                if !isolated.contains(name) {
                    if let Some(value) = self.inherited_custom_property(node_id, name) {
                        return Some(value);
                    }
                }
                let resolution = scopes.resolve_variable(scope, name).ok()?;
                reads.borrow_mut().extend(resolution.reads);
                resolution.value
            };
            lower_programs(&members, Some(&lookup))
        };
        let group_of = |program_id: u32| {
            groups
                .iter()
                .position(|(_, members)| members.iter().any(|m| m.program_id == program_id))
                .unwrap_or(0)
        };
        self.programs.rewatch(node_id, &reads.into_inner())?;
        self.program_eval.scope_seen.insert(node_id, scope);

        let mut winners: BTreeMap<&'static str, (_, &LoweredDeclaration)> = BTreeMap::new();
        for declaration in &set.declarations {
            let rank = cascade_rank(declaration, group_of(declaration.program_id));
            if winners.get(declaration.key).is_none_or(|(best, _)| rank >= *best) {
                winners.insert(declaration.key, (rank, declaration));
            }
        }
        let projection = project_winners(winners.values().map(|(_, declaration)| *declaration));
        let candidate_of = |program_id: u32| {
            parsed
                .iter()
                .chain(inherited.iter().map(|(_, record)| record))
                .find(|record| record.program_id == program_id)
                .map_or("", |record| record.candidate)
        };
        for diagnostic in &set.diagnostics {
            self.program_eval.report_lowering(
                handle,
                candidate_of(diagnostic.program_id),
                diagnostic.clone(),
            );
        }
        for (program_id, key, value) in projection.unretained {
            self.program_eval.report_unretained(
                handle,
                candidate_of(program_id),
                program_id,
                key,
                value,
            );
        }

        let mut styles = projection.styles;
        self.apply_css_initial_flow(node_id, &mut styles);
        // A flex-only property on a block container does nothing, which reads as a broken layout.
        // A node whose display is declared anywhere, even under an inactive variant, is left alone.
        let display_authored = parsed
            .iter()
            .chain(inherited.iter().map(|(_, record)| record))
            .any(|record| record.declarations.iter().any(|d| d.property == "display"));
        let block = matches!(
            styles.get("display"),
            Some(sytui_protocol::PropertyValue::Text(display)) if display.as_str() == "block"
        );
        if block && !display_authored {
            for key in FLEX_ONLY_PROPERTIES {
                if let Some((_, declaration)) = winners.get(key) {
                    self.program_eval.report_no_effect(
                        handle,
                        candidate_of(declaration.program_id),
                        declaration.program_id,
                        key,
                    );
                }
            }
        }
        let reduced = self.program_eval.environment.reduced_motion == Some(true);
        let no_styles = BTreeMap::new();
        let shown = self.nodes.get(&node_id).map_or(&no_styles, |node| &node.class_styles);
        self.program_eval.motion.restyle(node_id, &projection.motion, reduced, &mut styles, shown);
        if styles.is_empty() && !self.programs.has_programs(node_id) {
            self.program_eval.projected.remove(&node_id);
        } else {
            self.program_eval.projected.insert(node_id);
        }
        let node = self
            .node_mut(&node_id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        // Rich values (gradient, shadow) are charged to the owner map like the class path does.
        let charge =
            if budget.is_some() { rich_map_bytes(&styles, RichStyleMeasure::Resident)? } else { 0 };
        reserve_rich(budget, charge)?;
        if node.class_styles == styles {
            drop(styles);
            release_rich(budget, charge)?;
            return Ok(custom_changed);
        }
        let previous = if budget.is_some() {
            rich_map_bytes(&node.class_styles, RichStyleMeasure::Resident)?
        } else {
            0
        };
        node.class_styles = styles;
        release_rich(budget, previous)?;
        rebuild_styles(node, budget)?;
        self.intrinsic_measurements
            .invalidate_identity(crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID);
        self.invalidate_intrinsic_node_and_ancestors(node_id);
        self.collect_dirty(handle, STYLE_CLASS_DIRTY_FLAGS, pending_dirty);
        Ok(custom_changed)
    }

    /// Advance every transition and animation to the batch's clock reading.
    pub(super) fn advance_program_motion(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<()> {
        if self.program_eval.motion.is_empty() {
            return Ok(());
        }
        for (node_id, shown) in self.program_eval.motion.frames() {
            let Some(current) = self.nodes.get(&node_id).map(|node| node.text.clone()) else {
                self.program_eval.motion.forget(node_id);
                continue;
            };
            let text =
                self.program_eval.motion.glyph_text(node_id, current.as_deref(), shown.glyph);
            let Some(node) = self.node_mut(&node_id) else { continue };
            let handle = node.handle;
            let mut flags = DirtyFlags::NONE;
            for (key, value) in shown.styles {
                let changed = match value {
                    Some(value) if node.class_styles.get(key) != Some(&value) => {
                        node.class_styles.insert(key.to_owned(), value);
                        true
                    }
                    None => node.class_styles.remove(key).is_some(),
                    Some(_) => false,
                };
                if changed {
                    flags |= STYLE_CLASS_DIRTY_FLAGS;
                }
            }
            if let Some(text) = text {
                node.text = text;
                flags |= DirtyFlags::TEXT | DirtyFlags::LAYOUT | DirtyFlags::PAINT;
            }
            if flags == DirtyFlags::NONE {
                continue;
            }
            rebuild_styles(node, budget)?;
            self.intrinsic_measurements
                .invalidate_identity(crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID);
            self.invalidate_intrinsic_node_and_ancestors(node_id);
            self.collect_dirty(handle, flags, pending_dirty);
        }
        Ok(())
    }

    /// Re-evaluate the programs affected by attachment, evidence, environment, theme and
    /// topology changes since the previous commit; only dependents are touched.
    pub(super) fn refresh_program_styles(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
        new_frame: bool,
    ) -> EngineResult<()> {
        if !self.programs.any_attached() && self.program_eval.projected.is_empty() {
            self.program_eval.evidence_synced &= !self.style_state_changed;
            self.programs.take_restyle();
            return Ok(());
        }
        self.prune_style_state_evidence();
        let mut forced = self.programs.take_restyle();
        let mut dirty = BTreeSet::new();
        let rebuilt = self.program_eval.topology_stale;
        if rebuilt {
            self.rebuild_condition_topology()?;
            forced.extend(self.program_eval.projected.iter().copied());
            forced.extend(self.programs.attached_nodes());
        }
        self.feed_condition_environment(&mut dirty, new_frame)?;
        if rebuilt || !self.program_eval.evidence_synced || self.style_state_changed {
            self.feed_condition_evidence(&mut dirty)?;
        }
        // A node whose targeting programs changed restyles everything they reach, before and after.
        let mut reached = BTreeSet::new();
        for node in &forced {
            let old = self.program_eval.targeting.remove(node);
            let new = self.targeting_reach(*node);
            if let Some(all) = new {
                self.program_eval.targeting.insert(*node, all);
            }
            if let Some(all) = old.max(new) {
                self.collect_reach(*node, all, &mut reached);
            }
        }
        forced.extend(reached);
        let mut scoped = BTreeSet::new();
        for node in &forced {
            if self.effective_scope(*node)
                != self.program_eval.scope_seen.get(node).copied().unwrap_or(ROOT_THEME_SCOPE)
            {
                self.program_nodes_below(*node, &mut scoped);
            }
        }
        forced.extend(scoped);
        let mut targeted: BTreeSet<NodeId> = dirty.iter().map(|target| target.node.id()).collect();
        for target in dirty.iter().filter(|target| !target.filter) {
            if let Some(all) = self.program_eval.targeting.get(&target.node.id()).copied() {
                self.collect_reach(target.node.id(), all, &mut targeted);
            }
        }
        targeted.retain(|id| !forced.contains(id));
        // Ancestors first: a changed custom property restyles the programs below it.
        let mut queue: BTreeMap<(usize, NodeId), bool> = BTreeMap::new();
        for node in targeted {
            queue.insert((self.node_depth(node), node), false);
        }
        for node in forced {
            queue.insert((self.node_depth(node), node), true);
        }
        while let Some(((_, node), force)) = queue.pop_first() {
            if self.restyle_program_node(node, force, &dirty, pending_dirty, budget)? {
                let mut below = BTreeSet::new();
                self.program_nodes_below(node, &mut below);
                for id in below {
                    queue.insert((self.node_depth(id), id), true);
                }
            }
        }
        Ok(())
    }

    /// Feed the solved content-box columns of query containers back into the condition engine
    /// and restyle the programs that depend on them.
    ///
    /// Returns whether a restyle dirtied nodes, so the caller must solve layout again.
    pub(super) fn settle_program_containers(
        &mut self,
        result: &crate::LayoutResult,
    ) -> EngineResult<bool> {
        if !self.programs.any_attached() {
            return Ok(false);
        }
        let containers: BTreeSet<u64> = self
            .style_state_evidence
            .iter()
            .filter(|(_, (_, context))| context.container().is_some())
            .map(|(id, _)| *id)
            .collect();
        let mut measured = BTreeMap::new();
        for placement in &result.placements {
            if containers.contains(&placement.id) && !placement.is_overlay {
                if let Ok(node) = NodeId::new(placement.id) {
                    measured.insert(node, placement.content_rect.width);
                }
            }
        }
        if measured == self.program_eval.container_fed {
            return Ok(false);
        }
        self.program_eval.container_columns = measured;
        let mut pending_dirty = BTreeMap::new();
        self.refresh_program_styles(&mut pending_dirty, &mut None, false)?;
        if pending_dirty.is_empty() {
            return Ok(false);
        }
        self.mark_pending_dirty(pending_dirty)?;
        Ok(true)
    }

    /// Stamp a new revision on every node a restyle dirtied.
    pub(super) fn mark_pending_dirty(
        &mut self,
        mut pending_dirty: BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) -> EngineResult<()> {
        self.refresh_resolved_inheritance(&mut pending_dirty);
        self.render_cache.clear();
        let revision = self.next_revision()?;
        for ((node_id, generation), flags) in pending_dirty {
            if let Some(node) = self.node_mut(&node_id) {
                if node.handle.generation() == generation {
                    node.dirty.mark(flags, revision);
                }
            }
        }
        self.revision = revision;
        Ok(())
    }
}
