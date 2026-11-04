//! Opt-in retained producer capture for one selected node's class lowering.
//!
//! At most one node is selected. While selected, every actual class lowering of
//! that node (mutation, context refresh, reparent refresh) compiles through the
//! inspection-enabled path, bypassing the program cache, and replaces the
//! retained record. Nothing is captured retroactively, and the query is a
//! borrow: it never evaluates styles.
//!
//! Inline-style final winners, unsupported contextual paths, and variant
//! families filtered before compilation are NOT represented by this record;
//! it describes the class program's own winners only.

use sytui_protocol::{HostHandle, TransactionId};

use super::{Engine, EngineError, EngineResult, EngineState};
use crate::{InvalidationRevision, StyleProgram, StyleProgramId};

/// Selected node plus the record produced by its latest class lowering.
#[derive(Clone, Debug)]
pub(crate) struct StyleCaptureState {
    target: HostHandle,
    record: Option<StyleCaptureRecord>,
}

/// One retained class-lowering capture.
#[derive(Clone, Debug)]
pub(crate) struct StyleCaptureRecord {
    program: StyleProgram,
    assignments: crate::StyleAssignmentInspection,
    transaction: Option<TransactionId>,
    revision: InvalidationRevision,
}

impl StyleCaptureState {
    pub(crate) fn rich_style_bytes(
        &self,
        measure: crate::rich_style_budget::RichStyleMeasure,
    ) -> Option<usize> {
        self.record.as_ref().map_or(Some(0), |record| record.program.rich_style_bytes(measure))
    }
}

/// Borrowed view of the selected node's retained class-lowering capture.
#[derive(Clone, Copy, Debug)]
pub struct StyleClassCapture<'a> {
    target: HostHandle,
    record: &'a StyleCaptureRecord,
}

impl StyleClassCapture<'_> {
    /// Return the generation-checked node this capture belongs to.
    pub const fn handle(&self) -> HostHandle {
        self.target
    }

    /// Return the commit transaction that published this capture.
    pub const fn transaction(&self) -> Option<TransactionId> {
        self.record.transaction
    }

    /// Return the engine invalidation revision after that commit.
    pub const fn revision(&self) -> InvalidationRevision {
        self.record.revision
    }

    /// Return the identity of the captured style program.
    pub const fn program(&self) -> StyleProgramId {
        self.record.program.id()
    }

    /// Return the actual lowering's assignment evidence: which retained keys
    /// were written, why, and by which canonical properties.
    pub const fn assignments(&self) -> &crate::StyleAssignmentInspection {
        &self.record.assignments
    }

    #[cfg_attr(not(test), expect(dead_code, reason = "consumed by the bounded projection query"))]
    pub(crate) const fn captured_program(&self) -> &StyleProgram {
        &self.record.program
    }
}

impl Engine {
    /// Select one node for opt-in class-lowering capture, or disable capture.
    ///
    /// Selecting does not capture retroactively: the record appears at the
    /// node's next class lowering, even when the new class source equals the
    /// old one. Changing or disabling the selection discards the record, which
    /// also releases its rich storage; callers that meter rich residency must
    /// select on a candidate clone (as the native worker does) so the ledger is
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

    /// Borrow the selected node's current capture without evaluating styles.
    pub fn style_class_capture(&self) -> Option<StyleClassCapture<'_>> {
        let capture = self.state.style_capture.as_ref()?;
        Some(StyleClassCapture { target: capture.target, record: capture.record.as_ref()? })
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
        self.style_capture = target.map(|target| StyleCaptureState { target, record: None });
        Ok(())
    }

    pub(super) fn style_capture_selects(&self, handle: HostHandle) -> bool {
        self.style_capture.as_ref().is_some_and(|capture| capture.target == handle)
    }

    /// Replace the selected node's record; `None` clears it (empty class list).
    pub(super) fn replace_style_capture(
        &mut self,
        handle: HostHandle,
        captured: Option<(StyleProgram, crate::StyleAssignmentInspection)>,
    ) {
        if let Some(capture) =
            self.style_capture.as_mut().filter(|capture| capture.target == handle)
        {
            capture.record = captured.map(|(program, assignments)| StyleCaptureRecord {
                program,
                assignments,
                transaction: None,
                revision: 0,
            });
        }
    }

    /// Drop capture state for a node that no longer exists, then stamp any
    /// record this batch produced with the committing transaction.
    pub(super) fn finish_style_capture(&mut self, transaction: TransactionId) {
        let Some(capture) = self.style_capture.as_ref() else { return };
        let target = capture.target;
        let live = self
            .nodes
            .get(&target.node())
            .is_some_and(|node| node.handle.generation() == target.generation());
        if !live {
            self.style_capture = None;
            return;
        }
        let revision = self.revision;
        if let Some(record) =
            self.style_capture.as_mut().and_then(|capture| capture.record.as_mut())
        {
            if record.transaction.is_none() {
                record.transaction = Some(transaction);
                record.revision = revision;
            }
        }
    }
}
