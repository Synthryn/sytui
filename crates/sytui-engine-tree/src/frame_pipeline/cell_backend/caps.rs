//! Rounded ends for a filled box on cells: a one-row box ends in half blocks, a taller box
//! loses one quarter of each corner cell, both in the box colour over the colour behind the
//! box, so `rounded-*` rounds a background as the graphics route does. A corner takes a
//! quarter, never more: a smaller glyph would bite a whole cell out of the silhouette and a
//! stack of such boxes would read as a staircase. Block glyphs meet the fill with no seam; a
//! nerd-font cap would leave one wherever the font draws it smaller than the cell.

use super::{
    CornerRadii, FramePipelineError, Lowering, PaintColor, PaintRect, Rgb, Scope,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, composite_clip, intersect, mix,
    palette_style, rgb_background,
};

/// One cap cell, with the colour behind the box captured before the fill covers it.
pub(super) struct Cap {
    cell: PaintRect,
    glyph: char,
    behind: Option<Rgb>,
}

impl Lowering<'_> {
    /// The cells of `bounds` a rounded fill turns into caps, with what lies behind them.
    pub(super) fn caps(
        &self,
        order: u64,
        scope: &Scope,
        bounds: PaintRect,
        color: PaintColor,
        radii: CornerRadii,
    ) -> Vec<Cap> {
        let drawn = !radii.is_zero()
            && color.alpha > 0
            && bounds.width >= 2
            && !scope.pixels
            && !self.raster_orders.contains(&order)
            && !self.interiors.contains_key(&order);
        if !drawn {
            return Vec::new();
        }
        let (last_x, last_y) = (bounds.width - 1, bounds.height.saturating_sub(1));
        let at = |dx: u32, dy: u32| {
            PaintRect::new(
                bounds.x.saturating_add(i32::try_from(dx).unwrap_or(i32::MAX)),
                bounds.y.saturating_add(i32::try_from(dy).unwrap_or(i32::MAX)),
                1,
                1,
            )
        };
        // One row has no corners, only a left and a right end; taller boxes round each corner.
        let cells = if bounds.height == 1 {
            vec![
                (at(0, 0), '\u{2590}', radii.top_left > 0 || radii.bottom_left > 0),
                (at(last_x, 0), '\u{258c}', radii.top_right > 0 || radii.bottom_right > 0),
            ]
        } else {
            vec![
                (at(0, 0), '\u{259f}', radii.top_left > 0),
                (at(last_x, 0), '\u{2599}', radii.top_right > 0),
                (at(0, last_y), '\u{259c}', radii.bottom_left > 0),
                (at(last_x, last_y), '\u{259b}', radii.bottom_right > 0),
            ]
        };
        cells
            .into_iter()
            .filter(|(cell, _, round)| *round && intersect(scope.clip, *cell) == Some(*cell))
            .map(|(cell, glyph, _)| Cap { cell, glyph, behind: self.outside(cell, glyph) })
            .collect()
    }

    /// The colour beyond the rounded end `glyph` at `cell`. A box nested flush in a rounded one
    /// (a switch thumb in its track) ends on the same glyph and shares the outer box's outside,
    /// not the outer fill: otherwise the track's end shows through the thumb's.
    fn outside(&self, cell: PaintRect, glyph: char) -> Option<Rgb> {
        let shown = self.backdrop.at(cell);
        match self.cap_cells.get(&(cell.x, cell.y)) {
            Some(&(outer, fill, outside)) if outer == glyph && Some(fill) == shown => outside,
            _ => shown,
        }
    }

    /// Draw `caps` of the box at `bounds` over the fill just painted in `color`.
    pub(super) fn draw_caps(
        &mut self,
        order: u64,
        z_index: i32,
        bounds: PaintRect,
        color: PaintColor,
        caps: Vec<Cap>,
    ) -> Result<(), FramePipelineError> {
        for Cap { cell, glyph, behind } in caps {
            // A translucent fill shows as itself over what is behind the cap.
            let ink = match behind {
                Some(behind) if color.alpha < u8::MAX => {
                    let (red, green, blue) =
                        mix((color.red, color.green, color.blue), behind, color.alpha);
                    palette_style(None, PaintColor::rgb(red, green, blue), false, self.depth)
                }
                _ => palette_style(color.palette, color, false, self.depth),
            };
            let style = behind.map_or_else(
                || TextStyle::new(crate::COMPACT_STYLE_MARKER),
                |behind| rgb_background(behind, self.depth),
            );
            if let Some(fill) = self.backdrop.at(cell) {
                self.cap_cells.insert((cell.x, cell.y), (glyph, fill, behind));
            }
            let layer = super::layer_of(self.sidecar, order);
            let run = TextRun::new(glyph.to_string(), ink)?;
            let frame = TextRunBuffer::new(&[run], self.profile)?
                .layout(1, TextLayoutOptions::default())?;
            let clip = composite_clip(cell);
            // The raised copy outranks a blank the box's own text leaves in the cell.
            let [at_box, raised] = [order, u64::MAX].map(|paint_order| {
                vec![
                    self.background_surface(paint_order, z_index, cell, style),
                    crate::PaintSurface::new(frame.clone(), layer, paint_order)
                        .with_z_index(z_index)
                        .with_origin(cell.x, cell.y)
                        .with_clip(clip),
                ]
            });
            self.caps_drawn.push(super::DrawnCap { cell, bounds, order, z_index, at_box, raised });
        }
        Ok(())
    }
}
