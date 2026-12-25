//! Surfaces drawn under the cells, and the text, custom and summary content of leaf nodes.

use super::{
    AnsiColorDepth, CustomPaintCellFallback, CustomPaintFallback, FramePipelineError, Lowering,
    NativeTextAnchor, PaintColor, PaintRect, PaintSurface, Rgb, Scope, TextExtent, TextFrame,
    TextLayoutOptions, TextRun, TextRunBuffer, TextStyle, Veil, composite_clip, intersect,
    layer_of, layout_rect, rgb_background, rgb_foreground, within,
};

impl Lowering<'_> {
    /// Paint each cell of `rect` with the color already behind it, in runs of equal cells.
    pub(super) fn keep_behind(&mut self, order: u64, z_index: i32, rect: PaintRect) {
        for row in 0..rect.height {
            let y = rect.y.saturating_add(i32::try_from(row).unwrap_or(i32::MAX));
            let mut run: Option<(PaintRect, Option<Rgb>)> = None;
            for column in 0..rect.width {
                let x = rect.x.saturating_add(i32::try_from(column).unwrap_or(i32::MAX));
                let cell = PaintRect::new(x, y, 1, 1);
                let behind = self.backdrop.at(cell);
                run = match run {
                    Some((cells, color)) if color == behind => {
                        Some((PaintRect::new(cells.x, y, cells.width + 1, 1), color))
                    }
                    previous => {
                        if let Some((cells, color)) = previous {
                            self.push_behind(order, z_index, cells, color);
                        }
                        Some((cell, behind))
                    }
                };
            }
            if let Some((cells, color)) = run {
                self.push_behind(order, z_index, cells, color);
            }
        }
    }

    pub(super) fn push_behind(
        &mut self,
        order: u64,
        z_index: i32,
        rect: PaintRect,
        behind: Option<Rgb>,
    ) {
        let style = behind.map_or_else(
            || TextStyle::new(crate::COMPACT_STYLE_MARKER),
            |behind| rgb_background(behind, self.depth),
        );
        self.push_background(order, z_index, rect, style);
    }

    /// Fade the glyphs of the text cells painted before this translucent fill. With an image
    /// drawing the fill the glyphs would stay bright, as images sit below them; without one
    /// (`background`) the cell backgrounds fade too, so the page keeps its text under the fill.
    pub(super) fn push_veil(
        &mut self,
        order: u64,
        z_index: i32,
        rect: PaintRect,
        color: PaintColor,
        background: bool,
    ) {
        if self.depth == AnsiColorDepth::Monochrome {
            return;
        }
        let veil = Veil {
            bounds: layout_rect(rect),
            color: (color.red, color.green, color.blue),
            alpha: u8::MAX - color.alpha,
            depth: self.depth,
            background,
            defaults: self.defaults,
        };
        self.surfaces.push(
            PaintSurface::new(self.empty.clone(), layer_of(self.sidecar, order), order)
                .with_z_index(z_index)
                .with_origin(rect.x, rect.y)
                .with_veil(veil),
        );
    }

    pub(super) fn push_background(
        &mut self,
        order: u64,
        z_index: i32,
        rect: PaintRect,
        style: TextStyle,
    ) {
        let surface = self.background_surface(order, z_index, rect, style);
        self.surfaces.push(surface);
    }

    pub(super) fn background_surface(
        &self,
        order: u64,
        z_index: i32,
        rect: PaintRect,
        style: TextStyle,
    ) -> PaintSurface {
        let clip = composite_clip(rect);
        PaintSurface::new(self.empty.clone(), layer_of(self.sidecar, order), order)
            .with_z_index(z_index)
            .with_origin(rect.x, rect.y)
            .with_clip(clip)
            .with_background(layout_rect(rect), style)
            .with_background_clip(clip)
    }

    pub(super) fn text(&mut self, anchor: &NativeTextAnchor, scope: &Scope) {
        let order = anchor.stacking.order;

        let Some(frame) = self.sidecar.text(order) else { return };
        let frame = frame.clone();
        let mut bounds = anchor.bounds;
        if self.sidecar.is_overflowing(order) {
            // A fallback line is one grapheme per cell, wider than the shaped box it replaces;
            // the scope's clip still bounds it.
            bounds.width = bounds.width.max(u32::try_from(frame.columns()).unwrap_or(u32::MAX));
        }
        self.push_text(order, anchor.stacking.z_index, scope, bounds, frame);
    }

    pub(super) fn push_text(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        bounds: PaintRect,
        frame: TextFrame,
    ) {
        // Text never paints outside the anchor's box, however the frame wrapped.
        let Some(clip) = intersect(scope.clip, bounds) else { return };
        let laid = PaintRect::new(
            bounds.x,
            bounds.y,
            u32::try_from(frame.columns()).unwrap_or(u32::MAX),
            u32::try_from(frame.rows()).unwrap_or(u32::MAX),
        );
        if let Some(cells) = intersect(clip, laid) {
            self.text_extents.push(TextExtent { cells, order, z_index });
        }
        let mut surface = PaintSurface::new(frame, layer_of(self.sidecar, order), order)
            .with_z_index(z_index)
            .with_origin(bounds.x, bounds.y)
            .with_clip(composite_clip(clip));
        if self.raster_orders.contains(&order) {
            self.note_box(order, bounds);
            // The image draws the box's fill and rounds its corners; a cell background of the
            // same colour would square the corner cell the text sits in.
            surface = surface.with_fill_hidden();
        }
        if self.raster_boxes.iter().any(|raster| within(bounds, *raster)) {
            surface = surface.with_inverse_hidden();
        }
        let concealed = self.raster_text.contains(&order);
        if concealed {
            // The surface draws the glyphs; the cells keep the text so
            // selection, copy and the native frame still read it.
            surface = surface.with_concealed();
        }
        // A group that is one image holds the background of its text, at the group's
        // opacity; a glyph the cells draw above it takes the faded colour itself. Over
        // an unknown backdrop the alpha is whole and only the background goes.
        if scope.pixels || (scope.in_group() && !concealed) {
            surface = surface.with_fade(crate::Fade {
                backdrop: scope.base.unwrap_or_default(),
                alpha: scope.alpha,
                depth: self.depth,
                background: !scope.pixels,
                foreground: self.defaults.foreground,
            });
        }
        self.surfaces.push(surface);
    }

    /// Lower a custom paint node to the cell fallback its author declared, or
    /// to a one-line semantic summary when it declared none.
    pub(super) fn custom(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &mut Scope,
        custom: &crate::CustomPaintNode,
    ) -> Result<(), FramePipelineError> {
        let bounds = custom.bounds();
        let scope_clip = custom.clip().map_or(Some(scope.clip), |clip| intersect(scope.clip, clip));
        let Some(clip) = scope_clip else { return Ok(()) };
        let scope_here = Scope { clip, ..*scope };
        match custom.registration().fallback() {
            Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Solid { color })) => {
                let mut inner = scope_here;
                self.fill(order, z_index, &mut inner, bounds, *color);
                Ok(())
            }
            Some(CustomPaintFallback::Cell(CustomPaintCellFallback::Text {
                text,
                foreground,
                background,
            })) => {
                let mut style =
                    rgb_foreground((foreground.red, foreground.green, foreground.blue), self.depth);
                if background.alpha == u8::MAX {
                    let background = rgb_background(
                        (background.red, background.green, background.blue),
                        self.depth,
                    );
                    style = TextStyle::new(style.id() | background.id());
                }
                self.summary(order, z_index, &scope_here, bounds, text, style)
            }
            Some(CustomPaintFallback::Unsupported { .. }) | None => {
                let semantics = custom.semantics();
                let summary = match semantics.value() {
                    Some(value) => format!("{}: {value}", semantics.label()),
                    None => semantics.label().to_owned(),
                };
                if summary.is_empty() {
                    return Ok(());
                }
                self.summary(order, z_index, &scope_here, bounds, &summary, TextStyle::default())
            }
        }
    }

    pub(super) fn summary(
        &mut self,
        order: u64,
        z_index: i32,
        scope: &Scope,
        bounds: PaintRect,
        text: &str,
        style: TextStyle,
    ) -> Result<(), FramePipelineError> {
        if bounds.width == 0 || bounds.height == 0 || text.is_empty() {
            return Ok(());
        }
        let run = TextRun::new(text, style)?;
        let width = usize::try_from(bounds.width).unwrap_or(usize::MAX);
        let frame = TextRunBuffer::new(&[run], self.profile)?
            .layout(width, TextLayoutOptions::default())?;
        self.push_text(order, z_index, scope, bounds, frame);
        Ok(())
    }
}
