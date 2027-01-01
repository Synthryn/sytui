#![expect(
    clippy::many_single_char_names,
    clippy::unreadable_literal,
    reason = "colour-space math and the CSS named-colour table keep their published notation"
)]
//! CSS colour parsing (named, hex, rgb, hsl, oklab, oklch, color-mix, currentColor).
//!
//! Gamut mapping follows CSS Color 4 (`OKLCH` chroma reduction with a local clip); the matrices
//! are Björn Ottosson's published `OKLab` definition.
use super::{
    tokens::Tok,
    value::{Color, InterpolationSpace, Res, Rgba, invalid, unsupported},
};

/// Colour in an interpolation space; sRGB is gamma encoded and unclamped.
#[derive(Clone, Copy, Debug)]
struct Col {
    space: Space,
    /// Three components; `NAN` is a missing component (`none`) or a powerless hue.
    c: [f64; 3],
    /// `NAN` when written as `none`.
    alpha: f64,
}

/// A missing component counts as zero everywhere except while two colours are interpolated.
fn present(v: f64) -> f64 {
    if v.is_nan() { 0.0 } else { v }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Space {
    Srgb,
    Oklab,
    Oklch,
}

enum Parsed {
    Col(Col),
    Current(f64),
    /// A terminal colour: it has no channels here, so nothing can mix or fade it.
    Terminal(Color),
}

fn linearize(v: f64) -> f64 {
    let a = v.abs();
    let l = if a <= 0.040_45 { a / 12.92 } else { ((a + 0.055) / 1.055).powf(2.4) };
    l.copysign(v)
}

fn delinearize(v: f64) -> f64 {
    let a = v.abs();
    let g = if a <= 0.003_130_8 { a * 12.92 } else { 1.055 * a.powf(1.0 / 2.4) - 0.055 };
    g.copysign(v)
}

fn lin_to_oklab([r, g, b]: [f64; 3]) -> [f64; 3] {
    let l = (0.412_221_470_8 * r + 0.536_332_536_3 * g + 0.051_445_992_9 * b).cbrt();
    let m = (0.211_903_498_2 * r + 0.680_699_545_1 * g + 0.107_396_956_6 * b).cbrt();
    let s = (0.088_302_461_9 * r + 0.281_718_837_6 * g + 0.629_978_700_5 * b).cbrt();
    [
        0.210_454_255_3 * l + 0.793_617_785_0 * m - 0.004_072_046_8 * s,
        1.977_998_495_1 * l - 2.428_592_205_0 * m + 0.450_593_709_9 * s,
        0.025_904_037_1 * l + 0.782_771_766_2 * m - 0.808_675_766_0 * s,
    ]
}

fn oklab_to_lin([lightness, a, b]: [f64; 3]) -> [f64; 3] {
    let l = (lightness + 0.396_337_777_4 * a + 0.215_803_757_3 * b).powi(3);
    let m = (lightness - 0.105_561_345_8 * a - 0.063_854_172_8 * b).powi(3);
    let s = (lightness - 0.089_484_177_5 * a - 1.291_485_548_0 * b).powi(3);
    [
        4.076_741_662_1 * l - 3.307_711_591_3 * m + 0.230_969_929_2 * s,
        -1.268_438_004_6 * l + 2.609_757_401_1 * m - 0.341_319_396_5 * s,
        -0.004_196_086_3 * l - 0.703_418_614_7 * m + 1.707_614_701_0 * s,
    ]
}

fn to_oklab(col: Col) -> [f64; 3] {
    let c = col.c.map(present);
    match col.space {
        Space::Oklab => c,
        Space::Oklch => {
            let hue = c[2].to_radians();
            [c[0], c[1] * hue.cos(), c[1] * hue.sin()]
        }
        Space::Srgb => lin_to_oklab(c.map(linearize)),
    }
}

fn to_oklch(col: Col) -> [f64; 3] {
    if col.space == Space::Oklch {
        return col.c;
    }
    let [l, a, b] = to_oklab(col);
    let chroma = a.hypot(b);
    let hue = if chroma < 1e-4 { f64::NAN } else { b.atan2(a).to_degrees().rem_euclid(360.0) };
    [l, chroma, hue]
}

fn to_srgb(col: Col) -> [f64; 3] {
    match col.space {
        Space::Srgb => col.c.map(present),
        _ => oklab_to_lin(to_oklab(col)).map(delinearize),
    }
}

/// Convert for interpolation. CSS Color 4 section 13.4: a missing lightness stays missing between
/// `OKLab` and `OKLCH`; every other missing component becomes zero when the space changes.
fn in_space(col: Col, space: Space) -> Col {
    if col.space == space {
        return col;
    }
    let mut c = match space {
        Space::Srgb => to_srgb(col),
        Space::Oklab => to_oklab(col),
        Space::Oklch => to_oklch(col),
    };
    if col.c[0].is_nan() && col.space != Space::Srgb && space != Space::Srgb {
        c[0] = f64::NAN;
    }
    Col { space, c, alpha: col.alpha }
}

fn in_gamut(rgb: [f64; 3]) -> bool {
    rgb.iter().all(|v| (-1e-6..=1.0 + 1e-6).contains(v))
}

fn clip(rgb: [f64; 3]) -> [f64; 3] {
    rgb.map(|v| v.clamp(0.0, 1.0))
}

fn delta_e_ok(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

const JND: f64 = 0.02;
const EPSILON: f64 = 0.0001;

/// CSS Color 4 section 13.2 gamut mapping for out-of-sRGB OKLab/OKLCH colours.
fn gamut_map(col: Col) -> [f64; 3] {
    let col = Col { c: col.c.map(present), ..col };
    let rgb = to_srgb(col);
    if col.space == Space::Srgb || in_gamut(rgb) {
        return clip(rgb);
    }
    let origin = to_oklch(col);
    if origin[0] >= 1.0 {
        return [1.0; 3];
    }
    if origin[0] <= 0.0 {
        return [0.0; 3];
    }
    let (mut min, mut max) = (0.0, origin[1]);
    let mut min_in_gamut = true;
    let mut clipped = clip(rgb);
    let oklab_of = |rgb: [f64; 3]| lin_to_oklab(rgb.map(linearize));
    let origin_lab = to_oklab(Col { space: Space::Oklch, c: origin, alpha: 1.0 });
    if delta_e_ok(oklab_of(clipped), origin_lab) < JND {
        return clipped;
    }
    while max - min > EPSILON {
        let chroma = f64::midpoint(min, max);
        let candidate = Col { space: Space::Oklch, c: [origin[0], chroma, origin[2]], alpha: 1.0 };
        let candidate_rgb = to_srgb(candidate);
        if min_in_gamut && in_gamut(candidate_rgb) {
            min = chroma;
            continue;
        }
        clipped = clip(candidate_rgb);
        let candidate_lab = to_oklab(candidate);
        let error = delta_e_ok(oklab_of(clipped), candidate_lab);
        if error < JND {
            if JND - error < EPSILON {
                return clipped;
            }
            min_in_gamut = false;
            min = chroma;
        } else {
            max = chroma;
        }
    }
    clipped
}

fn byte(v: f64) -> u8 {
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "clamped to 0..=255"
    )]
    let out = (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    out
}

fn finish(col: Col) -> Rgba {
    let [r, g, b] = gamut_map(col);
    Rgba { r: byte(r), g: byte(g), b: byte(b), a: byte(present(col.alpha)) }
}

fn srgb(r: f64, g: f64, b: f64, alpha: f64) -> Col {
    Col { space: Space::Srgb, c: [r, g, b], alpha: alpha.clamp(0.0, 1.0) }
}

fn hue_degrees(token: &Tok) -> Option<f64> {
    match token {
        Tok::Ident(name) if name == "none" => Some(f64::NAN),
        Tok::Num(v) => Some(*v),
        Tok::Dim(v, unit) => match unit.as_str() {
            "deg" => Some(*v),
            "grad" => Some(v * 0.9),
            "rad" => Some(v.to_degrees()),
            "turn" => Some(v * 360.0),
            _ => None,
        },
        _ => None,
    }
}

/// Angle token in degrees (shared with gradients).
pub(super) fn angle_degrees(token: &Tok) -> Option<f64> {
    match token {
        Tok::Num(v) if *v == 0.0 => Some(0.0),
        Tok::Dim(..) => hue_degrees(token),
        // `calc(<angle> * <number>)`, which Tailwind writes for a negative angle.
        Tok::Func(name, args) if name == "calc" => match args.as_slice() {
            [angle, Tok::Star, Tok::Num(k)] | [Tok::Num(k), Tok::Star, angle] => {
                angle_degrees(angle).map(|degrees| degrees * k)
            }
            _ => None,
        },
        _ => None,
    }
}

/// Channel value: number as-is, percentage scaled so that 100% is `full`.
fn channel(token: &Tok, full: f64) -> Option<f64> {
    match token {
        Tok::Ident(name) if name == "none" => Some(f64::NAN),
        Tok::Num(v) => Some(*v),
        Tok::Pct(v) => Some(v / 100.0 * full),
        _ => None,
    }
}

fn alpha_of(token: Option<&Tok>) -> Res<f64> {
    match token {
        None => Ok(1.0),
        Some(Tok::Ident(name)) if name == "none" => Ok(f64::NAN),
        Some(Tok::Num(v)) => Ok(v.clamp(0.0, 1.0)),
        Some(Tok::Pct(v)) => Ok((v / 100.0).clamp(0.0, 1.0)),
        Some(_) => invalid("alpha must be a number or percentage"),
    }
}

/// Split function arguments into components and an optional `/ alpha`, accepting the
/// comma-separated syntax. Returns `(components, alpha)`.
fn split_args(args: &[Tok]) -> Res<(Vec<&Tok>, Option<&Tok>)> {
    let comma = args.iter().any(|tok| matches!(tok, Tok::Comma));
    let mut parts = Vec::new();
    let mut alpha = None;
    let mut slash = false;
    let mut commas = 0;
    for tok in args {
        match tok {
            Tok::Comma if comma => commas += 1,
            Tok::Slash if !comma && !slash => slash = true,
            Tok::Ident(name) if comma && name == "none" => {
                return invalid("`none` needs the space-separated colour syntax");
            }
            _ if slash && alpha.is_none() => alpha = Some(tok),
            _ if slash => return invalid("extra component after alpha"),
            _ => parts.push(tok),
        }
    }
    if comma {
        match commas {
            2 => {}
            3 => alpha = parts.pop(),
            _ => return invalid("legacy colour syntax takes 3 or 4 comma-separated values"),
        }
    }
    if parts.len() != 3 {
        return invalid("colour function takes three components");
    }
    Ok((parts, alpha))
}

fn function_color(name: &str, args: &[Tok]) -> Res<Parsed> {
    match name {
        "rgb" | "rgba" | "hsl" | "hsla" | "oklab" | "oklch" => {}
        "color-mix" => return color_mix(args),
        "lab" | "lch" | "hwb" | "color" | "light-dark" => {
            return unsupported(format!(
                "`{name}()` is not lowered; use hex, rgb(), hsl(), oklab(), oklch() or color-mix()"
            ));
        }
        other => return unsupported(format!("`{other}()` is not a colour function")),
    }
    if let ("oklab", [Tok::Ident(from), origin, rest @ ..]) = (name, args)
        && from == "from"
    {
        return with_alpha(origin, rest);
    }
    let (parts, alpha) = split_args(args)?;
    let alpha = alpha_of(alpha)?;
    let bad = || invalid(format!("invalid `{name}()` component"));
    let col = match name {
        "rgb" | "rgba" => {
            let mut rgb = [0.0; 3];
            for (slot, part) in rgb.iter_mut().zip(&parts) {
                let Some(v) = channel(part, 255.0) else { return bad() };
                *slot = v.clamp(0.0, 255.0) / 255.0;
            }
            srgb(rgb[0], rgb[1], rgb[2], alpha)
        }
        "hsl" | "hsla" => {
            let (Some(hue), Some(s), Some(l)) =
                (hue_degrees(parts[0]), channel(parts[1], 100.0), channel(parts[2], 100.0))
            else {
                return bad();
            };
            let (hue, s, l) = (present(hue), present(s), present(l));
            let (s, l) = ((s / 100.0).clamp(0.0, 1.0), (l / 100.0).clamp(0.0, 1.0));
            let k = |n: f64| (n + hue.rem_euclid(360.0) / 30.0).rem_euclid(12.0);
            let a = s * l.min(1.0 - l);
            let f = |n: f64| l - a * (k(n) - 3.0).min(9.0 - k(n)).clamp(-1.0, 1.0);
            srgb(f(0.0), f(8.0), f(4.0), alpha)
        }
        "oklab" => {
            let (Some(l), Some(a), Some(b)) =
                (channel(parts[0], 1.0), channel(parts[1], 0.4), channel(parts[2], 0.4))
            else {
                return bad();
            };
            Col { space: Space::Oklab, c: [l.clamp(0.0, 1.0), a, b], alpha }
        }
        _ => {
            let (Some(l), Some(c), Some(h)) =
                (channel(parts[0], 1.0), channel(parts[1], 0.4), hue_degrees(parts[2]))
            else {
                return bad();
            };
            Col {
                space: Space::Oklch,
                // `f64::max` would turn a missing chroma into zero.
                c: [l.clamp(0.0, 1.0), if c < 0.0 { 0.0 } else { c }, h.rem_euclid(360.0)],
                alpha,
            }
        }
    };
    Ok(Parsed::Col(col))
}

/// `oklab(from <colour> l a b / <alpha>)`, what Tailwind writes for a shadow with an opacity: the
/// origin colour under a new alpha.
fn with_alpha(origin: &Tok, rest: &[Tok]) -> Res<Parsed> {
    let alpha = match rest {
        [Tok::Ident(l), Tok::Ident(a), Tok::Ident(b), tail @ ..]
            if [l, a, b] == ["l", "a", "b"] =>
        {
            match tail {
                [] => None,
                [Tok::Slash, alpha] => Some(alpha_of(Some(alpha))?),
                _ => return invalid("expected `/ <alpha>` after `l a b`"),
            }
        }
        _ => {
            return unsupported(
                "relative colours are lowered only as `oklab(from <colour> l a b)`",
            );
        }
    };
    match parse_parsed(std::slice::from_ref(origin))? {
        Parsed::Col(col) => Ok(Parsed::Col(Col { alpha: alpha.unwrap_or(col.alpha), ..col })),
        Parsed::Current(_) => unsupported("relative colours of currentColor are not lowered"),
        Parsed::Terminal(_) => unsupported("relative colours of a terminal colour are unknown"),
    }
}

fn hex_color(hex: &str) -> Res<Parsed> {
    if !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return invalid(format!("`#{hex}` is not a hex colour"));
    }
    let digit = |i: usize| f64::from(u8::from_str_radix(&hex[i..=i], 16).unwrap_or(0));
    let pair = |i: usize| f64::from(u8::from_str_radix(&hex[i..i + 2], 16).unwrap_or(0));
    let (r, g, b, a) = match hex.len() {
        3 => (digit(0) * 17.0, digit(1) * 17.0, digit(2) * 17.0, 255.0),
        4 => (digit(0) * 17.0, digit(1) * 17.0, digit(2) * 17.0, digit(3) * 17.0),
        6 => (pair(0), pair(2), pair(4), 255.0),
        8 => (pair(0), pair(2), pair(4), pair(6)),
        _ => return invalid(format!("`#{hex}` must have 3, 4, 6 or 8 hex digits")),
    };
    Ok(Parsed::Col(srgb(r / 255.0, g / 255.0, b / 255.0, a / 255.0)))
}

fn mix_hue(a: f64, b: f64, pa: f64, pb: f64, method: &str) -> f64 {
    let (mut a, mut b) = (a, b);
    match method {
        "longer" => {
            let delta = b - a;
            if delta > 0.0 && delta < 180.0 {
                a += 360.0;
            } else if delta > -180.0 && delta <= 0.0 {
                b += 360.0;
            }
        }
        "increasing" => {
            if b < a {
                b += 360.0;
            }
        }
        "decreasing" => {
            if a < b {
                a += 360.0;
            }
        }
        _ => {
            if b - a > 180.0 {
                a += 360.0;
            } else if b - a < -180.0 {
                b += 360.0;
            }
        }
    }
    (a * pa + b * pb).rem_euclid(360.0)
}

fn color_mix(args: &[Tok]) -> Res<Parsed> {
    let mut sections = args.split(|tok| matches!(tok, Tok::Comma));
    let Some(head) = sections.next() else { return invalid("color-mix() is empty") };
    let (Some(first), Some(second), None) = (sections.next(), sections.next(), sections.next())
    else {
        return invalid("color-mix() takes an interpolation method and two colours");
    };
    let method = match head {
        [Tok::Ident(kw), Tok::Ident(space)] if kw == "in" => (space.as_str(), "shorter"),
        [Tok::Ident(kw), Tok::Ident(space), Tok::Ident(how), Tok::Ident(hue)]
            if kw == "in" && hue == "hue" && space == "oklch" =>
        {
            (space.as_str(), how.as_str())
        }
        _ => return invalid("color-mix() must start with `in <space>`"),
    };
    let space = match method.0 {
        "srgb" => Space::Srgb,
        "oklab" => Space::Oklab,
        "oklch" => Space::Oklch,
        other => {
            return unsupported(format!(
                "color-mix() space `{other}` is not lowered; use srgb, oklab or oklch"
            ));
        }
    };
    if !matches!(method.1, "shorter" | "longer" | "increasing" | "decreasing") {
        return invalid("unknown hue interpolation method");
    }
    let operand = |section: &[Tok]| -> Res<(Parsed, Option<f64>)> {
        let (color, pct): (&[Tok], Option<f64>) = match section {
            [rest @ .., Tok::Pct(p)] | [Tok::Pct(p), rest @ ..] => (rest, Some(*p)),
            all => (all, None),
        };
        if pct.is_some_and(|p| !(0.0..=100.0).contains(&p)) {
            return invalid("color-mix() percentage must be within 0%..100%");
        }
        Ok((parse_parsed(color)?, pct))
    };
    let ((a, pa), (b, pb)) = (operand(first)?, operand(second)?);
    let (pa, pb) = match (pa, pb) {
        (None, None) => (50.0, 50.0),
        (Some(p), None) => (p, 100.0 - p),
        (None, Some(p)) => (100.0 - p, p),
        (Some(p), Some(q)) => (p, q),
    };
    let total = pa + pb;
    if total <= 0.0 {
        return invalid("color-mix() percentages sum to zero");
    }
    let (wa, wb) = (pa / total, pb / total);
    let alpha_scale = (total / 100.0).min(1.0);
    match (a, b) {
        (Parsed::Col(a), Parsed::Col(b)) => {
            Ok(Parsed::Col(mix(a, b, wa, wb, alpha_scale, space, method.1)))
        }
        (Parsed::Current(alpha), Parsed::Col(other)) if other.alpha == 0.0 => {
            Ok(Parsed::Current(alpha * wa * alpha_scale))
        }
        (Parsed::Col(other), Parsed::Current(alpha)) if other.alpha == 0.0 => {
            Ok(Parsed::Current(alpha * wb * alpha_scale))
        }
        (Parsed::Terminal(_), _) | (_, Parsed::Terminal(_)) => {
            unsupported("color-mix() cannot mix a terminal colour: its channels are unknown")
        }
        _ => unsupported("color-mix() with currentColor is only lowered against `transparent`"),
    }
}

fn fill_missing(a: &mut f64, b: &mut f64) {
    if a.is_nan() {
        *a = *b;
    } else if b.is_nan() {
        *b = *a;
    }
}

fn mix(a: Col, b: Col, wa: f64, wb: f64, alpha_scale: f64, space: Space, hue_method: &str) -> Col {
    let (mut a, mut b) = (in_space(a, space), in_space(b, space));
    // CSS Color 4 section 13.4: a component missing on one side takes the other side's value.
    fill_missing(&mut a.alpha, &mut b.alpha);
    for (x, y) in a.c.iter_mut().zip(&mut b.c).take(if space == Space::Oklch { 2 } else { 3 }) {
        fill_missing(x, y);
    }
    let alpha = a.alpha * wa + b.alpha * wb;
    let channel_mix = |i: usize| {
        if space == Space::Oklch && i == 2 {
            match (a.c[2].is_nan(), b.c[2].is_nan()) {
                (true, true) => f64::NAN,
                (true, false) => b.c[2],
                (false, true) => a.c[2],
                (false, false) => mix_hue(a.c[2], b.c[2], wa, wb, hue_method),
            }
        } else if alpha == 0.0 {
            0.0
        } else {
            (a.c[i] * a.alpha * wa + b.c[i] * b.alpha * wb) / alpha
        }
    };
    let c = [channel_mix(0), channel_mix(1), channel_mix(2)];
    Col { space, c, alpha: alpha * alpha_scale }
}

/// Hue in degrees (`NAN` for a grey), saturation and lightness.
fn to_hsl(col: Col) -> [f64; 3] {
    let [r, g, b] = col.c;
    let (max, min) = (r.max(g).max(b), r.min(g).min(b));
    let (delta, l) = (max - min, f64::midpoint(max, min));
    if delta < 1e-9 {
        return [f64::NAN, 0.0, l];
    }
    let hue = if (max - r).abs() < f64::EPSILON {
        (g - b) / delta
    } else if (max - g).abs() < f64::EPSILON {
        (b - r) / delta + 2.0
    } else {
        (r - g) / delta + 4.0
    };
    [(hue * 60.0).rem_euclid(360.0), delta / (1.0 - (2.0 * l - 1.0).abs()), l]
}

fn hsl_to_srgb([h, s, l]: [f64; 3]) -> [f64; 3] {
    let h = present(h);
    [0.0, 8.0, 4.0].map(|n: f64| {
        let k = (n + h / 30.0).rem_euclid(12.0);
        l - s * l.min(1.0 - l) * (k - 3.0).min(9.0 - k).clamp(-1.0, 1.0)
    })
}

/// The colour at `t` between two gradient stops, mixed premultiplied in the gradient's space. `t`
/// stays just inside the ends, so a fully transparent end takes the hue of the visible one.
pub(super) fn gradient_sample(
    a: Rgba,
    b: Rgba,
    t: f64,
    space: InterpolationSpace,
    hue_method: &str,
) -> Rgba {
    let col = |c: Rgba| {
        let f = |v: u8| f64::from(v) / 255.0;
        srgb(f(c.r), f(c.g), f(c.b), f(c.a))
    };
    let (a, b) = (col(a), col(b));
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

/// `ansi16-<name>` and `ansi256-<index>`.
fn terminal(name: &str) -> Option<Color> {
    const NAMES: [&str; 8] =
        ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
    if let Some(index) = name.strip_prefix("ansi256-") {
        let digits = !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit());
        return index.parse().ok().filter(|_| digits).map(Color::Ansi256);
    }
    let name = name.strip_prefix("ansi16-")?;
    let (base, name) = name.strip_prefix("bright-").map_or((0, name), |name| (8, name));
    let index = NAMES.iter().position(|known| *known == name)?;
    u8::try_from(index).ok().map(|index| Color::Ansi16(base + index))
}

fn parse_parsed(tokens: &[Tok]) -> Res<Parsed> {
    match tokens {
        [Tok::Ident(name)] => match name.as_str() {
            "currentcolor" => Ok(Parsed::Current(1.0)),
            "transparent" => Ok(Parsed::Col(srgb(0.0, 0.0, 0.0, 0.0))),
            other => match named(other) {
                Some(rgb) => Ok(Parsed::Col(srgb(
                    f64::from((rgb >> 16) & 0xff) / 255.0,
                    f64::from((rgb >> 8) & 0xff) / 255.0,
                    f64::from(rgb & 0xff) / 255.0,
                    1.0,
                ))),
                None => terminal(other).map_or_else(
                    || unsupported(format!("`{other}` is not a supported colour keyword")),
                    |color| Ok(Parsed::Terminal(color)),
                ),
            },
        },
        [Tok::Hash(hex)] => hex_color(hex),
        [Tok::Func(name, args)] => function_color(name, args),
        [] => invalid("missing colour"),
        _ => invalid("expected a single colour value"),
    }
}

/// Lower one colour value.
pub(super) fn parse_color(tokens: &[Tok]) -> Res<Color> {
    Ok(match parse_parsed(tokens)? {
        Parsed::Col(col) => Color::Rgba(finish(col)),
        Parsed::Current(alpha) => Color::CurrentColor { alpha: byte(alpha) },
        Parsed::Terminal(color) => color,
    })
}

/// Cheap check used to find where a colour begins inside shadow/gradient token runs.
pub(super) fn is_color_start(token: &Tok) -> bool {
    match token {
        Tok::Hash(_) => true,
        Tok::Func(name, _) => matches!(
            name.as_str(),
            "rgb"
                | "rgba"
                | "hsl"
                | "hsla"
                | "oklab"
                | "oklch"
                | "lab"
                | "lch"
                | "hwb"
                | "color"
                | "color-mix"
        ),
        Tok::Ident(name) => {
            name == "currentcolor" || name == "transparent" || named(name).is_some()
        }
        _ => false,
    }
}

fn named(name: &str) -> Option<u32> {
    NAMED.binary_search_by(|(key, _)| (*key).cmp(name)).ok().map(|index| NAMED[index].1)
}

/// CSS Color 4 named colours, sorted for binary search.
#[rustfmt::skip]
const NAMED: [(&str, u32); 148] = [
    ("aliceblue", 0xf0f8ff), ("antiquewhite", 0xfaebd7), ("aqua", 0x00ffff), ("aquamarine", 0x7fffd4),
    ("azure", 0xf0ffff), ("beige", 0xf5f5dc), ("bisque", 0xffe4c4), ("black", 0x000000),
    ("blanchedalmond", 0xffebcd), ("blue", 0x0000ff), ("blueviolet", 0x8a2be2), ("brown", 0xa52a2a),
    ("burlywood", 0xdeb887), ("cadetblue", 0x5f9ea0), ("chartreuse", 0x7fff00), ("chocolate", 0xd2691e),
    ("coral", 0xff7f50), ("cornflowerblue", 0x6495ed), ("cornsilk", 0xfff8dc), ("crimson", 0xdc143c),
    ("cyan", 0x00ffff), ("darkblue", 0x00008b), ("darkcyan", 0x008b8b), ("darkgoldenrod", 0xb8860b),
    ("darkgray", 0xa9a9a9), ("darkgreen", 0x006400), ("darkgrey", 0xa9a9a9), ("darkkhaki", 0xbdb76b),
    ("darkmagenta", 0x8b008b), ("darkolivegreen", 0x556b2f), ("darkorange", 0xff8c00), ("darkorchid", 0x9932cc),
    ("darkred", 0x8b0000), ("darksalmon", 0xe9967a), ("darkseagreen", 0x8fbc8f), ("darkslateblue", 0x483d8b),
    ("darkslategray", 0x2f4f4f), ("darkslategrey", 0x2f4f4f), ("darkturquoise", 0x00ced1), ("darkviolet", 0x9400d3),
    ("deeppink", 0xff1493), ("deepskyblue", 0x00bfff), ("dimgray", 0x696969), ("dimgrey", 0x696969),
    ("dodgerblue", 0x1e90ff), ("firebrick", 0xb22222), ("floralwhite", 0xfffaf0), ("forestgreen", 0x228b22),
    ("fuchsia", 0xff00ff), ("gainsboro", 0xdcdcdc), ("ghostwhite", 0xf8f8ff), ("gold", 0xffd700),
    ("goldenrod", 0xdaa520), ("gray", 0x808080), ("green", 0x008000), ("greenyellow", 0xadff2f),
    ("grey", 0x808080), ("honeydew", 0xf0fff0), ("hotpink", 0xff69b4), ("indianred", 0xcd5c5c),
    ("indigo", 0x4b0082), ("ivory", 0xfffff0), ("khaki", 0xf0e68c), ("lavender", 0xe6e6fa),
    ("lavenderblush", 0xfff0f5), ("lawngreen", 0x7cfc00), ("lemonchiffon", 0xfffacd), ("lightblue", 0xadd8e6),
    ("lightcoral", 0xf08080), ("lightcyan", 0xe0ffff), ("lightgoldenrodyellow", 0xfafad2), ("lightgray", 0xd3d3d3),
    ("lightgreen", 0x90ee90), ("lightgrey", 0xd3d3d3), ("lightpink", 0xffb6c1), ("lightsalmon", 0xffa07a),
    ("lightseagreen", 0x20b2aa), ("lightskyblue", 0x87cefa), ("lightslategray", 0x778899), ("lightslategrey", 0x778899),
    ("lightsteelblue", 0xb0c4de), ("lightyellow", 0xffffe0), ("lime", 0x00ff00), ("limegreen", 0x32cd32),
    ("linen", 0xfaf0e6), ("magenta", 0xff00ff), ("maroon", 0x800000), ("mediumaquamarine", 0x66cdaa),
    ("mediumblue", 0x0000cd), ("mediumorchid", 0xba55d3), ("mediumpurple", 0x9370db), ("mediumseagreen", 0x3cb371),
    ("mediumslateblue", 0x7b68ee), ("mediumspringgreen", 0x00fa9a), ("mediumturquoise", 0x48d1cc), ("mediumvioletred", 0xc71585),
    ("midnightblue", 0x191970), ("mintcream", 0xf5fffa), ("mistyrose", 0xffe4e1), ("moccasin", 0xffe4b5),
    ("navajowhite", 0xffdead), ("navy", 0x000080), ("oldlace", 0xfdf5e6), ("olive", 0x808000),
    ("olivedrab", 0x6b8e23), ("orange", 0xffa500), ("orangered", 0xff4500), ("orchid", 0xda70d6),
    ("palegoldenrod", 0xeee8aa), ("palegreen", 0x98fb98), ("paleturquoise", 0xafeeee), ("palevioletred", 0xdb7093),
    ("papayawhip", 0xffefd5), ("peachpuff", 0xffdab9), ("peru", 0xcd853f), ("pink", 0xffc0cb),
    ("plum", 0xdda0dd), ("powderblue", 0xb0e0e6), ("purple", 0x800080), ("rebeccapurple", 0x663399),
    ("red", 0xff0000), ("rosybrown", 0xbc8f8f), ("royalblue", 0x4169e1), ("saddlebrown", 0x8b4513),
    ("salmon", 0xfa8072), ("sandybrown", 0xf4a460), ("seagreen", 0x2e8b57), ("seashell", 0xfff5ee),
    ("sienna", 0xa0522d), ("silver", 0xc0c0c0), ("skyblue", 0x87ceeb), ("slateblue", 0x6a5acd),
    ("slategray", 0x708090), ("slategrey", 0x708090), ("snow", 0xfffafa), ("springgreen", 0x00ff7f),
    ("steelblue", 0x4682b4), ("tan", 0xd2b48c), ("teal", 0x008080), ("thistle", 0xd8bfd8),
    ("tomato", 0xff6347), ("turquoise", 0x40e0d0), ("violet", 0xee82ee), ("wheat", 0xf5deb3),
    ("white", 0xffffff), ("whitesmoke", 0xf5f5f5), ("yellow", 0xffff00), ("yellowgreen", 0x9acd32),
];

#[cfg(test)]
mod tests {
    use super::{Color, NAMED, Rgba, Tok, parse_color};

    fn func(name: &str, args: Vec<Tok>) -> Tok {
        Tok::Func(name.to_owned(), args)
    }

    fn none() -> Tok {
        Tok::Ident("none".to_owned())
    }

    fn rgba(tokens: &[Tok]) -> [u8; 4] {
        match parse_color(tokens) {
            Ok(Color::Rgba(Rgba { r, g, b, a })) => [r, g, b, a],
            other => panic!("not a resolved colour: {other:?}"),
        }
    }

    fn mix_in(space: &str, a: Vec<Tok>, b: Vec<Tok>) -> [u8; 4] {
        let mut args = vec![Tok::Ident("in".to_owned()), Tok::Ident(space.to_owned()), Tok::Comma];
        args.extend(a);
        args.push(Tok::Comma);
        args.extend(b);
        rgba(&[func("color-mix", args)])
    }

    #[test]
    fn a_missing_component_is_zero_on_its_own() {
        // Tailwind's neutral-500 is `oklch(55.6% 0 none)`.
        let neutral = func("oklch", vec![Tok::Pct(55.6), Tok::Num(0.0), none()]);
        let zero = func("oklch", vec![Tok::Pct(55.6), Tok::Num(0.0), Tok::Num(0.0)]);
        assert_eq!(rgba(&[neutral]), rgba(&[zero]));
        assert_eq!(rgba(&[func("rgb", vec![none(), Tok::Num(128.0), none()])]), [0, 128, 0, 255]);
        assert_eq!(rgba(&[func("oklab", vec![none(), none(), none()])]), [0, 0, 0, 255]);
        assert_eq!(
            rgba(&[func("hsl", vec![none(), Tok::Pct(100.0), Tok::Pct(50.0)])]),
            [255, 0, 0, 255]
        );
        assert_eq!(
            rgba(&[func(
                "rgb",
                vec![Tok::Num(9.0), Tok::Num(9.0), Tok::Num(9.0), Tok::Slash, none()]
            )]),
            [9, 9, 9, 0]
        );
    }

    #[test]
    fn a_missing_component_takes_the_other_colours_value_in_a_mix() {
        // `bg-neutral-500/50`.
        let neutral = func("oklch", vec![Tok::Pct(55.6), Tok::Num(0.0), none()]);
        let clear = Tok::Ident("transparent".to_owned());
        let [r, g, b, a] = mix_in("oklab", vec![neutral, Tok::Pct(50.0)], vec![clear]);
        assert_eq!((r == g && g == b, a), (true, 128));
        // A missing lightness is carried from OKLCH into OKLab and filled from white.
        let dark = func("oklch", vec![none(), Tok::Num(0.0), none()]);
        let white = Tok::Ident("white".to_owned());
        assert_eq!(mix_in("oklab", vec![dark], vec![white]), [255, 255, 255, 255]);
        // In sRGB a missing channel takes the other colour's channel.
        let partial = func("rgb", vec![none(), Tok::Num(0.0), Tok::Num(0.0)]);
        let red = func("rgb", vec![Tok::Num(200.0), Tok::Num(0.0), Tok::Num(0.0)]);
        assert_eq!(mix_in("srgb", vec![partial], vec![red]), [200, 0, 0, 255]);
    }

    #[test]
    fn a_relative_oklab_colour_takes_the_new_alpha() {
        // Tailwind's `shadow-lg/20`.
        let black = func(
            "rgb",
            vec![Tok::Num(0.0), Tok::Num(0.0), Tok::Num(0.0), Tok::Slash, Tok::Pct(10.0)],
        );
        let mut args = ["from", "l", "a", "b"].map(|word| Tok::Ident(word.to_owned())).to_vec();
        args.insert(1, black);
        args.extend([Tok::Slash, Tok::Pct(20.0)]);
        assert_eq!(rgba(&[func("oklab", args)]), [0, 0, 0, 51]);
    }

    #[test]
    fn none_is_not_allowed_in_the_comma_syntax() {
        let legacy = vec![none(), Tok::Comma, Tok::Num(0.0), Tok::Comma, Tok::Num(0.0)];
        assert_eq!(parse_color(&[func("rgb", legacy)]).ok(), None);
    }

    #[test]
    fn named_table_is_sorted_and_unique_for_binary_search() {
        assert!(NAMED.windows(2).all(|pair| pair[0].0 < pair[1].0));
    }
}
