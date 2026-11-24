//! Kitty frame plan bounds, options and results.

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

    /// Replace each image over the single-image payload bound with horizontal
    /// cell-row bands that fit it, so a screen-sized surface can reach the
    /// terminal in pieces the upload budget admits one frame at a time.
    ///
    /// Only images drawn 1:1 and uncropped are split: a band is then the same
    /// rows of the destination. Band 0 keeps the original identities and the
    /// others derive theirs (see [`KittyFramePlacement::engine_source_order`]),
    /// so ids stay stable from frame to frame. A band that repeats band 0
    /// pixel for pixel (a flat scrim) shows band 0's image instead of
    /// holding its own copy, so a uniform surface costs one band of
    /// residency, not a screen. Anything else is left for validation to
    /// reject as a limit.
    pub fn split_oversized_resources(&mut self) {
        let band_budget = crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES / 4;
        let cell_height = self.geometry.cell_height.max(1) as usize;
        let mut resource_ids =
            self.resources.iter().map(|resource| resource.id).collect::<BTreeSet<_>>();
        let mut placement_ids =
            self.placements.iter().map(|placement| placement.id).collect::<BTreeSet<_>>();
        let mut resources = Vec::with_capacity(self.resources.len());
        let mut bands = std::collections::BTreeMap::new();
        for resource in std::mem::take(&mut self.resources) {
            let row_bytes = (resource.width as usize).saturating_mul(4);
            let rows = (band_budget / row_bytes.max(1)) / cell_height * cell_height;
            let splittable = resource.rgba.len() > crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES
                && rows > 0
                && resource.rgba.len() == row_bytes * resource.height as usize
                && self.placements.iter().filter(|p| p.resource_id == resource.id).all(|p| {
                    p.crop.is_none()
                        && p.destination.width == resource.width
                        && p.destination.height == resource.height
                });
            if !splittable {
                resources.push(resource);
                continue;
            }
            let mut ids = Vec::new();
            for (band, chunk) in resource.rgba.chunks(rows * row_bytes).enumerate() {
                if band > 0
                    && chunk.len() == rows * row_bytes
                    && chunk == &resource.rgba[..chunk.len()]
                {
                    ids.push(resource.id);
                    continue;
                }
                let id = if band == 0 {
                    resource.id
                } else {
                    unused_id(resource.id, band, &mut resource_ids)
                };
                ids.push(id);
                resources.push(KittyFrameResource {
                    id,
                    generation: resource.generation,
                    width: resource.width,
                    height: u32::try_from(chunk.len() / row_bytes).unwrap_or(u32::MAX),
                    rgba: chunk.to_vec(),
                });
            }
            bands.insert(resource.id, (u32::try_from(rows).unwrap_or(u32::MAX), ids));
        }
        self.resources = resources;
        let mut placements = Vec::with_capacity(self.placements.len());
        for placement in std::mem::take(&mut self.placements) {
            let Some((rows, ids)) = bands.get(&placement.resource_id) else {
                placements.push(placement);
                continue;
            };
            let total = placement.destination.height;
            for (band, resource_id) in ids.iter().enumerate() {
                let top = rows.saturating_mul(u32::try_from(band).unwrap_or(u32::MAX));
                let destination = ClipRect::new(
                    placement.destination.x,
                    placement.destination.y.saturating_add_unsigned(top),
                    placement.destination.width,
                    (total - top).min(*rows),
                );
                placements.push(KittyFramePlacement {
                    id: if band == 0 {
                        placement.id
                    } else {
                        unused_id(placement.id, band, &mut placement_ids)
                    },
                    resource_id: *resource_id,
                    source_order: placement.source_order
                        | (u64::try_from(band).unwrap_or(u64::MAX) << BAND_SOURCE_ORDER_SHIFT),
                    destination,
                    visible_destination: placement
                        .visible_destination
                        .and_then(|visible| visible.intersect(destination)),
                    ..placement
                });
            }
        }
        self.placements = placements;
    }
}

/// Bands of one image keep its source order in the low bits and take their
/// index above them, so stacking sees distinct orders.
const BAND_SOURCE_ORDER_SHIFT: u32 = 32;

impl KittyFramePlacement {
    /// The source order the plan was built with, before band splitting.
    #[must_use]
    pub const fn engine_source_order(&self) -> u64 {
        self.source_order & ((1 << BAND_SOURCE_ORDER_SHIFT) - 1)
    }
}

/// A non-zero identity derived from `base` and `band` that is not in `taken`.
fn unused_id(base: u64, band: usize, taken: &mut BTreeSet<u64>) -> u64 {
    let mut id = base;
    loop {
        id = id.wrapping_add((band as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15)).max(1);
        if taken.insert(id) {
            return id;
        }
    }
}
