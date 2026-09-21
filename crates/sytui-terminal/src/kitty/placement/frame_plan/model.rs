use std::collections::BTreeSet;

use sytui_protocol::ClipRect;

/// Number of terminal cells retained as graphics overscan for virtualized
/// placements.
pub const DEFAULT_KITTY_NEAR_VISIBLE_CELLS: u32 = 1;
/// Maximum encoded graphics bytes admitted by one Kitty frame.
pub const MAX_KITTY_ENCODED_BYTES: usize = crate::MAX_GRAPHICS_RESOURCE_BYTES;
/// Maximum simultaneous Kitty uploads admitted by the frame builder.
pub const MAX_KITTY_IN_FLIGHT_UPLOADS: usize = 1;
/// Default finite output bound used by the production convenience entrypoint.
pub const MAX_KITTY_FRAME_OUTPUT_BYTES: usize = MAX_KITTY_ENCODED_BYTES;

pub(super) const KITTY_CURSOR_SAVE: &[u8] = b"\x1b7";
pub(super) const KITTY_CURSOR_RESTORE: &[u8] = b"\x1b8";

/// One renderer-neutral resource supplied to the Kitty adapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFrameResource {
    /// Stable application resource identity.
    pub id: u64,
    /// Application-side resource generation.
    pub generation: u64,
    /// Resource width in pixels.
    pub width: u32,
    /// Resource height in pixels.
    pub height: u32,
    /// Row-major RGBA bytes.
    pub rgba: Vec<u8>,
}

/// One renderer-neutral placement intent supplied to the Kitty adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyFramePlacement {
    /// Stable application placement identity.
    pub id: u64,
    /// Resource identity referenced by this placement.
    pub resource_id: u64,
    /// Resource generation referenced by this placement.
    pub resource_generation: u64,
    /// Full destination rectangle in device pixels.
    pub destination: ClipRect,
    /// Effective clipped destination in device pixels, or `None` when retired.
    pub visible_destination: Option<ClipRect>,
    /// Optional source crop.
    pub crop: Option<crate::CropRect>,
    /// Signed paint order.
    pub z_index: i32,
    /// Explicit paint order tie-breaker.
    pub source_order: u64,
    /// Effective alpha used by stacking admission.
    pub alpha: u8,
    /// Whether the placement is above or below native text.
    pub text_layer: crate::PlacementTextLayer,
}

/// Full geometry witness required before Kitty placement lowering.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFrameGeometry {
    /// Session generation owning the frame.
    pub session_generation: u64,
    /// Route generation owning the frame.
    pub route_generation: String,
    /// Resize generation owning the frame.
    pub resize_generation: u64,
    /// Cell viewport columns.
    pub columns: u16,
    /// Cell viewport rows.
    pub rows: u16,
    /// Observed cell width in pixels.
    pub cell_width: u32,
    /// Observed cell height in pixels.
    pub cell_height: u32,
    /// Observed terminal window width in pixels.
    pub window_width: u32,
    /// Observed terminal window height in pixels.
    pub window_height: u32,
}

/// A bounded graphics input associated with one cell frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFramePlan {
    /// Current session/route/resize and pixel geometry witness.
    pub geometry: KittyFrameGeometry,
    /// Resources referenced by placement intents.
    pub resources: Vec<KittyFrameResource>,
    /// Placement intents in engine source order.
    pub placements: Vec<KittyFramePlacement>,
}

impl KittyFramePlan {
    /// Return whether no visible placement is present.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.placements.iter().all(|placement| placement.visible_destination.is_none())
    }

    /// Return application resource generations needed by this frame.
    ///
    /// Visible placements are admitted directly. Placements just outside the
    /// terminal window receive one cell of bounded overscan so a virtualized
    /// scroll can enter them without an upload in the visible frame. Explicit
    /// retirement requests inside the current window are never treated as
    /// near-visible.
    #[must_use]
    pub fn resident_resource_keys(&self) -> BTreeSet<(u64, u64)> {
        super::validation::resident_resource_keys(self)
    }
}
