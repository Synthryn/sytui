use super::{
    Fields, Length, LengthExpr, LoweredValue, MAX_FLEX_WEIGHT, Res, SIZE, Tok, UNSIGNED, invalid,
    keyword, math, number, one, parse_length, unsupported, zero_length,
};

pub(super) fn flex_shorthand(tokens: &[Tok]) -> Res<Fields> {
    let (grow, shrink, basis) = match tokens {
        [Tok::Ident(word)] if word == "none" => (0.0, 0.0, Length::Auto),
        [Tok::Ident(word)] if word == "auto" => (1.0, 1.0, Length::Auto),
        [Tok::Ident(word)] if word == "initial" => (0.0, 1.0, Length::Auto),
        [] => return invalid("missing flex value"),
        _ => {
            let mut at = 0;
            let mut basis = None;
            if !matches!(tokens[0], Tok::Num(_)) {
                basis = Some(parse_length(&tokens[..1], SIZE)?);
                at = 1;
            }
            let mut weights = Vec::new();
            while weights.len() < 2 && matches!(tokens.get(at), Some(Tok::Num(_))) {
                weights.push(number(&tokens[at..=at])?);
                at += 1;
            }
            if basis.is_none() && at < tokens.len() {
                basis = Some(parse_length(&tokens[at..=at], SIZE)?);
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

pub(super) fn flex_weight(key: &'static str, tokens: &[Tok]) -> Res<Fields> {
    let weight = number(tokens)?;
    if !(0.0..=MAX_FLEX_WEIGHT).contains(&weight) {
        return invalid("flex weights must be within 0..=1000000");
    }
    one(key, LoweredValue::Number(weight))
}

/// `inline` and `flow-root` have no inline formatting context in cells and map to `block`.
/// The inline box kinds keep their name: in a block parent they shrink to their content.
pub(super) const DISPLAY: &[(&str, &str)] = &[
    ("block", "block"),
    ("flex", "flex"),
    ("grid", "grid"),
    ("none", "none"),
    ("inline", "block"),
    ("inline-block", "inline-block"),
    ("inline-flex", "inline-flex"),
    ("inline-grid", "inline-grid"),
    ("flow-root", "block"),
    // `-webkit-box` + `-webkit-box-orient: vertical` is vertical normal flow (line-clamp).
    ("-webkit-box", "block"),
];

pub(super) fn justify_content(word: &str) -> Res<&'static str> {
    Ok(match word {
        "normal" | "stretch" => "stretch",
        "flex-start" | "start" | "left" => "start",
        "flex-end" | "end" | "right" => "end",
        "center" => "center",
        "space-between" => "space-between",
        "space-around" => "space-around",
        "space-evenly" => "space-evenly",
        other => {
            return unsupported(format!(
                "justify-content `{other}` has no terminal meaning (start, end, center, stretch, space-between, space-around, space-evenly)"
            ));
        }
    })
}

pub(super) fn align_items(word: &str) -> Res<&'static str> {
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

pub(super) fn align_content(word: &str) -> Res<&'static str> {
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

pub(super) fn justify_item(word: &str) -> Res<&'static str> {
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

/// One alignment: a keyword, `safe` or `unsafe` before a position, or `first baseline`.
///
/// `safe` keeps an overflowing box at its start, which only a centred or end-aligned one leaves.
pub(super) fn aligned(tokens: &[Tok], keyword: fn(&str) -> Res<&'static str>) -> Res<&'static str> {
    let positioned = |word: &str| match keyword(word)? {
        place @ ("start" | "center" | "end") => Ok(place),
        _ => invalid("`safe` and `unsafe` take start, center or end"),
    };
    match tokens {
        [Tok::Ident(word)] => keyword(word),
        [Tok::Ident(first), Tok::Ident(baseline)] if baseline == "baseline" => {
            match first.as_str() {
                "first" => keyword(baseline),
                "last" => unsupported(
                    "`last baseline` is not supported: only the first line of a box has a baseline",
                ),
                _ => invalid("`baseline` takes `first` or `last` before it"),
            }
        }
        [Tok::Ident(safety), Tok::Ident(word)] if safety == "unsafe" => positioned(word),
        [Tok::Ident(safety), Tok::Ident(word)] if safety == "safe" => Ok(match positioned(word)? {
            "center" => "safe center",
            "end" => "safe end",
            start => start,
        }),
        _ => invalid("an alignment is one keyword, or `safe` or `unsafe` and a position"),
    }
}

/// The two alignments of a `place-*` value; the second repeats the first when it is left out.
fn halves(tokens: &[Tok]) -> Res<(&[Tok], &[Tok])> {
    let split = match tokens {
        [Tok::Ident(word), _, ..]
            if matches!(word.as_str(), "safe" | "unsafe" | "first" | "last") =>
        {
            2
        }
        _ => 1,
    };
    match tokens.split_at_checked(split) {
        Some((first, [])) => Ok((first, first)),
        Some((first, second)) => Ok((first, second)),
        None => invalid("place-* takes one or two alignments"),
    }
}

pub(super) fn place(
    keys: [&'static str; 2],
    tokens: &[Tok],
    first: fn(&str) -> Res<&'static str>,
    second: fn(&str) -> Res<&'static str>,
) -> Res<Fields> {
    let (a, b) = halves(tokens)?;
    Ok(vec![
        (keys[0], LoweredValue::Keyword(aligned(a, first)?)),
        (keys[1], LoweredValue::Keyword(aligned(b, second)?)),
    ])
}

pub(super) fn gap(tokens: &[Tok]) -> Res<Fields> {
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

pub(super) fn gap_value(token: &Tok) -> Res<Length> {
    if token.is_ident("normal") {
        return Ok(zero_length());
    }
    parse_length(std::slice::from_ref(token), UNSIGNED)
}

pub(super) fn overflow_value(tokens: &[Tok]) -> Res<&'static str> {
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
