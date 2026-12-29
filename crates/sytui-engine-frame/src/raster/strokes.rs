//! Dashed, dotted and double borders: a ring around a box, or one side of it.

use tiny_skia::{FillRule, Mask, Paint, PathBuilder, Stroke, StrokeDash, Transform};

use super::{
    FramePipelineError, RasterCanvas, coord, corner_coords, inset_corners, push_rounded_rect,
    rounded_rect_path, rounded_ring_path, sk_color,
};
use sytui_engine_paint::{BorderLineStyle, RoundedRect};

impl RasterCanvas {
    /// Fill a ring whose sides differ in width or colour: the inner corner radii are the outer
    /// ones less the widths of the two sides that meet there.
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
        let radii = corner_coords(rect.radii);
        let mut builder = PathBuilder::new();
        if push_rounded_rect(&mut builder, (x, y, width, height), radii).is_none() {
            return Ok(());
        }
        let inner = (x + left, y + top, width - left - right, height - top - bottom);
        if inner.2 > 0.0 && inner.3 > 0.0 {
            let corners = inset_corners(radii, [top, right, bottom, left]);
            if push_rounded_rect(&mut builder, inner, corners).is_none() {
                return Ok(());
            }
        }
        let mut paint = Paint::default();
        paint.set_color(sk_color(rect.fill));
        paint.anti_alias = true;
        let Some(path) = builder.finish() else { return Ok(()) };
        let wedges;
        let mask = if rect.sides == [true; 4] {
            mask
        } else {
            let Some(region) =
                side_wedges((x, y, width, height), [top, right, bottom, left], rect.sides)
            else {
                return Ok(());
            };
            let Some(mut covered) = Mask::new(self.pixmap.width(), self.pixmap.height()) else {
                return Ok(());
            };
            covered.fill_path(&region, FillRule::Winding, true, Transform::identity());
            if let Some(clip) = mask {
                for (value, clip) in covered.data_mut().iter_mut().zip(clip.data()) {
                    *value = super::multiply(*value, *clip);
                }
            }
            wedges = covered;
            Some(&wedges)
        };
        self.pixmap.fill_path(&path, &paint, FillRule::EvenOdd, Transform::identity(), mask);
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
                    fill(rounded_rect_path(strip, [(0.0, 0.0); 4]), FillRule::Winding);
                }
                return Ok(());
            }
            fill(rounded_ring_path((x, y, width, height), radii, line), FillRule::EvenOdd);
            // Without a gap the two lines are one: painted twice, a translucent border darkens.
            if gap <= 0.0 {
                return Ok(());
            }
            let inner = (x + gap, y + gap, width - 2.0 * gap, height - 2.0 * gap);
            let radii = inset_corners(radii, [gap; 4]);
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
                inset_corners(radii, [half; 4]),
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

/// The parts of a box that belong to the painted `sides`. A side meets its neighbour on the line
/// from their shared outer corner through the inner corner, carried on to the middle of the box,
/// so a ring rounder than its widths is still shared between all four.
fn side_wedges(
    (x, y, width, height): (f32, f32, f32, f32),
    [top, right, bottom, left]: [f32; 4],
    sides: [bool; 4],
) -> Option<tiny_skia::Path> {
    let (end_x, end_y) = (x + width, y + height);
    let middle = (x + width / 2.0, y + height / 2.0);
    // Where the line from a corner, `across` in per `down`, first reaches a middle line.
    let split = |(corner_x, corner_y): (f32, f32), (toward_x, toward_y), across: f32, down: f32| {
        let mut reach = f32::INFINITY;
        if across > 0.0 {
            reach = reach.min(width / 2.0 / across);
        }
        if down > 0.0 {
            reach = reach.min(height / 2.0 / down);
        }
        if reach.is_finite() {
            (corner_x + toward_x * across * reach, corner_y + toward_y * down * reach)
        } else {
            middle
        }
    };
    let corners = [(x, y), (end_x, y), (end_x, end_y), (x, end_y)];
    let splits = [
        split(corners[0], (1.0, 1.0), left, top),
        split(corners[1], (-1.0, 1.0), right, top),
        split(corners[2], (-1.0, -1.0), right, bottom),
        split(corners[3], (1.0, -1.0), left, bottom),
    ];
    let mut builder = PathBuilder::new();
    for (side, painted) in sides.into_iter().enumerate() {
        if !painted {
            continue;
        }
        let next = (side + 1) % 4;
        builder.move_to(corners[side].0, corners[side].1);
        builder.line_to(corners[next].0, corners[next].1);
        builder.line_to(splits[next].0, splits[next].1);
        builder.line_to(middle.0, middle.1);
        builder.line_to(splits[side].0, splits[side].1);
        builder.close();
    }
    builder.finish()
}
