//! Composite translucent pixels over the pixels `SyTUI` itself paints beneath them.
//!
//! Terminals differ in how they blend images: a browser blends in gamma sRGB, Kitty in
//! linear light. Where the backdrop is our own paint the engine blends the two here and
//! uploads opaque pixels, so no terminal is asked to blend. Alpha stays only over content
//! `SyTUI` does not own.

use std::hash::{DefaultHasher, Hash, Hasher};

use super::model::RasterizedContext;
use super::raster_cache::{RasterCache, RasterOutput};
use super::raster_key::RasterKey;
use crate::{FramePipelineError, GraphicsFrameResource, PaintRect, PaintResourceRef};

/// Replace the pixels of every surface that shows translucent paint over opaque paint.
///
/// `items` are in painter order: each is composited over the ones before it.
pub(super) fn over_own_paint(
    items: &mut [RasterizedContext],
    cache: &mut RasterCache,
) -> Result<(), FramePipelineError> {
    for upper in 1..items.len() {
        let (lower, rest) = items.split_at_mut(upper);
        let item = &mut rest[0];
        let Some(visible) = item.visible else { continue };
        let beneath: Vec<&RasterizedContext> = lower
            .iter()
            .filter(|below| below.visible.is_some_and(|shown| overlaps(shown, visible)))
            .collect();
        if beneath.is_empty() {
            continue;
        }
        // The answer depends on what is beneath and where, relative to this surface.
        let key = RasterKey::derived(|hasher| {
            item.resource.resource().hash(hasher);
            relative(visible, item.bounds).hash(hasher);
            for below in &beneath {
                below.resource.resource().hash(hasher);
                relative(below.bounds, item.bounds).hash(hasher);
                below.visible.map(|shown| relative(shown, item.bounds)).hash(hasher);
            }
        });
        let output = if let Some(output) = cache.get(key) {
            output
        } else {
            let output = match composite(item, visible, &beneath) {
                Some(rgba) => {
                    // Named by its pixels: a surface that scrolls over an even backdrop
                    // keeps its identity and is not uploaded again.
                    let mut hasher = DefaultHasher::new();
                    (item.bounds.width, item.bounds.height).hash(&mut hasher);
                    rgba.hash(&mut hasher);
                    let digest = hasher.finish().max(1);
                    let resource = PaintResourceRef::image(digest, digest)
                        .map_err(|error| FramePipelineError::Graphics(error.into()))?;
                    RasterOutput::surface(
                        GraphicsFrameResource::new(
                            resource,
                            item.bounds.width,
                            item.bounds.height,
                            rgba,
                        )
                        .map_err(FramePipelineError::Graphics)?,
                    )
                }
                None => RasterOutput::Blank,
            };
            cache.insert(key, output.clone());
            output
        };
        if let RasterOutput::Surface { resource, .. } = output {
            item.resource = resource;
        }
    }
    Ok(())
}

fn overlaps(a: PaintRect, b: PaintRect) -> bool {
    let end = |start: i32, length: u32| i64::from(start) + i64::from(length);
    i64::from(a.x) < end(b.x, b.width)
        && i64::from(b.x) < end(a.x, a.width)
        && i64::from(a.y) < end(b.y, b.height)
        && i64::from(b.y) < end(a.y, a.height)
}

fn relative(rect: PaintRect, origin: PaintRect) -> (i64, i64, u32, u32) {
    (
        i64::from(rect.x) - i64::from(origin.x),
        i64::from(rect.y) - i64::from(origin.y),
        rect.width,
        rect.height,
    )
}

/// The straight-alpha pixel of `surface` shown at device pixel `(x, y)`.
fn sample(surface: &RasterizedContext, x: i64, y: i64) -> Option<[u8; 4]> {
    let shown = surface.visible?;
    let inside = |rect: PaintRect| {
        let (dx, dy) = (x - i64::from(rect.x), y - i64::from(rect.y));
        (dx >= 0 && dy >= 0 && dx < i64::from(rect.width) && dy < i64::from(rect.height))
            .then_some((dx, dy))
    };
    inside(shown)?;
    let (dx, dy) = inside(surface.bounds)?;
    let at = usize::try_from(dy * i64::from(surface.bounds.width) + dx).ok()? * 4;
    surface.resource.rgba().get(at..at + 4)?.try_into().ok()
}

/// `source` over the opaque `backdrop`, blended on the encoded samples as a browser does.
fn over(source: [u8; 4], backdrop: [u8; 3]) -> [u8; 3] {
    let alpha = u32::from(source[3]);
    std::array::from_fn(|channel| {
        let mixed =
            u32::from(source[channel]) * alpha + u32::from(backdrop[channel]) * (255 - alpha);
        u8::try_from((mixed + 127) / 255).unwrap_or(u8::MAX)
    })
}

/// The opaque colour beneath `(x, y)`, or `None` where our paint leaves it translucent.
fn backdrop(beneath: &[&RasterizedContext], x: i64, y: i64) -> Option<[u8; 3]> {
    let mut translucent = Vec::new();
    for surface in beneath.iter().rev() {
        let Some(pixel) = sample(surface, x, y) else { continue };
        match pixel[3] {
            0 => {}
            u8::MAX => {
                let opaque = [pixel[0], pixel[1], pixel[2]];
                return Some(
                    translucent.into_iter().rev().fold(opaque, |below, pixel| over(pixel, below)),
                );
            }
            _ => translucent.push(pixel),
        }
    }
    None
}

/// The surface's pixels with every translucent one over our own opaque paint resolved, or
/// `None` when there is none.
fn composite(
    item: &RasterizedContext,
    visible: PaintRect,
    beneath: &[&RasterizedContext],
) -> Option<Vec<u8>> {
    let width = i64::from(item.bounds.width);
    let mut output: Option<Vec<u8>> = None;
    for (index, pixel) in item.resource.rgba().as_chunks::<4>().0.iter().enumerate() {
        if pixel[3] == 0 || pixel[3] == u8::MAX {
            continue;
        }
        let index64 = i64::try_from(index).ok()?;
        let x = i64::from(item.bounds.x) + index64 % width;
        let y = i64::from(item.bounds.y) + index64 / width;
        let shown = relative(visible, item.bounds);
        let (dx, dy) = (index64 % width - shown.0, index64 / width - shown.1);
        if dx < 0 || dy < 0 || dx >= i64::from(shown.2) || dy >= i64::from(shown.3) {
            continue;
        }
        let Some(below) = backdrop(beneath, x, y) else { continue };
        let [red, green, blue] = over(*pixel, below);
        let output = output.get_or_insert_with(|| item.resource.rgba().to_vec());
        output[index * 4..index * 4 + 4].copy_from_slice(&[red, green, blue, u8::MAX]);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    fn surface(x: i32, pixel: [u8; 4]) -> RasterizedContext {
        let bounds = PaintRect::new(x, 0, 2, 1);
        let resource = PaintResourceRef::image(u64::from(pixel[3]) + 1, 1).expect("resource");
        RasterizedContext {
            source_order: 0,
            painter_position: 0,
            visible: Some(bounds),
            opacity_orders: Vec::new(),
            text_orders: Vec::new(),
            placement_orders: Vec::new(),
            bounds,
            resource: GraphicsFrameResource::new(resource, 2, 1, [pixel, pixel].concat())
                .expect("surface"),
            inside: [Vec::new(), Vec::new(), Vec::new()],
        }
    }

    #[test]
    fn a_translucent_fill_is_blended_over_our_paint_and_keeps_alpha_elsewhere() {
        // 30% white over an opaque dark surface that covers only the fill's first pixel.
        let mut items = [surface(0, [10, 10, 10, 255]), surface(1, [255, 255, 255, 77])];
        over_own_paint(&mut items, &mut RasterCache::default()).expect("flatten");
        assert_eq!(items[1].resource.rgba(), [84, 84, 84, 255, 255, 255, 255, 77]);
    }
}
