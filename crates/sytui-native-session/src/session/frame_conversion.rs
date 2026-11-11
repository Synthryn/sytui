//! Compact native frame and render conversions for session completions.

use std::collections::BTreeMap;
use std::mem::size_of;
use std::sync::Arc;

use crate::{
    BindingError, BindingResult, NativeAnsiSpan, NativeAppliedCommit, NativeEvent, NativeFrameCell,
    NativeFrameSnapshot, NativeFrameSpan, NativeGeometryWitness, NativeInteractionGeometry,
};

use super::types::{
    add_capacity, add_resident_bytes, add_string_capacity,
    native_interaction_geometry_resident_bytes,
};

#[derive(Debug, Clone, Copy)]
enum CompactFrameCellKind {
    Empty,
    Head,
    Continuation,
}

impl CompactFrameCellKind {
    fn parse(value: &str) -> BindingResult<Self> {
        match value {
            "empty" => Ok(Self::Empty),
            "head" => Ok(Self::Head),
            "continuation" => Ok(Self::Continuation),
            _ => Err(BindingError::internal("native frame cell kind was not recognized")),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::Head => "head",
            Self::Continuation => "continuation",
        }
    }
}

#[derive(Debug, Clone)]
struct CompactFrameCell {
    kind: CompactFrameCellKind,
    span_id: Option<u32>,
    head_offset: Option<u32>,
    style_id: u32,
    selectable: bool,
    selected: bool,
    renderer_selected: bool,
}

#[derive(Debug, Clone)]
struct CompactFrameCells {
    cells: Vec<CompactFrameCell>,
    span_ids: Vec<String>,
    style_ids: Vec<String>,
}

impl CompactFrameCells {
    fn from_native(cells: Vec<NativeFrameCell>) -> BindingResult<Self> {
        let mut compact_cells = Vec::with_capacity(cells.len());
        let mut span_ids = Vec::new();
        let mut span_indexes = BTreeMap::new();
        let mut style_ids = Vec::new();
        let mut style_indexes = BTreeMap::new();
        for cell in cells {
            let NativeFrameCell {
                kind,
                span_id,
                head_offset,
                style_id,
                selectable,
                selected,
                renderer_selected,
            } = cell;
            let span_id = span_id
                .map(|value| compact_frame_string_index(value, &mut span_ids, &mut span_indexes))
                .transpose()?;
            let style_id =
                compact_frame_string_index(style_id, &mut style_ids, &mut style_indexes)?;
            compact_cells.push(CompactFrameCell {
                kind: CompactFrameCellKind::parse(&kind)?,
                span_id,
                head_offset,
                style_id,
                selectable,
                selected,
                renderer_selected,
            });
        }
        Ok(Self { cells: compact_cells, span_ids, style_ids })
    }

    fn to_native(&self) -> BindingResult<Vec<NativeFrameCell>> {
        self.cells
            .iter()
            .map(|cell| {
                let style_id = self
                    .style_ids
                    .get(usize::try_from(cell.style_id).map_err(|_| {
                        BindingError::internal("native compact frame style identifier overflowed")
                    })?)
                    .ok_or_else(|| {
                        BindingError::internal("native compact frame style identifier was missing")
                    })?
                    .clone();
                let span_id = cell
                    .span_id
                    .map(|span_id| {
                        self.span_ids
                            .get(usize::try_from(span_id).map_err(|_| {
                                BindingError::internal(
                                    "native compact frame span identifier overflowed",
                                )
                            })?)
                            .ok_or_else(|| {
                                BindingError::internal(
                                    "native compact frame span identifier was missing",
                                )
                            })
                            .cloned()
                    })
                    .transpose()?;
                Ok(NativeFrameCell {
                    kind: cell.kind.as_str().to_owned(),
                    span_id,
                    head_offset: cell.head_offset,
                    style_id,
                    selectable: cell.selectable,
                    selected: cell.selected,
                    renderer_selected: cell.renderer_selected,
                })
            })
            .collect()
    }
}

fn compact_frame_string_index(
    value: String,
    values: &mut Vec<String>,
    indexes: &mut BTreeMap<String, u32>,
) -> BindingResult<u32> {
    if let Some(index) = indexes.get(value.as_str()) {
        return Ok(*index);
    }
    let index = u32::try_from(values.len()).map_err(|_| {
        BindingError::internal("native compact frame string table exceeded Node-API range")
    })?;
    indexes.insert(value.clone(), index);
    values.push(value);
    Ok(index)
}

#[derive(Debug, Clone)]
struct CompactFrameSpan {
    id: u32,
    row: u32,
    column: u32,
    width: u32,
    text_start: u32,
    text_end: u32,
    style_id: u32,
    source_start: Option<u32>,
    source_end: Option<u32>,
    source_node: Option<u32>,
    selectable: bool,
    selected: bool,
    renderer_selected: bool,
}

pub(crate) struct NativeFrameCaretSpan<'a> {
    pub(crate) source_start: Option<u32>,
    pub(crate) source_end: Option<u32>,
    pub(crate) source_node: Option<&'a str>,
    pub(crate) local_cell: u32,
    pub(crate) width: u32,
}

fn compact_frame_string_value(values: &[String], index: u32, label: &str) -> BindingResult<String> {
    values
        .get(usize::try_from(index).map_err(|_| {
            BindingError::internal(format!("native compact frame {label} identifier overflowed"))
        })?)
        .cloned()
        .ok_or_else(|| BindingError::internal(format!("native compact frame {label} was missing")))
}

fn arc_allocation_size<T>() -> BindingResult<usize> {
    let counters = size_of::<usize>().checked_mul(2).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })?;
    counters.checked_add(size_of::<T>()).ok_or_else(|| {
        BindingError::internal("native completed event resident-byte accounting overflowed")
    })
}

fn compact_frame_cells_resident_bytes(cells: &Arc<CompactFrameCells>) -> BindingResult<usize> {
    let cells = cells.as_ref();
    let mut total = arc_allocation_size::<CompactFrameCells>()?;
    add_capacity::<CompactFrameCell>(&mut total, cells.cells.capacity())?;
    add_capacity::<String>(&mut total, cells.span_ids.capacity())?;
    add_capacity::<String>(&mut total, cells.style_ids.capacity())?;
    for value in cells.span_ids.iter().chain(cells.style_ids.iter()) {
        add_string_capacity(&mut total, value)?;
    }
    Ok(total)
}

#[derive(Debug, Clone)]
pub(crate) struct CompactNativeFrame {
    pub(crate) frame_hash: String,
    unicode_profile: String,
    columns: u32,
    rows: u32,
    spans: Vec<CompactFrameSpan>,
    span_texts: String,
    style_ids: Vec<String>,
    source_nodes: Vec<String>,
    cells: Arc<CompactFrameCells>,
    cursor: Option<crate::NativeFrameCursor>,
}

impl CompactNativeFrame {
    fn from_native(frame: NativeFrameSnapshot) -> BindingResult<Self> {
        let NativeFrameSnapshot {
            frame_hash,
            unicode_profile,
            columns,
            rows,
            spans,
            cells,
            cursor,
        } = frame;
        let mut compact_spans = Vec::with_capacity(spans.len());
        let mut span_texts = String::new();
        let mut style_ids = Vec::new();
        let mut style_indexes = BTreeMap::new();
        let mut source_nodes = Vec::new();
        let mut source_node_indexes = BTreeMap::new();
        for span in spans {
            let NativeFrameSpan {
                id,
                row,
                column,
                width,
                text,
                style_id,
                source_start,
                source_end,
                source_node,
                selectable,
                selected,
                renderer_selected,
            } = span;
            let id = id.parse::<u32>().map_err(|_| {
                BindingError::internal("native frame span identifier was not numeric")
            })?;
            let text_start = u32::try_from(span_texts.len()).map_err(|_| {
                BindingError::internal("native compact frame text exceeded Node-API range")
            })?;
            span_texts.push_str(&text);
            let text_end = u32::try_from(span_texts.len()).map_err(|_| {
                BindingError::internal("native compact frame text exceeded Node-API range")
            })?;
            let style_id =
                compact_frame_string_index(style_id, &mut style_ids, &mut style_indexes)?;
            let source_node = source_node
                .map(|value| {
                    compact_frame_string_index(value, &mut source_nodes, &mut source_node_indexes)
                })
                .transpose()?;
            compact_spans.push(CompactFrameSpan {
                id,
                row,
                column,
                width,
                text_start,
                text_end,
                style_id,
                source_start,
                source_end,
                source_node,
                selectable,
                selected,
                renderer_selected,
            });
        }
        Ok(Self {
            frame_hash,
            unicode_profile,
            columns,
            rows,
            spans: compact_spans,
            span_texts,
            style_ids,
            source_nodes,
            cells: Arc::new(CompactFrameCells::from_native(cells)?),
            cursor,
        })
    }

    /// The frame identity and cursor without its span and cell tables; the host reads the
    /// tables on demand through the retained frame (see `NativeFrameSnapshot::is_header_only`).
    fn to_header(&self) -> NativeFrameSnapshot {
        NativeFrameSnapshot {
            frame_hash: self.frame_hash.clone(),
            unicode_profile: self.unicode_profile.clone(),
            columns: self.columns,
            rows: self.rows,
            spans: Vec::new(),
            cells: Vec::new(),
            cursor: self.cursor.clone(),
        }
    }

    fn to_native(&self) -> BindingResult<NativeFrameSnapshot> {
        Ok(NativeFrameSnapshot {
            frame_hash: self.frame_hash.clone(),
            unicode_profile: self.unicode_profile.clone(),
            columns: self.columns,
            rows: self.rows,
            spans: self
                .spans
                .iter()
                .map(|span| {
                    Ok(NativeFrameSpan {
                        id: span.id.to_string(),
                        row: span.row,
                        column: span.column,
                        width: span.width,
                        text: self
                            .span_texts
                            .get(
                                usize::try_from(span.text_start).map_err(|_| {
                                    BindingError::internal(
                                        "native compact frame text start overflowed",
                                    )
                                })?
                                    ..usize::try_from(span.text_end).map_err(|_| {
                                        BindingError::internal(
                                            "native compact frame text end overflowed",
                                        )
                                    })?,
                            )
                            .ok_or_else(|| {
                                BindingError::internal(
                                    "native compact frame text range was missing",
                                )
                            })?
                            .to_owned(),
                        style_id: compact_frame_string_value(
                            &self.style_ids,
                            span.style_id,
                            "style",
                        )?,
                        source_start: span.source_start,
                        source_end: span.source_end,
                        source_node: span
                            .source_node
                            .map(|index| {
                                compact_frame_string_value(&self.source_nodes, index, "source node")
                            })
                            .transpose()?,
                        selectable: span.selectable,
                        selected: span.selected,
                        renderer_selected: span.renderer_selected,
                    })
                })
                .collect::<BindingResult<Vec<_>>>()?,
            cells: self.cells.to_native()?,
            cursor: self.cursor.clone(),
        })
    }

    pub(crate) const fn contains_cell(&self, column: u32, row: u32) -> bool {
        column < self.columns && row < self.rows
    }

    pub(crate) fn caret_span_at(
        &self,
        column: u32,
        row: u32,
    ) -> BindingResult<Option<NativeFrameCaretSpan<'_>>> {
        if !self.contains_cell(column, row) {
            return Ok(None);
        }
        // Spans retain row-major order, so seek within one row without scanning the frame.
        let row_start = self.spans.partition_point(|span| span.row < row);
        let row_spans = &self.spans[row_start..];
        let row_end = row_spans.partition_point(|span| span.row == row);
        let row_spans = &row_spans[..row_end];
        let span_index = row_spans.partition_point(|span| span.column <= column);
        let Some(span) = span_index.checked_sub(1).and_then(|index| row_spans.get(index)) else {
            return Ok(None);
        };
        let span_end = span.column.checked_add(span.width).ok_or_else(|| {
            BindingError::internal("native compact frame span columns overflowed")
        })?;
        if column >= span_end {
            return Ok(None);
        }
        let source_node = span
            .source_node
            .map(|index| {
                self.source_nodes
                    .get(usize::try_from(index).map_err(|_| {
                        BindingError::internal("native compact frame source node overflowed")
                    })?)
                    .map(String::as_str)
                    .ok_or_else(|| {
                        BindingError::internal("native compact frame source node was missing")
                    })
            })
            .transpose()?;
        Ok(Some(NativeFrameCaretSpan {
            source_start: span.source_start,
            source_end: span.source_end,
            source_node,
            local_cell: column - span.column,
            width: span.width,
        }))
    }
}

fn compact_native_frame_resident_bytes(frame: &CompactNativeFrame) -> BindingResult<usize> {
    let mut total = 0;
    add_string_capacity(&mut total, &frame.frame_hash)?;
    add_string_capacity(&mut total, &frame.unicode_profile)?;
    add_capacity::<CompactFrameSpan>(&mut total, frame.spans.capacity())?;
    add_resident_bytes(&mut total, frame.span_texts.capacity())?;
    for values in [&frame.style_ids, &frame.source_nodes] {
        add_capacity::<String>(&mut total, values.capacity())?;
        for value in values.iter() {
            add_string_capacity(&mut total, value)?;
        }
    }
    if let Some(cursor) = frame.cursor.as_ref() {
        add_string_capacity(&mut total, &cursor.shape)?;
    }
    add_resident_bytes(&mut total, compact_frame_cells_resident_bytes(&frame.cells)?)?;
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
    pub(crate) frame: String,
    pub(crate) geometry: Arc<NativeInteractionGeometry>,
    pub(crate) native_frame: CompactNativeFrame,
    ansi_spans: Vec<NativeAnsiSpan>,
    motion_wake_delay_micros: Option<String>,
}

impl CompactNativeAppliedCommit {
    fn from_native(applied: NativeAppliedCommit) -> BindingResult<Self> {
        let NativeAppliedCommit {
            transaction,
            session_generation,
            scene_revision,
            root_epoch,
            columns,
            rows,
            frame,
            geometry,
            native_frame,
            ansi_spans,
            motion_wake_delay_micros,
        } = applied;
        Ok(Self {
            transaction,
            session_generation,
            scene_revision,
            root_epoch,
            columns,
            rows,
            frame,
            geometry: Arc::new(geometry),
            native_frame: CompactNativeFrame::from_native(native_frame)?,
            ansi_spans,
            motion_wake_delay_micros,
        })
    }

    pub(crate) fn to_native(&self) -> BindingResult<NativeAppliedCommit> {
        self.to_native_with_geometry(self.geometry.as_ref().clone(), self.native_frame.to_native()?)
    }

    /// The full frame of this commit, for a host that received only its header.
    pub(crate) fn frame_snapshot(&self) -> BindingResult<NativeFrameSnapshot> {
        self.native_frame.to_native()
    }

    pub(crate) fn frame_hash(&self) -> &str {
        &self.native_frame.frame_hash
    }

    /// Converts with only the geometry entries that differ from `baseline`, the
    /// geometry last delivered to the host. A baseline from another session,
    /// (the root epoch advances with every commit), or an absent one, yields a full snapshot.
    /// The same shared snapshot as the baseline differs in nothing.
    fn to_native_delta(
        &self,
        baseline: Option<&Arc<NativeInteractionGeometry>>,
    ) -> BindingResult<NativeAppliedCommit> {
        let delta = baseline
            .filter(|baseline| {
                baseline.witness.session_generation == self.geometry.witness.session_generation
                    && baseline.witness.columns == self.geometry.witness.columns
                    && baseline.witness.rows == self.geometry.witness.rows
            })
            .and_then(|baseline| {
                if Arc::ptr_eq(baseline, &self.geometry) {
                    Some(NativeInteractionGeometry {
                        delta: true,
                        ..self.geometry.without_entries(self.geometry.witness.clone())
                    })
                } else {
                    self.geometry.delta_from(baseline)
                }
            });
        // The host drain carries the frame header only; the tables are read on demand.
        self.to_native_with_geometry(
            delta.unwrap_or_else(|| self.geometry.as_ref().clone()),
            self.native_frame.to_header(),
        )
    }

    /// The shared geometry may predate this commit, so the witness is always this commit's.
    fn to_native_with_geometry(
        &self,
        mut geometry: NativeInteractionGeometry,
        native_frame: NativeFrameSnapshot,
    ) -> BindingResult<NativeAppliedCommit> {
        geometry.witness = NativeGeometryWitness {
            transaction: self.transaction.clone(),
            session_generation: self.session_generation.clone(),
            scene_revision: self.scene_revision.clone(),
            root_epoch: self.root_epoch.clone(),
            columns: self.columns,
            rows: self.rows,
        };
        Ok(NativeAppliedCommit {
            transaction: self.transaction.clone(),
            session_generation: self.session_generation.clone(),
            scene_revision: self.scene_revision.clone(),
            root_epoch: self.root_epoch.clone(),
            columns: self.columns,
            rows: self.rows,
            frame: self.frame.clone(),
            geometry,
            native_frame,
            ansi_spans: self.ansi_spans.clone(),
            motion_wake_delay_micros: self.motion_wake_delay_micros.clone(),
        })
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
    add_resident_bytes(&mut total, native_interaction_geometry_resident_bytes(&applied.geometry)?)?;
    add_capacity::<NativeAnsiSpan>(&mut total, applied.ansi_spans.capacity())?;
    add_resident_bytes(&mut total, compact_native_frame_resident_bytes(&applied.native_frame)?)?;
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
    pub(crate) fn from_native(event: NativeEvent) -> BindingResult<Self> {
        let NativeEvent { kind, transaction, node_count, applied, style_diagnostics } = event;
        let applied =
            applied.map(CompactNativeAppliedCommit::from_native).transpose()?.map(Arc::new);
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

    pub(crate) fn into_native(self) -> BindingResult<NativeEvent> {
        Ok(NativeEvent {
            kind: self.kind,
            transaction: self.transaction,
            node_count: self.node_count,
            applied: self.applied.as_ref().map(|applied| applied.to_native()).transpose()?,
            style_diagnostics: self.style_diagnostics,
        })
    }

    /// Converts for the host drain, advancing `baseline` to this event's geometry.
    pub(crate) fn into_native_delta(
        self,
        baseline: &mut Option<Arc<NativeInteractionGeometry>>,
    ) -> BindingResult<NativeEvent> {
        let applied = self
            .applied
            .as_ref()
            .map(|applied| applied.to_native_delta(baseline.as_ref()))
            .transpose()?;
        // A repeated key leaves the host without a baseline it can address, so the
        // next drain must be a full snapshot rather than a delta against it.
        if let (Some(source), Some(native)) = (self.applied.as_ref(), applied.as_ref()) {
            *baseline = (native.geometry.delta || native.geometry.is_delta_baseline())
                .then(|| Arc::clone(&source.geometry));
        }
        Ok(NativeEvent {
            kind: self.kind,
            transaction: self.transaction,
            node_count: self.node_count,
            applied,
            style_diagnostics: self.style_diagnostics,
        })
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
mod resident_accounting_tests {
    use std::sync::Arc;

    use super::{
        CompactFrameCell, CompactFrameCells, CompactNativeFrame, NativeFrameCell,
        NativeFrameSnapshot, NativeFrameSpan, add_capacity, arc_allocation_size,
        compact_frame_cells_resident_bytes,
    };
    use crate::NativeFrameCursor;

    fn cell(kind: &str, span_id: Option<&str>, style_id: &str) -> NativeFrameCell {
        NativeFrameCell {
            kind: kind.to_owned(),
            span_id: span_id.map(str::to_owned),
            head_offset: None,
            style_id: style_id.to_owned(),
            selectable: true,
            selected: false,
            renderer_selected: false,
        }
    }

    #[test]
    fn compact_cells_round_trip_without_public_drift() {
        let expected = vec![
            cell("empty", None, "0"),
            cell("head", Some("0"), "1"),
            NativeFrameCell { head_offset: Some(1), ..cell("continuation", Some("0"), "1") },
        ];
        let compact = CompactFrameCells::from_native(expected.clone()).expect("compact cells");
        let rebuilt = compact.to_native().expect("native cells");

        assert_eq!(rebuilt.len(), expected.len());
        for (actual, expected) in rebuilt.iter().zip(expected) {
            assert_eq!(actual.kind, expected.kind);
            assert_eq!(actual.span_id, expected.span_id);
            assert_eq!(actual.head_offset, expected.head_offset);
            assert_eq!(actual.style_id, expected.style_id);
            assert_eq!(actual.selectable, expected.selectable);
            assert_eq!(actual.selected, expected.selected);
            assert_eq!(actual.renderer_selected, expected.renderer_selected);
        }
    }

    #[test]
    fn compact_frame_round_trips_every_public_field() {
        let expected = NativeFrameSnapshot {
            frame_hash: String::from("frame-hash"),
            unicode_profile: String::from("unicode-profile"),
            columns: 3,
            rows: 1,
            spans: vec![
                NativeFrameSpan {
                    id: String::from("7"),
                    row: 0,
                    column: 0,
                    width: 2,
                    text: String::from("🙂"),
                    style_id: String::from("style-a"),
                    source_start: Some(4),
                    source_end: Some(8),
                    source_node: Some(String::from("source-a")),
                    selectable: true,
                    selected: true,
                    renderer_selected: false,
                },
                NativeFrameSpan {
                    id: String::from("12"),
                    row: 0,
                    column: 2,
                    width: 1,
                    text: String::from("x"),
                    style_id: String::from("style-b"),
                    source_start: None,
                    source_end: None,
                    source_node: None,
                    selectable: false,
                    selected: false,
                    renderer_selected: true,
                },
            ],
            cells: vec![
                cell("head", Some("7"), "style-a"),
                NativeFrameCell {
                    head_offset: Some(1),
                    ..cell("continuation", Some("7"), "style-a")
                },
                NativeFrameCell {
                    selectable: false,
                    renderer_selected: true,
                    ..cell("head", Some("12"), "style-b")
                },
            ],
            cursor: Some(NativeFrameCursor {
                column: 2,
                row: 0,
                visible: true,
                shape: String::from("bar"),
            }),
        };
        let rebuilt = CompactNativeFrame::from_native(expected.clone())
            .expect("compact frame")
            .to_native()
            .expect("native frame");

        assert_eq!(rebuilt.frame_hash, expected.frame_hash);
        assert_eq!(rebuilt.unicode_profile, expected.unicode_profile);
        assert_eq!((rebuilt.columns, rebuilt.rows), (expected.columns, expected.rows));
        assert_eq!(rebuilt.spans.len(), expected.spans.len());
        for (actual, expected) in rebuilt.spans.iter().zip(&expected.spans) {
            assert_eq!(actual.id, expected.id);
            assert_eq!(
                (actual.row, actual.column, actual.width),
                (expected.row, expected.column, expected.width)
            );
            assert_eq!(actual.text, expected.text);
            assert_eq!(actual.style_id, expected.style_id);
            assert_eq!(
                (actual.source_start, actual.source_end),
                (expected.source_start, expected.source_end)
            );
            assert_eq!(actual.source_node, expected.source_node);
            assert_eq!(
                (actual.selectable, actual.selected, actual.renderer_selected),
                (expected.selectable, expected.selected, expected.renderer_selected)
            );
        }
        assert_eq!(rebuilt.cells.len(), expected.cells.len());
        for (actual, expected) in rebuilt.cells.iter().zip(&expected.cells) {
            assert_eq!(actual.kind, expected.kind);
            assert_eq!(actual.span_id, expected.span_id);
            assert_eq!(actual.head_offset, expected.head_offset);
            assert_eq!(actual.style_id, expected.style_id);
            assert_eq!(
                (actual.selectable, actual.selected, actual.renderer_selected),
                (expected.selectable, expected.selected, expected.renderer_selected)
            );
        }
        let actual_cursor = rebuilt.cursor.expect("rebuilt cursor");
        let expected_cursor = expected.cursor.expect("expected cursor");
        assert_eq!(
            (actual_cursor.column, actual_cursor.row),
            (expected_cursor.column, expected_cursor.row)
        );
        assert_eq!(actual_cursor.visible, expected_cursor.visible);
        assert_eq!(actual_cursor.shape, expected_cursor.shape);
    }

    #[test]
    fn compact_cells_keep_dense_resident_bytes_below_string_cells() {
        let cells = (0..(80 * 512)).map(|_| cell("empty", None, "0")).collect::<Vec<_>>();
        let uncompact_bytes =
            std::mem::size_of::<NativeFrameCell>().checked_mul(cells.len()).expect("cell bytes")
                + cells
                    .iter()
                    .map(|cell| cell.kind.capacity() + cell.style_id.capacity())
                    .sum::<usize>();
        let compact = Arc::new(CompactFrameCells::from_native(cells).expect("compact cells"));

        assert!(
            compact_frame_cells_resident_bytes(&compact).expect("resident bytes") < uncompact_bytes
        );
    }

    #[test]
    fn representative_dense_cell_patterns_fit_the_default_limit() {
        for pattern in
            [("head", Some("0"), "0"), ("continuation", Some("0"), "1"), ("empty", None, "2")]
        {
            let cells =
                (0..(80 * 512)).map(|_| cell(pattern.0, pattern.1, pattern.2)).collect::<Vec<_>>();
            let compact = Arc::new(CompactFrameCells::from_native(cells).expect("compact cells"));
            let resident_bytes =
                compact_frame_cells_resident_bytes(&compact).expect("resident bytes");

            assert!(
                resident_bytes <= crate::terminal::DEFAULT_OUTPUT_BYTES,
                "{} cells exceeded the resident limit: {resident_bytes}",
                pattern.0
            );
        }
    }

    #[test]
    fn compact_cell_arc_is_counted_once() {
        let compact = Arc::new(CompactFrameCells {
            cells: vec![CompactFrameCell {
                kind: super::CompactFrameCellKind::Empty,
                span_id: None,
                head_offset: None,
                style_id: 0,
                selectable: false,
                selected: false,
                renderer_selected: false,
            }],
            span_ids: Vec::new(),
            style_ids: vec![String::from("0")],
        });
        let expected = arc_allocation_size::<CompactFrameCells>().expect("arc bytes")
            + std::mem::size_of::<CompactFrameCell>()
                .checked_mul(compact.cells.len())
                .expect("cell bytes")
            + std::mem::size_of::<String>()
                .checked_mul(compact.style_ids.capacity())
                .expect("style table bytes")
            + compact.style_ids[0].capacity();

        assert_eq!(compact_frame_cells_resident_bytes(&compact).expect("resident bytes"), expected);
    }

    #[test]
    fn resident_capacity_multiplication_is_overflow_safe() {
        let mut total = 0;
        assert!(add_capacity::<u128>(&mut total, usize::MAX).is_err());
    }
}
