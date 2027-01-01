//! Cell approximation of border edges: one-cell sides become box-drawing lines over what is
//! underneath, wider sides keep the solid fill that reserves their width.

use super::{FramePipelineError, cell_text::empty_surface_frame};
use crate::{
    BorderEdge, BorderLineStyle, CornerRadii, EngineError, LayoutRect, PaintColor, PaintRect,
    PaintSurface, PaletteColor, TextStyle, UnicodeProfile, VisualLayer,
};

mod lines;
use lines::joined;
pub(super) use lines::{Joins, Line, join_touching};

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

/// Heavy lines have no curved corners either.
const HEAVY: Glyphs = Glyphs {
    square: ['┏', '┓', '┗', '┛'],
    rounded: ['┏', '┓', '┗', '┛'],
    horizontal: '━',
    vertical: '┃',
};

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
        (BorderLineStyle::Heavy, false) => &HEAVY,
        (BorderLineStyle::Solid | BorderLineStyle::Heavy, true) => &ASCII,
        (BorderLineStyle::Dashed, true) => &ASCII_DASHED,
        (BorderLineStyle::Dotted, true) => &ASCII_DOTTED,
        (BorderLineStyle::Double, true) => &ASCII_DOUBLE,
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct BorderBox {
    edges: [Option<PaintRect>; 4],
    color: PaintColor,
    /// The palette entry the border was authored with, which applies while
    /// nothing composited `color`.
    palette: Option<PaletteColor>,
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
    /// The colour the box itself is filled with, which a ring drawn inside it stands on.
    fill: Option<(u8, u8, u8)>,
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
            fill: None,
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

    /// Tells a ring what its box is filled with: `fill_at` reads the box's left edge as far as
    /// the clip shows it.
    pub(super) fn stands_on(
        &mut self,
        fill_at: impl Fn(PaintRect, PaintRect) -> Option<(u8, u8, u8)>,
    ) {
        self.fill = self.bounds().and_then(|bounds| {
            let surrounded = PaintRect::new(
                bounds.x.checked_add(1)?,
                bounds.y.checked_add(1)?,
                1,
                bounds.height.checked_sub(2)?,
            );
            fill_at(self.clip, surrounded)
        });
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
        // The ring's colour is chosen against the page: on the box's fill it may not show.
        if let Some(fill) = self.fill
            && contrast((self.color.red, self.color.green, self.color.blue), fill) < 3.0
        {
            let white = contrast((255, 255, 255), fill) >= contrast((0, 0, 0), fill);
            let level = if white { 255 } else { 0 };
            inside.color = PaintColor::rgb(level, level, level);
            inside.palette = None;
        }
        inside.set_ring(inner, 1, self.radii, self.styles[0]);
        Some(inside)
    }

    /// Append the lines and fill surfaces drawing this border; a side `blocked` returns true for
    /// is left out.
    #[expect(clippy::too_many_lines, reason = "one border is cut into sides, corners and fills")]
    #[expect(clippy::too_many_arguments, reason = "one border needs its whole paint context")]
    pub(super) fn append(
        &self,
        surfaces: &mut Vec<PaintSurface>,
        lines: &mut Vec<Line>,
        order: u64,
        layer: VisualLayer,
        profile: UnicodeProfile,
        depth: crate::AnsiColorDepth,
        blocked: &dyn Fn(LayoutRect) -> bool,
        joins: &mut Joins,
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
        let clip = LayoutRect {
            x: self.clip.x,
            y: self.clip.y,
            width: self.clip.width,
            height: self.clip.height,
        };
        let middle = bounds.height.saturating_sub(top).saturating_sub(bottom);
        // Non-overlapping edges bound overdraw by the node's own rectangle, even for tiny boxes.
        let mut edges = [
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
        // Only the rows inside the clip are built: a side can be far taller than one text run holds.
        for side in &mut edges[2..] {
            *side = clipped_rows(*side, clip);
        }
        // A side that would cover content is left out whole, so what remains is not a broken line.
        let drawn = [top, bottom, left, right]
            .into_iter()
            .zip(edges)
            .map(|(thickness, edge)| {
                // A side wholly outside the clip is lost like one over content.
                thickness == 1 && !blocked(edge) && (!self.yields || visible(edge, clip))
            })
            .collect::<Vec<_>>();
        // A side is lost only where the box's own edge beside it is in view: one that is scrolled
        // away with its edge is not missing from what is shown.
        let lost = [(0, 1), (0, -1), (1, 0), (-1, 0)].into_iter().zip(edges).zip(&drawn).any(
            |(((dx, dy), edge), drawn)| {
                let own = LayoutRect {
                    x: edge.x.saturating_add(dx),
                    y: edge.y.saturating_add(dy),
                    ..edge
                };
                !drawn && (blocked(edge) || visible(edge, clip) || visible(own, clip))
            },
        );
        // A ring that would lose a side to content outside the box is drawn on the box's own
        // edge cells instead, so it stays a whole frame.
        if self.yields
            && lost
            && let Some(inside) = self.drawn_inside()
        {
            return inside.append(surfaces, lines, order, layer, profile, depth, blocked, joins);
        }
        // With both its top and bottom lost to content, only two bars would remain.
        if self.yields && lost && !drawn[0] && !drawn[1] {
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
        .map(|radius| !radius.is_zero());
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
                .collect::<Vec<_>>()
        };
        let vertical =
            |set: &Glyphs, rows: u32| vec![set.vertical; usize::try_from(rows).unwrap_or(0)];
        let sides = [
            horizontal(top_set, corner(top_set, 0), corner(top_set, 1)),
            horizontal(bottom_set, corner(bottom_set, 2), corner(bottom_set, 3)),
            vertical(left_set, edges[2].height),
            vertical(right_set, edges[3].height),
        ];
        for (index, ((edge, mut glyphs), &drawn)) in
            edges.into_iter().zip(sides).zip(&drawn).enumerate()
        {
            if drawn && edge.width > 0 && edge.height > 0 {
                let across = index < 2;
                if self.yields {
                    for (step, glyph) in glyphs.iter_mut().enumerate() {
                        let step = u32::try_from(step).unwrap_or(u32::MAX);
                        let cell = if across {
                            (offset(edge.x, step)?, edge.y)
                        } else {
                            (edge.x, offset(edge.y, step)?)
                        };
                        if let Some(held) = joins.get(&cell) {
                            *glyph = joined(*held, *glyph, self.ascii);
                        }
                        joins.insert(cell, *glyph);
                    }
                }
                lines.push(Line {
                    glyphs,
                    across,
                    edge,
                    bounds: LayoutRect {
                        x: bounds.x,
                        y: bounds.y,
                        width: bounds.width,
                        height: bounds.height,
                    },
                    clip,
                    style: line,
                    order,
                    layer,
                    z_index: self.z_index,
                });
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

/// The WCAG contrast ratio of two colours, from 1 to 21.
fn contrast(one: (u8, u8, u8), other: (u8, u8, u8)) -> f32 {
    let luminance = |(red, green, blue): (u8, u8, u8)| {
        let linear = |channel: u8| {
            let value = f32::from(channel) / 255.0;
            if value <= 0.040_45 { value / 12.92 } else { ((value + 0.055) / 1.055).powf(2.4) }
        };
        0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    };
    let (one, other) = (luminance(one), luminance(other));
    (one.max(other) + 0.05) / (one.min(other) + 0.05)
}

/// The rows of `edge` that lie inside the clip.
fn clipped_rows(edge: LayoutRect, clip: LayoutRect) -> LayoutRect {
    let end = |rect: LayoutRect| i64::from(rect.y) + i64::from(rect.height);
    let top = edge.y.max(clip.y);
    let height = (end(edge).min(end(clip)) - i64::from(top)).max(0);
    LayoutRect { y: top, height: u32::try_from(height).unwrap_or(0), ..edge }
}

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
