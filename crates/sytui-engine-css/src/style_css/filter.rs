//! CSS `filter` functions: lowering, the retained canonical text and the Filter Effects colour maths.
//!
//! A `filter` applies to the element and everything it paints, so the colour functions lower to a
//! per-subtree colour transform applied to foreground, background, border, gradient and shadow
//! colours. `blur()` needs sub-cell pixels the cell route does not have; it is recorded in
//! [`FilterList::limited`] and reported as `SYTUI_STYLE_ROUTE_LIMITED`. `drop-shadow()` is
//! lowered to box-shadow layers (see [`FilterList::drop_shadows`]).
//!
//! The matrices and transfer functions are the ones of
//! <https://www.w3.org/TR/filter-effects-1/#filter-functions>; every function works on
//! non-premultiplied sRGB channels in `0..=1` and clamps its result.
use super::{
    color::angle_degrees,
    paint::parse_shadows,
    props::number,
    tokens::Tok,
    value::{Res, Shadow, invalid},
};

/// Upper bound on the functions of one retained chain (a node's own plus its ancestors').
pub const MAX_FILTER_FUNCTIONS: usize = 32;

/// One colour filter function with its computed amount.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum FilterFn {
    /// `brightness()`: linear slope.
    Brightness(f64),
    /// `contrast()`: linear slope about mid-grey.
    Contrast(f64),
    /// `grayscale()` (`0..=1`).
    Grayscale(f64),
    /// `hue-rotate()` in degrees.
    HueRotate(f64),
    /// `invert()` (`0..=1`).
    Invert(f64),
    /// `opacity()` (`0..=1`): scales alpha.
    Opacity(f64),
    /// `saturate()`: scales color saturation.
    Saturate(f64),
    /// `sepia()` (`0..=1`).
    Sepia(f64),
}

/// A lowered `filter`: the colour functions in order plus the functions the route cannot draw.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct FilterList {
    /// Colour functions, applied first to last.
    pub functions: Vec<FilterFn>,
    /// The `drop-shadow()` layers, first to last. They are drawn as box shadows: the engine
    /// has no alpha silhouette to cast from, so the shadow follows the element's box.
    pub drop_shadows: Vec<Shadow>,
    /// Names of the functions without a cell form (`blur`).
    pub limited: Vec<&'static str>,
}

impl FilterList {
    /// Retained canonical text of the colour functions (`brightness(0.5) hue-rotate(90deg)`).
    #[must_use]
    pub fn to_text(&self) -> String {
        chain_text(&self.functions)
    }
}

/// Canonical retained text of a function chain.
#[must_use]
pub fn chain_text(functions: &[FilterFn]) -> String {
    let mut parts = Vec::with_capacity(functions.len());
    for function in functions {
        let (name, amount, unit) = match *function {
            FilterFn::Brightness(v) => ("brightness", v, ""),
            FilterFn::Contrast(v) => ("contrast", v, ""),
            FilterFn::Grayscale(v) => ("grayscale", v, ""),
            FilterFn::HueRotate(v) => ("hue-rotate", v, "deg"),
            FilterFn::Invert(v) => ("invert", v, ""),
            FilterFn::Opacity(v) => ("opacity", v, ""),
            FilterFn::Saturate(v) => ("saturate", v, ""),
            FilterFn::Sepia(v) => ("sepia", v, ""),
        };
        parts.push(format!("{name}({amount}{unit})"));
    }
    parts.join(" ")
}

/// Parse the retained text of a chain; unknown or malformed entries are skipped.
#[must_use]
pub fn parse_chain(text: &str) -> Vec<FilterFn> {
    text.split(')')
        .filter_map(|part| {
            let (name, amount) = part.trim().split_once('(')?;
            let amount = amount.strip_suffix("deg").unwrap_or(amount).parse::<f64>().ok()?;
            Some(match name {
                "brightness" => FilterFn::Brightness(amount),
                "contrast" => FilterFn::Contrast(amount),
                "grayscale" => FilterFn::Grayscale(amount),
                "hue-rotate" => FilterFn::HueRotate(amount),
                "invert" => FilterFn::Invert(amount),
                "opacity" => FilterFn::Opacity(amount),
                "saturate" => FilterFn::Saturate(amount),
                "sepia" => FilterFn::Sepia(amount),
                _ => return None,
            })
        })
        .take(MAX_FILTER_FUNCTIONS)
        .collect()
}

/// `<number> | <percentage>`; an omitted amount is `default`.
fn amount(args: &[Tok], default: f64) -> Res<f64> {
    let value = match args {
        [] => default,
        [Tok::Pct(percent)] => percent / 100.0,
        _ => number(args)?,
    };
    if !value.is_finite() || value < 0.0 {
        return invalid("a filter amount must be a non-negative number or percentage");
    }
    Ok(value)
}

/// Lower a `filter` value; `none` (or a value `var()` emptied) is an empty list.
pub(super) fn parse_filter(tokens: &[Tok]) -> Res<FilterList> {
    let mut list = FilterList::default();
    for token in tokens {
        let Tok::Func(name, args) = token else {
            if token.is_ident("none") && tokens.len() == 1 {
                return Ok(list);
            }
            return invalid("expected filter functions or `none`");
        };
        let function = match name.as_str() {
            "brightness" => FilterFn::Brightness(amount(args, 1.0)?),
            "contrast" => FilterFn::Contrast(amount(args, 1.0)?),
            "grayscale" => FilterFn::Grayscale(amount(args, 1.0)?.min(1.0)),
            "invert" => FilterFn::Invert(amount(args, 1.0)?.min(1.0)),
            "opacity" => FilterFn::Opacity(amount(args, 1.0)?.min(1.0)),
            "saturate" => FilterFn::Saturate(amount(args, 1.0)?),
            "sepia" => FilterFn::Sepia(amount(args, 1.0)?.min(1.0)),
            "hue-rotate" => match args.as_slice() {
                [] => FilterFn::HueRotate(0.0),
                [angle] => match angle_degrees(angle) {
                    Some(degrees) if degrees.is_finite() => FilterFn::HueRotate(degrees),
                    _ => return invalid("hue-rotate() takes an angle"),
                },
                _ => return invalid("hue-rotate() takes one angle"),
            },
            "blur" => {
                list.limited.push("blur");
                continue;
            }
            "drop-shadow" => {
                let shadows = parse_shadows(args)?;
                if shadows.iter().any(|shadow| shadow.inset || shadow.spread != 0.0) {
                    return invalid("drop-shadow() takes no `inset` and no spread radius");
                }
                list.drop_shadows.extend(shadows);
                continue;
            }
            other => return invalid(format!("`{other}()` is not a filter function")),
        };
        list.functions.push(function);
    }
    Ok(list)
}

fn matrix(rows: [[f64; 3]; 3], [r, g, b]: [f64; 3]) -> [f64; 3] {
    rows.map(|row| row[0] * r + row[1] * g + row[2] * b)
}

/// One function over `rgb` in `0..=1` (the alpha-only `opacity()` leaves it untouched).
fn apply_rgb(function: FilterFn, rgb: [f64; 3]) -> [f64; 3] {
    let out = match function {
        FilterFn::Brightness(slope) => rgb.map(|c| slope * c),
        FilterFn::Contrast(slope) => rgb.map(|c| slope * c + (0.5 - 0.5 * slope)),
        FilterFn::Invert(amount) => rgb.map(|c| amount + c * (1.0 - 2.0 * amount)),
        FilterFn::Grayscale(amount) => {
            let k = 1.0 - amount;
            matrix(
                [
                    [0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k],
                    [0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k],
                    [0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k],
                ],
                rgb,
            )
        }
        FilterFn::Sepia(amount) => {
            let k = 1.0 - amount;
            matrix(
                [
                    [0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k],
                    [0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k],
                    [0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k],
                ],
                rgb,
            )
        }
        FilterFn::Saturate(s) => matrix(
            [
                [0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s],
                [0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s],
                [0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s],
            ],
            rgb,
        ),
        FilterFn::HueRotate(degrees) => {
            let (sin, cos) = degrees.to_radians().sin_cos();
            matrix(
                [
                    [
                        0.213 + cos * 0.787 - sin * 0.213,
                        0.715 - cos * 0.715 - sin * 0.715,
                        0.072 - cos * 0.072 + sin * 0.928,
                    ],
                    [
                        0.213 - cos * 0.213 + sin * 0.143,
                        0.715 + cos * 0.285 + sin * 0.140,
                        0.072 - cos * 0.072 - sin * 0.283,
                    ],
                    [
                        0.213 - cos * 0.213 - sin * 0.787,
                        0.715 - cos * 0.715 + sin * 0.715,
                        0.072 + cos * 0.928 + sin * 0.072,
                    ],
                ],
                rgb,
            )
        }
        FilterFn::Opacity(_) => rgb,
    };
    out.map(|c| c.clamp(0.0, 1.0))
}

/// Run a chain over one non-premultiplied `rgba` colour. A fully transparent colour paints
/// nothing, so it stays as it is.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "every channel is clamped to 0..=1 before scaling to a byte"
)]
#[must_use]
pub fn apply_chain(functions: &[FilterFn], [r, g, b, a]: [u8; 4]) -> [u8; 4] {
    if a == 0 || functions.is_empty() {
        return [r, g, b, a];
    }
    let mut rgb = [r, g, b].map(|c| f64::from(c) / 255.0);
    let mut alpha = f64::from(a) / 255.0;
    for function in functions {
        if let FilterFn::Opacity(amount) = function {
            alpha *= amount;
        }
        rgb = apply_rgb(*function, rgb);
    }
    let byte = |c: f64| (c * 255.0).round().clamp(0.0, 255.0) as u8;
    [byte(rgb[0]), byte(rgb[1]), byte(rgb[2]), byte(alpha)]
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::style_css::tokens::tokenize;

    // Expected channels are computed independently from the Filter Effects formulas.
    const SAMPLE: [u8; 4] = [200, 100, 50, 255];

    fn run(css: &str) -> [u8; 4] {
        let list = parse_filter(&tokenize(css).expect("tokens")).expect("filter");
        apply_chain(&list.functions, SAMPLE)
    }

    #[test]
    fn functions_match_the_spec_matrices() {
        assert_eq!(run("brightness(50%)"), [100, 50, 25, 255]);
        assert_eq!(run("contrast(2)"), [255, 73, 0, 255]);
        assert_eq!(run("invert(1)"), [55, 155, 205, 255]);
        assert_eq!(run("grayscale(1)"), [118, 118, 118, 255]);
        assert_eq!(run("sepia(1)"), [165, 147, 114, 255]);
        assert_eq!(run("saturate(150%)"), [241, 91, 16, 255]);
        assert_eq!(run("hue-rotate(90deg)"), [50, 146, 35, 255]);
        assert_eq!(run("grayscale()"), run("grayscale(100%)"));
    }

    #[test]
    fn chain_composes_in_order_and_round_trips_through_text() {
        assert_eq!(run("brightness(.5) invert(1)"), [155, 205, 230, 255]);
        let list =
            parse_filter(&tokenize("brightness(.5) hue-rotate(90deg)").expect("t")).expect("f");
        assert_eq!(parse_chain(&list.to_text()), list.functions);
    }

    #[test]
    fn transparent_colors_and_limited_functions() {
        assert_eq!(apply_chain(&[FilterFn::Invert(1.0)], [9, 9, 9, 0]), [9, 9, 9, 0]);
        let list = parse_filter(&tokenize("blur(8px) grayscale(1)").expect("t")).expect("f");
        assert_eq!(list.limited, ["blur"]);
        assert_eq!(list.functions, [FilterFn::Grayscale(1.0)]);
        let shadowed =
            parse_filter(&tokenize("drop-shadow(0 3px 3px rgb(0 0 0 / .12))").expect("t"))
                .expect("f");
        assert_eq!(shadowed.limited.len(), 0);
        assert_eq!(
            [shadowed.drop_shadows[0].y.to_bits(), shadowed.drop_shadows[0].blur.to_bits()],
            [3.0_f64.to_bits(); 2]
        );
        parse_filter(&tokenize("drop-shadow(0 3px 3px 2px red)").expect("t")).unwrap_err();
        assert_eq!(parse_filter(&tokenize("none").expect("t")).expect("f").functions.len(), 0);
        parse_filter(&tokenize("brightness(-1)").expect("t")).unwrap_err();
    }
}
