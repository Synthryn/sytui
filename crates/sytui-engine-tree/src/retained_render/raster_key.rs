//! Content address of one raster group.
//!
//! The key hashes what the group's pixels depend on, with coordinates relative to the group's
//! origin and no traversal-order identities, so a group that only moved or scrolled keeps it.
//! Rectangular clips above the group are left out: the placement's visible destination crops them.

use std::collections::BTreeMap;
use std::fmt::{self, Write as _};
use std::hash::{DefaultHasher, Hash, Hasher};

use super::text::TextRaster;
use crate::RasterClipShape;
use crate::{
    PaintClipShape, PaintContextId, PaintError, PaintNode, PaintOrder, PaintOrderEntry, PaintRect,
    PaintResourceRef, PaintTransform, PixelDimensions,
};

/// 128-bit content identity: two independently seeded 64-bit digests.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Hash)]
pub(crate) struct RasterKey {
    id: u64,
    generation: u64,
}

impl RasterKey {
    /// A key over whatever `write` hashes, apart from the keys of rasterized groups.
    pub(super) fn derived(write: impl Fn(&mut DefaultHasher)) -> Self {
        let mut hasher = KeyHasher::new();
        hasher.id.write(b"sytui derived raster");
        write(&mut hasher.id);
        write(&mut hasher.generation);
        hasher.key()
    }

    #[cfg(test)]
    pub(super) const fn from_parts(id: u64, generation: u64) -> Self {
        Self { id, generation }
    }

    /// The resource reference every frame that places this content uses.
    pub(super) fn resource(self) -> Result<PaintResourceRef, PaintError> {
        PaintResourceRef::image(self.id, self.generation)
    }
}

struct KeyHasher {
    id: DefaultHasher,
    generation: DefaultHasher,
}

impl KeyHasher {
    fn new() -> Self {
        let mut generation = DefaultHasher::new();
        generation.write(b"sytui raster key generation");
        Self { id: DefaultHasher::new(), generation }
    }

    fn key(self) -> RasterKey {
        // Resource identities are non-zero.
        RasterKey { id: self.id.finish().max(1), generation: self.generation.finish().max(1) }
    }

    fn rect(&mut self, rect: PaintRect, origin: (i32, i32)) {
        self.write_i64(i64::from(rect.x) - i64::from(origin.0));
        self.write_i64(i64::from(rect.y) - i64::from(origin.1));
        self.write_u32(rect.width);
        self.write_u32(rect.height);
    }

    fn point(&mut self, x: i32, y: i32, origin: (i32, i32)) {
        self.write_i64(i64::from(x) - i64::from(origin.0));
        self.write_i64(i64::from(y) - i64::from(origin.1));
    }

    fn debug(&mut self, value: &impl fmt::Debug) {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "formatting into an in-memory buffer cannot fail"
        )]
        let _ = write!(self, "{value:?}");
    }
}

impl Hasher for KeyHasher {
    fn write(&mut self, bytes: &[u8]) {
        self.id.write(bytes);
        self.generation.write(bytes);
    }

    fn finish(&self) -> u64 {
        self.id.finish()
    }
}

impl fmt::Write for KeyHasher {
    fn write_str(&mut self, s: &str) -> fmt::Result {
        self.write(s.as_bytes());
        Ok(())
    }
}

fn clip_shape(hasher: &mut KeyHasher, shape: &RasterClipShape<'_>, origin: (i32, i32)) {
    match shape {
        RasterClipShape::Rect(rect) => {
            hasher.write_u8(1);
            hasher.rect(*rect, origin);
        }
        RasterClipShape::Paint(clip) => {
            match clip.shape() {
                PaintClipShape::Rect(rect) => {
                    hasher.write_u8(1);
                    hasher.rect(rect, origin);
                }
                PaintClipShape::RoundedRect { bounds, radii } => {
                    hasher.write_u8(2);
                    hasher.rect(bounds, origin);
                    radii.hash(hasher);
                }
                PaintClipShape::Empty => hasher.write_u8(3),
            }
            if clip.transform() != PaintTransform::identity() {
                hasher.write_u8(4);
                hasher.debug(&clip.transform());
            }
            hasher.debug(&clip.space());
        }
    }
}

/// Identify what a text draws in its box; `fingerprint` is [`TextRaster::fingerprint`].
pub(super) fn text_key(anchor: &crate::NativeTextAnchor, fingerprint: &str) -> RasterKey {
    let mut hasher = KeyHasher::new();
    hasher.write_u32(anchor.bounds.width);
    hasher.write_u32(anchor.bounds.height);
    anchor.baseline.hash(&mut hasher);
    hasher.debug(&anchor.policy);
    hasher.debug(&anchor.source);
    fingerprint.hash(&mut hasher);
    hasher.key()
}

/// Hash what one painted node contributes to the pixels. Nodes the rasterizer
/// does not draw contribute nothing.
fn node(
    hasher: &mut KeyHasher,
    entry: &PaintOrderEntry<'_>,
    origin: (i32, i32),
    text: Option<&TextRaster<'_>>,
) {
    match entry.node {
        PaintNode::Rect(rect) => {
            hasher.write_u8(10);
            hasher.rect(rect.bounds, origin);
            rect.fill.hash(hasher);
            hasher.debug(&rect.border_edge);
            rect.ascii_lines.hash(hasher);
        }
        PaintNode::RoundedRect(rect) => {
            hasher.write_u8(11);
            hasher.rect(rect.bounds, origin);
            rect.radii.hash(hasher);
            rect.fill.hash(hasher);
            rect.stroke.hash(hasher);
            rect.side_widths.hash(hasher);
            rect.sides.hash(hasher);
            rect.line_style.hash(hasher);
            rect.ascii_lines.hash(hasher);
        }
        PaintNode::Gradient(gradient) => {
            hasher.write_u8(12);
            hasher.rect(gradient.bounds, origin);
            hasher.point(gradient.start.x, gradient.start.y, origin);
            hasher.point(gradient.end.x, gradient.end.y, origin);
            gradient.stops.hash(hasher);
            gradient.shape.hash(hasher);
        }
        PaintNode::Shadow(shadow) => {
            hasher.write_u8(13);
            hasher.rect(shadow.bounds, origin);
            shadow.offset.hash(hasher);
            shadow.blur_radius.hash(hasher);
            shadow.spread.hash(hasher);
            shadow.color.hash(hasher);
            shadow.radii.hash(hasher);
            shadow.inset.hash(hasher);
        }
        PaintNode::Path(path) => {
            hasher.write_u8(14);
            hasher.rect(path.bounds, origin);
            // Commands are relative to the path's own bounds.
            hasher.debug(&path.commands);
            hasher.debug(&path.fill);
            hasher.debug(&path.stroke);
        }
        PaintNode::Image(image) => {
            hasher.write_u8(15);
            hasher.rect(image.bounds, origin);
            hasher.debug(&image.source);
            image.opacity.hash(hasher);
            image.pixelated.hash(hasher);
            // The decoded pixels are identified by the digest of their source.
            image.decoded.as_ref().map(|decoded| decoded.content_hash).hash(hasher);
        }
        PaintNode::NativeTextAnchor(anchor) => {
            // Text the surface does not draw (cells show it) is not its pixels.
            if let Some(drawn) = text.and_then(|text| text.drawn(entry)) {
                hasher.write_u8(16);
                hasher.rect(anchor.bounds, origin);
                drawn.key.hash(hasher);
            }
        }
        PaintNode::Custom(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Clip(_)
        | PaintNode::ClipChain(_)
        | PaintNode::Transform(_)
        | PaintNode::OpacityGroup(_) => {}
    }
}

/// Whether `entry` may paint inside `bounds`: a surface drawn in parts holds entries that some of
/// them do not show.
pub(super) fn reaches(
    entry: &PaintOrderEntry<'_>,
    bounds: PaintRect,
    text: Option<&TextRaster<'_>>,
) -> bool {
    let own = match entry.node {
        PaintNode::NativeTextAnchor(anchor) => {
            text.and_then(|text| text.drawn(entry)).map(|drawn| drawn.grow(anchor.bounds))
        }
        node => match super::planning::graphics_node_bounds(node) {
            Ok(own) => own,
            Err(_) => return true,
        },
    };
    own.is_some_and(|own| super::model::intersect_rect(own, bounds).is_some())
}

/// Address the pixels `entries` rasterize to inside `bounds`.
pub(super) fn raster_key<'a, 'b: 'a>(
    entries: impl Iterator<Item = &'a PaintOrderEntry<'b>>,
    root: PaintContextId,
    bounds: PaintRect,
    order: &PaintOrder<'_>,
    text: Option<&TextRaster<'_>>,
    cell: PixelDimensions,
    shared: super::model::Shared<'_>,
) -> RasterKey {
    let origin = (bounds.x, bounds.y);
    let mut hasher = KeyHasher::new();
    hasher.write_u32(bounds.width);
    hasher.write_u32(bounds.height);
    // Device scale: the cell size converts every authored length to pixels.
    hasher.write_u32(cell.width());
    hasher.write_u32(cell.height());
    hasher.write_u8(super::lowering::effective_context_opacity(order, root));
    for shape in super::lowering::group_mask_shapes(order, root, bounds) {
        clip_shape(&mut hasher, &shape, origin);
    }
    if shared.corner {
        hasher.write_u8(20);
    }
    for hole in shared.holes {
        hasher.write_u8(21);
        hasher.rect(*hole, origin);
    }
    // Contexts are named by first appearance, not by analyzer index, so the
    // same layers hash the same wherever the group sits in the frame.
    let mut layers: BTreeMap<PaintContextId, usize> = BTreeMap::new();
    let mut scopes: BTreeMap<PaintContextId, u64> = BTreeMap::new();
    for entry in entries.filter(|entry| reaches(entry, bounds, text)) {
        for (layer, opacity) in super::lowering::opacity_path(order, entry.context, root) {
            let next = layers.len();
            let ordinal = *layers.entry(layer).or_insert(next);
            hasher.write_usize(ordinal);
            hasher.write_u8(opacity);
        }
        let scope = *scopes.entry(entry.context).or_insert_with(|| {
            let mut scope = KeyHasher::new();
            for shape in super::lowering::scope_shapes(order, entry.context, Some(root)) {
                clip_shape(&mut scope, &shape, origin);
            }
            scope.key().id
        });
        hasher.write_u64(scope);
        node(&mut hasher, entry, origin, text);
    }
    hasher.key()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{PaintColor, PaintIR};

    fn key_of(nodes: Vec<PaintNode>, bounds: PaintRect) -> RasterKey {
        let paint = PaintIR::from_nodes(nodes).expect("paint");
        let order = paint.analyze_stacking().expect("order");
        let root = order.entries().first().expect("entry").context;
        let cell = PixelDimensions::try_new(8, 16).expect("cell");
        let shared = crate::retained_render::model::Shared::default();
        raster_key(order.entries().iter(), root, bounds, &order, None, cell, shared)
    }

    fn rect(x: i32, y: i32, fill: PaintColor) -> PaintNode {
        PaintNode::rect(PaintRect::new(x, y, 40, 20), fill)
    }

    #[test]
    fn a_translated_group_keeps_its_key_and_a_changed_one_does_not() {
        let blue = PaintColor::rgb(0, 0, 255);
        let at_origin = key_of(vec![rect(0, 0, blue)], PaintRect::new(0, 0, 40, 20));
        let moved = key_of(vec![rect(96, 48, blue)], PaintRect::new(96, 48, 40, 20));
        assert_eq!(at_origin, moved, "position is not part of the content");
        let recolored =
            key_of(vec![rect(96, 48, PaintColor::rgb(0, 0, 254))], PaintRect::new(96, 48, 40, 20));
        assert_ne!(at_origin, recolored);
        let resized = key_of(
            vec![PaintNode::rect(PaintRect::new(96, 48, 41, 20), blue)],
            PaintRect::new(96, 48, 41, 20),
        );
        assert_ne!(at_origin, resized);
    }

    #[test]
    fn only_clips_that_shape_pixels_are_part_of_the_key() {
        let fill = PaintColor::rgb(9, 9, 9);
        let bounds = PaintRect::new(0, 0, 40, 20);
        let leaf = || vec![rect(0, 0, fill)];
        let rect_clip = |clip| key_of(vec![PaintNode::clip(clip, leaf())], bounds);
        assert_eq!(
            rect_clip(PaintRect::new(0, 0, 40, 20)),
            rect_clip(PaintRect::new(0, -30, 40, 20)),
            "a rectangular clip is applied by cropping the placement, not the pixels"
        );
        let rounded = |radius| {
            let clip =
                crate::PaintClipChain::from_clip(crate::PaintClip::rounded_rect(bounds, radius))
                    .expect("chain");
            key_of(vec![PaintNode::clip_chain(clip, leaf())], bounds)
        };
        assert_eq!(rounded(4), rounded(4));
        assert_ne!(rounded(4), rounded(8), "a rounded clip changes the pixels it leaves");
    }
}
