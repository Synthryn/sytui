//! The drawn lines of cell borders: their glyph arms, where rings meet, and the junctions
//! borders form where they touch.

use std::collections::BTreeMap;

use super::{FramePipelineError, offset};
use crate::{
    EngineError, LayoutRect, PaintSurface, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle,
    UnicodeProfile, VisualLayer, compose,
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

/// An arm a line cell would grow towards the line glyph in the neighbouring cell.
struct Arm {
    line: usize,
    step: usize,
    bit: u8,
    neighbour: (i32, i32),
    glyph: char,
}

/// Give each line cell an arm towards a neighbouring cell of the same colour whose line points
/// at it, so a rule meets the frame around it in a tee. A line hidden under what `surfaces` paint
/// there is not joined to.
pub(in super::super) fn join_touching(
    lines: &mut [Line],
    surfaces: &mut Vec<PaintSurface>,
    (columns, rows): (usize, usize),
    profile: UnicodeProfile,
) -> Result<(), FramePipelineError> {
    let arms_wanted = touching(lines);
    if arms_wanted.is_empty() {
        return Ok(());
    }
    let drawn = surfaces.len();
    for line in lines.iter() {
        surfaces.push(line.surface(profile)?);
    }
    let composed = compose(columns, rows, surfaces);
    surfaces.truncate(drawn);
    let composed = composed?;
    let visible = |arm: &&Arm| {
        let (x, y) = arm.neighbour;
        let (Ok(column), Ok(row)) = (usize::try_from(x), usize::try_from(y)) else { return false };
        composed.screen().text_at(row, column).is_some_and(|text| text.chars().eq([arm.glyph]))
    };
    let mut masks = BTreeMap::new();
    for arm in arms_wanted.iter().filter(visible) {
        *masks.entry((arm.line, arm.step)).or_insert(0) |= arm.bit;
    }
    for ((line, step), added) in masks {
        let glyph = &mut lines[line].glyphs[step];
        let Some((own, heavy)) = arms(*glyph) else { continue };
        if let Some(joined) = junction(own | added, heavy) {
            *glyph = joined;
        }
    }
    Ok(())
}

/// The arms neighbouring lines of one colour call for.
fn touching(lines: &[Line]) -> Vec<Arm> {
    let mut wanted = Vec::new();
    // One box never needs a junction of its own.
    if lines.windows(2).all(|pair| pair[0].bounds == pair[1].bounds) {
        return wanted;
    }
    let mut held = BTreeMap::new();
    for line in lines {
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
    for (index, line) in lines.iter().enumerate() {
        for (step, (cell, glyph)) in line.cells().zip(&line.glyphs).enumerate() {
            let Some((x, y)) = cell else { continue };
            if !held.contains_key(&(x, y)) {
                continue;
            }
            let Some((own, _)) = arms(*glyph) else { continue };
            // Each side: the step to the neighbour, my arm and the arm pointing back.
            for (dx, dy, mine, theirs) in [(0, -1, 1, 4), (1, 0, 2, 8), (0, 1, 4, 1), (-1, 0, 8, 2)]
            {
                let Some(at) = x.checked_add(dx).zip(y.checked_add(dy)) else { continue };
                let Some((other, style, bounds)) = held.get(&at) else { continue };
                if own & mine == 0
                    && *style == line.style
                    && arms(*other).is_some_and(|(back, _)| back & theirs != 0)
                    && !partly_covers(*bounds, line.bounds)
                {
                    wanted.push(Arm { line: index, step, bit: mine, neighbour: at, glyph: *other });
                }
            }
        }
    }
    wanted
}
