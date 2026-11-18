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
    value::{Color, Res, Rgba, invalid, unsupported},
};

/// Colour in an interpolation space; sRGB is gamma encoded and unclamped.
#[derive(Clone, Copy, Debug)]
struct Col {
    space: Space,
    /// Three components; `NAN` hue is powerless.
    c: [f64; 3],
    alpha: f64,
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
    match col.space {
        Space::Oklab => col.c,
        Space::Oklch => {
            let hue = if col.c[2].is_nan() { 0.0 } else { col.c[2].to_radians() };
            [col.c[0], col.c[1] * hue.cos(), col.c[1] * hue.sin()]
        }
        Space::Srgb => lin_to_oklab(col.c.map(linearize)),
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
        Space::Srgb => col.c,
        _ => oklab_to_lin(to_oklab(col)).map(delinearize),
    }
}

fn in_space(col: Col, space: Space) -> Col {
    let c = match space {
        Space::Srgb => to_srgb(col),
        Space::Oklab => to_oklab(col),
        Space::Oklch => to_oklch(col),
    };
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

fn lin_rgb_of(oklch: [f64; 3]) -> [f64; 3] {
    let col = Col { space: Space::Oklch, c: oklch, alpha: 1.0 };
    to_srgb(col)
}

const JND: f64 = 0.02;
const EPSILON: f64 = 0.0001;

/// CSS Color 4 section 13.2 gamut mapping for out-of-sRGB OKLab/OKLCH colours.
fn gamut_map(col: Col) -> [f64; 3] {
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
        let candidate = [origin[0], chroma, origin[2]];
        let candidate_rgb = lin_rgb_of(candidate);
        if min_in_gamut && in_gamut(candidate_rgb) {
            min = chroma;
            continue;
        }
        clipped = clip(candidate_rgb);
        let candidate_lab = to_oklab(Col { space: Space::Oklch, c: candidate, alpha: 1.0 });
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
    Rgba { r: byte(r), g: byte(g), b: byte(b), a: byte(col.alpha) }
}

fn srgb(r: f64, g: f64, b: f64, alpha: f64) -> Col {
    Col { space: Space::Srgb, c: [r, g, b], alpha: alpha.clamp(0.0, 1.0) }
}

fn hue_degrees(token: &Tok) -> Option<f64> {
    match token {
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
        _ => None,
    }
}

/// Channel value: number as-is, percentage scaled so that 100% is `full`.
fn channel(token: &Tok, full: f64) -> Option<f64> {
    match token {
        Tok::Num(v) => Some(*v),
        Tok::Pct(v) => Some(v / 100.0 * full),
        _ => None,
    }
}

fn alpha_of(token: Option<&Tok>) -> Res<f64> {
    match token {
        None => Ok(1.0),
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
            Tok::Ident(name) if name == "none" => return unsupported("`none` components"),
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
            let Some(hue) = hue_degrees(parts[0]) else { return bad() };
            let (Some(s), Some(l)) = (channel(parts[1], 100.0), channel(parts[2], 100.0)) else {
                return bad();
            };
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
                c: [l.clamp(0.0, 1.0), c.max(0.0), h.rem_euclid(360.0)],
                alpha,
            }
        }
    };
    Ok(Parsed::Col(col))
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
        _ => unsupported("color-mix() with currentColor is only lowered against `transparent`"),
    }
}

fn mix(a: Col, b: Col, wa: f64, wb: f64, alpha_scale: f64, space: Space, hue_method: &str) -> Col {
    let (a, b) = (in_space(a, space), in_space(b, space));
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
                None => unsupported(format!("`{other}` is not a supported colour keyword")),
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
    use super::NAMED;

    #[test]
    fn named_table_is_sorted_and_unique_for_binary_search() {
        assert!(NAMED.windows(2).all(|pair| pair[0].0 < pair[1].0));
    }
}
