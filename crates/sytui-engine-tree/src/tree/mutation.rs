//! Applying mutation batches to the retained tree and rebuilding the affected styles.

use super::rich_residency::insert_style_value;
#[cfg(feature = "unsent-mutations")]
use super::rich_residency::remove_style_value;
use super::rich_residency::rich_map_bytes;
use super::validation::protocol_error;
use super::{
    BTreeMap, CURRENT_PROTOCOL_REVISION, DirtyFlags, Engine, EngineError, EngineResult,
    EngineState, HostHandle, InvalidationRevision, LayoutScrollIntent, Mutation, MutationBatch,
    NodeGeneration, NodeId, NodeKind, PropertyValue, RetainedNode, StyleCacheContext,
    StyleCacheNodeIdentity, StyleCatalog, StyleLocalVariantContext, StyleProgram, StyleProgramId,
    StyleStates,
};
#[cfg(feature = "unsent-mutations")]
use super::{CallbackToken, ProtocolCustomPaintNodeValue};
use crate::RichStyleBudget;
use crate::layout_mapping::{PROPERTY_OFFSET_COLUMN, PROPERTY_OFFSET_ROW};
use crate::{RichStyleMeasure, release_rich};

mod operations;

impl Engine {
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

    /// Configure runtime evidence used by subsequent dynamic class mutations.
    ///
    /// Context-dependent class prefixes without an owning runtime boundary
    /// remain rejected or inactive.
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
        let states = StyleStates::from_evidence(evidence)?;
        self.update_rich_candidate(None, |candidate, _| {
            candidate.replace_style_state_evidence(&states)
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
        let states = StyleStates::from_evidence(evidence)?;
        self.update_rich_candidate(Some(budget), |candidate, _| {
            candidate.replace_style_state_evidence(&states)
        })
    }

    /// Replace evidence on this engine without the atomic candidate clone; see
    /// [`Self::apply_batch_in_place_with_rich_budget`] for the failure contract.
    ///
    /// # Errors
    /// Refuses evidence for more nodes than the tree may hold.
    pub fn set_style_state_evidence_in_place_with_rich_budget(
        &mut self,
        states: &StyleStates,
        _budget: &mut dyn RichStyleBudget,
    ) -> EngineResult<()> {
        // Evidence owns no rich style storage, so it needs no budget scope and none of the
        // whole-tree measures a scope takes.
        self.state.replace_style_state_evidence(states)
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
            .node_mut(id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .dirty
            .clear(flags);
        Ok(())
    }

    /// Clears selected dirty categories for every retained node.
    pub fn clear_dirty_all(&mut self, flags: DirtyFlags) {
        self.state.nodes.clear_dirty(flags);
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
        let mut batch_untouched = true;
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
            batch_untouched &= leaves_batch_valid(operation);
            self.style_context_changed |= structural;
            let targets = self.operation_targets(operation);
            self.invalidate_intrinsic_before(operation);
            self.forget_deleted_programs(operation);
            let scroll_intent = match operation {
                Mutation::SetProperty { handle, name, .. } => match name.as_str() {
                    PROPERTY_OFFSET_ROW => Some(crate::ScrollAxis::Rows),
                    PROPERTY_OFFSET_COLUMN => Some(crate::ScrollAxis::Columns),
                    _ => None,
                }
                .map(|axis| {
                    let (node, generation) = (handle.node().get(), handle.generation().get());
                    LayoutScrollIntent::new(node, generation, axis)
                }),
                _ => None,
            };
            let changed = self.apply_operation(operation, budget)?;
            if changed {
                self.note_changed_operation(operation);
                if structural {
                    self.log_topology(operation);
                }
            }
            if let Some(intent) = scroll_intent {
                self.pending_scroll_intents.insert(intent);
            }
            if changed || scroll_intent.is_some() {
                style_parameter_changed |= sets_style_parameter(operation);
                if changed && scroll_intent.is_none() {
                    self.invalidate_intrinsic_measurements(operation, &targets);
                }
                let mut flags = dirty_flags(operation);
                if scroll_intent.is_some() {
                    // Scrolling lays nothing out anew; the intent tells layout of it.
                    flags = flags.difference(DirtyFlags::LAYOUT);
                }
                for target in targets {
                    self.collect_dirty(target, flags, &mut pending_dirty);
                }
            }
        }

        let Some(transaction) = commit else {
            return Err(EngineError::invalid_input("mutation batch is missing commit"));
        };
        // One pass over the regions for the whole batch, however many nodes it took out.
        if !self.unhittable.is_empty() {
            self.hit_test.remove_nodes(&std::mem::take(&mut self.unhittable).into_iter().collect());
        }
        self.refresh_after_batch(pending_dirty, budget, style_parameter_changed)?;
        self.finish_style_capture(transaction);
        self.last_transaction = Some(transaction);
        if batch_untouched {
            return Ok(());
        }
        debug_assert!(self.validate_links().is_ok(), "{:?}", self.validate_links());
        self.validate_batch()
    }

    /// Drop caches an applied operation made stale.
    fn note_changed_operation(&mut self, operation: &Mutation) {
        match operation {
            Mutation::SetText { handle, .. } => {
                self.native_text_sources.forget(handle.node());
            }
            #[cfg(feature = "unsent-mutations")]
            Mutation::InsertText { handle, .. } | Mutation::DeleteText { handle, .. } => {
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
        if let Mutation::SetProperty { handle, name, .. } = operation
            && matches!(
                name.as_str(),
                crate::scroll_thumb::PROPERTY_SCROLL_ID
                    | crate::scroll_thumb::PROPERTY_SCROLL_THUMB_FOR
            )
        {
            self.scroll_links.insert(handle.node());
        }
    }

    /// Re-evaluate program, authored and class styles, then mark what changed dirty.
    fn refresh_after_batch(
        &mut self,
        mut pending_dirty: BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
        budget: &mut Option<&mut dyn RichStyleBudget>,
        style_parameter_changed: bool,
    ) -> EngineResult<()> {
        self.refresh_program_styles(&mut pending_dirty, budget, true)?;
        self.advance_program_motion(&mut pending_dirty, budget)?;
        #[cfg(feature = "unsent-mutations")]
        if self.authoring.changed
            || self.authoring.theme_changed
            || (self.authoring.theme.is_some()
                && (self.style_context_changed || self.style_state_changed))
        {
            self.refresh_style_authoring(&mut pending_dirty, budget)?;
        }
        if self.style_context_changed || self.style_state_changed {
            self.prune_style_state_evidence();
            #[cfg(feature = "unsent-mutations")]
            self.refresh_style_classes(&mut pending_dirty, budget)?;
            self.style_context_changed = false;
            self.style_state_changed = false;
        }
        if !pending_dirty.is_empty() || style_parameter_changed {
            self.mark_pending_dirty(pending_dirty)?;
        }
        Ok(())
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
        if self.style_programs.len() >= crate::MAX_STYLE_PROGRAMS {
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
        #[cfg(feature = "unsent-mutations")]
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
            | Mutation::Append { .. }
            | Mutation::Remove { .. }
            | Mutation::InsertBefore { .. }
            | Mutation::SetProperty { .. }
            | Mutation::RemoveProperty { .. }
            | Mutation::SetStyle { .. }
            | Mutation::RegisterPrograms { .. }
            | Mutation::AttachPrograms { .. }
            | Mutation::RetirePrograms { .. }
            | Mutation::SetThemeScope { .. }
            | Mutation::RemoveThemeScope { .. }
            | Mutation::Commit { .. } => {}
            #[cfg(feature = "unsent-mutations")]
            Mutation::DeleteText { .. }
            | Mutation::InsertText { .. }
            | Mutation::RemoveStyle { .. }
            | Mutation::SetStyleParameter { .. }
            | Mutation::SetStyleClasses { .. }
            | Mutation::SetStyleAuthoring { .. }
            | Mutation::SetStyleAuthoringTheme { .. }
            | Mutation::SetCustomPaint { .. }
            | Mutation::CallbackToken { .. } => {}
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
}

/// Whether `operation` updates a style program's parameter, which no node names.
fn sets_style_parameter(operation: &Mutation) -> bool {
    #[cfg(feature = "unsent-mutations")]
    return matches!(operation, Mutation::SetStyleParameter { .. });
    #[cfg(not(feature = "unsent-mutations"))]
    {
        let _ = operation;
        false
    }
}

/// Whether `operation` cannot break what `validate_batch` checks: cell-fallback markers, overlay
/// flags below them and media residency, which also depend on where nodes are in the tree.
fn leaves_batch_valid(operation: &Mutation) -> bool {
    match operation {
        Mutation::SetText { .. }
        | Mutation::RegisterPrograms { .. }
        | Mutation::AttachPrograms { .. }
        | Mutation::RetirePrograms { .. } => true,
        #[cfg(feature = "unsent-mutations")]
        Mutation::InsertText { .. }
        | Mutation::DeleteText { .. }
        | Mutation::CallbackToken { .. } => true,
        Mutation::SetProperty { name, value, .. } => {
            !matches!(value, PropertyValue::Bytes(_))
                && !matches!(name.as_str(), crate::rich_media::CELL_FALLBACK | "overlay")
        }
        Mutation::RemoveProperty { name, .. } => {
            !matches!(name.as_str(), crate::rich_media::CELL_FALLBACK | "overlay")
        }
        _ => false,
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
        Mutation::SetText { .. } => TEXT_IMPACT,
        #[cfg(feature = "unsent-mutations")]
        Mutation::InsertText { .. } | Mutation::DeleteText { .. } => TEXT_IMPACT,
        #[cfg(feature = "unsent-mutations")]
        Mutation::CallbackToken { .. } => DirtyFlags::SEMANTICS | DirtyFlags::HIT_TEST,
        Mutation::SetProperty { name, .. } | Mutation::RemoveProperty { name, .. } => {
            property_dirty_flags(name.as_str(), PROPERTY_IMPACT, TEXT_IMPACT)
        }
        Mutation::SetStyle { name, .. } => {
            property_dirty_flags(name.as_str(), STYLE_IMPACT, STYLE_TEXT_IMPACT)
        }
        #[cfg(feature = "unsent-mutations")]
        Mutation::RemoveStyle { name, .. } => {
            property_dirty_flags(name.as_str(), STYLE_IMPACT, STYLE_TEXT_IMPACT)
        }
        Mutation::RegisterPrograms { .. }
        | Mutation::AttachPrograms { .. }
        | Mutation::SetThemeScope { .. } => STYLE_IMPACT,
        #[cfg(feature = "unsent-mutations")]
        Mutation::SetStyleParameter { .. }
        | Mutation::SetStyleClasses { .. }
        | Mutation::SetStyleAuthoring { .. } => STYLE_IMPACT,
        #[cfg(feature = "unsent-mutations")]
        Mutation::SetCustomPaint { .. } => {
            DirtyFlags::PAINT.union(DirtyFlags::SEMANTICS).union(DirtyFlags::HIT_TEST)
        }
        Mutation::Commit { .. }
        | Mutation::RetirePrograms { .. }
        | Mutation::RemoveThemeScope { .. } => DirtyFlags::NONE,
        #[cfg(feature = "unsent-mutations")]
        Mutation::SetStyleAuthoringTheme { .. } => DirtyFlags::NONE,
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

/// The styles that decide which node a pointer hits, compared by value. `opacity` decides it too,
/// by being translucent or not: a translucent element is a stacking context.
const HIT_STYLES: [&str; 8] = [
    "disabled",
    "display",
    "isolation",
    "pointer-events",
    "pointerEvents",
    "position",
    "visibility",
    "z-index",
];

/// What a node's effective styles say about being hit.
pub(super) struct HitStyles {
    values: [Option<PropertyValue>; HIT_STYLES.len()],
    translucent: bool,
}

impl HitStyles {
    pub(super) fn of(styles: &BTreeMap<String, PropertyValue>) -> Self {
        Self {
            values: HIT_STYLES.map(|name| styles.get(name).cloned()),
            translucent: translucent(styles),
        }
    }

    pub(super) fn differ_from(&self, styles: &BTreeMap<String, PropertyValue>) -> bool {
        self.translucent != translucent(styles)
            || HIT_STYLES
                .iter()
                .zip(&self.values)
                .any(|(name, held)| styles.get(*name) != held.as_ref())
    }
}

fn translucent(styles: &BTreeMap<String, PropertyValue>) -> bool {
    matches!(
        styles.get("opacity"),
        Some(PropertyValue::Integer(value)) if *value != i64::from(u8::MAX)
    )
}

/// Rebuilds the effective styles and reports whether what a pointer hits changed. A node the batch
/// brings, which nothing has dirtied yet, was not hit before.
pub(super) fn rebuild_styles(
    node: &mut RetainedNode,
    budget: &mut Option<&mut dyn RichStyleBudget>,
) -> EngineResult<bool> {
    let before = HitStyles::of(&node.styles);
    merge_styles(node, budget)?;
    Ok(node.dirty.revision() > 0 && before.differ_from(&node.styles))
}

fn merge_styles(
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
