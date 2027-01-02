//! Compact native frame and render conversions for session completions.

use std::sync::Arc;

use sytui_engine::{CellRole, ScreenBuffer};

use crate::{
    BindingError, BindingResult, NativeAnsiSpan, NativeAppliedCommit, NativeEvent,
    NativeFrameSnapshot, NativeFrameSpan, NativeGeometryPacked, NativeGeometryWitness,
    NativeInteractionGeometry,
};

use super::types::{
    add_capacity, add_resident_bytes, add_string_capacity,
    native_interaction_geometry_resident_bytes,
};

fn arc_allocation_size<T>() -> BindingResult<usize> {
    let counters = size_of::<usize>().checked_mul(2).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    counters.checked_add(size_of::<T>()).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })
}

/// The frame of one commit: its header and the committed screen its span and cell tables are
/// built from when something reads them. The screen shares its storage with the engine that
/// committed it and is immutable, so a later commit never changes what an earlier frame reads.
#[derive(Debug, Clone)]
pub(crate) struct RetainedNativeFrame {
    header: NativeFrameSnapshot,
    screen: ScreenBuffer,
    #[cfg(test)]
    table_builds: Arc<std::sync::atomic::AtomicUsize>,
    /// A committed screen always converts, so tests force the failure a drain must survive.
    #[cfg(test)]
    pub(crate) fail_table_builds: Arc<std::sync::atomic::AtomicBool>,
}

impl RetainedNativeFrame {
    pub(crate) fn frame_hash(&self) -> &str {
        &self.header.frame_hash
    }

    /// The frame identity and cursor without its span and cell tables; the host reads the
    /// tables on demand through the retained frame.
    fn to_header(&self) -> NativeFrameSnapshot {
        self.header.clone()
    }

    fn to_native(&self) -> BindingResult<NativeFrameSnapshot> {
        #[cfg(test)]
        {
            self.table_builds.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if self.fail_table_builds.load(std::sync::atomic::Ordering::Relaxed) {
                return Err(BindingError::internal("native frame table build failed"));
            }
        }
        let (spans, cells) = NativeFrameSnapshot::tables(&self.screen)?;
        let covered = NativeFrameSnapshot::covered_spans(&self.screen)?;
        Ok(NativeFrameSnapshot { spans, cells, covered, ..self.header.clone() })
    }

    #[cfg(test)]
    pub(crate) fn table_builds(&self) -> usize {
        self.table_builds.load(std::sync::atomic::Ordering::Relaxed)
    }

    pub(crate) const fn contains_cell(&self, column: u32, row: u32) -> bool {
        column < self.header.columns && row < self.header.rows
    }

    /// Whether one cell shows selectable text, in any row of tall text; read from the screen
    /// without building the tables.
    pub(crate) fn selectable_at(&self, column: u32, row: u32) -> bool {
        let (Ok(row), Ok(column)) = (usize::try_from(row), usize::try_from(column)) else {
            return false;
        };
        self.screen
            .cell(self.screen.text_row(row, column), column)
            .is_some_and(|cell| cell.role() != CellRole::Empty && cell.selectable())
    }

    /// The span covering one cell, read from the screen without building the tables.
    pub(crate) fn caret_span_at(
        &self,
        column: u32,
        row: u32,
    ) -> BindingResult<Option<NativeFrameSpan>> {
        let (Ok(row), Ok(column)) = (usize::try_from(row), usize::try_from(column)) else {
            return Ok(None);
        };
        NativeFrameSnapshot::span_at(&self.screen, row, column)
    }
}

fn retained_native_frame_resident_bytes(frame: &RetainedNativeFrame) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &frame.header.frame_hash)?;
    add_string_capacity(&mut total, &frame.header.unicode_profile)?;
    if let Some(cursor) = frame.header.cursor.as_ref() {
        add_string_capacity(&mut total, &cursor.shape)?;
    }
    add_resident_bytes(&mut total, frame.screen.memory_bytes())?;
    Ok(total)
}

#[derive(Debug, Clone)]
pub(crate) struct CompactNativeAppliedCommit {
    pub(crate) transaction: String,
    pub(crate) session_generation: String,
    pub(crate) scene_revision: String,
    pub(crate) root_epoch: String,
    pub(crate) columns: u32,
    pub(crate) rows: u32,
    pub(crate) content_rows: u32,
    pub(crate) presented: bool,
    pub(crate) frame: String,
    pub(crate) geometry: Arc<NativeInteractionGeometry>,
    pub(crate) native_frame: RetainedNativeFrame,
    ansi_spans: Vec<NativeAnsiSpan>,
    motion_wake_delay_micros: Option<String>,
    settled_exits: Vec<String>,
    revealed: Vec<String>,
}

impl CompactNativeAppliedCommit {
    /// Whether a playing transition or animation asks for another frame after this one.
    pub(crate) const fn schedules_motion(&self) -> bool {
        self.motion_wake_delay_micros.is_some()
    }

    fn from_native(applied: NativeAppliedCommit, screen: ScreenBuffer) -> Self {
        let NativeAppliedCommit {
            transaction,
            session_generation,
            scene_revision,
            root_epoch,
            columns,
            rows,
            content_rows,
            presented,
            frame,
            geometry,
            native_frame,
            ansi_spans,
            motion_wake_delay_micros,
            settled_exits,
            revealed,
        } = applied;
        Self {
            transaction,
            session_generation,
            scene_revision,
            root_epoch,
            columns,
            rows,
            content_rows,
            presented,
            frame,
            geometry: Arc::new(geometry),
            native_frame: RetainedNativeFrame {
                header: native_frame,
                screen,
                #[cfg(test)]
                table_builds: Arc::default(),
                #[cfg(test)]
                fail_table_builds: Arc::default(),
            },
            ansi_spans,
            motion_wake_delay_micros,
            settled_exits,
            revealed,
        }
    }

    pub(crate) fn to_native(&self) -> BindingResult<NativeAppliedCommit> {
        Ok(self.to_native_with_geometry(
            self.geometry.as_ref().clone(),
            self.native_frame.to_native()?,
        ))
    }

    /// The full frame of this commit, for a host that received only its header.
    pub(crate) fn frame_snapshot(&self) -> BindingResult<NativeFrameSnapshot> {
        self.native_frame.to_native()
    }

    pub(crate) fn frame_hash(&self) -> &str {
        self.native_frame.frame_hash()
    }

    /// Converts with the geometry packed: only entries that differ from `baseline`, the geometry
    /// last delivered to the host, or all of them when `baseline` is absent or incompatible.
    fn to_native_delta(
        &self,
        baseline: Option<&Arc<NativeInteractionGeometry>>,
    ) -> BindingResult<NativeAppliedCommit> {
        let delta = match baseline.filter(|baseline| {
            baseline.witness.session_generation == self.geometry.witness.session_generation
                && baseline.witness.columns == self.geometry.witness.columns
                && baseline.witness.rows == self.geometry.witness.rows
        }) {
            Some(baseline) if Arc::ptr_eq(baseline, &self.geometry) => {
                Some(NativeGeometryPacked { delta: true, ..NativeGeometryPacked::default() })
            }
            Some(baseline) => self.geometry.packed_delta_from(baseline)?,
            None => None,
        };
        let packed = match delta {
            Some(delta) => delta,
            None => self.geometry.packed_snapshot()?,
        };
        Ok(self.to_native_with_geometry(
            NativeInteractionGeometry {
                packed: Some(packed),
                ..self.geometry.without_entries(self.geometry.witness.clone())
            },
            self.native_frame.to_header(),
        ))
    }

    /// The shared geometry may predate this commit, so the witness is always this commit's.
    fn to_native_with_geometry(
        &self,
        mut geometry: NativeInteractionGeometry,
        native_frame: NativeFrameSnapshot,
    ) -> NativeAppliedCommit {
        geometry.witness = NativeGeometryWitness {
            transaction: self.transaction.clone(),
            session_generation: self.session_generation.clone(),
            scene_revision: self.scene_revision.clone(),
            root_epoch: self.root_epoch.clone(),
            columns: self.columns,
            rows: self.rows,
        };
        NativeAppliedCommit {
            transaction: self.transaction.clone(),
            session_generation: self.session_generation.clone(),
            scene_revision: self.scene_revision.clone(),
            root_epoch: self.root_epoch.clone(),
            columns: self.columns,
            rows: self.rows,
            content_rows: self.content_rows,
            presented: self.presented,
            frame: self.frame.clone(),
            geometry,
            native_frame,
            ansi_spans: self.ansi_spans.clone(),
            motion_wake_delay_micros: self.motion_wake_delay_micros.clone(),
            settled_exits: self.settled_exits.clone(),
            revealed: self.revealed.clone(),
        }
    }
}

pub(crate) fn compact_native_applied_resident_bytes(
    applied: &CompactNativeAppliedCommit,
) -> BindingResult<usize> {
    let mut total = arc_allocation_size::<CompactNativeAppliedCommit>()?;
    for value in [
        &applied.transaction,
        &applied.session_generation,
        &applied.scene_revision,
        &applied.root_epoch,
        &applied.frame,
    ] {
        add_string_capacity(&mut total, value)?;
    }
    if let Some(wake) = &applied.motion_wake_delay_micros {
        add_string_capacity(&mut total, wake)?;
    }
    for nodes in [&applied.settled_exits, &applied.revealed] {
        add_capacity::<String>(&mut total, nodes.capacity())?;
        for node in nodes {
            add_string_capacity(&mut total, node)?;
        }
    }
    add_resident_bytes(&mut total, native_interaction_geometry_resident_bytes(&applied.geometry)?)?;
    add_capacity::<NativeAnsiSpan>(&mut total, applied.ansi_spans.capacity())?;
    add_resident_bytes(&mut total, retained_native_frame_resident_bytes(&applied.native_frame)?)?;
    Ok(total)
}

#[derive(Debug)]
pub(crate) struct CompactNativeEvent {
    kind: String,
    pub(crate) transaction: String,
    node_count: u32,
    pub(crate) applied: Option<Arc<CompactNativeAppliedCommit>>,
    style_diagnostics: Option<Vec<crate::NativeStyleDiagnostic>>,
    #[cfg(feature = "standalone")]
    pub(crate) ready_publication_micros: Option<u64>,
}

impl CompactNativeEvent {
    /// `screen` is the committed screen of the applied frame; an event without one applied
    /// nothing.
    pub(crate) fn from_native(
        event: NativeEvent,
        screen: Option<&ScreenBuffer>,
    ) -> BindingResult<Self> {
        let NativeEvent { kind, transaction, node_count, applied, style_diagnostics } = event;
        let applied = applied
            .map(|applied| {
                let screen = screen.ok_or_else(|| {
                    BindingError::internal("native applied commit has no committed screen")
                })?;
                Ok(Arc::new(CompactNativeAppliedCommit::from_native(applied, screen.clone())))
            })
            .transpose()?;
        Ok(Self {
            kind,
            transaction,
            node_count,
            applied,
            style_diagnostics,
            #[cfg(feature = "standalone")]
            ready_publication_micros: None,
        })
    }

    /// Replaces the geometry of this freshly converted event with a snapshot shared with an
    /// earlier commit.
    pub(crate) fn share_geometry(&mut self, geometry: Arc<NativeInteractionGeometry>) {
        if let Some(applied) = self.applied.as_mut().and_then(Arc::get_mut) {
            applied.geometry = geometry;
        }
    }

    pub(crate) fn to_native(&self) -> BindingResult<NativeEvent> {
        Ok(NativeEvent {
            kind: self.kind.clone(),
            transaction: self.transaction.clone(),
            node_count: self.node_count,
            applied: self.applied.as_ref().map(|applied| applied.to_native()).transpose()?,
            style_diagnostics: self.style_diagnostics.clone(),
        })
    }

    /// The full applied commit of this event. Building its frame tables is the only step of a
    /// drain that can fail, so a drain converts through this before it takes the event.
    pub(crate) fn applied_native(&self) -> BindingResult<Option<NativeAppliedCommit>> {
        self.applied.as_ref().map(|applied| applied.to_native()).transpose()
    }

    /// The applied commit for the host drain, advancing `baseline` to this event's geometry.
    pub(crate) fn applied_native_delta(
        &self,
        baseline: &mut Option<Arc<NativeInteractionGeometry>>,
    ) -> BindingResult<Option<NativeAppliedCommit>> {
        let applied = self
            .applied
            .as_ref()
            .map(|applied| applied.to_native_delta(baseline.as_ref()))
            .transpose()?;
        // A repeated key leaves the host without a baseline it can address, so the
        // next drain must be a full snapshot rather than a delta against it.
        if let (Some(source), Some(native)) = (self.applied.as_ref(), applied.as_ref()) {
            let patched = native.geometry.packed.as_ref().is_some_and(|packed| packed.delta);
            *baseline = (patched || source.geometry.is_delta_baseline())
                .then(|| Arc::clone(&source.geometry));
        }
        Ok(applied)
    }

    /// Completes a drain with the applied commit converted from this event beforehand.
    pub(crate) fn into_native_with(self, applied: Option<NativeAppliedCommit>) -> NativeEvent {
        NativeEvent {
            kind: self.kind,
            transaction: self.transaction,
            node_count: self.node_count,
            applied,
            style_diagnostics: self.style_diagnostics,
        }
    }
}

pub(crate) fn compact_native_event_resident_bytes(
    event: &CompactNativeEvent,
) -> BindingResult<usize> {
    let mut total = size_of::<CompactNativeEvent>();
    add_string_capacity(&mut total, &event.kind)?;
    add_string_capacity(&mut total, &event.transaction)?;
    for diagnostic in event.style_diagnostics.iter().flatten() {
        add_resident_bytes(&mut total, size_of::<crate::NativeStyleDiagnostic>())?;
        for text in [
            &diagnostic.handle,
            &diagnostic.candidate,
            &diagnostic.property,
            &diagnostic.value,
            &diagnostic.code,
            &diagnostic.reason,
            &diagnostic.remedy,
        ] {
            add_string_capacity(&mut total, text)?;
        }
    }
    if let Some(applied) = event.applied.as_ref() {
        add_resident_bytes(&mut total, compact_native_applied_resident_bytes(applied)?)?;
    }
    Ok(total)
}

#[cfg(test)]
mod receipt_tests;

#[cfg(test)]
mod resident_accounting_tests {
    use super::add_capacity;

    #[test]
    fn resident_capacity_multiplication_is_overflow_safe() {
        let mut total = 0;
        assert!(add_capacity::<u128>(&mut total, usize::MAX).is_err());
    }
}
