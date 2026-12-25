//! Composite translucent pixels over the pixels `SyTUI` itself paints beneath them.
//!
//! Terminals differ in how they blend images: a browser blends in gamma sRGB, Kitty in
//! linear light. Where the backdrop is our own paint, a surface beneath or a cell background,
//! the engine blends the two here and uploads opaque pixels, so no terminal is asked to blend.
//! Alpha stays only over content `SyTUI` does not own, and on a flat black scrim over the
//! whole window.

use std::hash::{DefaultHasher, Hash, Hasher};

use super::model::RasterizedContext;
use super::raster_cache::{RasterCache, RasterOutput};
use super::raster_key::RasterKey;
use crate::{FramePipelineError, GraphicsFrameResource, PaintRect, PaintResourceRef};

/// Replace the pixels of every surface that shows translucent paint over opaque paint.
///
/// `items` are in painter order: each is composited over the ones before it. A scrim over the
/// whole `window` keeps its alpha.
pub(super) fn over_own_paint(
    items: &mut [RasterizedContext],
    window: PaintRect,
    cells: Option<&CellBackgrounds<'_>>,
    cache: &mut RasterCache,
) -> Result<bool, FramePipelineError> {
    let mut changed = false;
    for upper in 0..items.len() {
        let (lower, rest) = items.split_at_mut(upper);
        let item = &mut rest[0];
        let Some(visible) = item.visible else { continue };
        if is_window_scrim(item, visible, window) {
            continue;
        }
        let beneath: Vec<&RasterizedContext> = lower
            .iter()
            .filter(|below| below.visible.is_some_and(|shown| overlaps(shown, visible)))
            .collect();
        let painted = cells.and_then(|cells| cells.under(item.bounds, visible));
        if beneath.is_empty() && painted.is_none() {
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
            painted.hash(hasher);
        });
        let output = if let Some(output) = cache.get(key) {
            output
        } else {
            let output = match composite(item, visible, &beneath, painted.as_ref()) {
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
            changed = true;
        }
    }
    Ok(changed)
}

/// The background colours the cell layer painted, addressed in device pixels.
pub(super) struct CellBackgrounds<'a> {
    screen: &'a sytui_engine_frame::ScreenBuffer,
    styles: &'a crate::AnsiStyleTable,
    cell: (u32, u32),
}

/// The painted backgrounds of the cells one surface covers.
#[derive(Hash)]
struct Painted {
    /// Where the surface's first pixel lies within its cell, and the cell size.
    offset: (i64, i64),
    cell: (i64, i64),
    /// The covered cells, `columns` to a row, starting at the surface's first cell.
    columns: i64,
    colors: Vec<Option<[u8; 3]>>,
}

impl Painted {
    /// The colour of the cell under the surface's pixel `(x, y)`.
    fn at(&self, x: i64, y: i64) -> Option<[u8; 3]> {
        let column = (self.offset.0 + x).div_euclid(self.cell.0);
        let row = (self.offset.1 + y).div_euclid(self.cell.1);
        let index = usize::try_from(row * self.columns + column).ok()?;
        self.colors.get(index).copied().flatten()
    }
}

impl<'a> CellBackgrounds<'a> {
    pub(super) fn new(
        screen: &'a sytui_engine_frame::ScreenBuffer,
        styles: &'a crate::AnsiStyleTable,
        cell: (u32, u32),
    ) -> Self {
        Self { screen, styles, cell }
    }

    /// The cells under the visible part of a surface at `bounds`, or `None` when the terminal's
    /// own background is all that lies there. Only a direct colour is known: the others follow
    /// the terminal's theme.
    fn under(&self, bounds: PaintRect, visible: PaintRect) -> Option<Painted> {
        let cell = (i64::from(self.cell.0.max(1)), i64::from(self.cell.1.max(1)));
        let left = i64::from(bounds.x).div_euclid(cell.0);
        let top = i64::from(bounds.y).div_euclid(cell.1);
        let columns =
            (i64::from(bounds.x) + i64::from(bounds.width) - 1).div_euclid(cell.0) - left + 1;
        let rows =
            (i64::from(bounds.y) + i64::from(bounds.height) - 1).div_euclid(cell.1) - top + 1;
        let shown_columns = i64::from(visible.x).div_euclid(cell.0)
            ..=(i64::from(visible.x) + i64::from(visible.width) - 1).div_euclid(cell.0);
        let shown_rows = i64::from(visible.y).div_euclid(cell.1)
            ..=(i64::from(visible.y) + i64::from(visible.height) - 1).div_euclid(cell.1);
        let mut any = false;
        let colors = (top..top + rows)
            .flat_map(|row| (left..left + columns).map(move |column| (row, column)))
            .map(|(row, column)| {
                if !shown_rows.contains(&row) || !shown_columns.contains(&column) {
                    return None;
                }
                let screen_cell =
                    self.screen.cell(usize::try_from(row).ok()?, usize::try_from(column).ok()?)?;
                let style = self.styles.get(screen_cell.style());
                let crate::AnsiColor::TrueColor { red, green, blue } = style.background else {
                    return None;
                };
                if style.reverse {
                    return None;
                }
                any = true;
                Some([red, green, blue])
            })
            .collect();
        any.then_some(Painted {
            offset: (i64::from(bounds.x) - left * cell.0, i64::from(bounds.y) - top * cell.1),
            cell,
            columns,
            colors,
        })
    }
}

/// A flat translucent black over the whole window. It stays one stable image: blended into
/// what lies beneath, every change there would upload a window of pixels again. The terminal's
/// blend of translucent black is corrected on upload (`sytui-terminal`'s `transfer/color.rs`,
/// whose black this matches).
fn is_window_scrim(item: &RasterizedContext, visible: PaintRect, window: PaintRect) -> bool {
    if !super::model::contains_rect(visible, window) {
        return false;
    }
    let (pixels, _) = item.resource.rgba().as_chunks::<4>();
    pixels.first().is_some_and(|first| {
        first[3] != 0
            && first[3] != u8::MAX
            && first[..3].iter().all(|sample| *sample < 16)
            && pixels.iter().all(|pixel| pixel == first)
    })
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

/// The opaque colour beneath `(x, y)`, or `None` where our paint leaves it translucent. Every
/// image is shown above the cell backgrounds, so `painted` is the bottom of the stack.
fn backdrop(
    beneath: &[&RasterizedContext],
    painted: Option<[u8; 3]>,
    x: i64,
    y: i64,
) -> Option<[u8; 3]> {
    let mut translucent = Vec::new();
    let resolve = |opaque: [u8; 3], translucent: Vec<[u8; 4]>| {
        translucent.into_iter().rev().fold(opaque, |below, pixel| over(pixel, below))
    };
    for surface in beneath.iter().rev() {
        let Some(pixel) = sample(surface, x, y) else { continue };
        match pixel[3] {
            0 => {}
            u8::MAX => {
                return Some(resolve([pixel[0], pixel[1], pixel[2]], translucent));
            }
            _ => translucent.push(pixel),
        }
    }
    painted.map(|opaque| resolve(opaque, translucent))
}

/// The surface's pixels with every translucent one over our own opaque paint resolved, or
/// `None` when there is none.
fn composite(
    item: &RasterizedContext,
    visible: PaintRect,
    beneath: &[&RasterizedContext],
    painted: Option<&Painted>,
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
        let cell = painted.and_then(|painted| painted.at(index64 % width, index64 / width));
        let Some(below) = backdrop(beneath, cell, x, y) else { continue };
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
        let window = PaintRect::new(0, 0, 8, 1);
        over_own_paint(&mut items, window, None, &mut RasterCache::default()).expect("flatten");
        assert_eq!(items[1].resource.rgba(), [84, 84, 84, 255, 255, 255, 255, 77]);
    }
}
