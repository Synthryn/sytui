//! Decodes image sources, keeps their pixels between frames and fits them into their boxes.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, PoisonError};
use sytui_engine_core::SaturatingFrom;

use crate::{
    DecodedImage, GraphicsResourceContentHash, ImageDecodeError, ImageDecodeLimits, PaintNode,
    PaintRect, PaintResourceRef, StackingMetadata,
};
use sytui_protocol::{NodeId, PropertyValue};

const CACHE_BYTES: usize = 32 * 1024 * 1024;
const CACHE_ENTRIES: usize = 128;
const FAILURES_KEPT: usize = 1024;
/// Block pictures kept between frames; each is four samples per cell of its box.
const BLOCK_ENTRIES: usize = 64;
const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;
const FNV_PRIME: u64 = 0x0100_0000_01b3;
type Entry = Result<Arc<DecodedImage>, ImageDecodeError>;

/// Shared immutable pixels are retained across transactional state clones.
#[derive(Clone, Debug, Default)]
pub(crate) struct ImageCache(Arc<Mutex<Cached>>);

#[derive(Debug, Default)]
struct Cached {
    frame: u64,
    /// Each picture with the frame that last drew it.
    entries: BTreeMap<GraphicsResourceContentHash, (Entry, u64)>,
    /// Each node and source that did not decode, so it is reported once.
    failed: BTreeSet<(NodeId, GraphicsResourceContentHash)>,
    unreported: Vec<NodeId>,
    blocks: BTreeMap<GraphicsResourceContentHash, Arc<DecodedImage>>,
}

fn decoded_bytes(entry: &Entry) -> usize {
    entry.as_ref().map_or(0, |image| image.rgba.len())
}

impl ImageCache {
    fn fail(&self, node: NodeId, bytes: &[u8]) {
        let key = (node, GraphicsResourceContentHash::from_bytes(bytes));
        let mut cache = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if cache.failed.len() >= FAILURES_KEPT {
            cache.failed.clear();
        }
        if cache.failed.insert(key) {
            cache.unreported.push(node);
        }
    }

    pub(crate) fn take_failures(&self) -> Vec<NodeId> {
        std::mem::take(&mut self.0.lock().unwrap_or_else(PoisonError::into_inner).unreported)
    }

    /// The block picture `key` names, built once.
    pub(super) fn blocks(
        &self,
        key: GraphicsResourceContentHash,
        build: impl FnOnce(GraphicsResourceContentHash) -> Option<DecodedImage>,
    ) -> Option<Arc<DecodedImage>> {
        let mut cache = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(blocks) = cache.blocks.get(&key) {
            return Some(Arc::clone(blocks));
        }
        let blocks = Arc::new(build(key)?);
        if cache.blocks.len() >= BLOCK_ENTRIES {
            cache.blocks.clear();
        }
        cache.blocks.insert(key, Arc::clone(&blocks));
        Some(blocks)
    }

    pub(super) fn next_frame(&self) {
        self.0.lock().unwrap_or_else(PoisonError::into_inner).frame += 1;
    }

    pub(crate) fn get(&self, bytes: &[u8]) -> Entry {
        let key = GraphicsResourceContentHash::from_bytes(bytes);
        let mut cache = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        let frame = cache.frame;
        if let Some((entry, used)) = cache.entries.get_mut(&key) {
            *used = frame;
            return entry.clone();
        }
        let image = crate::decode_image(bytes, ImageDecodeLimits::default()).map(Arc::new);
        let size = decoded_bytes(&image);
        let mut used: usize = cache.entries.values().map(|(entry, _)| decoded_bytes(entry)).sum();
        // The least recently drawn go first. A picture this frame draws stays, even over the
        // limit, so it is not decoded again on every frame.
        while cache.entries.len() >= CACHE_ENTRIES || used + size > CACHE_BYTES {
            let oldest = cache
                .entries
                .iter()
                .filter(|(_, (_, drawn))| *drawn < frame)
                .min_by_key(|(_, (_, drawn))| *drawn)
                .map(|(key, _)| *key);
            let Some(oldest) = oldest else { break };
            if let Some((entry, _)) = cache.entries.remove(&oldest) {
                used -= decoded_bytes(&entry);
            }
        }
        cache.entries.insert(key, (image.clone(), frame));
        image
    }
}

pub(super) fn produce(
    state: &crate::EngineState,
    record: &super::model::PlacementPaint,
    node: &crate::node::RetainedNode,
    stacking: StackingMetadata,
) -> Option<PaintNode> {
    let PropertyValue::Bytes(bytes) = node.properties.get(crate::rich_media::IMAGE_SOURCE)? else {
        return None;
    };
    let bounds = record.content_bounds;
    if bounds.width == 0 || bounds.height == 0 {
        return None;
    }
    // An author fallback subtree owns the cell route; alt is its replacement.
    let alt = match node.properties.get(crate::rich_media::IMAGE_ALT) {
        _ if state.has_cell_fallback(record.node_id) => None,
        Some(PropertyValue::Text(text)) => {
            Some(text.as_str().chars().take(4096).collect::<String>())
        }
        _ => Some("Image".to_owned()),
    };
    let placeholder = |bounds| {
        let resource = PaintResourceRef::image(1, 1).ok()?;
        let mut image = crate::Image::new(resource, bounds).with_stacking(stacking);
        image.alt.clone_from(&alt);
        Some(PaintNode::Image(image))
    };
    // Cell paint draws a block picture unless the author's fallback or an ASCII terminal does.
    if !record.pixel && (alt.is_none() || node.resolved_ascii) {
        return placeholder(bounds);
    }
    let Ok(decoded) = state.decoded_images.get(bytes.as_slice()) else {
        state.decoded_images.fail(record.node_id, bytes.as_slice());
        return placeholder(bounds);
    };
    let pixelated = matches!(
        node.properties.get(crate::rich_media::IMAGE_RENDERING),
        Some(PropertyValue::Text(mode)) if mode.as_str() == "pixelated"
    );
    if !record.pixel {
        let placed = placement(node, &decoded, super::block_picture::logical_box(bounds));
        let mut image =
            crate::Image::new(PaintResourceRef::image(1, 1).ok()?, bounds).with_stacking(stacking);
        image.alt = alt;
        image.decoded = super::block_picture::of_picture(
            &state.decoded_images,
            &decoded,
            placed,
            bounds,
            pixelated,
        );
        return Some(PaintNode::Image(image));
    }
    let (destination, source) = placement(node, &decoded, bounds);
    let mut id = FNV_OFFSET_BASIS;
    for byte in decoded.content_hash.as_bytes() {
        id = (id ^ u64::from(byte)).wrapping_mul(FNV_PRIME);
    }
    let resource = PaintResourceRef::image(id.max(1), id.max(1)).ok()?;
    let mut image =
        crate::Image::new(resource, destination).with_source(source).with_stacking(stacking);
    image.alt = alt;
    image.decoded = Some(decoded);
    image.pixelated = pixelated;
    Some(PaintNode::Image(image))
}

/// Where the fitted picture goes inside `bounds`, and the source pixels it shows.
fn placement(
    node: &crate::node::RetainedNode,
    decoded: &DecodedImage,
    bounds: PaintRect,
) -> (PaintRect, PaintRect) {
    let fit = match node.properties.get(crate::rich_media::IMAGE_FIT) {
        Some(PropertyValue::Text(fit)) => fit.as_str(),
        _ => "contain",
    };
    // Crop is four little-endian u32s (x, y, width, height) in source pixels; an
    // out-of-range crop is ignored rather than guessed at.
    let crop = match node.properties.get(crate::rich_media::IMAGE_CROP) {
        Some(PropertyValue::Bytes(raw)) if raw.as_slice().len() == 16 => {
            let value = |index: usize| {
                let mut word = [0; 4];
                word.copy_from_slice(&raw.as_slice()[index * 4..index * 4 + 4]);
                u32::from_le_bytes(word)
            };
            let (x, y, width, height) = (value(0), value(1), value(2), value(3));
            (width != 0
                && height != 0
                && x.checked_add(width).is_some_and(|edge| edge <= decoded.width)
                && y.checked_add(height).is_some_and(|edge| edge <= decoded.height))
            .then_some((x, y, width, height))
        }
        _ => None,
    };
    let (crop_x, crop_y, crop_width, crop_height) =
        crop.unwrap_or((0, 0, decoded.width, decoded.height));
    let (destination, mut source) = fit_rect(bounds, crop_width, crop_height, fit);
    source.x += i32::try_from(crop_x).unwrap_or(0);
    source.y += i32::try_from(crop_y).unwrap_or(0);
    (destination, source)
}

fn fit_rect(bounds: PaintRect, width: u32, height: u32, fit: &str) -> (PaintRect, PaintRect) {
    let mut source = PaintRect::new(0, 0, width, height);
    if fit == "fill" {
        return (bounds, source);
    }
    if fit == "cover" {
        if u64::from(width) * u64::from(bounds.height) > u64::from(height) * u64::from(bounds.width)
        {
            source.width = (u32::saturating_from(
                u64::from(height) * u64::from(bounds.width) / u64::from(bounds.height),
            ))
            .max(1);
            source.x = i32::saturating_from((width - source.width) / 2);
        } else {
            source.height = (u32::saturating_from(
                u64::from(width) * u64::from(bounds.height) / u64::from(bounds.width),
            ))
            .max(1);
            source.y = i32::saturating_from((height - source.height) / 2);
        }
        return (bounds, source);
    }
    let native =
        fit == "none" || (fit == "scale-down" && width <= bounds.width && height <= bounds.height);
    let (w, h) = if native {
        (width.min(bounds.width), height.min(bounds.height))
    } else if u64::from(width) * u64::from(bounds.height)
        > u64::from(height) * u64::from(bounds.width)
    {
        (
            bounds.width,
            (u32::saturating_from(u64::from(height) * u64::from(bounds.width) / u64::from(width)))
                .max(1),
        )
    } else {
        (
            (u32::saturating_from(u64::from(width) * u64::from(bounds.height) / u64::from(height)))
                .max(1),
            bounds.height,
        )
    };
    if native {
        source = PaintRect::new(
            i32::saturating_from((width - w) / 2),
            i32::saturating_from((height - h) / 2),
            w,
            h,
        );
    }
    (
        PaintRect::new(
            bounds.x + i32::saturating_from((bounds.width - w) / 2),
            bounds.y + i32::saturating_from((bounds.height - h) / 2),
            w,
            h,
        ),
        source,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_picture_that_does_not_decode_is_reported_once_per_node() {
        let cache = ImageCache::default();
        let node = NodeId::new(7).expect("node");
        cache.fail(node, b"broken");
        cache.fail(node, b"broken");
        assert_eq!(cache.take_failures(), [node]);
        cache.fail(node, b"broken");
        assert_eq!(cache.take_failures(), [] as [NodeId; 0]);
    }

    #[test]
    fn centered_fit_geometry() {
        let bounds = PaintRect::new(10, 20, 100, 100);
        let full = PaintRect::new(0, 0, 200, 100);
        assert_eq!(fit_rect(bounds, 200, 100, "contain"), (PaintRect::new(10, 45, 100, 50), full));
        assert_eq!(fit_rect(bounds, 200, 100, "fill"), (bounds, full));
        assert_eq!(fit_rect(bounds, 200, 100, "cover"), (bounds, PaintRect::new(50, 0, 100, 100)));
        assert_eq!(fit_rect(bounds, 200, 100, "none"), (bounds, PaintRect::new(50, 0, 100, 100)));
        assert_eq!(
            fit_rect(bounds, 20, 10, "scale-down"),
            (PaintRect::new(50, 65, 20, 10), PaintRect::new(0, 0, 20, 10))
        );
    }
}
