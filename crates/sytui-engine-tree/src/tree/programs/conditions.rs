use super::{
    BTreeMap, BTreeSet, Condition, ConditionError, ConditionState, ConditionTarget, EngineError,
    EngineResult, EngineState, HostHandle, NodeId, NodeKind, ProgramRecord, ROOT_THEME_SCOPE,
    RelationshipNode, StyleRelationshipMutation, Subject, ThemeScopeId, condition_error,
    condition_evidence,
};

impl EngineState {
    /// Rebuild the condition engine's topology from the retained tree.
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
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn feed_condition_evidence(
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
    pub(super) fn feed_condition_environment(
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
    pub(super) fn effective_scope(&self, node: NodeId) -> ThemeScopeId {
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

    /// Nearest ancestor value of an inheritable custom property (CSS inheritance over the
    /// retained tree; the node's own declarations are resolved before this is consulted).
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

    /// Evaluate one condition tree of a program at `target`; unknown evidence is inactive.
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

    /// CSS initial values a program-styled view starts from (D-30): `display: block`, and the
    /// initial `flex-direction: row` once `display: flex` is authored. Legacy nodes carry no
    /// programs and keep the retained flex-column flow; inline legacy styles stay authoritative.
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

    /// The nearest theme scope's `--sytui-color-scheme` (`dark`/`light`), if any.
    pub(super) fn scope_dark(&self, node: NodeId) -> Option<bool> {
        let scope = self.effective_scope(node);
        let mode = self.programs.scopes().resolve_variable(scope, "--sytui-color-scheme").ok()?;
        match mode.value.as_deref() {
            Some("dark") => Some(true),
            Some("light") => Some(false),
            _ => None,
        }
    }

    /// Owners with child/descendant-targeting programs: whether any reaches all descendants.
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

    /// The children (or every descendant) of `owner`.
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
