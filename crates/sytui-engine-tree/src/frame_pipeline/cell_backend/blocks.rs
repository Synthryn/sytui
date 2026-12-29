//! A picture on cells: its block picture as quadrant glyphs, or its replacement text.

use super::{
    AnsiColorDepth, FramePipelineError, Lowering, PaintRect, Rgb, Scope, TextLayoutOptions,
    TextRun, TextRunBuffer, TextStyle, intersect, rgb_background, rgb_foreground, shade,
};
use crate::retained_render::block_picture::CELL_SAMPLES;
use crate::{DecodedImage, Image};

/// The quadrant glyph of each set of inked quarters: upper left 1, upper right 2, lower left 4,
/// lower right 8.
const QUADRANTS: [char; 16] =
    [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█'];
/// A sample less opaque than this is left out. Fainter paint blends over the colour behind the
/// picture; with no such colour it shows as authored, like other translucent paint on cells.
const FAINT: u8 = 16;
/// One sample: its colour and opacity.
type Shade = (Rgb, u8);

/// One cell of a block picture: the glyph, its colour and the colour around it.
#[derive(Clone, Copy)]
struct Block {
    glyph: char,
    ink: Option<Shade>,
    ground: Option<Shade>,
}

fn luma((red, green, blue): Rgb) -> u32 {
    (u32::from(red) * 299 + u32::from(green) * 587 + u32::from(blue) * 114) / 1000
}

fn mean(samples: &[Option<Shade>; 4], mask: usize) -> Shade {
    let (mut sum, mut count) = ([0_u32; 4], 0_u32);
    for (index, sample) in samples.iter().enumerate() {
        if let Some(((red, green, blue), alpha)) = sample.filter(|_| mask & (1 << index) != 0) {
            for (total, channel) in sum.iter_mut().zip([red, green, blue, alpha]) {
                *total += u32::from(channel);
            }
            count += 1;
        }
    }
    let channel = |total: u32| u8::try_from((total + count / 2) / count.max(1)).unwrap_or(u8::MAX);
    ((channel(sum[0]), channel(sum[1]), channel(sum[2])), channel(sum[3]))
}

/// The cell that shows `samples` best with two colours: a partly transparent cell inks its solid
/// quarters, a solid one splits its quarters at their mean brightness.
fn block(samples: &[Option<Shade>; 4]) -> Option<Block> {
    let solid = samples
        .iter()
        .enumerate()
        .fold(0, |mask, (index, sample)| mask | usize::from(sample.is_some()) << index);
    if solid == 0 {
        return None;
    }
    if solid != 0b1111 {
        return Some(Block {
            glyph: QUADRANTS[solid],
            ink: Some(mean(samples, solid)),
            ground: None,
        });
    }
    let total: u32 = samples.iter().flatten().map(|(color, _)| luma(*color)).sum();
    let bright = samples.iter().enumerate().fold(0, |mask, (index, sample)| {
        mask | usize::from(sample.is_some_and(|(color, _)| luma(color) * 4 > total)) << index
    });
    if bright == 0 {
        return Some(Block { glyph: ' ', ink: None, ground: Some(mean(samples, solid)) });
    }
    Some(Block {
        glyph: QUADRANTS[bright],
        ink: Some(mean(samples, bright)),
        ground: Some(mean(samples, solid ^ bright)),
    })
}

fn samples(picture: &DecodedImage, column: u32, row: u32) -> [Option<Shade>; 4] {
    std::array::from_fn(|quarter| {
        let quarter = u32::try_from(quarter).unwrap_or(0);
        let x = column * CELL_SAMPLES + quarter % CELL_SAMPLES;
        let y = row * CELL_SAMPLES + quarter / CELL_SAMPLES;
        let at = (y as usize * picture.width as usize + x as usize) * 4;
        match picture.rgba.get(at..at + 4) {
            Some(&[red, green, blue, alpha]) if alpha >= FAINT => Some(((red, green, blue), alpha)),
            _ => None,
        }
    })
}

impl Lowering<'_> {
    pub(super) fn picture(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        image: &Image,
    ) -> Result<(), FramePipelineError> {
        if self.raster_orders.contains(&order) {
            return Ok(());
        }
        // While graphics are being proved the box stays blank, so the blocks do not flash.
        if self.sidecar.graphics_pending {
            return Ok(());
        }
        // Colours carry a block picture: without them the replacement text says more.
        let drawn = image.decoded.as_deref().filter(|picture| {
            self.depth != AnsiColorDepth::Monochrome
                && picture.width == image.bounds.width.saturating_mul(CELL_SAMPLES)
                && picture.height == image.bounds.height.saturating_mul(CELL_SAMPLES)
        });
        match (drawn, &image.alt) {
            (Some(picture), _) => self.blocks(order, z_index, scope, image.bounds, picture),
            (None, Some(alt)) => {
                self.summary(order, z_index, scope, image.bounds, alt, TextStyle::default())
            }
            // The author's own fallback subtree draws in this box.
            (None, None) => Ok(()),
        }
    }

    /// Paint the visible cells of a block picture, one text surface for each unbroken run.
    fn blocks(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        bounds: PaintRect,
        picture: &DecodedImage,
    ) -> Result<(), FramePipelineError> {
        let Some(visible) = intersect(scope.clip, bounds) else { return Ok(()) };
        let offset =
            |from: i32, origin: i32| u32::try_from(from.saturating_sub(origin)).unwrap_or(0);
        let (left, top) = (offset(visible.x, bounds.x), offset(visible.y, bounds.y));
        for row in top..top + visible.height {
            let y = bounds.y.saturating_add_unsigned(row);
            let mut start = left;
            let mut runs: Vec<(String, TextStyle)> = Vec::new();
            for column in left..=left + visible.width {
                let cell = (column < left + visible.width)
                    .then(|| block(&samples(picture, column, row)))
                    .flatten();
                let Some(cell) = cell else {
                    let x = bounds.x.saturating_add_unsigned(start);
                    self.block_run(order, z_index, scope, (x, y, column - start), &runs)?;
                    runs.clear();
                    start = column + 1;
                    continue;
                };
                let x = bounds.x.saturating_add_unsigned(column);
                let (glyph, style) = self.block_style(scope, PaintRect::new(x, y, 1, 1), cell);
                match runs.last_mut() {
                    Some((text, last)) if *last == style => text.push(glyph),
                    _ => runs.push((String::from(glyph), style)),
                }
            }
        }
        Ok(())
    }

    /// The glyph and packed colours of one block, faded by its samples and the groups around it.
    fn block_style(&mut self, scope: &Scope, cell: PaintRect, block: Block) -> (char, TextStyle) {
        let behind = self.under(cell);
        let shown = |shade_of: Option<Shade>| {
            shade_of.and_then(|(color, alpha)| {
                shade(scope, behind, color, alpha).map(|shaded| shaded.visible)
            })
        };
        let (ink, ground) = (shown(block.ink), shown(block.ground));
        let ink = ink.map(|color| rgb_foreground(color, self.depth));
        if let Some(color) = ground {
            self.backdrop.paint(cell, color);
        }
        let ground = ground.map(|color| rgb_background(color, self.depth));
        match (ink, ground) {
            (Some(ink), Some(ground)) => (block.glyph, TextStyle::new(ink.id() | ground.id())),
            (Some(style), None) => (block.glyph, style),
            (None, Some(style)) => (' ', style),
            (None, None) => (' ', TextStyle::default()),
        }
    }

    fn block_run(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        (x, y, width): (i32, i32, u32),
        runs: &[(String, TextStyle)],
    ) -> Result<(), FramePipelineError> {
        if runs.is_empty() {
            return Ok(());
        }
        let runs = runs
            .iter()
            .map(|(text, style)| {
                TextRun::new(text.as_str(), *style).map(|run| run.with_selectable(false))
            })
            .collect::<Result<Vec<_>, _>>()?;
        let frame = TextRunBuffer::new(&runs, self.profile)?
            .layout(usize::try_from(width).unwrap_or(usize::MAX), TextLayoutOptions::default())?;
        // The colours are composited already: the surface must not fade with its group again.
        let settled = Scope { alpha: u8::MAX, base: None, ..*scope };
        self.push_text(order, z_index, &settled, PaintRect::new(x, y, width, 1), frame);
        Ok(())
    }
}
