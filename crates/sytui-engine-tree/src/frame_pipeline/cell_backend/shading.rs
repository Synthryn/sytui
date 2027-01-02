//! Cell shading: paints clipped rectangles and shadows with color composited over the backdrop.

use super::Backdrop;
use super::{
    AnsiColorDepth, CellSidecar, Edges, FramePipelineError, Lowering, MIN_SHADOW_ALPHA, PaintColor,
    PaintRect, PaintSurface, PaletteColor, Rgb, Scope, TextExtent, TextLayoutOptions, TextRun,
    TextRunBuffer, TextStyle, UnicodeProfile, adopt, composite_clip, edges, intersect, layer_of,
    note_unfaded, paint_rect, palette_style, rgb_background, rgb_foreground, sample_gradient,
    sample_gradient_at, shade, surround,
};
use crate::{CompositeFrame, FrameWarning, compose};

/// What the finished surfaces compose onto.
pub(super) struct Canvas {
    pub(super) columns: usize,
    pub(super) rows: usize,
    pub(super) depth: AnsiColorDepth,
    /// The authored colour behind each cell.
    pub(super) backdrop: Backdrop,
}

impl Canvas {
    /// Compose the screen; in sixteen colours, keep its text readable on the authored colours.
    pub(super) fn finish(
        &self,
        surfaces: &[PaintSurface],
        warnings: Vec<FrameWarning>,
    ) -> Result<CompositeFrame, FramePipelineError> {
        let mut frame = compose(self.columns, self.rows, surfaces)?.with_warnings(warnings);
        if self.depth == AnsiColorDepth::Ansi16 {
            frame.keep_text_readable(|row, column| {
                let cell =
                    PaintRect::new(i32::try_from(column).ok()?, i32::try_from(row).ok()?, 1, 1);
                self.backdrop.at(cell)
            });
        }
        Ok(frame)
    }
}

/// Draw the cells coloured by halves at `at` in the order of `surfaces`; text painted at or above
/// them keeps its cell whole. A page has thousands of them, so they get no list of their own.
pub(super) fn insert_halves(
    surfaces: &mut Vec<PaintSurface>,
    at: usize,
    halves: Vec<Half>,
    texts: &[TextExtent],
    (sidecar, profile, depth): (&CellSidecar, UnicodeProfile, AnsiColorDepth),
) -> Result<(), FramePipelineError> {
    let end = surfaces.len();
    for half in halves {
        half.surfaces(sidecar, profile, depth, half.below(texts), surfaces)?;
    }
    let added = surfaces.len() - end;
    surfaces[at..].rotate_right(added);
    Ok(())
}

/// A cell coloured in two parts by a block glyph.
pub(super) struct Half {
    pub(super) cell: PaintRect,
    glyph: char,
    /// The colour of the glyph's part of the cell.
    ink: Rgb,
    /// The colour of the rest; `None` leaves what is behind.
    rest: Option<Rgb>,
    /// The whole cell's background where text keeps the glyph out.
    covered: Option<Rgb>,
    pub(super) order: u64,
    pub(super) z_index: i32,
}

impl Half {
    /// Whether text is drawn in this cell, at this paint order or above it: it keeps the cell
    /// whole, and so do the blanks between its words.
    pub(super) fn below(&self, texts: &[TextExtent]) -> bool {
        texts.iter().any(|text| {
            (text.z_index, text.order) >= (self.z_index, self.order)
                && intersect(text.cells, self.cell) == Some(self.cell)
        })
    }

    /// Append what draws this cell; `covered` says text sits there.
    pub(super) fn surfaces(
        &self,
        sidecar: &CellSidecar,
        profile: UnicodeProfile,
        depth: AnsiColorDepth,
        covered: bool,
        surfaces: &mut Vec<PaintSurface>,
    ) -> Result<(), FramePipelineError> {
        let clip = composite_clip(self.cell);
        let background = |color: Rgb, frame| {
            PaintSurface::new(frame, layer_of(sidecar, self.order), self.order)
                .with_z_index(self.z_index)
                .with_origin(self.cell.x, self.cell.y)
                .with_clip(clip)
                .with_background(super::layout_rect(self.cell), rgb_background(color, depth))
                .with_background_clip(clip)
        };
        if covered {
            if let Some(color) = self.covered {
                surfaces.push(background(color, super::empty_surface_frame(profile)?));
            }
            return Ok(());
        }
        if let Some(color) = self.rest {
            surfaces.push(background(color, super::empty_surface_frame(profile)?));
        }
        // Decoration, so a selection never copies it.
        let run = TextRun::new(self.glyph.to_string(), rgb_foreground(self.ink, depth))?
            .with_selectable(false);
        let frame = TextRunBuffer::new(&[run], profile)?.layout(1, TextLayoutOptions::default())?;
        surfaces.push(
            PaintSurface::new(frame, layer_of(sidecar, self.order), self.order)
                .with_z_index(self.z_index)
                .with_origin(self.cell.x, self.cell.y)
                .with_clip(clip),
        );
        Ok(())
    }
}

/// The block that fills the part of a rim cell of a shadow nearest the shadowed box: `across`
/// and `down` say on which side of the box's columns and rows the cell lies, when it is in the
/// shadow's outermost column or row there.
const fn rim(across: i8, down: i8) -> Option<char> {
    Some(match (across, down) {
        (0, 1) => '\u{2580}',
        (0, -1) => '\u{2584}',
        (-1, 0) => '\u{2590}',
        (1, 0) => '\u{258c}',
        (1, 1) => '\u{2598}',
        (-1, 1) => '\u{259d}',
        (1, -1) => '\u{2596}',
        (-1, -1) => '\u{2597}',
        _ => return None,
    })
}

/// Which side of `inner` the cell at `at` lies on, if it is also the outermost of `outer`.
fn rim_side(at: i64, inner: (i64, i64), outer: (i64, i64)) -> i8 {
    if at >= inner.1 && at == outer.1 - 1 {
        1
    } else if at < inner.0 && at == outer.0 {
        -1
    } else {
        0
    }
}

impl Lowering<'_> {
    pub(super) fn fill(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        bounds: PaintRect,
        color: PaintColor,
    ) {
        let Some(rect) = intersect(scope.clip, bounds) else { return };
        // Cells fill a box whose pixels are only its corners. A corner cell
        // keeps the color behind the box: its image sits above cell backgrounds
        // and is transparent outside the arc. A box the pixel route moved is
        // not this one.
        let interiors = self.interiors;
        let interior = interiors.get(&order).filter(|interior| {
            interior.bounds == bounds
                && self.raster_orders.contains(&order)
                && scope.opaque_groups
                && color.alpha == u8::MAX
        });
        if let Some(interior) = interior {
            let mut corners = Vec::new();
            for corner in interior.corners.iter().filter_map(|corner| intersect(rect, *corner)) {
                for row in 0..corner.height {
                    for column in 0..corner.width {
                        let cell = PaintRect::new(
                            corner.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX)),
                            corner.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX)),
                            1,
                            1,
                        );
                        corners.push((cell, self.backdrop.at(cell)));
                    }
                }
            }
            self.fill_cells(order, z_index, scope, rect, color);
            for (cell, behind) in corners {
                let style = behind.map_or_else(
                    || TextStyle::new(crate::COMPACT_STYLE_MARKER),
                    |behind| rgb_background(behind, self.depth),
                );
                self.push_background(order, z_index, cell, style);
                match behind {
                    Some(behind) => self.backdrop.paint(cell, behind),
                    None => self.backdrop.clear(cell),
                }
            }
            return;
        }
        if self.raster_orders.contains(&order) {
            // Graphics sit below ANSI glyphs, so opaque fills must erase the
            // underlay. Each cell keeps the color already behind it, which shows
            // wherever its image is transparent (outside a rounded corner).
            if scope.opaque_groups && color.alpha == u8::MAX {
                self.keep_behind(order, z_index, rect);
            } else if scope.opaque_groups && color.alpha != 0 {
                self.push_veil(order, z_index, rect, color, false);
            }
            return;
        }
        if scope.pixels {
            // The group's image holds the fill at the group's opacity. The cells keep what
            // is behind the group, and an opaque fill still drops the glyphs it covers.
            if color.alpha == u8::MAX {
                self.keep_behind(order, z_index, rect);
            }
            return;
        }
        if color.alpha == 0 {
            // Only an explicit `default` fills: it clears what lies beneath
            // with the terminal's own background. Plain transparency does not.
            if color.palette == Some(PaletteColor::Default) {
                let style = TextStyle::new(crate::COMPACT_STYLE_MARKER);
                self.push_background(order, z_index, rect, style);
            }
            return;
        }
        if color.alpha != u8::MAX && !scope.in_group() {
            // Page glyphs under a translucent fill stay, faded; a background would wipe them.
            let behind = self.under(rect);
            if let Some(shaded) =
                shade(scope, behind, (color.red, color.green, color.blue), color.alpha)
            {
                if shaded.unfaded {
                    note_unfaded(&mut self.warnings, order);
                }
                self.push_veil(order, z_index, rect, color, true);
                self.backdrop.paint(rect, shaded.visible);
            }
            return;
        }
        self.fill_cells(order, z_index, scope, rect, color);
    }

    /// Paint `rect` (already clipped) with `color` composited over what lies behind.
    fn fill_cells(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        rect: PaintRect,
        color: PaintColor,
    ) {
        let rgb = (color.red, color.green, color.blue);
        let behind = self.under(rect);
        let Some(shaded) = shade(scope, behind, rgb, color.alpha) else { return };
        if shaded.unfaded {
            note_unfaded(&mut self.warnings, order);
        }
        // A palette color keeps its palette identity while nothing composited it.
        let (red, green, blue) = shaded.visible;
        let style =
            palette_style(color.palette, PaintColor::rgb(red, green, blue), true, self.depth);
        self.push_background(order, z_index, rect, style);
        self.backdrop.paint(rect, shaded.visible);
        adopt(scope, shaded);
    }

    /// Paint a gradient as one background color per cell, sampled at the cell
    /// center. Adjacent cells of one color share a surface.
    pub(super) fn gradient(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        gradient: &crate::Gradient,
    ) {
        let Some(rect) = intersect(scope.clip, gradient.bounds) else { return };
        if self.raster_orders.contains(&order) {
            if scope.opaque_groups
                && !gradient.stops.is_empty()
                && gradient.stops.iter().all(|stop| stop.color.alpha == u8::MAX)
            {
                self.keep_behind(order, z_index, rect);
            }
            return;
        }
        let mut run: Option<(PaintRect, Rgb)> = None;
        for row in 0..rect.height {
            let y = rect.y + i32::try_from(row).unwrap_or(0);
            for column in 0..rect.width {
                let x = rect.x + i32::try_from(column).unwrap_or(0);
                let [red, green, blue, alpha] = sample_gradient(gradient, x, y);
                let behind = self.under(PaintRect::new(x, y, 1, 1));
                let shaded = shade(scope, behind, (red, green, blue), alpha);
                if shaded.is_some_and(|shaded| shaded.unfaded) {
                    note_unfaded(&mut self.warnings, order);
                }
                let shaded = shaded.map(|shaded| shaded.visible);
                if let Some(color) = shaded {
                    self.backdrop.paint(PaintRect::new(x, y, 1, 1), color);
                    if gradient.cell_blocks && gradient.shape == crate::GradientShape::Line {
                        self.halve_gradient(order, z_index, scope, gradient, (x, y), behind);
                    }
                }
                run = match (run, shaded) {
                    (Some((cells, color)), Some(next)) if color == next && cells.y == y => {
                        Some((PaintRect::new(cells.x, y, cells.width + 1, 1), color))
                    }
                    (previous, next) => {
                        if let Some((cells, color)) = previous {
                            self.push_background(
                                order,
                                z_index,
                                cells,
                                rgb_background(color, self.depth),
                            );
                        }
                        next.map(|color| (PaintRect::new(x, y, 1, 1), color))
                    }
                };
            }
            if let Some((cells, color)) = run.take() {
                self.push_background(order, z_index, cells, rgb_background(color, self.depth));
            }
        }
        // Content inside a group over the gradient blends over its middle color.
        if scope.in_group() {
            let middle = sample_gradient_at(gradient, 0.5, 0.5);
            if let Some(shaded) = shade(scope, None, (middle[0], middle[1], middle[2]), middle[3]) {
                adopt(scope, shaded);
            }
        }
    }

    /// Show the two halves of a gradient cell in their own colours.
    fn halve_gradient(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        gradient: &crate::Gradient,
        (x, y): (i32, i32),
        behind: Option<Rgb>,
    ) {
        if self.depth == AnsiColorDepth::Monochrome {
            return;
        }
        let bounds = gradient.bounds;
        let across = (f64::from(x - bounds.x) + 0.5) / f64::from(bounds.width.max(1));
        let [top, bottom] = [0.25, 0.75].map(|part| {
            let down = (f64::from(y - bounds.y) + part) / f64::from(bounds.height.max(1));
            let [red, green, blue, alpha] = sample_gradient_at(gradient, across, down);
            shade(scope, behind, (red, green, blue), alpha).map(|shaded| shaded.visible)
        });
        let (Some(top), Some(bottom)) = (top, bottom) else { return };
        // Halves that quantize to one colour are the plain background.
        if rgb_background(top, self.depth) != rgb_background(bottom, self.depth) {
            self.halves.push(Half {
                cell: PaintRect::new(x, y, 1, 1),
                glyph: '\u{2580}',
                ink: top,
                rest: Some(bottom),
                covered: None,
                order,
                z_index,
            });
        }
    }

    /// Paint a box shadow as background cells composited over what lies behind.
    ///
    /// A cell shadow is an approximation. Its offset and spread arrive in whole
    /// cells (the lowering resolves lengths, so a non-zero length is at least one
    /// cell); the blur has no cell form and is dropped. An outer shadow covers the
    /// source box moved by the offset and grown by the spread on every side, minus
    /// the source box itself, which keeps its own paint. An inset shadow covers the
    /// source box minus the same box shrunk by the spread and moved by the offset,
    /// so it hugs the padding-box edge the offset points away from. Corner radii
    /// are ignored: the region is cells. A translucent colour is raised to
    /// [`MIN_SHADOW_ALPHA`], or a 10% shadow would round to the backdrop's own
    /// palette entry at 256 colours and vanish. With no opaque backdrop behind a
    /// cell the colour shows as authored, as for every translucent cell paint.
    pub(super) fn shadow(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        shadow: &crate::Shadow,
    ) {
        // The graphics layer draws the shadows it owns, and all of a faded group it owns.
        if shadow.color.alpha == 0 || scope.pixels || self.raster_orders.contains(&order) {
            return;
        }
        let alpha = shadow.color.alpha.max(MIN_SHADOW_ALPHA);
        let rgb = (shadow.color.red, shadow.color.green, shadow.color.blue);
        let source = edges(shadow.bounds);
        let (dx, dy) = (i64::from(shadow.offset.x), i64::from(shadow.offset.y));
        let spread = i64::from(shadow.spread);
        let moved =
            |(left, top, right, bottom): Edges| (left + dx, top + dy, right + dx, bottom + dy);
        let grown = |(left, top, right, bottom): Edges, by: i64| {
            (left - by, top - by, right + by, bottom + by)
        };
        let regions = if shadow.inset {
            surround(source, moved(grown(source, -spread)))
        } else {
            surround(moved(grown(source, spread)), source)
        };
        // The rim of an outer shadow is half a cell wide, so the shadow reads as an edge.
        let halved =
            (shadow.cell_blocks && !shadow.inset && self.depth != AnsiColorDepth::Monochrome)
                .then(|| (source, moved(grown(source, spread))));
        for region in regions {
            let Some(rect) = paint_rect(region).and_then(|rect| intersect(scope.clip, rect)) else {
                continue;
            };
            self.shade_cells(order, z_index, scope, rect, (rgb, alpha), halved);
        }
    }

    /// Composite `rgb` at `alpha` over each cell of `rect` and paint runs of equal cells.
    fn shade_cells(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        rect: PaintRect,
        (rgb, alpha): (Rgb, u8),
        halved: Option<(Edges, Edges)>,
    ) {
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            let mut run: Option<(PaintRect, Rgb)> = None;
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                let cell = PaintRect::new(x, y, 1, 1);
                let shaded = shade(scope, self.under(cell), rgb, alpha);
                if shaded.is_some_and(|shaded| shaded.unfaded) {
                    note_unfaded(&mut self.warnings, order);
                }
                let mut visible = shaded.map(|shaded| shaded.visible);
                let glyph = halved.and_then(|(source, shadow)| {
                    let across = rim_side(i64::from(x), (source.0, source.2), (shadow.0, shadow.2));
                    let down = rim_side(i64::from(y), (source.1, source.3), (shadow.1, shadow.3));
                    rim(across, down)
                });
                if let (Some(glyph), Some(color)) = (glyph, visible) {
                    self.halves.push(Half {
                        cell,
                        glyph,
                        ink: color,
                        rest: None,
                        covered: Some(color),
                        order,
                        z_index,
                    });
                    // A second layer composites over the first all the same.
                    self.backdrop.paint(cell, color);
                    visible = None;
                } else if let Some(color) = visible {
                    self.backdrop.paint(cell, color);
                    // A whole cell of a layer above hides the rim of one below.
                    self.halves.retain(|half| half.order != order || half.cell != cell);
                }
                run = match (run, visible) {
                    (Some((cells, color)), Some(next)) if color == next => {
                        Some((PaintRect::new(cells.x, y, cells.width + 1, 1), color))
                    }
                    (previous, next) => {
                        if let Some((cells, color)) = previous {
                            self.push_background(
                                order,
                                z_index,
                                cells,
                                rgb_background(color, self.depth),
                            );
                        }
                        next.map(|color| (cell, color))
                    }
                };
            }
            if let Some((cells, color)) = run {
                self.push_background(order, z_index, cells, rgb_background(color, self.depth));
            }
        }
    }
}
