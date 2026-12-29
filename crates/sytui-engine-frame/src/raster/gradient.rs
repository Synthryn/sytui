//! Shaders and pixmaps of CSS gradients.

use tiny_skia::{LinearGradient, Point, Shader, SpreadMode, Transform};

use super::sk_color;
use crate::{GradientStop, PaintColor};

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::many_single_char_names,
    reason = "pixel extents are bounded by the admitted rectangle; channels are clamped to bytes; r/g/b/a/x/y are the usual pixel names"
)]
pub(super) fn conic_pixmap(
    (_, _, width, height): (f32, f32, f32, f32),
    from: u16,
    stops: &[GradientStop],
) -> Option<tiny_skia::Pixmap> {
    let (w, h) = (width.ceil() as u32, height.ceil() as u32);
    let mut pixmap = tiny_skia::Pixmap::new(w, h)?;
    let position = |stop: &GradientStop| f64::from(stop.position) / 10_000.0;
    let at = |t: f64| -> [f64; 4] {
        let channels = |c: PaintColor| [c.red, c.green, c.blue, c.alpha].map(f64::from);
        let Some(first) = stops.first() else { return [0.0; 4] };
        if t <= position(first) {
            return channels(first.color);
        }
        for pair in stops.windows(2) {
            if t <= position(&pair[1]) {
                let span = position(&pair[1]) - position(&pair[0]);
                let k = if span <= 0.0 { 1.0 } else { (t - position(&pair[0])) / span };
                let (a, b) = (channels(pair[0].color), channels(pair[1].color));
                return [0, 1, 2, 3].map(|i| a[i] + (b[i] - a[i]) * k);
            }
        }
        stops.last().map_or([0.0; 4], |last| channels(last.color))
    };
    for y in 0..h {
        for x in 0..w {
            let dx = f64::from(x) + 0.5 - f64::from(width) / 2.0;
            let dy = f64::from(y) + 0.5 - f64::from(height) / 2.0;
            let turn = (dx.atan2(-dy).to_degrees() - f64::from(from)).rem_euclid(360.0) / 360.0;
            let [r, g, b, a] = at(turn).map(|c| c.round().clamp(0.0, 255.0) as u8);
            let alpha = u16::from(a);
            let premul = |c: u8| ((u16::from(c) * alpha + 127) / 255) as u8;
            if let Some(pixel) =
                tiny_skia::PremultipliedColorU8::from_rgba(premul(r), premul(g), premul(b), a)
            {
                pixmap.pixels_mut()[(y * w + x) as usize] = pixel;
            }
        }
    }
    Some(pixmap)
}

fn gradient_stops(stops: &[GradientStop]) -> Vec<tiny_skia::GradientStop> {
    stops
        .iter()
        .map(|stop| {
            tiny_skia::GradientStop::new(f32::from(stop.position) / 10_000.0, sk_color(stop.color))
        })
        .collect()
}

pub(super) fn gradient_shader(
    start: Point,
    end: Point,
    stops: &[GradientStop],
) -> Option<Shader<'static>> {
    match stops {
        [] => None,
        [only] => Some(Shader::SolidColor(sk_color(only.color))),
        _ => LinearGradient::new(
            start,
            end,
            gradient_stops(stops),
            SpreadMode::Pad,
            Transform::identity(),
        ),
    }
}

/// A radial gradient centred on a box: a unit circle scaled to `radii`. CSS
/// `ellipse farthest-corner` has radii `width / sqrt 2` and `height / sqrt 2`.
pub(super) fn radial_gradient_shader(
    (x, y, width, height): (f32, f32, f32, f32),
    (radius_x, radius_y): (f32, f32),
    stops: &[GradientStop],
) -> Option<Shader<'static>> {
    match stops {
        [] => None,
        [only] => Some(Shader::SolidColor(sk_color(only.color))),
        _ => tiny_skia::RadialGradient::new(
            Point::zero(),
            0.0,
            Point::zero(),
            1.0,
            gradient_stops(stops),
            SpreadMode::Pad,
            Transform::from_row(radius_x, 0.0, 0.0, radius_y, x + width / 2.0, y + height / 2.0),
        ),
    }
}
