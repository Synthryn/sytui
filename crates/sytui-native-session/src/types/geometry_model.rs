//! Native layout geometry records: placements, hit regions, masks and packed deltas.

#[cfg(feature = "napi")]
use napi_derive::napi;

use super::ChunkedList;

/// A bounded integer rectangle emitted by the native layout solver.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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

/// A node or generation identity. The host reads it as decimal text; native code compares and
/// copies it as the integer it is, so a geometry entry owns no heap memory.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NativeId(pub u64);

impl NativeId {
    /// The integer value.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0
    }
}

impl From<u64> for NativeId {
    fn from(value: u64) -> Self {
        Self(value)
    }
}

/// Tests spell identities as the decimal text the host reads.
#[cfg(test)]
mod text_equality {
    use super::NativeId;

    impl PartialEq<str> for NativeId {
        fn eq(&self, other: &str) -> bool {
            self.0.to_string() == other
        }
    }

    impl PartialEq<&str> for NativeId {
        fn eq(&self, other: &&str) -> bool {
            self.0.to_string() == *other
        }
    }

    impl PartialEq<String> for NativeId {
        fn eq(&self, other: &String) -> bool {
            self.0.to_string() == *other
        }
    }
}

impl std::fmt::Display for NativeId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        self.0.fmt(f)
    }
}

/// The `pointer-events` value a hit region resolved to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(string_enum = "lowercase"))]
pub enum NativePointerEvents {
    /// The region takes pointer input.
    #[default]
    Auto,
    /// The region passes pointer input through.
    None,
}

impl NativeGeometryPlacement {
    /// The cells a pointer finds the node in before clipping: its box, and its text past the right
    /// and the bottom edge of that.
    pub(crate) fn hit_rect(&self) -> NativeGeometryRect {
        let (rect, content) = (self.rect, self.content_rect);
        if content.width == 0 || content.height == 0 {
            return rect;
        }
        let reaching = |start: i32, size: u32, content: i32, content_size: u32| {
            let past =
                i64::from(content) + i64::from(content_size) - i64::from(start) - i64::from(size);
            size.saturating_add(u32::try_from(past.max(0)).unwrap_or(u32::MAX))
        };
        NativeGeometryRect {
            width: reaching(rect.column, rect.width, content.column, content.width),
            height: reaching(rect.row, rect.height, content.row, content.height),
            ..rect
        }
    }
}

impl NativePointerEvents {
    /// The CSS keyword.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::None => "none",
        }
    }
}

/// Scrollable extent and effective offset for one native placement.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometrySize {
    /// Width in columns.
    pub width: u32,
    /// Height in rows.
    pub height: u32,
}

/// Native cell offset applied while laying out descendants.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryScroll {
    /// Columns scrolled.
    pub columns: u32,
    /// Rows scrolled.
    pub rows: u32,
}

/// Generation-checked native identity retained by an applied geometry map.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryTarget {
    /// Public node identifier.
    pub node: NativeId,
    /// Node generation.
    pub generation: NativeId,
    /// Native node identifier.
    pub native_node: NativeId,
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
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
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryPlacement {
    /// Public node identifier.
    pub node: NativeId,
    /// Node generation.
    pub generation: NativeId,
    /// Public owner identifier, when the node has an owner.
    pub owner: Option<NativeId>,
    /// Native node identifier.
    pub native_node: NativeId,
    /// Native owner identifier, when the node has an owner.
    pub native_owner: Option<NativeId>,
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
    /// Cells around the placement that show with it when it is scrolled to, when authored.
    pub scroll_margin: Option<NativeGeometrySides>,
    /// Cells at the edges of this container that nothing is aligned into, when authored.
    pub scroll_padding: Option<NativeGeometrySides>,
    /// Axes that overflow but that the wheel and the keys leave alone, when there are any.
    pub scroll_locked: Option<NativeGeometryAxes>,
    /// Where the border box is drawn, when layout is solved in pixels.
    pub pixel_box: Option<NativeGeometryPixelBox>,
}

/// A border box in device pixels, told from the top left corner of its cells, so that a placement
/// that moves by whole cells keeps it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryPixelBox {
    /// Pixels from the left edge of the first column to the left edge of the box.
    pub left: i32,
    /// Pixels from the top edge of the first row to the top edge of the box.
    pub top: i32,
    /// Width in pixels.
    pub width: u32,
    /// Height in pixels.
    pub height: u32,
    /// Width of a cell in pixels.
    pub cell_width: u32,
    /// Height of a cell in pixels.
    pub cell_height: u32,
}

/// Cells on each side of a box.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometrySides {
    /// Rows above.
    pub top: i32,
    /// Columns to the right.
    pub right: i32,
    /// Rows below.
    pub bottom: i32,
    /// Columns to the left.
    pub left: i32,
}

/// One flag for each axis.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[cfg_attr(feature = "napi", napi(object))]
pub struct NativeGeometryAxes {
    /// Left and right.
    pub columns: bool,
    /// Up and down.
    pub rows: bool,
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
    /// The rectangles an inline element on several lines covers, relative to `rect`, which spans
    /// them all; only those in the rows of `clip_rect`. A point between them is outside the region.
    pub parts: Option<Vec<NativeGeometryRect>>,
    /// Whether the region is visible.
    pub visible: bool,
    /// Paint order used to resolve overlapping regions.
    pub paint_order: u32,
    /// Explicit stacking evidence identifying a passive backdrop.
    pub backdrop: bool,
    /// Generation-bound modal scope for this hit target, when present.
    pub modal_scope: Option<NativeGeometryTarget>,
    /// Resolved `pointer-events` value.
    pub pointer_events: NativePointerEvents,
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
    pub placements: ChunkedList<NativeGeometryPlacement>,
    /// Hit regions for pointer routing.
    pub hit_regions: ChunkedList<NativeGeometryHitRegion>,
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
/// generation, native node each), intra-child row, viewport row. The few placements with scroll
/// styles have a record in `scroll_styles` too, and those laid out in pixels one in `pixel_boxes`.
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
    /// Runs of consecutive placements that moved whole since the baseline (delta only): four
    /// words each, the position of the first placement in the host's list, the count, then the
    /// column and row offset (`i32` bits). The host moves the rect, content rect and clipped
    /// rect of those placements by the offset; they are not among the changed ones. A hit
    /// region that is invisible in the baseline and now, and differs only in its rectangles, is
    /// not among the changed ones either: its position is only sent once it can be hit.
    pub shifts: Vec<u32>,
    /// Scroll styles of placements in this message, ten words each: the position of the placement
    /// among the records above, flags (bit 0 columns locked, 1 rows locked), then scroll margin
    /// and scroll padding (top, right, bottom, left as `i32` bits each).
    pub scroll_styles: Vec<u32>,
    /// Parts of hit regions in this message, five words each: the position of the region among the
    /// records above, then one rectangle relative to the region's. The parts of one region follow
    /// each other.
    pub hit_region_parts: Vec<u32>,
    /// Pixel boxes of placements in this message, seven words each: the position of the placement
    /// among the records above, then left, top (`i32` bits), width, height, cell width and cell
    /// height.
    pub pixel_boxes: Vec<u32>,
}
