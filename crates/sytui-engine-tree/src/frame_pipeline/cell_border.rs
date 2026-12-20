//! Cell approximation of the border edges a paint list carries.
//!
//! Paint paints a border as up to four edge rectangles (or one rounded ring).
//! One-cell sides become box-drawing lines over whatever is underneath, in the
//! side's line style (solid, dashed, dotted or double) and with rounded corners
//! where the paint is rounded; wider sides keep the solid fill that reserves
//! their full width. An outline is gathered as a border of its own.

use super::{FramePipelineError, cell_text::empty_surface_frame};
use crate::{
    BorderEdge, BorderLineStyle, CornerRadii, EngineError, LayoutRect, PaintColor, PaintRect,
    PaintSurface, PaletteColor, TextLayoutOptions, TextRun, TextRunBuffer, TextStyle,
    UnicodeProfile, VisualLayer,
};

/// Line glyphs for one border: corners in top-left, top-right, bottom-left,
/// bottom-right order, then the horizontal and vertical runs.
struct Glyphs {
    square: [char; 4],
    rounded: [char; 4],
    horizontal: char,
    vertical: char,
}

const UNICODE: Glyphs = Glyphs {
    square: ['┌', '┐', '└', '┘'],
    rounded: ['╭', '╮', '╰', '╯'],
    horizontal: '─',
    vertical: '│',
};

const DASHED: Glyphs = Glyphs { horizontal: '┄', vertical: '┆', ..UNICODE };

const DOTTED: Glyphs = Glyphs { horizontal: '┈', vertical: '┊', ..UNICODE };

/// Double lines have no curved corners: a rounded double border keeps square double corners.
const DOUBLE: Glyphs = Glyphs {
    square: ['╔', '╗', '╚', '╝'],
    rounded: ['╔', '╗', '╚', '╝'],
    horizontal: '═',
    vertical: '║',
};

/// ASCII has no box corners: `.` above and `'` below draw every corner, square or rounded,
/// so a border reads as edges rather than `+` joints.
const ASCII: Glyphs = Glyphs {
    square: ['.', '.', '\'', '\''],
    rounded: ['.', '.', '\'', '\''],
    horizontal: '-',
    vertical: '|',
};

/// ASCII styles are told apart by their runs: dashes `-`/`!`, dots `.`/`:`, double `=`/`I`.
const ASCII_DASHED: Glyphs = Glyphs { horizontal: '-', vertical: '!', ..ASCII };

const ASCII_DOTTED: Glyphs = Glyphs { horizontal: '.', vertical: ':', ..ASCII };

const ASCII_DOUBLE: Glyphs = Glyphs {
    square: ['#', '#', '#', '#'],
    rounded: ['#', '#', '#', '#'],
    horizontal: '=',
    vertical: 'I',
};

const fn glyphs(style: BorderLineStyle, ascii: bool) -> &'static Glyphs {
    match (style, ascii) {
        (BorderLineStyle::Solid, false) => &UNICODE,
        (BorderLineStyle::Dashed, false) => &DASHED,
        (BorderLineStyle::Dotted, false) => &DOTTED,
        (BorderLineStyle::Double, false) => &DOUBLE,
        (BorderLineStyle::Solid, true) => &ASCII,
        (BorderLineStyle::Dashed, true) => &ASCII_DASHED,
        (BorderLineStyle::Dotted, true) => &ASCII_DOTTED,
        (BorderLineStyle::Double, true) => &ASCII_DOUBLE,
    }
}

/// The line glyph each cell holds from the rings drawn so far, so a later ring joins it.
pub(super) type Joins = std::collections::BTreeMap<(i32, i32), char>;

/// Arms of a light line glyph as bits: up 1, right 2, down 4, left 8.
const fn arms(glyph: char) -> Option<u8> {
    Some(match glyph {
        '─' | '┄' | '┈' => 10,
        '│' | '┆' | '┊' => 5,
        '╭' | '┌' => 6,
        '╮' | '┐' => 12,
        '╰' | '└' => 3,
        '╯' | '┘' => 9,
        '├' => 7,
        '┤' => 13,
        '┬' => 14,
        '┴' => 11,
        '┼' => 15,
        _ => return None,
    })
}

/// The glyph a ring draws where `held` is already drawn: both glyphs' arms as one light
/// junction. ASCII has no junctions: any vertical arm reads `|`, else `-`. Glyphs of other
/// styles (double) are not joined; the later one stays.
fn joined(held: char, glyph: char, ascii: bool) -> char {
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
    let (Some(a), Some(b)) = (arms(held), arms(glyph)) else { return glyph };
    match a | b {
        10 => '─',
        5 => '│',
        6 => '╭',
        12 => '╮',
        3 => '╰',
        9 => '╯',
        7 => '├',
        13 => '┤',
        14 => '┬',
        11 => '┴',
        _ => '┼',
    }
}

/// The colour that lay behind a box, by cell, before its fill (`None`: the terminal default).
pub(super) type Behind = std::collections::BTreeMap<(i32, i32), Option<(u8, u8, u8)>>;

/// A run of line cells over one colour: first step, length, colour behind.
type Run = (u32, u32, Option<(u8, u8, u8)>);

/// The border of one placement, gathered from its paint nodes.
#[derive(Clone, Copy, Debug)]
pub(super) struct BorderBox {
    /// Top, right, bottom and left edge rectangles, when painted.
    edges: [Option<PaintRect>; 4],
    color: PaintColor,
    /// The palette entry the border was authored with, which applies while
    /// nothing composited `color`.
    palette: Option<PaletteColor>,
    /// Whether the lines draw from ASCII only.
    ascii: bool,
    /// The border is authored in the terminal's own foreground: lines draw
    /// with the default foreground and wide edges as reverse video, so the
    /// structure survives where no color is available.
    terminal_default: bool,
    radii: CornerRadii,
    /// Line style of the top, right, bottom and left sides.
    styles: [BorderLineStyle; 4],
    clip: PaintRect,
    z_index: i32,
    /// A ring or outline: decoration that never covers content text.
    yields: bool,
}

impl BorderBox {
    pub(super) const fn new(
        color: PaintColor,
        palette: Option<PaletteColor>,
        clip: PaintRect,
        z_index: i32,
    ) -> Self {
        Self {
            edges: [None; 4],
            color,
            palette,
            ascii: false,
            terminal_default: false,
            radii: CornerRadii::uniform(0),
            styles: [BorderLineStyle::Solid; 4],
            clip,
            z_index,
            yields: false,
        }
    }

    pub(super) const fn yield_to_content(&mut self) {
        self.yields = true;
    }

    pub(super) const fn yields_to_content(&self) -> bool {
        self.yields
    }

    pub(super) const fn terminal_default(clip: PaintRect, z_index: i32) -> Self {
        let mut border = Self::new(PaintColor::rgba(0, 0, 0, 0), None, clip, z_index);
        border.terminal_default = true;
        border
    }

    pub(super) fn set_edge(&mut self, edge: BorderEdge, rect: PaintRect, style: BorderLineStyle) {
        self.edges[edge_index(edge)] = Some(rect);
        self.styles[edge_index(edge)] = style;
    }

    /// A uniform border drawn as one ring `width` cells wide inside `bounds`.
    pub(super) fn set_ring(
        &mut self,
        bounds: PaintRect,
        width: u32,
        radii: CornerRadii,
        style: BorderLineStyle,
    ) {
        let width_y = width.min(bounds.height);
        let width_x = width.min(bounds.width);
        let right = bounds.x.saturating_add(i32::try_from(bounds.width - width_x).unwrap_or(0));
        let bottom = bounds.y.saturating_add(i32::try_from(bounds.height - width_y).unwrap_or(0));
        self.edges = [
            Some(PaintRect::new(bounds.x, bounds.y, bounds.width, width_y)),
            Some(PaintRect::new(right, bounds.y, width_x, bounds.height)),
            Some(PaintRect::new(bounds.x, bottom, bounds.width, width_y)),
            Some(PaintRect::new(bounds.x, bounds.y, width_x, bounds.height)),
        ];
        self.radii = radii;
        self.styles = [style; 4];
    }

    pub(super) const fn set_ascii(&mut self, ascii: bool) {
        self.ascii |= ascii;
    }

    pub(super) const fn set_radii(&mut self, radii: CornerRadii) {
        self.radii = radii;
    }

    pub(super) const fn has_radii(&self) -> bool {
        !self.radii.is_zero()
    }

    /// Whether all four sides are painted.
    pub(super) fn is_frame(&self) -> bool {
        self.edges.iter().all(Option::is_some)
    }

    /// Takes the colour of `ring`, a ring or outline around the same box: a border and a ring
    /// read as one line, so the cells show a single frame in the ring's colour.
    pub(super) const fn absorb(&mut self, ring: &Self) {
        self.color = ring.color;
        self.palette = ring.palette;
        self.terminal_default = ring.terminal_default;
    }

    /// This ring or outline drawn one cell further in, on the cells of the box it surrounds.
    /// Only a box of three rows or more has a middle row to carry the sides of an inner frame.
    fn drawn_inside(&self) -> Option<Self> {
        let bounds = self.bounds()?;
        let inner = PaintRect::new(
            bounds.x.checked_add(1)?,
            bounds.y.checked_add(1)?,
            bounds.width.checked_sub(2).filter(|width| *width >= 2)?,
            bounds.height.checked_sub(2).filter(|height| *height >= 3)?,
        );
        let mut inside = *self;
        inside.yields = false;
        inside.set_ring(inner, 1, self.radii, self.styles[0]);
        Some(inside)
    }

    /// Append the surfaces drawing this border; a side `blocked` returns true for is left out.
    #[expect(clippy::too_many_lines, reason = "one border is cut into sides, corners and fills")]
    #[expect(clippy::too_many_arguments, reason = "one border needs its whole paint context")]
    pub(super) fn append(
        &self,
        surfaces: &mut Vec<PaintSurface>,
        order: u64,
        layer: VisualLayer,
        profile: UnicodeProfile,
        depth: crate::AnsiColorDepth,
        blocked: &dyn Fn(LayoutRect) -> bool,
        joins: &mut Joins,
        behind: Option<&Behind>,
    ) -> Result<(), FramePipelineError> {
        let Some(bounds) = self.bounds() else { return Ok(()) };
        let thickness = |index: usize, vertical: bool| {
            self.edges[index].map_or(0, |edge| if vertical { edge.height } else { edge.width })
        };
        let top = thickness(0, true).min(bounds.height);
        let bottom = thickness(2, true).min(bounds.height.saturating_sub(top));
        let left = thickness(3, false).min(bounds.width);
        let right = thickness(1, false).min(bounds.width.saturating_sub(left));
        if top == 0 && bottom == 0 && left == 0 && right == 0 {
            return Ok(());
        }
        let middle = bounds.height.saturating_sub(top).saturating_sub(bottom);
        // Non-overlapping edges bound overdraw by the node's own rectangle, even for tiny boxes.
        let edges = [
            LayoutRect { x: bounds.x, y: bounds.y, width: bounds.width, height: top },
            LayoutRect {
                x: bounds.x,
                y: offset(bounds.y, bounds.height.saturating_sub(bottom))?,
                width: bounds.width,
                height: bottom,
            },
            LayoutRect { x: bounds.x, y: offset(bounds.y, top)?, width: left, height: middle },
            LayoutRect {
                x: offset(bounds.x, bounds.width.saturating_sub(right))?,
                y: offset(bounds.y, top)?,
                width: right,
                height: middle,
            },
        ];
        let clip = LayoutRect {
            x: self.clip.x,
            y: self.clip.y,
            width: self.clip.width,
            height: self.clip.height,
        };
        // A side that would cover content is left out whole, so what remains is not a broken line.
        let drawn = [top, bottom, left, right]
            .into_iter()
            .zip(edges)
            .map(|(thickness, edge)| {
                // A side wholly outside the clip is lost like one over content.
                thickness == 1 && !blocked(edge) && (!self.yields || visible(edge, clip))
            })
            .collect::<Vec<_>>();
        // A ring that would lose a side to content outside the box is drawn on the box's own
        // edge cells instead, so it stays a whole frame.
        if self.yields
            && drawn.iter().any(|drawn| !drawn)
            && let Some(inside) = self.drawn_inside()
        {
            return inside.append(surfaces, order, layer, profile, depth, blocked, joins, behind);
        }
        // With both its top and bottom lost to content, only two bars would remain.
        if self.yields && !drawn[0] && !drawn[1] {
            return Ok(());
        }
        let line = if self.terminal_default {
            TextStyle::default()
        } else {
            palette_style(self.palette, self.color, false, depth)
        };
        let corners = [
            self.radii.top_left,
            self.radii.top_right,
            self.radii.bottom_left,
            self.radii.bottom_right,
        ]
        .map(|radius| radius > 0);
        let [top_set, bottom_set, left_set, right_set] = [
            glyphs(self.styles[0], self.ascii),
            glyphs(self.styles[2], self.ascii),
            glyphs(self.styles[3], self.ascii),
            glyphs(self.styles[1], self.ascii),
        ];
        // A corner belongs to the horizontal run that ends in it, so it takes that side's style.
        let corner = |set: &Glyphs, index: usize| {
            if corners[index] { set.rounded[index] } else { set.square[index] }
        };
        let horizontal = |set: &Glyphs, left_corner: char, right_corner: char| {
            (0..bounds.width)
                .map(|column| match column {
                    0 if left == 1 => left_corner,
                    column if column + 1 == bounds.width && right == 1 => right_corner,
                    _ => set.horizontal,
                })
                .collect::<String>()
        };
        let vertical = |set: &Glyphs| {
            vec![set.vertical.to_string(); usize::try_from(middle).unwrap_or(0)].join("\n")
        };
        let texts = [
            horizontal(top_set, corner(top_set, 0), corner(top_set, 1)),
            horizontal(bottom_set, corner(bottom_set, 2), corner(bottom_set, 3)),
            vertical(left_set),
            vertical(right_set),
        ];
        if let Some(behind) = behind.filter(|_| !self.yields) {
            for (edge, _) in edges.into_iter().zip(&drawn).filter(|(_, drawn)| **drawn) {
                self.push_behind_runs(surfaces, edge, order, layer, profile, depth, behind)?;
            }
        }
        for (index, ((edge, mut text), &drawn)) in
            edges.into_iter().zip(texts).zip(&drawn).enumerate()
        {
            if drawn && edge.width > 0 && edge.height > 0 {
                if self.yields {
                    let across = index < 2;
                    let mut joined_text = String::new();
                    for (step, glyph) in text.chars().filter(|glyph| *glyph != '\n').enumerate() {
                        let step = u32::try_from(step).unwrap_or(u32::MAX);
                        let cell = if across {
                            (offset(edge.x, step)?, edge.y)
                        } else {
                            (edge.x, offset(edge.y, step)?)
                        };
                        let glyph =
                            joins.get(&cell).map_or(glyph, |held| joined(*held, glyph, self.ascii));
                        joins.insert(cell, glyph);
                        if !across && !joined_text.is_empty() {
                            joined_text.push('\n');
                        }
                        joined_text.push(glyph);
                    }
                    text = joined_text;
                }
                surfaces.push(self.line_surface(&text, line, edge, clip, order, layer, profile)?);
            }
        }
        let fill = if self.terminal_default {
            crate::compact_reverse_style()
        } else {
            palette_style(self.palette, self.color, true, depth)
        };
        let frame = empty_surface_frame(profile)?;
        for (edge, &drawn) in edges.into_iter().zip(&drawn) {
            if edge.width == 0 || edge.height == 0 || drawn || blocked(edge) {
                continue;
            }
            surfaces.push(
                PaintSurface::new(frame.clone(), layer, order)
                    .with_z_index(self.z_index)
                    .with_origin(bounds.x, bounds.y)
                    .with_background(edge, fill)
                    .with_background_clip(clip.into()),
            );
        }
        Ok(())
    }

    /// The cells of a drawn line edge take the colour that lay behind the box: a line sits in
    /// the middle of its cell, so the box fill must not show beyond it.
    #[expect(clippy::too_many_arguments, reason = "one border edge needs its whole paint context")]
    fn push_behind_runs(
        &self,
        surfaces: &mut Vec<PaintSurface>,
        edge: LayoutRect,
        order: u64,
        layer: VisualLayer,
        profile: UnicodeProfile,
        depth: crate::AnsiColorDepth,
        behind: &Behind,
    ) -> Result<(), FramePipelineError> {
        let frame = empty_surface_frame(profile)?;
        let clip = LayoutRect {
            x: self.clip.x,
            y: self.clip.y,
            width: self.clip.width,
            height: self.clip.height,
        };
        let across = edge.width >= edge.height;
        let length = if across { edge.width } else { edge.height };
        let mut run: Option<Run> = None;
        let flush = |surfaces: &mut Vec<PaintSurface>,
                     run: Option<Run>|
         -> Result<(), FramePipelineError> {
            let Some((start, count, color)) = run else { return Ok(()) };
            let style = color.map_or_else(
                || TextStyle::new(crate::COMPACT_STYLE_MARKER),
                |(red, green, blue)| {
                    palette_style(None, PaintColor::rgb(red, green, blue), true, depth)
                },
            );
            let rect = if across {
                LayoutRect { x: offset(edge.x, start)?, y: edge.y, width: count, height: 1 }
            } else {
                LayoutRect { x: edge.x, y: offset(edge.y, start)?, width: 1, height: count }
            };
            surfaces.push(
                PaintSurface::new(frame.clone(), layer, order)
                    .with_z_index(self.z_index)
                    .with_origin(rect.x, rect.y)
                    .with_background(rect, style)
                    .with_background_clip(clip.into()),
            );
            Ok(())
        };
        for step in 0..length {
            let cell = if across {
                (offset(edge.x, step)?, edge.y)
            } else {
                (edge.x, offset(edge.y, step)?)
            };
            let Some(color) = behind.get(&cell).copied() else {
                flush(surfaces, run.take())?;
                continue;
            };
            run = match run {
                Some((start, count, held)) if held == color => Some((start, count + 1, held)),
                previous => {
                    flush(surfaces, previous)?;
                    Some((step, 1, color))
                }
            };
        }
        flush(surfaces, run)
    }

    #[expect(clippy::too_many_arguments, reason = "one border line needs its whole paint context")]
    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
    fn line_surface(
        &self,
        text: &str,
        style: TextStyle,
        edge: LayoutRect,
        clip: LayoutRect,
        order: u64,
        layer: VisualLayer,
        profile: UnicodeProfile,
    ) -> Result<PaintSurface, FramePipelineError> {
        let run = TextRun::new(text, style)?;
        let width = usize::try_from(edge.width).map_err(|_| {
            FramePipelineError::Engine(EngineError::invalid_input(
                "cell border width cannot be represented by the frame pipeline",
            ))
        })?;
        let frame =
            TextRunBuffer::new(&[run], profile)?.layout(width, TextLayoutOptions::default())?;
        Ok(PaintSurface::new(frame, layer, order)
            .with_z_index(self.z_index)
            .with_origin(edge.x, edge.y)
            .with_clip(clip.into()))
    }

    /// The smallest rectangle holding every painted edge.
    fn bounds(&self) -> Option<PaintRect> {
        let mut edges = self.edges.iter().flatten();
        let first = *edges.next()?;
        let (mut left, mut top) = (i64::from(first.x), i64::from(first.y));
        let (mut right, mut bottom) =
            (left + i64::from(first.width), top + i64::from(first.height));
        for edge in edges {
            left = left.min(i64::from(edge.x));
            top = top.min(i64::from(edge.y));
            right = right.max(i64::from(edge.x) + i64::from(edge.width));
            bottom = bottom.max(i64::from(edge.y) + i64::from(edge.height));
        }
        Some(PaintRect::new(
            i32::try_from(left).ok()?,
            i32::try_from(top).ok()?,
            u32::try_from(right - left).ok()?,
            u32::try_from(bottom - top).ok()?,
        ))
    }
}

/// Whether any cell of `edge` lies inside `clip`.
fn visible(edge: LayoutRect, clip: LayoutRect) -> bool {
    let span =
        |origin: i32, length: u32| (i64::from(origin), i64::from(origin) + i64::from(length));
    let overlaps = |(low, high): (i64, i64), (clip_low, clip_high): (i64, i64)| {
        high > clip_low && low < clip_high
    };
    overlaps(span(edge.x, edge.width), span(clip.x, clip.width))
        && overlaps(span(edge.y, edge.height), span(clip.y, clip.height))
}

const fn edge_index(edge: BorderEdge) -> usize {
    match edge {
        BorderEdge::Top => 0,
        BorderEdge::Right => 1,
        BorderEdge::Bottom => 2,
        BorderEdge::Left => 3,
    }
}

/// The terminal style painting `color` as a foreground or background. A
/// palette entry the author named keeps its identity while it still resolves
/// to `color`; the terminal then renders its own palette, not our RGB.
pub(super) fn palette_style(
    palette: Option<PaletteColor>,
    color: PaintColor,
    background: bool,
    depth: crate::AnsiColorDepth,
) -> TextStyle {
    let named = palette.filter(|palette| match palette {
        PaletteColor::Default => false,
        PaletteColor::Ansi16(index) | PaletteColor::Ansi256(index) => {
            crate::style_color::ansi256_rgb(*index) == (color.red, color.green, color.blue)
        }
    });
    named.and_then(|palette| crate::compact_palette_style(palette, background)).unwrap_or_else(
        || crate::compact_rgb_style(color.red, color.green, color.blue, background, depth),
    )
}

fn offset(origin: i32, distance: u32) -> Result<i32, FramePipelineError> {
    i32::try_from(distance).ok().and_then(|distance| origin.checked_add(distance)).ok_or_else(
        || {
            FramePipelineError::Engine(EngineError::invalid_input(
                "cell border coordinate exceeds the retained geometry range",
            ))
        },
    )
}
