use super::{
    length::{SIGNED_AUTO, parse_length},
    props::number,
    tokens::Tok,
    value::{Length, LengthExpr, LoweredValue, Res, unsupported},
};

/// Largest scale factor, so a declaration cannot ask for an unbounded raster.
const MAX_SCALE: f64 = 100.0;
const IDENTITY_TRANSLATE: &str = "0 0 0 0 0 0";

/// `translate` and `scale` are retained as numbers for the pixel (Kitty) route, which moves and
/// scales boxes; the cell route ignores both. `translate` is `px percent ch` for x then y, where a
/// `ch` is one column on both axes.
pub(super) fn translate(tokens: &[Tok]) -> Res<LoweredValue> {
    let (x, y) = match tokens {
        [Tok::Ident(word)] if word == "none" => {
            return Ok(LoweredValue::Text(IDENTITY_TRANSLATE.to_owned()));
        }
        [x] => (x, None),
        [x, y] => (x, Some(y)),
        _ => return unsupported("translate takes one or two lengths; z translation has no form"),
    };
    let [x_px, x_percent, x_ch] = axis(x)?;
    let [y_px, y_percent, y_ch] = y.map_or(Ok([0.0; 3]), axis)?;
    Ok(LoweredValue::Text(format!("{x_px} {x_percent} {x_ch} {y_px} {y_percent} {y_ch}")))
}

/// One axis as `[px, percent of the box, cells]`.
fn axis(token: &Tok) -> Res<[f64; 3]> {
    let Length::Expr(LengthExpr::Sum(sum)) =
        parse_length(std::slice::from_ref(token), SIGNED_AUTO)?
    else {
        return unsupported("translate takes lengths and percentages");
    };
    if sum.vw != 0.0 || sum.vh != 0.0 || sum.em != 0.0 {
        return unsupported("translate accepts px, rem, ch and % lengths");
    }
    Ok([sum.px, sum.percent, sum.ch])
}

pub(super) fn scale(tokens: &[Tok]) -> Res<LoweredValue> {
    let (x, y) = match tokens {
        [Tok::Ident(word)] if word == "none" => (1.0, 1.0),
        [x] => (factor(x)?, factor(x)?),
        [x, y] => (factor(x)?, factor(y)?),
        // Tailwind's third factor scales z, which has no form here.
        [x, y, z] => {
            factor(z)?;
            (factor(x)?, factor(y)?)
        }
        _ => return unsupported("scale takes one to three factors"),
    };
    Ok(LoweredValue::Text(format!("{x} {y}")))
}

fn factor(token: &Tok) -> Res<f64> {
    let value = match token {
        Tok::Pct(percent) => percent / 100.0,
        other => number(std::slice::from_ref(other))?,
    };
    // Mirroring needs the box's pixels flipped, which no route draws; it must not vanish.
    if value < 0.0 {
        return unsupported("a negative scale mirrors the box, which is not drawn");
    }
    Ok(value.min(MAX_SCALE))
}
