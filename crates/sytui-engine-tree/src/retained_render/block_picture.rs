//! The block picture a terminal without graphics draws for a picture or a canvas: the same box,
//! resampled to two samples across and two down each cell, which the cell backend turns into
//! quadrant glyphs.

use std::sync::Arc;

use sytui_engine_frame::RasterCanvas;

use super::image_producer::ImageCache;
use crate::{DecodedImage, GraphicsResourceContentHash, PaintNode, PaintRect, Path};

/// Samples across and down one cell.
pub(crate) const CELL_SAMPLES: u32 = 2;
/// The logical pixels of one cell, the units canvases and picture sizes are authored in.
pub(super) const CELL_WIDTH: u32 = 8;
pub(super) const CELL_HEIGHT: u32 = 16;
const SAMPLE_WIDTH: u32 = CELL_WIDTH / CELL_SAMPLES;
const SAMPLE_HEIGHT: u32 = CELL_HEIGHT / CELL_SAMPLES;
/// The largest box drawn as blocks; a larger one shows its text.
const MAX_CELLS: u32 = 65_536;
/// Source pixels read along one side of a sample: a photograph is averaged, not read whole.
const TAPS: u32 = 8;
/// The share of a sample, out of 255, that paint must cover to count as inked, however
/// translucent the paint is. A line one logical pixel wide is widened to a sample first, so it
/// passes wherever it falls.
const INK: u32 = 48;
/// The least stroke width that is visible at this resolution, in 24.8 logical pixels.
const MIN_STROKE: i32 = 4 * 256;

fn fits(cells: PaintRect) -> bool {
    cells.width != 0
        && cells.height != 0
        && cells.width.checked_mul(cells.height).is_some_and(|count| count <= MAX_CELLS)
}

/// The box of `cells` in logical pixels, at the origin.
pub(super) fn logical_box(cells: PaintRect) -> PaintRect {
    PaintRect::new(
        0,
        0,
        cells.width.saturating_mul(CELL_WIDTH),
        cells.height.saturating_mul(CELL_HEIGHT),
    )
}

/// The `source` pixels of `picture`, placed at `destination` inside [`logical_box`], as the block
/// picture of `cells`.
pub(super) fn of_picture(
    cache: &ImageCache,
    picture: &DecodedImage,
    (destination, source): (PaintRect, PaintRect),
    cells: PaintRect,
    pixelated: bool,
) -> Option<Arc<DecodedImage>> {
    if !fits(cells) {
        return None;
    }
    let mut key = picture.content_hash.as_bytes().to_vec();
    for rect in [destination, source, PaintRect::new(0, 0, cells.width, cells.height)] {
        for value in [rect.x, rect.y] {
            key.extend(value.to_le_bytes());
        }
        key.extend(rect.width.to_le_bytes());
        key.extend(rect.height.to_le_bytes());
    }
    key.push(u8::from(pixelated));
    cache.blocks(GraphicsResourceContentHash::from_bytes(&key), |content_hash| {
        let (width, height) = (cells.width * CELL_SAMPLES, cells.height * CELL_SAMPLES);
        let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
        for row in 0..height {
            for column in 0..width {
                rgba.extend(sample(picture, destination, source, (column, row), pixelated));
            }
        }
        Some(DecodedImage { width, height, rgba, content_hash })
    })
}

/// The overlap of `start..start + length` with a sample, as `(start, end)` in logical pixels.
fn overlap(sample: u32, size: u32, start: i32, length: u32) -> Option<(u32, u32)> {
    let start = u32::try_from(start).unwrap_or(0);
    let from = (sample * size).max(start);
    let to = ((sample + 1) * size).min(start.saturating_add(length));
    (from < to).then_some((from, to))
}

/// The source pixels `from..to` logical pixels of the destination show.
fn source_span(
    (from, to): (u32, u32),
    (at, length): (i32, u32),
    (origin, size, limit): (i32, u32, u32),
) -> (u32, u32) {
    let at = u64::from(u32::try_from(at).unwrap_or(0));
    let origin = u32::try_from(origin).unwrap_or(0);
    let map = |edge: u32| {
        let inside = u64::from(edge).saturating_sub(at) * u64::from(size);
        origin.saturating_add(u32::try_from(inside / u64::from(length.max(1))).unwrap_or(size))
    };
    let first = map(from).min(limit.saturating_sub(1));
    (first, map(to).clamp(first + 1, limit.max(1)))
}

/// One straight-alpha sample: the mean of the source under it, faded where it only partly covers
/// the picture.
fn sample(
    picture: &DecodedImage,
    destination: PaintRect,
    source: PaintRect,
    (column, row): (u32, u32),
    pixelated: bool,
) -> [u8; 4] {
    let (Some(across), Some(down)) = (
        overlap(column, SAMPLE_WIDTH, destination.x, destination.width),
        overlap(row, SAMPLE_HEIGHT, destination.y, destination.height),
    ) else {
        return [0; 4];
    };
    let columns = source_span(
        across,
        (destination.x, destination.width),
        (source.x, source.width, picture.width),
    );
    let rows = source_span(
        down,
        (destination.y, destination.height),
        (source.y, source.height, picture.height),
    );
    // Nearest-neighbour scaling reads the one pixel under the middle of the sample.
    let taps = |(from, to): (u32, u32)| {
        let count = if pixelated { 1 } else { (to - from).min(TAPS) };
        (0..count).map(move |tap| from + (2 * tap + 1) * (to - from) / (2 * count))
    };
    let (mut color, mut alpha, mut count) = ([0_u64; 3], 0_u64, 0_u64);
    for y in taps(rows) {
        for x in taps(columns) {
            let at = (y as usize * picture.width as usize + x as usize) * 4;
            let Some(pixel) = picture.rgba.get(at..at + 4) else { continue };
            let weight = u64::from(pixel[3]);
            for (sum, channel) in color.iter_mut().zip(pixel) {
                *sum += u64::from(*channel) * weight;
            }
            alpha += weight;
            count += 1;
        }
    }
    if alpha == 0 {
        return [0; 4];
    }
    let covered = u64::from((across.1 - across.0) * (down.1 - down.0));
    let channel = |sum: u64| u8::try_from((sum + alpha / 2) / alpha).unwrap_or(u8::MAX);
    let mean = alpha * covered / (count * u64::from(SAMPLE_WIDTH * SAMPLE_HEIGHT));
    [channel(color[0]), channel(color[1]), channel(color[2]), u8::try_from(mean).unwrap_or(u8::MAX)]
}

/// The block picture of canvas `paths`, authored in logical pixels from the corner of `cells`.
/// `None` when nothing shows, so the text stands in.
pub(super) fn of_paths(
    cache: &ImageCache,
    source: &[u8],
    paths: &[Path],
    cells: PaintRect,
) -> Option<Arc<DecodedImage>> {
    if !fits(cells) || paths.iter().all(|path| path.commands.is_empty()) {
        return None;
    }
    let mut key = GraphicsResourceContentHash::from_bytes(source).as_bytes().to_vec();
    key.extend(cells.width.to_le_bytes());
    key.extend(cells.height.to_le_bytes());
    cache.blocks(GraphicsResourceContentHash::from_bytes(&key), |content_hash| {
        let bounds = logical_box(cells);
        let mut canvas = RasterCanvas::new(bounds).ok()?;
        for path in paths {
            let mut path = path.clone();
            path.bounds = bounds;
            if let Some(stroke) = &mut path.stroke
                && stroke.width > 0
            {
                stroke.width = stroke.width.max(MIN_STROKE);
            }
            canvas.draw(&PaintNode::Path(path), None).ok()?;
        }
        let surface = canvas.into_surface().ok()??;
        let (width, height) = (cells.width * CELL_SAMPLES, cells.height * CELL_SAMPLES);
        let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
        for row in 0..height {
            for column in 0..width {
                rgba.extend(ink(surface.data(), bounds.width, (column, row)));
            }
        }
        Some(DecodedImage { width, height, rgba, content_hash })
    })
}

/// One sample of a drawing: the colour and mean opacity of its inked pixels where enough of it
/// is inked, else nothing.
fn ink(pixels: &[u8], width: u32, (column, row): (u32, u32)) -> [u8; 4] {
    let (mut color, mut alpha) = ([0_u32; 3], 0_u32);
    let (mut inked, mut peak) = (0_u32, 0_u32);
    for y in row * SAMPLE_HEIGHT..(row + 1) * SAMPLE_HEIGHT {
        let start = (y as usize * width as usize + (column * SAMPLE_WIDTH) as usize) * 4;
        let Some(line) = pixels.get(start..start + SAMPLE_WIDTH as usize * 4) else { continue };
        for pixel in line.as_chunks::<4>().0.iter().filter(|pixel| pixel[3] != 0) {
            inked += 1;
            peak = peak.max(u32::from(pixel[3]));
            for (sum, channel) in color.iter_mut().zip(pixel) {
                *sum += u32::from(*channel) * u32::from(pixel[3]);
            }
            alpha += u32::from(pixel[3]);
        }
    }
    if alpha == 0 || alpha * 255 < INK * SAMPLE_WIDTH * SAMPLE_HEIGHT * peak {
        return [0; 4];
    }
    let channel = |sum: u32| u8::try_from((sum + alpha / 2) / alpha).unwrap_or(u8::MAX);
    let mean = u8::try_from((alpha + inked / 2) / inked).unwrap_or(u8::MAX);
    [channel(color[0]), channel(color[1]), channel(color[2]), mean]
}
