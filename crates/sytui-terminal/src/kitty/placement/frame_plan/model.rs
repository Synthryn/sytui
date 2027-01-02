//! Kitty frame plan bounds, options and results.

use std::collections::{BTreeMap, BTreeSet};

use sytui_engine::SharedPixels;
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
    /// Row-major RGBA bytes, shared with the frame they were rasterized for.
    pub rgba: SharedPixels,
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
    /// Whether the terminal reads uploads from temporary files, which widens the per-frame budget.
    pub file_uploads: bool,
    /// Whether the frame on the screen may stay until every image of this one is there.
    pub may_wait: bool,
    /// Whether the screen would stand still for too long if this frame waited. Where pictures on the
    /// screen move, it is then shown with those that are there.
    pub overdue: bool,
}

/// What reading the pixels of a large picture told, for as long as frames show it: a frame that
/// shows the picture again need not read them to be split the same way.
#[derive(Debug, Default)]
pub struct KittyPictureFacts {
    /// By identity and generation, each with the buffer that was read: another buffer under the
    /// same key is read again.
    by_resource: BTreeMap<(u64, u64), (SharedPixels, PictureFacts)>,
}

impl KittyPictureFacts {
    /// The facts of `resource`, read only when `known` lacks them, and kept for the next frame.
    fn keep(&mut self, known: &Self, resource: &KittyFrameResource) -> PictureFacts {
        let key = (resource.id, resource.generation);
        let facts = known
            .by_resource
            .get(&key)
            .filter(|(pixels, _)| pixels.is_same_buffer(&resource.rgba))
            .map_or_else(|| PictureFacts::read(resource), |(_, facts)| *facts);
        self.by_resource.insert(key, (resource.rgba.clone(), facts));
        facts
    }
}

/// Facts that depend on the pixels alone.
#[derive(Clone, Copy, Debug, Default)]
struct PictureFacts {
    /// Every pixel is the same.
    uniform: bool,
    /// It costs more on the terminal link than one frame may send.
    costly: bool,
}

impl PictureFacts {
    fn read(resource: &KittyFrameResource) -> Self {
        #[cfg(test)]
        PICTURES_READ.with(|read| read.set(read.get() + 1));
        Self {
            uniform: is_uniform(&resource.rgba),
            costly: transfer_estimate(resource, MAX_FRAME_TRANSFER_BYTES)
                > MAX_FRAME_TRANSFER_BYTES,
        }
    }
}

#[cfg(test)]
thread_local! {
    /// Pictures read on this thread, so a test can tell a remembered fact from a new look.
    pub(super) static PICTURES_READ: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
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

    /// Replace each image over the single-image payload bound or the terminal's
    /// per-image dimension bound with cell-aligned tiles that fit both, so a
    /// screen-sized surface can reach the terminal in pieces the upload budget
    /// admits one frame at a time, however wide or tall the window is. A flat
    /// image over one tile's bytes is cut as well: a window scrim then costs so
    /// little that it fits the frame that opens a dialog. So is an image that costs more on the
    /// terminal link than one frame may send, like a large picture.
    ///
    /// Only images drawn 1:1 and uncropped are split: a tile is then the same
    /// rectangle of the destination. Tile 0 keeps the original identities and
    /// the others derive theirs (see [`KittyFramePlacement::engine_source_order`]),
    /// so ids stay stable from frame to frame. A tile that repeats tile 0 pixel
    /// for pixel (a flat scrim) shows tile 0's image instead of holding its own
    /// copy, so a uniform surface costs one tile of residency, not a screen.
    /// Anything else is left for validation to reject as a limit.
    ///
    /// `facts` is what the frame before learned about the same pictures; afterwards it holds
    /// those of this plan.
    pub fn split_oversized_resources(&mut self, facts: &mut KittyPictureFacts) {
        const MAX_BAND_BYTES: usize = crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES / 4;
        let cell_width = self.geometry.cell_width.max(1);
        let cell_height = self.geometry.cell_height.max(1);
        let width_cap = crate::MAX_GRAPHICS_RESOURCE_DIMENSION / cell_width * cell_width;
        let height_cap = crate::MAX_GRAPHICS_RESOURCE_DIMENSION / cell_height * cell_height;
        let mut resource_ids =
            self.resources.iter().map(|resource| resource.id).collect::<BTreeSet<_>>();
        let mut placement_ids =
            self.placements.iter().map(|placement| placement.id).collect::<BTreeSet<_>>();
        let mut resources = Vec::with_capacity(self.resources.len());
        let mut by_resource = BTreeMap::new();
        let known = std::mem::take(facts);
        for resource in std::mem::take(&mut self.resources) {
            let row_bytes = (resource.width as usize).saturating_mul(4);
            let tile_width = resource.width.min(width_cap);
            let tile_row_bytes = (tile_width as usize).saturating_mul(4);
            // The estimate never exceeds the pixel bytes, so a smaller image needs no look.
            let PictureFacts { uniform, costly } = if resource.rgba.len() > MAX_FRAME_TRANSFER_BYTES
            {
                facts.keep(&known, &resource)
            } else {
                PictureFacts::default()
            };
            let band_budget = if costly { MAX_FRAME_TRANSFER_BYTES } else { MAX_BAND_BYTES };
            // A tile holds at least one row of cells, though that row of a wide picture may cost
            // more than one frame should send.
            let cell_row_bytes = tile_row_bytes.saturating_mul(cell_height as usize).max(1);
            let cell_rows =
                (band_budget / cell_row_bytes).max(usize::from(cell_row_bytes <= MAX_BAND_BYTES));
            let tile_height = u32::try_from(cell_rows.saturating_mul(cell_height as usize))
                .unwrap_or(u32::MAX)
                .min(height_cap);
            let oversized = resource.rgba.len() > crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES
                || resource.width > crate::MAX_GRAPHICS_RESOURCE_DIMENSION
                || resource.height > crate::MAX_GRAPHICS_RESOURCE_DIMENSION;
            let repeats = resource.rgba.len() > MAX_BAND_BYTES && uniform;
            let splittable = (oversized || repeats || costly)
                && tile_width > 0
                && tile_height > 0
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
            // (id, x, y, width, height) of each tile, row-major.
            let mut tiles = Vec::new();
            let mut first = None;
            for y in (0..resource.height).step_by(tile_height as usize) {
                let height = tile_height.min(resource.height - y);
                for x in (0..resource.width).step_by(tile_width as usize) {
                    let width = tile_width.min(resource.width - x);
                    let rgba = cut_tile(&resource, (x, y), (width, height));
                    let tile = tiles.len();
                    if let Some((index, first_width, first_height)) = first {
                        let first: &KittyFrameResource = &resources[index];
                        if (width, height) == (first_width, first_height)
                            && (uniform || first.rgba == rgba)
                        {
                            tiles.push((first.id, x, y, width, height));
                            continue;
                        }
                    }
                    let id = if tile == 0 {
                        resource.id
                    } else {
                        unused_id(resource.id, tile, &mut resource_ids)
                    };
                    if tile == 0 {
                        first = Some((resources.len(), width, height));
                    }
                    tiles.push((id, x, y, width, height));
                    resources.push(KittyFrameResource {
                        id,
                        generation: resource.generation,
                        width,
                        height,
                        rgba,
                    });
                }
            }
            by_resource.insert(resource.id, tiles);
        }
        self.resources = resources;
        let mut placements = Vec::with_capacity(self.placements.len());
        for placement in std::mem::take(&mut self.placements) {
            let Some(tiles) = by_resource.get(&placement.resource_id) else {
                placements.push(placement);
                continue;
            };
            for (tile, spec) in tiles.iter().enumerate() {
                let id = if tile == 0 {
                    placement.id
                } else {
                    unused_id(placement.id, tile, &mut placement_ids)
                };
                placements.push(tiled_placement(placement, tile, *spec, id));
            }
        }
        self.placements = placements;
    }
}

/// Bytes one frame may send over the terminal link for images: more would keep a key pressed
/// meanwhile waiting for the whole transfer.
pub(super) const MAX_FRAME_TRANSFER_BYTES: usize = 512 * 1024;

/// What the image costs on the terminal link, compressed and in base64, or a number above `limit`
/// once it costs more: a pixel like the one left of it or above it is nearly free, any other
/// takes about four bytes.
pub(super) fn transfer_estimate(resource: &KittyFrameResource, limit: usize) -> usize {
    area_estimate(resource, (0, 0, resource.width, resource.height), limit)
}

/// [`transfer_estimate`] for the rectangle `(x, y, width, height)` of the image alone.
pub(super) fn area_estimate(
    resource: &KittyFrameResource,
    (x, y, width, height): (u32, u32, u32, u32),
    limit: usize,
) -> usize {
    let (pixels, _) = resource.rgba.as_chunks::<4>();
    let (x, width) = (x as usize, width as usize);
    let mut above: &[[u8; 4]] = &[];
    let mut estimate = 0;
    let rows = pixels.chunks((resource.width as usize).max(1));
    for row in rows.skip(y as usize).take(height as usize) {
        let row = row.get(x..x + width).unwrap_or_default();
        let lefts = std::iter::once(None).chain(row.iter().map(Some));
        let aboves = above.iter().map(Some).chain(std::iter::repeat(None));
        let new = row
            .iter()
            .zip(lefts)
            .zip(aboves)
            .filter(|((pixel, left), up)| *left != Some(*pixel) && *up != Some(*pixel))
            .count();
        estimate += new * 4;
        if estimate > limit {
            break;
        }
        above = row;
    }
    estimate
}

/// Whether every pixel of the RGBA bytes is the same.
pub(super) fn is_uniform(rgba: &[u8]) -> bool {
    rgba.len() >= 4 && rgba[4..] == rgba[..rgba.len() - 4]
}

/// The rectangle `(x, y)` of `resource` of the given `(width, height)`, as row-major RGBA. One as
/// wide as the image is a run of its bytes and shares them.
fn cut_tile(
    resource: &KittyFrameResource,
    (x, y): (u32, u32),
    (width, height): (u32, u32),
) -> SharedPixels {
    let row_bytes = resource.width as usize * 4;
    let rows = y as usize * row_bytes..(y + height) as usize * row_bytes;
    if width == resource.width
        && let Some(band) = resource.rgba.part(rows)
    {
        return band;
    }
    let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
    for row in y..y + height {
        let start = row as usize * row_bytes + x as usize * 4;
        rgba.extend_from_slice(&resource.rgba[start..start + width as usize * 4]);
    }
    rgba.into()
}

/// `placement` narrowed to one tile `(resource id, x, y, width, height)` of its image.
fn tiled_placement(
    placement: KittyFramePlacement,
    tile: usize,
    (resource_id, x, y, width, height): (u64, u32, u32, u32, u32),
    id: u64,
) -> KittyFramePlacement {
    let destination = ClipRect::new(
        placement.destination.x.saturating_add_unsigned(x),
        placement.destination.y.saturating_add_unsigned(y),
        width,
        height,
    );
    KittyFramePlacement {
        id,
        resource_id,
        source_order: placement.source_order
            | (u64::try_from(tile).unwrap_or(u64::MAX) << BAND_SOURCE_ORDER_SHIFT),
        destination,
        visible_destination: placement
            .visible_destination
            .and_then(|visible| visible.intersect(destination)),
        ..placement
    }
}

/// Tiles of one image keep its source order in the low bits and take their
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
