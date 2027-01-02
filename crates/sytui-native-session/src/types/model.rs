//! Node-API records the native session exchanges: observations, geometry, frames and snapshots.

use super::geometry_model::NativeGeometryRect;
use super::receipts::NativeHitTestReceipt;
#[cfg(feature = "napi")]
use napi_derive::napi;

/// Generation-stamped native terminal facts from one session, route and viewport.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
#[expect(
    clippy::struct_excessive_bools,
    reason = "a flat record of independent facts for JavaScript"
)]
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
    /// The terminal's answer to the version query, when it gave one.
    pub terminal_version: Option<String>,
    /// Whether the terminal answered the keyboard-protocol query.
    pub keyboard_protocol: bool,
    /// Parameters of the device-attributes reply; `4` among them declares Sixel.
    pub device_attributes: Option<String>,
    /// Parameters of the secondary device-attributes reply.
    pub secondary_attributes: Option<String>,
    /// The Sixel geometry reply (XTSMGRAPHICS).
    pub graphics_attributes: Option<String>,
    /// `dark` or `light`, from the background colour the terminal reported.
    pub color_scheme: Option<String>,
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
    /// Why pixels stopped being drawn; absent while they are, and before they ever were.
    pub graphics_loss_reason: Option<String>,
    /// `cells` once the terminal settled on cells: no proof of pixels is running or still to be
    /// retried. `open` otherwise. A later proof opens it again.
    pub graphics_proof: String,
    /// Renderer selected for the current proof: `kitty` or `cell`.
    pub render_backend: String,
    /// Renderer the whole screen was last painted with; absent while it was not, or is mixed.
    pub painted_backend: Option<String>,
    /// The `graphics_reupload_generation` of that paint.
    pub painted_reupload_generation: Option<String>,
    /// The last frame left surfaces on cells; follow-up frames are still owed to their uploads.
    pub pictures_pending: bool,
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
    /// The node's own `dir` attribute: `ltr` or `rtl`.
    pub dir: Option<String>,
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

impl From<sytui_engine::StyleDiagnostic> for NativeStyleDiagnostic {
    fn from(diagnostic: sytui_engine::StyleDiagnostic) -> Self {
        Self {
            handle: diagnostic.handle.node().get().to_string(),
            program_id: diagnostic.program_id,
            candidate: diagnostic.candidate,
            property: diagnostic.property,
            value: diagnostic.value,
            code: diagnostic.code.to_owned(),
            reason: diagnostic.reason,
            remedy: diagnostic.remedy,
        }
    }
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

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct TargetBinding {
    pub(crate) public_node: u64,
    pub(crate) native_node: u64,
    pub(crate) generation: u64,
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
    /// Rows the drawn grapheme covers, from its own row down.
    pub rows: u32,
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

/// A selectable grapheme that something painted later lies over. It has no cells of its own.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCoveredSpan {
    /// Screen row.
    pub row: u32,
    /// Screen column of the first cell it was in.
    pub column: u32,
    /// Width in terminal cells.
    pub width: u32,
    /// Grapheme text.
    pub text: String,
    /// Start of the source range, in UTF-16 code units.
    pub source_start: Option<u32>,
    /// End of the source range, in UTF-16 code units.
    pub source_end: Option<u32>,
    /// Node that owns the source text.
    pub source_node: Option<String>,
    /// Node that is painted over it.
    pub cover: Option<String>,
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
    /// Selectable graphemes under something painted later, in the order they were covered.
    pub covered: Vec<NativeCoveredSpan>,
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
#[derive(Debug, Clone, PartialEq, Eq)]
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
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticTextRange {
    /// Start offset.
    pub start: u32,
    /// End offset.
    pub end: u32,
}

/// One node of the accessibility projection.
#[derive(Debug, Clone, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSemanticNodeSnapshot {
    /// Actions the node supports.
    pub actions: Vec<String>,
    /// Cells of the surface the node shows; none while it is hidden or scrolled out of view.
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
