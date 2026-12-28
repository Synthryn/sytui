use super::{
    length::{UNSIGNED, parse_length},
    tokens::{Tok, split_commas},
    value::{Length, LengthExpr, Reason, Res, fail, invalid, unsupported},
};

/// Largest expanded track count, repeat count, and line/span magnitude.
const MAX_TRACKS: usize = 256;
const MAX_LINE: f64 = 256.0;

/// Shortest decimal text that round-trips the value to six places.
pub(super) fn format_number(value: f64) -> String {
    let text = format!("{value:.6}");
    let text = text.trim_end_matches('0').trim_end_matches('.');
    if text.is_empty() || text == "-0" { "0".to_owned() } else { text.to_owned() }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Bound {
    Min,
    Max,
    Single,
}

fn track(tok: &Tok, bound: Bound) -> Res<String> {
    match tok {
        Tok::Ident(word) if matches!(word.as_str(), "auto" | "min-content" | "max-content") => {
            Ok(word.clone())
        }
        Tok::Ident(word) => unsupported(format!(
            "track `{word}` is not lowered (auto, min-content, max-content, lengths, %, fr, minmax(), repeat())"
        )),
        Tok::Dim(value, unit) if unit == "fr" => {
            if bound == Bound::Min {
                return invalid("a minmax() minimum cannot be flexible");
            }
            if *value <= 0.0 {
                return invalid("fr tracks must be positive");
            }
            Ok(format!("{}fr", format_number(*value)))
        }
        Tok::Func(name, args) if name == "minmax" && bound == Bound::Single => {
            let parts = split_commas(args);
            let [min, max] = parts.as_slice() else {
                return invalid("minmax() takes two arguments");
            };
            let (Some(min), Some(max)) = (single(min), single(max)) else {
                return invalid("minmax() arguments are single track sizes");
            };
            Ok(format!("minmax({}, {})", track(min, Bound::Min)?, track(max, Bound::Max)?))
        }
        Tok::Func(name, _) if name == "minmax" => invalid("minmax() cannot nest"),
        Tok::Func(name, _) if name == "fit-content" => {
            unsupported("fit-content() tracks are not lowered; use max-content or minmax()")
        }
        other => match parse_length(std::slice::from_ref(other), UNSIGNED)? {
            Length::Expr(LengthExpr::Sum(sum))
                if sum.vw == 0.0
                    && sum.vh == 0.0
                    && sum.em == 0.0
                    && [sum.px, sum.percent, sum.ch]
                        .iter()
                        .filter(|part| **part != 0.0)
                        .count()
                        <= 1 =>
            {
                Ok(if sum.percent != 0.0 {
                    format!("{}%", format_number(sum.percent))
                } else if sum.ch != 0.0 {
                    format!("{}ch", format_number(sum.ch))
                } else {
                    format!("{}px", format_number(sum.px))
                })
            }
            _ => unsupported("track sizes accept one of px/rem, ch or a percentage, not a mix"),
        },
    }
}

fn single(tokens: &[Tok]) -> Option<&Tok> {
    match tokens {
        [one] => Some(one),
        _ => None,
    }
}

/// Lower a track list. `template` additionally admits `none` and one level of `repeat()`.
pub(super) fn parse_tracks(tokens: &[Tok], template: bool) -> Res<String> {
    if tokens.is_empty() {
        return invalid("missing track list");
    }
    if template && matches!(tokens, [Tok::Ident(none)] if none == "none") {
        return Ok("none".to_owned());
    }
    let mut out = Vec::new();
    let mut expanded = 0_usize;
    for tok in tokens {
        match tok {
            Tok::Func(name, args) if name == "repeat" => {
                if !template {
                    return invalid("repeat() is not allowed in an implicit track list");
                }
                let (count, text, inner) = repeat(args)?;
                expanded += count * inner;
                out.push(text);
            }
            other => {
                out.push(track(other, Bound::Single)?);
                expanded += 1;
            }
        }
        if expanded > MAX_TRACKS {
            return fail(Reason::LimitExceeded, "track list expands to more than 256 tracks");
        }
    }
    Ok(out.join(" "))
}

fn repeat(args: &[Tok]) -> Res<(usize, String, usize)> {
    let at = args.iter().position(|tok| matches!(tok, Tok::Comma));
    let Some(at) = at else { return invalid("repeat() takes a count and a track list") };
    let count = match &args[..at] {
        [Tok::Num(value)] if value.fract() == 0.0 && *value >= 1.0 && *value <= MAX_LINE => {
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "bounded integral count"
            )]
            let count = *value as usize;
            count
        }
        [Tok::Ident(word)] if word.starts_with("auto-") => {
            return unsupported(
                "repeat(auto-fill|auto-fit) needs the container size; use an explicit count",
            );
        }
        [Tok::Num(_)] => {
            return fail(Reason::LimitExceeded, "repeat count must be an integer within 1..=256");
        }
        _ => return invalid("repeat() count must be a positive integer"),
    };
    let list = &args[at + 1..];
    if list.is_empty() {
        return invalid("repeat() needs at least one track");
    }
    let inner: Res<Vec<String>> = list.iter().map(|tok| track(tok, Bound::Single)).collect();
    let inner = inner?;
    let text = format!("repeat({count}, {})", inner.join(" "));
    Ok((count, text, inner.len()))
}

/// Lower `grid-auto-flow`.
pub(super) fn parse_auto_flow(tokens: &[Tok]) -> Res<String> {
    let mut column = None;
    let mut dense = false;
    for tok in tokens {
        match tok {
            Tok::Ident(word) if word == "row" && column.is_none() => column = Some(false),
            Tok::Ident(word) if word == "column" && column.is_none() => column = Some(true),
            Tok::Ident(word) if word == "dense" && !dense => dense = true,
            _ => return invalid("grid-auto-flow is row|column with optional dense"),
        }
    }
    if tokens.is_empty() {
        return invalid("missing grid-auto-flow");
    }
    let axis = if column == Some(true) { "column" } else { "row" };
    Ok(if dense { format!("{axis} dense") } else { axis.to_owned() })
}

fn line(value: f64) -> Res<i64> {
    if value.fract() != 0.0 || value == 0.0 {
        return invalid("grid lines are non-zero integers");
    }
    if value.abs() > MAX_LINE {
        return fail(Reason::LimitExceeded, "grid line or span exceeds 256");
    }
    #[expect(clippy::cast_possible_truncation, reason = "bounded integral line")]
    Ok(value as i64)
}

/// Lower one grid placement value (`auto`, line, or `span N`).
pub(super) fn parse_placement(tokens: &[Tok]) -> Res<String> {
    match tokens {
        [Tok::Ident(word)] if word == "auto" => Ok("auto".to_owned()),
        [Tok::Num(value)] => Ok(line(*value)?.to_string()),
        // Tailwind writes a line counted from the end as `calc(2 * -1)`.
        [Tok::Func(name, args)] if name == "calc" => match args.as_slice() {
            [Tok::Num(value), Tok::Star, Tok::Num(sign)] => Ok(line(value * sign)?.to_string()),
            _ => invalid("a grid line calc() is a number times -1"),
        },
        [Tok::Ident(word), Tok::Num(value)] if word == "span" => {
            if *value < 1.0 {
                return invalid("span must be a positive integer");
            }
            Ok(format!("span {}", line(*value)?))
        }
        [Tok::Ident(word)] | [Tok::Ident(word), _] => unsupported(format!(
            "named grid line or area `{word}` is not lowered; use numeric lines or span"
        )),
        _ => invalid("expected auto, a line number, or `span N`"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_counted_from_the_end_lowers_to_a_negative_line() {
        let calc = Tok::Func("calc".to_owned(), vec![Tok::Num(1.0), Tok::Star, Tok::Num(-1.0)]);
        assert_eq!(parse_placement(&[calc]).ok().as_deref(), Some("-1"));
    }
}
