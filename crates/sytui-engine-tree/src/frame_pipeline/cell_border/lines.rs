//! The drawn lines of cell borders: their glyph arms, where rings meet, and the junctions
//! borders form where they touch.

use std::collections::BTreeMap;

use super::{FramePipelineError, offset};
use crate::{
    EngineError, LayoutRect, PaintSurface, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle,
    UnicodeProfile, VisualLayer,
};

/// The line glyph each cell holds from the rings drawn so far, so a later ring joins it.
pub(in super::super) type Joins = BTreeMap<(i32, i32), char>;

/// One drawn side of a border: a run of line glyphs across or down from `edge`'s origin.
pub(in super::super) struct Line {
    pub(super) glyphs: Vec<char>,
    pub(super) across: bool,
    pub(super) edge: LayoutRect,
    /// The box the side belongs to.
    pub(super) bounds: LayoutRect,
    pub(super) clip: LayoutRect,
    pub(super) style: TextStyle,
    pub(super) order: u64,
    pub(super) layer: VisualLayer,
    pub(super) z_index: i32,
}

impl Line {
    /// The cell of each glyph.
    fn cells(&self) -> impl Iterator<Item = Option<(i32, i32)>> + '_ {
        (0..self.glyphs.len()).map(|step| {
            let step = u32::try_from(step).unwrap_or(u32::MAX);
            if self.across {
                offset(self.edge.x, step).ok().map(|x| (x, self.edge.y))
            } else {
                offset(self.edge.y, step).ok().map(|y| (self.edge.x, y))
            }
        })
    }

    pub(in super::super) fn surface(
        &self,
        profile: UnicodeProfile,
    ) -> Result<PaintSurface, FramePipelineError> {
        let mut text = String::with_capacity(self.glyphs.len() * 4);
        for (step, glyph) in self.glyphs.iter().enumerate() {
            if !self.across && step > 0 {
                text.push('\n');
            }
            text.push(*glyph);
        }
        // A drawn line is not the app's text: a drag neither marks nor copies it.
        let run = TextRun::new(text, self.style)?.with_selectable(false);
        let width = usize::try_from(self.edge.width).map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "cell border width cannot be represented by the frame pipeline",
            ))
        })?;
        let frame =
            TextRunBuffer::new(&[run], profile)?.layout(width, TextLayoutOptions::default())?;
        Ok(PaintSurface::new(frame, self.layer, self.order)
            .with_z_index(self.z_index)
            .with_origin(self.edge.x, self.edge.y)
            .with_clip(self.clip.into()))
    }
}

/// Arms of a line glyph as bits (up 1, right 2, down 4, left 8), and whether it is heavy.
const fn arms(glyph: char) -> Option<(u8, bool)> {
    Some(match glyph {
        '─' | '┄' | '┈' => (10, false),
        '│' | '┆' | '┊' => (5, false),
        '╭' | '┌' => (6, false),
        '╮' | '┐' => (12, false),
        '╰' | '└' => (3, false),
        '╯' | '┘' => (9, false),
        '├' => (7, false),
        '┤' => (13, false),
        '┬' => (14, false),
        '┴' => (11, false),
        '┼' => (15, false),
        '━' => (10, true),
        '┃' => (5, true),
        '┏' => (6, true),
        '┓' => (12, true),
        '┗' => (3, true),
        '┛' => (9, true),
        '┣' => (7, true),
        '┫' => (13, true),
        '┳' => (14, true),
        '┻' => (11, true),
        '╋' => (15, true),
        _ => return None,
    })
}

/// The tee or cross of `mask`, for the masks that have more than two arms.
const fn junction(mask: u8, heavy: bool) -> Option<char> {
    Some(match (mask, heavy) {
        (7, false) => '├',
        (13, false) => '┤',
        (14, false) => '┬',
        (11, false) => '┴',
        (15, false) => '┼',
        (7, true) => '┣',
        (13, true) => '┫',
        (14, true) => '┳',
        (11, true) => '┻',
        (15, true) => '╋',
        _ => return None,
    })
}

/// The glyph a ring draws where `held` is already drawn: both glyphs' arms as one
/// junction. ASCII has no junctions: any vertical arm reads `|`, else `-`. Glyphs of other
/// styles (double) are not joined; the later one stays.
pub(super) fn joined(held: char, glyph: char, ascii: bool) -> char {
    if held == glyph {
        return glyph;
    }
    if ascii {
        let vertical = |c| match c {
            '-' => Some(false),
            '|' | '.' | '\'' | '!' | ':' => Some(true),
            _ => None,
        };
        return match (vertical(held), vertical(glyph)) {
            (Some(a), Some(b)) => {
                if a || b {
                    '|'
                } else {
                    '-'
                }
            }
            _ => glyph,
        };
    }
    let (Some((a, held_heavy)), Some((b, heavy))) = (arms(held), arms(glyph)) else {
        return glyph;
    };
    let mask = a | b;
    let heavy = held_heavy || heavy;
    junction(mask, heavy).unwrap_or(match (mask, heavy) {
        (10, false) => '─',
        (5, false) => '│',
        (6, false) => '╭',
        (12, false) => '╮',
        (3, false) => '╰',
        (9, false) => '╯',
        (10, true) => '━',
        (5, true) => '┃',
        (6, true) => '┏',
        (12, true) => '┓',
        (3, true) => '┗',
        _ => '┛',
    })
}

/// Whether one box only partly covers the other, so the lines of the two merely run past each
/// other: a dialog over a rule of the page is not joined to it.
fn partly_covers(a: LayoutRect, b: LayoutRect) -> bool {
    let span =
        |origin: i32, length: u32| (i64::from(origin), i64::from(origin) + i64::from(length));
    let (ax, ay) = (span(a.x, a.width), span(a.y, a.height));
    let (bx, by) = (span(b.x, b.width), span(b.y, b.height));
    let overlap = |a: (i64, i64), b: (i64, i64)| a.0 < b.1 && b.0 < a.1;
    let within = |inner: (i64, i64), outer: (i64, i64)| inner.0 >= outer.0 && inner.1 <= outer.1;
    overlap(ax, bx)
        && overlap(ay, by)
        && !(within(ax, bx) && within(ay, by))
        && !(within(bx, ax) && within(by, ay))
}

/// Give each line cell an arm towards a neighbouring cell of the same colour whose line points
/// at it, so a rule meets the frame around it in a tee.
pub(in super::super) fn join_touching(lines: &mut [Line]) {
    // One box never needs a junction of its own.
    if lines.windows(2).all(|pair| pair[0].bounds == pair[1].bounds) {
        return;
    }
    let mut held = BTreeMap::new();
    for line in lines.iter() {
        let clip = line.clip;
        for (cell, glyph) in line.cells().zip(&line.glyphs) {
            let Some((x, y)) = cell else { continue };
            if i64::from(y) >= i64::from(clip.y)
                && i64::from(y) < i64::from(clip.y) + i64::from(clip.height)
                && i64::from(x) >= i64::from(clip.x)
                && i64::from(x) < i64::from(clip.x) + i64::from(clip.width)
            {
                held.insert((x, y), (*glyph, line.style, line.bounds));
            }
        }
    }
    for line in lines {
        let changed: Vec<(usize, char)> = line
            .cells()
            .zip(&line.glyphs)
            .enumerate()
            .filter_map(|(step, (cell, glyph))| {
                let (x, y) = cell?;
                held.get(&(x, y))?;
                let (own, heavy) = arms(*glyph)?;
                // Each side: the step to the neighbour, my arm and the arm pointing back.
                let mask = [(0, -1, 1, 4), (1, 0, 2, 8), (0, 1, 4, 1), (-1, 0, 8, 2)]
                    .into_iter()
                    .fold(own, |mask, (dx, dy, mine, theirs)| {
                        let neighbour =
                            x.checked_add(dx).zip(y.checked_add(dy)).and_then(|at| held.get(&at));
                        match neighbour {
                            Some((other, style, bounds))
                                if *style == line.style
                                    && arms(*other).is_some_and(|(a, _)| a & theirs != 0)
                                    && !partly_covers(*bounds, line.bounds) =>
                            {
                                mask | mine
                            }
                            _ => mask,
                        }
                    });
                (mask != own).then(|| junction(mask, heavy)).flatten().map(|glyph| (step, glyph))
            })
            .collect();
        for (step, glyph) in changed {
            line.glyphs[step] = glyph;
        }
    }
}
