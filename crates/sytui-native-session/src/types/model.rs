//! Node-API records the native session exchanges: observations, geometry, frames and snapshots.

use super::receipts::NativeHitTestReceipt;
#[cfg(feature = "napi")]
use napi_derive::napi;

/// Generation-stamped native terminal facts from one session, route and viewport.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTerminalObservation {
    /// Route kind the session is attached to.
    pub route: String,
    /// Terminal width in columns.
    pub columns: u32,
    /// Terminal height in rows.
    pub rows: u32,
    /// Color depth the terminal supports, when known.
    pub color_depth: Option<String>,
    /// Whether standard input is a terminal.
    pub input_is_terminal: bool,
    /// Whether standard output is a terminal.
    pub output_is_terminal: bool,
    /// Whether the session runs without a terminal.
    pub headless: bool,
    /// Route kind selected by the host, when known.
    pub host_route: Option<String>,
    /// Generation of the host route, as decimal text.
    pub host_route_generation: Option<String>,
    /// Epoch of the host route, as decimal text.
    pub host_route_epoch: Option<String>,
    /// Generation of the native session, as decimal text.
    pub native_session_generation: String,
    /// Generation of the native route, as decimal text.
    pub native_route_generation: String,
    /// Generation of the latest resize, as decimal text.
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
    /// Capability the observation concerns.
    pub feature: String,
    /// Observed state of the capability.
    pub state: String,
    /// Where the observation came from.
    pub source: String,
    /// Route generation the observation belongs to, as decimal text.
    pub route_generation: String,
    /// How the terminal recognized the capability.
    pub recognition: String,
    /// Whether the observation conflicts with another source.
    pub conflict: bool,
}

/// Immutable capability evidence snapshot for one route generation.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCapabilitySnapshot {
    /// Route kind selected by the owning host, when known.
    pub route: Option<String>,
    /// Route generation the snapshot belongs to, as decimal text.
    pub route_generation: String,
    /// Observations in the snapshot.
    pub evidence: Vec<NativeCapabilityEvidence>,
}

/// One generation-scoped node-local interaction-state observation carried
/// across a native commit boundary.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleStateEvidence {
    /// Public node identifier, as decimal text.
    pub node: String,
    /// Node generation, as decimal text.
    pub generation: String,
    /// Pointer hover evidence.
    pub hover: Option<bool>,
    /// Focus evidence.
    pub focus: Option<bool>,
    /// Keyboard-visible focus evidence.
    pub focus_visible: Option<bool>,
    /// Descendant-focus evidence.
    pub focus_within: Option<bool>,
    /// Activation evidence.
    pub active: Option<bool>,
    /// Selection evidence.
    pub selected: Option<bool>,
    /// Disabled evidence.
    pub disabled: Option<bool>,
    /// Checked evidence.
    pub checked: Option<bool>,
    /// Expanded evidence.
    pub expanded: Option<bool>,
    /// `data-*` attributes carried by the node.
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
    /// Container name; empty for the unnamed container.
    pub name: String,
}

/// One style diagnostic raised while evaluating official Tailwind programs.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleDiagnostic {
    /// Native node id (decimal) the program was evaluated on.
    pub handle: String,
    /// Identifier of the program that raised the diagnostic.
    pub program_id: u32,
    /// Class name that produced the program.
    pub candidate: String,
    /// Property the diagnostic concerns.
    pub property: String,
    /// Value that was refused.
    pub value: String,
    /// Stable diagnostic code.
    pub code: String,
    /// Why the value was refused.
    pub reason: String,
    /// Suggested remedy.
    pub remedy: String,
}

/// One bounded data-state value carried with node-local style evidence.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleDataState {
    /// Attribute name without its prefix.
    pub key: String,
    /// Attribute value.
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
    /// Zero-based left column.
    pub column: i32,
    /// Zero-based top row.
    pub row: i32,
    /// Width in columns.
    pub width: u32,
    /// Height in rows.
    pub height: u32,
}

/// Scrollable extent and effective offset for one native placement.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometrySize {
    /// Width in columns.
    pub width: u32,
    /// Height in rows.
    pub height: u32,
}

/// Native cell offset applied while laying out descendants.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryScroll {
    /// Columns scrolled.
    pub columns: u32,
    /// Rows scrolled.
    pub rows: u32,
}

/// Generation-checked native identity retained by an applied geometry map.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryTarget {
    /// Public node identifier, as decimal text.
    pub node: String,
    /// Node generation, as decimal text.
    pub generation: String,
    /// Native node identifier, as decimal text.
    pub native_node: String,
}

/// Commit identity and viewport that produced one native geometry snapshot.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryWitness {
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Viewport width in columns.
    pub columns: u32,
    /// Viewport height in rows.
    pub rows: u32,
}

/// Generation-bound direct child and row offsets for one visible scroll anchor.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryVisibleChildAnchor {
    /// Direct child that anchors the scroll position.
    pub child: NativeGeometryTarget,
    /// Rows of the child above the viewport top.
    pub intra_child_row: u32,
    /// Viewport row at which the child's visible part starts.
    pub viewport_row: u32,
}

/// One retained placement with its generation and bounded cell geometry.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryPlacement {
    /// Public node identifier, as decimal text.
    pub node: String,
    /// Node generation, as decimal text.
    pub generation: String,
    /// Public owner identifier, when the node has an owner.
    pub owner: Option<String>,
    /// Native node identifier, as decimal text.
    pub native_node: String,
    /// Native owner identifier, when the node has an owner.
    pub native_owner: Option<String>,
    /// Border box.
    pub rect: NativeGeometryRect,
    /// Content box.
    pub content_rect: NativeGeometryRect,
    /// Visible part of the border box, when clipped.
    pub clipped_rect: Option<NativeGeometryRect>,
    /// Scrollable extent.
    pub scroll_extent: NativeGeometrySize,
    /// Effective scroll offset.
    pub scroll_offset: NativeGeometryScroll,
    /// Whether the placement is visible.
    pub visible: bool,
    /// Whether the placement belongs to an overlay.
    pub is_overlay: bool,
    /// Stacking order along the z axis.
    pub z_index: i32,
    /// Position in layout traversal order.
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
    /// Node that receives hits in the region.
    pub target: NativeGeometryTarget,
    /// Node that owns the region.
    pub owner: NativeGeometryTarget,
    /// Region rectangle.
    pub rect: NativeGeometryRect,
    /// Clip applied to the region, when clipped.
    pub clip_rect: Option<NativeGeometryRect>,
    /// Span of the owner the region covers, when partial.
    pub owner_span: Option<NativeGeometryRect>,
    /// Scroll offset applied to the region.
    pub scroll_offset: NativeGeometryScroll,
    /// Whether the region is visible.
    pub visible: bool,
    /// Paint order used to resolve overlapping regions.
    pub paint_order: u32,
    /// Explicit stacking evidence identifying a passive backdrop.
    pub backdrop: bool,
    /// Generation-bound modal scope for this hit target, when present.
    pub modal_scope: Option<NativeGeometryTarget>,
    /// Resolved `pointer-events` value.
    pub pointer_events: String,
    /// Whether the target is disabled.
    pub disabled: bool,
    /// Rounded-corner mask, when the region is not rectangular.
    pub rounded_mask: Option<NativeGeometryMask>,
}

/// Generation-bound binary rounded/cross-plane visibility mask.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryMask {
    /// Rectangle the mask covers.
    pub bounds: NativeGeometryRect,
    /// Mask depth in bits per cell.
    pub depth: u32,
    /// Generation of the shape the mask was built from, as decimal text.
    pub shape_generation: String,
    /// Mask bytes.
    pub data: Vec<u8>,
}

/// Generation-bound rounded hit mask supplied by the standalone test helper.
#[derive(Debug, Clone)]
pub struct NativeHitTestMask {
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Viewport width in columns.
    pub columns: u32,
    /// Viewport height in rows.
    pub rows: u32,
    /// Hash of the geometry the mask applies to.
    pub geometry_hash: String,
    /// Hit region the mask belongs to.
    pub region: NativeGeometryTarget,
    /// Hit target the mask belongs to.
    pub target: NativeGeometryTarget,
    /// Mask to apply.
    pub mask: NativeGeometryMask,
}

/// Commit-bound pointer capture request owned by the standalone test helper.
#[derive(Debug, Clone)]
pub struct NativeHitTestCaptureRequest {
    /// Pointer identifier.
    pub pointer_id: String,
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Viewport width in columns.
    pub columns: u32,
    /// Viewport height in rows.
    pub rows: u32,
    /// Hash of the geometry the capture applies to.
    pub geometry_hash: String,
    /// Placement the pointer is captured in.
    pub placement: NativeGeometryTarget,
    /// Node that captures the pointer.
    pub target: NativeGeometryTarget,
}

/// Commit-bound pointer capture release request owned by the standalone test helper.
#[derive(Debug, Clone)]
pub struct NativeHitTestReleaseRequest {
    /// Pointer identifier.
    pub pointer_id: String,
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Viewport width in columns.
    pub columns: u32,
    /// Viewport height in rows.
    pub rows: u32,
    /// Hash of the geometry the release applies to.
    pub geometry_hash: String,
    /// Placement the pointer was captured in.
    pub placement: NativeGeometryTarget,
    /// Node that holds the capture.
    pub target: NativeGeometryTarget,
}

/// Native layout evidence captured with an applied frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInteractionGeometry {
    /// Hash that identifies the solved geometry.
    pub geometry_hash: String,
    /// Commit and viewport that produced the geometry.
    pub witness: NativeGeometryWitness,
    /// Conditions active when the geometry was solved.
    pub active_conditions: Vec<String>,
    /// Placements of retained nodes.
    pub placements: Vec<NativeGeometryPlacement>,
    /// Hit regions for pointer routing.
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
    /// Packed placement records.
    pub placements: Vec<u32>,
    /// Packed hit-region records.
    pub hit_regions: Vec<u32>,
    /// Mask bytes in record order.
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
    /// Span identifier.
    pub id: String,
    /// Screen row.
    pub row: u32,
    /// Screen column of the head cell.
    pub column: u32,
    /// Width in terminal cells.
    pub width: u32,
    /// Grapheme text.
    pub text: String,
    /// Identifier of the style the grapheme is painted with.
    pub style_id: String,
    /// Start of the source range, in UTF-16 code units.
    pub source_start: Option<u32>,
    /// End of the source range, in UTF-16 code units.
    pub source_end: Option<u32>,
    /// Node that owns the source text.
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
    /// Cell role: empty, head or continuation.
    pub kind: String,
    /// Span the cell belongs to, when occupied.
    pub span_id: Option<String>,
    /// Offset of the cell from the head cell of its span.
    pub head_offset: Option<u32>,
    /// Identifier of the style the cell is painted with.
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
    /// Screen column.
    pub column: u32,
    /// Screen row.
    pub row: u32,
    /// Whether the cursor is shown.
    pub visible: bool,
    /// Cursor shape name.
    pub shape: String,
}

/// Content-bound visual evidence captured from one applied native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object, object_to_js = false))]
pub struct NativeFrameSnapshot {
    /// Hash of the frame content.
    pub frame_hash: String,
    /// Canonical Unicode profile that produced all span widths in this frame.
    pub unicode_profile: String,
    /// Screen width in columns.
    pub columns: u32,
    /// Screen height in rows.
    pub rows: u32,
    /// Graphemes in the frame.
    pub spans: Vec<NativeFrameSpan>,
    /// Cells of the screen in row-major order.
    pub cells: Vec<NativeFrameCell>,
    /// Resolved cursor, when one is shown.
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
    /// Node identifier, as decimal text.
    pub id: String,
    /// Node kind.
    pub kind: String,
    /// Identifiers of the child nodes in order.
    pub children: Vec<String>,
    /// Text content, for text nodes.
    pub text: Option<String>,
}

/// The retained scene after the native engine applied a commit.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSceneSnapshot {
    /// Identifier of the root node, when the scene is not empty.
    pub root_id: Option<String>,
    /// Retained nodes.
    pub nodes: Vec<NativeSceneNodeSnapshot>,
}

/// Authored utility classes observed by the native style boundary.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeStyleSnapshot {
    /// Utility classes observed, in order.
    pub classes: Vec<String>,
}

/// Deterministic focus order observed from native retained style state.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeFocusSnapshot {
    /// Identifier of the focused node, when one is focused.
    pub focused_node_id: Option<String>,
    /// Identifiers of focusable nodes in focus order.
    pub order: Vec<String>,
    /// Focus scope the order belongs to.
    pub scope: String,
}

/// Semantic state flags of one node.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticStateSnapshot {
    /// Checked state, when the node is checkable.
    pub checked: Option<bool>,
    /// Whether the node is disabled.
    pub disabled: bool,
    /// Expanded state, when the node is expandable.
    pub expanded: Option<bool>,
    /// Whether the node is selected.
    pub selected: bool,
}

/// A range of text within a semantic node.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticTextRange {
    /// Start offset.
    pub start: u32,
    /// End offset.
    pub end: u32,
}

/// One node of the accessibility projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticNodeSnapshot {
    /// Actions the node supports.
    pub actions: Vec<String>,
    /// Bounds of the node, when it has any.
    pub bounds: Option<NativeGeometryRect>,
    /// Accessible description, when set.
    pub description: Option<String>,
    /// Node identifier, as decimal text.
    pub id: String,
    /// Accessible name.
    pub name: String,
    /// Identifier of the parent node, when it has one.
    pub parent_id: Option<String>,
    /// Whether the node's content is withheld.
    pub redacted: bool,
    /// Relationships to other nodes.
    pub relationships: Vec<String>,
    /// Semantic role.
    pub role: String,
    /// State flags.
    pub state: NativeSemanticStateSnapshot,
    /// Range of the node's text, when it has one.
    pub text_range: Option<NativeSemanticTextRange>,
    /// Current value, when the node has one.
    pub value: Option<String>,
}

/// The text of one node in the textual accessibility projection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticTextProjection {
    /// Identifier of the node the text belongs to.
    pub node_id: String,
    /// Position of the text in reading order.
    pub order: u32,
    /// Text content.
    pub text: String,
}

/// A live-region announcement.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticLiveUpdate {
    /// Identifier of the live region node.
    pub node_id: String,
    /// Politeness of the announcement.
    pub politeness: String,
    /// Text to announce.
    pub text: String,
}

/// Rust-owned accessibility projection for the committed retained scene.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticSnapshot {
    /// Identifier of the accessibility specification contract.
    pub spec_contract_id: String,
    /// Revision of the accessibility specification, as decimal text.
    pub spec_revision: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Revision of this projection, as decimal text.
    pub revision: String,
    /// Identifier of the focused node, when one is focused.
    pub focused_node_id: Option<String>,
    /// Nodes of the projection.
    pub nodes: Vec<NativeSemanticNodeSnapshot>,
    /// Textual projection in reading order.
    pub textual_projection: Vec<NativeSemanticTextProjection>,
    /// Live-region announcements since the previous projection.
    pub live_updates: Vec<NativeSemanticLiveUpdate>,
    /// Whether the host must replace its copy instead of patching it.
    pub full_resync: bool,
}

/// The last keyboard input the native session routed.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputObservation {
    /// Callback token the input reached, when one did.
    pub callback_token: Option<String>,
    /// Identifier of the command the key resolved to.
    pub command_id: String,
    /// Key name.
    pub key: String,
    /// Modifier names held with the key.
    pub modifiers: Vec<String>,
    /// Routing outcome.
    pub outcome: String,
    /// Registration the input matched, when one did.
    pub registration: Option<String>,
    /// Input route kind.
    pub route: String,
    /// Event sequence number, as decimal text.
    pub sequence: String,
    /// Identifier of the target node, when one was targeted.
    pub target_id: Option<String>,
    /// Generation of the target node, when one was targeted.
    pub target_generation: Option<String>,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Route generation, as decimal text.
    pub route_generation: String,
}

/// One Rust-routed semantic event used by the cross-language authority.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeEventObservation {
    /// Callback token the event reached, when one did.
    pub callback_token: Option<String>,
    /// Event kind.
    pub kind: String,
    /// Key name, for key events.
    pub key: Option<String>,
    /// Modifier names held, for key events.
    pub modifiers: Option<Vec<String>>,
    /// Event sequence number, as decimal text.
    pub sequence: String,
    /// Identifier of the target node, when one was targeted.
    pub target_id: Option<String>,
    /// Identifier of the action, for action events.
    pub action_id: Option<String>,
    /// Identifier of the command, for command events.
    pub command_id: Option<String>,
    /// Input route kind, when the event came from input.
    pub input_route: Option<String>,
    /// Routing outcome, when the event was routed.
    pub outcome: Option<String>,
    /// Registration the event matched, when one did.
    pub registration: Option<String>,
    /// Generation of the target node, when one was targeted.
    pub target_generation: Option<String>,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Route generation, as decimal text.
    pub route_generation: String,
}

/// Bounded, read-only observables captured by the native session.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeAuthoritySnapshot {
    /// The retained scene.
    pub scene: NativeSceneSnapshot,
    /// The authored utility classes.
    pub style: NativeStyleSnapshot,
    /// The focus order.
    pub focus: NativeFocusSnapshot,
    /// The accessibility projection.
    pub semantic_snapshot: NativeSemanticSnapshot,
    /// The last routed input, when there is one.
    pub input: Option<NativeInputObservation>,
    /// Routed events since the previous snapshot.
    pub events: Vec<NativeEventObservation>,
}

/// The session, node and generation an input record targets.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputTarget {
    /// Session identifier, as decimal text.
    pub session: String,
    /// Node identifier, as decimal text.
    pub node: String,
    /// Node generation, as decimal text.
    pub generation: String,
}

/// One synchronous structural caret query tied to a complete native hit receipt.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputCaretQuery {
    /// Hit receipt the query is tied to.
    pub hit_test: NativeHitTestReceipt,
    /// Target the receipt is expected to resolve to.
    pub expected_target: NativeInputTarget,
    /// Displayed value the caret query expects.
    pub expected_displayed_value: String,
}

/// A grapheme-boundary source-map offset witnessed by one applied native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeInputCaretCandidate {
    /// Commit transaction identifier, as decimal text.
    pub transaction: String,
    /// Session generation, as decimal text.
    pub session_generation: String,
    /// Scene revision, as decimal text.
    pub scene_revision: String,
    /// Root epoch, as decimal text.
    pub root_epoch: String,
    /// Input target the caret belongs to.
    pub target: NativeInputTarget,
    /// Caret offset in the source value, in UTF-16 code units.
    pub source_offset_utf16: u32,
    /// Side of the grapheme boundary the caret prefers.
    pub affinity: String,
}
