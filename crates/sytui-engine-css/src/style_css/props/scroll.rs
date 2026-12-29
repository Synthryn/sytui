//! Scrolling: `overscroll-behavior`, `overflow-anchor` and scroll snapping.

use super::{Fields, LoweredValue, Res, Tok, invalid, keyword, kw, one};

const OVERSCROLL: &[(&str, &str)] = &[("auto", "auto"), ("contain", "contain"), ("none", "none")];
const STRICTNESS: &[(&str, &str)] = &[("mandatory", "mandatory"), ("proximity", "proximity")];
const SNAP_AXES: &[(&str, &str)] =
    &[("x", "x"), ("inline", "x"), ("y", "y"), ("block", "y"), ("both", "both")];
const SNAP_ALIGN: &[(&str, &str)] =
    &[("none", "none"), ("start", "start"), ("center", "center"), ("end", "end")];

/// The fields of a scrolling property; `None` for any other property.
pub(super) fn scrolling(property: &str, tokens: &[Tok]) -> Option<Res<Fields>> {
    Some(match property {
        "overscroll-behavior" => overscroll(tokens),
        "overscroll-behavior-x" | "overscroll-behavior-inline" => {
            kw("overscroll-behavior-x", tokens, OVERSCROLL)
        }
        "overscroll-behavior-y" | "overscroll-behavior-block" => {
            kw("overscroll-behavior-y", tokens, OVERSCROLL)
        }
        "overflow-anchor" => kw("overflow-anchor", tokens, &[("auto", "auto"), ("none", "none")]),
        "scroll-snap-type" => snap_type(tokens),
        "scroll-snap-align" => snap_align(tokens),
        _ => return None,
    })
}

fn overscroll(tokens: &[Tok]) -> Res<Fields> {
    let (x, y) = pair(tokens, "overscroll-behavior takes one or two keywords")?;
    Ok(vec![
        ("overscroll-behavior-x", LoweredValue::Keyword(keyword(x, OVERSCROLL)?)),
        ("overscroll-behavior-y", LoweredValue::Keyword(keyword(y, OVERSCROLL)?)),
    ])
}

/// `none`, or the axes and how strictly they snap: `y mandatory`.
fn snap_type(tokens: &[Tok]) -> Res<Fields> {
    let (axes, strictness) = match tokens {
        [Tok::Ident(none)] if none == "none" => {
            return one("scroll-snap-type", LoweredValue::Text("none".to_owned()));
        }
        [axes] => (axes, "proximity"),
        [axes, strictness] => (axes, keyword(std::slice::from_ref(strictness), STRICTNESS)?),
        _ => return invalid("scroll-snap-type takes an axis and a strictness"),
    };
    let axes = keyword(std::slice::from_ref(axes), SNAP_AXES)?;
    one("scroll-snap-type", LoweredValue::Text(format!("{axes} {strictness}")))
}

/// The block alignment, then the inline one.
fn snap_align(tokens: &[Tok]) -> Res<Fields> {
    let (block, inline) = pair(tokens, "scroll-snap-align takes one or two keywords")?;
    let (block, inline) = (keyword(block, SNAP_ALIGN)?, keyword(inline, SNAP_ALIGN)?);
    one("scroll-snap-align", LoweredValue::Text(format!("{block} {inline}")))
}

fn pair<'a>(tokens: &'a [Tok], problem: &str) -> Res<(&'a [Tok], &'a [Tok])> {
    match tokens {
        [_] => Ok((tokens, tokens)),
        [_, _] => Ok(tokens.split_at(1)),
        _ => invalid(problem),
    }
}
