//! Opt-in retained producer capture for one selected node.
//!
//! At most one node is selected. While selected, every actual class lowering of
//! that node (mutation, context refresh, reparent refresh) compiles through the
//! inspection-enabled path, bypassing the program cache, and replaces the
//! retained class record. A separate merge record follows the node's retained
//! class/inline precedence and is refreshed whenever it changes. Nothing is
//! captured retroactively, and every query is a borrow: it never evaluates
//! styles.
//!
//! Inline-style final winners, unsupported contextual paths, and variant
//! families filtered before compilation are NOT represented by the class
//! record; it describes the class program's own winners only.

use sytui_protocol::{HostHandle, NodeId, TransactionId};

use super::validation::parse_local_data_prefix;
use super::{Engine, EngineError, EngineResult, EngineState};
use crate::{
    InvalidationRevision, ResolvedStyleInspection, StyleAssignmentInspection, StyleCacheContext,
    StyleInspectionError, StyleMergeInspection, StyleProgram, StyleProgramId,
    VariantInspectionSnapshot,
};
use crate::{StyleInspectionProjectionPlan, build_canonical_projection, plan_canonical_projection};

/// Selected node plus the records its latest lowerings produced.
#[derive(Clone, Debug)]
pub(crate) struct StyleCaptureState {
    target: HostHandle,
    class: Option<ClassRecord>,
    merge: Option<MergeRecord>,
}

/// One retained class-lowering capture.
#[derive(Clone, Debug)]
pub(crate) struct ClassRecord {
    program: StyleProgram,
    assignments: StyleAssignmentInspection,
    variants: VariantInspectionSnapshot,
    transaction: Option<TransactionId>,
    revision: InvalidationRevision,
}

/// Retained class/inline precedence evidence for the selected node.
#[derive(Clone, Debug)]
pub(crate) struct MergeRecord {
    evidence: StyleMergeInspection,
    transaction: TransactionId,
    revision: InvalidationRevision,
}

/// Everything one captured class lowering produced.
pub(super) struct CapturedClass {
    pub(super) program: StyleProgram,
    pub(super) assignments: StyleAssignmentInspection,
    pub(super) variants: VariantInspectionSnapshot,
}

impl StyleCaptureState {
    pub(crate) fn rich_style_bytes(&self, measure: crate::RichStyleMeasure) -> Option<usize> {
        self.class.as_ref().map_or(Some(0), |record| record.program.rich_style_bytes(measure))
    }
}

/// Borrowed view of the selected node's retained producer records.
#[derive(Clone, Copy, Debug)]
pub struct StyleClassCapture<'a> {
    target: HostHandle,
    class: Option<&'a ClassRecord>,
    merge: Option<&'a MergeRecord>,
}

impl<'a> StyleClassCapture<'a> {
    /// Return the generation-checked node this capture belongs to.
    #[must_use]
    pub const fn handle(&self) -> HostHandle {
        self.target
    }

    /// Return the class-lowering record, absent until the node's classes are
    /// lowered while selected (or after they were emptied).
    pub fn class(&self) -> Option<StyleClassProducer<'a>> {
        self.class.map(StyleClassProducer)
    }

    /// Return the retained class/inline precedence record.
    pub fn merge(&self) -> Option<StyleMergeProducer<'a>> {
        self.merge.map(StyleMergeProducer)
    }
}

/// Borrowed class-lowering record with its own producer identity.
#[derive(Clone, Copy, Debug)]
pub struct StyleClassProducer<'a>(&'a ClassRecord);

impl StyleClassProducer<'_> {
    /// Return the commit transaction that published this record.
    #[must_use]
    pub const fn transaction(&self) -> Option<TransactionId> {
        self.0.transaction
    }

    /// Return the engine invalidation revision after that commit.
    #[must_use]
    pub const fn revision(&self) -> InvalidationRevision {
        self.0.revision
    }

    /// Return the identity of the captured style program.
    #[must_use]
    pub const fn program(&self) -> StyleProgramId {
        self.0.program.id()
    }

    /// Return the actual lowering's assignment evidence: which retained keys
    /// were written, why, and by which canonical properties.
    #[must_use]
    pub const fn assignments(&self) -> &StyleAssignmentInspection {
        &self.0.assignments
    }

    /// Return which authored tokens survived the lowering's variant
    /// predicates. Token text is never copied.
    #[must_use]
    pub const fn variants(&self) -> &VariantInspectionSnapshot {
        &self.0.variants
    }

    #[cfg(test)]
    pub(crate) const fn captured_program(&self) -> &StyleProgram {
        &self.0.program
    }

    /// Plan the winner projection without allocating.
    ///
    /// # Errors
    ///
    /// Returns an error when the captured program cannot be projected or its
    /// footprint is not representable.
    pub fn projection_plan(&self) -> Result<StyleInspectionProjectionPlan, StyleInspectionError> {
        plan_canonical_projection(&self.0.program)
    }

    /// Build the winner projection under a plan admitted by the caller; the
    /// result never owns more heap than the plan.
    ///
    /// # Errors
    ///
    /// Returns a limit error when allocation fails or the plan is stale.
    pub fn build_projection(
        &self,
        plan: StyleInspectionProjectionPlan,
    ) -> Result<ResolvedStyleInspection, StyleInspectionError> {
        build_canonical_projection(&self.0.program, plan)
    }
}

/// Borrowed merge record with its own producer identity.
#[derive(Clone, Copy, Debug)]
pub struct StyleMergeProducer<'a>(&'a MergeRecord);

impl StyleMergeProducer<'_> {
    /// Return the commit transaction that last changed the merge.
    #[must_use]
    pub const fn transaction(&self) -> TransactionId {
        self.0.transaction
    }

    /// Return the engine invalidation revision after that commit.
    #[must_use]
    pub const fn revision(&self) -> InvalidationRevision {
        self.0.revision
    }

    /// Return the redacted class/inline precedence evidence.
    #[must_use]
    pub const fn inspection(&self) -> &StyleMergeInspection {
        &self.0.evidence
    }
}

impl Engine {
    /// Select one node for opt-in producer capture, or disable capture.
    ///
    /// Selecting does not capture retroactively: the class record appears at
    /// the node's next class lowering, even when the new class source equals
    /// the old one, and the merge record at the next committed batch. Changing
    /// or disabling the selection discards both, which also releases the class
    /// record's rich storage; callers that meter rich residency must select on
    /// a candidate clone (as the native worker does) so the ledger is
    /// re-measured from the candidate afterwards.
    ///
    /// # Errors
    ///
    /// Returns an error when the handle belongs to another session or names
    /// an absent, stale, or unregistered node.
    pub fn select_style_class_capture(&mut self, target: Option<HostHandle>) -> EngineResult<()> {
        self.state.select_style_capture(target)
    }

    /// Return the currently selected capture target.
    pub fn style_class_capture_target(&self) -> Option<HostHandle> {
        self.state.style_capture.as_ref().map(|capture| capture.target)
    }

    /// Borrow the selected node's current producer records without evaluating
    /// styles; `None` until at least one record exists.
    pub fn style_class_capture(&self) -> Option<StyleClassCapture<'_>> {
        let capture = self.state.style_capture.as_ref()?;
        if capture.class.is_none() && capture.merge.is_none() {
            return None;
        }
        Some(StyleClassCapture {
            target: capture.target,
            class: capture.class.as_ref(),
            merge: capture.merge.as_ref(),
        })
    }
}

impl EngineState {
    pub(super) fn select_style_capture(&mut self, target: Option<HostHandle>) -> EngineResult<()> {
        if self.style_capture.as_ref().map(|capture| capture.target) == target {
            return Ok(());
        }
        if let Some(handle) = target {
            self.require_handle(handle).map_err(|error| {
                EngineError::invalid_state(format!(
                    "style capture target is not a live node: {error}"
                ))
            })?;
        }
        self.style_capture =
            target.map(|target| StyleCaptureState { target, class: None, merge: None });
        Ok(())
    }

    pub(super) fn style_capture_selects(&self, handle: HostHandle) -> bool {
        self.style_capture.as_ref().is_some_and(|capture| capture.target == handle)
    }

    /// Replace the selected node's class record; `None` clears it (empty class
    /// list).
    pub(super) fn replace_style_capture(
        &mut self,
        handle: HostHandle,
        captured: Option<CapturedClass>,
    ) {
        if let Some(capture) =
            self.style_capture.as_mut().filter(|capture| capture.target == handle)
        {
            capture.class = captured.map(|captured| ClassRecord {
                program: captured.program,
                assignments: captured.assignments,
                variants: captured.variants,
                transaction: None,
                revision: 0,
            });
        }
    }

    /// Drop capture state for a node that no longer exists, stamp any class
    /// record this batch produced with the committing transaction, and refresh
    /// the merge evidence when the node's class/inline precedence changed.
    pub(super) fn finish_style_capture(&mut self, transaction: TransactionId) {
        let Some(capture) = self.style_capture.as_ref() else { return };
        let target = capture.target;
        let Some(node) = self
            .nodes
            .get(&target.node())
            .filter(|node| node.handle.generation() == target.generation())
        else {
            self.style_capture = None;
            return;
        };
        let evidence = StyleMergeInspection::from_maps(&node.class_styles, &node.inline_styles);
        let revision = self.revision;
        let Some(capture) = self.style_capture.as_mut() else { return };
        if let Some(record) = capture.class.as_mut().filter(|record| record.transaction.is_none()) {
            record.transaction = Some(transaction);
            record.revision = revision;
        }
        let changed = capture.merge.as_ref().is_none_or(|merge| merge.evidence != evidence);
        if changed {
            capture.merge = Some(MergeRecord { evidence, transaction, revision });
        }
    }

    /// Evaluate which authored tokens survive this lowering's own predicates.
    pub(super) fn style_token_variants(
        &self,
        node_id: NodeId,
        source: &str,
        context: StyleCacheContext,
    ) -> EngineResult<VariantInspectionSnapshot> {
        let classes = crate::tokenize_utility_list(source).map_err(|error| {
            EngineError::invalid_input(format!("style class compilation failed: {error}"))
        })?;
        let relationships =
            crate::compile_style_relationship_variants(&classes).map_err(|error| {
                EngineError::invalid_input(format!(
                    "style relationship compilation failed: {error}"
                ))
            })?;
        let catalog = self
            .style_compiler
            .as_ref()
            .map(crate::StyleDynamicClassCompiler::catalog)
            .ok_or_else(|| {
            EngineError::invalid_state("canonical style catalog is unavailable")
        })?;
        let mut active = Vec::with_capacity(classes.len());
        for (index, token) in classes.iter().enumerate() {
            let related = relationships.variants().get(index).is_some_and(|variant| {
                variant
                    .predicates()
                    .iter()
                    .all(|predicate| self.relationship_predicate_active(node_id, predicate))
            });
            let data = token
                .prefixes()
                .iter()
                .filter_map(parse_local_data_prefix)
                .all(|(key, value)| self.local_data_predicate_active(node_id, &key, &value));
            let environment = token
                .prefixes()
                .iter()
                .filter(|prefix| {
                    let name = prefix.unescaped();
                    !name.starts_with("group-")
                        && !name.starts_with("peer-")
                        && parse_local_data_prefix(prefix).is_none()
                })
                .all(|prefix| {
                    crate::activate_prefix(catalog, &prefix.unescaped(), context).unwrap_or(true)
                });
            active.push(related && data && environment);
        }
        Ok(crate::inspect_token_variants(&classes, &active))
    }
}
