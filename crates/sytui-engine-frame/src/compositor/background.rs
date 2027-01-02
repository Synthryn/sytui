//! What a composed screen shows behind its text: the fills of boxes, and of the veils over them.

use super::{CompositeClip, PaintSurface, Veil, span_fits_screen, translated_coordinate};
use crate::{LayoutRect, ScreenBuffer, ScreenBufferError, TextStyle};

/// Up to this many screens of backgrounds are painted one over another. Beyond that it takes
/// less to find out first which of them show.
pub(super) const PAINTED_OVER: usize = 8;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct SurfaceBackground {
    pub(super) bounds: LayoutRect,
    pub(super) clip: Option<CompositeClip>,
    pub(super) style: TextStyle,
}

/// Give the cells under a background veil that still have no background the veil's own color:
/// the fill shows over the terminal default, and the page glyphs painted before it stay.
pub(super) fn fill_missing_background(
    screen: &mut ScreenBuffer,
    veil: Veil,
    above: &[Veil],
) -> Result<(), ScreenBufferError> {
    let (red, green, blue) = veil.color;
    let fill = veil.defaults.background.map_or_else(
        || crate::render::compact_rgb_style(red, green, blue, true, veil.depth),
        |(red, green, blue)| {
            let under = crate::render::compact_rgb_style(
                red,
                green,
                blue,
                true,
                crate::AnsiColorDepth::TrueColor,
            );
            crate::render::veil_filled_style(under, veil.color, veil.alpha, veil.depth, None)
        },
    );
    for row in 0..screen.rows() {
        for column in 0..screen.columns() {
            if !veil.covers(row, column) {
                continue;
            }
            let style = above
                .iter()
                .filter(|above| above.background && above.covers(row, column))
                .fold(fill, |style, above| {
                    crate::render::veil_filled_style(
                        style,
                        above.color,
                        above.alpha,
                        above.depth,
                        None,
                    )
                });
            screen.fill_missing_background_at(row, column, style)?;
        }
    }
    Ok(())
}

/// Whether `surface` shows its background in a cell of its bounds.
fn shows_background(
    surface: &PaintSurface,
    background: SurfaceBackground,
    (row, column): (usize, usize),
) -> bool {
    if let Some(clip) = background.clip {
        clip.contains_span(row, column, 1)
    } else if let Some(mask) = surface.mask() {
        mask.contains_at(
            i32::try_from(column).unwrap_or(i32::MAX),
            i32::try_from(row).unwrap_or(i32::MAX),
        )
    } else if let Some(visibility) = surface.visibility() {
        visibility.contains_cell_at(row, column, 1, (0, 0))
    } else {
        surface.clip().is_none_or(|clip| clip.contains_span(row, column, 1))
    }
}

pub(super) fn paint_background(
    screen: &mut ScreenBuffer,
    surface: &PaintSurface,
    background: SurfaceBackground,
    veils: &[Veil],
) -> Result<(), ScreenBufferError> {
    let Some(bounds) =
        clipped_background_bounds(screen.columns(), screen.rows(), surface, background)
    else {
        return Ok(());
    };
    for row in bounds.top..bounds.bottom {
        for column in bounds.left..bounds.right {
            if shows_background(surface, background, (row, column)) {
                let style = veiled(background.style, veils, (row, column));
                screen.write_empty_style_at(row, column, style, surface.paint_order())?;
            }
        }
    }
    Ok(())
}

/// A background's style under the veils that lie over it in one cell.
fn veiled(style: TextStyle, veils: &[Veil], (row, column): (usize, usize)) -> TextStyle {
    veils.iter().filter(|veil| veil.background && veil.covers(row, column)).fold(
        style,
        |style, veil| {
            crate::render::veil_filled_style(style, veil.color, veil.alpha, veil.depth, None)
        },
    )
}

/// Cells of one row in which a background shows.
struct Run {
    /// Where the surface stands in the paint order.
    position: usize,
    row: usize,
    left: usize,
    right: usize,
}

/// The cells each background of a crowded screen shows in.
///
/// A background replaces all there is in its cells, so one that lies under another shows only
/// where text between the two takes its colour. Going from the top down, a cell is done at its
/// first background, until text lies under that one. One that does not show is still painted over
/// text, because the screen keeps which box covered it. So a screen gets at most one background for
/// each of its cells and two for each cell of text.
pub(super) struct SeenBackgrounds {
    /// From the top of the paint order down.
    runs: Vec<Run>,
    /// The cells with text that no background has covered yet.
    texts: CellSet,
}

impl SeenBackgrounds {
    /// `None` when the backgrounds are few enough to paint them all.
    pub(super) fn of_crowded(
        (columns, rows): (usize, usize),
        surfaces: &[PaintSurface],
        order: &[usize],
        painted_over: usize,
    ) -> Option<Self> {
        let most = columns.saturating_mul(rows).saturating_mul(painted_over);
        let mut cells = 0_usize;
        let is_crowded = surfaces.iter().any(|surface| {
            let bounds = surface.background.and_then(|background| {
                clipped_background_bounds(columns, rows, surface, background)
            });
            if let Some(bounds) = bounds {
                let (width, height) = (bounds.right - bounds.left, bounds.bottom - bounds.top);
                cells = cells.saturating_add(width.saturating_mul(height));
            }
            cells > most
        });
        is_crowded.then(|| Self::of((columns, rows), surfaces, order))
    }

    fn of((columns, rows): (usize, usize), surfaces: &[PaintSurface], order: &[usize]) -> Self {
        let mut runs = Vec::new();
        let mut done = CellSet::new(columns, rows);
        for (position, index) in order.iter().enumerate().rev() {
            let surface = &surfaces[*index];
            if surface.veil.is_some() {
                continue;
            }
            if !surface.is_empty() {
                // Text takes the colour of the background under it.
                done.set_text(surface, false);
            }
            let Some(background) = surface.background else { continue };
            let Some(bounds) = clipped_background_bounds(columns, rows, surface, background) else {
                continue;
            };
            for row in bounds.top..bounds.bottom {
                let mut next = bounds.left;
                while let Some(left) = done.first(row, next, bounds.right, false) {
                    let mut right = left;
                    while right < bounds.right
                        && !done.contains(row, right)
                        && shows_background(surface, background, (row, right))
                    {
                        done.insert(row, right);
                        right += 1;
                    }
                    if right > left {
                        runs.push(Run { position, row, left, right });
                    }
                    next = right + 1;
                }
            }
        }
        Self { runs, texts: CellSet::new(columns, rows) }
    }

    /// Notes the text of `surface`, which is painted now.
    pub(super) fn note_text(&mut self, surface: &PaintSurface) {
        self.texts.set_text(surface, true);
    }

    /// Paint what shows of the background of `surface`, the one at `position`, and what covers
    /// text. Surfaces come in paint order.
    pub(super) fn paint(
        &mut self,
        screen: &mut ScreenBuffer,
        (position, surface): (usize, &PaintSurface),
        background: SurfaceBackground,
        veils: &[Veil],
    ) -> Result<(), ScreenBufferError> {
        let paint_order = surface.paint_order();
        let first = self.runs.iter().rposition(|run| run.position != position);
        for run in self.runs.drain(first.map_or(0, |above| above + 1)..) {
            for column in run.left..run.right {
                let style = veiled(background.style, veils, (run.row, column));
                screen.write_empty_style_at(run.row, column, style, paint_order)?;
                self.texts.remove(run.row, column);
            }
        }
        let Some(bounds) =
            clipped_background_bounds(screen.columns(), screen.rows(), surface, background)
        else {
            return Ok(());
        };
        for row in bounds.top..bounds.bottom {
            let mut next = bounds.left;
            while let Some(column) = self.texts.first(row, next, bounds.right, true) {
                if shows_background(surface, background, (row, column)) {
                    screen.write_empty_style_at(row, column, background.style, paint_order)?;
                    self.texts.remove(row, column);
                }
                next = column + 1;
            }
        }
        Ok(())
    }
}

/// Some of the cells of a screen, one bit each.
struct CellSet {
    columns: usize,
    rows: usize,
    /// Words of one row.
    stride: usize,
    bits: Vec<u64>,
}

impl CellSet {
    fn new(columns: usize, rows: usize) -> Self {
        let stride = columns.div_ceil(64);
        Self { columns, rows, stride, bits: vec![0; stride * rows] }
    }

    fn contains(&self, row: usize, column: usize) -> bool {
        self.bits[row * self.stride + column / 64] & (1 << (column % 64)) != 0
    }

    fn insert(&mut self, row: usize, column: usize) {
        self.bits[row * self.stride + column / 64] |= 1 << (column % 64);
    }

    fn remove(&mut self, row: usize, column: usize) {
        self.bits[row * self.stride + column / 64] &= !(1 << (column % 64));
    }

    /// The first cell from `column` up to `end` that is in the set, or is not (`held`).
    fn first(&self, row: usize, mut column: usize, end: usize, held: bool) -> Option<usize> {
        while column < end {
            let word = self.bits[row * self.stride + column / 64];
            let wanted = if held { word } else { !word } >> (column % 64);
            if wanted != 0 {
                let found = column + wanted.trailing_zeros() as usize;
                return (found < end).then_some(found);
            }
            column = (column / 64 + 1) * 64;
        }
        None
    }

    /// Puts the cells of a surface's text in the set, or takes them out (`held`).
    fn set_text(&mut self, surface: &PaintSurface, held: bool) {
        let (x, y) = surface.origin();
        for span in surface.frame().spans() {
            let Some(row) = translated_coordinate(span.row(), y) else { continue };
            let Some(column) = translated_coordinate(span.column(), x) else { continue };
            if !span_fits_screen(row, column, span.width(), self.rows, self.columns) {
                continue;
            }
            for column in column..column + span.width() {
                if held {
                    self.insert(row, column);
                } else {
                    self.remove(row, column);
                }
            }
        }
    }
}

#[derive(Clone, Copy)]
struct BackgroundBounds {
    left: usize,
    top: usize,
    right: usize,
    bottom: usize,
}

fn clipped_background_bounds(
    columns: usize,
    rows: usize,
    surface: &PaintSurface,
    background: SurfaceBackground,
) -> Option<BackgroundBounds> {
    let viewport = LayoutRect {
        x: 0,
        y: 0,
        width: u32::try_from(columns).ok()?,
        height: u32::try_from(rows).ok()?,
    };
    let mut bounds = crate::intersect_layout_rects(background.bounds, viewport)?;
    let clip = background.clip.or_else(|| {
        surface
            .mask()
            .map(|mask| {
                CompositeClip::new(
                    mask.bounds().x,
                    mask.bounds().y,
                    mask.bounds().width,
                    mask.bounds().height,
                )
            })
            .or_else(|| {
                surface
                    .visibility()
                    .and_then(|visibility| visibility.visible_bounds().map(CompositeClip::from))
            })
            .or_else(|| surface.clip())
    });
    if let Some(clip) = clip {
        bounds = crate::intersect_layout_rects(
            bounds,
            LayoutRect { x: clip.x, y: clip.y, width: clip.width, height: clip.height },
        )?;
    }
    let left = usize::try_from(bounds.x).ok()?;
    let top = usize::try_from(bounds.y).ok()?;
    Some(BackgroundBounds {
        left,
        top,
        right: left.checked_add(usize::try_from(bounds.width).ok()?)?,
        bottom: top.checked_add(usize::try_from(bounds.height).ok()?)?,
    })
}

#[cfg(test)]
mod tests {
    use sytui_engine_text::{TextLayoutOptions, TextRun, TextRunBuffer};

    use super::super::{CompositeFrame, compose_over};
    use super::*;
    use crate::render::compact_rgb_style;
    use crate::{AnsiColorDepth, DefaultColors, VisualLayer, default_unicode_profile};

    /// Wider than one word of [`CellSet`].
    const COLUMNS: usize = 70;
    const ROWS: usize = 4;

    fn fill(shade: u8) -> TextStyle {
        compact_rgb_style(shade, 10, 10, true, AnsiColorDepth::TrueColor)
    }

    fn text(value: &str, style: TextStyle, order: u64) -> PaintSurface {
        let run = TextRun::new(value, style)
            .expect("run")
            .with_selectable(true)
            .with_source_owner(order + 1);
        let frame = TextRunBuffer::new(&[run], default_unicode_profile())
            .expect("text buffer")
            .layout(COLUMNS, TextLayoutOptions::default())
            .expect("text frame");
        PaintSurface::new(frame, VisualLayer::Content, order)
    }

    /// A box without text.
    fn panel(bounds: LayoutRect, style: TextStyle, order: u64) -> PaintSurface {
        text("", TextStyle::default(), order).with_origin(0, 0).with_background(bounds, style)
    }

    /// Numbers that look random and are the same in each run.
    struct Dice(u64);

    impl Dice {
        fn below(&mut self, most: u32) -> u32 {
            self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888);
            u32::try_from((self.0 >> 33) % u64::from(most)).expect("small")
        }

        fn rect(&mut self) -> LayoutRect {
            LayoutRect {
                x: i32::try_from(self.below(72)).expect("small") - 4,
                y: i32::try_from(self.below(5)).expect("small") - 1,
                width: 1 + self.below(70),
                height: 1 + self.below(4),
            }
        }

        fn surface(&mut self, order: u64) -> PaintSurface {
            let bounds = self.rect();
            let shade = u8::try_from(self.below(250)).expect("small");
            let surface = match self.below(8) {
                0 => {
                    let veil = Veil {
                        bounds,
                        color: (shade, 90, 90),
                        alpha: 120,
                        depth: AnsiColorDepth::TrueColor,
                        background: self.below(2) == 0,
                        defaults: DefaultColors::default(),
                    };
                    text("", TextStyle::default(), order).with_veil(veil)
                }
                1 | 2 => {
                    let style = [TextStyle::default(), fill(shade)][self.below(2) as usize];
                    let value = ["ab 漢字 cd", "漢字漢字漢字", "one\ttwo"][self.below(3) as usize];
                    text(value, style, order).with_origin(bounds.x, bounds.y)
                }
                // A fill without a colour hides what is under it, too.
                3 => panel(bounds, TextStyle::default(), order),
                4 => {
                    let clip = self.rect();
                    let clip = CompositeClip::new(clip.x, clip.y, clip.width, clip.height);
                    panel(bounds, fill(shade), order).with_background_clip(clip)
                }
                5 => text("界 over", TextStyle::default(), order)
                    .with_origin(bounds.x, bounds.y)
                    .with_background(bounds, fill(shade)),
                _ => panel(bounds, fill(shade), order),
            };
            surface.with_z_index(i32::try_from(self.below(3)).expect("small"))
        }
    }

    fn cells(frame: &CompositeFrame) -> Vec<(Option<&str>, TextStyle, crate::CellRole)> {
        let screen = frame.screen();
        let at = |index| {
            let (row, column) = (index / COLUMNS, index % COLUMNS);
            let cell = screen.cell(row, column).expect("cell");
            (screen.text_at(row, column), cell.style(), cell.role())
        };
        (0..COLUMNS * ROWS).map(at).collect()
    }

    /// What is covered, and the paint order of what covers it.
    fn covered(frame: &CompositeFrame) -> Vec<(usize, usize, &str, u64)> {
        let glyphs = frame.screen().covered().iter();
        let mut covered: Vec<_> = glyphs
            .map(|glyph| (glyph.row(), glyph.column(), glyph.glyph().text(), glyph.paint_order()))
            .collect();
        covered.sort_unstable();
        covered
    }

    #[test]
    fn leaving_out_what_is_hidden_gives_the_same_screen() {
        for seed in 0..400 {
            let mut dice = Dice(seed);
            let surfaces: Vec<_> = (0..24).map(|order| dice.surface(order)).collect();
            let all = compose_over(COLUMNS, ROWS, &surfaces, usize::MAX).expect("all painted");
            let seen = compose_over(COLUMNS, ROWS, &surfaces, 0).expect("only what shows");
            assert_eq!(cells(&seen), cells(&all), "seed {seed}");
            assert_eq!(covered(&seen), covered(&all), "seed {seed}");
        }
    }

    #[test]
    fn a_cell_gets_one_background_however_many_lie_over_it() {
        let screen = LayoutRect { x: 0, y: 0, width: 70, height: 4 };
        let surfaces: Vec<_> = (0..64).map(|order| panel(screen, fill(9), order)).collect();
        let order: Vec<_> = (0..surfaces.len()).collect();
        let seen = SeenBackgrounds::of_crowded((COLUMNS, ROWS), &surfaces, &order, PAINTED_OVER)
            .expect("crowded");
        let painted: usize = seen.runs.iter().map(|run| run.right - run.left).sum();
        assert_eq!(painted, COLUMNS * ROWS);
        assert!(seen.runs.iter().all(|run| run.position == 63), "the uppermost one shows");
    }
}
