//! What a page asks of the graphics layer, without planning or drawing it.

use super::model::{intersect_rect, paint_rect};
use crate::{PaintIR, PaintNode, PixelGeometry};

/// How much one page asks of the graphics layer, in measures its limits grow with.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct PictureDemand {
    /// Paint nodes, pictures, pixels of those on screen, and bytes of text.
    measures: [u64; 4],
}

impl PictureDemand {
    /// A page of `nodes` paint nodes, with `pictures` that cover `pixels`, and `text` bytes.
    #[must_use]
    pub const fn new(nodes: u64, pictures: u64, pixels: u64, text: u64) -> Self {
        Self { measures: [nodes, pictures, pixels, text] }
    }

    pub(crate) fn of(paint: &PaintIR, geometry: &PixelGeometry) -> Self {
        let screen = paint_rect(geometry.device_bounds());
        let (mut pictures, mut pixels) = (0_u64, 0_u64);
        for node in paint.iter().filter(|node| needs_pixels(node)) {
            pictures += 1;
            pixels += intersect_rect(node.bounds(), screen)
                .map_or(0, |shown| u64::from(shown.width) * u64::from(shown.height));
        }
        let count = |value: usize| u64::try_from(value).unwrap_or(u64::MAX);
        let text = count(paint.text_bytes());
        Self::new(count(paint.node_count()), pictures, pixels, text)
    }

    /// Whether one measure is under nine tenths of what it is in `other`. The margin keeps a page
    /// that moves around a limit from changing sides with every frame.
    #[must_use]
    pub fn is_well_under(&self, other: &Self) -> bool {
        self.measures
            .iter()
            .zip(other.measures)
            .any(|(own, other)| u128::from(*own) * 10 < u128::from(other) * 9)
    }

    /// Whether no measure is greater than it is in `other`.
    #[must_use]
    pub fn is_within(&self, other: &Self) -> bool {
        self.measures.iter().zip(other.measures).all(|(own, other)| *own <= other)
    }
}

/// Whether `node` is drawn with pixels, or puts what it holds into a picture.
fn needs_pixels(node: &PaintNode) -> bool {
    match node {
        PaintNode::Rect(rect) => rect.fill.alpha != 0 && rect.fill.alpha != u8::MAX,
        PaintNode::NativeTextAnchor(text) => text.is_promoted(),
        PaintNode::OpacityGroup(group) => group.opacity != u8::MAX,
        PaintNode::RoundedRect(_)
        | PaintNode::Gradient(_)
        | PaintNode::Shadow(_)
        | PaintNode::Image(_)
        | PaintNode::Path(_)
        | PaintNode::Custom(_)
        | PaintNode::Transform(_) => true,
        PaintNode::Clip(_) | PaintNode::ClipChain(_) | PaintNode::CellSurface(_) => false,
    }
}
