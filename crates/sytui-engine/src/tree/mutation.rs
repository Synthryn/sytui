use super::rich_residency::{insert_style_value, remove_style_value, rich_map_bytes};
use super::validation::protocol_error;
use super::{
    BTreeMap, CURRENT_PROTOCOL_REVISION, CallbackToken, DirtyFlags, Engine, EngineError,
    EngineResult, EngineState, HostHandle, InvalidationRevision, LayoutScrollIntent, Mutation,
    MutationBatch, NodeGeneration, NodeId, NodeKind, PropertyValue, ProtocolCustomPaintNodeValue,
    RetainedNode, StyleCacheContext, StyleCacheNodeIdentity, StyleCatalog,
    StyleLocalVariantContext, StyleProgram, StyleProgramId,
};
use crate::RichStyleBudget;
use crate::layout_mapping::PROPERTY_OFFSET_ROW;
use crate::rich_style_budget::{RichStyleMeasure, release_rich};
use sytui_protocol::TransactionId;

impl Engine {
    /// Record a commit-only transaction on a runtime-owned, invariant-valid engine.
    ///
    /// The runtime calls this only after validating the complete batch and all
    /// transaction and queue bounds.
    pub(crate) fn apply_commit_only(&mut self, transaction: TransactionId) {
        self.state.last_transaction = Some(transaction);
    }

    /// Applies a validated mutation batch atomically.
    ///
    /// A failed operation is applied only to a cloned candidate state. The
    /// current tree, session, and committed transaction therefore remain
    /// unchanged when validation fails.
    ///
    /// # Errors
    ///
    /// Returns an error when the batch is invalid for the current retained tree.
    pub fn apply_batch(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        self.update_rich_candidate(None, |candidate, budget| candidate.apply_batch(batch, budget))
    }

    /// Apply atomically with admission before every rich ownership allocation.
    ///
    /// # Errors
    /// Refuses invalid mutations or insufficient rich residency without publishing the candidate.
    pub fn apply_batch_with_rich_budget(
        &mut self,
        batch: &MutationBatch,
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<()> {
        self.update_rich_candidate(Some(budget), |candidate, budget| {
            candidate.apply_batch(batch, budget)
        })
    }

    /// Apply to this engine without the atomic candidate clone.
    ///
    /// A failure can leave the engine partly mutated, so call this only on an
    /// engine the caller drops on error, such as a worker's own candidate clone.
    ///
    /// # Errors
    /// Refuses invalid mutations or insufficient rich residency.
    pub fn apply_batch_in_place_with_rich_budget(
        &mut self,
        batch: &MutationBatch,
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<()> {
        self.update_rich_in_place(budget, |state, budget| state.apply_batch(batch, budget))
    }

    /// Alias for [`Self::apply_batch`].
    ///
    /// # Errors
    ///
    /// Returns an error when the batch is invalid for the current retained tree.
    pub fn apply(&mut self, batch: &MutationBatch) -> EngineResult<()> {
        self.apply_batch(batch)
    }

    /// Configure runtime evidence used by subsequent dynamic class mutations.
    ///
    /// Context-dependent class prefixes without an owning runtime boundary
    /// remain rejected or inactive; responsive and container variants belong
    /// to [`crate::ResponsiveVariantProgram`].
    pub fn set_style_cache_context(&mut self, context: StyleCacheContext) {
        self.state.style_context_changed |= self.state.style_cache_context != context;
        self.state.style_cache_context = context;
    }

    /// Replace committed node-local style evidence for the next mutation
    /// transaction.
    ///
    /// Evidence is keyed by retained node identity and generation. The
    /// candidate tree validates those identities after the batch has applied,
    /// so evidence for nodes created in the same transaction is admitted
    /// without a second mutation path.
    ///
    /// # Errors
    ///
    /// Returns an error when the bounded evidence collection contains duplicate
    /// node identities.
    pub fn set_style_state_evidence(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    ) -> EngineResult<()> {
        self.update_rich_candidate(None, |candidate, _| {
            candidate.replace_style_state_evidence(evidence)
        })
    }

    /// Replace evidence while reserving the cloned candidate's rich owners.
    ///
    /// # Errors
    /// Refuses malformed evidence or insufficient rich residency before publishing state.
    pub fn set_style_state_evidence_with_rich_budget(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<()> {
        self.update_rich_candidate(Some(budget), |candidate, _| {
            candidate.replace_style_state_evidence(evidence)
        })
    }

    /// Replace evidence on this engine without the atomic candidate clone; see
    /// [`Self::apply_batch_in_place_with_rich_budget`] for the failure contract.
    ///
    /// # Errors
    /// Refuses malformed evidence or insufficient rich residency.
    pub fn set_style_state_evidence_in_place_with_rich_budget(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
        budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<()> {
        self.update_rich_in_place(budget, |state, _| state.replace_style_state_evidence(evidence))
    }

    /// Configure runtime style evidence while constructing an engine.
    #[must_use]
    pub fn with_style_cache_context(mut self, context: StyleCacheContext) -> Self {
        self.set_style_cache_context(context);
        self
    }

    /// Clears selected dirty categories for one retained handle.
    ///
    /// # Errors
    ///
    /// Returns an error when `handle` is stale, foreign, or absent.
    pub fn clear_dirty(&mut self, handle: HostHandle, flags: DirtyFlags) -> EngineResult<()> {
        let id = self.state.require_handle(handle)?;
        self.state
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .dirty
            .clear(flags);
        Ok(())
    }

    /// Clears selected dirty categories for every retained node.
    pub fn clear_dirty_all(&mut self, flags: DirtyFlags) {
        for node in self.state.nodes.values_mut() {
            std::sync::Arc::make_mut(node).dirty.clear(flags);
        }
    }

    /// Clears every dirty category for every retained node.
    pub fn clear_all_dirty(&mut self) {
        self.clear_dirty_all(DirtyFlags::ALL);
    }
}

impl EngineState {
    pub(super) fn apply_batch(
        &mut self,
        batch: &MutationBatch,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<()> {
        CURRENT_PROTOCOL_REVISION.require_compatible(batch.revision()).map_err(protocol_error)?;
        let operations = batch.operations();
        if operations.is_empty() {
            return Err(EngineError::invalid_input("mutation batch must not be empty"));
        }

        let mut pending_dirty = BTreeMap::new();
        let mut style_parameter_changed = false;
        let mut commit = None;
        for (index, operation) in operations.iter().enumerate() {
            if matches!(operation, Mutation::Commit { .. }) {
                if index + 1 != operations.len() || commit.is_some() {
                    return Err(EngineError::invalid_input(
                        "mutation commit must occur exactly once and be last",
                    ));
                }
                if let Mutation::Commit { transaction } = operation {
                    commit = Some(*transaction);
                }
                continue;
            }
            if commit.is_some() {
                return Err(EngineError::invalid_input("mutation occurs after commit"));
            }
            let structural = matches!(
                operation,
                Mutation::CreateRoot { .. }
                    | Mutation::CreateView { .. }
                    | Mutation::CreateText { .. }
                    | Mutation::Append { .. }
                    | Mutation::Remove { .. }
                    | Mutation::Delete { .. }
                    | Mutation::InsertBefore { .. }
            );
            self.style_context_changed |= structural;
            self.program_eval.topology_stale |= structural;
            let targets = self.operation_targets(operation);
            self.invalidate_intrinsic_before(operation);
            self.forget_deleted_programs(operation);
            let scroll_intent = match operation {
                Mutation::SetProperty { handle, name, .. }
                    if name.as_str() == PROPERTY_OFFSET_ROW =>
                {
                    Some(LayoutScrollIntent::new(handle.node().get(), handle.generation().get()))
                }
                _ => None,
            };
            let changed = self.apply_operation(operation, budget)?;
            if changed {
                match operation {
                    Mutation::SetText { handle, .. }
                    | Mutation::InsertText { handle, .. }
                    | Mutation::DeleteText { handle, .. } => {
                        self.native_text_sources.forget(handle.node());
                    }
                    Mutation::SetProperty { handle, name, .. }
                    | Mutation::RemoveProperty { handle, name }
                        if matches!(
                            name.as_str(),
                            "text"
                                | "nativeSourceText"
                                | "nativeSourceMap"
                                | "nativeSourceTracked"
                                | "selectable"
                        ) =>
                    {
                        self.native_text_sources.forget(handle.node());
                    }
                    _ => {}
                }
            }
            if let Some(intent) = scroll_intent {
                self.pending_scroll_intents.insert(intent);
            }
            if changed || scroll_intent.is_some() {
                style_parameter_changed |= matches!(operation, Mutation::SetStyleParameter { .. });
                if changed {
                    self.invalidate_intrinsic_measurements(operation, &targets);
                }
                let flags = dirty_flags(operation);
                for target in targets {
                    self.collect_dirty(target, flags, &mut pending_dirty);
                }
            }
        }

        let Some(transaction) = commit else {
            return Err(EngineError::invalid_input("mutation batch is missing commit"));
        };
        self.refresh_program_styles(&mut pending_dirty, budget)?;
        if self.authoring.changed
            || self.authoring.theme_changed
            || (self.authoring.theme.is_some()
                && (self.style_context_changed || self.style_state_changed))
        {
            self.refresh_style_authoring(&mut pending_dirty, budget)?;
        }
        if self.style_context_changed || self.style_state_changed {
            self.refresh_style_classes(&mut pending_dirty, budget)?;
        }
        if !pending_dirty.is_empty() || style_parameter_changed {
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
        }
        self.finish_style_capture(transaction);
        self.last_transaction = Some(transaction);
        self.validate_invariants()
    }

    pub(super) fn register_style_program(
        &mut self,
        catalog: &StyleCatalog,
        program: StyleProgram,
    ) -> EngineResult<StyleProgramId> {
        if program.catalog_identity() != crate::StyleCatalogIdentity::from_catalog(catalog) {
            return Err(EngineError::invalid_input(
                "style program was compiled against a different catalog revision",
            ));
        }
        if self.style_programs.len() >= crate::style_program::MAX_STYLE_PROGRAMS {
            return Err(EngineError::invalid_state("style program registry limit exceeded"));
        }
        let id = program.id();
        if self.style_programs.contains_key(&id) {
            return Err(EngineError::invalid_state("style program identity is already registered"));
        }
        self.style_programs.insert(id, program);
        Ok(id)
    }

    pub(super) fn invalidate_intrinsic_before(&mut self, operation: &Mutation) {
        if let Mutation::Delete { handle } = operation {
            let mut subtree = Vec::new();
            if self.collect_subtree(handle.node(), &mut subtree).is_ok() {
                for id in subtree.drain(..) {
                    self.intrinsic_measurements.invalidate_identity(id.get());
                    self.native_text_sources.forget(id);
                }
            } else {
                self.intrinsic_measurements.invalidate_identity(handle.node().get());
            }
        }
    }

    pub(super) fn invalidate_intrinsic_measurements(
        &mut self,
        operation: &Mutation,
        targets: &[HostHandle],
    ) {
        if matches!(operation, Mutation::CallbackToken { .. }) {
            return;
        }
        self.intrinsic_measurements
            .invalidate_identity(crate::layout_mapping::SYNTHETIC_LAYOUT_ROOT_ID);
        for target in targets {
            self.invalidate_intrinsic_node_and_ancestors(target.node());
        }
        match operation {
            Mutation::CreateView { parent, .. } | Mutation::CreateText { parent, .. } => {
                self.invalidate_intrinsic_node_and_ancestors(parent.node());
            }
            Mutation::CreateRoot { handle } | Mutation::Delete { handle } => {
                self.intrinsic_measurements.invalidate_identity(handle.node().get());
            }
            Mutation::SetText { .. }
            | Mutation::InsertText { .. }
            | Mutation::DeleteText { .. }
            | Mutation::Append { .. }
            | Mutation::Remove { .. }
            | Mutation::InsertBefore { .. }
            | Mutation::SetProperty { .. }
            | Mutation::RemoveProperty { .. }
            | Mutation::SetStyle { .. }
            | Mutation::RemoveStyle { .. }
            | Mutation::SetStyleParameter { .. }
            | Mutation::SetStyleClasses { .. }
            | Mutation::SetStyleAuthoring { .. }
            | Mutation::SetStyleAuthoringTheme { .. }
            | Mutation::RegisterPrograms { .. }
            | Mutation::AttachPrograms { .. }
            | Mutation::RetirePrograms { .. }
            | Mutation::SetThemeScope { .. }
            | Mutation::RemoveThemeScope { .. }
            | Mutation::SetCustomPaint { .. }
            | Mutation::CallbackToken { .. }
            | Mutation::Commit { .. } => {}
        }
    }

    pub(super) fn invalidate_intrinsic_node_and_ancestors(&mut self, id: NodeId) {
        let mut current = Some(id);
        while let Some(current_id) = current {
            let parent = self.nodes.get(&current_id).and_then(|node| node.parent);
            self.intrinsic_measurements.invalidate_identity(current_id.get());
            current = parent;
        }
    }

    pub(super) fn apply_operation(
        &mut self,
        operation: &Mutation,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        match operation {
            Mutation::CreateRoot { handle } => self.create_root(*handle),
            Mutation::CreateView { handle, parent } => {
                self.create_child(*handle, *parent, NodeKind::View, None)
            }
            Mutation::CreateText { handle, parent, text } => {
                self.create_child(*handle, *parent, NodeKind::Text, Some(text.as_str()))
            }
            Mutation::SetText { handle, text } => self.set_text(*handle, text.as_str()),
            Mutation::Append { parent, child } => self.append(*parent, *child),
            Mutation::CallbackToken { handle, token } => self.set_callback(*handle, *token),
            Mutation::Remove { parent, child } => self.remove(*parent, *child),
            Mutation::Delete { handle } => self.delete(*handle, budget),
            Mutation::InsertBefore { parent, child, before } => {
                self.insert_before(*parent, *child, *before)
            }
            Mutation::SetProperty { handle, name, value } => {
                self.set_property(*handle, name.as_str(), value)
            }
            Mutation::RemoveProperty { handle, name } => {
                self.remove_property(*handle, name.as_str())
            }
            Mutation::SetStyle { handle, name, value } => {
                self.set_style(*handle, name.as_str(), value, budget)
            }
            Mutation::RemoveStyle { handle, name } => {
                self.remove_style(*handle, name.as_str(), budget)
            }
            Mutation::SetStyleClasses { handle, source } => {
                self.set_style_classes(*handle, source.as_str(), budget)
            }
            Mutation::SetStyleAuthoring { handle, source } => {
                self.set_style_authoring(*handle, source.as_ref(), budget)
            }
            Mutation::SetStyleAuthoringTheme { session, source, light, ascii } => {
                self.set_style_authoring_theme(*session, source.as_ref(), *light, *ascii, budget)
            }
            Mutation::SetCustomPaint { handle, value } => {
                self.set_custom_paint(*handle, value.as_ref())
            }
            Mutation::RegisterPrograms { packets } => self.register_programs(packets),
            Mutation::AttachPrograms { handle, program_ids, theme_scope_id } => {
                self.attach_programs(*handle, program_ids, *theme_scope_id)
            }
            Mutation::RetirePrograms { program_ids } => self.programs.retire(program_ids),
            Mutation::SetThemeScope { scope_id, parent_scope_id, variables } => {
                self.programs.set_scope(*scope_id, *parent_scope_id, variables)
            }
            Mutation::RemoveThemeScope { scope_id } => self.programs.remove_scope(*scope_id),
            Mutation::InsertText { handle, offset, text } => {
                self.insert_text(*handle, *offset, text.as_str())
            }
            Mutation::DeleteText { handle, offset, length } => {
                self.delete_text(*handle, *offset, *length)
            }
            Mutation::SetStyleParameter { parameter, value } => {
                self.set_style_parameter(*parameter, value)
            }
            Mutation::Commit { .. } => {
                Err(EngineError::invalid_input("commit is not an apply operation"))
            }
        }
    }

    pub(super) fn operation_targets(&self, operation: &Mutation) -> Vec<HostHandle> {
        let mut targets = Vec::new();
        let add_parent = |targets: &mut Vec<HostHandle>, id: NodeId| {
            if let Some(node) = self.nodes.get(&id) {
                if let Some(parent) = node.parent.and_then(|parent| self.nodes.get(&parent)) {
                    push_target(targets, parent.handle);
                }
            }
        };
        match operation {
            Mutation::CreateRoot { handle }
            | Mutation::SetText { handle, .. }
            | Mutation::CallbackToken { handle, .. }
            | Mutation::SetProperty { handle, .. }
            | Mutation::RemoveProperty { handle, .. }
            | Mutation::SetStyle { handle, .. }
            | Mutation::RemoveStyle { handle, .. }
            | Mutation::InsertText { handle, .. }
            | Mutation::DeleteText { handle, .. }
            | Mutation::CreateView { handle, .. }
            | Mutation::CreateText { handle, .. }
            | Mutation::SetStyleClasses { handle, .. }
            | Mutation::SetStyleAuthoring { handle, .. }
            | Mutation::AttachPrograms { handle, .. }
            | Mutation::SetCustomPaint { handle, .. } => {
                push_target(&mut targets, *handle);
            }
            Mutation::Delete { handle } => {
                push_target(&mut targets, *handle);
                add_parent(&mut targets, handle.node());
            }
            Mutation::Append { parent, child } | Mutation::Remove { parent, child } => {
                push_target(&mut targets, *parent);
                push_target(&mut targets, *child);
                add_parent(&mut targets, parent.node());
                add_parent(&mut targets, child.node());
                if let Some(node) = self.nodes.get(&child.node()) {
                    if let Some(old_parent) = node.parent.and_then(|id| self.nodes.get(&id)) {
                        push_target(&mut targets, old_parent.handle);
                    }
                }
            }
            Mutation::InsertBefore { parent, child, before } => {
                push_target(&mut targets, *parent);
                push_target(&mut targets, *child);
                push_target(&mut targets, *before);
                add_parent(&mut targets, parent.node());
                add_parent(&mut targets, child.node());
                if let Some(node) = self.nodes.get(&child.node()) {
                    if let Some(old_parent) = node.parent.and_then(|id| self.nodes.get(&id)) {
                        push_target(&mut targets, old_parent.handle);
                    }
                }
            }
            Mutation::RegisterPrograms { .. } | Mutation::SetThemeScope { .. } => {
                for node in self.program_operation_nodes(operation) {
                    if let Some(retained) = self.nodes.get(&node) {
                        push_target(&mut targets, retained.handle);
                    }
                }
            }
            Mutation::SetStyleParameter { .. }
            | Mutation::SetStyleAuthoringTheme { .. }
            | Mutation::RetirePrograms { .. }
            | Mutation::RemoveThemeScope { .. }
            | Mutation::Commit { .. } => {}
        }
        targets
    }

    pub(super) fn collect_dirty(
        &self,
        target: HostHandle,
        flags: DirtyFlags,
        pending: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) {
        let Some(node) = self.nodes.get(&target.node()) else {
            return;
        };
        if node.handle != target {
            return;
        }
        let mut current = Some(target.node());
        let mut current_flags = flags;
        while let Some(id) = current {
            let Some(node) = self.nodes.get(&id) else {
                break;
            };
            let key = (node.handle.node(), node.handle.generation());
            pending
                .entry(key)
                .and_modify(|existing| *existing |= current_flags)
                .or_insert(current_flags);
            current_flags = current_flags.difference(DirtyFlags::TEXT);
            current = node.parent;
        }
    }

    pub(super) fn next_revision(&self) -> EngineResult<InvalidationRevision> {
        self.revision
            .checked_add(1)
            .ok_or_else(|| EngineError::invalid_state("invalidation revision exhausted"))
    }

    pub(super) fn set_text(&mut self, handle: HostHandle, text: &str) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.text.as_deref() == Some(text) {
            return Ok(false);
        }
        node.text = Some(text.to_owned());
        Ok(true)
    }

    pub(super) fn set_callback(
        &mut self,
        handle: HostHandle,
        callback: CallbackToken,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.callback == Some(callback) {
            return Ok(false);
        }
        node.callback = Some(callback);
        Ok(true)
    }

    pub(super) fn set_property(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.properties.get(name) == Some(value) {
            return Ok(false);
        }
        node.properties.insert(name.to_owned(), value.clone());
        Ok(true)
    }

    pub(super) fn remove_property(&mut self, handle: HostHandle, name: &str) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        Ok(node.properties.remove(name).is_some())
    }

    pub(super) fn set_style(
        &mut self,
        handle: HostHandle,
        name: &str,
        value: &PropertyValue,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        self.ensure_property_limit(name, value)?;
        if (name == "gradient" && !matches!(value, PropertyValue::Gradient(_)))
            || (name == "shadow" && !matches!(value, PropertyValue::Shadow(_)))
        {
            return Err(EngineError::invalid_input("rich styles require their typed paint value"));
        }

        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.authoring.is_some() {
            return Err(super::authoring::mixed_mode());
        }
        if node.inline_styles.get(name) == Some(value) {
            return Ok(false);
        }
        insert_style_value(&mut node.inline_styles, name, value, budget)?;
        rebuild_styles(node, budget)?;
        Ok(true)
    }

    pub(super) fn remove_style(
        &mut self,
        handle: HostHandle,
        name: &str,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(name)?;
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.authoring.is_some() {
            return Err(super::authoring::mixed_mode());
        }
        let removed = remove_style_value(&mut node.inline_styles, name, budget)?;
        if removed {
            rebuild_styles(node, budget)?;
        }
        Ok(removed)
    }

    pub(super) fn set_style_classes(
        &mut self,
        handle: HostHandle,
        source: &str,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(source)?;
        if self.nodes.get(&id).is_some_and(|node| node.authoring.is_some()) {
            return Err(super::authoring::mixed_mode());
        }
        if self.programs.has_programs(id) {
            // Official programs own this node's class styles; the legacy bridge keeps its own.
            return if source.is_empty() {
                Ok(false)
            } else {
                Err(EngineError::invalid_state(
                    "set-style-classes is not allowed on a node with attached programs",
                ))
            };
        }
        let context = self.style_context_for_node(id)?;
        let compiled_source =
            if source.is_empty() { String::new() } else { self.style_source_for_node(id, source)? };
        let selected = self.style_capture_selects(handle) && !compiled_source.is_empty();
        let variants =
            if selected { Some(self.style_token_variants(id, source, context)?) } else { None };
        let mut captured = None;
        let styles = if compiled_source.is_empty() {
            BTreeMap::new()
        } else {
            let compiler = self.style_compiler.as_mut().ok_or_else(|| {
                EngineError::invalid_state("canonical style catalog is unavailable")
            })?;
            if selected {
                let values = super::style_rich::compile_values_captured(
                    compiler,
                    &self.style_theme,
                    &compiled_source,
                    context,
                    budget,
                )?;
                captured = variants.map(|variants| super::style_capture::CapturedClass {
                    program: values.program,
                    assignments: values.assignments,
                    variants,
                });
                values.styles
            } else {
                super::style_rich::compile_values(
                    compiler,
                    &self.style_theme,
                    &compiled_source,
                    context,
                    budget,
                )?
            }
        };
        // Replace the capture before the equal-value early return below.
        if self.style_capture_selects(handle) {
            self.replace_style_capture(handle, captured);
        }
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let source_changed = node.class_source != source;
        if node.class_styles == styles && !source_changed {
            let bytes = if budget.is_some() {
                rich_map_bytes(&styles, RichStyleMeasure::Resident)?
            } else {
                0
            };
            drop(styles);
            release_rich(budget, bytes)?;
            return Ok(false);
        }
        let previous = if budget.is_some() {
            rich_map_bytes(&node.class_styles, RichStyleMeasure::Resident)?
        } else {
            0
        };
        node.class_source = String::from(source);
        node.class_styles = styles;
        release_rich(budget, previous)?;
        rebuild_styles(node, budget)?;
        Ok(true)
    }

    pub(super) fn set_custom_paint(
        &mut self,
        handle: HostHandle,
        value: Option<&ProtocolCustomPaintNodeValue>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let custom = value.map(|value| self.admit_custom_paint(value)).transpose()?;
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.custom_paint == custom {
            return Ok(false);
        }
        node.custom_paint = custom;
        Ok(true)
    }

    pub(super) fn set_style_parameter(
        &mut self,
        parameter: sytui_protocol::StyleParameterId,
        value: &sytui_protocol::StyleParameterValue,
    ) -> EngineResult<bool> {
        let program_id = crate::StyleProgramId::new(parameter.program()).ok_or_else(|| {
            EngineError::invalid_input("style parameter program identity is zero")
        })?;
        let program = self.style_programs.get_mut(&program_id).ok_or_else(|| {
            EngineError::invalid_state("style parameter program is not registered")
        })?;
        let invalidation =
            program.update_protocol_parameter(parameter, value).map_err(|error| {
                EngineError::invalid_input(format!("style parameter update rejected: {error}"))
            })?;
        Ok(!invalidation.parameters().is_empty())
    }

    pub(super) fn insert_text(
        &mut self,
        handle: HostHandle,
        offset: u32,
        text: &str,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        self.ensure_text_limit(text)?;
        let maximum = usize::try_from(self.limits.max_text_bytes()).unwrap_or(usize::MAX);
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let offset = usize::try_from(offset).unwrap_or(usize::MAX);
        if offset > current.len() || !current.is_char_boundary(offset) {
            return Err(EngineError::invalid_input(
                "text insertion offset is not a UTF-8 boundary",
            ));
        }
        if current.len().saturating_add(text.len()) > maximum {
            return Err(EngineError::invalid_input("retained text limit exceeded"));
        }
        current.insert_str(offset, text);
        Ok(true)
    }

    pub(super) fn delete_text(
        &mut self,
        handle: HostHandle,
        offset: u32,
        length: u32,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let node = self
            .node_mut(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        let current = node
            .text
            .as_mut()
            .ok_or_else(|| EngineError::invalid_state("text mutation requires a text value"))?;
        let start = usize::try_from(offset).unwrap_or(usize::MAX);
        let end = start.saturating_add(usize::try_from(length).unwrap_or(usize::MAX));
        if start >= end
            || end > current.len()
            || !current.is_char_boundary(start)
            || !current.is_char_boundary(end)
        {
            return Err(EngineError::invalid_input("text deletion range is not a UTF-8 boundary"));
        }
        current.replace_range(start..end, "");
        Ok(true)
    }
}

pub(super) fn push_target(targets: &mut Vec<HostHandle>, target: HostHandle) {
    if !targets.contains(&target) {
        targets.push(target);
    }
}

pub(super) fn dirty_flags(operation: &Mutation) -> DirtyFlags {
    const STRUCTURAL_IMPACT: DirtyFlags = DirtyFlags::STRUCTURAL
        .union(DirtyFlags::LAYOUT)
        .union(DirtyFlags::PAINT)
        .union(DirtyFlags::SEMANTICS)
        .union(DirtyFlags::HIT_TEST);
    const TEXT_IMPACT: DirtyFlags = DirtyFlags::TEXT
        .union(DirtyFlags::LAYOUT)
        .union(DirtyFlags::PAINT)
        .union(DirtyFlags::SEMANTICS)
        .union(DirtyFlags::HIT_TEST);
    const PROPERTY_IMPACT: DirtyFlags = DirtyFlags::LAYOUT
        .union(DirtyFlags::PAINT)
        .union(DirtyFlags::SEMANTICS)
        .union(DirtyFlags::HIT_TEST);
    const STYLE_IMPACT: DirtyFlags =
        DirtyFlags::LAYOUT.union(DirtyFlags::PAINT).union(DirtyFlags::HIT_TEST);
    const STYLE_TEXT_IMPACT: DirtyFlags =
        DirtyFlags::TEXT.union(DirtyFlags::LAYOUT).union(DirtyFlags::PAINT);
    match operation {
        Mutation::CreateRoot { .. }
        | Mutation::CreateView { .. }
        | Mutation::Append { .. }
        | Mutation::Remove { .. }
        | Mutation::Delete { .. }
        | Mutation::InsertBefore { .. } => STRUCTURAL_IMPACT,
        Mutation::CreateText { .. } => TEXT_IMPACT | DirtyFlags::STRUCTURAL,
        Mutation::SetText { .. } | Mutation::InsertText { .. } | Mutation::DeleteText { .. } => {
            TEXT_IMPACT
        }
        Mutation::CallbackToken { .. } => DirtyFlags::SEMANTICS | DirtyFlags::HIT_TEST,
        Mutation::SetProperty { name, .. } | Mutation::RemoveProperty { name, .. } => {
            property_dirty_flags(name.as_str(), PROPERTY_IMPACT, TEXT_IMPACT)
        }
        Mutation::SetStyle { name, .. } | Mutation::RemoveStyle { name, .. } => {
            property_dirty_flags(name.as_str(), STYLE_IMPACT, STYLE_TEXT_IMPACT)
        }
        Mutation::SetStyleParameter { .. }
        | Mutation::SetStyleClasses { .. }
        | Mutation::SetStyleAuthoring { .. }
        | Mutation::RegisterPrograms { .. }
        | Mutation::AttachPrograms { .. }
        | Mutation::SetThemeScope { .. } => STYLE_IMPACT,
        Mutation::SetCustomPaint { .. } => {
            DirtyFlags::PAINT.union(DirtyFlags::SEMANTICS).union(DirtyFlags::HIT_TEST)
        }
        Mutation::Commit { .. }
        | Mutation::SetStyleAuthoringTheme { .. }
        | Mutation::RetirePrograms { .. }
        | Mutation::RemoveThemeScope { .. } => DirtyFlags::NONE,
    }
}

pub(super) fn property_dirty_flags(
    name: &str,
    default: DirtyFlags,
    text_impact: DirtyFlags,
) -> DirtyFlags {
    if name == "text" || name.starts_with("text-") {
        return text_impact;
    }
    if name == "role" || name == "label" || name == "description" || name.starts_with("aria-") {
        return DirtyFlags::SEMANTICS | DirtyFlags::HIT_TEST;
    }
    default
}

pub(super) fn rebuild_styles(
    node: &mut RetainedNode,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<()> {
    if budget.is_none()
        || !node
            .styles
            .values()
            .chain(node.class_styles.values())
            .chain(node.inline_styles.values())
            .any(|value| matches!(value, PropertyValue::Gradient(_) | PropertyValue::Shadow(_)))
    {
        node.styles.clear();
        node.styles
            .extend(node.class_styles.iter().map(|(name, value)| (name.clone(), value.clone())));
        node.styles
            .extend(node.inline_styles.iter().map(|(name, value)| (name.clone(), value.clone())));
        return Ok(());
    }
    let previous = if budget.is_some() {
        rich_map_bytes(&node.styles, RichStyleMeasure::Resident)?
    } else {
        0
    };
    node.styles.clear();
    release_rich(budget, previous)?;
    for (name, value) in &node.class_styles {
        insert_style_value(&mut node.styles, name, value, budget)?;
    }
    for (name, value) in &node.inline_styles {
        insert_style_value(&mut node.styles, name, value, budget)?;
    }
    Ok(())
}
