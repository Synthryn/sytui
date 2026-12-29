use super::{
    AnsiColorDepth, CellSidecar, CompositeClip, GradientStop, LayoutRect, PaintColor, PaintRect,
    Rgb, TextStyle, VisualLayer,
};

pub(super) fn rgb_background(color: Rgb, depth: AnsiColorDepth) -> TextStyle {
    crate::compact_rgb_style(color.0, color.1, color.2, true, depth)
}

pub(super) fn rgb_foreground(color: Rgb, depth: AnsiColorDepth) -> TextStyle {
    crate::compact_rgb_style(color.0, color.1, color.2, false, depth)
}

pub(super) fn mul255(left: u8, right: u8) -> u8 {
    u8::try_from((u16::from(left) * u16::from(right) + 127) / 255).unwrap_or(u8::MAX)
}

pub(super) fn layer_of(sidecar: &CellSidecar, order: u64) -> VisualLayer {
    sidecar.overlay_layer(order).unwrap_or(VisualLayer::Content)
}

/// A terminal cell is about twice as tall as wide; conic angles are measured in square pixels.
const CELL_ASPECT: f64 = 2.0;

/// The gradient color at the center of cell `(x, y)`.
pub(super) fn sample_gradient(gradient: &crate::Gradient, x: i32, y: i32) -> [u8; 4] {
    let bounds = gradient.bounds;
    let fraction = |cell: i32, origin: i32, length: u32| {
        (f64::from(cell - origin) + 0.5) / f64::from(length.max(1))
    };
    sample_gradient_at(
        gradient,
        fraction(x, bounds.x, bounds.width),
        fraction(y, bounds.y, bounds.height),
    )
}

/// The gradient color at a point given as fractions of its bounds.
pub(super) fn sample_gradient_at(gradient: &crate::Gradient, across: f64, down: f64) -> [u8; 4] {
    let bounds = gradient.bounds;
    let px = f64::from(bounds.x) + across * f64::from(bounds.width);
    let py = f64::from(bounds.y) + down * f64::from(bounds.height);
    let t = match gradient.shape {
        crate::GradientShape::Radial => {
            // A centered ellipse reaching the farthest corners, as CSS does.
            let reach = std::f64::consts::SQRT_2 / 2.0;
            let dx = (across - 0.5) / reach;
            let dy = (down - 0.5) / reach;
            dx.hypot(dy)
        }
        crate::GradientShape::Ellipse { radius_x, radius_y } => {
            let dx = (across - 0.5) * f64::from(bounds.width) / f64::from(radius_x.max(1));
            let dy = (down - 0.5) * f64::from(bounds.height) / f64::from(radius_y.max(1));
            dx.hypot(dy)
        }
        crate::GradientShape::Conic { from } => {
            // Clockwise turns from straight up; cells are not square, so the angle is taken
            // in the box's own proportions (a CSS conic gradient measures in pixels).
            let dx = (across - 0.5) * f64::from(bounds.width);
            let dy = (down - 0.5) * f64::from(bounds.height) * CELL_ASPECT;
            let turn = dx.atan2(-dy).to_degrees() - f64::from(from);
            turn.rem_euclid(360.0) / 360.0
        }
        crate::GradientShape::Line => {
            let (sx, sy) = (f64::from(gradient.start.x), f64::from(gradient.start.y));
            let (ex, ey) = (f64::from(gradient.end.x), f64::from(gradient.end.y));
            let (lx, ly) = (ex - sx, ey - sy);
            let length = lx * lx + ly * ly;
            if length == 0.0 { 0.0 } else { ((px - sx) * lx + (py - sy) * ly) / length }
        }
    };
    // Past the last stop the gradient takes its colour, so `t` is not clamped to the line.
    stop_color(&gradient.stops, t)
}

/// Interpolate the stops at `t` in `0.0..=1.0`, channel by channel.
fn stop_color(stops: &[GradientStop], t: f64) -> [u8; 4] {
    let position = |stop: &GradientStop| f64::from(stop.position) / 10_000.0;
    let channels =
        |color: PaintColor| [color.red, color.green, color.blue, color.alpha].map(f64::from);
    let Some(first) = stops.first() else { return [0; 4] };
    if t <= position(first) {
        return channels(first.color).map(round_channel);
    }
    for pair in stops.windows(2) {
        let (before, after) = (&pair[0], &pair[1]);
        if t <= position(after) {
            let span = position(after) - position(before);
            let fraction = if span <= 0.0 { 1.0 } else { (t - position(before)) / span };
            let (low, high) = (channels(before.color), channels(after.color));
            return [0, 1, 2, 3].map(|i| round_channel(low[i] + (high[i] - low[i]) * fraction));
        }
    }
    stops.last().map_or([0; 4], |last| channels(last.color).map(round_channel))
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value is clamped to a channel's range first"
)]
fn round_channel(value: f64) -> u8 {
    value.round().clamp(0.0, 255.0) as u8
}

/// Left, top, right and bottom cell edges; exclusive on the right and bottom.
pub(super) type Edges = (i64, i64, i64, i64);

pub(super) fn edges(rect: PaintRect) -> Edges {
    let (x, y) = (i64::from(rect.x), i64::from(rect.y));
    (x, y, x + i64::from(rect.width), y + i64::from(rect.height))
}

pub(super) fn paint_rect((left, top, right, bottom): Edges) -> Option<PaintRect> {
    Some(PaintRect::new(
        i32::try_from(left).ok()?,
        i32::try_from(top).ok()?,
        u32::try_from(right - left).ok()?,
        u32::try_from(bottom - top).ok()?,
    ))
}

/// The part of `outer` that `hole` leaves uncovered, as disjoint non-empty rectangles.
pub(super) fn surround(outer: Edges, hole: Edges) -> Vec<Edges> {
    let (left, top, right, bottom) = outer;
    let hole = (hole.0.max(left), hole.1.max(top), hole.2.min(right), hole.3.min(bottom));
    let parts = if hole.0 >= hole.2 || hole.1 >= hole.3 {
        vec![outer]
    } else {
        vec![
            (left, top, right, hole.1),
            (left, hole.3, right, bottom),
            (left, hole.1, hole.0, hole.3),
            (hole.2, hole.1, right, hole.3),
        ]
    };
    parts.into_iter().filter(|(left, top, right, bottom)| left < right && top < bottom).collect()
}

pub(super) fn composite_clip(clip: PaintRect) -> CompositeClip {
    CompositeClip::new(clip.x, clip.y, clip.width, clip.height)
}

pub(super) fn layout_rect(rect: PaintRect) -> LayoutRect {
    LayoutRect { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
}

pub(super) fn intersect(left: PaintRect, right: PaintRect) -> Option<PaintRect> {
    let end = |origin: i32, length: u32| i64::from(origin) + i64::from(length);
    let x = left.x.max(right.x);
    let y = left.y.max(right.y);
    let right_edge = end(left.x, left.width).min(end(right.x, right.width));
    let bottom_edge = end(left.y, left.height).min(end(right.y, right.height));
    if right_edge <= i64::from(x) || bottom_edge <= i64::from(y) {
        return None;
    }
    Some(PaintRect::new(
        x,
        y,
        u32::try_from(right_edge - i64::from(x)).ok()?,
        u32::try_from(bottom_edge - i64::from(y)).ok()?,
    ))
}

/// Whether `inner` lies entirely inside `outer`.
pub(super) fn within(inner: PaintRect, outer: PaintRect) -> bool {
    let end = |origin: i32, length: u32| i64::from(origin) + i64::from(length);
    inner.x >= outer.x
        && inner.y >= outer.y
        && end(inner.x, inner.width) <= end(outer.x, outer.width)
        && end(inner.y, inner.height) <= end(outer.y, outer.height)
}
