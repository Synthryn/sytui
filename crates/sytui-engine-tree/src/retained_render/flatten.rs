//! Composite translucent pixels over the pixels `SyTUI` itself paints beneath them.
//!
//! Terminals differ in how they blend images: a browser blends in gamma sRGB, Kitty in
//! linear light. Where the backdrop is our own paint, a surface beneath or a cell background,
//! the engine blends the two here and uploads opaque pixels, so no terminal is asked to blend.
//! Alpha stays only over content `SyTUI` does not own, and on a flat black scrim over the
//! whole window.
//!
//! Behind tmux a screen cell shows one image, so what lies beneath an image is not seen through
//! it at all. There every image also takes the pixels beneath its transparent ones and in the rest
//! of the cells it reaches into (see [`fill_cells`]), and a scrim goes under the images it covers,
//! which are dimmed by it instead (see [`sink_scrims`]).

use std::hash::{DefaultHasher, Hash, Hasher};

use super::model::RasterizedContext;
use super::raster_cache::{RasterCache, RasterOutput};
use super::raster_key::RasterKey;
use crate::{
    FramePipelineError, GraphicsFrameResource, NearbyEntries, PaintRect, PaintResourceRef,
};

/// Replace the pixels of every surface that shows translucent paint over opaque paint.
///
/// `items` are in painter order: each is composited over the ones before it. A scrim over the
/// whole `window` keeps its alpha. With `one_per_cell`, the size of a cell that shows one image,
/// the images do not show through each other, so each holds all that is seen where it stands, and
/// `items` may change their order.
pub(super) fn over_own_paint(
    items: &mut Vec<RasterizedContext>,
    window: PaintRect,
    cells: Option<&CellBackgrounds<'_>>,
    one_per_cell: Option<(u32, u32)>,
    cache: &mut RasterCache,
) -> Result<bool, FramePipelineError> {
    let mut changed = false;
    let mut scrims = Vec::new();
    let mut shown = NearbyEntries::on_page(window);
    for upper in 0..items.len() {
        let (lower, rest) = items.split_at_mut(upper);
        let item = &mut rest[0];
        let Some(visible) = item.visible else { continue };
        if is_window_scrim(item, visible, window) {
            scrims.push(upper);
            shown.add(upper, Some(visible));
            continue;
        }
        let visible = match one_per_cell {
            Some(cell) if shares_cells(lower, &shown, visible, cell) => {
                changed = true;
                fill_cells(item, visible, cell, cache)?
            }
            _ => visible,
        };
        let mut beneath: Vec<usize> = shown
            .around(Some(visible))
            .filter(|&below| lower[below].visible.is_some_and(|below| overlaps(below, visible)))
            .collect();
        beneath.sort_unstable();
        beneath.dedup();
        let beneath: Vec<Beneath<'_>> = beneath
            .into_iter()
            .map(|below| Beneath { surface: &lower[below], scrim: scrims.contains(&below) })
            .collect();
        shown.add(upper, Some(visible));
        let painted = cells.and_then(|cells| cells.under(item.bounds, visible));
        if beneath.is_empty() && painted.is_none() {
            continue;
        }
        // The answer depends on what is beneath and where, relative to this surface.
        let key = RasterKey::derived(|hasher| {
            one_per_cell.hash(hasher);
            item.resource.resource().hash(hasher);
            relative(visible, item.bounds).hash(hasher);
            for Beneath { surface: below, .. } in &beneath {
                below.resource.resource().hash(hasher);
                relative(below.bounds, item.bounds).hash(hasher);
                below.visible.map(|shown| relative(shown, item.bounds)).hash(hasher);
            }
            painted.hash(hasher);
        });
        let resource = repainted(item.bounds, key, cache, || {
            composite(item, visible, |pixel, x, y| {
                if pixel[3] == 0 && one_per_cell.is_none() {
                    return None;
                }
                let cell = painted.as_ref().and_then(|painted| {
                    painted.at(x - i64::from(item.bounds.x), y - i64::from(item.bounds.y))
                });
                if one_per_cell.is_some() {
                    return Some(seen(pixel, &beneath, cell, x, y));
                }
                let [red, green, blue] = over(pixel, backdrop(&beneath, cell, x, y)?);
                Some([red, green, blue, u8::MAX])
            })
        })?;
        if let Some(resource) = resource {
            item.resource = resource;
            changed = true;
        }
    }
    if let Some(cell) = one_per_cell.filter(|_| !scrims.is_empty()) {
        sink_scrims(items, &scrims, cell, cache)?;
        changed = true;
    }
    Ok(changed)
}

/// A surface under the one being blended.
struct Beneath<'a> {
    surface: &'a RasterizedContext,
    /// Whether it is a window scrim, which is never blended with what it covers.
    scrim: bool,
}

/// Dim the images under each scrim of `scrims` (positions in `items`, lowest first) and move the
/// scrim beneath them, where it shows in the cells no image covers. The scrim stays one stable
/// image, and a change under it uploads only the image that changed.
fn sink_scrims(
    items: &mut Vec<RasterizedContext>,
    scrims: &[usize],
    cell: (u32, u32),
    cache: &mut RasterCache,
) -> Result<(), FramePipelineError> {
    for &position in scrims {
        let scrim = items.remove(position);
        let tint = scrim.resource.rgba().first_chunk::<4>().copied().unwrap_or_default();
        for item in items.iter_mut().take(position) {
            if let Some(visible) =
                item.visible.filter(|visible| *visible != whole_cells(*visible, cell))
            {
                fill_cells(item, visible, cell, cache)?;
            }
            let key = RasterKey::derived(|hasher| {
                "dimmed".hash(hasher);
                item.resource.resource().hash(hasher);
                tint.hash(hasher);
            });
            let resource = repainted(item.bounds, key, cache, || {
                let pixels = item.resource.rgba().as_chunks::<4>().0.iter();
                Some(pixels.flat_map(|pixel| over_translucent(tint, *pixel)).collect())
            })?;
            if let Some(resource) = resource {
                item.resource = resource;
            }
        }
        items.insert(0, scrim);
    }
    Ok(())
}

/// The whole cells `rect` reaches into.
fn whole_cells(rect: PaintRect, cell: (u32, u32)) -> PaintRect {
    let span = |start: i32, length: u32, step: u32| {
        let step = i64::from(step.max(1));
        let first = i64::from(start).div_euclid(step) * step;
        let end = i64::from(start) + i64::from(length);
        let last = (end + step - 1).div_euclid(step) * step;
        (i32::try_from(first).unwrap_or(start), u32::try_from(last - first).unwrap_or(length))
    };
    let (x, width) = span(rect.x, rect.width, cell.0);
    let (y, height) = span(rect.y, rect.height, cell.1);
    PaintRect::new(x, y, width, height)
}

/// Whether a surface of `lower` shows in a cell `visible` reaches into, outside of `visible`.
fn shares_cells(
    lower: &[RasterizedContext],
    shown: &NearbyEntries,
    visible: PaintRect,
    cell: (u32, u32),
) -> bool {
    let cells = whole_cells(visible, cell);
    cells != visible
        && shown.around(Some(cells)).filter_map(|below| lower[below].visible).any(|shown| {
            super::model::intersect_rect(shown, cells)
                .is_some_and(|shared| !super::model::contains_rect(visible, shared))
        })
}

/// Extend what `item` shows, `visible`, with transparent pixels to the whole cells it reaches
/// into: the cell shows no other image there. Returns the new visible part.
fn fill_cells(
    item: &mut RasterizedContext,
    visible: PaintRect,
    cell: (u32, u32),
    cache: &mut RasterCache,
) -> Result<PaintRect, FramePipelineError> {
    let cells = whole_cells(visible, cell);
    let key = RasterKey::derived(|hasher| {
        "cells".hash(hasher);
        item.resource.resource().hash(hasher);
        relative(visible, item.bounds).hash(hasher);
        relative(cells, item.bounds).hash(hasher);
    });
    let filled = repainted(cells, key, cache, || {
        let rows = i64::from(cells.y)..i64::from(cells.y) + i64::from(cells.height);
        let columns = i64::from(cells.x)..i64::from(cells.x) + i64::from(cells.width);
        let pixels = rows.flat_map(|y| columns.clone().map(move |x| (x, y)));
        Some(pixels.flat_map(|(x, y)| sample(item, x, y).unwrap_or_default()).collect())
    })?;
    if let Some(filled) = filled {
        item.resource = filled;
        item.bounds = cells;
        item.visible = Some(cells);
    }
    Ok(cells)
}

/// A surface at `bounds` with the pixels `paint` gives it, or `None` when it gives none.
/// `key` names everything those pixels depend on.
pub(super) fn repainted(
    bounds: PaintRect,
    key: RasterKey,
    cache: &mut RasterCache,
    paint: impl FnOnce() -> Option<Vec<u8>>,
) -> Result<Option<GraphicsFrameResource>, FramePipelineError> {
    let output = if let Some(output) = cache.get(key) {
        output
    } else {
        let output = match paint() {
            Some(rgba) => {
                // Named by its pixels: a surface that scrolls over an even backdrop
                // keeps its identity and is not uploaded again.
                let mut hasher = DefaultHasher::new();
                (bounds.width, bounds.height).hash(&mut hasher);
                rgba.hash(&mut hasher);
                let digest = hasher.finish().max(1);
                let resource = PaintResourceRef::image(digest, digest)
                    .map_err(|error| FramePipelineError::Graphics(error.into()))?;
                let (width, height) = (bounds.width, bounds.height);
                RasterOutput::surface(
                    GraphicsFrameResource::new(resource, width, height, rgba)
                        .map_err(FramePipelineError::Graphics)?,
                )
            }
            None => RasterOutput::Blank,
        };
        cache.insert(key, output.clone());
        output
    };
    Ok(match output {
        RasterOutput::Surface { resource, .. } => Some(resource),
        RasterOutput::Blank => None,
    })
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
    if surface.resource.byte_len() == crate::RGBA_BYTES_PER_PIXEL {
        // One pixel is stretched over all of the bounds.
        return surface.resource.rgba().first_chunk().copied();
    }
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
fn backdrop(beneath: &[Beneath<'_>], painted: Option<[u8; 3]>, x: i64, y: i64) -> Option<[u8; 3]> {
    let mut translucent = Vec::new();
    let resolve = |opaque: [u8; 3], translucent: Vec<[u8; 4]>| {
        translucent.into_iter().rev().fold(opaque, |below, pixel| over(pixel, below))
    };
    for Beneath { surface, .. } in beneath.iter().rev() {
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

/// `source` over `below`, both with straight alpha, blended like [`over`].
fn over_translucent(source: [u8; 4], below: [u8; 4]) -> [u8; 4] {
    let (above, under) = (u32::from(source[3]), u32::from(below[3]));
    // The coverage of the result, in 255ths of an alpha step.
    let coverage = above * 255 + under * (255 - above);
    if coverage == 0 {
        return [0; 4];
    }
    let sample = |value: u32| u8::try_from(value).unwrap_or(u8::MAX);
    std::array::from_fn(|channel| {
        if channel == 3 {
            return sample((coverage + 127) / 255);
        }
        let mixed = u32::from(source[channel]) * above * 255
            + u32::from(below[channel]) * under * (255 - above);
        sample((mixed + coverage / 2) / coverage)
    })
}

/// What is seen at `(x, y)` through `pixel` and the images `beneath` it. Each of those already
/// holds all that lies under it, except a scrim: through that the search goes on.
fn seen(
    pixel: [u8; 4],
    beneath: &[Beneath<'_>],
    painted: Option<[u8; 3]>,
    x: i64,
    y: i64,
) -> [u8; 4] {
    let mut shown = pixel;
    for Beneath { surface, scrim } in beneath.iter().rev() {
        let Some(below) = sample(surface, x, y) else { continue };
        shown = over_translucent(shown, below);
        if !scrim {
            break;
        }
    }
    match painted {
        // A transparent pixel shows the cell itself.
        Some(cell) if shown[3] != 0 => {
            let [red, green, blue] = over(shown, cell);
            [red, green, blue, u8::MAX]
        }
        _ => shown,
    }
}

/// The surface's pixels with those that are not opaque and show inside `visible` replaced by what
/// `resolve` makes of them at their device position, or `None` when it changes none.
fn composite(
    item: &RasterizedContext,
    visible: PaintRect,
    resolve: impl Fn([u8; 4], i64, i64) -> Option<[u8; 4]>,
) -> Option<Vec<u8>> {
    let width = i64::from(item.bounds.width);
    let shown = relative(visible, item.bounds);
    let mut output: Option<Vec<u8>> = None;
    for (index, pixel) in item.resource.rgba().as_chunks::<4>().0.iter().enumerate() {
        if pixel[3] == u8::MAX {
            continue;
        }
        let index64 = i64::try_from(index).ok()?;
        let (column, row) = (index64 % width, index64 / width);
        let (dx, dy) = (column - shown.0, row - shown.1);
        if dx < 0 || dy < 0 || dx >= i64::from(shown.2) || dy >= i64::from(shown.3) {
            continue;
        }
        let (x, y) = (i64::from(item.bounds.x) + column, i64::from(item.bounds.y) + row);
        let Some(resolved) = resolve(*pixel, x, y).filter(|resolved| resolved != pixel) else {
            continue;
        };
        let output = output.get_or_insert_with(|| item.resource.rgba().to_vec());
        output[index * 4..index * 4 + 4].copy_from_slice(&resolved);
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
        let mut items = vec![surface(0, [10, 10, 10, 255]), surface(1, [255, 255, 255, 77])];
        let window = PaintRect::new(0, 0, 8, 1);
        over_own_paint(&mut items, window, None, None, &mut RasterCache::default())
            .expect("flatten");
        assert_eq!(items[1].resource.rgba(), [84, 84, 84, 255, 255, 255, 255, 77]);
    }

    /// The pixels of each surface as a terminal with one image per cell gets them, lowest first.
    fn one_per_cell(mut items: Vec<RasterizedContext>, window: PaintRect) -> Vec<Vec<u8>> {
        over_own_paint(&mut items, window, None, Some((1, 1)), &mut RasterCache::default())
            .expect("flatten");
        items.iter().map(|item| item.resource.rgba().to_vec()).collect()
    }

    #[test]
    fn with_one_image_per_cell_a_transparent_pixel_holds_the_image_beneath() {
        // Transparent text over a card that reaches its first pixel, on no card at its second.
        let shown = one_per_cell(
            vec![surface(0, [200, 30, 40, 255]), surface(1, [0; 4])],
            PaintRect::new(0, 0, 8, 1),
        );
        assert_eq!(shown[1], [200, 30, 40, 255, 0, 0, 0, 0]);
    }

    #[test]
    fn with_one_image_per_cell_a_scrim_dims_the_images_it_covers_and_goes_under_them() {
        let window = PaintRect::new(0, 0, 2, 1);
        let scrim = [0, 0, 0, 128];
        let shown = one_per_cell(
            vec![surface(0, [200, 100, 50, 255]), surface(0, scrim), surface(1, [0; 4])],
            window,
        );
        // The page is dimmed, and so is the page seen through the corner of the dialog.
        assert_eq!(shown[0], [scrim, scrim].concat());
        assert_eq!(shown[1], [100, 50, 25, 255, 100, 50, 25, 255]);
        assert_eq!(shown[2], [100, 50, 25, 255, 0, 0, 0, 0]);
        // A second dialog dims the first with its page.
        let twice = one_per_cell(
            vec![surface(0, [200, 100, 50, 255]), surface(0, scrim), surface(0, scrim)],
            window,
        );
        assert_eq!(twice[2], [50, 25, 12, 255, 50, 25, 12, 255]);
    }

    #[test]
    fn with_one_image_per_cell_an_image_that_reaches_into_a_cell_holds_the_rest_of_it() {
        // Cells of four pixels: a word on the first two of a cell, a box on its last two.
        let word = [200, 30, 40, 255];
        let mut items = vec![surface(0, word), surface(2, [9, 9, 9, 255])];
        let window = PaintRect::new(0, 0, 8, 1);
        over_own_paint(&mut items, window, None, Some((4, 1)), &mut RasterCache::default())
            .expect("flatten");
        assert_eq!(items[1].bounds, PaintRect::new(0, 0, 4, 1));
        assert_eq!(items[1].visible, Some(items[1].bounds));
        let held = [word, word, [9, 9, 9, 255], [9, 9, 9, 255]].concat();
        assert_eq!(items[1].resource.rgba(), held);
        // Alone in its cell an image stays as it is.
        assert_eq!(items[0].bounds, PaintRect::new(0, 0, 2, 1));
    }
}
