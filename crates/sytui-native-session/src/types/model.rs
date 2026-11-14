use super::receipts::NativeHitTestReceipt;
#[cfg(feature = "napi")]
use napi_derive::napi;

/// Generation-stamped native terminal facts from one session, route and viewport.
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
    pub host_route: Option<String>,
    pub host_route_generation: Option<String>,
    pub host_route_epoch: Option<String>,
    pub native_session_generation: String,
    pub native_route_generation: String,
    pub resize_generation: String,
    /// Counts images the terminal freed that the session uploads again; a change
    /// asks the host for a repaint even when the backend is unchanged.
    pub graphics_reupload_generation: String,
    /// Renderer selected for the current proof: `kitty` or `cell`.
    pub render_backend: String,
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
    /// `aria-*` attributes (`key` is the name without its prefix).
    pub aria: Option<Vec<NativeStyleDataState>>,
    /// Group marker names this node carries (`""` is the bare `group`).
    pub groups: Option<Vec<String>>,
    /// Peer marker names this node carries (`""` is the bare `peer`).
    pub peers: Option<Vec<String>>,
    /// Query-container marker, when this node is a container.
    pub container: Option<NativeStyleContainer>,
}

/// A query-container marker; an empty name is the unnamed container.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleContainer {
    pub name: String,
}

/// One style diagnostic raised while evaluating official Tailwind programs.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleDiagnostic {
    /// Native node id (decimal) the program was evaluated on.
    pub handle: String,
    pub program_id: u32,
    pub candidate: String,
    pub property: String,
    pub value: String,
    pub code: String,
    pub reason: String,
    pub remedy: String,
}

/// One bounded data-state value carried with node-local style evidence.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleDataState {
    pub key: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TargetBinding {
    pub(crate) public_node: u64,
    pub(crate) native_node: u64,
    pub(crate) generation: u64,
}

/// A bounded integer rectangle emitted by the native layout solver.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryRect {
    pub column: i32,
    pub row: i32,
    pub width: u32,
    pub height: u32,
}

/// Scrollable extent and effective offset for one native placement.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometrySize {
    pub width: u32,
    pub height: u32,
}

/// Native cell offset applied while laying out descendants.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryScroll {
    pub columns: u32,
    pub rows: u32,
}

/// Generation-checked native identity retained by an applied geometry map.
#[derive(Debug, Clone, PartialEq, Eq)]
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

/// Generation-bound direct child and row offsets for one visible scroll anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryVisibleChildAnchor {
    pub child: NativeGeometryTarget,
    pub intra_child_row: u32,
    pub viewport_row: u32,
}

/// One retained placement with its generation and bounded cell geometry.
#[derive(Debug, Clone, PartialEq, Eq)]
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
    /// One visible direct-child anchor for a vertically scrollable placement.
    pub visible_child_anchor: Option<NativeGeometryVisibleChildAnchor>,
}

/// Native hit geometry derived from one applied layout solve.
#[derive(Debug, Clone, PartialEq, Eq)]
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
#[derive(Debug, Clone, PartialEq, Eq)]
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

/// Native layout evidence captured with an applied frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInteractionGeometry {
    pub geometry_hash: String,
    pub witness: NativeGeometryWitness,
    pub active_conditions: Vec<String>,
    pub placements: Vec<NativeGeometryPlacement>,
    pub hit_regions: Vec<NativeGeometryHitRegion>,
    /// Set by the host event drain only: the entries as packed records, with
    /// `placements` and `hit_regions` left empty.
    pub packed: Option<NativeGeometryPacked>,
}

/// The entries of one drained geometry as fixed-width `u32` records, so the host
/// reads them from typed arrays instead of one object per entry.
///
/// Identities are `u64` values split into a low and a high word, signed cells keep
/// their two's-complement bits, and an absent optional field is zero with its flag
/// bit clear. The host decoder in `native-geometry-packed.ts` mirrors both layouts.
///
/// A placement is 43 words: flags (bit 0 owner, 1 native owner, 2 clipped rect,
/// 3 visible, 4 overlay, 5 backdrop, 6 modal scope, 7 visible child anchor), node,
/// generation, owner, native node, native owner, rect, content rect, clipped rect
/// (column, row, width, height each), scroll extent (width, height), scroll offset
/// (columns, rows), z-index, source order, modal scope and anchor child (node,
/// generation, native node each), intra-child row, viewport row.
///
/// A hit region is 42 words: flags (bit 0 clip rect, 1 owner span, 2 visible,
/// 3 backdrop, 4 modal scope, 5 `pointer-events: none`, 6 disabled, 7 rounded mask),
/// target, owner, rect, clip rect, owner span, scroll offset, paint order, modal
/// scope, mask bounds, mask depth, mask shape generation, mask byte count. Mask
/// bytes follow each other in `masks` in record order.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object, object_to_js = false))]
pub struct NativeGeometryPacked {
    /// True when the records patch the geometry last delivered to the host;
    /// false replaces it.
    pub delta: bool,
    pub placements: Vec<u32>,
    pub hit_regions: Vec<u32>,
    pub masks: Vec<u8>,
    /// Native nodes of placements dropped since the baseline (delta only).
    pub removed_placements: Vec<u32>,
    /// Target and owner native nodes of hit regions dropped since the baseline (delta only).
    pub removed_hit_regions: Vec<u32>,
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
#[cfg_attr(feature = "napi", napi(object, object_to_js = false))]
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

/// One synchronous structural caret query tied to a complete native hit receipt.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputCaretQuery {
    pub hit_test: NativeHitTestReceipt,
    pub expected_target: NativeInputTarget,
    pub expected_displayed_value: String,
}

/// A grapheme-boundary source-map offset witnessed by one applied native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputCaretCandidate {
    pub transaction: String,
    pub session_generation: String,
    pub scene_revision: String,
    pub root_epoch: String,
    pub target: NativeInputTarget,
    pub source_offset_utf16: u32,
    pub affinity: String,
}
