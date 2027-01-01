//! Lowers CSS grid track lists, areas and placements to their text forms.

use super::{
    length::{UNSIGNED, parse_length},
    tokens::{Tok, split_commas},
    value::{Length, LengthExpr, LengthSum, Reason, Res, fail, invalid, unsupported},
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
        Tok::Func(name, args) if name == "fit-content" => {
            if bound != Bound::Single {
                return invalid("fit-content() is a track size of its own, not a minmax() bound");
            }
            Ok(format!("fit-content({})", fixed_track(args)?))
        }
        other => fixed_track(std::slice::from_ref(other)),
    }
}

/// The value of `vmin` or `vmax` in the two sides it is the smaller or the larger of.
fn viewport_sides(sides: &[LengthExpr]) -> Option<f64> {
    let [LengthExpr::Sum(width), LengthExpr::Sum(height)] = sides else { return None };
    let value = width.vw;
    let same = *width == LengthSum { vw: value, ..LengthSum::default() }
        && *height == LengthSum { vh: value, ..LengthSum::default() };
    same.then_some(value)
}

/// A track length: one unit, since a list keeps each track as a word.
fn fixed_track(tokens: &[Tok]) -> Res<String> {
    let mix = || unsupported("a track size takes one unit or a percentage, not a mix");
    let Length::Expr(length) = parse_length(tokens, UNSIGNED)? else { return mix() };
    let sum = match length {
        LengthExpr::Sum(sum) => sum,
        LengthExpr::Min(sides) => {
            let Some(value) = viewport_sides(&sides) else { return mix() };
            return Ok(format!("{}vmin", format_number(value)));
        }
        LengthExpr::Max(sides) => {
            let Some(value) = viewport_sides(&sides) else { return mix() };
            return Ok(format!("{}vmax", format_number(value)));
        }
    };
    let parts = [
        (sum.px, "px"),
        (sum.percent, "%"),
        (sum.vw, "vw"),
        (sum.vh, "vh"),
        (sum.em, "em"),
        (sum.ch, "ch"),
    ];
    let mut used = parts.into_iter().filter(|(value, _)| *value != 0.0);
    let (value, unit) = used.next().unwrap_or((0.0, "px"));
    if used.next().is_some() {
        return mix();
    }
    Ok(format!("{}{unit}", format_number(value)))
}

fn single(tokens: &[Tok]) -> Option<&Tok> {
    match tokens {
        [one] => Some(one),
        _ => None,
    }
}

/// `[a b]` line names, lowered as written.
fn line_names(names: &[Tok]) -> Res<String> {
    let words: Res<Vec<&str>> = names
        .iter()
        .map(|name| match name {
            Tok::Ident(word) if !matches!(word.as_str(), "span" | "auto") => Ok(word.as_str()),
            _ => invalid("a line name is an identifier other than span or auto"),
        })
        .collect();
    Ok(format!("[{}]", words?.join(" ")))
}

/// Whether a lowered track has a definite side, which auto repetition needs to count itself.
fn has_fixed_side(track: &str) -> bool {
    let fixed = |side: &str| {
        ["%", "px", "ch", "em", "vw", "vh", "vmin", "vmax"]
            .into_iter()
            .any(|unit| side.ends_with(unit))
    };
    match track.strip_prefix("minmax(").and_then(|rest| rest.strip_suffix(')')) {
        Some(sides) => sides.split(", ").any(fixed),
        None => fixed(track),
    }
}

/// Tracks of a list or repeat group, with what auto repetition has to know about them.
#[derive(Default)]
struct Tracks {
    words: Vec<String>,
    count: usize,
    all_fixed: bool,
}

impl Tracks {
    fn new() -> Self {
        Self { words: Vec::new(), count: 0, all_fixed: true }
    }

    fn push(&mut self, tok: &Tok) -> Res<()> {
        if let Tok::Bracket(names) = tok {
            self.words.push(line_names(names)?);
        } else {
            let text = track(tok, Bound::Single)?;
            self.all_fixed &= has_fixed_side(&text);
            self.words.push(text);
            self.count += 1;
        }
        Ok(())
    }
}

/// Lower a track list. `template` additionally admits `none`, line names and one level of
/// `repeat()`.
pub(super) fn parse_tracks(tokens: &[Tok], template: bool) -> Res<String> {
    if tokens.is_empty() {
        return invalid("missing track list");
    }
    if template && matches!(tokens, [Tok::Ident(none)] if none == "none") {
        return Ok("none".to_owned());
    }
    let mut out = Tracks::new();
    let mut expanded = 0_usize;
    let mut auto = false;
    for tok in tokens {
        match tok {
            Tok::Func(name, args) if name == "repeat" => {
                if !template {
                    return invalid("repeat() is not allowed in an implicit track list");
                }
                let (count, inner) = repeat(args)?;
                let label = match count {
                    Count::Times(count) => {
                        expanded += count * inner.count;
                        count.to_string()
                    }
                    Count::Auto(word) => {
                        if auto {
                            return invalid("a track list takes one auto repeat()");
                        }
                        auto = true;
                        expanded += inner.count;
                        word.to_owned()
                    }
                };
                out.all_fixed &= inner.all_fixed;
                out.words.push(format!("repeat({label}, {})", inner.words.join(" ")));
            }
            Tok::Bracket(_) if !template => {
                return invalid("line names are not allowed in an implicit track list");
            }
            other => {
                out.push(other)?;
                expanded += usize::from(!matches!(other, Tok::Bracket(_)));
            }
        }
        if expanded > MAX_TRACKS {
            return fail(Reason::LimitExceeded, "track list expands to more than 256 tracks");
        }
    }
    if auto && !out.all_fixed {
        return invalid("auto-fill and auto-fit need a fixed size on every track");
    }
    Ok(out.words.join(" "))
}

enum Count<'a> {
    Times(usize),
    Auto(&'a str),
}

fn repeat(args: &[Tok]) -> Res<(Count<'_>, Tracks)> {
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
            Count::Times(count)
        }
        [Tok::Ident(word)] if matches!(word.as_str(), "auto-fill" | "auto-fit") => {
            Count::Auto(word)
        }
        [Tok::Num(_)] => {
            return fail(Reason::LimitExceeded, "repeat count must be an integer within 1..=256");
        }
        _ => return invalid("repeat() count must be a positive integer, auto-fill or auto-fit"),
    };
    let mut inner = Tracks::new();
    for tok in &args[at + 1..] {
        inner.push(tok)?;
    }
    if inner.count == 0 {
        return invalid("repeat() needs at least one track");
    }
    Ok((count, inner))
}

/// Lower `grid-template-areas` to its quoted rows.
pub(super) fn parse_areas(tokens: &[Tok]) -> Res<String> {
    if matches!(tokens, [Tok::Ident(none)] if none == "none") {
        return Ok("none".to_owned());
    }
    let mut rows: Vec<Vec<&str>> = Vec::with_capacity(tokens.len());
    for tok in tokens {
        let Tok::Str(row) = tok else { return invalid("grid-template-areas is a list of strings") };
        let cells: Vec<&str> = row.split_whitespace().collect();
        if cells.is_empty() || rows.first().is_some_and(|first| first.len() != cells.len()) {
            return invalid("every area row needs the same number of cells");
        }
        if cells.len() > MAX_TRACKS || rows.len() == MAX_TRACKS {
            return fail(Reason::LimitExceeded, "grid-template-areas exceeds 256 tracks");
        }
        rows.push(cells);
    }
    if rows.is_empty() {
        return invalid("missing grid-template-areas");
    }
    // Each name must fill one rectangle: the bounding box of its cells holds nothing else.
    let mut bounds = std::collections::BTreeMap::<&str, ([usize; 4], usize)>::new();
    for (y, row) in rows.iter().enumerate() {
        for (x, &name) in row.iter().enumerate() {
            if name.bytes().all(|byte| byte == b'.') {
                continue;
            }
            let ([top, bottom, left, right], cells) =
                bounds.entry(name).or_insert(([y, y, x, x], 0));
            (*top, *bottom) = ((*top).min(y), (*bottom).max(y));
            (*left, *right) = ((*left).min(x), (*right).max(x));
            *cells += 1;
        }
    }
    if bounds.values().any(|([top, bottom, left, right], cells)| {
        (bottom - top + 1) * (right - left + 1) != *cells
    }) {
        return invalid("a named grid area must be a rectangle");
    }
    Ok(rows.iter().map(|row| format!("\"{}\"", row.join(" "))).collect::<Vec<_>>().join(" "))
}

/// Lower the `grid-template` shorthand to rows, columns and areas: `none`, `<rows> / <columns>`,
/// or `[<names>? <string> <size>? <names>?]+ [/ <columns>]?`.
pub(super) fn parse_grid_template(tokens: &[Tok]) -> Res<[String; 3]> {
    if matches!(tokens, [Tok::Ident(none)] if none == "none") {
        return Ok(["none", "none", "none"].map(str::to_owned));
    }
    let mut parts = tokens.split(|tok| matches!(tok, Tok::Slash));
    let (Some(rows), columns, None) = (parts.next(), parts.next(), parts.next()) else {
        return invalid("grid-template takes `<rows> / <columns>`");
    };
    if !rows.iter().any(|tok| matches!(tok, Tok::Str(_))) {
        let Some(columns) = columns else {
            return invalid("grid-template needs `/ <columns>` after its rows");
        };
        return Ok([parse_tracks(rows, true)?, parse_tracks(columns, true)?, "none".to_owned()]);
    }
    let auto = Tok::Ident("auto".to_owned());
    let mut areas = Vec::new();
    let mut tracks: Vec<Tok> = Vec::with_capacity(rows.len());
    let mut sized = true;
    for tok in rows {
        match tok {
            Tok::Str(_) => {
                if !sized {
                    tracks.push(auto.clone());
                }
                areas.push(tok.clone());
                sized = false;
            }
            Tok::Bracket(_) => {
                if !sized {
                    tracks.push(auto.clone());
                    sized = true;
                }
                tracks.push(tok.clone());
            }
            _ if sized => return invalid("grid-template takes one size after each area row"),
            size => {
                tracks.push(size.clone());
                sized = true;
            }
        }
    }
    if !sized {
        tracks.push(auto);
    }
    let columns = columns.map_or_else(|| Ok("none".to_owned()), |list| parse_tracks(list, true))?;
    Ok([parse_tracks(&tracks, true)?, columns, parse_areas(&areas)?])
}

/// Lower `grid-area`: `<row-start> / <column-start> / <row-end> / <column-end>`.
pub(super) fn parse_area(tokens: &[Tok]) -> Res<[String; 4]> {
    let parts: Vec<&[Tok]> = tokens.split(|tok| matches!(tok, Tok::Slash)).collect();
    if parts.len() > 4 {
        return invalid("grid-area takes up to four lines");
    }
    let mut lines: [String; 4] = Default::default();
    for (index, line) in lines.iter_mut().enumerate() {
        *line = match parts.get(index) {
            Some(part) => parse_placement(part)?,
            // An omitted line repeats the custom name of its opposite, else is auto.
            None => omitted_line(&parts, index.saturating_sub(if index == 1 { 1 } else { 2 })),
        };
    }
    Ok(lines)
}

/// The value an omitted placement takes from the part it mirrors.
fn omitted_line(parts: &[&[Tok]], from: usize) -> String {
    let from = parts.get(from).or_else(|| parts.first());
    match from {
        Some([Tok::Ident(word)]) if word != "auto" => word.clone(),
        _ => "auto".to_owned(),
    }
}

/// The end of a `grid-row` / `grid-column` that wrote only its start.
pub(super) fn omitted_end(start: &[Tok]) -> String {
    omitted_line(&[start], 0)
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

/// A `<custom-ident>` naming a line or an area.
fn custom_name(word: &str) -> Res<&str> {
    if matches!(word, "auto" | "span") {
        invalid("expected auto, a line number or name, or `span N`")
    } else {
        Ok(word)
    }
}

/// Lower one grid placement value: `auto`, a line number or name, or a span.
pub(super) fn parse_placement(tokens: &[Tok]) -> Res<String> {
    match tokens {
        [Tok::Ident(word)] if word == "auto" => Ok("auto".to_owned()),
        [Tok::Num(value)] => Ok(line(*value)?.to_string()),
        // Tailwind writes a line counted from the end as `calc(2 * -1)`.
        [Tok::Func(name, args)] if name == "calc" => match args.as_slice() {
            [Tok::Num(value), Tok::Star, Tok::Num(sign)] => Ok(line(value * sign)?.to_string()),
            _ => invalid("a grid line calc() is a number times -1"),
        },
        [Tok::Ident(word)] => Ok(custom_name(word)?.to_owned()),
        [Tok::Ident(word), rest @ ..] if word == "span" => {
            let (count, name) = match rest {
                [Tok::Num(count)] => (Some(*count), None),
                [Tok::Ident(name)] => (None, Some(custom_name(name)?)),
                [Tok::Num(count), Tok::Ident(name)] | [Tok::Ident(name), Tok::Num(count)] => {
                    (Some(*count), Some(custom_name(name)?))
                }
                _ => return invalid("span takes a count, a line name, or both"),
            };
            if count.is_some_and(|count| count < 1.0) {
                return invalid("span must be a positive integer");
            }
            let count = count.map(line).transpose()?;
            Ok(match (count, name) {
                (Some(count), Some(name)) => format!("span {count} {name}"),
                (Some(count), None) => format!("span {count}"),
                (None, name) => format!("span {}", name.unwrap_or_default()),
            })
        }
        [Tok::Num(value), Tok::Ident(name)] | [Tok::Ident(name), Tok::Num(value)] => {
            Ok(format!("{} {}", custom_name(name)?, line(*value)?))
        }
        _ => invalid("expected auto, a line number or name, or `span N`"),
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
