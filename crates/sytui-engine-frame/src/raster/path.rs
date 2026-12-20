use super::{
    FillRule, FramePipelineError, Mask, Paint, PathBuilder, RasterCanvas, Rect, Transform, coord,
    multiply, raster_error, sk_color,
};
use crate::{Path as VectorPath, PathCap, PathCommand, PathFillRule, PathJoin};
use tiny_skia::Point;

/// Short cubics keep tiny-skia's stroker accurate: its offset-curve approximation of a long
/// thin arc bulges past the ring (a spurious stub on a closed circle icon), so cut each cubic.
const CUBIC_PIECES: u8 = 16;

fn cubic_pieces(builder: &mut PathBuilder, mut rest: [Point; 4]) {
    let mix =
        |a: Point, b: Point, t: f32| Point::from_xy(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t);
    for piece in (1..=CUBIC_PIECES).rev() {
        // Split `rest` at 1/piece: the head is emitted, the tail carries on.
        let t = 1.0 / f32::from(piece);
        let [p0, p1, p2, p3] = rest;
        let (ab, bc, cd) = (mix(p0, p1, t), mix(p1, p2, t), mix(p2, p3, t));
        let (abc, bcd) = (mix(ab, bc, t), mix(bc, cd, t));
        let mid = mix(abc, bcd, t);
        builder.cubic_to(ab.x, ab.y, abc.x, abc.y, mid.x, mid.y);
        rest = [mid, bcd, cd, p3];
    }
}

impl RasterCanvas {
    pub(super) fn draw_path(
        &mut self,
        node: &VectorPath,
        scope: Option<&Mask>,
    ) -> Result<(), FramePipelineError> {
        node.validate().map_err(|error| raster_error(error.to_string()))?;
        let mut builder = PathBuilder::new();
        let unit = |v: i32| coord(v) / 256.0;
        for command in &node.commands {
            match *command {
                PathCommand::MoveTo(x, y) => builder.move_to(unit(x), unit(y)),
                PathCommand::LineTo(x, y) => builder.line_to(unit(x), unit(y)),
                PathCommand::QuadTo(a, b, c, d) => {
                    builder.quad_to(unit(a), unit(b), unit(c), unit(d));
                }
                PathCommand::CubicTo(control1_x, control1_y, control2_x, control2_y, x, y) => {
                    let start = builder.last_point().unwrap_or(Point::zero());
                    let points = [
                        start,
                        Point::from_xy(unit(control1_x), unit(control1_y)),
                        Point::from_xy(unit(control2_x), unit(control2_y)),
                        Point::from_xy(unit(x), unit(y)),
                    ];
                    cubic_pieces(&mut builder, points);
                }
                PathCommand::Close => builder.close(),
            }
        }
        let Some(path) = builder.finish() else { return Ok(()) };
        let local = self.local(node.bounds)?;
        let transform = Transform::from_translate(local.0, local.1);
        // The reserved box is also the ink boundary, so strokes cannot escape
        // the footprint used by promotion, damage and cell fallback.
        let Some(rect) = Rect::from_xywh(local.0, local.1, local.2, local.3) else { return Ok(()) };
        let mut mask = Mask::new(self.bounds.width, self.bounds.height)
            .ok_or_else(|| raster_error("path mask allocation failed"))?;
        mask.fill_path(
            &PathBuilder::from_rect(rect),
            FillRule::Winding,
            true,
            Transform::identity(),
        );
        if let Some(scope) = scope {
            for (target, source) in mask.data_mut().iter_mut().zip(scope.data()) {
                *target = multiply(*target, *source);
            }
        }
        let mut paint = Paint { anti_alias: true, ..Paint::default() };
        if let Some(fill) = node.fill {
            paint.set_color(sk_color(fill.color));
            let rule = match fill.rule {
                PathFillRule::NonZero => FillRule::Winding,
                PathFillRule::EvenOdd => FillRule::EvenOdd,
            };
            self.pixmap.fill_path(&path, &paint, rule, transform, Some(&mask));
        }
        if let Some(stroke) = node.stroke.filter(|stroke| stroke.width > 0) {
            paint.set_color(sk_color(stroke.color));
            let stroke = tiny_skia::Stroke {
                width: unit(stroke.width),
                miter_limit: unit(stroke.miter_limit),
                line_cap: match stroke.cap {
                    PathCap::Butt => tiny_skia::LineCap::Butt,
                    PathCap::Round => tiny_skia::LineCap::Round,
                    PathCap::Square => tiny_skia::LineCap::Square,
                },
                line_join: match stroke.join {
                    PathJoin::Miter => tiny_skia::LineJoin::Miter,
                    PathJoin::Round => tiny_skia::LineJoin::Round,
                    PathJoin::Bevel => tiny_skia::LineJoin::Bevel,
                },
                ..tiny_skia::Stroke::default()
            };
            self.pixmap.stroke_path(&path, &paint, &stroke, transform, Some(&mask));
        }
        Ok(())
    }
}
