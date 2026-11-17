#[cfg(feature = "napi")]
use napi_derive::napi;

use super::{NativeCapabilitySnapshot, NativeStyleStateEvidence};

/// Selects the native terminal boundary used by an opaque session.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeSessionOptions {
    /// Use a mode-free injected boundary when another host owns process stdio.
    pub headless: Option<bool>,
    /// Standalone Escape ambiguity window in milliseconds (default 50, positive).
    pub standalone_escape_timeout_ms: Option<u32>,
    /// `auto`, `cell` or `kitty`: the renderer the user chose. The session reads no environment
    /// variable for it.
    pub renderer: Option<String>,
    /// `<level>[,file=<path>]`: the diagnostic log setting. The session reads no environment
    /// variable for it.
    pub log: Option<String>,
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
    /// Optional renderer-wide selection in composed cell coordinates. Points
    /// outside the commit viewport are clamped to its last row or column,
    /// matching `TextSelectionController` normalization.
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
    /// Scroll the node holding focus evidence in this commit into view through
    /// its scroll owners before assembling the frame.
    pub reveal_focus: Option<bool>,
    /// Gestures to scroll by and the feel to scroll with; the engine decides rows in this commit.
    pub scroll: Option<NativeScrollInput>,
    /// Host-committed `prefers-color-scheme: dark` evidence for program conditions.
    pub dark: Option<bool>,
    /// Host-committed `hover: hover` evidence for program conditions.
    pub hover_capable: Option<bool>,
    /// Delta transport for `target_bindings` and `style_states`; absent for a
    /// self-contained context that carries both sets in full.
    pub delta: Option<NativeCommitContextDelta>,
}

/// Turns `target_bindings` and `style_states` of one commit context into
/// changes against the sets of the previously admitted commit context.
///
/// Native keeps those sets as a base and merges the changes before admission,
/// so a context that changed nothing stays tiny. A delta whose `base_serial`
/// is not the serial of the last admitted context is rejected.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCommitContextDelta {
    /// Serial this context leaves as the base of the next delta.
    pub serial: String,
    /// Serial of the base the carried entries change. Absent: the entries are
    /// the complete sets and replace the base.
    pub base_serial: Option<String>,
    /// Public node ids of target bindings that left the base.
    pub removed_target_bindings: Option<Vec<String>>,
    /// Node ids of style states that left the base.
    pub removed_style_states: Option<Vec<String>>,
}

/// Scroll gestures and feel selected by the owning host for one native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeScrollInput {
    /// Tunable constants; absent keeps the last ones the engine was given.
    pub feel: Option<NativeScrollFeel>,
    /// Gestures in the order they happened.
    pub commands: Vec<NativeScrollCommand>,
}

/// The tunable constants of scroll feel.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeScrollFeel {
    /// Rows of a lone wheel notch; 1 turns acceleration off.
    pub notch_rows: Option<u32>,
    /// Whether page, end, scrollbar and focus jumps glide.
    pub animate: Option<bool>,
}

/// One gesture of the host: a wheel report, a key or a scroll request.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeScrollCommand {
    /// `wheel`, `line`, `page`, `home`, `end` or `to`.
    pub kind: String,
    /// Native node under the pointer or holding focus; `to` names the container itself.
    pub node: String,
    /// Rows of a `wheel` or `line`, pages of a `page`, the row of a `to`.
    pub amount: Option<i32>,
    /// Whether a `to` glides.
    pub smooth: Option<bool>,
    /// Milliseconds on the host's monotonic clock when the report was seen.
    pub at_millis: f64,
    /// Native node whose subtree the gesture may not leave, such as an open modal.
    pub scope: Option<String>,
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
    /// Rectangle commands supply extents; retained commands supply only their root origin.
    pub kind: String,
    pub id: String,
    pub owner: String,
    pub x: i32,
    pub y: i32,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub z_index: i32,
    pub clip_to_owner: Option<bool>,
    /// Retained overlay root whose descendant clipping and scroll geometry remain authoritative.
    pub retained_root: Option<String>,
    /// Explicit stacking evidence identifying a passive backdrop.
    pub backdrop: Option<bool>,
}
