//! Private Node-API entry surface for the SyTUI native session.
//!
//! This crate owns only the JavaScript-facing handle and error conversion. The
//! engine and terminal state remain behind that handle; protocol bytes are not
//! exposed here.

mod custom_paint;
mod custom_surface;
mod error;
mod motion;
mod pixel_surface;
#[cfg(target_os = "linux")]
mod sealed_executable;
mod session;
mod style_registry;
mod terminal;

use napi::Env;
use napi::bindgen_prelude::{Buffer, ExternalRef, Function, Object};
use napi_derive::napi;
use std::collections::{BTreeMap, BTreeSet};
use sytui_engine::{
    CellRole, CommittedFrame, CursorLocation, CursorShape, LayoutPlacement, LayoutRect,
    LayoutResult, MAX_STYLE_BUNDLE_BYTES, ScreenBuffer, ScreenCell, StyleBundle, UnicodeProfile,
    canonical_style_catalog,
};

pub use custom_paint::{
    NativeCustomPaintCellFallback, NativeCustomPaintColor, NativeCustomPaintFallback,
    NativeCustomPaintNode, NativeCustomPaintNodeRequest, NativeCustomPaintNodeValue,
    NativeCustomPaintPathCommand, NativeCustomPaintPayload, NativeCustomPaintPoint,
    NativeCustomPaintRect, NativeCustomPaintRegistration, NativeCustomPaintRegistrationInput,
    NativeCustomPaintRegistry, NativeCustomPaintSemantics, NativeCustomPaintUsage,
};
use custom_surface::native_custom_surface_output;
pub use custom_surface::{
    NativeCustomSurfaceCell, NativeCustomSurfaceCellOutput, NativeCustomSurfaceLimits,
    NativeCustomSurfacePoint, NativeCustomSurfaceRect, NativeCustomSurfaceRenderOutput,
    NativeCustomSurfaceRenderRequest, NativeCustomSurfaceRun, NativeCustomSurfaceRunOutput,
    NativeCustomSurfaceSpan, NativeCustomSurfaceStyle,
};
pub use error::{BindingError, BindingErrorKind, BindingResult};
pub use motion::{
    NativeMotionAnimation, NativeMotionAuthoring, NativeMotionColor,
    NativeMotionCommitAcknowledgement, NativeMotionCubicBezier, NativeMotionDiagnostic,
    NativeMotionFrame, NativeMotionKeyframe, NativeMotionKeyframes, NativeMotionLength,
    NativeMotionProperty, NativeMotionSemanticColor, NativeMotionStart, NativeMotionStartRequest,
    NativeMotionSteps, NativeMotionTimeline, NativeMotionTiming, NativeMotionTransition,
    NativeMotionTransitionTrack, NativeMotionValue,
};
use pixel_surface::{
    NativePixelSurfaceAdmission, NativePixelSurfaceAdmissionOutput, NativePixelSurfaceCapability,
    NativePixelSurfaceReceipt, NativePixelSurfaceRequest, NativePixelSurfaceSwapAcknowledgement,
};
#[cfg(target_os = "linux")]
pub use sealed_executable::{NativeSealedExecutable, create_sealed_executable};
pub use session::NativeSession;
use session::{CommitContext, InputDeadlineMetadata, NativeOutputChunkData, SemanticEvent};
#[cfg(test)]
pub(crate) use session::{OutputFailureHook, RenderDelayHook, WakeDispatchHook};
pub use style_registry::{
    NativeStyleColor, NativeStyleExtensionRange, NativeStyleInitialValue, NativeStyleLengthValue,
    NativeStyleProperty, NativeStylePropertyReference, NativeStyleRegistry,
    NativeStyleRegistryProvenance, NativeStyleRegistrySnapshot, NativeStyleSemanticColor,
    NativeStyleUtility, NativeStyleValueType, NativeStyleVariant, NativeStyleVariantSource,
};
#[cfg(test)]
pub(crate) use terminal::{OutputDelayHook, RestorationHook};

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
#[napi(object)]
pub struct CommitAck {
    pub accepted: bool,
    pub transaction: String,
    pub queued: u32,
    pub woke: bool,
}

/// Selects the native terminal boundary used by an opaque session.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeSessionOptions {
    /// Use a mode-free injected boundary when another host owns process stdio.
    pub headless: Option<bool>,
}

/// Immutable terminal facts captured before the native session admits frames.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeStyleBundleMetadata {
    pub revision: String,
    pub bytes: u32,
    pub input_identity: String,
}

/// Bounded output profile selected by the owning host for one native frame.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeOutputProfile {
    pub kind: String,
    pub name: Option<String>,
    pub color_depth: Option<String>,
    pub no_color: Option<bool>,
    pub osc8: Option<bool>,
}

/// One route-scoped capability observation carried across the native boundary.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeCapabilitySnapshot {
    /// Route kind selected by the owning host, when known.
    pub route: Option<String>,
    pub route_generation: String,
    pub evidence: Vec<NativeCapabilityEvidence>,
}

/// One generation-scoped node-local interaction-state observation carried
/// across a native commit boundary.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeStyleDataState {
    pub key: String,
    pub value: String,
}

/// One composed-screen point used by renderer-wide text selection.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeTextSelectionPoint {
    pub column: u32,
    pub row: u32,
}

/// Inclusive grapheme-safe renderer selection carried by a commit context.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeTerminalModes {
    pub alternate_screen: bool,
    pub bracketed_paste: bool,
    pub cursor: bool,
    pub mouse: bool,
}

/// Metadata binding an admitted mutation to the public scene that produced it.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeTargetBinding {
    pub public_node: String,
    pub native_node: String,
    pub generation: String,
}

/// A bounded overlay placement solved by the native layout engine.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeGeometryRect {
    pub column: i32,
    pub row: i32,
    pub width: u32,
    pub height: u32,
}

/// Scrollable extent and effective offset for one native placement.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeGeometrySize {
    pub width: u32,
    pub height: u32,
}

/// Native cell offset applied while laying out descendants.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeGeometryScroll {
    pub columns: u32,
    pub rows: u32,
}

/// Generation-checked native identity retained by an applied geometry map.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeGeometryTarget {
    pub node: String,
    pub generation: String,
    pub native_node: String,
}

/// Commit identity and viewport that produced one native geometry snapshot.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
pub struct NativeGeometryMask {
    pub bounds: NativeGeometryRect,
    pub depth: u32,
    pub shape_generation: String,
    pub data: Vec<u8>,
}

/// Receipt returned by the Rust-owned retained hit-test index.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
pub struct NativeFrameCursor {
    pub column: u32,
    pub row: u32,
    pub visible: bool,
    pub shape: String,
}

/// Content-bound visual evidence captured from one applied native frame.
#[derive(Debug, Clone)]
#[napi(object)]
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
    fn from_screen(screen: &ScreenBuffer, cursor: Option<CursorLocation>) -> BindingResult<Self> {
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
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
pub struct NativeSceneNodeSnapshot {
    pub id: String,
    pub kind: String,
    pub children: Vec<String>,
    pub text: Option<String>,
}

/// The retained scene after the native engine applied a commit.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeSceneSnapshot {
    pub root_id: Option<String>,
    pub nodes: Vec<NativeSceneNodeSnapshot>,
}

/// Authored utility classes observed by the native style boundary.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeStyleSnapshot {
    pub classes: Vec<String>,
}

/// Deterministic focus order observed from native retained style state.
#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeFocusSnapshot {
    pub focused_node_id: Option<String>,
    pub order: Vec<String>,
    pub scope: String,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeSemanticStateSnapshot {
    pub checked: Option<bool>,
    pub disabled: bool,
    pub expanded: Option<bool>,
    pub selected: bool,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeSemanticTextRange {
    pub start: u32,
    pub end: u32,
}

#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeSemanticTextProjection {
    pub node_id: String,
    pub order: u32,
    pub text: String,
}

#[derive(Debug, Clone)]
#[napi(object)]
pub struct NativeSemanticLiveUpdate {
    pub node_id: String,
    pub politeness: String,
    pub text: String,
}

/// Rust-owned accessibility projection for the committed retained scene.
#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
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
#[napi(object)]
pub struct NativeAuthoritySnapshot {
    pub scene: NativeSceneSnapshot,
    pub style: NativeStyleSnapshot,
    pub focus: NativeFocusSnapshot,
    pub semantic_snapshot: NativeSemanticSnapshot,
    pub input: Option<NativeInputObservation>,
    pub events: Vec<NativeEventObservation>,
}

/// A bounded byte range from one commit-framed native output record.
#[napi(object)]
pub struct NativeOutputChunk {
    pub bytes: Buffer,
    pub transaction: String,
    pub frame: String,
    pub root_epoch: String,
    pub offset: u32,
    pub total: u32,
}

fn native_output_chunk(chunk: NativeOutputChunkData) -> NativeOutputChunk {
    NativeOutputChunk {
        bytes: Buffer::from(chunk.bytes),
        transaction: chunk.transaction,
        frame: chunk.frame,
        root_epoch: chunk.root_epoch,
        offset: chunk.offset,
        total: chunk.total,
    }
}

fn native_input_deadline(metadata: InputDeadlineMetadata) -> NativeInputDeadline {
    NativeInputDeadline { pending: metadata.pending, generation: metadata.generation.to_string() }
}

/// A semantic native event awaiting host-side callback routing.
#[derive(Debug)]
#[napi(object)]
pub struct NativeEvent {
    pub kind: String,
    pub transaction: String,
    pub node_count: u32,
    pub applied: Option<NativeAppliedCommit>,
}

/// A bounded input drain with one admission watermark per semantic event.
#[derive(Debug)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeInputTarget {
    pub session: String,
    pub node: String,
    pub generation: String,
}

#[derive(Debug, Clone)]
#[napi(object)]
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
#[napi(object)]
pub struct NativeInputFeedAck {
    pub count: u32,
    pub admission_id: Option<String>,
}

#[derive(Debug)]
#[napi(object)]
pub struct NativeInputDeadline {
    pub pending: bool,
    pub generation: String,
}

#[napi(object)]
pub struct NativeInputDrain {
    pub bytes: Buffer,
    pub admissions: Vec<NativeInputAdmission>,
    pub events: Vec<NativeInputEvent>,
}

/// A resize admitted to the native terminal/event boundary.
#[derive(Debug)]
#[napi(object)]
pub struct NativeResizeAck {
    pub columns: u32,
    pub rows: u32,
    pub sequence: String,
    pub woke: bool,
}

impl From<SemanticEvent> for NativeEvent {
    fn from(event: SemanticEvent) -> Self {
        Self {
            kind: String::from("commit"),
            transaction: event.transaction.to_string(),
            node_count: u32::try_from(event.node_count).unwrap_or(u32::MAX),
            applied: None,
        }
    }
}

impl Default for NativeSession {
    fn default() -> Self {
        Self::new_handle()
    }
}

#[napi]
#[expect(
    clippy::needless_pass_by_value,
    reason = "Node-API methods own generated Buffer arguments at the host boundary."
)]
impl NativeSession {
    /// Creates an empty native session handle.
    #[napi(constructor)]
    pub fn new() -> Self {
        Self::new_handle()
    }

    /// Releases the native session after its worker, terminal, lease, and wake
    /// cleanup all complete.
    ///
    /// # Errors
    ///
    /// Returns a binding error when bounded worker or terminal cleanup is not
    /// complete; retry disposal after the reported prerequisite settles.
    #[napi]
    pub fn dispose(&self) -> napi::Result<()> {
        self.dispose_handle().map_err(Into::into)
    }

    /// Reports whether this handle has completed all native disposal cleanup.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn is_disposed(&self) -> napi::Result<bool> {
        self.is_disposed_handle().map_err(Into::into)
    }

    /// Accepts a bounded mutation batch without waiting for rendering.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the batch is malformed, over budget, or the session is closed.
    #[napi]
    pub fn commit(&self, bytes: Buffer) -> napi::Result<CommitAck> {
        self.commit_handle(bytes.as_ref()).map_err(Into::into)
    }

    /// Accepts one retained custom-paint attach, replacement, or removal.
    ///
    /// The raw request is preflighted before N-API materializes nested payload
    /// arrays or strings. The session then builds the canonical protocol tag
    /// 19 batch and submits it through the same worker and ordering boundary
    /// as ordinary mutation commits.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the request is malformed, over budget,
    /// belongs to another session, or the session is closed.
    #[expect(
        clippy::allow_attributes,
        reason = "The generated Node-API method needs this compatibility exception."
    )]
    #[allow(
        clippy::too_many_arguments,
        reason = "The Node-API positional signature carries the immutable scene commit context."
    )]
    #[napi]
    pub fn commit_custom_paint(
        &self,
        request: Object<'_>,
        session_generation: String,
        scene_revision: String,
        root_epoch: String,
        columns: u32,
        rows: u32,
        target_bindings: Option<Vec<NativeTargetBinding>>,
        frame: Option<String>,
        overlays: Option<Vec<NativeOverlay>>,
        color_depth: Option<String>,
        no_color: Option<bool>,
        profile: Option<NativeOutputProfile>,
        unicode_profile: Option<String>,
        capability_snapshot: Option<NativeCapabilitySnapshot>,
        style_states: Option<Vec<NativeStyleStateEvidence>>,
        selection: Option<NativeTextSelection>,
        reduced_motion: Option<bool>,
        modes: Option<NativeTerminalModes>,
        full_frame: Option<bool>,
        recovery_of_transaction: Option<String>,
    ) -> napi::Result<CommitAck> {
        self.ensure_custom_paint_available_handle().map_err(napi::Error::from)?;
        let raw = custom_paint::preflight_mutation(&request).map_err(napi::Error::from)?;
        let mutation = custom_paint::materialize_mutation(raw).map_err(napi::Error::from)?;
        self.commit_custom_paint_handle(
            mutation,
            CommitContext::from_napi(NativeCommitContext {
                session_generation,
                scene_revision,
                root_epoch,
                columns,
                rows,
                frame,
                target_bindings,
                overlays,
                color_depth,
                no_color,
                profile,
                unicode_profile,
                capability_snapshot,
                style_states,
                selection,
                reduced_motion,
                modes,
                full_frame,
                recovery_of_transaction,
            })
            .map_err(napi::Error::from)?,
        )
        .map_err(Into::into)
    }

    /// Accepts a mutation batch together with its public scene witness.
    /// Execution and output admission happen on the native worker; completed
    /// evidence is returned by `drain_events`.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the batch or scene witness is malformed,
    /// the queue is full, or the session is closed.
    #[expect(
        clippy::allow_attributes,
        reason = "The generated Node-API method needs this compatibility exception."
    )]
    #[allow(
        clippy::too_many_arguments,
        reason = "The Node-API positional signature carries the bounded context and target map."
    )]
    #[napi]
    pub fn commit_with_context(
        &self,
        bytes: Buffer,
        session_generation: String,
        scene_revision: String,
        root_epoch: String,
        columns: u32,
        rows: u32,
        target_bindings: Option<Vec<NativeTargetBinding>>,
        frame: Option<String>,
        overlays: Option<Vec<NativeOverlay>>,
        color_depth: Option<String>,
        no_color: Option<bool>,
        profile: Option<NativeOutputProfile>,
        unicode_profile: Option<String>,
        capability_snapshot: Option<NativeCapabilitySnapshot>,
        style_states: Option<Vec<NativeStyleStateEvidence>>,
        selection: Option<NativeTextSelection>,
        reduced_motion: Option<bool>,
        modes: Option<NativeTerminalModes>,
        full_frame: Option<bool>,
        recovery_of_transaction: Option<String>,
    ) -> napi::Result<CommitAck> {
        self.commit_with_context_handle(
            bytes.as_ref(),
            NativeCommitContext {
                session_generation,
                scene_revision,
                root_epoch,
                columns,
                rows,
                frame,
                target_bindings,
                overlays,
                color_depth,
                no_color,
                profile,
                unicode_profile,
                capability_snapshot,
                style_states,
                selection,
                reduced_motion,
                modes,
                full_frame,
                recovery_of_transaction,
            },
        )
        .map_err(Into::into)
    }

    /// Admits one typed style transition and returns its initial frame.
    ///
    /// The returned frame is not active until its owning mutation batch is
    /// accepted by [`Self::commit_motion_frame`]. Reduced or disabled motion
    /// never leaves a deadline behind.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the transition values, timing, or session
    /// owner cannot admit the request.
    #[napi]
    pub fn start_motion(
        &self,
        request: NativeMotionStartRequest,
    ) -> napi::Result<Option<NativeMotionStart>> {
        self.start_motion_handle(request).map_err(Into::into)
    }

    /// Drains due Rust-sampled transition frames.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or a sampled value
    /// violates its compiled property contract.
    #[napi]
    pub fn poll_motion(&self, maximum: u32) -> napi::Result<Vec<NativeMotionFrame>> {
        self.poll_motion_handle(maximum).map_err(Into::into)
    }

    /// Returns the absolute monotonic deadline for the next motion frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or unavailable.
    #[napi]
    pub fn next_motion_wake(&self) -> napi::Result<Option<String>> {
        self.next_motion_wake_handle().map_err(Into::into)
    }

    /// Returns the relative delay to the next motion frame deadline.
    #[napi]
    pub fn motion_wake_delay_micros(&self) -> napi::Result<Option<String>> {
        self.motion_wake_delay_micros_handle().map_err(Into::into)
    }

    /// Returns the number of native transitions retained by this session.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is disposed or unavailable.
    #[napi]
    pub fn pending_motion(&self) -> napi::Result<u32> {
        self.pending_motion_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("native motion owner length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Settles the exact native commit carrying one sampled frame.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the frame or commit witness is malformed,
    /// stale, or belongs to another session.
    #[napi]
    pub fn commit_motion_frame(
        &self,
        identity: String,
        generation: String,
        sequence: String,
        transaction: String,
        accepted: bool,
    ) -> napi::Result<NativeMotionCommitAcknowledgement> {
        self.commit_motion_frame_handle(&identity, &generation, &sequence, &transaction, accepted)
            .map_err(Into::into)
    }

    /// Cancels one transition issue and its pending native wake.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the frame identity or generation is
    /// malformed or stale.
    #[napi]
    pub fn cancel_motion(&self, identity: String, generation: String) -> napi::Result<bool> {
        self.cancel_motion_handle(&identity, &generation).map_err(Into::into)
    }

    /// Measures, wraps, clips, and admits one custom surface through the
    /// native Unicode engine.
    ///
    /// The request contains semantic content only. The returned record is a
    /// native receipt and is intentionally separate from the public scene
    /// snapshot assembled by the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the request is malformed, over budget, or
    /// the session is closed.
    #[napi]
    pub fn render_custom_surface(
        &self,
        request: NativeCustomSurfaceRenderRequest,
    ) -> napi::Result<NativeCustomSurfaceRenderOutput> {
        let input = request.into_engine().map_err(napi::Error::from)?;
        self.render_custom_surface_handle(input)
            .map_err(napi::Error::from)
            .and_then(|output| native_custom_surface_output(output).map_err(napi::Error::from))
    }

    /// Returns the native Kitty pixel-surface capability witness.
    #[napi]
    pub fn pixel_surface_capability(&self) -> napi::Result<NativePixelSurfaceCapability> {
        self.pixel_surface_capability_handle().map_err(Into::into)
    }

    /// Returns the aggregate native pixel-surface resident-byte limit.
    #[napi]
    pub fn pixel_surface_max_resident_bytes(&self) -> napi::Result<u32> {
        self.pixel_surface_max_resident_bytes_handle().map_err(Into::into)
    }

    /// Admits one native-owned RGBA pixel surface.
    #[napi]
    pub fn admit_pixel_surface(
        &self,
        env: Env,
        request: NativePixelSurfaceRequest,
    ) -> napi::Result<NativePixelSurfaceAdmissionOutput> {
        native_pixel_surface_admission(
            &env,
            self.admit_pixel_surface_handle(request).map_err(napi::Error::from)?,
        )
    }

    /// Prepares a replacement while retaining the current native owner.
    #[napi]
    pub fn prepare_replace_pixel_surface(
        &self,
        env: Env,
        current: ExternalRef<NativePixelSurfaceReceipt>,
        request: NativePixelSurfaceRequest,
    ) -> napi::Result<NativePixelSurfaceAdmissionOutput> {
        native_pixel_surface_admission(
            &env,
            self.prepare_replace_pixel_surface_handle(&current, request)
                .map_err(napi::Error::from)?,
        )
    }

    /// Commits a previously prepared replacement and returns its native swap witness.
    #[napi]
    pub fn commit_pixel_surface_replacement(
        &self,
        current: ExternalRef<NativePixelSurfaceReceipt>,
        replacement: ExternalRef<NativePixelSurfaceReceipt>,
    ) -> napi::Result<NativePixelSurfaceSwapAcknowledgement> {
        self.commit_pixel_surface_replacement_handle(&current, &replacement).map_err(Into::into)
    }

    /// Releases one native-owned pixel surface and returns a cleanup receipt.
    #[napi]
    pub fn cleanup_pixel_surface(
        &self,
        env: Env,
        receipt: ExternalRef<NativePixelSurfaceReceipt>,
    ) -> napi::Result<ExternalRef<NativePixelSurfaceReceipt>> {
        let cleanup = self.cleanup_pixel_surface_handle(&receipt).map_err(napi::Error::from)?;
        ExternalRef::new(&env, cleanup)
    }

    /// Aborts one prepared native pixel-surface replacement.
    #[napi]
    pub fn abort_pixel_surface(
        &self,
        receipt: ExternalRef<NativePixelSurfaceReceipt>,
    ) -> napi::Result<()> {
        self.abort_pixel_surface_handle(&receipt).map_err(Into::into)
    }

    /// Drains at most the requested number of completed semantic events.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn drain_events(&self, maximum: u32) -> napi::Result<Vec<NativeEvent>> {
        self.drain_events_handle(maximum).map_err(Into::into)
    }

    /// Returns the transaction for the most recently drained commit failure.
    ///
    /// The host uses this one-shot witness to settle the admission that
    /// failed before it could produce a semantic event while preserving later
    /// queued work for recovery.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the session is closed.
    #[napi]
    pub fn failed_commit_transaction(&self) -> napi::Result<Option<String>> {
        self.failed_commit_transaction_handle().map_err(Into::into)
    }

    /// Reports whether the most recently drained commit failure requires a
    /// full-frame recovery before native output can resume.
    ///
    /// The transaction witness returned by `failed_commit_transaction` also
    /// consumes this failure record.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the session is closed.
    #[napi]
    pub fn failed_commit_requires_recovery(&self) -> napi::Result<bool> {
        self.failed_commit_requires_recovery_handle().map_err(Into::into)
    }

    /// Returns the live transaction barrier while native output is
    /// desynchronized without consuming the completed failure witness. Hosts
    /// use this to retain work admitted between the failure wake and recovery.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the session is closed.
    #[napi]
    pub fn output_recovery_transaction(&self) -> napi::Result<Option<String>> {
        self.output_recovery_transaction_handle().map_err(Into::into)
    }

    /// Admits bounded terminal input without invoking JavaScript callbacks.
    ///
    /// # Errors
    ///
    /// Returns a binding error when input exceeds the parser bound or the session is closed.
    #[napi]
    pub fn feed_input(&self, bytes: Buffer) -> napi::Result<u32> {
        self.feed_input_handle(bytes.as_ref()).map_err(Into::into)
    }

    /// Admits bounded terminal input and returns its native admission id with
    /// the event count, so a wake cannot race publication of commit evidence.
    ///
    /// # Errors
    ///
    /// Returns a binding error when input exceeds the parser bound or the
    /// session is closed.
    #[napi]
    pub fn feed_input_with_admission(&self, bytes: Buffer) -> napi::Result<NativeInputFeedAck> {
        self.feed_input_with_admission_handle(bytes.as_ref())
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Returns the Rust-owned pending parser deadline generation.
    #[napi]
    pub fn pending_input_deadline(&self) -> napi::Result<NativeInputDeadline> {
        self.pending_input_deadline_handle().map(native_input_deadline).map_err(Into::into)
    }

    /// Advances one still-current pending parser deadline generation.
    #[napi]
    pub fn advance_input(&self, generation: String) -> napi::Result<NativeInputFeedAck> {
        self.advance_input_handle(&generation)
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Admits one native end-of-input record without invoking JavaScript callbacks.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the session is closed or the native queue is full.
    #[napi]
    pub fn eof(&self) -> napi::Result<NativeInputFeedAck> {
        self.eof_handle()
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Admits one normalized process signal without fabricating terminal bytes.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the signal is unsupported, the session is closed, or the
    /// native queue is full.
    #[napi]
    pub fn signal(&self, signal: String) -> napi::Result<NativeInputFeedAck> {
        self.signal_handle(&signal)
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Admits one bounded host-native IME composition phase.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the phase, cursor, or text is invalid, the session is closed,
    /// or the native queue is full.
    #[napi]
    pub fn composition(
        &self,
        phase: String,
        preedit: String,
        cursor: u32,
    ) -> napi::Result<NativeInputFeedAck> {
        self.composition_handle(&phase, preedit, cursor)
            .map(|acknowledgement| NativeInputFeedAck {
                count: acknowledgement.count,
                admission_id: acknowledgement.admission_id,
            })
            .map_err(Into::into)
    }

    /// Drains protocol-encoded terminal events in sequence order.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn drain_input_events(&self, maximum: u32) -> napi::Result<Buffer> {
        self.drain_input_events_handle(maximum).map(Buffer::from).map_err(Into::into)
    }

    /// Drains input bytes together with the native admission watermark for
    /// every event, preserving mixed input and resize order.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the drain limit is invalid or the session
    /// is closed.
    #[napi]
    pub fn drain_input_events_with_provenance(
        &self,
        maximum: u32,
    ) -> napi::Result<NativeInputDrain> {
        self.drain_input_events_with_provenance_handle(maximum)
            .map(|drain| NativeInputDrain {
                bytes: Buffer::from(drain.bytes),
                admissions: drain
                    .admissions
                    .into_iter()
                    .map(|admission| NativeInputAdmission {
                        sequence: admission.sequence,
                        admission_id: admission.admission_id,
                        transaction: admission.transaction,
                        scene_revision: admission.scene_revision,
                        root_epoch: admission.root_epoch,
                    })
                    .collect(),
                events: drain
                    .events
                    .into_iter()
                    .map(|event| NativeInputEvent {
                        sequence: event.sequence,
                        route_generation: event.route_generation,
                        kind: event.kind,
                        target: event.target.map(|target| NativeInputTarget {
                            session: target.session,
                            node: target.node,
                            generation: target.generation,
                        }),
                        hit_test_present: event.hit_test_present,
                        hit_test: event.hit_test,
                        pointer_id: event.pointer_id,
                        key: event.key,
                        modifiers: event.modifiers,
                        event_type: event.event_type,
                        shifted_key: event.shifted_key,
                        base_layout_key: event.base_layout_key,
                        text: event.text,
                        action: event.action,
                        button: event.button,
                        column: event.column,
                        row: event.row,
                        delta: event.delta,
                        delta_column: event.delta_column,
                        focused: event.focused,
                        reply_kind: event.reply_kind,
                        command: event.command,
                        payload: event.payload,
                        control_kind: event.control_kind,
                        recognized: event.recognized,
                        columns: event.columns,
                        rows: event.rows,
                        signal: event.signal,
                        composition: event.composition,
                        preedit: event.preedit,
                        composition_cursor: event.composition_cursor,
                        error_code: event.error_code,
                        error_class: event.error_class,
                        terminal_outcome: event.terminal_outcome,
                        retryability: event.retryability,
                        expected: event.expected,
                        received: event.received,
                        remedy: event.remedy,
                    })
                    .collect(),
            })
            .map_err(Into::into)
    }

    /// Returns the number of terminal events waiting for the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi]
    pub fn pending_input_events(&self) -> napi::Result<u32> {
        self.pending_input_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("input event queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Admits a bounded terminal resize and queues its semantic event.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the dimensions are invalid or the session is closed.
    #[napi]
    pub fn resize(&self, columns: u32, rows: u32) -> napi::Result<NativeResizeAck> {
        self.resize_handle(columns, rows).map_err(Into::into)
    }

    /// Drains at most the requested number of encoded terminal bytes.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native output state cannot be read.
    #[napi]
    pub fn drain_output(&self, maximum: u32) -> napi::Result<Buffer> {
        self.drain_output_handle(maximum).map(Buffer::from).map_err(Into::into)
    }

    /// Peeks at the next commit-framed output record without consuming it.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session is disposed, its
    /// output is desynchronized, or the record metadata cannot be represented
    /// by the Node-API integer range.
    #[napi]
    pub fn peek_output_with_provenance(&self) -> napi::Result<Option<NativeOutputChunk>> {
        self.peek_output_with_provenance_handle()
            .map(|chunk| chunk.map(native_output_chunk))
            .map_err(Into::into)
    }

    /// Drains bytes only from the next commit-framed output record.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session is disposed, its
    /// output is desynchronized, or the requested range is invalid.
    #[napi]
    pub fn drain_output_with_provenance(
        &self,
        maximum: u32,
    ) -> napi::Result<Option<NativeOutputChunk>> {
        self.drain_output_with_provenance_handle(maximum)
            .map(|chunk| chunk.map(native_output_chunk))
            .map_err(Into::into)
    }

    /// Reports encoded output waiting for the terminal adapter.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi]
    pub fn pending_output(&self) -> napi::Result<u32> {
        self.pending_output_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("terminal output queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Returns the most recently assembled frame revision, if any.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn last_frame_revision(&self) -> napi::Result<Option<String>> {
        self.last_frame_revision_handle()
            .map(|revision| revision.map(|value| value.to_string()))
            .map_err(Into::into)
    }

    /// Returns the most recently applied commit witness, if any.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read.
    #[napi]
    pub fn last_applied_commit(&self) -> napi::Result<Option<NativeAppliedCommit>> {
        self.last_applied_commit_handle().map_err(Into::into)
    }

    /// Returns immutable terminal facts captured before the first frame.
    ///
    /// Headless sessions return a headless observation without color proof;
    /// physical sessions return the platform-owned color depth instead of an
    /// ambient host hint.
    #[napi]
    pub fn terminal_observation(&self) -> napi::Result<Option<NativeTerminalObservation>> {
        self.terminal_observation_handle().map_err(Into::into)
    }

    /// Resolves one terminal cell through the current Rust-owned hit-test map.
    ///
    /// `pointer_id` is optional for an uncaptured query and uses the native
    /// capture state when supplied.
    #[napi]
    pub fn hit_test(
        &self,
        column: u32,
        row: u32,
        pointer_id: Option<String>,
    ) -> napi::Result<Option<NativeHitTestReceipt>> {
        self.hit_test_handle(column, row, pointer_id.as_deref()).map_err(Into::into)
    }

    /// Returns the latest bounded Rust-owned retained-tree and interaction
    /// observables without exposing the mutable engine handle.
    ///
    /// # Errors
    ///
    /// Returns an error after disposal or when the native session state lock
    /// is poisoned.
    #[napi]
    pub fn snapshot(&self) -> napi::Result<Option<NativeAuthoritySnapshot>> {
        self.authority_snapshot_handle().map_err(Into::into)
    }

    /// Returns the number of empty-to-nonempty queue wake transitions.
    #[napi]
    pub fn wake_count(&self) -> i64 {
        i64::try_from(self.wake_count_handle()).unwrap_or(i64::MAX)
    }

    /// Reports the number of semantic events waiting for the host.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native queue state cannot be read.
    #[napi]
    pub fn pending_events(&self) -> napi::Result<u32> {
        self.pending_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("event queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Reports the number of commit completions ready for bounded draining.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the ready queue length exceeds the Node-API range.
    #[napi]
    pub fn pending_ready_events(&self) -> napi::Result<u32> {
        self.pending_ready_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("ready event queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Waits for the exact commit transaction to become drainable, using the
    /// native worker condition variable and a bounded monotonic deadline.
    /// This compatibility method is intentionally synchronous; production
    /// hosts use the wake-driven asynchronous scheduler instead.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the transaction is malformed or the native
    /// session state cannot be read.
    #[napi]
    pub fn wait_for_commit(&self, transaction: String) -> napi::Result<bool> {
        self.wait_for_commit_handle(&transaction).map_err(Into::into)
    }

    /// Reports the number of input completions ready for bounded draining.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the native session state cannot be read or
    /// the ready queue length exceeds the Node-API range.
    #[napi]
    pub fn pending_ready_input_events(&self) -> napi::Result<u32> {
        self.pending_ready_input_events_handle()
            .and_then(|count| {
                u32::try_from(count).map_err(|_| {
                    BindingError::internal("ready input queue length exceeds Node-API range")
                })
            })
            .map_err(Into::into)
    }

    /// Installs or clears the payload-free event-loop wake handler.
    ///
    /// # Errors
    ///
    /// Returns a binding error when the handler cannot be registered.
    #[napi]
    pub fn set_wake_handler(&self, function: Option<Function<'_, (), ()>>) -> napi::Result<()> {
        self.set_wake_handler_handle(function)
    }
}

fn native_pixel_surface_admission(
    env: &Env,
    value: NativePixelSurfaceAdmission,
) -> napi::Result<NativePixelSurfaceAdmissionOutput> {
    Ok(NativePixelSurfaceAdmissionOutput {
        receipt: ExternalRef::new(env, value.receipt)?,
        output: value.output,
    })
}

/// Creates an opaque native session handle without exposing native state.
#[napi]
pub fn create(options: Option<NativeSessionOptions>) -> NativeSession {
    if options.is_some_and(|options| options.headless == Some(true)) {
        NativeSession::new_headless_handle()
    } else {
        NativeSession::new_handle()
    }
}

/// Validates one embedded style bundle through the canonical Rust decoder and
/// the current runtime catalog before a host admits it.
///
/// # Errors
///
/// Returns a binding error when the bytes exceed the bundle bound, fail
/// structural decoding, or do not match the current style catalog.
#[napi]
pub fn validate_style_bundle(bytes: Buffer) -> napi::Result<NativeStyleBundleMetadata> {
    let bytes: Vec<u8> = bytes.into();
    if bytes.len() > MAX_STYLE_BUNDLE_BYTES {
        return Err(BindingError::invalid_input("style bundle exceeds its byte limit").into());
    }
    let bundle = StyleBundle::from_bytes(&bytes)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    let catalog = canonical_style_catalog().map_err(|error| {
        BindingError::internal(format!("canonical style catalog is unavailable: {error}"))
    })?;
    bundle
        .validate_against(catalog)
        .map_err(|error| BindingError::invalid_input(error.to_string()))?;
    let bytes = u32::try_from(bytes.len())
        .map_err(|_| BindingError::internal("style bundle size exceeds Node-API range"))?;
    Ok(NativeStyleBundleMetadata {
        revision: bundle.revision().to_string(),
        bytes,
        input_identity: format!("{:016x}", bundle.input_identity().digest()),
    })
}

#[cfg(test)]
mod tests {
    use std::{
        collections::BTreeSet,
        panic::{AssertUnwindSafe, catch_unwind},
        sync::{
            Arc, Barrier, Mutex,
            atomic::{AtomicBool, AtomicU64, Ordering},
        },
    };

    use super::custom_paint::NativeCustomPaintMutation;
    use super::{BindingError, BindingErrorKind, NativeSession};
    use napi::{Error as NapiError, Status};
    use sytui_engine::{
        CustomSurfaceCellInput, CustomSurfaceLimits, CustomSurfacePoint, CustomSurfaceRect,
        CustomSurfaceRenderInput, DEFAULT_UNICODE_PROFILE, Engine, LayoutPlacement, LayoutRect,
        LayoutResult, LayoutScroll, LayoutSize, LayoutViewport,
    };
    use sytui_protocol::{
        BoundedText, CURRENT_CUSTOM_PAINT_REVISION, CURRENT_PROTOCOL_REVISION, ClipRect,
        CustomPaintCellFallback, CustomPaintColor, CustomPaintFallback, CustomPaintNodeValue,
        CustomPaintPayload, CustomPaintSemanticRole, CustomPaintSemantics, EventBatch, HostHandle,
        MAX_PENDING_COMMITS, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
        PropertyValue, SemanticEvent, SessionId, TransactionId,
    };

    #[test]
    fn creates_an_opaque_handle_in_the_active_state() {
        let session = NativeSession::new_headless_handle();

        assert!(!session.is_disposed_handle().expect("state lock"));
    }

    #[test]
    fn headless_observation_keeps_color_unknown_without_explicit_profile() {
        let session = NativeSession::new_headless_handle();
        let observation = session
            .terminal_observation_handle()
            .expect("observation lock")
            .expect("worker observation");

        assert!(observation.headless);
        assert_eq!(observation.color_depth, None);
        assert!(!observation.input_is_terminal);
        assert!(!observation.output_is_terminal);
    }

    #[test]
    fn native_frame_preserves_source_owner_and_hashes_owner_identity() {
        fn frame(owner: u64) -> super::NativeFrameSnapshot {
            let child = handle(owner);
            let batch = MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::CreateText {
                        handle: child,
                        parent: handle(1),
                        text: BoundedText::try_from_str("x", sytui_protocol::MAX_TEXT_BYTES)
                            .expect("text"),
                    },
                    Mutation::Append { parent: handle(1), child },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch");
            let mut engine = Engine::new();
            engine.apply_batch(&batch).expect("batch applies");
            let committed = engine.commit_frame(1).expect("frame");
            let screen = committed.screen();
            super::NativeFrameSnapshot::from_screen(screen, None).expect("native frame")
        }

        let first = frame(41);
        let second = frame(42);

        assert_eq!(first.unicode_profile, "sytui-unicode-17-narrow-v1");
        assert_eq!(first.spans[0].source_node.as_deref(), Some("41"));
        assert_eq!(second.spans[0].source_node.as_deref(), Some("42"));
        assert_ne!(first.frame_hash, second.frame_hash);
    }

    #[test]
    fn exported_create_and_dispose_surface_round_trips_the_handle() {
        let session = super::create(Some(super::NativeSessionOptions { headless: Some(true) }));

        assert!(!session.is_disposed().expect("new handle state is readable"));
        session.dispose().expect("first disposal succeeds");
        assert!(session.is_disposed().expect("disposed handle state is readable"));
    }

    #[test]
    fn worker_startup_failure_is_recorded_before_work_can_be_admitted() {
        let startup_error = BindingError::internal("injected native worker startup failure");
        let session = NativeSession::with_event_limit_and_startup_error(2, startup_error.clone());

        assert_eq!(
            session.commit_handle(&batch(1)).expect_err("failed worker rejects commit"),
            startup_error
        );
        assert_eq!(session.pending_ready_events_handle().expect("startup failure is ready"), 1);
        assert_eq!(
            session.drain_events_handle(2).expect_err("startup failure is reported"),
            startup_error
        );
        assert_eq!(
            session.pending_ready_events_handle().expect("startup failure consumed once"),
            0
        );
        assert!(
            session.drain_events_handle(1).expect("empty failed queue is nonblocking").is_empty()
        );
    }

    #[test]
    fn disposal_is_explicit_and_repeated_disposal_is_idempotent() {
        let session = NativeSession::new_headless_handle();

        session.dispose_handle().expect("first dispose succeeds");
        assert!(session.is_disposed_handle().expect("state lock"));
        session.dispose_handle().expect("second dispose is a no-op");
    }

    #[test]
    fn concurrent_disposal_is_idempotent_and_closes_operational_calls() {
        let session = Arc::new(NativeSession::new_headless_handle());
        let barrier = Arc::new(Barrier::new(9));
        let workers = (0..8)
            .map(|_| {
                let session = Arc::clone(&session);
                let barrier = Arc::clone(&barrier);
                std::thread::spawn(move || {
                    barrier.wait();
                    session.dispose_handle()
                })
            })
            .collect::<Vec<_>>();
        barrier.wait();

        for worker in workers {
            worker.join().expect("disposal worker does not panic").expect("disposal succeeds");
        }
        assert!(session.is_disposed_handle().expect("state lock"));
        session.dispose_handle().expect("repeated dispose is a no-op");
        assert_eq!(
            session.pending_events_handle().expect_err("disposed operation must fail").kind(),
            BindingErrorKind::InvalidState
        );
    }

    #[test]
    fn maps_typed_errors_to_stable_node_api_status_and_reason() {
        let error: NapiError = BindingError::invalid_input("malformed call").into();

        assert_eq!(error.status, Status::InvalidArg);
        assert_eq!(error.reason, "SYTUI_NAPI_INVALID_INPUT: malformed call");
    }

    #[test]
    fn maps_engine_custom_surface_errors_to_stable_node_api_codes() {
        let session = NativeSession::new_headless_handle();
        let error = session
            .render_custom_surface_handle(CustomSurfaceRenderInput {
                columns: 20,
                rows: 1,
                clip: CustomSurfaceRect { column: 0, row: 0, width: 20, height: 1 },
                origin: CustomSurfacePoint { column: 0, row: 0 },
                profile: String::from(DEFAULT_UNICODE_PROFILE.id),
                cells: vec![CustomSurfaceCellInput {
                    column: 0,
                    row: 0,
                    text: String::from("ab"),
                    text_utf16: "ab".encode_utf16().collect(),
                    style: None,
                    semantic_owner: None,
                    hit_owner: None,
                }],
                runs: Vec::new(),
                limits: CustomSurfaceLimits {
                    max_cells: 32,
                    max_output_spans: 64,
                    max_runs: 32,
                    max_text_bytes: 1024,
                    max_text_units: 1024,
                },
            })
            .expect_err("engine shape failure");
        assert_eq!(error.code(), "cell_surface.invalid_shape");

        let napi_error: NapiError = error.into();
        assert_eq!(napi_error.status, Status::InvalidArg);
        assert!(napi_error.reason.starts_with("cell_surface.invalid_shape: "));
        session.dispose_handle().expect("dispose custom surface test session");
    }

    #[test]
    fn handle_state_can_be_shared_without_exposing_native_values() {
        fn assert_send_sync<T: Send + Sync>() {}

        assert_send_sync::<NativeSession>();
    }

    fn batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![Mutation::Commit {
                transaction: TransactionId::new(transaction).expect("transaction"),
            }],
        )
        .expect("valid batch")
        .encode()
        .expect("encoded batch")
    }

    const MAX_WORKER_YIELDS: usize = 100_000;

    fn drain_ready_events(session: &NativeSession, maximum: u32) -> Vec<super::NativeEvent> {
        wait_for_ready_events(session);
        session.drain_events_handle(maximum).expect("ready event drain")
    }

    fn wait_for_ready_events(session: &NativeSession) {
        wait_for_ready_events_count(session, 1);
    }

    fn wait_for_ready_events_count(session: &NativeSession, count: usize) {
        for _ in 0..MAX_WORKER_YIELDS {
            if session.pending_ready_events_handle().expect("ready event query") >= count {
                return;
            }
            std::thread::yield_now();
        }
        panic!("native worker did not publish commit completion");
    }

    fn drain_ready_input(session: &NativeSession, maximum: u32) -> super::session::InputDrain {
        let count = usize::try_from(maximum).unwrap_or(usize::MAX);
        if count > 0 {
            wait_for_ready_input_count(session, count);
        }
        session.drain_input_events_with_provenance_handle(maximum).expect("ready input drain")
    }

    fn wait_for_ready_input_count(session: &NativeSession, count: usize) {
        for _ in 0..MAX_WORKER_YIELDS {
            if session.pending_ready_input_events_handle().expect("ready input query") >= count {
                return;
            }
            std::thread::yield_now();
        }
        panic!(
            "native worker did not publish input completion (ready={}, pending={})",
            session.pending_ready_input_events_handle().unwrap_or(usize::MAX),
            session.pending_input_events_handle().unwrap_or(usize::MAX)
        );
    }

    fn wait_for_wake_count(wake_count: &AtomicU64, count: u64) {
        for _ in 0..MAX_WORKER_YIELDS {
            if wake_count.load(Ordering::Acquire) >= count {
                return;
            }
            std::thread::yield_now();
        }
        panic!(
            "native worker did not dispatch wake (actual={}, expected={count})",
            wake_count.load(Ordering::Acquire)
        );
    }

    fn handle(node: u64) -> HostHandle {
        handle_with_generation(node, 1)
    }

    fn handle_with_generation(node: u64, generation: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(generation).expect("generation"),
        )
    }

    fn root_batch(transaction: u64) -> Vec<u8> {
        root_batch_with_generation(transaction, 1)
    }

    fn root_batch_with_generation(transaction: u64, generation: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid root batch")
        .encode()
        .expect("encoded root batch")
    }

    fn replacement_root_batch(transaction: u64, generation: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::Delete { handle: handle_with_generation(1, generation - 1) },
                Mutation::CreateRoot { handle: handle_with_generation(1, generation) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid replacement root batch")
        .encode()
        .expect("encoded replacement root batch")
    }

    fn invalid_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid protocol batch")
        .encode()
        .expect("encoded batch")
    }

    fn invalid_after_root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateView { handle: handle(2), parent: handle(99) },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid protocol batch")
        .encode()
        .expect("encoded batch")
    }

    fn child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid child batch")
        .encode()
        .expect("encoded child batch")
    }

    fn update_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText {
                    handle: handle(2),
                    text: BoundedText::try_from_str("updated", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("updated text"),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid update batch")
        .encode()
        .expect("encoded update batch")
    }

    fn replacement_child_batch(transaction: u64, generation: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::Delete { handle: handle_with_generation(2, generation - 1) },
                Mutation::CreateText {
                    handle: handle_with_generation(2, generation),
                    parent: handle(1),
                    text: BoundedText::try_from_str("replacement", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("replacement text"),
                },
                Mutation::Append {
                    parent: handle(1),
                    child: handle_with_generation(2, generation),
                },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("replacement child batch")
        .encode()
        .expect("encoded replacement child batch")
    }

    fn recovery_child_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateText {
                    handle: handle_with_generation(3, 2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("recovered", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("recovery text"),
                },
                Mutation::Append { parent: handle(1), child: handle_with_generation(3, 2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("recovery child batch")
        .encode()
        .expect("encoded recovery child batch")
    }

    fn full_frame_context(
        scene_revision: &str,
        root_epoch: &str,
        columns: u32,
        rows: u32,
    ) -> super::NativeCommitContext {
        super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from(scene_revision),
            root_epoch: String::from(root_epoch),
            columns,
            rows,
            frame: None,
            unicode_profile: None,
            style_states: None,
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: Some(true),
            recovery_of_transaction: Some(String::from("2")),
            selection: None,
        }
    }

    fn custom_paint_context() -> super::session::CommitContext {
        super::session::CommitContext::from_napi(super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from("0"),
            root_epoch: String::from("0"),
            columns: 80,
            rows: 24,
            frame: None,
            style_states: None,
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
            selection: None,
        })
        .expect("custom paint context")
    }

    fn assert_recovery_rejects_input_and_controls(session: &NativeSession) {
        let expected = super::BindingError::invalid_state(
            "native terminal output is desynchronized; submit a full-frame recovery commit",
        );
        assert_eq!(session.feed_input_handle(b"control").expect_err("input is rejected"), expected);
        assert_eq!(session.eof_handle().expect_err("EOF is rejected"), expected);
        assert_eq!(session.signal_handle("interrupt").expect_err("signal is rejected"), expected);
        assert_eq!(
            session
                .composition_handle("start", String::from("draft"), 0)
                .expect_err("composition is rejected"),
            expected
        );
        assert_eq!(session.resize_handle(60, 20).expect_err("resize is rejected"), expected);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
        assert_eq!(session.pending_ready_input_events_handle().expect("input remains hidden"), 0);
        assert!(session.drain_input_events_with_provenance_handle(2).is_err());
    }

    fn interactive_root_batch(transaction: u64) -> Vec<u8> {
        MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::SetStyle {
                    handle: handle(1),
                    name: BoundedText::try_from_str("width", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("width style"),
                    value: PropertyValue::Text(
                        BoundedText::try_from_str("cells:8", sytui_protocol::MAX_TEXT_BYTES)
                            .expect("width value"),
                    ),
                },
                Mutation::SetStyle {
                    handle: handle(1),
                    name: BoundedText::try_from_str("height", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("height style"),
                    value: PropertyValue::Integer(4),
                },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("ready", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::Commit {
                    transaction: TransactionId::new(transaction).expect("transaction"),
                },
            ],
        )
        .expect("valid interactive root batch")
        .encode()
        .expect("encoded interactive root batch")
    }

    #[derive(Clone, Copy)]
    enum InterleavingOperation {
        Commit,
        Drain,
        ReplaceA,
        ReplaceB,
        Dispose,
    }

    fn bounded_interleaving(sequence: usize) -> [InterleavingOperation; 5] {
        let mut value = sequence;
        std::array::from_fn(|_| {
            let operation = value % 5;
            value /= 5;
            match operation {
                0 => InterleavingOperation::Commit,
                1 => InterleavingOperation::Drain,
                2 => InterleavingOperation::ReplaceA,
                3 => InterleavingOperation::ReplaceB,
                _ => InterleavingOperation::Dispose,
            }
        })
    }

    #[expect(
        clippy::too_many_lines,
        reason = "The deterministic interleaving oracle keeps each state transition visible in one test."
    )]
    fn run_bounded_interleaving(sequence: usize) {
        let session = NativeSession::with_event_limit(3);
        let wake_a = Arc::new(AtomicU64::new(0));
        let wake_b = Arc::new(AtomicU64::new(0));
        session.replace_test_wake_handler(Arc::clone(&wake_a)).expect("initial test wake handler");

        let mut disposed = false;
        let mut pending = Vec::new();
        let mut expected_wakes = 0;
        let mut expected_handler = 0;
        let mut expected_handler_wakes = [0_u64, 0_u64];

        for (step, operation) in bounded_interleaving(sequence).into_iter().enumerate() {
            match operation {
                InterleavingOperation::Commit => {
                    let transaction = sequence as u64 * 5 + step as u64 + 1;
                    let result = session.commit_handle(&batch(transaction));
                    if disposed {
                        assert_eq!(
                            result.expect_err("disposed commit must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else if pending.len() == 3 {
                        assert_eq!(
                            result.expect_err("full queue commit must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else {
                        let acknowledgement = result.expect("commit accepted");
                        let woke = pending.is_empty();
                        assert!(acknowledgement.accepted);
                        assert_eq!(acknowledgement.transaction, transaction.to_string());
                        assert_eq!(
                            usize::try_from(acknowledgement.queued).unwrap_or(usize::MAX),
                            pending.len() + 1
                        );
                        assert_eq!(acknowledgement.woke, woke);
                        pending.push(transaction);
                        if woke {
                            expected_wakes += 1;
                            expected_handler_wakes[expected_handler] += 1;
                        }
                    }
                }
                InterleavingOperation::Drain => {
                    let maximum = u32::try_from(step % 3).unwrap_or(0);
                    if disposed {
                        let result = session.drain_events_handle(maximum);
                        assert_eq!(
                            result.expect_err("disposed drain must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else {
                        let count =
                            usize::try_from(maximum).unwrap_or(usize::MAX).min(pending.len());
                        if count > 0 {
                            wait_for_ready_events_count(&session, count);
                        }
                        let mut events =
                            session.drain_events_handle(maximum).expect("drain accepted");
                        assert_eq!(events.len(), count);
                        for expected_transaction in pending.drain(..count) {
                            let event = events.remove(0);
                            assert_eq!(event.transaction, expected_transaction.to_string());
                            assert_eq!(event.node_count, 0);
                        }
                    }
                }
                InterleavingOperation::ReplaceA | InterleavingOperation::ReplaceB => {
                    let replacement = match operation {
                        InterleavingOperation::ReplaceA => Arc::clone(&wake_a),
                        InterleavingOperation::ReplaceB => Arc::clone(&wake_b),
                        InterleavingOperation::Commit
                        | InterleavingOperation::Drain
                        | InterleavingOperation::Dispose => unreachable!(),
                    };
                    let replacement_index = match operation {
                        InterleavingOperation::ReplaceA => 0,
                        InterleavingOperation::ReplaceB => 1,
                        InterleavingOperation::Commit
                        | InterleavingOperation::Drain
                        | InterleavingOperation::Dispose => unreachable!(),
                    };
                    let result = session.replace_test_wake_handler(replacement);
                    if disposed {
                        assert_eq!(
                            result.expect_err("disposed replacement must fail").kind(),
                            BindingErrorKind::InvalidState
                        );
                    } else {
                        result.expect("wake handler replacement");
                        expected_handler = replacement_index;
                        if session.pending_ready_events_handle().expect("ready event query") > 0 {
                            expected_handler_wakes[expected_handler] += 1;
                        }
                    }
                }
                InterleavingOperation::Dispose => {
                    let result = session.dispose_handle();
                    if disposed {
                        result.expect("repeated dispose is a no-op");
                    } else {
                        result.expect("dispose succeeds");
                        disposed = true;
                        pending.clear();
                        expected_wakes = 0;
                    }
                }
            }

            if disposed {
                assert_eq!(session.wake_count_handle(), 0);
                assert_eq!(
                    session
                        .pending_events_handle()
                        .expect_err("disposed pending query must fail")
                        .kind(),
                    BindingErrorKind::InvalidState
                );
            } else {
                assert_eq!(session.pending_events_handle().expect("pending query"), pending.len());
                assert_eq!(session.wake_count_handle(), expected_wakes);
            }
            assert!(wake_a.load(Ordering::Acquire) >= expected_handler_wakes[0]);
            assert!(wake_b.load(Ordering::Acquire) >= expected_handler_wakes[1]);
        }
    }

    #[test]
    fn commit_ack_is_synchronous_and_wakes_only_at_queue_edge() {
        let session = NativeSession::with_event_limit(4);

        let first = session.commit_handle(&batch(1)).expect("first commit accepted");
        let second = session.commit_handle(&batch(2)).expect("second commit accepted");

        assert!(first.accepted);
        assert!(first.woke);
        assert!(!second.woke);
        assert_eq!(session.wake_count_handle(), 1);
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
    }

    #[test]
    fn custom_paint_session_mutation_attaches_replaces_and_removes_atomically() {
        fn custom_value(red: u8) -> CustomPaintNodeValue {
            CustomPaintNodeValue::new(
                BoundedText::try_from_str("charts.sparkline", sytui_protocol::MAX_TEXT_BYTES)
                    .expect("custom paint id"),
                CURRENT_CUSTOM_PAINT_REVISION,
                CustomPaintPayload::Solid { color: CustomPaintColor::rgba(red, 2, 3, 255) },
                ClipRect::new(0, 0, 4, 2),
                None,
                ClipRect::new(0, 0, 4, 2),
                CustomPaintSemantics {
                    role: CustomPaintSemanticRole::Graphic,
                    label: BoundedText::try_from_str("sparkline", sytui_protocol::MAX_TEXT_BYTES)
                        .expect("semantic label"),
                    value: None,
                    description: None,
                },
                Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid {
                    color: CustomPaintColor::rgb(1, 2, 3),
                })),
            )
            .expect("custom paint value")
        }

        let session = NativeSession::with_event_limit_and_trusted_graphics(4);
        session.commit_handle(&root_batch(1)).expect("root commit");
        drain_ready_events(&session, 1);

        for (transaction, value) in [(2, Some(custom_value(1))), (3, Some(custom_value(4)))] {
            let acknowledgement = session
                .commit_custom_paint_handle(
                    NativeCustomPaintMutation {
                        handle: handle(1),
                        transaction: TransactionId::new(transaction).expect("transaction"),
                        value,
                    },
                    custom_paint_context(),
                )
                .expect("custom paint commit");
            assert_eq!(acknowledgement.transaction, transaction.to_string());
            assert_eq!(drain_ready_events(&session, 1).len(), 1);
        }

        let removal = session
            .commit_custom_paint_handle(
                NativeCustomPaintMutation {
                    handle: handle(1),
                    transaction: TransactionId::new(4).expect("transaction"),
                    value: None,
                },
                custom_paint_context(),
            )
            .expect("custom paint removal");
        assert_eq!(removal.transaction, "4");
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
        session.dispose_handle().expect("dispose");
    }

    #[test]
    fn custom_paint_session_rejects_foreign_and_disposed_handles_before_admission() {
        let session = NativeSession::with_event_limit_and_trusted_graphics(2);
        session.commit_handle(&root_batch(1)).expect("root commit");
        drain_ready_events(&session, 1);
        let foreign = NativeCustomPaintMutation {
            handle: HostHandle::new(
                SessionId::new(2).expect("foreign session"),
                NodeId::new(1).expect("node"),
                NodeGeneration::new(1).expect("generation"),
            ),
            transaction: TransactionId::new(2).expect("transaction"),
            value: None,
        };
        let acknowledgement = session
            .commit_custom_paint_handle(foreign, custom_paint_context())
            .expect("foreign session admission remains ordered");
        assert_eq!(acknowledgement.transaction, "2");
        wait_for_ready_events(&session);
        let error =
            session.drain_events_handle(1).expect_err("foreign session must fail in the engine");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert!(error.message().contains("another session"));

        session.dispose_handle().expect("dispose");
        let disposed = session
            .commit_custom_paint_handle(
                NativeCustomPaintMutation {
                    handle: handle(1),
                    transaction: TransactionId::new(3).expect("transaction"),
                    value: None,
                },
                custom_paint_context(),
            )
            .expect_err("disposed session must fail");
        assert_eq!(disposed.kind(), BindingErrorKind::InvalidState);
    }

    #[test]
    fn admission_ack_does_not_execute_engine_before_drain() {
        let session = NativeSession::with_event_limit(2);

        let acknowledgement = session.commit_handle(&root_batch(1)).expect("commit accepted");
        assert!(acknowledgement.accepted);
        assert_eq!(session.pending_events_handle().expect("pending"), 1);
        let events = drain_ready_events(&session, 1);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction, "1");
        assert_eq!(events[0].node_count, 1);
        let applied = events[0].applied.as_ref().expect("applied frame witness");
        assert_eq!(applied.transaction, "1");
        assert_eq!(applied.session_generation, "1");
        assert_eq!(applied.scene_revision, "0");
        assert_eq!(applied.root_epoch, "0");
        assert_eq!(applied.columns, 80);
        assert_eq!(applied.rows, 24);
        assert!(!applied.geometry.geometry_hash.is_empty());
        assert_eq!(applied.geometry.placements.len(), 2);
        let root = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "1")
            .expect("native root geometry");
        assert_eq!(root.generation, "1");
        assert_eq!(root.owner, Some(String::from("18446744073709551615")));
        assert_eq!(root.rect.column, 0);
        assert_eq!(root.rect.row, 0);
        assert_eq!(root.rect.width, 0);
        assert_eq!(root.rect.height, 24);
        assert!(!root.visible);
        assert_eq!(root.source_order, 1);
        assert_eq!(applied.geometry.witness.transaction, "1");
        assert_eq!(applied.geometry.witness.scene_revision, "0");
        assert_eq!(applied.geometry.witness.root_epoch, "0");
        assert_eq!(applied.geometry.witness.columns, 80);
        assert_eq!(applied.geometry.witness.rows, 24);
        assert!(applied.geometry.hit_regions.is_empty());
        let viewport = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "18446744073709551615")
            .expect("synthetic native viewport geometry");
        assert_eq!(viewport.rect.width, 80);
        assert_eq!(viewport.rect.height, 24);
        assert!(viewport.visible);
    }

    #[test]
    fn draining_a_commit_assembles_one_bounded_frame_for_the_terminal_writer() {
        let session = NativeSession::with_event_limit(2);

        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        session.commit_handle(&child_batch(2)).expect("text commit accepted");
        assert_eq!(session.pending_output_handle().expect("output query"), 0);

        wait_for_ready_events_count(&session, 2);
        let events = session.drain_events_handle(2).expect("frame drains");
        assert_eq!(events.len(), 2);
        let child_applied = events[1].applied.as_ref().expect("child applied frame witness");
        let child = child_applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "2")
            .expect("native child geometry");
        assert_eq!(child.generation, "1");
        assert_eq!(child.owner, Some(String::from("1")));
        assert!(child.visible);
        assert_eq!(child.source_order, 2);
        assert_eq!(session.last_frame_revision_handle().expect("revision query"), Some(2));
        assert!(session.pending_output_handle().expect("output query") > 0);
        assert!(!session.drain_output_handle(u32::MAX).expect("output drains").is_empty());
    }

    #[test]
    fn public_context_cannot_enable_untrusted_terminal_graphics_output() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("7"),
                    scene_revision: String::from("1"),
                    root_epoch: String::from("1"),
                    columns: 10,
                    rows: 5,
                    frame: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    unicode_profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("graphics commit accepted");
        let events = drain_ready_events(&session, 1);
        assert_eq!(events.len(), 1);
        let output = session.drain_output_handle(u32::MAX).expect("cell output");
        assert!(!output.windows(4).any(|window| window == b"a=t,"));
        assert!(!output.windows(4).any(|window| window == b"a=p,"));
    }

    #[test]
    fn applied_geometry_binds_public_targets_to_native_handles() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![super::NativeTargetBinding {
                        public_node: String::from("9001"),
                        native_node: String::from("1"),
                        generation: String::from("1"),
                    }]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("contextual root accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("applied frame witness");
        let root = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9001")
            .expect("public root geometry");
        assert_eq!(root.native_node, "1");
        assert_eq!(root.native_owner, Some(String::from("18446744073709551615")));
        assert_eq!(root.generation, "1");
        assert_eq!(root.owner, Some(String::from("18446744073709551615")));
        assert_eq!(applied.geometry.witness.transaction, "1");
        assert_eq!(applied.geometry.witness.session_generation, "9");
        assert_eq!(applied.geometry.witness.scene_revision, "4");
        assert_eq!(applied.geometry.witness.root_epoch, "2");
        assert_eq!(applied.geometry.witness.columns, 80);
        assert_eq!(applied.geometry.witness.rows, 24);
        let hit = applied.geometry.hit_regions.first().expect("bound native hit geometry");
        assert_eq!(hit.target.node, "9001");
        assert_eq!(hit.target.native_node, "1");
        assert_eq!(hit.target.generation, "1");
        assert_eq!(hit.owner.node, "9001");
        assert_eq!(hit.rect.column, 0);
        assert_eq!(hit.rect.height, 24);
        assert!(!hit.visible);
    }

    #[test]
    fn applied_geometry_binds_modal_scope_to_native_hit_targets() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: Some(vec![
                        super::NativeOverlay {
                            id: String::from("100"),
                            owner: String::from("1"),
                            x: 0,
                            y: 0,
                            width: 8,
                            height: 4,
                            z_index: 2,
                            clip_to_owner: false,
                            backdrop: Some(false),
                        },
                        super::NativeOverlay {
                            id: String::from("101"),
                            owner: String::from("2"),
                            x: 0,
                            y: 0,
                            width: 8,
                            height: 4,
                            z_index: 2,
                            clip_to_owner: false,
                            backdrop: Some(true),
                        },
                    ]),
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("modal contextual commit accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("applied modal witness");
        let retained = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9001")
            .expect("retained modal placement");
        assert_eq!(retained.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
        assert_eq!(
            retained.modal_scope.as_ref().map(|scope| scope.native_node.as_str()),
            Some("1")
        );
        let modal = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.native_node == "100")
            .expect("modal placement");
        assert_eq!(modal.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
        let backdrop = applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.backdrop)
            .expect("modal backdrop hit region");
        assert_eq!(backdrop.target.node, "9002");
        assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.node.as_str()), Some("9001"));
        assert_eq!(backdrop.modal_scope.as_ref().map(|scope| scope.generation.as_str()), Some("1"));
        assert_eq!(session.feed_input_handle(b"\x1b[<0;2;1M").expect("modal pointer input"), 1);
        let input = drain_ready_input(&session, 1);
        assert_eq!(input.events[0].target.as_ref().expect("modal native target").node, "9001");
        let input_batch = EventBatch::decode(&input.bytes).expect("modal pointer event batch");
        let SemanticEvent::Pointer { target, .. } = &input_batch.events()[0] else {
            panic!("expected modal pointer input event");
        };
        assert_eq!(target.as_ref().expect("modal pointer target").node().get(), 9001);
    }

    #[test]
    fn bound_native_hit_geometry_keeps_layout_scroll_translation_single() {
        let viewport = LayoutViewport { columns: 4, rows: 1 };
        let visible = Some(LayoutRect { x: 0, y: 0, width: 4, height: 1 });
        let layout = LayoutResult {
            viewport,
            placements: vec![
                LayoutPlacement {
                    id: 1,
                    generation: 1,
                    owner_id: None,
                    rect: LayoutRect { x: 0, y: 0, width: 4, height: 1 },
                    content_rect: LayoutRect { x: 0, y: 0, width: 4, height: 1 },
                    clipped_rect: visible,
                    scroll_extent: LayoutSize { width: 6, height: 1 },
                    scroll_offset: LayoutScroll { columns: 2, rows: 0 },
                    scroll_axes: sytui_engine::LayoutScrollAxes { columns: true, rows: false },
                    visible: true,
                    is_overlay: false,
                    z_index: 0,
                    source_order: 0,
                },
                LayoutPlacement {
                    id: 2,
                    generation: 1,
                    owner_id: Some(1),
                    rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
                    content_rect: LayoutRect { x: -2, y: 0, width: 6, height: 1 },
                    clipped_rect: visible,
                    scroll_extent: LayoutSize { width: 6, height: 1 },
                    scroll_offset: LayoutScroll::default(),
                    scroll_axes: sytui_engine::LayoutScrollAxes::default(),
                    visible: true,
                    is_overlay: false,
                    z_index: 0,
                    source_order: 1,
                },
            ],
            active_conditions: Vec::new(),
        };
        let geometry =
            super::NativeInteractionGeometry::from_layout(&layout, 1, 1, 1, 1, &BTreeSet::new())
                .expect("layout geometry")
                .bind_targets(&[
                    super::TargetBinding { public_node: 1, native_node: 1, generation: 1 },
                    super::TargetBinding { public_node: 2, native_node: 2, generation: 1 },
                ])
                .expect("bound geometry");

        for hit in &geometry.hit_regions {
            assert_eq!(hit.scroll_offset.columns, 0);
            assert_eq!(hit.scroll_offset.rows, 0);
        }
        let root_hit = geometry
            .hit_regions
            .iter()
            .find(|hit| hit.target.node == "1")
            .expect("root hit geometry");
        assert_eq!(root_hit.rect.column, 0);
        assert_eq!(root_hit.clip_rect.as_ref().map(|rect| rect.column), Some(0));
        let child_hit = geometry
            .hit_regions
            .iter()
            .find(|hit| hit.target.node == "2")
            .expect("child hit geometry");
        assert_eq!(child_hit.rect.column, -2);
        assert_eq!(child_hit.clip_rect.as_ref().map(|rect| rect.column), Some(0));
    }

    #[test]
    fn applied_native_hit_geometry_drives_pointer_target_resolution() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("interactive root accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("applied interactive witness");
        let child_hit = applied
            .geometry
            .hit_regions
            .iter()
            .find(|region| region.target.node == "9002")
            .expect("bound child hit geometry");
        assert!(child_hit.visible);
        assert_eq!(child_hit.target.native_node, "2");
        assert_eq!(child_hit.rect.width, 8);
        assert_eq!(child_hit.rect.height, 1);
        assert_eq!(session.feed_input_handle(b"\x1b[<0;2;1M").expect("pointer input"), 1);
        let input = drain_ready_input(&session, 1);
        assert_eq!(input.events[0].target.as_ref().expect("native target").node, "9002");
        let input_batch = EventBatch::decode(&input.bytes).expect("pointer event batch");
        let SemanticEvent::Pointer { target, .. } = &input_batch.events()[0] else {
            panic!("expected pointer input event");
        };
        assert_eq!(target.as_ref().expect("pointer target").node().get(), 9002);
    }

    #[test]
    fn session_hit_test_query_returns_the_rust_receipt() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    unicode_profile: None,
                    capability_snapshot: None,
                    style_states: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("interactive root accepted");
        drain_ready_events(&session, 1);

        let receipt = session
            .hit_test_handle(1, 0, None)
            .expect("hit-test query")
            .expect("child hit receipt");
        assert_eq!(receipt.target.node, "9002");
        assert_eq!(receipt.owner.node, "9001");
        assert_eq!(receipt.column, 1);
        assert_eq!(receipt.row, 0);
        assert_eq!(receipt.layer, "content");
        assert!(!receipt.captured);
    }

    #[test]
    fn native_pointer_miss_keeps_the_hit_authority_presence_witness() {
        let session = NativeSession::with_event_limit(2);
        session
            .commit_with_context_handle(
                &interactive_root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("9"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("2"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: Some(vec![
                        super::NativeTargetBinding {
                            public_node: String::from("9001"),
                            native_node: String::from("1"),
                            generation: String::from("1"),
                        },
                        super::NativeTargetBinding {
                            public_node: String::from("9002"),
                            native_node: String::from("2"),
                            generation: String::from("1"),
                        },
                    ]),
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("interactive root accepted");
        drain_ready_events(&session, 1);

        assert_eq!(session.feed_input_handle(b"\x1b[<0;11;11M").expect("pointer input"), 1);
        let drain = drain_ready_input(&session, 1);
        assert!(drain.events[0].hit_test_present);
        assert!(drain.events[0].hit_test.is_none());
    }

    #[test]
    fn applied_geometry_tracks_replacement_generation() {
        let session = NativeSession::with_event_limit(2);
        let context = |generation: &str| super::NativeCommitContext {
            session_generation: String::from("9"),
            scene_revision: String::from("4"),
            root_epoch: String::from("2"),
            columns: 80,
            rows: 24,
            frame: None,
            unicode_profile: None,
            style_states: None,
            target_bindings: Some(vec![super::NativeTargetBinding {
                public_node: String::from("9001"),
                native_node: String::from("1"),
                generation: String::from(generation),
            }]),
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            capability_snapshot: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
            selection: None,
        };
        session
            .commit_with_context_handle(&root_batch(1), context("1"))
            .expect("initial root accepted");
        drain_ready_events(&session, 1);
        session
            .commit_with_context_handle(&replacement_root_batch(2, 2), context("2"))
            .expect("replacement root accepted");
        let events = drain_ready_events(&session, 1);
        let applied = events[0].applied.as_ref().expect("replacement witness");
        let root = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9001")
            .expect("replacement public root geometry");
        assert_eq!(root.native_node, "1");
        assert_eq!(root.generation, "2");
    }

    #[test]
    fn input_and_resize_share_the_bounded_native_event_boundary() {
        let session = NativeSession::with_event_limit(4);

        assert_eq!(session.feed_input_handle(b"\x1b[A").expect("arrow input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[<0;2;3M").expect("mouse input"), 1);
        let resize = session.resize_handle(100, 30).expect("resize input");
        assert_eq!(resize.columns, 100);
        assert_eq!(resize.rows, 30);
        assert_eq!(session.pending_input_events_handle().expect("pending input"), 3);

        let encoded = drain_ready_input(&session, 3).bytes;
        let batch = EventBatch::decode(&encoded).expect("protocol event batch");
        assert_eq!(batch.events().len(), 3);
        assert!(matches!(batch.events()[0], SemanticEvent::Key { .. }));
        assert!(matches!(batch.events()[1], SemanticEvent::Pointer { target: None, .. }));
        assert!(matches!(batch.events()[2], SemanticEvent::Resize { columns: 100, rows: 30, .. }));
        assert_eq!(session.pending_input_events_handle().expect("empty input"), 0);
    }

    #[test]
    fn explicit_deadline_advance_flushes_a_lone_escape_without_fabricating_bytes() {
        let session = NativeSession::with_event_limit(4);

        assert_eq!(session.feed_input_handle(b"\x1b").expect("escape input"), 0);
        let deadline = session.pending_input_deadline_handle().expect("escape deadline");
        assert!(deadline.pending);
        assert_eq!(session.feed_input_handle(b"").expect("empty input"), 0);
        assert_eq!(session.advance_input_handle("0").expect("stale timeout").count, 0);
        assert_eq!(
            session
                .advance_input_handle(&deadline.generation.to_string())
                .expect("escape timeout")
                .count,
            1
        );

        let drain = drain_ready_input(&session, 1);
        let batch = EventBatch::decode(&drain.bytes).expect("escape event batch");
        assert_eq!(batch.events().len(), 1);
        assert!(matches!(batch.events()[0], SemanticEvent::Key { .. }));
    }

    #[test]
    fn mixed_input_provenance_tracks_native_event_sequences_across_bounded_drains() {
        let session = NativeSession::with_event_limit(8);
        session
            .commit_with_context_handle(
                &root_batch(1),
                super::NativeCommitContext {
                    session_generation: String::from("7"),
                    scene_revision: String::from("9"),
                    root_epoch: String::from("4"),
                    columns: 100,
                    rows: 30,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: None,
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("contextual root accepted");
        drain_ready_events(&session, 1);
        let key_admission = session.feed_input_with_admission_handle(b"\x1b[A").expect("key input");
        assert_eq!(key_admission.count, 1);
        assert_eq!(key_admission.admission_id.as_deref(), Some("1"));
        session.resize_handle(100, 30).expect("resize input");
        let text_admission = session.feed_input_with_admission_handle(b"x").expect("text input");
        assert_eq!(text_admission.count, 1);
        assert_eq!(text_admission.admission_id.as_deref(), Some("3"));

        let first = drain_ready_input(&session, 2);
        let first_batch = EventBatch::decode(&first.bytes).expect("first event batch");
        assert_eq!(first_batch.events().len(), 2);
        assert_eq!(first.admissions.len(), 2);
        assert_eq!(
            first.admissions.iter().map(|admission| admission.sequence.clone()).collect::<Vec<_>>(),
            first_batch
                .events()
                .iter()
                .map(|event| event.sequence().get().to_string())
                .collect::<Vec<_>>()
        );
        assert_eq!(
            first
                .admissions
                .iter()
                .map(|admission| admission.admission_id.as_deref())
                .collect::<Vec<_>>(),
            [Some("1"), Some("2")]
        );
        assert!(first.admissions.iter().all(|admission| {
            admission.transaction == "1"
                && admission.scene_revision == "9"
                && admission.root_epoch == "4"
        }));

        wait_for_ready_input_count(&session, 1);
        let second =
            session.drain_input_events_with_provenance_handle(2).expect("second bounded drain");
        let second_batch = EventBatch::decode(&second.bytes).expect("second event batch");
        assert!(second_batch.events().is_empty());
        assert_eq!(second.admissions.len(), 1);
        assert_eq!(second.events.len(), 1);
        assert_eq!(second.events[0].sequence, second.admissions[0].sequence);
        assert_eq!(second.events[0].kind, "text");
        assert_eq!(second.admissions[0].admission_id.as_deref(), Some("3"));
        assert_eq!(session.pending_input_events_handle().expect("empty input"), 0);
    }

    #[test]
    fn native_provenance_drain_preserves_rich_terminal_records() {
        let session = NativeSession::with_event_limit(16);

        assert_eq!(session.feed_input_handle(b"x").expect("text input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[200~draft\x1b[201~").expect("paste input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[1;2R").expect("reply input"), 1);
        assert_eq!(session.feed_input_handle(b"\x1b[1;17A").expect("control input"), 1);
        assert_eq!(session.feed_input_handle(b"\xff").expect("parser error input"), 1);
        assert_eq!(session.signal_handle("suspend").expect("signal input").count, 1);
        assert_eq!(
            session
                .composition_handle("start", String::from("かな"), 2)
                .expect("composition input")
                .count,
            1
        );
        assert_eq!(session.eof_handle().expect("EOF input").count, 2);

        let drain = drain_ready_input(&session, 9);
        assert_eq!(drain.admissions.len(), 9);
        assert_eq!(
            drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            [
                "text",
                "paste",
                "reply",
                "control",
                "error",
                "signal",
                "composition",
                "composition",
                "eof",
            ]
        );
        assert_eq!(drain.events[0].text.as_deref(), Some("x"));
        assert_eq!(drain.events[1].text.as_deref(), Some("draft"));
        assert_eq!(drain.events[2].reply_kind.as_deref(), Some("csi"));
        assert_eq!(drain.events[2].command.as_deref(), Some("R"));
        assert_eq!(drain.events[3].control_kind.as_deref(), Some("csi"));
        assert_eq!(drain.events[4].error_code.as_deref(), Some("SYTUI_INPUT_MALFORMED_UTF8"));
        assert_eq!(drain.events[5].signal.as_deref(), Some("suspend"));
        assert_eq!(drain.events[6].composition.as_deref(), Some("start"));
        assert_eq!(drain.events[7].composition.as_deref(), Some("cancel"));
        assert_eq!(drain.events[8].kind, "eof");
        assert_eq!(
            drain.events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["1", "2", "3", "4", "5", "6", "7", "8", "9"]
        );
    }

    #[test]
    fn native_provenance_drain_preserves_protocol_key_pointer_focus_and_resize_metadata() {
        let session = NativeSession::with_event_limit(8);
        let bytes = b"\x1b[1;5A\x1b[97:65:99;6:2u\x1b[<0;2;1M\x1b[I\x1b[8;30;100t";
        assert_eq!(session.feed_input_handle(bytes).expect("rich protocol input"), 5);

        let drain = drain_ready_input(&session, 5);
        assert_eq!(
            drain.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            ["key", "key", "mouse", "focus", "resize"]
        );
        assert_eq!(drain.events[0].key.as_deref(), Some("ArrowUp"));
        assert_eq!(drain.events[0].modifiers.as_deref(), Some([String::from("ctrl")].as_slice()));
        assert_eq!(drain.events[0].event_type.as_deref(), Some("press"));
        assert_eq!(drain.events[1].key.as_deref(), Some("a"));
        assert_eq!(
            drain.events[1].modifiers.as_deref(),
            Some([String::from("shift"), String::from("ctrl")].as_slice())
        );
        assert_eq!(drain.events[1].event_type.as_deref(), Some("repeat"));
        assert_eq!(drain.events[1].shifted_key.as_deref(), Some("A"));
        assert_eq!(drain.events[1].base_layout_key.as_deref(), Some("c"));
        assert_eq!(drain.events[2].action.as_deref(), Some("press"));
        assert_eq!(drain.events[2].button.as_deref(), Some("primary"));
        assert_eq!(drain.events[2].column, Some(1));
        assert_eq!(drain.events[2].row, Some(0));
        assert_eq!(drain.events[3].focused, Some(true));
        assert_eq!(drain.events[4].columns, Some(100));
        assert_eq!(drain.events[4].rows, Some(30));
    }

    #[test]
    fn native_signal_boundary_accepts_public_signals_and_rejects_continue() {
        let session = NativeSession::with_event_limit(8);
        for signal in ["interrupt", "terminate", "quit", "hangup", "suspend", "window-change"] {
            assert_eq!(session.signal_handle(signal).expect("supported signal").count, 1);
        }
        assert!(session.signal_handle("continue").is_err());

        let drain = drain_ready_input(&session, 6);
        assert_eq!(
            drain.events.iter().map(|event| event.signal.as_deref()).collect::<Vec<_>>(),
            [
                Some("interrupt"),
                Some("terminate"),
                Some("quit"),
                Some("hangup"),
                Some("suspend"),
                Some("window-change"),
            ]
        );
    }

    #[test]
    fn input_completion_error_is_consumed_once_before_later_records() {
        let session = NativeSession::with_event_limit(4);
        session
            .enqueue_input_error_for_test(BindingError::invalid_input("input completion failed"));
        session.feed_input_handle(b"x").expect("later input is admitted");
        wait_for_ready_input_count(&session, 2);

        let error = session
            .drain_input_events_with_provenance_handle(2)
            .expect_err("leading input completion error is reported");
        assert_eq!(error.message(), "input completion failed");
        assert_eq!(session.pending_ready_input_events_handle().expect("later input remains"), 1);

        let drain = drain_ready_input(&session, 1);
        assert_eq!(drain.events[0].kind, "text");
        assert_eq!(session.pending_ready_input_events_handle().expect("error consumed once"), 0);
    }

    #[test]
    fn disposal_reports_incomplete_while_worker_is_waiting_on_render() {
        let hook = super::RenderDelayHook::new();
        let session =
            Arc::new(NativeSession::with_event_limit_and_render_hook(2, Arc::clone(&hook)));
        session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
        hook.entered.wait();

        let (finished_sender, finished_receiver) = std::sync::mpsc::sync_channel(1);
        let dispose_session = Arc::clone(&session);
        let disposer = std::thread::spawn(move || {
            finished_sender.send(dispose_session.dispose_handle()).expect("disposal completion");
        });
        let error = finished_receiver
            .recv()
            .expect("bounded disposal result")
            .expect_err("disposal must report incomplete worker quiescence");
        assert_eq!(
            error.message(),
            "native session worker did not quiesce before the shutdown deadline"
        );
        assert!(!session.is_disposed_handle().expect("incomplete disposal state"));

        hook.release.wait();
        disposer.join().expect("disposal thread does not panic");
        session.dispose_handle().expect("retry after worker quiescence");
        assert!(session.is_disposed_handle().expect("disposed state"));
    }

    #[test]
    fn stalled_output_orders_restoration_and_replacement_without_late_output() {
        let _physical_terminal = NativeSession::lock_physical_terminal_test();
        let output_hook = super::OutputDelayHook::new();
        let restoration_hook = super::RestorationHook::new();
        let session = Arc::new(NativeSession::with_event_limit_and_stalled_output(
            2,
            Arc::clone(&output_hook),
            Arc::clone(&restoration_hook),
        ));
        session.commit_handle(&interactive_root_batch(1)).expect("commit accepted");
        output_hook.entered.wait();

        let (finished_sender, finished_receiver) = std::sync::mpsc::sync_channel(1);
        let dispose_session = Arc::clone(&session);
        let disposer = std::thread::spawn(move || {
            finished_sender.send(dispose_session.dispose_handle()).expect("disposal completion");
        });
        let error = finished_receiver
            .recv()
            .expect("bounded disposal result")
            .expect_err("stalled output must defer disposal completion");
        assert_eq!(
            error.message(),
            "native session worker did not quiesce before the shutdown deadline"
        );
        assert!(!session.is_disposed_handle().expect("incomplete disposal state"));
        assert!(
            restoration_hook.armed.load(Ordering::Acquire),
            "restoration must not begin while the output writer is stalled"
        );
        assert!(!restoration_hook.requested.load(Ordering::Acquire));
        let attempted_output = output_hook.transcript();
        assert!(!attempted_output.is_empty(), "the stalled frame should have a write attempt");
        assert!(!attempted_output[0].is_empty(), "the stalled frame should contain bytes");

        output_hook.release.wait();
        let (retry_sender, retry_receiver) = std::sync::mpsc::sync_channel(1);
        let retry_session = Arc::clone(&session);
        let retry = std::thread::spawn(move || {
            retry_sender.send(retry_session.dispose_handle()).expect("retry completion");
        });
        restoration_hook.entered.wait();
        assert!(restoration_hook.requested.load(Ordering::Acquire));
        assert!(!session.is_disposed_handle().expect("restoration is still pending"));
        let quiesced_output = output_hook.transcript();
        assert!(quiesced_output.len() >= attempted_output.len());
        let error = retry_receiver
            .recv()
            .expect("restoration timeout result")
            .expect_err("restoration timeout must remain observable");
        assert_eq!(
            error.message(),
            "native terminal restoration did not complete before the shutdown deadline"
        );
        restoration_hook.release.wait();
        retry.join().expect("retry thread does not panic");
        assert_eq!(output_hook.transcript(), quiesced_output);

        session.dispose_handle().expect("retry after restoration completion");
        assert!(session.is_disposed_handle().expect("disposed state"));
        let replacement = NativeSession::with_event_limit_and_physical_terminal(2);
        replacement
            .commit_handle(&root_batch(2))
            .expect("terminal ownership hands off after restoration");
        replacement.dispose_handle().expect("replacement disposal");
        assert_eq!(output_hook.transcript(), quiesced_output);
        disposer.join().expect("disposal thread does not panic");
    }

    #[test]
    fn partial_output_failure_requires_a_full_repaint_before_incremental_work() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("incremental commit accepted");
        wait_for_ready_events(&session);

        let error = session.drain_events_handle(1).expect_err("partial output must be reported");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("failed transaction witness"),
            Some(String::from("2"))
        );
        assert_eq!(
            session
                .output_recovery_transaction_handle()
                .expect("live recovery transaction witness"),
            Some(String::from("2"))
        );
        assert_eq!(
            session
                .failed_commit_transaction_handle()
                .expect("failed transaction witness is one-shot"),
            None
        );
        assert!(session.output_desynchronized_for_test());
        assert_eq!(
            session.commit_handle(&batch(2)).expect_err("desynchronized session fails closed"),
            BindingError::invalid_state(
                "native terminal output is desynchronized; submit a full-frame recovery commit",
            )
        );
        assert!(session.drain_output_handle(1).is_err());

        session
            .commit_with_context_handle(
                &child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("full-frame recovery commit accepted");
        let recovered = drain_ready_events(&session, 1);
        assert_eq!(recovered[0].transaction, "3");
        assert_eq!(
            session
                .output_recovery_transaction_handle()
                .expect("recovery transaction clears after apply"),
            None
        );
        assert!(!session.output_desynchronized_for_test());
        assert!(
            session
                .drain_output_handle(u32::MAX)
                .expect("recovery output")
                .starts_with(b"\x1b[2J\x1b[H")
        );

        session.commit_handle(&update_child_batch(4)).expect("incremental work resumes");
        assert_eq!(drain_ready_events(&session, 1)[0].transaction, "4");
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "Recovery ordering assertions keep the terminal and completion transitions visible."
    )]
    fn recovery_is_linked_to_the_failed_transaction_and_skips_unlinked_queued_frames() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();
        session
            .commit_with_context_handle(
                &update_child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: None,
                    selection: None,
                },
            )
            .expect("queued full frame accepted before failure");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("partial output failure");
        assert_eq!(session.pending_ready_events_handle().expect("ready events"), 0);
        assert_eq!(session.pending_events_handle().expect("queued frame"), 1);

        let wrong_recovery = session
            .commit_with_context_handle(
                &child_batch(4),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("999")),
                    selection: None,
                },
            )
            .expect_err("recovery must name the failed transaction");
        assert_eq!(
            wrong_recovery,
            BindingError::invalid_state(
                "native terminal output is desynchronized; submit a full-frame recovery commit",
            )
        );

        session
            .commit_with_context_handle(
                &child_batch(4),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("4"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("linked recovery accepted");
        assert_eq!(drain_ready_events(&session, 1)[0].transaction, "4");
        session.drain_output_handle(u32::MAX).expect("recovery output");
        assert!(!session.output_desynchronized_for_test());

        wait_for_ready_events(&session);
        let stale_error =
            session.drain_events_handle(1).expect_err("stale queued frame is cancelled");
        assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("stale transaction witness"),
            Some(String::from("3"))
        );
    }

    #[test]
    fn output_failure_keeps_queued_controls_behind_the_recovery_barrier() {
        let render_delay_hook = super::RenderDelayHook::new();
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            4,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        render_delay_hook.entered.wait();
        render_delay_hook.release.wait();
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();

        session.feed_input_handle(b"x").expect("queued input accepted");
        session.resize_handle(40, 10).expect("queued resize accepted");
        session.commit_handle(&batch(3)).expect("queued commit accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        assert_eq!(
            session.drain_events_handle(1).expect_err("output failure remains observable").kind(),
            BindingErrorKind::InvalidState
        );
        assert_eq!(session.pending_events_handle().expect("queued commit count"), 1);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
        assert_eq!(
            session.pending_ready_input_events_handle().expect("recovery hides input completions"),
            0
        );

        assert_recovery_rejects_input_and_controls(&session);

        session
            .commit_with_context_handle(&child_batch(4), full_frame_context("4", "1", 40, 10))
            .expect("full-frame recovery accepted");
        let recovery = drain_ready_events(&session, 1);
        assert_eq!(recovery[0].transaction, "4");
        assert_eq!(
            recovery[0].applied.as_ref().map(|applied| (
                applied.transaction.as_str(),
                applied.columns,
                applied.rows
            )),
            Some(("4", 40, 10))
        );
        assert!(!session.output_desynchronized_for_test());
        session.drain_output_handle(u32::MAX).expect("recovery output");

        wait_for_ready_events(&session);
        let queued_error =
            session.drain_events_handle(1).expect_err("stale queued commit is cancelled");
        assert_eq!(queued_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("queued failure transaction"),
            Some(String::from("3"))
        );
        let input = drain_ready_input(&session, 2);
        assert_eq!(
            input.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            ["text", "resize"]
        );
        assert!(input.admissions.iter().all(|admission| {
            admission.transaction == "4"
                && admission.scene_revision == "4"
                && admission.root_epoch == "1"
        }));
        assert_eq!(session.feed_input_handle(b"y").expect("input resumes after recovery"), 1);
    }

    #[test]
    fn recovery_successor_batch_refreshes_later_input_provenance_and_targets() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session
            .commit_handle(&interactive_root_batch(1))
            .expect("initial interactive root accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("initial output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&update_child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();

        let mut successor_context = full_frame_context("3", "1", 40, 10);
        successor_context.full_frame = None;
        successor_context.recovery_of_transaction = None;
        successor_context.target_bindings = Some(vec![super::NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("2"),
            generation: String::from("2"),
        }]);
        session
            .commit_with_context_handle(&replacement_child_batch(3, 2), successor_context)
            .expect("successor commit accepted");
        session.feed_input_handle(b"\x1b[<0;2;1M").expect("queued pointer input accepted");
        session.resize_handle(40, 10).expect("queued resize accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("failing output remains observable");
        let mut recovery_context = full_frame_context("4", "1", 40, 10);
        recovery_context.target_bindings = Some(vec![super::NativeTargetBinding {
            public_node: String::from("9001"),
            native_node: String::from("2"),
            generation: String::from("1"),
        }]);
        session
            .commit_with_context_handle(&update_child_batch(4), recovery_context)
            .expect("recovery commit accepted");

        let recovery = drain_ready_events(&session, 1);
        assert_eq!(recovery[0].transaction, "4");
        wait_for_ready_events(&session);
        let stale_error = session.drain_events_handle(1).expect_err("stale successor is cancelled");
        assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.failed_commit_transaction_handle().expect("stale transaction witness"),
            Some(String::from("3"))
        );

        let input = drain_ready_input(&session, 2);
        assert_eq!(
            input.events.iter().map(|event| event.kind.as_str()).collect::<Vec<_>>(),
            ["mouse", "resize"]
        );
        assert!(input.admissions.iter().all(|admission| {
            admission.transaction == "4"
                && admission.scene_revision == "4"
                && admission.root_epoch == "1"
        }));
        assert_eq!(
            input.events[0].target.as_ref().map(|target| target.generation.as_str()),
            Some("1")
        );
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "Stale successor assertions keep output, runtime, and recovery evidence together."
    )]
    fn stale_successor_is_cancelled_before_output_engine_or_input_target_mutation() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_headless_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session
            .commit_handle(&interactive_root_batch(1))
            .expect("initial interactive root accepted");
        drain_ready_events(&session, 1);
        assert!(
            !session.drain_output_handle(u32::MAX).expect("initial output").is_empty(),
            "initial commit should emit output"
        );

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&update_child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();

        let mut successor_context = full_frame_context("3", "1", 40, 10);
        successor_context.full_frame = None;
        successor_context.recovery_of_transaction = None;
        session
            .commit_with_context_handle(&replacement_child_batch(3, 2), successor_context)
            .expect("successor commit accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("failing output remains observable");
        assert_eq!(session.pending_output_handle().expect("failed output is drained"), 0);

        output_failure_hook.armed.store(false, Ordering::Release);
        let mut recovery_context = full_frame_context("4", "1", 40, 10);
        recovery_context.target_bindings = Some(vec![
            super::NativeTargetBinding {
                public_node: String::from("9001"),
                native_node: String::from("2"),
                generation: String::from("1"),
            },
            super::NativeTargetBinding {
                public_node: String::from("9003"),
                native_node: String::from("3"),
                generation: String::from("2"),
            },
        ]);
        session
            .commit_with_context_handle(&recovery_child_batch(4), recovery_context)
            .expect("linked recovery accepted");

        let recovery = drain_ready_events(&session, 1);
        assert_eq!(recovery[0].transaction, "4");
        let applied = session
            .last_applied_commit_handle()
            .expect("recovered commit witness")
            .expect("recovered commit");
        assert_eq!(applied.transaction, "4");
        assert_eq!(applied.scene_revision, "4");
        assert_eq!(applied.geometry.witness.transaction, "4");
        assert_eq!(applied.geometry.witness.scene_revision, "4");
        let recovered_target = applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node == "9003")
            .expect("recovered target geometry");
        assert_eq!(recovered_target.generation, "2");
        assert_eq!(session.last_frame_revision_handle().expect("recovery revision"), Some(2));
        let recovery_output = session.drain_output_handle(u32::MAX).expect("recovery output");
        assert!(
            String::from_utf8_lossy(&recovery_output).contains("recover"),
            "recovery should emit the recovered frame"
        );

        wait_for_ready_events(&session);
        let stale_error = session.drain_events_handle(1).expect_err("stale successor is cancelled");
        assert_eq!(stale_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            stale_error.message(),
            "native commit is stale after a newer commit was applied; submit a new commit"
        );
        assert_eq!(
            session.failed_commit_transaction_handle().expect("stale transaction witness"),
            Some(String::from("3"))
        );
        assert_eq!(session.last_frame_revision_handle().expect("stale revision"), Some(2));
        assert_eq!(session.pending_output_handle().expect("stale output is absent"), 0);

        session
            .feed_input_handle(b"\x1b[<0;2;1M")
            .expect("input admitted after stale cancellation");
        let input = drain_ready_input(&session, 1);
        assert_eq!(input.events[0].kind, "mouse");
        let target = input.events[0].target.as_ref().expect("recovered runtime target");
        assert_eq!(target.node, "9001");
        assert_eq!(target.generation, "1");

        let mut next_context = full_frame_context("5", "1", 40, 10);
        next_context.full_frame = None;
        next_context.recovery_of_transaction = None;
        session
            .commit_with_context_handle(&update_child_batch(5), next_context)
            .expect("next commit uses the recovered engine");
        let next = drain_ready_events(&session, 1);
        assert_eq!(next[0].transaction, "5");
        let applied = session
            .last_applied_commit_handle()
            .expect("next commit witness")
            .expect("next commit applied");
        assert_eq!(applied.transaction, "5");
        assert_eq!(applied.scene_revision, "5");
        assert_eq!(session.last_frame_revision_handle().expect("next revision"), Some(3));
        let next_output = session.drain_output_handle(u32::MAX).expect("next output");
        assert!(String::from_utf8_lossy(&next_output).contains("updated"));
    }

    #[test]
    fn failed_full_repaint_keeps_the_native_session_failed_closed() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("initial output failure");

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(
                &child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("full-frame recovery commit accepted");
        wait_for_ready_events(&session);
        let recovery_error =
            session.drain_events_handle(1).expect_err("failed recovery remains observable");
        assert_eq!(recovery_error.kind(), BindingErrorKind::InvalidState);
        assert!(
            !session
                .failed_commit_requires_recovery_handle()
                .expect("failed full-frame recovery state")
        );
        assert!(session.output_desynchronized_for_test());
        assert_eq!(session.pending_events_handle().expect("failed recovery clears queued work"), 0);
        assert_eq!(
            session
                .commit_with_context_handle(
                    &child_batch(4),
                    super::NativeCommitContext {
                        session_generation: String::from("1"),
                        scene_revision: String::from("4"),
                        root_epoch: String::from("0"),
                        columns: 80,
                        rows: 24,
                        frame: None,
                        unicode_profile: None,
                        style_states: None,
                        target_bindings: None,
                        overlays: None,
                        color_depth: None,
                        no_color: None,
                        profile: Some(super::NativeOutputProfile {
                            kind: String::from("ansi"),
                            name: None,
                            color_depth: None,
                            no_color: None,
                            osc8: None,
                        }),
                        capability_snapshot: None,
                        reduced_motion: None,
                        modes: Some(super::NativeTerminalModes {
                            alternate_screen: false,
                            bracketed_paste: false,
                            cursor: true,
                            mouse: false,
                        }),
                        full_frame: Some(true),
                        recovery_of_transaction: Some(String::from("2")),
                        selection: None,
                    },
                )
                .expect_err("failed recovery must fail closed"),
            recovery_error
        );
    }

    #[test]
    fn failed_full_repaint_reports_completed_input_as_unavailable() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            4,
            Arc::clone(&output_failure_hook),
        );
        let wake_count = Arc::new(AtomicU64::new(0));
        session.replace_test_wake_handler(Arc::clone(&wake_count)).expect("wake handler installs");
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");
        session.feed_input_handle(b"x").expect("input accepted");
        wait_for_ready_input_count(&session, 1);
        assert_eq!(session.pending_ready_input_events_handle().expect("input ready"), 1);

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("incremental output failure");

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(&child_batch(3), full_frame_context("3", "0", 80, 24))
            .expect("full-frame recovery accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("full-frame output failure");
        assert_eq!(
            session.pending_ready_input_events_handle().expect("input outcome is retained"),
            1
        );
        assert!(session.drain_input_events_handle(1).is_err());
        let unavailable =
            session.drain_input_events_with_provenance_handle(1).expect("canceled input outcome");
        let protocol_batch = EventBatch::decode(&unavailable.bytes).expect("empty input batch");
        assert!(protocol_batch.is_empty());
        assert_eq!(unavailable.admissions.len(), 1);
        assert_eq!(unavailable.events.len(), 1);
        assert_eq!(unavailable.events[0].sequence, "1");
        assert_eq!(unavailable.events[0].kind, "error");
        assert!(unavailable.events[0].target.is_none());
        assert_eq!(unavailable.events[0].error_code.as_deref(), Some("SYTUI_INPUT_TRUNCATED"));
        assert_eq!(unavailable.events[0].error_class.as_deref(), Some("invalid-input"));
        assert_eq!(unavailable.events[0].terminal_outcome.as_deref(), Some("unavailable"));
        assert_eq!(unavailable.events[0].retryability.as_deref(), Some("never"));
        assert_eq!(session.pending_events_handle().expect("commit failure is consumed"), 0);
        assert_eq!(session.pending_ready_input_events_handle().expect("input outcome consumed"), 0);
        assert!(wake_count.load(Ordering::Acquire) >= 3);
    }

    #[test]
    fn failed_full_repaint_orders_completed_input_before_queued_cancellations() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            8,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        session.feed_input_handle(b"x").expect("completed input accepted");
        wait_for_ready_input_count(&session, 1);

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();
        session.feed_input_handle(b"y").expect("queued input accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("initial output failure");
        assert_eq!(session.pending_ready_input_events_handle().expect("input is hidden"), 0);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(&child_batch(3), full_frame_context("3", "0", 80, 24))
            .expect("full-frame recovery accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("full-frame output failure");

        let unavailable = session
            .drain_input_events_with_provenance_handle(2)
            .expect("input cancellation outcomes");
        assert_eq!(
            unavailable
                .admissions
                .iter()
                .map(|admission| admission.admission_id.as_deref())
                .collect::<Vec<_>>(),
            [Some("1"), Some("2")]
        );
        assert_eq!(
            unavailable.events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
            ["1", "2"]
        );
        assert!(unavailable.events.iter().all(|event| {
            event.kind == "error"
                && event.error_code.as_deref() == Some("SYTUI_INPUT_TRUNCATED")
                && event.terminal_outcome.as_deref() == Some("unavailable")
        }));
        assert_eq!(session.pending_ready_input_events_handle().expect("outcomes consumed"), 0);
    }

    #[test]
    fn failed_full_repaint_reports_queued_admissions_without_wedging() {
        let render_delay_hook = super::RenderDelayHook::new();
        render_delay_hook.armed.store(false, Ordering::Release);
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_render_and_output_failure_hooks(
            16,
            Arc::clone(&render_delay_hook),
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        render_delay_hook.armed.store(true, Ordering::Release);
        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("failing commit accepted");
        render_delay_hook.entered.wait();
        session.feed_input_handle(b"x").expect("queued input accepted");
        session.resize_handle(40, 10).expect("queued resize accepted");
        session.commit_handle(&batch(3)).expect("queued commit accepted");
        render_delay_hook.release.wait();

        wait_for_ready_events(&session);
        let initial_error =
            session.drain_events_handle(1).expect_err("initial output failure remains observable");
        assert_eq!(initial_error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(session.pending_events_handle().expect("queued commit count"), 1);
        assert_eq!(session.pending_input_events_handle().expect("queued input count"), 2);
        assert_eq!(session.pending_ready_input_events_handle().expect("input remains queued"), 0);

        output_failure_hook.armed.store(true, Ordering::Release);
        session
            .commit_with_context_handle(&child_batch(4), full_frame_context("4", "0", 40, 10))
            .expect("full-frame recovery accepted");
        wait_for_ready_events(&session);
        let recovery_error =
            session.drain_events_handle(1).expect_err("failed recovery remains observable");
        assert_eq!(recovery_error, initial_error);
        let queued_error = session
            .drain_events_handle(1)
            .expect_err("queued commit cancellation remains observable");
        assert_eq!(queued_error, initial_error);
        assert_eq!(session.pending_events_handle().expect("commit outcomes consumed"), 0);

        assert_eq!(session.pending_ready_input_events_handle().expect("input outcomes ready"), 2);
        assert!(session.drain_input_events_handle(2).is_err());
        let unavailable = session
            .drain_input_events_with_provenance_handle(2)
            .expect("queued input cancellation outcomes");
        assert_eq!(unavailable.admissions.len(), 2);
        assert_eq!(unavailable.events.len(), 2);
        assert!(unavailable.events.iter().all(|event| {
            event.kind == "error"
                && event.error_code.as_deref() == Some("SYTUI_INPUT_TRUNCATED")
                && event.terminal_outcome.as_deref() == Some("unavailable")
                && event.retryability.as_deref() == Some("never")
        }));
        assert_eq!(
            session.pending_ready_input_events_handle().expect("input outcomes consumed"),
            0
        );
    }

    #[test]
    fn successful_recovery_allows_a_later_recovery_after_another_output_failure() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(false) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("root commit accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("root output");

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&child_batch(2)).expect("first incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("first output failure");
        assert!(session.output_desynchronized_for_test());

        session
            .commit_with_context_handle(
                &child_batch(3),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("3"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("2")),
                    selection: None,
                },
            )
            .expect("first recovery accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("first recovery output");
        assert!(!session.output_desynchronized_for_test());

        output_failure_hook.armed.store(true, Ordering::Release);
        session.commit_handle(&update_child_batch(4)).expect("second incremental commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("second output failure");
        assert!(session.output_desynchronized_for_test());

        session
            .commit_with_context_handle(
                &update_child_batch(5),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("5"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: None,
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: None,
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("4")),
                    selection: None,
                },
            )
            .expect("second recovery accepted");
        drain_ready_events(&session, 1);
        session.drain_output_handle(u32::MAX).expect("second recovery output");
        assert!(!session.output_desynchronized_for_test());
    }

    #[test]
    fn full_frame_recovery_repaints_an_empty_native_screen() {
        let output_failure_hook =
            Arc::new(super::OutputFailureHook { armed: AtomicBool::new(true) });
        let session = NativeSession::with_event_limit_and_output_failure_hook(
            2,
            Arc::clone(&output_failure_hook),
        );
        session.commit_handle(&root_batch(1)).expect("empty root commit accepted");
        wait_for_ready_events(&session);
        session.drain_events_handle(1).expect_err("initial output failure");
        assert!(session.output_desynchronized_for_test());

        session
            .commit_with_context_handle(
                &root_batch(2),
                super::NativeCommitContext {
                    session_generation: String::from("1"),
                    scene_revision: String::from("2"),
                    root_epoch: String::from("0"),
                    columns: 80,
                    rows: 24,
                    frame: None,
                    unicode_profile: None,
                    style_states: None,
                    target_bindings: None,
                    overlays: None,
                    color_depth: None,
                    no_color: None,
                    profile: Some(super::NativeOutputProfile {
                        kind: String::from("ansi"),
                        name: None,
                        color_depth: None,
                        no_color: None,
                        osc8: None,
                    }),
                    capability_snapshot: None,
                    reduced_motion: None,
                    modes: Some(super::NativeTerminalModes {
                        alternate_screen: false,
                        bracketed_paste: false,
                        cursor: true,
                        mouse: false,
                    }),
                    full_frame: Some(true),
                    recovery_of_transaction: Some(String::from("1")),
                    selection: None,
                },
            )
            .expect("empty full-frame recovery accepted");
        let recovered = drain_ready_events(&session, 1);
        assert_eq!(recovered[0].transaction, "2");
        assert!(!session.output_desynchronized_for_test());
        assert!(
            session
                .drain_output_handle(u32::MAX)
                .expect("empty recovery output")
                .starts_with(b"\x1b[2J\x1b[H")
        );
    }

    #[test]
    fn disposal_cancels_input_output_and_rejects_late_native_work() {
        let session = NativeSession::with_event_limit(3);
        session.commit_handle(&root_batch(1)).expect("commit accepted");
        session.feed_input_handle(b"x").expect("input accepted");
        session.dispose_handle().expect("dispose");

        assert_eq!(session.wake_count_handle(), 0);
        assert!(session.commit_handle(&batch(2)).is_err());
        assert!(session.feed_input_handle(b"y").is_err());
        assert!(session.drain_output_handle(10).is_err());
    }

    #[test]
    fn deferred_execution_preserves_admission_order() {
        let session = NativeSession::with_event_limit(3);

        session.commit_handle(&root_batch(1)).expect("root accepted");
        session.commit_handle(&child_batch(2)).expect("child accepted");
        wait_for_ready_events_count(&session, 2);
        let events = session.drain_events_handle(2).expect("ordered drain");

        assert_eq!(
            events.iter().map(|event| event.transaction.as_str()).collect::<Vec<_>>(),
            ["1", "2"]
        );
        assert_eq!(events[0].node_count, 1);
        assert_eq!(events[1].node_count, 2);
    }

    #[test]
    fn failed_execution_keeps_later_admitted_work_draining() {
        let session = NativeSession::with_event_limit(2);

        session.commit_handle(&invalid_batch(1)).expect("invalid engine batch admitted");
        session.commit_handle(&root_batch(2)).expect("valid batch admitted");

        wait_for_ready_events(&session);
        let error =
            session.drain_events_handle(1).expect_err("invalid batch fails during execution");
        assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
        assert!(
            !session
                .failed_commit_requires_recovery_handle()
                .expect("execution failure does not require output recovery")
        );
        assert_eq!(
            session
                .failed_commit_transaction_handle()
                .expect("failed execution transaction witness"),
            Some(String::from("1"))
        );
        assert_eq!(session.pending_events_handle().expect("remaining queue"), 1);

        let events = drain_ready_events(&session, 1);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction, "2");
        assert_eq!(events[0].node_count, 1);
        assert_eq!(session.pending_events_handle().expect("empty queue"), 0);
    }

    #[test]
    fn multi_event_drain_preserves_completion_order_when_later_execution_fails() {
        let session = NativeSession::with_event_limit(2);

        session.commit_handle(&root_batch(1)).expect("valid batch admitted");
        session.commit_handle(&invalid_after_root_batch(2)).expect("invalid engine batch admitted");

        wait_for_ready_events_count(&session, 2);
        let events = session
            .drain_events_handle(2)
            .expect("successful completion drains before a later error");
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].transaction, "1");
        assert_eq!(session.pending_events_handle().expect("later error remains queued"), 1);
        assert_eq!(session.last_frame_revision_handle().expect("revision query"), Some(1));

        assert_eq!(
            session.drain_events_handle(1).expect_err("invalid batch still fails").kind(),
            BindingErrorKind::InvalidInput
        );
        assert_eq!(session.pending_ready_events_handle().expect("error is consumed once"), 0);
    }

    #[test]
    fn bounded_queue_rejects_before_engine_mutation() {
        let session = NativeSession::with_event_limit(1);

        session.commit_handle(&batch(1)).expect("first commit accepted");
        let error = session.commit_handle(&batch(2)).expect_err("full queue rejects");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(drain_ready_events(&session, 1).len(), 1);
        assert!(session.commit_handle(&batch(2)).is_ok());
    }

    #[test]
    fn concurrent_admissions_are_serialized_and_bounded() {
        let render_hook = super::RenderDelayHook::new();
        let session =
            Arc::new(NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&render_hook)));
        session.commit_handle(&batch(1)).expect("initial commit accepted");
        render_hook.entered.wait();

        let start = Arc::new(Barrier::new(9));
        let outcomes = Arc::new(Mutex::new(Vec::new()));
        let mut workers = Vec::new();
        for transaction in 2..=9 {
            let session = Arc::clone(&session);
            let start = Arc::clone(&start);
            let outcomes = Arc::clone(&outcomes);
            workers.push(std::thread::spawn(move || {
                start.wait();
                let outcome = session
                    .commit_handle(&batch(transaction))
                    .map(|acknowledgement| acknowledgement.transaction)
                    .map_err(|error| error.kind());
                outcomes.lock().expect("outcome lock").push((transaction, outcome));
            }));
        }
        start.wait();
        for worker in workers {
            worker.join().expect("admission worker does not panic");
        }

        let outcomes = outcomes.lock().expect("outcomes lock").clone();
        let accepted = outcomes
            .iter()
            .filter_map(|(_, result)| result.as_ref().ok())
            .cloned()
            .collect::<Vec<_>>();
        assert_eq!(accepted.len(), 3);
        assert!(outcomes.iter().filter(|(_, result)| result.is_err()).all(|(_, result)| {
            result.as_ref().expect_err("rejected admission").eq(&BindingErrorKind::InvalidState)
        }));

        render_hook.release.wait();
        wait_for_ready_events_count(&session, accepted.len() + 1);
        let mut events = Vec::new();
        let mut canceled = Vec::new();
        for _ in 0..=accepted.len() {
            wait_for_ready_events(&session);
            match session.drain_events_handle(1) {
                Ok(mut completed) => events.append(&mut completed),
                Err(error) => {
                    assert_eq!(error.kind(), BindingErrorKind::InvalidState);
                    canceled.push(
                        session
                            .failed_commit_transaction_handle()
                            .expect("canceled transaction witness")
                            .expect("canceled commit transaction"),
                    );
                }
            }
        }
        assert_eq!(events[0].transaction, "1");
        let mut completed =
            events.iter().skip(1).map(|event| event.transaction.clone()).collect::<Vec<_>>();
        completed.extend(canceled);
        let mut expected = accepted;
        expected.sort_unstable();
        completed.sort_unstable();
        assert_eq!(completed, expected);
    }

    #[test]
    fn default_queue_capacity_matches_protocol_limit() {
        let session = NativeSession::new_headless_handle();

        for transaction in 1..=u64::from(MAX_PENDING_COMMITS) {
            session.commit_handle(&batch(transaction)).expect("protocol limit is admitted");
        }
        let error = session
            .commit_handle(&batch(u64::from(MAX_PENDING_COMMITS) + 1))
            .expect_err("commits beyond the protocol limit are rejected");

        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert_eq!(
            session.pending_events_handle().expect("pending events"),
            usize::from(MAX_PENDING_COMMITS)
        );
    }

    #[test]
    fn pending_work_byte_budget_rejects_stalled_large_input_before_count_limit() {
        let render_hook = super::RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(
            usize::from(MAX_PENDING_COMMITS),
            Arc::clone(&render_hook),
        );
        session.commit_handle(&batch(1)).expect("initial commit accepted");
        render_hook.entered.wait();

        let payload = vec![b'x'; 60_000];
        let mut input = Vec::with_capacity(payload.len() + 12);
        input.extend_from_slice(b"\x1b[200~");
        input.extend_from_slice(&payload);
        input.extend_from_slice(b"\x1b[201~");

        let mut accepted = 0usize;
        let error = loop {
            match session.feed_input_handle(&input) {
                Ok(count) => {
                    assert_eq!(count, 1);
                    accepted = accepted.saturating_add(1);
                    assert!(accepted < usize::from(MAX_PENDING_COMMITS));
                }
                Err(error) => break error,
            }
        };
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert!(accepted > 0);
        assert!(accepted < usize::from(MAX_PENDING_COMMITS));
        assert_eq!(session.pending_input_events_handle().expect("pending input count"), accepted);

        render_hook.release.wait();
        let drained = drain_ready_input(
            &session,
            u32::try_from(accepted).expect("accepted input count fits Node-API range"),
        );
        assert_eq!(drained.events.len(), accepted);
        assert_eq!(session.pending_input_events_handle().expect("input budget released"), 0);
        assert_eq!(session.feed_input_handle(&input).expect("released input budget"), 1);
    }

    #[test]
    fn pending_work_byte_budget_rejects_oversized_commit_context_without_admission() {
        let session = NativeSession::new_headless_handle();
        let context = super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from("0"),
            root_epoch: String::from("0"),
            columns: 80,
            rows: 24,
            frame: Some("x".repeat(super::session::DEFAULT_PENDING_WORK_BYTES + 1)),
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            style_states: None,
            selection: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
        };

        let error = session
            .commit_with_context_handle(&batch(1), context)
            .expect_err("oversized context must fail closed");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert_eq!(session.pending_events_handle().expect("no context admission"), 0);
    }

    #[test]
    fn pending_work_byte_budget_rejects_many_sparse_style_state_maps() {
        let session = NativeSession::new_headless_handle();
        let style_states = (1..=8_192)
            .map(|node| super::NativeStyleStateEvidence {
                node: node.to_string(),
                generation: String::from("1"),
                hover: None,
                focus: None,
                focus_visible: None,
                focus_within: None,
                active: None,
                selected: None,
                disabled: None,
                checked: None,
                expanded: None,
                data_states: Some(vec![super::NativeStyleDataState {
                    key: String::from("k"),
                    value: String::from("v"),
                }]),
            })
            .collect();
        let context = super::NativeCommitContext {
            session_generation: String::from("1"),
            scene_revision: String::from("0"),
            root_epoch: String::from("0"),
            columns: 80,
            rows: 24,
            frame: None,
            target_bindings: None,
            overlays: None,
            color_depth: None,
            no_color: None,
            profile: None,
            unicode_profile: None,
            capability_snapshot: None,
            style_states: Some(style_states),
            selection: None,
            reduced_motion: None,
            modes: None,
            full_frame: None,
            recovery_of_transaction: None,
        };

        let error = session
            .commit_with_context_handle(&batch(1), context)
            .expect_err("sparse style-state maps must fail closed before admission");
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert_eq!(session.pending_events_handle().expect("no style-state admission"), 0);
    }

    #[test]
    fn pending_work_byte_budget_rejects_maximum_batches_before_count_limit() {
        let render_hook = super::RenderDelayHook::new();
        let session = NativeSession::with_event_limit_and_render_hook(
            usize::from(MAX_PENDING_COMMITS),
            Arc::clone(&render_hook),
        );
        session.commit_handle(&batch(1)).expect("initial commit accepted");
        render_hook.entered.wait();

        let large_batch = |transaction| {
            let source = BoundedText::try_from_str(&"x".repeat(60_000), MAX_TEXT_BYTES)
                .expect("bounded style class source");
            let mut operations = vec![Mutation::SetStyleClasses { handle: handle(1), source }];
            operations.extend((0..3_500).map(|_| Mutation::Delete { handle: handle(1) }));
            operations.push(Mutation::Commit {
                transaction: TransactionId::new(transaction).expect("transaction"),
            });
            MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
                .expect("large batch")
                .encode()
                .expect("large batch encoding")
        };

        let mut accepted = 0usize;
        let error = loop {
            match session.commit_handle(&large_batch(accepted as u64 + 2)) {
                Ok(_) => {
                    accepted = accepted.saturating_add(1);
                    assert!(accepted < usize::from(MAX_PENDING_COMMITS));
                }
                Err(error) => break error,
            }
        };
        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("pending work"));
        assert!(accepted > 0);
        assert!(accepted < usize::from(MAX_PENDING_COMMITS));

        render_hook.release.wait();
    }

    #[test]
    fn disposal_rejects_commit_and_drain() {
        let session = NativeSession::with_event_limit(2);
        session.dispose_handle().expect("dispose");

        assert_eq!(
            session.commit_handle(&batch(1)).expect_err("commit rejected").kind(),
            BindingErrorKind::InvalidState
        );
        assert_eq!(
            session.drain_events_handle(1).expect_err("drain rejected").kind(),
            BindingErrorKind::InvalidState
        );
    }

    #[test]
    fn disposal_releases_queued_events_and_wake_state() {
        let session = NativeSession::with_event_limit(2);
        session.commit_handle(&batch(1)).expect("commit accepted");
        assert_eq!(session.pending_events_handle().expect("pending events"), 1);
        assert_eq!(session.wake_count_handle(), 1);

        session.dispose_handle().expect("dispose");
        assert_eq!(session.wake_count_handle(), 0);
        assert_eq!(
            session.pending_events_handle().expect_err("disposed pending query"),
            BindingError::invalid_state("native session is already disposed")
        );
    }

    #[test]
    fn disposal_retries_after_a_referenced_wake_handler_is_released() {
        let session = NativeSession::with_event_limit(2);
        session
            .replace_test_wake_handler(Arc::new(AtomicU64::new(0)))
            .expect("wake handler installs");
        let retained = session
            .wake_handler
            .lock()
            .expect("wake handler lock")
            .as_ref()
            .cloned()
            .expect("wake handler retained");

        let error = session
            .dispose_handle()
            .expect_err("referenced wake handler defers disposal completion");
        assert_eq!(error.kind(), BindingErrorKind::Internal);
        assert!(!session.is_disposed_handle().expect("cleanup is not complete"));

        drop(retained);
        session.dispose_handle().expect("disposal retries after the handler reference is released");
        assert!(session.wake_handler.lock().expect("wake handler lock").is_none());
        session.dispose_handle().expect("completed disposal is a no-op");
    }

    #[test]
    fn disposal_retries_after_final_pixel_cleanup_failure() {
        let session = NativeSession::with_event_limit(2);
        session.pixel_surfaces.fail_next_clear();

        let error = session.dispose_handle().expect_err("injected pixel cleanup failure");
        assert_eq!(error.kind(), BindingErrorKind::Internal);
        assert!(!session.is_disposed_handle().expect("failed cleanup remains active"));

        session.dispose_handle().expect("pixel cleanup retry succeeds");
        assert!(session.is_disposed_handle().expect("cleanup completed"));
        session.dispose_handle().expect("completed disposal is a no-op");
    }

    fn blocked_dispatch_hook() -> Arc<super::WakeDispatchHook> {
        Arc::new(super::WakeDispatchHook {
            armed: AtomicBool::new(true),
            entered: Arc::new(Barrier::new(2)),
            release: Arc::new(Barrier::new(2)),
        })
    }

    #[test]
    fn commit_admission_serializes_with_wake_handler_replacement() {
        let hook = blocked_dispatch_hook();
        let session = Arc::new(NativeSession::with_event_limit_and_wake_hook(2, Arc::clone(&hook)));
        let old_wake_count = Arc::new(AtomicU64::new(0));
        session
            .replace_test_wake_handler(Arc::clone(&old_wake_count))
            .expect("initial wake handler installs");
        drop(old_wake_count);

        let commit_session = Arc::clone(&session);
        let commit = std::thread::spawn(move || commit_session.commit_handle(&batch(1)));
        hook.entered.wait();

        let replacement_started = Arc::new(Barrier::new(2));
        let replacement_session = Arc::clone(&session);
        let replacement_wake_count = Arc::new(AtomicU64::new(0));
        let replacement_wake_count_for_thread = Arc::clone(&replacement_wake_count);
        let replacement_started_for_thread = Arc::clone(&replacement_started);
        let replacement = std::thread::spawn(move || {
            replacement_started_for_thread.wait();
            replacement_session.replace_test_wake_handler(replacement_wake_count_for_thread)
        });
        replacement_started.wait();

        hook.release.wait();
        let acknowledgement =
            commit.join().expect("commit thread does not panic").expect("commit succeeds");
        assert!(acknowledgement.accepted);
        assert!(acknowledgement.woke);
        replacement
            .join()
            .expect("replacement thread does not panic")
            .expect("replacement succeeds after admission");
        wait_for_wake_count(&replacement_wake_count, 1);
        assert_eq!(session.pending_events_handle().expect("pending event"), 1);
        assert_eq!(session.wake_count_handle(), 1);
        assert_eq!(replacement_wake_count.load(Ordering::Acquire), 1);

        drop(replacement_wake_count);
        session.dispose_handle().expect("cleanup succeeds");
        assert!(session.is_disposed_handle().expect("cleanup completed"));
        assert_eq!(session.wake_count_handle(), 0);
    }

    #[test]
    fn commit_admission_serializes_with_disposal_cleanup() {
        let hook = blocked_dispatch_hook();
        let session = Arc::new(NativeSession::with_event_limit_and_wake_hook(2, Arc::clone(&hook)));
        let wake_count = Arc::new(AtomicU64::new(0));
        session.replace_test_wake_handler(wake_count).expect("wake handler installs");

        let commit_session = Arc::clone(&session);
        let commit = std::thread::spawn(move || commit_session.commit_handle(&batch(1)));
        hook.entered.wait();

        let dispose_started = Arc::new(Barrier::new(2));
        let dispose_session = Arc::clone(&session);
        let dispose_started_for_thread = Arc::clone(&dispose_started);
        let dispose = std::thread::spawn(move || {
            dispose_started_for_thread.wait();
            dispose_session.dispose_handle()
        });
        dispose_started.wait();

        hook.release.wait();
        let acknowledgement =
            commit.join().expect("commit thread does not panic").expect("commit succeeds");
        assert!(acknowledgement.accepted);
        assert!(acknowledgement.woke);
        dispose
            .join()
            .expect("dispose thread does not panic")
            .expect("dispose succeeds after admission");
        assert!(session.is_disposed_handle().expect("cleanup completed"));
        assert_eq!(session.wake_count_handle(), 0);
        assert_eq!(
            session.pending_events_handle().expect_err("disposed queue is inaccessible").kind(),
            BindingErrorKind::InvalidState
        );
    }

    #[test]
    fn bounded_commit_close_corpus_has_no_late_wake_or_panic() {
        for transaction in 1..=32 {
            let session = Arc::new(NativeSession::with_event_limit(2));
            let barrier = Arc::new(Barrier::new(2));
            let writer = Arc::clone(&session);
            let ready = Arc::clone(&barrier);
            let bytes = batch(transaction);
            let join = std::thread::spawn(move || {
                ready.wait();
                let _ = writer.commit_handle(&bytes);
            });

            barrier.wait();
            session.dispose_handle().expect("close succeeds");
            join.join().expect("commit/close worker does not panic");
            assert!(session.is_disposed_handle().expect("disposed state"));
            assert_eq!(session.wake_count_handle(), 0);
        }
    }

    #[test]
    fn bounded_commit_drain_handler_replacement_dispose_corpus_has_no_panics() {
        for sequence in 0..3_125 {
            let result = catch_unwind(AssertUnwindSafe(|| run_bounded_interleaving(sequence)));
            assert!(result.is_ok(), "interleaving {sequence} panicked");
        }
    }
}
