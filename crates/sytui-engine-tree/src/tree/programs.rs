//! Program and theme-scope mutations, and restyling nodes from attached Tailwind programs.
use std::{cell::RefCell, sync::Arc};

use super::{
    BTreeMap, BTreeSet, DirtyFlags, EngineError, EngineResult, EngineState, HostHandle, Mutation,
    NodeGeneration, NodeId, NodeKind, RelationshipNode, STYLE_CLASS_DIRTY_FLAGS,
    mutation::rebuild_styles, rich_residency::rich_map_bytes,
};
use crate::{
    ConditionError, ConditionState, ConditionTarget, InheritedPrograms, OwnedProgramRecord,
    ROOT_THEME_SCOPE, RichStyleBudget, RichStyleMeasure, StyleRelationshipMutation, ThemeScopeId,
    VisitStage, cascade_rank, condition_evidence, count_visits, project_winners, release_rich,
    reserve_rich,
    style_css::{
        LoweredDeclaration, Reason,
        contract::{Condition, ProgramRecord, Subject},
        declared_custom_properties, lower_programs,
    },
};

mod conditions;
mod resolved;
mod restyle;

pub(super) use resolved::ResolvedStyleCache;

fn condition_error(error: ConditionError) -> EngineError {
    EngineError::invalid_state(error.code())
}

impl EngineState {
    pub(crate) const fn dark_scheme(&self) -> Option<bool> {
        self.program_eval.environment.dark
    }

    /// Whether the terminal reported its default foreground.
    pub(crate) const fn foreground_known(&self) -> bool {
        self.default_colors[0].is_some()
    }

    /// The colours the terminal reported for cells that name none.
    pub(crate) fn reported_default_colors(&self) -> crate::DefaultColors {
        let [foreground, background] =
            self.default_colors.map(|color| color.map(|[red, green, blue]| (red, green, blue)));
        crate::DefaultColors { foreground, background }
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

    /// Runs before the delete applies; an invalid delete is rejected later, so it is ignored here.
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
            let Some(node) = self.node_mut(node_id) else { continue };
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
                node.text = Some(text);
                node.remask();
                flags |= DirtyFlags::TEXT | DirtyFlags::LAYOUT | DirtyFlags::PAINT;
            }
            if flags == DirtyFlags::NONE {
                continue;
            }
            self.hit_style_revision += u64::from(rebuild_styles(node, budget)?);
            self.intrinsic_measurements
                .invalidate_identity(crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID);
            self.invalidate_intrinsic_node_and_ancestors(node_id);
            self.collect_dirty(handle, flags, pending_dirty);
            // A changed glyph is new text, which the pixel route draws from this cache.
            if flags.contains(DirtyFlags::TEXT) {
                self.native_text_sources.forget(node_id);
            }
        }
        Ok(())
    }

    pub(super) fn refresh_program_styles(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
        new_frame: bool,
    ) -> EngineResult<()> {
        self.prune_style_state_evidence();
        let redirected = self.style_evidence.take_redirected();
        for id in &redirected {
            if let Some(handle) = self.nodes.get(id).map(|node| node.handle) {
                self.collect_dirty(handle, DirtyFlags::LAYOUT | DirtyFlags::PAINT, pending_dirty);
            }
        }
        if !self.programs.any_attached() && self.program_eval.projected.is_empty() {
            // Nothing consumes the topology yet: rebuild it when programs first attach.
            self.program_eval.topology_stale |= !self.program_eval.topology_log.is_empty();
            self.program_eval.topology_log.clear();
            self.program_eval.evidence_synced &= self.style_evidence.take_unfed().is_empty();
            self.programs.take_restyle();
            return Ok(());
        }
        let mut forced = self.programs.take_restyle();
        // The sides of logical properties follow the direction.
        for id in redirected {
            if self.nodes.contains_key(&id) {
                forced.insert(id);
                self.program_nodes_below(id, &mut forced);
            }
        }
        let mut dirty = BTreeSet::new();
        let mut rebuilt = self.program_eval.topology_stale;
        let mut moved = false;
        if !rebuilt && !self.program_eval.topology_log.is_empty() {
            match self.replay_condition_topology(&mut dirty, &mut forced) {
                Ok(()) => moved = true,
                // The incremental topology is unusable: start over from the retained tree.
                Err(_) => rebuilt = true,
            }
        }
        if rebuilt {
            self.rebuild_condition_topology()?;
            dirty.clear();
            forced.extend(self.program_eval.projected.iter().map(|(id, ())| *id));
            forced.extend(self.programs.attached_nodes());
        }
        self.feed_condition_environment(&mut dirty, new_frame)?;
        if moved || !self.program_eval.evidence_synced || self.style_evidence.has_unfed() {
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
        // Ancestors first: a changed custom property or direction restyles the programs below it.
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

    /// Returns whether a restyle dirtied nodes, so the caller must solve layout again.
    pub(super) fn settle_program_containers(
        &mut self,
        result: &crate::LayoutResult,
    ) -> EngineResult<bool> {
        if !self.programs.any_attached() {
            return Ok(false);
        }
        let reported = self.style_evidence.containers();
        let styled = &self.program_eval.css_containers;
        let mut measured = BTreeMap::new();
        if !(reported.is_empty() && styled.is_empty()) {
            count_visits(VisitStage::Containers, result.placements.len());
            // Whole columns that fit: a width rounded up to a breakpoint has not reached it.
            let (units, placements) =
                result.placements.exact().unwrap_or((crate::LayoutUnits::CELL, &result.placements));
            for placement in placements {
                if !placement.is_overlay
                    && let Ok(node) = NodeId::new(placement.id)
                    && (reported.contains(&node) || styled.contains_key(&node))
                {
                    measured.insert(node, units.whole_columns(placement.content_rect.width));
                }
            }
        }
        // A frame drawn again on another route has no batch that would have fed it.
        let grid = self.frame_route == crate::tree::FrameRoute::Cells;
        if measured == self.program_eval.container_fed && self.program_eval.grid_fed == Some(grid) {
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

    pub(super) fn mark_pending_dirty(
        &mut self,
        mut pending_dirty: BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) -> EngineResult<()> {
        self.refresh_resolved_inheritance(&mut pending_dirty);
        self.render_cache.clear();
        let revision = self.next_revision()?;
        for ((node_id, generation), flags) in pending_dirty {
            if let Some(node) = self.node_mut(node_id)
                && node.handle.generation() == generation
            {
                node.dirty.mark(flags, revision);
            }
        }
        self.revision = revision;
        Ok(())
    }
}
