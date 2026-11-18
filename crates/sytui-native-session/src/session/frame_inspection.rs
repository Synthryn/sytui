//! Opt-in, bounded, stale-safe publication of frame-producer observations.
//!
//! The host arms the session; the worker arms the candidate engine before each
//! pending batch. After the batch publishes, the engine's fixed-size record is
//! copied into one session record bound to that commit's publication witness.
//! The record owns no heap, is charged against the completed-event byte limit,
//! and yields to mandatory publication like the selected-node record.

use sytui_engine::FrameProducerInspection;

use super::inspection::{InspectionWitness, applied_witness};
use super::types::parse_binding_id;
use super::*;
use crate::{
    NativeFrameCompactObservation, NativeFrameEncoderObservation, NativeFrameInspectionQuery,
    NativeFrameInspectionRead, NativeFrameInspectionWitness, NativeFrameLayoutObservation,
    NativeFrameProducerInspection,
};

type Record = (InspectionWitness, FrameProducerInspection);

/// Arming flag, published record, and eviction bookkeeping for one session.
#[derive(Debug, Default)]
pub(crate) struct FrameInspectionState {
    enabled: bool,
    epoch: u64,
    record: Option<Record>,
    evicted_epoch: Option<u64>,
}

impl FrameInspectionState {
    pub(crate) const fn enabled(&self) -> bool {
        self.enabled
    }

    /// Resident bytes of the optional record: the record owns no heap.
    pub(crate) const fn resident_bytes(&self) -> usize {
        if self.record.is_some() { size_of::<Record>() } else { 0 }
    }

    /// Drop the optional record because mandatory publication needs its bytes.
    pub(crate) fn yield_to_mandatory(&mut self) {
        if self.record.take().is_some() {
            self.evicted_epoch = Some(self.epoch);
        }
    }

    pub(crate) fn dispose(&mut self) {
        self.enabled = false;
        self.record = None;
        self.evicted_epoch = None;
    }

    fn set_enabled(&mut self, enabled: bool) {
        if self.enabled == enabled {
            return;
        }
        self.enabled = enabled;
        self.epoch = self.epoch.wrapping_add(1);
        self.record = None;
        self.evicted_epoch = None;
    }
}

impl SessionState {
    /// Install the record for the commit that was just published, when armed
    /// and when the optional bytes fit beside mandatory publication.
    pub(crate) fn install_frame_inspection(
        &mut self,
        candidate: &Engine,
        witness: InspectionWitness,
    ) {
        self.frame_inspection.record = None;
        if !self.frame_inspection.enabled {
            return;
        }
        let Some(observation) = candidate.frame_inspection() else { return };
        // Host frames outrank the record, so it fits only beside them.
        let others = self
            .retained_diagnostic_bytes()
            .saturating_add(self.completed_event_bytes)
            .saturating_add(self.host_frame_resident_bytes());
        let fits = others
            .checked_add(size_of::<Record>())
            .is_some_and(|total| total <= self.maximum_completed_event_bytes);
        if fits {
            self.frame_inspection.record = Some((witness, observation));
        } else {
            self.frame_inspection.evicted_epoch = Some(self.frame_inspection.epoch);
        }
    }

    fn read_frame_inspection(
        &self,
        query: &NativeFrameInspectionQuery,
    ) -> NativeFrameInspectionRead {
        match self.frame_inspection_record(query) {
            Err(refusal) => NativeFrameInspectionRead {
                status: String::from("refused"),
                refusal: Some(String::from(refusal)),
                witness: None,
                frame: None,
            },
            Ok((witness, observation)) => NativeFrameInspectionRead {
                status: String::from("available"),
                refusal: None,
                witness: Some(NativeFrameInspectionWitness {
                    transaction: witness.transaction.to_string(),
                    session_generation: witness.session_generation.to_string(),
                    scene_revision: witness.scene_revision.to_string(),
                    root_epoch: witness.root_epoch.to_string(),
                }),
                frame: Some(frame_wire(observation)),
            },
        }
    }

    fn frame_inspection_record(
        &self,
        query: &NativeFrameInspectionQuery,
    ) -> Result<&Record, &'static str> {
        if self.disposed {
            return Err("closed");
        }
        if self.output_desynchronized || self.worker_failure.is_some() {
            return Err("output-unproven");
        }
        if !self.frame_inspection.enabled {
            return Err("disabled");
        }
        let Some(record) = self.frame_inspection.record.as_ref() else {
            return Err(
                if self.frame_inspection.evicted_epoch == Some(self.frame_inspection.epoch) {
                    "evicted"
                } else {
                    "unpublished"
                },
            );
        };
        let asked = (
            parse_binding_id(&query.transaction, "frame inspection transaction", false),
            parse_binding_id(
                &query.session_generation,
                "frame inspection session generation",
                true,
            ),
            parse_binding_id(&query.scene_revision, "frame inspection scene revision", true),
            parse_binding_id(&query.root_epoch, "frame inspection root epoch", true),
        );
        let (Ok(transaction), Ok(session_generation), Ok(scene_revision), Ok(root_epoch)) = asked
        else {
            return Err("stale-witness");
        };
        let asked =
            InspectionWitness { transaction, session_generation, scene_revision, root_epoch };
        let current = self.last_applied_commit.as_ref().map(applied_witness);
        if asked != record.0 || current != Some(record.0) {
            return Err("stale-witness");
        }
        Ok(record)
    }
}

fn count(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

fn frame_wire(observation: &FrameProducerInspection) -> NativeFrameProducerInspection {
    let layout = observation.layout;
    let compact = observation.compact;
    let encoder = observation.encoder;
    NativeFrameProducerInspection {
        engine_revision: observation.scene_revision.to_string(),
        columns: observation.columns,
        rows: observation.rows,
        layout: NativeFrameLayoutObservation {
            solves: count(layout.solves),
            no_op_solves: count(layout.no_op_solves),
            visited_nodes: count(layout.visited_nodes),
            solved_nodes: count(layout.solved_nodes),
            reused_nodes: count(layout.reused_nodes),
            mapped_nodes: count(layout.mapped_nodes),
            result_copy_nodes: count(layout.result_copy_nodes),
            placements: count(layout.placements),
        },
        compact: NativeFrameCompactObservation {
            cells: count(compact.cells),
            default_cells: count(compact.default_cells),
            compact_cells: count(compact.compact_cells),
            compact_foreground_cells: count(compact.compact_foreground_cells),
            compact_background_cells: count(compact.compact_background_cells),
            table_cells: count(compact.table_cells),
        },
        encoder: NativeFrameEncoderObservation {
            diff_operations: count(encoder.diff_operations),
            ansi_bytes: count(encoder.ansi_bytes),
            ansi_spans: count(encoder.ansi_spans),
            noop: encoder.noop,
        },
    }
}

impl NativeSession {
    /// Arm or disarm frame-producer observations.
    ///
    /// Arming is opt-in and not retroactive: it applies to commits admitted
    /// afterwards. Disarmed sessions read no clock and scan no frame.
    ///
    /// # Errors
    ///
    /// Returns `InvalidState` after disposal and `Internal` when the state
    /// lock is poisoned.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn enable_frame_inspection_handle(&self, enabled: bool) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        state.frame_inspection.set_enabled(enabled);
        Ok(())
    }

    /// Read the frame-producer record published for the exact commit named by
    /// the query.
    ///
    /// The read is a bounded, caller-owned copy; it queues no work. Stale,
    /// disabled, unpublished, evicted, closed, and output-unproven requests
    /// are explicit refusals, never errors.
    ///
    /// # Errors
    ///
    /// Returns `InvalidInput` for malformed identifiers and `Internal` when
    /// the state lock is poisoned.
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub fn read_frame_inspection_handle(
        &self,
        query: &NativeFrameInspectionQuery,
    ) -> BindingResult<NativeFrameInspectionRead> {
        parse_binding_id(&query.transaction, "frame inspection transaction", false)?;
        parse_binding_id(&query.session_generation, "frame inspection session generation", true)?;
        parse_binding_id(&query.scene_revision, "frame inspection scene revision", true)?;
        parse_binding_id(&query.root_epoch, "frame inspection root epoch", true)?;
        let state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
        Ok(state.read_frame_inspection(query))
    }
}
