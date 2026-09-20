//! Shared native boundary records and frame projections.

#[cfg(feature = "napi")]
use napi::bindgen_prelude::Buffer;
#[cfg(feature = "napi")]
use napi_derive::napi;
#[cfg(not(feature = "napi"))]
type Buffer = Vec<u8>;
use std::collections::{BTreeMap, BTreeSet};
use sytui_engine::{
    CellRole, CommittedFrame, CursorLocation, CursorShape, LayoutPlacement, LayoutRect,
    LayoutResult, ScreenBuffer, ScreenCell, UnicodeProfile,
};

use crate::error::{BindingError, BindingResult};

const COMPACT_STYLE_MARKER: u64 = 1_u64 << 63;
const COMPACT_LEGACY_COLOR_MASK: u64 = 0x1ff;
const COMPACT_COLOR_FIELD_MASK: u64 = 0x1ff_ffff;
const COMPACT_TRUECOLOR_TAG: u64 = 1_u64 << 24;
const COMPACT_FOREGROUND_SHIFT: u32 = 8;
const COMPACT_BACKGROUND_SHIFT: u32 = 33;
const COMPACT_BACKGROUND_MASK: u64 = COMPACT_COLOR_FIELD_MASK << COMPACT_BACKGROUND_SHIFT;
const COMPACT_LEGACY_BACKGROUND_SHIFT: u32 = 17;
const COMPACT_LEGACY_BACKGROUND_MASK: u64 =
    COMPACT_LEGACY_COLOR_MASK << COMPACT_LEGACY_BACKGROUND_SHIFT;
const SELECTION_BACKGROUND_CODE: u64 = 5;

/// Synchronous acknowledgement returned after a mutation batch is accepted.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct CommitAck {
    pub accepted: bool,
    pub transaction: String,
    pub queued: u32,
    pub woke: bool,
}

/// Selects the native terminal boundary used by an opaque session.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSessionOptions {
    /// Use a mode-free injected boundary when another host owns process stdio.
    pub headless: Option<bool>,
}

/// Immutable terminal facts captured before the native session admits frames.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTerminalObservation {
    pub route: String,
    pub columns: u32,
    pub rows: u32,
    pub color_depth: Option<String>,
    pub input_is_terminal: bool,
    pub output_is_terminal: bool,
    pub headless: bool,
}

/// Authoritative metadata returned after an embedded StyleBundle is admitted.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleBundleMetadata {
    pub revision: String,
    pub bytes: u32,
    pub input_identity: String,
}

/// Bounded output profile selected by the owning host for one native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeOutputProfile {
    pub kind: String,
    pub name: Option<String>,
    pub color_depth: Option<String>,
    pub no_color: Option<bool>,
    pub osc8: Option<bool>,
}

/// One route-scoped capability observation carried across the native boundary.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCapabilityEvidence {
    pub feature: String,
    pub state: String,
    pub source: String,
    pub route_generation: String,
    pub recognition: String,
    pub conflict: bool,
}

/// Immutable capability evidence snapshot for one route generation.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCapabilitySnapshot {
    /// Route kind selected by the owning host, when known.
    pub route: Option<String>,
    pub route_generation: String,
    pub evidence: Vec<NativeCapabilityEvidence>,
}

/// One generation-scoped node-local interaction-state observation carried
/// across a native commit boundary.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleStateEvidence {
    pub node: String,
    pub generation: String,
    pub hover: Option<bool>,
    pub focus: Option<bool>,
    pub focus_visible: Option<bool>,
    pub focus_within: Option<bool>,
    pub active: Option<bool>,
    pub selected: Option<bool>,
    pub disabled: Option<bool>,
    pub checked: Option<bool>,
    pub expanded: Option<bool>,
    pub data_states: Option<Vec<NativeStyleDataState>>,
}

/// One bounded data-state value carried with node-local style evidence.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleDataState {
    pub key: String,
    pub value: String,
}

/// One composed-screen point used by renderer-wide text selection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTextSelectionPoint {
    pub column: u32,
    pub row: u32,
}

/// Inclusive grapheme-safe renderer selection carried by a commit context.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTextSelection {
    pub anchor: NativeTextSelectionPoint,
    pub extent: NativeTextSelectionPoint,
}

/// Mode evidence selected by the owning host for one native frame.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The host reports independent terminal modes, so an enum would lose evidence."
)]
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTerminalModes {
    pub alternate_screen: bool,
    pub bracketed_paste: bool,
    pub cursor: bool,
    pub mouse: bool,
}

/// Metadata binding an admitted mutation to the public scene that produced it.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCommitContext {
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub columns: u32,
    pub rows: u32,
    /// Public frame identity carried through native execution and output.
    pub frame: Option<String>,
    pub target_bindings: Option<Vec<NativeTargetBinding>>,
    pub overlays: Option<Vec<NativeOverlay>>,
    /// Color depth selected by the owning host for this native frame.
    pub color_depth: Option<String>,
    /// Suppress foreground and background colors for this native frame.
    pub no_color: Option<bool>,
    /// Output profile selected by the owning host for this native frame.
    pub profile: Option<NativeOutputProfile>,
    /// Unicode width and segmentation profile selected for this native frame.
    pub unicode_profile: Option<String>,
    /// Route-scoped capability evidence selected by the owning host.
    pub capability_snapshot: Option<NativeCapabilitySnapshot>,
    /// Generation-scoped node-local interaction evidence selected by the
    /// owning host. Missing fields remain unknown and fail closed.
    pub style_states: Option<Vec<NativeStyleStateEvidence>>,
    /// Optional renderer-wide selection in composed cell coordinates.
    pub selection: Option<NativeTextSelection>,
    /// Host-committed reduced-motion preference for style predicates.
    pub reduced_motion: Option<bool>,
    /// Mode evidence selected by the owning host.
    pub modes: Option<NativeTerminalModes>,
    /// Require this commit to repaint the complete native screen after an
    /// uncertain output write.
    pub full_frame: Option<bool>,
    /// Link a full-frame commit to the transaction whose output may be stale.
    pub recovery_of_transaction: Option<String>,
}

/// Binds a public scene target to the opaque native retained-node handle used
/// while applying one mutation batch.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTargetBinding {
    pub public_node: String,
    pub native_node: String,
    pub generation: String,
}

/// A bounded overlay placement solved by the native layout engine.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeOverlay {
    pub id: String,
    pub owner: String,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
    pub z_index: i32,
    pub clip_to_owner: bool,
    /// Explicit stacking evidence identifying a passive backdrop.
    pub backdrop: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TargetBinding {
    pub(crate) public_node: u64,
    pub(crate) native_node: u64,
    pub(crate) generation: u64,
}

/// A bounded integer rectangle emitted by the native layout solver.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryRect {
    pub column: i32,
    pub row: i32,
    pub width: u32,
    pub height: u32,
}

/// Scrollable extent and effective offset for one native placement.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometrySize {
    pub width: u32,
    pub height: u32,
}

/// Native cell offset applied while laying out descendants.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryScroll {
    pub columns: u32,
    pub rows: u32,
}

/// Generation-checked native identity retained by an applied geometry map.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryTarget {
    pub node: String,
    pub generation: String,
    pub native_node: String,
}

/// Commit identity and viewport that produced one native geometry snapshot.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryWitness {
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub columns: u32,
    pub rows: u32,
}

/// One retained placement with its generation and bounded cell geometry.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryPlacement {
    pub node: String,
    pub generation: String,
    pub owner: Option<String>,
    pub native_node: String,
    pub native_owner: Option<String>,
    pub rect: NativeGeometryRect,
    pub content_rect: NativeGeometryRect,
    pub clipped_rect: Option<NativeGeometryRect>,
    pub scroll_extent: NativeGeometrySize,
    pub scroll_offset: NativeGeometryScroll,
    pub visible: bool,
    pub is_overlay: bool,
    pub z_index: i32,
    pub source_order: u32,
    /// Explicit stacking evidence identifying a passive backdrop.
    pub backdrop: bool,
    /// Generation-bound modal scope for this placement, when present.
    pub modal_scope: Option<NativeGeometryTarget>,
}

/// Native hit geometry derived from one applied layout solve.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryHitRegion {
    pub target: NativeGeometryTarget,
    pub owner: NativeGeometryTarget,
    pub rect: NativeGeometryRect,
    pub clip_rect: Option<NativeGeometryRect>,
    pub owner_span: Option<NativeGeometryRect>,
    pub scroll_offset: NativeGeometryScroll,
    pub visible: bool,
    pub paint_order: u32,
    /// Explicit stacking evidence identifying a passive backdrop.
    pub backdrop: bool,
    /// Generation-bound modal scope for this hit target, when present.
    pub modal_scope: Option<NativeGeometryTarget>,
    pub pointer_events: String,
    pub disabled: bool,
    pub rounded_mask: Option<NativeGeometryMask>,
}

/// Generation-bound binary rounded/cross-plane visibility mask.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryMask {
    pub bounds: NativeGeometryRect,
    pub depth: u32,
    pub shape_generation: String,
    pub data: Vec<u8>,
}

/// Generation-bound rounded hit mask supplied by the standalone test helper.
#[derive(Debug, Clone)]
pub struct NativeHitTestMask {
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub columns: u32,
    pub rows: u32,
    pub geometry_hash: String,
    pub region: NativeGeometryTarget,
    pub target: NativeGeometryTarget,
    pub mask: NativeGeometryMask,
}

/// Commit-bound pointer capture request owned by the standalone test helper.
#[derive(Debug, Clone)]
pub struct NativeHitTestCaptureRequest {
    pub pointer_id: String,
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub columns: u32,
    pub rows: u32,
    pub geometry_hash: String,
    pub placement: NativeGeometryTarget,
    pub target: NativeGeometryTarget,
}

/// Commit-bound pointer capture release request owned by the standalone test helper.
#[derive(Debug, Clone)]
pub struct NativeHitTestReleaseRequest {
    pub pointer_id: String,
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub columns: u32,
    pub rows: u32,
    pub geometry_hash: String,
    pub placement: NativeGeometryTarget,
    pub target: NativeGeometryTarget,
}

/// Receipt returned by the Rust-owned retained hit-test index.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeHitTestReceipt {
    pub sequence: String,
    pub admission_id: Option<String>,
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub pointer_id: String,
    pub target: NativeInputTarget,
    pub owner: NativeInputTarget,
    pub column: u32,
    pub row: u32,
    pub visible_rect: NativeGeometryRect,
    pub layer: String,
    pub paint_order: u32,
    pub captured: bool,
}

/// Native layout evidence captured with an applied frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInteractionGeometry {
    pub geometry_hash: String,
    pub witness: NativeGeometryWitness,
    pub active_conditions: Vec<String>,
    pub placements: Vec<NativeGeometryPlacement>,
    pub hit_regions: Vec<NativeGeometryHitRegion>,
}

impl NativeInteractionGeometry {
    pub(crate) fn from_layout(
        layout: &LayoutResult,
        transaction: u64,
        session_generation: u64,
        scene_revision: u64,
        root_epoch: u64,
        backdrop_ids: &BTreeSet<u64>,
    ) -> BindingResult<Self> {
        let modal_scopes = derive_modal_scopes(&layout.placements, backdrop_ids)?;
        let placements = layout
            .placements
            .iter()
            .map(|placement| {
                native_geometry_placement(
                    placement,
                    backdrop_ids,
                    &modal_scopes,
                    &layout.placements,
                )
            })
            .collect::<BindingResult<Vec<_>>>()?;
        Ok(Self {
            geometry_hash: layout.geometry_hash().to_string(),
            witness: NativeGeometryWitness {
                transaction: transaction.to_string(),
                session_generation: session_generation.to_string(),
                scene_revision: scene_revision.to_string(),
                root_epoch: root_epoch.to_string(),
                columns: layout.viewport.columns,
                rows: layout.viewport.rows,
            },
            active_conditions: layout.active_conditions.clone(),
            placements,
            hit_regions: Vec::new(),
        })
    }

    pub(crate) fn bind_targets(&self, bindings: &[TargetBinding]) -> BindingResult<Self> {
        if bindings.is_empty() {
            return Ok(self.clone());
        }
        let by_native = target_bindings_by_native(bindings)?;
        let placements_by_native = placements_by_native(&self.placements)?;
        validate_target_bindings(bindings, &placements_by_native)?;
        let placements = bound_placements(&self.placements, &by_native)?;
        let hit_regions = bound_hit_regions(&self.placements, &by_native, &placements_by_native);
        Ok(Self {
            geometry_hash: self.geometry_hash.clone(),
            witness: self.witness.clone(),
            active_conditions: self.active_conditions.clone(),
            placements,
            hit_regions,
        })
    }

    pub(crate) fn witness_matches(
        &self,
        transaction: u64,
        session_generation: u64,
        scene_revision: u64,
        root_epoch: u64,
        columns: u16,
        rows: u16,
    ) -> bool {
        self.witness.transaction == transaction.to_string()
            && self.witness.session_generation == session_generation.to_string()
            && self.witness.scene_revision == scene_revision.to_string()
            && self.witness.root_epoch == root_epoch.to_string()
            && self.witness.columns == u32::from(columns)
            && self.witness.rows == u32::from(rows)
    }
}

/// A native materialized grapheme in the composed screen.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameSpan {
    pub id: String,
    pub row: u32,
    pub column: u32,
    pub width: u32,
    pub text: String,
    pub style_id: String,
    pub source_start: Option<u32>,
    pub source_end: Option<u32>,
    pub source_node: Option<String>,
    /// Whether this grapheme accepts renderer-wide selection gestures.
    pub selectable: bool,
    /// Whether the grapheme is selected in this composed frame.
    pub selected: bool,
    /// Whether the grapheme is selected by the renderer-wide selection.
    pub renderer_selected: bool,
}

/// One cell in the native composed screen. The span table carries text and style data.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameCell {
    pub kind: String,
    pub span_id: Option<String>,
    pub head_offset: Option<u32>,
    pub style_id: String,
    /// Whether this cell belongs to selectable text.
    pub selectable: bool,
    /// Whether this cell is selected in this composed frame.
    pub selected: bool,
    /// Whether this cell is selected by the renderer-wide selection.
    pub renderer_selected: bool,
}

/// The cursor resolved by native composition, if one is visible or requested.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameCursor {
    pub column: u32,
    pub row: u32,
    pub visible: bool,
    pub shape: String,
}

/// Content-bound visual evidence captured from one applied native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFrameSnapshot {
    pub frame_hash: String,
    /// Canonical Unicode profile that produced all span widths in this frame.
    pub unicode_profile: String,
    pub columns: u32,
    pub rows: u32,
    pub spans: Vec<NativeFrameSpan>,
    pub cells: Vec<NativeFrameCell>,
    pub cursor: Option<NativeFrameCursor>,
}

impl NativeFrameSnapshot {
    pub(crate) fn from_committed(
        frame: &CommittedFrame,
        profile: UnicodeProfile,
    ) -> BindingResult<Self> {
        Self::from_screen_with_profile(frame.screen(), frame.composite().cursor(), profile)
    }

    #[cfg(test)]
    pub(crate) fn from_screen(
        screen: &ScreenBuffer,
        cursor: Option<CursorLocation>,
    ) -> BindingResult<Self> {
        Self::from_screen_with_profile(screen, cursor, sytui_engine::default_unicode_profile())
    }

    fn from_screen_with_profile(
        screen: &ScreenBuffer,
        cursor: Option<CursorLocation>,
        profile: UnicodeProfile,
    ) -> BindingResult<Self> {
        let columns = u32::try_from(screen.columns())
            .map_err(|_| BindingError::internal("native frame columns exceed Node-API range"))?;
        let rows = u32::try_from(screen.rows())
            .map_err(|_| BindingError::internal("native frame rows exceed Node-API range"))?;
        let mut spans = Vec::new();
        let mut span_ids: Vec<Option<String>> = vec![None; screen.cell_count()];
        let mut cells = Vec::with_capacity(screen.cell_count());
        for (index, cell) in screen.cells().iter().copied().enumerate() {
            let cell_value = native_frame_cell(screen, index, cell, &mut spans, &mut span_ids)?;
            cells.push(cell_value);
        }
        let cursor = cursor.map(native_frame_cursor).transpose()?;
        let frame_hash = native_frame_hash(screen, cursor.as_ref(), profile);
        Ok(Self {
            frame_hash: frame_hash.to_string(),
            unicode_profile: profile.id.to_string(),
            columns,
            rows,
            spans,
            cells,
            cursor,
        })
    }
}

fn native_frame_cell(
    screen: &ScreenBuffer,
    index: usize,
    cell: ScreenCell,
    spans: &mut Vec<NativeFrameSpan>,
    span_ids: &mut [Option<String>],
) -> BindingResult<NativeFrameCell> {
    let row = index / screen.columns();
    let column = index % screen.columns();
    match cell.role() {
        CellRole::Empty => Ok(NativeFrameCell {
            kind: String::from("empty"),
            span_id: None,
            head_offset: None,
            style_id: native_frame_style_id(cell),
            selectable: cell.selectable(),
            selected: cell.selected(),
            renderer_selected: cell.renderer_selected(),
        }),
        CellRole::Head => native_frame_head_cell(screen, index, row, column, cell, spans, span_ids),
        CellRole::Continuation { head_column } => {
            native_frame_continuation_cell(screen, row, column, head_column, cell, span_ids)
        }
    }
}

fn native_frame_head_cell(
    screen: &ScreenBuffer,
    index: usize,
    row: usize,
    column: usize,
    cell: ScreenCell,
    spans: &mut Vec<NativeFrameSpan>,
    span_ids: &mut [Option<String>],
) -> BindingResult<NativeFrameCell> {
    let glyph_id = cell
        .glyph_id()
        .ok_or_else(|| BindingError::internal("native head cell has no retained glyph"))?;
    let glyph = screen
        .glyph(glyph_id)
        .ok_or_else(|| BindingError::internal("native head cell refers to a missing glyph"))?;
    let id = spans.len().to_string();
    let row = u32::try_from(row)
        .map_err(|_| BindingError::internal("native frame span row exceeds Node-API range"))?;
    let column = u32::try_from(column)
        .map_err(|_| BindingError::internal("native frame span column exceeds Node-API range"))?;
    let width = u32::try_from(glyph.width())
        .map_err(|_| BindingError::internal("native frame span width exceeds Node-API range"))?;
    if width == 0 || glyph.text().is_empty() {
        return Err(BindingError::internal("native head cell has an empty retained grapheme"));
    }
    let source_range = glyph.source_utf16_range();
    let (source_start, source_end) = if glyph.source_tracked() {
        (
            Some(u32::try_from(source_range.0).map_err(|_| {
                BindingError::internal("native frame span source start exceeds Node-API range")
            })?),
            Some(u32::try_from(source_range.1).map_err(|_| {
                BindingError::internal("native frame span source end exceeds Node-API range")
            })?),
        )
    } else {
        (None, None)
    };
    let source_node = glyph.source_owner().map(|owner| owner.to_string());
    span_ids[index] = Some(id.clone());
    spans.push(NativeFrameSpan {
        id: id.clone(),
        row,
        column,
        width,
        text: glyph.text().to_string(),
        style_id: native_frame_style_id(cell),
        source_start,
        source_end,
        source_node,
        selectable: glyph.selectable(),
        selected: cell.selected(),
        renderer_selected: cell.renderer_selected(),
    });
    Ok(NativeFrameCell {
        kind: String::from("head"),
        span_id: Some(id),
        head_offset: None,
        style_id: native_frame_style_id(cell),
        selectable: cell.selectable(),
        selected: cell.selected(),
        renderer_selected: cell.renderer_selected(),
    })
}

fn native_frame_continuation_cell(
    screen: &ScreenBuffer,
    row: usize,
    column: usize,
    head_column: usize,
    cell: ScreenCell,
    span_ids: &[Option<String>],
) -> BindingResult<NativeFrameCell> {
    let head_index = row
        .checked_mul(screen.columns())
        .and_then(|offset| offset.checked_add(head_column))
        .ok_or_else(|| BindingError::internal("native continuation cell index overflowed"))?;
    let span_id = span_ids.get(head_index).and_then(Clone::clone).ok_or_else(|| {
        BindingError::internal("native continuation cell has no preceding head grapheme")
    })?;
    let head_offset = u32::try_from(column.saturating_sub(head_column))
        .map_err(|_| BindingError::internal("native continuation offset exceeds Node-API range"))?;
    Ok(NativeFrameCell {
        kind: String::from("continuation"),
        span_id: Some(span_id),
        head_offset: Some(head_offset),
        style_id: native_frame_style_id(cell),
        selectable: cell.selectable(),
        selected: cell.selected(),
        renderer_selected: cell.renderer_selected(),
    })
}

fn native_frame_style_id(cell: sytui_engine::ScreenCell) -> String {
    let style = cell.style().id();
    if !cell.selected() {
        return style.to_string();
    }
    let selected = if style & COMPACT_BACKGROUND_MASK != 0
        || style & (COMPACT_TRUECOLOR_TAG << COMPACT_FOREGROUND_SHIFT) != 0
    {
        COMPACT_STYLE_MARKER
            | (style & 0x1f | (style & (COMPACT_COLOR_FIELD_MASK << COMPACT_FOREGROUND_SHIFT)))
            | (SELECTION_BACKGROUND_CODE << COMPACT_BACKGROUND_SHIFT)
    } else {
        let legacy = style & COMPACT_LEGACY_BACKGROUND_MASK != 0;
        if legacy {
            COMPACT_STYLE_MARKER
                | (style & 0x1f)
                | (style & (COMPACT_LEGACY_COLOR_MASK << COMPACT_FOREGROUND_SHIFT))
                | (SELECTION_BACKGROUND_CODE << COMPACT_LEGACY_BACKGROUND_SHIFT)
        } else {
            COMPACT_STYLE_MARKER
                | (style & 0x1f)
                | (style & (COMPACT_LEGACY_COLOR_MASK << COMPACT_FOREGROUND_SHIFT))
                | (SELECTION_BACKGROUND_CODE << COMPACT_BACKGROUND_SHIFT)
        }
    };
    selected.to_string()
}

fn native_frame_cursor(cursor: CursorLocation) -> BindingResult<NativeFrameCursor> {
    Ok(NativeFrameCursor {
        column: u32::try_from(cursor.column())
            .map_err(|_| BindingError::internal("native cursor column exceeds Node-API range"))?,
        row: u32::try_from(cursor.row())
            .map_err(|_| BindingError::internal("native cursor row exceeds Node-API range"))?,
        visible: cursor.visible(),
        shape: match cursor.shape() {
            CursorShape::Bar => String::from("bar"),
            CursorShape::Block => String::from("block"),
            CursorShape::Underline => String::from("underline"),
        },
    })
}

fn native_frame_hash(
    screen: &ScreenBuffer,
    cursor: Option<&NativeFrameCursor>,
    profile: UnicodeProfile,
) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    fingerprint_frame_u64(&mut hash, u64::try_from(screen.columns()).unwrap_or(u64::MAX));
    fingerprint_frame_u64(&mut hash, u64::try_from(screen.rows()).unwrap_or(u64::MAX));
    fingerprint_frame_bytes(&mut hash, profile.id.as_bytes());
    for cell in screen.cells() {
        fingerprint_frame_u64(&mut hash, cell.style().id());
        match cell.role() {
            CellRole::Empty => fingerprint_frame_u64(&mut hash, 0),
            CellRole::Head => fingerprint_frame_u64(&mut hash, 1),
            CellRole::Continuation { head_column } => {
                fingerprint_frame_u64(&mut hash, 2);
                fingerprint_frame_u64(&mut hash, u64::try_from(head_column).unwrap_or(u64::MAX));
            }
        }
        fingerprint_frame_u64(&mut hash, u64::from(cell.selected()));
        fingerprint_frame_u64(&mut hash, u64::from(cell.renderer_selected()));
        fingerprint_frame_u64(&mut hash, u64::from(cell.selectable()));
        fingerprint_frame_u64(&mut hash, u64::from(cell.cursor()));
        if let Some(glyph_id) = cell.glyph_id() {
            fingerprint_frame_u64(&mut hash, glyph_id.value());
            if let Some(glyph) = screen.glyph(glyph_id) {
                fingerprint_frame_bytes(&mut hash, glyph.text().as_bytes());
                fingerprint_frame_u64(&mut hash, u64::try_from(glyph.width()).unwrap_or(u64::MAX));
                let (source_start, source_end) = glyph.source_utf16_range();
                fingerprint_frame_u64(&mut hash, u64::try_from(source_start).unwrap_or(u64::MAX));
                fingerprint_frame_u64(&mut hash, u64::try_from(source_end).unwrap_or(u64::MAX));
                fingerprint_frame_u64(&mut hash, u64::from(glyph.source_tracked()));
                if let Some(source_owner) = glyph.source_owner() {
                    fingerprint_frame_u64(&mut hash, 1);
                    fingerprint_frame_u64(&mut hash, source_owner);
                } else {
                    fingerprint_frame_u64(&mut hash, 0);
                }
            }
        } else {
            fingerprint_frame_u64(&mut hash, 0);
        }
    }
    if let Some(cursor) = cursor {
        fingerprint_frame_u64(&mut hash, u64::from(cursor.column));
        fingerprint_frame_u64(&mut hash, u64::from(cursor.row));
        fingerprint_frame_u64(&mut hash, u64::from(cursor.visible));
        fingerprint_frame_bytes(&mut hash, cursor.shape.as_bytes());
    }
    if hash == 0 { 1 } else { hash }
}

fn fingerprint_frame_u64(hash: &mut u64, value: u64) {
    for byte in value.to_le_bytes() {
        *hash ^= u64::from(byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn fingerprint_frame_bytes(hash: &mut u64, value: &[u8]) {
    fingerprint_frame_u64(hash, u64::try_from(value.len()).unwrap_or(u64::MAX));
    for byte in value {
        *hash ^= u64::from(*byte);
        *hash = hash.wrapping_mul(1_099_511_628_211);
    }
}

fn target_bindings_by_native(
    bindings: &[TargetBinding],
) -> BindingResult<BTreeMap<u64, &TargetBinding>> {
    bindings.iter().try_fold(BTreeMap::new(), |mut map: BTreeMap<u64, &TargetBinding>, binding| {
        if map.insert(binding.native_node, binding).is_some() {
            return Err(BindingError::invalid_input(
                "native target bindings contain duplicate native nodes",
            ));
        }
        Ok(map)
    })
}

fn placements_by_native(
    placements: &[NativeGeometryPlacement],
) -> BindingResult<BTreeMap<u64, &NativeGeometryPlacement>> {
    placements
        .iter()
        .map(|placement| {
            placement
                .native_node
                .parse::<u64>()
                .map(|native_node| (native_node, placement))
                .map_err(|_| {
                    BindingError::internal("native geometry node is not an unsigned 64-bit integer")
                })
        })
        .collect::<BindingResult<BTreeMap<_, _>>>()
}

fn validate_target_bindings(
    bindings: &[TargetBinding],
    placements_by_native: &BTreeMap<u64, &NativeGeometryPlacement>,
) -> BindingResult<()> {
    for binding in bindings {
        let placement = placements_by_native.get(&binding.native_node).ok_or_else(|| {
            BindingError::invalid_input(format!(
                "native target binding references missing geometry node {}",
                binding.native_node
            ))
        })?;
        let generation = placement.generation.parse::<u64>().map_err(|_| {
            BindingError::internal("native geometry generation is not an unsigned 64-bit integer")
        })?;
        if generation != binding.generation {
            return Err(BindingError::invalid_input(format!(
                "native target binding generation mismatch for node {}",
                binding.native_node
            )));
        }
    }
    Ok(())
}

fn bound_placements(
    source: &[NativeGeometryPlacement],
    by_native: &BTreeMap<u64, &TargetBinding>,
) -> BindingResult<Vec<NativeGeometryPlacement>> {
    let mut public_nodes = BTreeSet::new();
    source
        .iter()
        .map(|placement| {
            let native_node = placement.native_node.parse::<u64>().map_err(|_| {
                BindingError::internal("native geometry node is not an unsigned 64-bit integer")
            })?;
            let binding = by_native.get(&native_node).copied();
            let public_node = binding
                .map_or_else(|| placement.node.clone(), |binding| binding.public_node.to_string());
            if !public_nodes.insert(public_node.clone()) {
                return Err(BindingError::invalid_input(
                    "native target bindings produce duplicate public nodes",
                ));
            }
            let owner = placement.owner.as_ref().map(|owner| {
                let native_owner =
                    placement.native_owner.as_deref().unwrap_or(owner).parse::<u64>().ok();
                native_owner
                    .and_then(|native_owner| by_native.get(&native_owner).copied())
                    .map_or_else(|| owner.clone(), |binding| binding.public_node.to_string())
            });
            Ok(NativeGeometryPlacement {
                node: public_node,
                generation: placement.generation.clone(),
                owner,
                native_node: placement.native_node.clone(),
                native_owner: placement.native_owner.clone(),
                rect: placement.rect.clone(),
                content_rect: placement.content_rect.clone(),
                clipped_rect: placement.clipped_rect.clone(),
                scroll_extent: placement.scroll_extent.clone(),
                scroll_offset: placement.scroll_offset.clone(),
                visible: placement.visible,
                is_overlay: placement.is_overlay,
                z_index: placement.z_index,
                source_order: placement.source_order,
                backdrop: placement.backdrop,
                modal_scope: placement
                    .modal_scope
                    .as_ref()
                    .map(|scope| bound_geometry_target(scope, by_native)),
            })
        })
        .collect()
}

fn bound_hit_regions(
    placements: &[NativeGeometryPlacement],
    by_native: &BTreeMap<u64, &TargetBinding>,
    placements_by_native: &BTreeMap<u64, &NativeGeometryPlacement>,
) -> Vec<NativeGeometryHitRegion> {
    let mut paint_order = placements.iter().collect::<Vec<_>>();
    let modal_group_order: BTreeMap<String, u32> = placements
        .iter()
        .filter_map(|placement| {
            placement
                .modal_scope
                .as_ref()
                .map(|scope| (scope.native_node.clone(), placement.source_order))
        })
        .fold(BTreeMap::new(), |mut groups, (scope, source_order)| {
            groups
                .entry(scope)
                .and_modify(|current| *current = (*current).min(source_order))
                .or_insert(source_order);
            groups
        });
    paint_order.sort_by_key(|placement| {
        let group = placement
            .modal_scope
            .as_ref()
            .and_then(|scope| modal_group_order.get(&scope.native_node).copied())
            .unwrap_or(placement.source_order);
        (
            placement.z_index,
            if placement.z_index == 2 { group } else { 0 },
            !placement.backdrop,
            placement.source_order,
        )
    });
    let paint_order = paint_order
        .into_iter()
        .enumerate()
        .filter_map(|(index, placement)| {
            u32::try_from(index).ok().map(|order| (placement.native_node.clone(), order))
        })
        .collect::<BTreeMap<_, _>>();
    placements
        .iter()
        .filter_map(|placement| {
            let native_node = placement.native_node.parse::<u64>().ok()?;
            let target_native = if placement.is_overlay {
                placement.native_owner.as_deref()?.parse::<u64>().ok()?
            } else {
                native_node
            };
            let target_placement = placements_by_native.get(&target_native).copied()?;
            let target_binding = by_native.get(&target_native).copied()?;
            let owner_native = placement
                .native_owner
                .as_deref()
                .unwrap_or(placement.native_node.as_str())
                .parse::<u64>()
                .ok()?;
            let owner_placement = placements_by_native.get(&owner_native).copied();
            let owner_binding = by_native.get(&owner_native).copied();
            let target = NativeGeometryTarget {
                node: target_binding.public_node.to_string(),
                generation: target_placement.generation.clone(),
                native_node: target_native.to_string(),
            };
            let owner = owner_binding
                .map(|owner_binding| NativeGeometryTarget {
                    node: owner_binding.public_node.to_string(),
                    generation: owner_placement.map_or_else(
                        || placement.generation.clone(),
                        |owner| owner.generation.clone(),
                    ),
                    native_node: owner_native.to_string(),
                })
                .map_or_else(|| target.clone(), |owner| owner);
            Some(NativeGeometryHitRegion {
                target,
                owner,
                rect: placement.rect.clone(),
                clip_rect: placement.clipped_rect.clone(),
                owner_span: owner_placement.and_then(|owner| owner.clipped_rect.clone()),
                // Layout placements already contain every ancestor scroll
                // translation. Reapplying this placement's own offset at the
                // hit-test boundary would move the region twice (and would
                // also move a scroll container's own hit box).
                scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
                visible: placement.visible,
                paint_order: paint_order.get(&placement.native_node).copied().unwrap_or(0),
                backdrop: placement.backdrop,
                modal_scope: placement
                    .modal_scope
                    .as_ref()
                    .or(target_placement.modal_scope.as_ref())
                    .map(|scope| bound_geometry_target(scope, by_native)),
                pointer_events: String::from("auto"),
                disabled: false,
                rounded_mask: None,
            })
        })
        .collect()
}

fn native_geometry_placement(
    placement: &LayoutPlacement,
    backdrop_ids: &BTreeSet<u64>,
    modal_scopes: &BTreeMap<u64, u64>,
    placements: &[LayoutPlacement],
) -> BindingResult<NativeGeometryPlacement> {
    let modal_scope = modal_scopes
        .get(&placement.id)
        .map(|scope_id| modal_scope_target(*scope_id, placements))
        .transpose()?;
    Ok(NativeGeometryPlacement {
        node: placement.id.to_string(),
        generation: placement.generation.to_string(),
        owner: placement.owner_id.map(|owner| owner.to_string()),
        native_node: placement.id.to_string(),
        native_owner: placement.owner_id.map(|owner| owner.to_string()),
        rect: native_geometry_rect(placement.rect),
        content_rect: native_geometry_rect(placement.content_rect),
        clipped_rect: placement.clipped_rect.map(native_geometry_rect),
        scroll_extent: NativeGeometrySize {
            width: placement.scroll_extent.width,
            height: placement.scroll_extent.height,
        },
        scroll_offset: NativeGeometryScroll {
            columns: placement.scroll_offset.columns,
            rows: placement.scroll_offset.rows,
        },
        visible: placement.visible,
        is_overlay: placement.is_overlay,
        z_index: placement.z_index,
        source_order: u32::try_from(placement.source_order).map_err(|_| {
            BindingError::internal("native layout source order exceeds Node-API range")
        })?,
        backdrop: backdrop_ids.contains(&placement.id),
        modal_scope,
    })
}

fn derive_modal_scopes(
    placements: &[LayoutPlacement],
    backdrop_ids: &BTreeSet<u64>,
) -> BindingResult<BTreeMap<u64, u64>> {
    let by_id =
        placements.iter().map(|placement| (placement.id, placement)).collect::<BTreeMap<_, _>>();
    let mut modal_roots = BTreeSet::new();
    for backdrop_id in backdrop_ids {
        let backdrop = by_id.get(backdrop_id).copied().ok_or_else(|| {
            BindingError::invalid_input("native backdrop does not name a layout placement")
        })?;
        if !backdrop.is_overlay || backdrop.z_index != 2 {
            continue;
        }
        let owner = backdrop.owner_id.ok_or_else(|| {
            BindingError::invalid_input("native modal backdrop has no retained owner")
        })?;
        let owner_placement = by_id
            .get(&owner)
            .copied()
            .ok_or_else(|| BindingError::invalid_input("native modal backdrop owner is missing"))?;
        if owner_placement.is_overlay {
            return Err(BindingError::invalid_input(
                "native modal backdrop owner must be a retained placement",
            ));
        }
        let scope = owner_placement.owner_id.ok_or_else(|| {
            BindingError::invalid_input("native modal backdrop is not owned by a modal root")
        })?;
        let scope_placement = by_id.get(&scope).copied().ok_or_else(|| {
            BindingError::invalid_input("native modal backdrop scope root is missing")
        })?;
        if scope_placement.is_overlay {
            return Err(BindingError::invalid_input(
                "native modal backdrop scope root must be retained",
            ));
        }
        if !modal_roots.insert(scope) {
            return Err(BindingError::invalid_input(
                "native modal scope has multiple explicit backdrops",
            ));
        }
    }
    let mut derived = modal_roots.iter().map(|root| (*root, *root)).collect::<BTreeMap<_, _>>();
    for placement in placements.iter().filter(|placement| {
        placement.is_overlay && placement.z_index == 2 && placement.owner_id.is_some()
    }) {
        let Some(owner) = placement.owner_id else {
            continue;
        };
        let root = nearest_modal_root(owner, &by_id, &modal_roots).ok_or_else(|| {
            BindingError::invalid_input("native modal overlay has no explicit backdrop owner")
        })?;
        derived.insert(placement.id, root);
    }
    Ok(derived)
}

fn nearest_modal_root(
    owner: u64,
    placements: &BTreeMap<u64, &LayoutPlacement>,
    roots: &BTreeSet<u64>,
) -> Option<u64> {
    let mut current = Some(owner);
    let mut seen = BTreeSet::new();
    while let Some(node_id) = current {
        if !seen.insert(node_id) {
            return None;
        }
        if roots.contains(&node_id) {
            return Some(node_id);
        }
        current = placements.get(&node_id).and_then(|placement| placement.owner_id);
    }
    None
}

fn modal_scope_target(
    scope_id: u64,
    placements: &[LayoutPlacement],
) -> BindingResult<NativeGeometryTarget> {
    let scope = placements
        .iter()
        .find(|placement| placement.id == scope_id && !placement.is_overlay)
        .ok_or_else(|| {
            BindingError::invalid_input(format!(
                "native modal scope {scope_id} does not name a retained placement"
            ))
        })?;
    Ok(NativeGeometryTarget {
        node: scope.id.to_string(),
        generation: scope.generation.to_string(),
        native_node: scope.id.to_string(),
    })
}

fn bound_geometry_target(
    target: &NativeGeometryTarget,
    by_native: &BTreeMap<u64, &TargetBinding>,
) -> NativeGeometryTarget {
    let public_node = target
        .native_node
        .parse::<u64>()
        .ok()
        .and_then(|native_node| by_native.get(&native_node).copied())
        .map_or_else(|| target.node.clone(), |binding| binding.public_node.to_string());
    NativeGeometryTarget {
        node: public_node,
        generation: target.generation.clone(),
        native_node: target.native_node.clone(),
    }
}

fn native_geometry_rect(rect: LayoutRect) -> NativeGeometryRect {
    NativeGeometryRect { column: rect.x, row: rect.y, width: rect.width, height: rect.height }
}

/// One display-text range in the ANSI output for an applied native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeAnsiSpan {
    /// Screen row containing the emitted display text.
    pub row: u32,
    /// Screen column containing the emitted display text.
    pub column: u32,
    /// Number of terminal cells occupied by the emitted display text.
    pub width: u32,
    /// Inclusive byte offset into the corresponding native ANSI output.
    pub start: u32,
    /// Exclusive byte offset into the corresponding native ANSI output.
    pub end: u32,
}

/// Witness returned only after a native frame has been executed and accepted
/// by the native terminal output queue.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeAppliedCommit {
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub columns: u32,
    pub rows: u32,
    /// Logical frame identity from the admitted context.
    pub frame: String,
    pub geometry: NativeInteractionGeometry,
    /// Content-bound screen and cell evidence from the applied native frame.
    pub native_frame: NativeFrameSnapshot,
    /// Display-text ranges in the ANSI output for this applied frame.
    pub ansi_spans: Vec<NativeAnsiSpan>,
}

/// One retained node exposed by the read-only native authority snapshot.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSceneNodeSnapshot {
    pub id: String,
    pub kind: String,
    pub children: Vec<String>,
    pub text: Option<String>,
}

/// The retained scene after the native engine applied a commit.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSceneSnapshot {
    pub root_id: Option<String>,
    pub nodes: Vec<NativeSceneNodeSnapshot>,
}

/// Authored utility classes observed by the native style boundary.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleSnapshot {
    pub classes: Vec<String>,
}

/// Deterministic focus order observed from native retained style state.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFocusSnapshot {
    pub focused_node_id: Option<String>,
    pub order: Vec<String>,
    pub scope: String,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticStateSnapshot {
    pub checked: Option<bool>,
    pub disabled: bool,
    pub expanded: Option<bool>,
    pub selected: bool,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticTextRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticNodeSnapshot {
    pub actions: Vec<String>,
    pub bounds: Option<NativeGeometryRect>,
    pub description: Option<String>,
    pub id: String,
    pub name: String,
    pub parent_id: Option<String>,
    pub redacted: bool,
    pub relationships: Vec<String>,
    pub role: String,
    pub state: NativeSemanticStateSnapshot,
    pub text_range: Option<NativeSemanticTextRange>,
    pub value: Option<String>,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticTextProjection {
    pub node_id: String,
    pub order: u32,
    pub text: String,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticLiveUpdate {
    pub node_id: String,
    pub politeness: String,
    pub text: String,
}

/// Rust-owned accessibility projection for the committed retained scene.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticSnapshot {
    pub spec_contract_id: String,
    pub spec_revision: String,
    pub session_generation: String,
    pub revision: String,
    pub focused_node_id: Option<String>,
    pub nodes: Vec<NativeSemanticNodeSnapshot>,
    pub textual_projection: Vec<NativeSemanticTextProjection>,
    pub live_updates: Vec<NativeSemanticLiveUpdate>,
    pub full_resync: bool,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputObservation {
    pub callback_token: Option<String>,
    pub command_id: String,
    pub key: String,
    pub modifiers: Vec<String>,
    pub outcome: String,
    pub registration: Option<String>,
    pub route: String,
    pub sequence: String,
    pub target_id: Option<String>,
    pub target_generation: Option<String>,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub route_generation: String,
}

/// One Rust-routed semantic event used by the cross-language authority.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeEventObservation {
    pub callback_token: Option<String>,
    pub kind: String,
    pub key: Option<String>,
    pub modifiers: Option<Vec<String>>,
    pub sequence: String,
    pub target_id: Option<String>,
    pub action_id: Option<String>,
    pub command_id: Option<String>,
    pub input_route: Option<String>,
    pub outcome: Option<String>,
    pub registration: Option<String>,
    pub target_generation: Option<String>,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub route_generation: String,
}

/// Bounded, read-only observables captured by the native session.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeAuthoritySnapshot {
    pub scene: NativeSceneSnapshot,
    pub style: NativeStyleSnapshot,
    pub focus: NativeFocusSnapshot,
    pub semantic_snapshot: NativeSemanticSnapshot,
    pub input: Option<NativeInputObservation>,
    pub events: Vec<NativeEventObservation>,
}

/// A bounded byte range from one commit-framed native output record.
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeOutputChunk {
    pub bytes: Buffer,
    pub transaction: String,
    pub frame: String,
    pub root_epoch: String,
    pub offset: u32,
    pub total: u32,
}

/// A semantic native event awaiting host-side callback routing.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeEvent {
    pub kind: String,
    pub transaction: String,
    pub node_count: u32,
    pub applied: Option<NativeAppliedCommit>,
}

/// A bounded input drain with one admission watermark per semantic event.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputAdmission {
    pub sequence: String,
    /// Identifier assigned atomically to the physical feed that admitted this event.
    pub admission_id: Option<String>,
    pub transaction: String,
    pub scene_revision: String,
    pub root_epoch: String,
}

/// One parser record emitted by the native terminal boundary.
///
/// The record deliberately keeps parser-only input separate from the
/// revisioned semantic-event batch.  The latter is still populated for
/// legacy consumers, while this lossless shape carries terminal controls,
/// composition, and parser diagnostics without coercion or dropping.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputTarget {
    pub session: String,
    pub node: String,
    pub generation: String,
}

#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputEvent {
    pub sequence: String,
    pub route_generation: String,
    pub kind: String,
    pub target: Option<NativeInputTarget>,
    /// True when the native input authority performed a Rust hit query for
    /// this record. A true value with no `hit_test` field is an authoritative
    /// miss; NAPI omits `Option::None` fields during object projection.
    pub hit_test_present: bool,
    pub hit_test: Option<NativeHitTestReceipt>,
    pub pointer_id: Option<String>,
    pub key: Option<String>,
    pub modifiers: Option<Vec<String>>,
    pub event_type: Option<String>,
    pub shifted_key: Option<String>,
    pub base_layout_key: Option<String>,
    pub text: Option<String>,
    pub action: Option<String>,
    pub button: Option<String>,
    pub column: Option<u32>,
    pub row: Option<u32>,
    pub delta: Option<i32>,
    pub delta_column: Option<i32>,
    pub focused: Option<bool>,
    pub reply_kind: Option<String>,
    pub command: Option<String>,
    pub payload: Option<String>,
    pub control_kind: Option<String>,
    pub recognized: Option<bool>,
    pub columns: Option<u32>,
    pub rows: Option<u32>,
    pub signal: Option<String>,
    pub composition: Option<String>,
    pub preedit: Option<String>,
    pub composition_cursor: Option<u32>,
    pub error_code: Option<String>,
    pub error_class: Option<String>,
    pub terminal_outcome: Option<String>,
    pub retryability: Option<String>,
    pub expected: Option<Vec<String>>,
    pub received: Option<Vec<String>>,
    pub remedy: Option<String>,
}

/// Acknowledgement returned atomically with one physical input admission.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputFeedAck {
    pub count: u32,
    pub admission_id: Option<String>,
}

#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputDeadline {
    pub pending: bool,
    pub generation: String,
}

#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputDrain {
    pub bytes: Buffer,
    pub admissions: Vec<NativeInputAdmission>,
    pub events: Vec<NativeInputEvent>,
}

/// A resize admitted to the native terminal/event boundary.
#[derive(Debug)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeResizeAck {
    pub columns: u32,
    pub rows: u32,
    pub sequence: String,
    pub woke: bool,
}
