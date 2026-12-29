//! Dashed, dotted and double borders: a ring around a box, or one side of it.

use tiny_skia::{FillRule, Mask, Paint, PathBuilder, Stroke, StrokeDash, Transform};

use super::{
    FramePipelineError, RasterCanvas, coord, corner_coords, push_elliptic_rect, push_rounded_rect,
    rounded_rect_path, rounded_ring_path, sk_color,
};
use sytui_engine_paint::{BorderLineStyle, RoundedRect};

impl RasterCanvas {
    /// Fill a ring whose sides differ in width: the inner corner radii are the outer ones less
    /// the widths of the two sides that meet there.
    pub(super) fn fill_uneven_ring(
        &mut self,
        rect: &RoundedRect,
        widths: [u32; 4],
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        if rect.fill.alpha == 0 {
            return Ok(());
        }
        let (x, y, width, height) = self.local(rect.bounds)?;
        let [top, right, bottom, left] = widths.map(coord);
        let radii = corner_coords(rect.radii)
            .map(|radius| radius.min(width / 2.0).min(height / 2.0).max(0.0));
        let mut builder = PathBuilder::new();
        if push_rounded_rect(&mut builder, (x, y, width, height), radii).is_none() {
            return Ok(());
        }
        let inner = (x + left, y + top, width - left - right, height - top - bottom);
        if inner.2 > 0.0 && inner.3 > 0.0 {
            let [tl, tr, br, bl] = radii;
            let corners = [
                (tl - left, tl - top),
                (tr - right, tr - top),
                (br - right, br - bottom),
                (bl - left, bl - bottom),
            ];
            if push_elliptic_rect(&mut builder, inner, corners).is_none() {
                return Ok(());
            }
        }
        let mut paint = Paint::default();
        paint.set_color(sk_color(rect.fill));
        paint.anti_alias = true;
        if let Some(path) = builder.finish() {
            self.pixmap.fill_path(&path, &paint, FillRule::EvenOdd, Transform::identity(), mask);
        }
        Ok(())
    }

    /// Draw a border that is not one solid fill. `stroke` of zero means `rect` is one side of a
    /// border, whose short edge is the line's width.
    pub(super) fn draw_line_style(
        &mut self,
        rect: &RoundedRect,
        mask: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        if rect.fill.alpha == 0 {
            return Ok(());
        }
        let (x, y, width, height) = self.local(rect.bounds)?;
        let across = width >= height;
        let thickness = if rect.stroke == 0 { width.min(height) } else { coord(rect.stroke) };
        let radii = corner_coords(rect.radii);
        let mut paint = Paint::default();
        paint.set_color(sk_color(rect.fill));
        paint.anti_alias = true;
        let mut fill = |path: Option<tiny_skia::Path>, rule| {
            if let Some(path) = path {
                self.pixmap.fill_path(&path, &paint, rule, Transform::identity(), mask);
            }
        };
        if rect.line_style == BorderLineStyle::Double {
            // Two lines of a third of the width each; under 3 pixels there is no gap to keep.
            let line = (thickness / 3.0).floor();
            let line = if line < 1.0 { thickness } else { line };
            let gap = thickness - line;
            if rect.stroke == 0 {
                let offsets: &[f32] = if gap > 0.0 { &[0.0, gap] } else { &[0.0] };
                for &offset in offsets {
                    let strip = if across {
                        (x, y + offset, width, line)
                    } else {
                        (x + offset, y, line, height)
                    };
                    fill(rounded_rect_path(strip, [0.0; 4]), FillRule::Winding);
                }
                return Ok(());
            }
            fill(rounded_ring_path((x, y, width, height), radii, line), FillRule::EvenOdd);
            // Without a gap the two lines are one: painted twice, a translucent border darkens.
            if gap <= 0.0 {
                return Ok(());
            }
            let inner = (x + gap, y + gap, width - 2.0 * gap, height - 2.0 * gap);
            let radii = radii.map(|radius| (radius - gap).max(0.0));
            fill(rounded_ring_path(inner, radii, line), FillRule::EvenOdd);
            return Ok(());
        }
        // Dashes three widths long, dots one width square, each followed by as much space.
        let length = match rect.line_style {
            BorderLineStyle::Dashed => 3.0 * thickness,
            _ => thickness,
        };
        let half = thickness / 2.0;
        let path = if rect.stroke == 0 {
            let mut line = PathBuilder::new();
            if across {
                line.move_to(x, y + half);
                line.line_to(x + width, y + half);
            } else {
                line.move_to(x + half, y);
                line.line_to(x + half, y + height);
            }
            line.finish()
        } else {
            rounded_rect_path(
                (x + half, y + half, width - thickness, height - thickness),
                radii.map(|radius| (radius - half).max(0.0)),
            )
        };
        let stroke = Stroke {
            width: thickness,
            dash: StrokeDash::new(vec![length, length], 0.0),
            ..Stroke::default()
        };
        if let Some(path) = path {
            self.pixmap.stroke_path(&path, &paint, &stroke, Transform::identity(), mask);
        }
        Ok(())
    }
}
