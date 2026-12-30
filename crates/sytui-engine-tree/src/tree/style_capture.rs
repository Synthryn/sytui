//! Opt-in capture of one selected node's class lowering and class/inline precedence. Capture is
//! never retroactive and queries never evaluate styles. Inline winners and variant families
//! filtered before compilation are not in the class record.

use sytui_protocol::{HostHandle, TransactionId};

use super::{Engine, EngineError, EngineResult, EngineState};
use crate::{InvalidationRevision, StyleMergeInspection};

#[cfg(feature = "unsent-mutations")]
mod class;
#[cfg(feature = "unsent-mutations")]
pub(super) use class::CapturedClass;
#[cfg(feature = "unsent-mutations")]
use class::ClassRecord;
#[cfg(feature = "unsent-mutations")]
pub use class::StyleClassProducer;

#[derive(Clone, Debug)]
pub(crate) struct StyleCaptureState {
    target: HostHandle,
    #[cfg(feature = "unsent-mutations")]
    class: Option<ClassRecord>,
    merge: Option<MergeRecord>,
}

#[derive(Clone, Debug)]
pub(crate) struct MergeRecord {
    evidence: StyleMergeInspection,
    transaction: TransactionId,
    revision: InvalidationRevision,
}

/// Borrowed view of the selected node's retained producer records.
#[derive(Clone, Copy, Debug)]
pub struct StyleClassCapture<'a> {
    target: HostHandle,
    #[cfg(feature = "unsent-mutations")]
    class: Option<&'a ClassRecord>,
    merge: Option<&'a MergeRecord>,
}

impl<'a> StyleClassCapture<'a> {
    /// Return the generation-checked node this capture belongs to.
    #[must_use]
    pub const fn handle(&self) -> HostHandle {
        self.target
    }

    /// Return the retained class/inline precedence record.
    pub fn merge(&self) -> Option<StyleMergeProducer<'a>> {
        self.merge.map(StyleMergeProducer)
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
        let empty = capture.merge.is_none();
        #[cfg(feature = "unsent-mutations")]
        let empty = empty && capture.class.is_none();
        if empty {
            return None;
        }
        Some(StyleClassCapture {
            target: capture.target,
            #[cfg(feature = "unsent-mutations")]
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
        self.style_capture = target.map(|target| StyleCaptureState {
            target,
            #[cfg(feature = "unsent-mutations")]
            class: None,
            merge: None,
        });
        Ok(())
    }

    /// Drop capture for a deleted node, stamp this batch's class record and refresh the merge
    /// evidence.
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
        #[cfg(feature = "unsent-mutations")]
        capture.stamp_class(transaction, revision);
        let changed = capture.merge.as_ref().is_none_or(|merge| merge.evidence != evidence);
        if changed {
            capture.merge = Some(MergeRecord { evidence, transaction, revision });
        }
    }
}
