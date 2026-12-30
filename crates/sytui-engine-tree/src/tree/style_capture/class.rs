//! The class-lowering half of a capture: the selected node's compiled program, what its lowering
//! assigned and which authored tokens were active.

use sytui_protocol::{HostHandle, NodeId, TransactionId};

use super::super::validation::parse_local_data_prefix;
use super::super::{EngineError, EngineResult, EngineState};
use super::{StyleCaptureState, StyleClassCapture};
use crate::{
    InvalidationRevision, ResolvedStyleInspection, StyleAssignmentInspection, StyleCacheContext,
    StyleInspectionError, StyleProgram, StyleProgramId, VariantInspectionSnapshot,
};
use crate::{StyleInspectionProjectionPlan, build_canonical_projection, plan_canonical_projection};

#[derive(Clone, Debug)]
pub(crate) struct ClassRecord {
    program: StyleProgram,
    assignments: StyleAssignmentInspection,
    variants: VariantInspectionSnapshot,
    transaction: Option<TransactionId>,
    revision: InvalidationRevision,
}

pub(in super::super) struct CapturedClass {
    pub(in super::super) program: StyleProgram,
    pub(in super::super) assignments: StyleAssignmentInspection,
    pub(in super::super) variants: VariantInspectionSnapshot,
}

impl StyleCaptureState {
    pub(crate) fn rich_style_bytes(&self, measure: crate::RichStyleMeasure) -> Option<usize> {
        self.class.as_ref().map_or(Some(0), |record| record.program.rich_style_bytes(measure))
    }

    /// Stamp a record lowered by this batch with the commit that published it.
    pub(super) fn stamp_class(
        &mut self,
        transaction: TransactionId,
        revision: InvalidationRevision,
    ) {
        if let Some(record) = self.class.as_mut().filter(|record| record.transaction.is_none()) {
            record.transaction = Some(transaction);
            record.revision = revision;
        }
    }
}

impl<'a> StyleClassCapture<'a> {
    /// Return the class-lowering record, absent until the node's classes are
    /// lowered while selected (or after they were emptied).
    pub fn class(&self) -> Option<StyleClassProducer<'a>> {
        self.class.map(StyleClassProducer)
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

impl EngineState {
    pub(in super::super) fn style_capture_selects(&self, handle: HostHandle) -> bool {
        self.style_capture.as_ref().is_some_and(|capture| capture.target == handle)
    }

    pub(in super::super) fn replace_style_capture(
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

    pub(in super::super) fn style_token_variants(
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
