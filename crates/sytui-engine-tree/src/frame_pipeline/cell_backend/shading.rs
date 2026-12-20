//! Cell shading: paints clipped rectangles and shadows with color composited over the backdrop.

use super::{
    Edges, Lowering, MIN_SHADOW_ALPHA, PaintColor, PaintRect, PaletteColor, Rgb, Scope, TextStyle,
    adopt, edges, intersect, note_unfaded, paint_rect, palette_style, rgb_background,
    sample_gradient, sample_gradient_at, shade, surround,
};

impl Lowering<'_> {
    /// Remember the colours behind the perimeter cells of the first fill of `order`.
    fn note_behind(&mut self, order: u64, rect: PaintRect) {
        if self.pre_fill.contains_key(&order) {
            return;
        }
        let mut behind = super::Behind::new();
        let last_x = rect.x.saturating_add(i32::try_from(rect.width).unwrap_or(i32::MAX) - 1);
        let last_y = rect.y.saturating_add(i32::try_from(rect.height).unwrap_or(i32::MAX) - 1);
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                if x == rect.x || x == last_x || y == rect.y || y == last_y {
                    behind.insert((x, y), self.backdrop.at(PaintRect::new(x, y, 1, 1)));
                }
            }
        }
        self.pre_fill.insert(order, behind);
    }

    /// The four one-cell sides of a ring drawn on the edge of `bounds`.
    pub(super) fn restore_ring_behind(&mut self, order: u64, bounds: PaintRect, clip: PaintRect) {
        let (width, height) = (bounds.width, bounds.height);
        let right = bounds.x.saturating_add(i32::try_from(width).unwrap_or(i32::MAX) - 1);
        let bottom = bounds.y.saturating_add(i32::try_from(height).unwrap_or(i32::MAX) - 1);
        for side in [
            PaintRect::new(bounds.x, bounds.y, width, 1),
            PaintRect::new(bounds.x, bottom, width, 1),
            PaintRect::new(bounds.x, bounds.y, 1, height),
            PaintRect::new(right, bounds.y, 1, height),
        ] {
            self.restore_behind(order, side, clip);
        }
    }

    /// A one-cell border edge is drawn as a line: its cells show the colour behind the box, so
    /// later translucent paint over them composites against that.
    pub(super) fn restore_behind(&mut self, order: u64, edge: PaintRect, clip: PaintRect) {
        let Some(edge) = intersect(clip, edge) else { return };
        if edge.width.min(edge.height) != 1 {
            return;
        }
        let Some(behind) = self.pre_fill.get(&order) else { return };
        for row in 0..edge.height {
            let y = edge.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            for column in 0..edge.width {
                let x = edge.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                if let Some(color) = behind.get(&(x, y)) {
                    let cell = PaintRect::new(x, y, 1, 1);
                    match color {
                        Some(color) => self.backdrop.paint(cell, *color),
                        None => self.backdrop.clear(cell),
                    }
                }
            }
        }
    }

    pub(super) fn fill(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        bounds: PaintRect,
        color: PaintColor,
    ) {
        let Some(rect) = intersect(scope.clip, bounds) else { return };
        if color.alpha != 0 {
            self.note_behind(order, rect);
        }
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
            let behind = self.backdrop.at(rect);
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
        let behind = self.backdrop.at(rect);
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
                let behind = self.backdrop.at(PaintRect::new(x, y, 1, 1));
                let shaded = shade(scope, behind, (red, green, blue), alpha);
                if shaded.is_some_and(|shaded| shaded.unfaded) {
                    note_unfaded(&mut self.warnings, order);
                }
                let shaded = shaded.map(|shaded| shaded.visible);
                if let Some(color) = shaded {
                    self.backdrop.paint(PaintRect::new(x, y, 1, 1), color);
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
        for region in regions {
            let Some(rect) = paint_rect(region).and_then(|rect| intersect(scope.clip, rect)) else {
                continue;
            };
            self.shade_cells(order, z_index, scope, rect, rgb, alpha);
        }
    }

    /// Composite `rgb` at `alpha` over each cell of `rect` and paint runs of equal cells.
    fn shade_cells(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        rect: PaintRect,
        rgb: Rgb,
        alpha: u8,
    ) {
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            let mut run: Option<(PaintRect, Rgb)> = None;
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                let cell = PaintRect::new(x, y, 1, 1);
                let shaded = shade(scope, self.backdrop.at(cell), rgb, alpha);
                if shaded.is_some_and(|shaded| shaded.unfaded) {
                    note_unfaded(&mut self.warnings, order);
                }
                let visible = shaded.map(|shaded| shaded.visible);
                if let Some(color) = visible {
                    self.backdrop.paint(cell, color);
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
