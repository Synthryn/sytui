//! Colours between two others: along a gradient and during a transition.
use super::{Col, Space, finish, hsl_to_srgb, mix, mix_hue, srgb, to_hsl};
use crate::style_css::value::{InterpolationSpace, Rgba};

fn from_rgba(c: Rgba) -> Col {
    let [r, g, b, a] = [c.r, c.g, c.b, c.a].map(|v| f64::from(v) / 255.0);
    srgb(r, g, b, a)
}

/// The colour a transition from `a` to `b` shows at `t`, mixed premultiplied in Oklab. An easing
/// curve may take `t` past the ends, which two opaque colours follow.
#[must_use]
pub fn transition_sample(a: Rgba, b: Rgba, t: f64) -> Rgba {
    let opaque = a.a == u8::MAX && b.a == u8::MAX;
    let t = if opaque { t } else { t.clamp(1e-6, 1.0 - 1e-6) };
    finish(mix(from_rgba(a), from_rgba(b), 1.0 - t, t, 1.0, Space::Oklab, "shorter"))
}

/// The colour at `t` between two gradient stops, mixed premultiplied in the gradient's space. `t`
/// stays just inside the ends, so a fully transparent end takes the hue of the visible one.
pub(in crate::style_css) fn gradient_sample(
    a: Rgba,
    b: Rgba,
    t: f64,
    space: InterpolationSpace,
    hue_method: &str,
) -> Rgba {
    let (a, b) = (from_rgba(a), from_rgba(b));
    let t = t.clamp(1e-6, 1.0 - 1e-6);
    let space = match space {
        InterpolationSpace::Srgb => Space::Srgb,
        InterpolationSpace::Oklab => Space::Oklab,
        InterpolationSpace::Oklch => Space::Oklch,
        InterpolationSpace::Hsl => {
            let (x, y) = (to_hsl(a), to_hsl(b));
            let hue = match (x[0].is_nan(), y[0].is_nan()) {
                (true, _) => y[0],
                (_, true) => x[0],
                _ => mix_hue(x[0], y[0], 1.0 - t, t, hue_method),
            };
            let alpha = a.alpha * (1.0 - t) + b.alpha * t;
            let part = |i: usize| {
                if alpha == 0.0 {
                    0.0
                } else {
                    (x[i] * a.alpha * (1.0 - t) + y[i] * b.alpha * t) / alpha
                }
            };
            let [r, g, b] = hsl_to_srgb([hue, part(1), part(2)]);
            return finish(srgb(r, g, b, alpha));
        }
    };
    finish(mix(a, b, 1.0 - t, t, 1.0, space, hue_method))
}
