//! Property table: CSS declaration -> retained fields (shorthands expand to longhands).
use super::{
    color::parse_color,
    filter::parse_filter,
    grid::{parse_auto_flow, parse_placement, parse_tracks},
    length::{
        BASIS, LenRule, MAX_SIZE, RADIUS, SIGNED_AUTO, SIGNED_NO_PERCENT, SIZE, UNSIGNED,
        UNSIGNED_NO_PERCENT, parse_length,
    },
    math::{self, Calc},
    paint::{parse_gradient, parse_shadows},
    tokens::Tok,
    value::{Length, LengthExpr, LengthSum, LoweredValue, Reason, Res, fail, invalid, unsupported},
};

pub(super) type Fields = Vec<(&'static str, LoweredValue)>;

const MAX_FLEX_WEIGHT: f64 = 1_000_000.0;
const MAX_Z_INDEX: f64 = 1_000_000.0;
const MAX_FONT_FAMILY_BYTES: usize = 512;
const MAX_LINE_CLAMP: f64 = 1_000.0;
const MAX_ASPECT_TERM: f64 = 1_000_000.0;

#[expect(clippy::unnecessary_wraps, reason = "uniform handler signature")]
fn one(key: &'static str, value: LoweredValue) -> Res<Fields> {
    Ok(vec![(key, value)])
}

/// Single keyword mapped through `(css, canonical)` pairs.
fn keyword(tokens: &[Tok], table: &[(&str, &'static str)]) -> Res<&'static str> {
    let [Tok::Ident(word)] = tokens else {
        return invalid("expected a single keyword");
    };
    table.iter().find(|(css, _)| css == word).map(|(_, canonical)| *canonical).map_or_else(
        || {
            unsupported(format!(
                "`{word}` is not supported (supported: {})",
                table.iter().map(|(css, _)| *css).collect::<Vec<_>>().join(", ")
            ))
        },
        Ok,
    )
}

fn kw(key: &'static str, tokens: &[Tok], table: &[(&str, &'static str)]) -> Res<Fields> {
    one(key, LoweredValue::Keyword(keyword(tokens, table)?))
}

/// Numeric token run (number or math evaluating to a number).
pub(super) fn number(tokens: &[Tok]) -> Res<f64> {
    match tokens {
        [Tok::Num(value)] => Ok(*value),
        tokens if math::is_math(tokens) => match math::evaluate(tokens)? {
            Calc::Num(value) if value.is_finite() => Ok(value),
            Calc::Num(_) => fail(Reason::LimitExceeded, "number is not finite"),
            Calc::Len(_) => invalid("expected a number, found a length"),
        },
        _ => invalid("expected a number"),
    }
}

fn integer(tokens: &[Tok], min: f64, max: f64) -> Res<i64> {
    let value = number(tokens)?;
    if value.fract() != 0.0 {
        return invalid("expected an integer");
    }
    if !(min..=max).contains(&value) {
        return fail(Reason::LimitExceeded, format!("integer must be within {min}..={max}"));
    }
    #[expect(clippy::cast_possible_truncation, reason = "bounded and integral above")]
    Ok(value as i64)
}

fn length(key: &'static str, tokens: &[Tok], rule: LenRule) -> Res<Fields> {
    one(key, LoweredValue::Length(parse_length(tokens, rule)?))
}

fn zero_length() -> Length {
    Length::Expr(LengthExpr::Sum(LengthSum::default()))
}

#[derive(Clone, Copy)]
enum Family {
    Margin,
    Padding,
    Inset,
    BorderWidth,
    BorderStyle,
    BorderColor,
}

/// Side keys in `top, right, bottom, left` order.
const fn side_keys(family: Family) -> [&'static str; 4] {
    match family {
        Family::Margin => ["margin-top", "margin-right", "margin-bottom", "margin-left"],
        Family::Padding => ["padding-top", "padding-right", "padding-bottom", "padding-left"],
        Family::Inset => ["top", "right", "bottom", "left"],
        Family::BorderWidth => {
            ["border-top-width", "border-right-width", "border-bottom-width", "border-left-width"]
        }
        Family::BorderStyle => {
            ["border-top-style", "border-right-style", "border-bottom-style", "border-left-style"]
        }
        Family::BorderColor => {
            ["border-top-color", "border-right-color", "border-bottom-color", "border-left-color"]
        }
    }
}

/// Side indexes (0 top, 1 right, 2 bottom, 3 left) addressed by a property suffix; LTR/horizontal-tb.
fn sides_of(rest: &str) -> Option<&'static [usize]> {
    Some(match rest {
        "" => &[0, 1, 2, 3],
        "top" | "block-start" => &[0],
        "right" | "inline-end" => &[1],
        "bottom" | "block-end" => &[2],
        "left" | "inline-start" => &[3],
        "inline" => &[3, 1],
        "block" => &[0, 2],
        _ => return None,
    })
}

fn box_property(property: &str) -> Option<(Family, &'static [usize])> {
    for (name, family) in [("margin", Family::Margin), ("padding", Family::Padding)] {
        if let Some(rest) = property.strip_prefix(name) {
            let rest = if rest.is_empty() { "" } else { rest.strip_prefix('-')? };
            return sides_of(rest).map(|sides| (family, sides));
        }
    }
    if property == "inset" {
        return Some((Family::Inset, &[0, 1, 2, 3]));
    }
    if let Some(rest) = property.strip_prefix("inset-") {
        return sides_of(rest).map(|sides| (Family::Inset, sides));
    }
    if matches!(property, "top" | "right" | "bottom" | "left") {
        return sides_of(property).map(|sides| (Family::Inset, sides));
    }
    let rest = property.strip_prefix("border-")?;
    for (suffix, family) in [
        ("width", Family::BorderWidth),
        ("style", Family::BorderStyle),
        ("color", Family::BorderColor),
    ] {
        if rest == suffix {
            return Some((family, &[0, 1, 2, 3]));
        }
        if let Some(middle) = rest.strip_suffix(suffix).and_then(|m| m.strip_suffix('-')) {
            return sides_of(middle).filter(|sides| sides.len() < 4).map(|sides| (family, sides));
        }
    }
    None
}

fn border_width_value(tokens: &[Tok]) -> Res<Length> {
    if let [Tok::Ident(word)] = tokens {
        let px = match word.as_str() {
            "thin" => 1.0,
            "medium" => 3.0,
            "thick" => 5.0,
            _ => return unsupported(format!("`{word}` is not a border width")),
        };
        return Ok(Length::Expr(LengthExpr::Sum(LengthSum { px, ..LengthSum::default() })));
    }
    parse_length(tokens, UNSIGNED_NO_PERCENT)
}

const BORDER_STYLES: &[(&str, &str)] = &[
    ("none", "none"),
    ("hidden", "hidden"),
    ("solid", "solid"),
    ("dashed", "dashed"),
    ("dotted", "dotted"),
    ("double", "double"),
];

fn side_value(family: Family, tokens: &[Tok]) -> Res<LoweredValue> {
    Ok(match family {
        Family::Margin => LoweredValue::Length(parse_length(tokens, SIGNED_AUTO)?),
        Family::Padding => LoweredValue::Length(parse_length(tokens, UNSIGNED)?),
        Family::Inset => LoweredValue::Length(parse_length(tokens, SIGNED_AUTO)?),
        Family::BorderWidth => LoweredValue::Length(border_width_value(tokens)?),
        Family::BorderStyle => LoweredValue::Keyword(keyword(tokens, BORDER_STYLES)?),
        Family::BorderColor => LoweredValue::Color(parse_color(tokens)?),
    })
}

fn box_lower(family: Family, targets: &[usize], tokens: &[Tok]) -> Res<Fields> {
    let keys = side_keys(family);
    // Each side value is exactly one token; shorthand order is top, right, bottom, left.
    let sources: &[usize] = match (targets.len(), tokens.len()) {
        (4, 1) => &[0, 0, 0, 0],
        (4, 2) => &[0, 1, 0, 1],
        (4, 3) => &[0, 1, 2, 1],
        (4, 4) => &[0, 1, 2, 3],
        (2, 1) => &[0, 0],
        (2, 2) => &[0, 1],
        (1, 1) => &[0],
        _ => return invalid("wrong number of values for this property"),
    };
    sources
        .iter()
        .zip(targets)
        .map(|(source, target)| {
            Ok((keys[*target], side_value(family, std::slice::from_ref(&tokens[*source]))?))
        })
        .collect()
}

const CORNERS: [&str; 4] = [
    "border-top-left-radius",
    "border-top-right-radius",
    "border-bottom-right-radius",
    "border-bottom-left-radius",
];

fn radius(property: &str, tokens: &[Tok]) -> Option<Res<Fields>> {
    let targets: &[usize] = match property {
        "border-radius" => &[0, 1, 2, 3],
        "border-top-left-radius" | "border-start-start-radius" => &[0],
        "border-top-right-radius" | "border-start-end-radius" => &[1],
        "border-bottom-right-radius" | "border-end-end-radius" => &[2],
        "border-bottom-left-radius" | "border-end-start-radius" => &[3],
        _ => return None,
    };
    Some((|| {
        if tokens.iter().any(|tok| matches!(tok, Tok::Slash))
            || (targets.len() == 1 && tokens.len() != 1)
        {
            return unsupported("elliptical radii (`/` or two values) are not lowered");
        }
        let order: Vec<usize> = match (targets.len(), tokens.len()) {
            (1, _) => vec![0],
            (_, 1) => vec![0, 0, 0, 0],
            (_, 2) => vec![0, 1, 0, 1],
            (_, 3) => vec![0, 1, 2, 1],
            (_, 4) => vec![0, 1, 2, 3],
            _ => return invalid("border-radius takes one to four values"),
        };
        order
            .into_iter()
            .enumerate()
            .map(|(slot, source)| {
                let tok = &tokens[source];
                let value = parse_length(std::slice::from_ref(tok), RADIUS)?;
                Ok((CORNERS[targets[slot]], LoweredValue::Length(value)))
            })
            .collect()
    })())
}

fn flex_shorthand(tokens: &[Tok]) -> Res<Fields> {
    let (grow, shrink, basis) = match tokens {
        [Tok::Ident(word)] if word == "none" => (0.0, 0.0, Length::Auto),
        [Tok::Ident(word)] if word == "auto" => (1.0, 1.0, Length::Auto),
        [Tok::Ident(word)] if word == "initial" => (0.0, 1.0, Length::Auto),
        [] => return invalid("missing flex value"),
        _ => {
            let mut at = 0;
            let mut basis = None;
            if !matches!(tokens[0], Tok::Num(_)) {
                basis = Some(parse_length(&tokens[..1], BASIS)?);
                at = 1;
            }
            let mut weights = Vec::new();
            while weights.len() < 2 && matches!(tokens.get(at), Some(Tok::Num(_))) {
                weights.push(number(&tokens[at..=at])?);
                at += 1;
            }
            if basis.is_none() && at < tokens.len() {
                basis = Some(parse_length(&tokens[at..=at], BASIS)?);
                at += 1;
            }
            if at != tokens.len() {
                return invalid("flex takes <grow> <shrink>? <basis>?");
            }
            let basis = basis.unwrap_or_else(|| Length::Expr(LengthExpr::Sum(math::percent(0.0))));
            (weights.first().copied().unwrap_or(1.0), weights.get(1).copied().unwrap_or(1.0), basis)
        }
    };
    for weight in [grow, shrink] {
        if !(0.0..=MAX_FLEX_WEIGHT).contains(&weight) {
            return invalid("flex weights must be within 0..=1000000");
        }
    }
    Ok(vec![
        ("flex-grow", LoweredValue::Number(grow)),
        ("flex-shrink", LoweredValue::Number(shrink)),
        ("flex-basis", LoweredValue::Length(basis)),
    ])
}

fn flex_weight(key: &'static str, tokens: &[Tok]) -> Res<Fields> {
    let weight = number(tokens)?;
    if !(0.0..=MAX_FLEX_WEIGHT).contains(&weight) {
        return invalid("flex weights must be within 0..=1000000");
    }
    one(key, LoweredValue::Number(weight))
}

/// `inline*` and `flow-root` have no inline formatting context in cells (D-30): each maps to
/// its block-level equivalent.
const DISPLAY: &[(&str, &str)] = &[
    ("block", "block"),
    ("flex", "flex"),
    ("grid", "grid"),
    ("none", "none"),
    ("inline", "block"),
    ("inline-block", "block"),
    ("inline-flex", "flex"),
    ("inline-grid", "grid"),
    ("flow-root", "block"),
    // `-webkit-box` + `-webkit-box-orient: vertical` is vertical normal flow (line-clamp).
    ("-webkit-box", "block"),
];

fn justify_content(word: &str) -> Res<&'static str> {
    Ok(match word {
        "flex-start" | "start" | "left" | "normal" => "start",
        "flex-end" | "end" | "right" => "end",
        "center" => "center",
        "space-between" => "space-between",
        "space-around" => "space-around",
        "space-evenly" => "space-evenly",
        other => {
            return unsupported(format!(
                "justify-content `{other}` has no terminal meaning (start, end, center, space-between, space-around, space-evenly)"
            ));
        }
    })
}

fn align_items(word: &str) -> Res<&'static str> {
    Ok(match word {
        "flex-start" | "start" | "self-start" => "start",
        "flex-end" | "end" | "self-end" => "end",
        "center" => "center",
        "stretch" | "normal" => "stretch",
        "baseline" => "baseline",
        other => {
            return unsupported(format!(
                "alignment `{other}` has no terminal meaning (start, end, center, stretch, baseline)"
            ));
        }
    })
}

fn align_content(word: &str) -> Res<&'static str> {
    Ok(match word {
        "flex-start" | "start" => "start",
        "flex-end" | "end" => "end",
        "center" => "center",
        "stretch" | "normal" => "stretch",
        "space-between" => "space-between",
        "space-around" => "space-around",
        "space-evenly" => "space-evenly",
        other => {
            return unsupported(format!(
                "align-content `{other}` has no terminal meaning (start, end, center, stretch, space-*)"
            ));
        }
    })
}

fn justify_item(word: &str) -> Res<&'static str> {
    Ok(match word {
        "flex-start" | "start" | "left" | "self-start" => "start",
        "flex-end" | "end" | "right" | "self-end" => "end",
        "center" => "center",
        "stretch" | "normal" => "stretch",
        other => {
            return unsupported(format!(
                "justify alignment `{other}` has no terminal meaning (start, end, center, stretch)"
            ));
        }
    })
}

fn word(tokens: &[Tok]) -> Res<&str> {
    match tokens {
        [Tok::Ident(word)] => Ok(word),
        _ => invalid("expected a single keyword"),
    }
}

fn place(
    keys: [&'static str; 2],
    tokens: &[Tok],
    first: fn(&str) -> Res<&'static str>,
    second: fn(&str) -> Res<&'static str>,
) -> Res<Fields> {
    let (a, b) = match tokens {
        [one] => (one, one),
        [a, b] => (a, b),
        _ => return invalid("place-* takes one or two keywords"),
    };
    Ok(vec![
        (keys[0], LoweredValue::Keyword(first(word(std::slice::from_ref(a))?)?)),
        (keys[1], LoweredValue::Keyword(second(word(std::slice::from_ref(b))?)?)),
    ])
}

fn gap(tokens: &[Tok]) -> Res<Fields> {
    let (row, column) = match tokens {
        [one] => (one, one),
        [row, column] => (row, column),
        _ => return invalid("gap takes one or two values"),
    };
    Ok(vec![
        ("row-gap", LoweredValue::Length(gap_value(row)?)),
        ("column-gap", LoweredValue::Length(gap_value(column)?)),
    ])
}

fn gap_value(token: &Tok) -> Res<Length> {
    if token.is_ident("normal") {
        return Ok(zero_length());
    }
    parse_length(std::slice::from_ref(token), UNSIGNED)
}

fn overflow_value(tokens: &[Tok]) -> Res<&'static str> {
    // `auto` scrolls when content overflows; the terminal scroll container does exactly that.
    keyword(
        tokens,
        &[
            ("visible", "visible"),
            ("hidden", "hidden"),
            ("clip", "clip"),
            ("scroll", "scroll"),
            ("auto", "scroll"),
        ],
    )
}

fn font_family(tokens: &[Tok]) -> Res<String> {
    let mut families = Vec::new();
    for family in tokens.split(|tok| matches!(tok, Tok::Comma)) {
        let text = match family {
            [Tok::Str(name)] if !name.is_empty() && !name.contains('"') => format!("\"{name}\""),
            idents
                if !idents.is_empty() && idents.iter().all(|tok| matches!(tok, Tok::Ident(_))) =>
            {
                idents
                    .iter()
                    .filter_map(
                        |tok| if let Tok::Ident(name) = tok { Some(name.as_str()) } else { None },
                    )
                    .collect::<Vec<_>>()
                    .join(" ")
            }
            _ => return invalid("font-family takes comma-separated names"),
        };
        families.push(text);
    }
    let joined = families.join(", ");
    if joined.len() > MAX_FONT_FAMILY_BYTES {
        return fail(Reason::LimitExceeded, "font-family exceeds 512 bytes");
    }
    Ok(joined)
}

fn line_height(tokens: &[Tok]) -> Res<LoweredValue> {
    match tokens {
        [Tok::Ident(word)] if word == "normal" => Ok(LoweredValue::Keyword("normal")),
        [Tok::Num(_)] => number(tokens).and_then(unsigned_number),
        tokens if math::is_math(tokens) && matches!(math::evaluate(tokens)?, Calc::Num(_)) => {
            number(tokens).and_then(unsigned_number)
        }
        // A percentage line-height is relative to the font size, i.e. `em`.
        [Tok::Pct(value)] if *value >= 0.0 => {
            Ok(LoweredValue::Length(Length::Expr(LengthExpr::Sum(LengthSum {
                em: value / 100.0,
                ..LengthSum::default()
            }))))
        }
        tokens => Ok(LoweredValue::Length(parse_length(tokens, UNSIGNED_NO_PERCENT)?)),
    }
}

fn unsigned_number(value: f64) -> Res<LoweredValue> {
    if value < 0.0 {
        return invalid("line-height must not be negative");
    }
    Ok(LoweredValue::Number(value))
}

fn text_decoration(tokens: &[Tok]) -> Res<&'static str> {
    let (mut underline, mut line_through, mut overline) = (false, false, false);
    for tok in tokens {
        match tok {
            Tok::Ident(word) => match word.as_str() {
                "none" if tokens.len() == 1 => {}
                "underline" => underline = true,
                "line-through" => line_through = true,
                "overline" => overline = true,
                other => {
                    return unsupported(format!(
                        "text-decoration `{other}` is not lowered (none, underline, line-through, overline)"
                    ));
                }
            },
            _ => return invalid("text-decoration takes keywords"),
        }
    }
    Ok(match (underline, line_through, overline) {
        (false, false, false) => "none",
        (true, false, false) => "underline",
        (false, true, false) => "line-through",
        (false, false, true) => "overline",
        (true, true, false) => "underline line-through",
        (true, false, true) => "underline overline",
        (false, true, true) => "line-through overline",
        (true, true, true) => "underline line-through overline",
    })
}

fn opacity(tokens: &[Tok]) -> Res<f64> {
    match tokens {
        [Tok::Pct(value)] => Ok((value / 100.0).clamp(0.0, 1.0)),
        tokens => number(tokens).map(|value| value.clamp(0.0, 1.0)),
    }
}

const TEXT_WRAP: &[(&str, &str)] =
    &[("wrap", "wrap"), ("nowrap", "nowrap"), ("balance", "balance"), ("pretty", "pretty")];

/// Lower one declaration. `Ok(vec![])` is returned only for a consumed property with nothing to
/// retain: the documented `-webkit-box-orient: vertical` companion and the neutral values of
/// the route-limited effects (`mix-blend-mode: normal`, `text-shadow: none`, ...).
#[expect(clippy::too_many_lines, reason = "one flat property table")]
pub(super) fn lower_property(property: &str, tokens: &[Tok]) -> Res<Fields> {
    if let Some((family, targets)) = box_property(property) {
        return box_lower(family, targets, tokens);
    }
    if let Some(fields) = radius(property, tokens) {
        return fields;
    }
    match property {
        "display" => kw("display", tokens, DISPLAY),
        "box-sizing" => kw(
            "box-sizing",
            tokens,
            &[("border-box", "border-box"), ("content-box", "content-box")],
        ),
        "-webkit-box-orient" => match keyword(tokens, &[("vertical", "vertical")]) {
            Ok(_) => Ok(Vec::new()),
            Err(_) => unsupported("only `-webkit-box-orient: vertical` (line-clamp) is lowered"),
        },
        "flex-direction" => kw(
            "flex-direction",
            tokens,
            &[
                ("row", "row"),
                ("row-reverse", "row-reverse"),
                ("column", "column"),
                ("column-reverse", "column-reverse"),
            ],
        ),
        "flex-wrap" => kw(
            "flex-wrap",
            tokens,
            &[("nowrap", "nowrap"), ("wrap", "wrap"), ("wrap-reverse", "wrap-reverse")],
        ),
        "flex" => flex_shorthand(tokens),
        "flex-grow" => flex_weight("flex-grow", tokens),
        "flex-shrink" => flex_weight("flex-shrink", tokens),
        "flex-basis" => length("flex-basis", tokens, BASIS),
        "order" => one("order", LoweredValue::Integer(integer(tokens, -MAX_Z_INDEX, MAX_Z_INDEX)?)),
        "justify-content" => {
            one("justify-content", LoweredValue::Keyword(justify_content(word(tokens)?)?))
        }
        "align-items" => one("align-items", LoweredValue::Keyword(align_items(word(tokens)?)?)),
        "justify-items" => {
            one("justify-items", LoweredValue::Keyword(justify_item(word(tokens)?)?))
        }
        "justify-self" => match word(tokens)? {
            "auto" => one("justify-self", LoweredValue::Keyword("auto")),
            other => one("justify-self", LoweredValue::Keyword(justify_item(other)?)),
        },
        "align-self" => match word(tokens)? {
            "auto" => one("align-self", LoweredValue::Keyword("auto")),
            other => one("align-self", LoweredValue::Keyword(align_items(other)?)),
        },
        "align-content" => {
            one("align-content", LoweredValue::Keyword(align_content(word(tokens)?)?))
        }
        "place-content" => {
            place(["align-content", "justify-content"], tokens, align_content, justify_content)
        }
        "place-items" => place(["align-items", "justify-items"], tokens, align_items, justify_item),
        "place-self" => place(["align-self", "justify-self"], tokens, align_items, justify_item),
        "gap" | "grid-gap" => gap(tokens),
        "row-gap" | "grid-row-gap" => {
            one("row-gap", LoweredValue::Length(gap_value(single(tokens)?)?))
        }
        "column-gap" | "grid-column-gap" => {
            one("column-gap", LoweredValue::Length(gap_value(single(tokens)?)?))
        }
        "grid-template-columns" => {
            one("grid-template-columns", LoweredValue::Text(parse_tracks(tokens, true)?))
        }
        "grid-template-rows" => {
            one("grid-template-rows", LoweredValue::Text(parse_tracks(tokens, true)?))
        }
        "grid-auto-columns" => {
            one("grid-auto-columns", LoweredValue::Text(parse_tracks(tokens, false)?))
        }
        "grid-auto-rows" => one("grid-auto-rows", LoweredValue::Text(parse_tracks(tokens, false)?)),
        "grid-auto-flow" => one("grid-auto-flow", LoweredValue::Text(parse_auto_flow(tokens)?)),
        "grid-column" => placement_pair(["grid-column-start", "grid-column-end"], tokens),
        "grid-row" => placement_pair(["grid-row-start", "grid-row-end"], tokens),
        "grid-column-start" => {
            one("grid-column-start", LoweredValue::Text(parse_placement(tokens)?))
        }
        "grid-column-end" => one("grid-column-end", LoweredValue::Text(parse_placement(tokens)?)),
        "grid-row-start" => one("grid-row-start", LoweredValue::Text(parse_placement(tokens)?)),
        "grid-row-end" => one("grid-row-end", LoweredValue::Text(parse_placement(tokens)?)),
        "aspect-ratio" => one("aspect-ratio", LoweredValue::Text(aspect_ratio(tokens)?)),
        "width" | "inline-size" => length("width", tokens, SIZE),
        "height" | "block-size" => length("height", tokens, SIZE),
        "min-width" | "min-inline-size" => length("min-width", tokens, SIZE),
        "min-height" | "min-block-size" => length("min-height", tokens, SIZE),
        "max-width" | "max-inline-size" => length("max-width", tokens, MAX_SIZE),
        "max-height" | "max-block-size" => length("max-height", tokens, MAX_SIZE),
        "position" => kw(
            "position",
            tokens,
            &[
                ("static", "static"),
                ("relative", "relative"),
                ("absolute", "absolute"),
                ("fixed", "fixed"),
                ("sticky", "sticky"),
            ],
        ),
        "z-index" => match tokens {
            [Tok::Ident(auto)] if auto == "auto" => one("z-index", LoweredValue::Keyword("auto")),
            _ => one("z-index", LoweredValue::Integer(integer(tokens, -MAX_Z_INDEX, MAX_Z_INDEX)?)),
        },
        "overflow" => {
            let (x, y) = match tokens {
                [one] => (one, one),
                [x, y] => (x, y),
                _ => return invalid("overflow takes one or two keywords"),
            };
            Ok(vec![
                ("overflow-x", LoweredValue::Keyword(overflow_value(std::slice::from_ref(x))?)),
                ("overflow-y", LoweredValue::Keyword(overflow_value(std::slice::from_ref(y))?)),
            ])
        }
        "overflow-x" => one("overflow-x", LoweredValue::Keyword(overflow_value(tokens)?)),
        "overflow-y" => one("overflow-y", LoweredValue::Keyword(overflow_value(tokens)?)),
        "visibility" => kw("visibility", tokens, &[("visible", "visible"), ("hidden", "hidden")]),
        "text-overflow" => {
            kw("text-overflow", tokens, &[("clip", "clip"), ("ellipsis", "ellipsis")])
        }
        "-webkit-line-clamp" | "line-clamp" => match tokens {
            [Tok::Ident(none)] if none == "none" => {
                one("line-clamp", LoweredValue::Keyword("none"))
            }
            _ => one("line-clamp", LoweredValue::Integer(integer(tokens, 1.0, MAX_LINE_CLAMP)?)),
        },
        "font-family" => one("font-family", LoweredValue::Text(font_family(tokens)?)),
        "font-size" => length("font-size", tokens, UNSIGNED),
        "font-weight" => match tokens {
            [Tok::Ident(word)] if word == "normal" => {
                one("font-weight", LoweredValue::Integer(400))
            }
            [Tok::Ident(word)] if word == "bold" => one("font-weight", LoweredValue::Integer(700)),
            _ => one("font-weight", LoweredValue::Integer(integer(tokens, 1.0, 1000.0)?)),
        },
        "font-style" => kw(
            "font-style",
            tokens,
            &[("normal", "normal"), ("italic", "italic"), ("oblique", "oblique")],
        ),
        // SyTUI terminal emphasis, written by the `dim` and `inverse` utilities.
        "text-intensity" => kw("text-intensity", tokens, &[("normal", "normal"), ("dim", "dim")]),
        "text-inverse" => {
            kw("text-inverse", tokens, &[("normal", "normal"), ("inverse", "inverse")])
        }
        "line-height" => one("line-height", line_height(tokens)?),
        "letter-spacing" => match tokens {
            [Tok::Ident(word)] if word == "normal" => {
                one("letter-spacing", LoweredValue::Length(zero_length()))
            }
            _ => length("letter-spacing", tokens, SIGNED_NO_PERCENT),
        },
        "text-align" => kw(
            "text-align",
            tokens,
            &[
                ("start", "start"),
                ("left", "start"),
                ("center", "center"),
                ("end", "end"),
                ("right", "end"),
            ],
        ),
        "text-decoration" | "text-decoration-line" => {
            one("text-decoration", LoweredValue::Keyword(text_decoration(tokens)?))
        }
        "text-transform" => kw(
            "text-transform",
            tokens,
            &[
                ("none", "none"),
                ("uppercase", "uppercase"),
                ("lowercase", "lowercase"),
                ("capitalize", "capitalize"),
            ],
        ),
        "text-wrap" => kw("text-wrap", tokens, TEXT_WRAP),
        "white-space" => kw(
            "white-space",
            tokens,
            &[
                ("normal", "normal"),
                ("nowrap", "nowrap"),
                ("pre", "pre"),
                ("pre-wrap", "pre-wrap"),
                ("pre-line", "pre-line"),
                ("break-spaces", "break-spaces"),
            ],
        ),
        "overflow-wrap" | "word-wrap" => kw(
            "overflow-wrap",
            tokens,
            &[("normal", "normal"), ("break-word", "break-word"), ("anywhere", "anywhere")],
        ),
        "word-break" => kw(
            "word-break",
            tokens,
            &[("normal", "normal"), ("break-all", "break-all"), ("keep-all", "keep-all")],
        ),
        "color" => one("color", LoweredValue::Color(parse_color(tokens)?)),
        "background-color" => one("background-color", LoweredValue::Color(parse_color(tokens)?)),
        "fill" => auto_color("fill", tokens),
        "accent-color" => auto_color("accent-color", tokens),
        "caret-color" => auto_color("caret-color", tokens),
        "outline-color" => one("outline-color", LoweredValue::Color(parse_color(tokens)?)),
        "outline-style" => kw("outline-style", tokens, BORDER_STYLES),
        "outline-width" => one("outline-width", LoweredValue::Length(border_width_value(tokens)?)),
        "outline-offset" => length("outline-offset", tokens, SIGNED_NO_PERCENT),
        "background-image" => {
            one("background-image", LoweredValue::Gradient(parse_gradient(tokens)?))
        }
        "box-shadow" => one("box-shadow", LoweredValue::Shadows(parse_shadows(tokens)?)),
        "opacity" => one("opacity", LoweredValue::Number(opacity(tokens)?)),
        "container-type" => kw(
            "container-type",
            tokens,
            &[("normal", "normal"), ("inline-size", "inline-size"), ("size", "size")],
        ),
        "container-name" => match tokens {
            [Tok::Ident(name)] if name != "none" => {
                one("container-name", LoweredValue::Text(name.clone()))
            }
            [Tok::Ident(_)] => one("container-name", LoweredValue::Keyword("none")),
            _ => unsupported("container-name takes one identifier"),
        },
        "transition-property" => transition_property(tokens),
        "transition-duration" => {
            one("transition-duration", LoweredValue::Integer(time_ms(tokens)?))
        }
        "transition-delay" => one("transition-delay", LoweredValue::Integer(time_ms(tokens)?)),
        "transition-timing-function" => {
            let groups = split_commas(tokens);
            let Some(first) = groups.first() else {
                return invalid("expected a timing function");
            };
            one("transition-timing-function", LoweredValue::Text(timing_text(first)?))
        }
        // Discrete behaviour changes nothing for the interpolated colour and opacity tracks.
        "transition-behavior" => Ok(Vec::new()),
        "animation" => animation(tokens),
        "translate" => one("translate", super::transform::translate(tokens)?),
        "scale" => one("scale", super::transform::scale(tokens)?),
        "filter" => one("filter", LoweredValue::Filter(parse_filter(tokens)?)),
        "isolation" => kw("isolation", tokens, &[("auto", "auto"), ("isolate", "isolate")]),
        "backdrop-filter" | "-webkit-backdrop-filter" => route_limited(
            is_none(tokens),
            "backdrop-filter needs the pixels behind the element, which cells do not have",
        ),
        "mix-blend-mode" => route_limited(
            matches!(tokens, [Tok::Ident(word)] if word == "normal"),
            "mix-blend-mode needs per-pixel blending of the element with its backdrop",
        ),
        "text-shadow" => route_limited(
            is_none(tokens),
            "text-shadow needs sub-cell glyph offsets; cells draw glyphs on the grid",
        ),
        other => fail(
            Reason::UnsupportedProperty,
            format!("property `{other}` is outside the C3.1 lowering set"),
        ),
    }
}

/// `none`, or a value `var()` emptied (invalid at computed-value time, so the initial value).
fn is_none(tokens: &[Tok]) -> bool {
    tokens.is_empty() || matches!(tokens, [Tok::Ident(word)] if word == "none")
}

/// An effect the cell route cannot draw: its neutral value lowers to nothing, anything else is
/// reported as route-limited.
fn route_limited(neutral: bool, detail: &str) -> Res<Fields> {
    if neutral { Ok(Vec::new()) } else { fail(Reason::RouteLimited, detail) }
}

/// A colour property that also takes `auto` or `none`.
fn auto_color(key: &'static str, tokens: &[Tok]) -> Res<Fields> {
    match tokens {
        [Tok::Ident(word)] if word == "auto" => one(key, LoweredValue::Keyword("auto")),
        [Tok::Ident(word)] if word == "none" => one(key, LoweredValue::Keyword("none")),
        _ => one(key, LoweredValue::Color(parse_color(tokens)?)),
    }
}

/// `auto`, `<number>` or `<number> / <number>` as canonical `numerator/denominator` integers
/// (thousandths, reduced); a zero term is a degenerate ratio, which is `auto`.
fn aspect_ratio(tokens: &[Tok]) -> Res<String> {
    // `auto <ratio>` prefers the ratio on boxes without an intrinsic one, which is every box here.
    let tokens = match tokens {
        [first, rest @ ..] if first.is_ident("auto") && !rest.is_empty() => rest,
        _ => tokens,
    };
    if matches!(tokens, [Tok::Ident(word)] if word == "auto") {
        return Ok("auto".to_owned());
    }
    let mut parts = tokens.split(|tok| matches!(tok, Tok::Slash));
    let (Some(numerator), denominator, None) = (parts.next(), parts.next(), parts.next()) else {
        return invalid("aspect-ratio takes `auto` or `<number> [/ <number>]`");
    };
    let numerator = number(numerator)?;
    let denominator = denominator.map_or(Ok(1.0), number)?;
    if numerator < 0.0 || denominator < 0.0 {
        return invalid("aspect-ratio terms cannot be negative");
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "bounded non-negative terms scaled to thousandths"
    )]
    let scaled = |value: f64| (value.min(MAX_ASPECT_TERM) * 1000.0).round() as u64;
    let (numerator, denominator) = (scaled(numerator), scaled(denominator));
    if numerator == 0 || denominator == 0 {
        return Ok("auto".to_owned());
    }
    let divisor = gcd(numerator, denominator);
    Ok(format!("{}/{}", numerator / divisor, denominator / divisor))
}

fn gcd(mut left: u64, mut right: u64) -> u64 {
    while right != 0 {
        (left, right) = (right, left % right);
    }
    left
}

fn single(tokens: &[Tok]) -> Res<&Tok> {
    match tokens {
        [one] => Ok(one),
        _ => invalid("expected a single value"),
    }
}

fn placement_pair(keys: [&'static str; 2], tokens: &[Tok]) -> Res<Fields> {
    let mut parts = tokens.split(|tok| matches!(tok, Tok::Slash));
    let (Some(start), end, None) = (parts.next(), parts.next(), parts.next()) else {
        return invalid("placement takes `<start> / <end>`");
    };
    let start_text = parse_placement(start)?;
    let end_text = match end {
        Some(end) => parse_placement(end)?,
        None => "auto".to_owned(),
    };
    Ok(vec![(keys[0], LoweredValue::Text(start_text)), (keys[1], LoweredValue::Text(end_text))])
}

fn split_commas(tokens: &[Tok]) -> Vec<&[Tok]> {
    tokens.split(|token| matches!(token, Tok::Comma)).collect()
}

/// `transition-property`: `none`, or a comma list of property names kept as bounded text.
fn transition_property(tokens: &[Tok]) -> Res<Fields> {
    if is_none(tokens) {
        return one("transition-property", LoweredValue::Keyword("none"));
    }
    let mut names = Vec::new();
    for group in split_commas(tokens) {
        let [Tok::Ident(name)] = group else {
            return invalid("transition-property takes a comma list of property names");
        };
        names.push(name.as_str());
    }
    one("transition-property", LoweredValue::Text(names.join(",")))
}

/// The first `<time>` of a list, in whole milliseconds (`0..=32768`, the motion contract bound).
fn time_ms(tokens: &[Tok]) -> Res<i64> {
    let groups = split_commas(tokens);
    let Some(&[Tok::Dim(value, ref unit)]) = groups.first().copied() else {
        return invalid("expected a time such as 150ms or 0.2s");
    };
    let ms = match unit.as_str() {
        "ms" => value,
        "s" => value * 1000.0,
        _ => return invalid("a time uses the ms or s unit"),
    };
    if !ms.is_finite() || !(0.0..=32_768.0).contains(&ms) {
        return invalid("time is outside 0..=32768ms");
    }
    #[expect(clippy::cast_possible_truncation, reason = "bounded to 0..=32768 above")]
    Ok(ms.round() as i64)
}

/// Canonical timing text: a named curve, `cubic-bezier(x1,y1,x2,y2)` or `steps(n,start|end)`.
fn timing_text(tokens: &[Tok]) -> Res<String> {
    match tokens {
        [Tok::Ident(word)]
            if matches!(
                word.as_str(),
                "ease"
                    | "ease-in"
                    | "ease-out"
                    | "ease-in-out"
                    | "linear"
                    | "step-start"
                    | "step-end"
            ) =>
        {
            Ok(word.clone())
        }
        [Tok::Func(name, args)] if name == "cubic-bezier" => {
            let mut points = Vec::new();
            for group in split_commas(args) {
                points.push(number(group)?);
            }
            let [x1, y1, x2, y2] = points.as_slice() else {
                return invalid("cubic-bezier takes four numbers");
            };
            Ok(format!("cubic-bezier({x1},{y1},{x2},{y2})"))
        }
        [Tok::Func(name, args)] if name == "steps" => {
            let groups = split_commas(args);
            let count = number(groups.first().copied().unwrap_or_default())?;
            let start = matches!(groups.get(1), Some([Tok::Ident(word)]) if word == "start" || word == "jump-start");
            Ok(format!("steps({count},{})", if start { "start" } else { "end" }))
        }
        _ => unsupported("timing function is not a bounded named curve, cubic-bezier or steps"),
    }
}

/// `animation` shorthand of one animation: `name|duration_ms|timing|iterations|delay_ms`
/// (`iterations` 0 is infinite); `none` clears it. Keyframes resolve by name in the evaluator.
fn animation(tokens: &[Tok]) -> Res<Fields> {
    if is_none(tokens) {
        return one("animation", LoweredValue::Keyword("none"));
    }
    let groups = split_commas(tokens);
    let [group] = groups.as_slice() else {
        return unsupported("only one animation per element is lowered");
    };
    let (mut name, mut timing, mut iterations) = (None, "ease".to_owned(), 1_i64);
    let mut times = Vec::new();
    let mut at = 0;
    while at < group.len() {
        match &group[at] {
            Tok::Dim(..) => times.push(time_ms(&group[at..=at])?),
            Tok::Num(count) => {
                #[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
                {
                    iterations = count.clamp(0.0, 32_768.0).round() as i64;
                }
                // A finite zero count would play nothing; the lowered 0 means infinite.
                iterations = iterations.max(1);
            }
            Tok::Ident(word) if word == "infinite" => iterations = 0,
            Tok::Ident(word)
                if matches!(
                    word.as_str(),
                    "ease"
                        | "ease-in"
                        | "ease-out"
                        | "ease-in-out"
                        | "linear"
                        | "step-start"
                        | "step-end"
                ) =>
            {
                timing.clone_from(word);
            }
            Tok::Func(..) => timing = timing_text(&group[at..=at])?,
            Tok::Ident(word) => name = Some(word.clone()),
            _ => return invalid("unexpected token in animation"),
        }
        at += 1;
    }
    let Some(name) = name else { return invalid("animation needs a keyframes name") };
    let duration = times.first().copied().unwrap_or(0);
    let delay = times.get(1).copied().unwrap_or(0);
    one("animation", LoweredValue::Text(format!("{name}|{duration}|{timing}|{iterations}|{delay}")))
}
