//! Restyles nodes whose program conditions changed, including inherited programs.

use super::{
    Arc, BTreeMap, BTreeSet, ConditionTarget, DirtyFlags, EngineError, EngineResult, EngineState,
    FLEX_ONLY_PROPERTIES, InheritedPrograms, LoweredDeclaration, LoweredSet, NodeGeneration,
    NodeId, OwnedProgramRecord, ProgramRecord, Reason, RefCell, RelationshipNode, RichStyleBudget,
    RichStyleMeasure, STYLE_CLASS_DIRTY_FLAGS, Subject, cascade_rank, declared_custom_properties,
    lower_programs, project_winners, rebuild_styles, release_rich, reserve_rich, rich_map_bytes,
};

/// The inherited programs that applied (owner, program) and whether each is active here.
type EvaluatedInherited = (Vec<(NodeId, u32)>, Vec<bool>);

impl EngineState {
    /// Ancestor programs whose subject reaches `node`, nearest ancestor first.
    pub(super) fn inherited_shared(&self, node: NodeId) -> Vec<(NodeId, Arc<OwnedProgramRecord>)> {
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

    fn evaluate_inherited(
        &mut self,
        inherited: &[(NodeId, ProgramRecord<'_>)],
        relation: RelationshipNode,
        handle: sytui_protocol::HostHandle,
        dark: Option<bool>,
        force: bool,
        dirty: &BTreeSet<ConditionTarget>,
    ) -> EngineResult<EvaluatedInherited> {
        let mut applied = Vec::new();
        let mut inherited_active = Vec::new();
        for (owner, record) in inherited {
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
        Ok((applied, inherited_active))
    }

    /// Returns whether each program is active here and whether the applied set changed.
    fn refresh_inherited(
        &mut self,
        node_id: NodeId,
        handle: sytui_protocol::HostHandle,
        dark: Option<bool>,
        force: bool,
        dirty: &BTreeSet<ConditionTarget>,
        inherited: &[(NodeId, ProgramRecord<'_>)],
    ) -> EngineResult<(Vec<bool>, bool)> {
        let relation = RelationshipNode::new(handle.node(), handle.generation());
        let before = self.program_eval.inherited.remove(&node_id).unwrap_or_default();
        let filtered: BTreeSet<u32> =
            inherited.iter().map(|(_, record)| record.program_id).collect();
        for gone in before.filtered.difference(&filtered) {
            let target = ConditionTarget { node: relation, program_id: *gone, filter: true };
            self.program_eval.conditions.release(target);
            self.program_eval.outcomes.remove(&target);
        }
        let (applied, inherited_active) =
            self.evaluate_inherited(inherited, relation, handle, dark, force, dirty)?;
        let changed = before.applied != applied;
        if !filtered.is_empty() || !applied.is_empty() {
            self.program_eval.inherited.insert(node_id, InheritedPrograms { filtered, applied });
        }
        Ok((inherited_active, changed))
    }

    /// Returns whether each program is active and whether any outcome differs from the cached one.
    fn evaluate_own(
        &mut self,
        handle: sytui_protocol::HostHandle,
        relation: RelationshipNode,
        parsed: &[ProgramRecord<'_>],
        force: bool,
        dirty: &BTreeSet<ConditionTarget>,
        dark: Option<bool>,
    ) -> EngineResult<(Vec<bool>, bool)> {
        let mut changed = false;
        let mut active = Vec::with_capacity(parsed.len());
        for record in parsed {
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
        Ok((active, changed))
    }

    /// Returns whether the node's declared custom properties changed.
    fn store_custom_properties(&mut self, node_id: NodeId, members: &[&ProgramRecord<'_>]) -> bool {
        let own_properties = declared_custom_properties(members);
        if own_properties.is_empty() {
            self.program_eval.custom_properties.remove(&node_id).is_some()
        } else {
            self.program_eval.custom_properties.insert(node_id, own_properties.clone())
                != Some(own_properties)
        }
    }

    fn report_findings(
        &mut self,
        handle: sytui_protocol::HostHandle,
        parsed: &[ProgramRecord<'_>],
        inherited: &[(NodeId, ProgramRecord<'_>)],
        set: &LoweredSet,
        projection: &mut sytui_engine_style_runtime::Projection,
    ) {
        for diagnostic in &set.diagnostics {
            self.program_eval.report_lowering(
                handle,
                candidate_of(parsed, inherited, diagnostic.program_id),
                diagnostic.clone(),
            );
        }
        let pixel_route = self.cell_pixel_metrics.is_some();
        for (program_id, key, limit) in &projection.limits {
            if !limit.reported_on(pixel_route) {
                continue;
            }
            let candidate = candidate_of(parsed, inherited, *program_id);
            // `leading-*` is the line-height limit; the line height a `text-*` size sets with its
            // font size is not the user's to remove.
            if *key == "line-height"
                && !candidate.rsplit(':').next().is_some_and(|name| name.starts_with("leading-"))
            {
                continue;
            }
            self.program_eval.report_limit(handle, candidate, *program_id, key, limit);
        }
        for (program_id, key, value) in std::mem::take(&mut projection.unretained) {
            self.program_eval.report_unretained(
                handle,
                candidate_of(parsed, inherited, program_id),
                program_id,
                key,
                value,
            );
        }
    }

    /// A refusal behind a condition that does not hold yet is reported when the program is first
    /// seen, so strict mode fails at render instead of on the first hover. Only property-level
    /// refusals count: a value may depend on what else applies.
    fn report_inactive(
        &mut self,
        handle: sytui_protocol::HostHandle,
        parsed: &[ProgramRecord<'_>],
        active: &[bool],
    ) {
        for (record, on) in parsed.iter().zip(active) {
            if (*on && record.subject == Subject::Own)
                || !self.program_eval.refusals_checked.insert(record.program_id)
            {
                continue;
            }
            let mut set = lower_programs(&[record], None);
            set.diagnostics.retain(|diagnostic| {
                matches!(diagnostic.reason, Reason::UnsupportedProperty | Reason::RouteLimited)
            });
            let mut projection = project_winners(set.declarations.iter());
            projection.unretained.clear();
            self.report_findings(handle, parsed, &[], &set, &mut projection);
        }
    }

    /// A flex-only property on a block container does nothing, which reads as a broken layout.
    /// A node whose display is declared anywhere, even under an inactive variant, is left alone.
    fn report_flex_only<R>(
        &mut self,
        handle: sytui_protocol::HostHandle,
        parsed: &[ProgramRecord<'_>],
        inherited: &[(NodeId, ProgramRecord<'_>)],
        styles: &BTreeMap<String, sytui_protocol::PropertyValue>,
        winners: &BTreeMap<&'static str, (R, &LoweredDeclaration)>,
    ) {
        let display_authored = parsed
            .iter()
            .chain(inherited.iter().map(|(_, record)| record))
            .any(|record| record.declarations.iter().any(|d| d.property == "display"));
        let block = matches!(
            styles.get("display"),
            Some(sytui_protocol::PropertyValue::Text(display)) if matches!(display.as_str(), "block" | "inline-block")
        );
        if block && !display_authored {
            for key in FLEX_ONLY_PROPERTIES {
                if let Some((_, declaration)) = winners.get(key) {
                    self.program_eval.report_no_effect(
                        handle,
                        candidate_of(parsed, inherited, declaration.program_id),
                        declaration.program_id,
                        key,
                    );
                }
            }
        }
    }

    /// Without `force`, only programs in `dirty` are re-evaluated and nothing is recomputed when
    /// none of their outcomes changed.
    pub(super) fn restyle_program_node(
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
        let (active, own_changed) =
            self.evaluate_own(handle, relation, &parsed, force, dirty, dark)?;
        changed |= own_changed;
        if !ids.is_empty() {
            self.program_eval.evaluated.insert(node_id, ids);
        }

        let inherited_shared = self.inherited_shared(node_id);
        let mut inherited: Vec<(NodeId, ProgramRecord<'_>)> =
            Vec::with_capacity(inherited_shared.len());
        for (owner, program) in &inherited_shared {
            inherited.push((
                *owner,
                program.record().map_err(|error| EngineError::invalid_state(error.code()))?,
            ));
        }
        let (inherited_active, inherited_changed) =
            self.refresh_inherited(node_id, handle, dark, force, dirty, &inherited)?;
        changed |= inherited_changed;
        if !changed {
            return Ok(false);
        }
        self.program_eval.stats.node_restyles += 1;

        let groups = group_active_records(&parsed, &active, &inherited, &inherited_active);
        // One variable environment per node: Tailwind composes `--tw-*` across candidates.
        let members: Vec<&ProgramRecord<'_>> =
            groups.iter().flat_map(|(_, members)| members.iter().copied()).collect();
        let custom_changed = self.store_custom_properties(node_id, &members);
        // `@property` registrations with `inherits: false` never take an ancestor's value.
        let isolated = isolated_properties(&members);
        let set: LoweredSet = {
            let scopes = self.programs.scopes();
            // Precedence: the node's own declarations (the evaluator's environment), the
            // nearest ancestor's, the theme scope, then the `@property` initial value.
            let lookup = |name: &str| -> Option<String> {
                if !isolated.contains(name)
                    && let Some(value) = self.inherited_custom_property(node_id, name)
                {
                    return Some(value);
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
        let winner = |key: &str| winners.get(key).map(|(_, declaration)| &declaration.value);
        let container = match winner("container-type") {
            None | Some(crate::style_css::LoweredValue::Keyword("normal")) => None,
            Some(_) => Some(match winner("container-name") {
                Some(crate::style_css::LoweredValue::Text(name)) => name.clone(),
                _ => String::new(),
            }),
        };
        if container.as_ref() != self.program_eval.css_containers.get(&node_id) {
            match container {
                Some(name) => self.program_eval.css_containers.insert(node_id, name),
                None => self.program_eval.css_containers.remove(&node_id),
            };
            // The next pass publishes the change; measuring the new container starts one.
            self.program_eval.evidence_synced = false;
        }
        let mut projection = project_winners(winners.values().map(|(_, declaration)| *declaration));
        self.report_findings(handle, &parsed, &inherited, &set, &mut projection);
        self.report_inactive(handle, &parsed, &active);

        let mut styles = projection.styles;
        self.apply_css_initial_flow(node_id, &mut styles);
        self.report_flex_only(handle, &parsed, &inherited, &styles, &winners);
        self.commit_projected_styles(
            node_id,
            handle,
            styles,
            &projection.motion,
            pending_dirty,
            budget,
        )?;
        Ok(custom_changed)
    }

    fn commit_projected_styles(
        &mut self,
        node_id: NodeId,
        handle: sytui_protocol::HostHandle,
        mut styles: BTreeMap<String, sytui_protocol::PropertyValue>,
        motion: &[(&'static str, crate::style_css::LoweredValue)],
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<()> {
        let reduced = self.program_eval.environment.reduced_motion == Some(true);
        let no_styles = BTreeMap::new();
        let shown = self.nodes.get(&node_id).map_or(&no_styles, |node| &node.class_styles);
        self.program_eval.motion.restyle(node_id, motion, reduced, &mut styles, shown);
        if styles.is_empty() && !self.programs.has_programs(node_id) {
            self.program_eval.projected.remove(&node_id);
        } else {
            self.program_eval.projected.insert(node_id);
        }
        let node = self
            .node_mut(node_id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let charge =
            if budget.is_some() { rich_map_bytes(&styles, RichStyleMeasure::Resident)? } else { 0 };
        reserve_rich(budget, charge)?;
        if node.class_styles == styles {
            drop(styles);
            release_rich(budget, charge)?;
            return Ok(());
        }
        let previous = if budget.is_some() {
            rich_map_bytes(&node.class_styles, RichStyleMeasure::Resident)?
        } else {
            0
        };
        node.class_styles = styles;
        release_rich(budget, previous)?;
        self.hit_style_revision += u64::from(rebuild_styles(node, budget)?);
        self.intrinsic_measurements
            .invalidate_identity(crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID);
        self.invalidate_intrinsic_node_and_ancestors(node_id);
        self.collect_dirty(handle, STYLE_CLASS_DIRTY_FLAGS, pending_dirty);
        Ok(())
    }
}

/// Active programs grouped by candidate, each program once; first-seen order decides the cascade.
fn group_active_records<'a, 'r>(
    parsed: &'r [ProgramRecord<'a>],
    active: &[bool],
    inherited: &'r [(NodeId, ProgramRecord<'a>)],
    inherited_active: &[bool],
) -> Vec<(&'a str, Vec<&'r ProgramRecord<'a>>)> {
    let mut groups: Vec<(&str, Vec<&ProgramRecord<'_>>)> = Vec::new();
    let own = parsed.iter().zip(active).filter(|(record, _)| record.subject == Subject::Own);
    let theirs = inherited.iter().map(|(_, record)| record).zip(inherited_active);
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
    groups
}

fn candidate_of<'r>(
    parsed: &[ProgramRecord<'r>],
    inherited: &[(NodeId, ProgramRecord<'r>)],
    program_id: u32,
) -> &'r str {
    parsed
        .iter()
        .chain(inherited.iter().map(|(_, record)| record))
        .find(|record| record.program_id == program_id)
        .map_or("", |record| record.candidate)
}

fn isolated_properties<'r>(members: &[&ProgramRecord<'r>]) -> BTreeSet<&'r str> {
    members
        .iter()
        .flat_map(|record| record.custom_property_defaults.iter())
        .filter(|default| !default.inherits)
        .map(|default| default.name)
        .collect()
}
