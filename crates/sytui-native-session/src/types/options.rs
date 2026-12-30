//! Node-API option records: session options, commit context, overlays and scroll input.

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
    /// Footer rows when the session owns a split-footer terminal on the main screen.
    pub split_footer_rows: Option<u32>,
    /// Start the split footer under the cursor instead of at the foot of the screen.
    pub split_footer_anchor_cursor: Option<bool>,
    /// Erase the split footer on exit instead of leaving it on screen.
    pub split_footer_clear_on_exit: Option<bool>,
    /// The application rewrites its rows above the split footer after a resize.
    pub split_footer_rebuild: Option<bool>,
    /// Draw all text with the terminal's own font, also over Kitty graphics surfaces.
    pub terminal_text: Option<bool>,
    /// Solve layout in fractions of a device pixel where pixels draw the text, not in cells.
    pub pixel_layout: Option<bool>,
    /// Lay a headless session's frames out for pictures that are never drawn, so `pixel:`
    /// applies to its text frames. For tests.
    pub preview_picture_layout: Option<bool>,
}

/// Bounded output profile selected by the owning host for one native frame.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeOutputProfile {
    /// Profile kind, such as `plain` or `ansi`.
    pub kind: String,
    /// Profile name, when the kind has named variants.
    pub name: Option<String>,
    /// Color depth the profile allows.
    pub color_depth: Option<String>,
    /// Whether colors are suppressed.
    pub no_color: Option<bool>,
    /// Whether OSC 8 hyperlinks are allowed.
    pub osc8: Option<bool>,
    /// Whether `textScale` text may be drawn at twice the size with Kitty text sizing (OSC 66).
    pub text_sizing: Option<bool>,
}

/// One composed-screen point used by renderer-wide text selection.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTextSelectionPoint {
    /// Zero-based column.
    pub column: u32,
    /// Zero-based row.
    pub row: u32,
}

/// Inclusive grapheme-safe renderer selection carried by a commit context.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTextSelection {
    /// Cell where the selection started.
    pub anchor: NativeTextSelectionPoint,
    /// Cell where the selection currently ends.
    pub extent: NativeTextSelectionPoint,
    /// First column selected in each row, when the selection stays inside one box.
    pub left: Option<u32>,
    /// Last column selected in each row, when the selection stays inside one box.
    pub right: Option<u32>,
}

/// Mode evidence selected by the owning host for one native frame.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The host reports independent terminal modes, so an enum would lose evidence."
)]
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeTerminalModes {
    /// Whether the alternate screen is active.
    pub alternate_screen: bool,
    /// Whether bracketed paste is enabled.
    pub bracketed_paste: bool,
    /// Whether the cursor is shown.
    pub cursor: bool,
    /// Whether mouse reporting is enabled.
    pub mouse: bool,
}

/// Metadata binding an admitted mutation to the public scene that produced it.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeCommitContext {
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
    /// Public frame identity carried through native execution and output.
    pub frame: Option<String>,
    /// Bindings from public nodes to native handles, in full or as a delta.
    pub target_bindings: Option<Vec<NativeTargetBinding>>,
    /// Overlay placements for the frame.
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
    /// Host-committed `prefers-contrast` value: `more` or `less`; absent is no preference.
    pub contrast: Option<String>,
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
    /// Rows of a `wheel` or `line`, pages of a `page`, the row of a `to` (a negative one is the
    /// first row); columns when `axis` is `x`.
    pub amount: Option<i32>,
    /// `x` moves columns; absent moves rows.
    pub axis: Option<String>,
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
    /// Public node identifier, as decimal text.
    pub public_node: String,
    /// Native node identifier, as decimal text.
    pub native_node: String,
    /// Node generation, as decimal text.
    pub generation: String,
}

/// Where a retained overlay root goes, solved in the layout of the commit that carries it.
/// Distances are cells.
#[derive(Debug, Clone, Default)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeOverlayPlacement {
    /// `anchored`, `within` or `arrow`.
    pub kind: String,
    /// The anchor, or for `within` the owner; the viewport when absent.
    pub node: Option<String>,
    /// For `arrow`, the overlay root it belongs to.
    pub overlay: Option<String>,
    /// `top`, `bottom`, `left` or `right` of the anchor.
    pub side: Option<String>,
    /// `start`, `center` or `end` along the other axis.
    pub align: Option<String>,
    /// Between the anchor and the overlay.
    pub offset: Option<i32>,
    /// Along the other axis.
    pub cross_offset: Option<i32>,
    /// Whether the opposite side is used when the preferred one overflows and has less room.
    pub flip: Option<bool>,
    /// Kept free at each viewport edge.
    pub padding: Option<i32>,
    /// From the owner's left edge.
    pub left: Option<u32>,
    /// From the owner's top edge.
    pub top: Option<u32>,
    /// From the owner's right edge.
    pub right: Option<u32>,
    /// From the owner's bottom edge.
    pub bottom: Option<u32>,
    /// Whether an arrow takes the free cell beside the overlay instead of its border.
    pub gap: Option<bool>,
}

/// A bounded overlay placement solved by the native layout engine.
#[derive(Debug, Clone)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeOverlay {
    /// Rectangle commands supply extents; retained commands supply only their root origin.
    pub kind: String,
    /// Overlay identifier.
    pub id: String,
    /// Public node identifier of the owner.
    pub owner: String,
    /// Left edge in layout coordinates.
    pub x: i32,
    /// Top edge in layout coordinates.
    pub y: i32,
    /// Width in columns, for rectangle overlays.
    pub width: Option<u32>,
    /// Height in rows, for rectangle overlays.
    pub height: Option<u32>,
    /// Stacking order along the z axis.
    pub z_index: i32,
    /// Whether a rectangle overlay is clipped to its owner.
    pub clip_to_owner: Option<bool>,
    /// Retained overlay root whose descendant clipping and scroll geometry remain authoritative.
    pub retained_root: Option<String>,
    /// Explicit stacking evidence identifying a passive backdrop.
    pub backdrop: Option<bool>,
    /// On the entry whose owner is the retained root: where every entry of that root goes, in
    /// place of `x` and `y`.
    pub placement: Option<NativeOverlayPlacement>,
}
