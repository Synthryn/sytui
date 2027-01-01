//! Decode lowered grid values: track lists, named areas, placements and the auto flow.
use crate::{
    LayoutGridArea, LayoutGridAreas, LayoutGridBound, LayoutGridFlow, LayoutGridLine,
    LayoutGridNamedArea, LayoutGridRepeat, LayoutGridTemplate, LayoutGridTrack, SpacingRounding,
};

use super::super::LayoutMappingError;
use super::{Basis, Expr, evaluate, quantize};

fn track_bound(word: &str, basis: &Basis, min_side: bool) -> Option<LayoutGridBound> {
    Some(match word {
        "auto" => LayoutGridBound::Auto,
        "min-content" => LayoutGridBound::MinContent,
        "max-content" => LayoutGridBound::MaxContent,
        _ if word.ends_with("fr") && !min_side => {
            let value = word.trim_end_matches("fr").parse::<f64>().ok()?;
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "bounded positive weight in thousandths"
            )]
            let milli = (value * 1000.0).round() as u32;
            LayoutGridBound::Fr(milli)
        }
        _ if word.ends_with('%') => {
            let value = word.trim_end_matches('%').parse::<f64>().ok()?;
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "bounded percentage in basis points"
            )]
            let points = (value * 100.0).round() as u32;
            LayoutGridBound::Percent(points)
        }
        _ => {
            let cells = quantize(evaluate(&length(word)?, basis)?, SpacingRounding::Up);
            LayoutGridBound::Fixed(u32::try_from(cells.max(0)).ok()?)
        }
    })
}

/// A track length: a number and the one unit it was written in.
fn length(word: &str) -> Option<Expr> {
    let unit = word.trim_start_matches(|byte: char| !byte.is_ascii_alphabetic());
    let value = word.strip_suffix(unit)?.parse::<f64>().ok()?;
    #[expect(clippy::cast_possible_truncation, reason = "a bounded length to five decimals")]
    let scaled = (value * 100_000.0).round() as i128;
    let sum = |unit: &str| {
        let mut parts = [0; 6];
        let slot = ["px", "%", "vw", "vh", "em", "ch"].iter().position(|name| *name == unit)?;
        parts[slot] = scaled;
        Some(Expr::Sum(parts))
    };
    match unit {
        "vmin" => Some(Expr::Min(vec![sum("vw")?, sum("vh")?])),
        "vmax" => Some(Expr::Max(vec![sum("vw")?, sum("vh")?])),
        _ => sum(unit),
    }
}

fn one_track(text: &str, basis: &Basis) -> Option<LayoutGridTrack> {
    if let Some(inner) = text.strip_prefix("minmax(").and_then(|rest| rest.strip_suffix(')')) {
        let (min, max) = inner.split_once(',')?;
        return Some(LayoutGridTrack::minmax(
            track_bound(min.trim(), basis, true)?,
            track_bound(max.trim(), basis, false)?,
        ));
    }
    if let Some(inner) = text.strip_prefix("fit-content(").and_then(|rest| rest.strip_suffix(')')) {
        let limit = match track_bound(inner, basis, true)? {
            LayoutGridBound::Fixed(cells) => LayoutGridBound::FitContent(cells),
            LayoutGridBound::Percent(points) => LayoutGridBound::FitContentPercent(points),
            _ => return None,
        };
        return Some(LayoutGridTrack::minmax(LayoutGridBound::Auto, limit));
    }
    let bound = track_bound(text, basis, false)?;
    Some(match bound {
        LayoutGridBound::Fr(milli) => LayoutGridTrack::fr(milli),
        other => LayoutGridTrack { min: other, max: other },
    })
}

/// Split on top-level spaces (not inside parentheses, brackets or quotes).
fn top_level_words(text: &str) -> Vec<&str> {
    let mut words = Vec::new();
    let (mut depth, mut start, mut quoted) = (0_usize, 0_usize, false);
    for (index, byte) in text.bytes().enumerate() {
        match byte {
            b'(' | b'[' => depth += 1,
            b')' | b']' => depth = depth.saturating_sub(1),
            b'"' => quoted = !quoted,
            b' ' if depth == 0 && !quoted => {
                if index > start {
                    words.push(&text[start..index]);
                }
                start = index + 1;
            }
            _ => {}
        }
    }
    if start < text.len() {
        words.push(&text[start..]);
    }
    words
}

/// Line-name sets of one track list, one per line.
struct Names(Vec<Vec<String>>);

impl Names {
    fn new() -> Self {
        Self(vec![Vec::new()])
    }

    fn name(&mut self, names: &str) {
        if let Some(set) = self.0.last_mut() {
            set.extend(names.split_whitespace().map(str::to_owned));
        }
    }

    fn track(&mut self) {
        self.0.push(Vec::new());
    }

    fn finish(self) -> Vec<Vec<String>> {
        if self.0.iter().all(Vec::is_empty) { Vec::new() } else { self.0 }
    }
}

fn bracketed(word: &str) -> Option<&str> {
    word.strip_prefix('[')?.strip_suffix(']')
}

/// Decode a lowered track list: `none`, or tracks, `[names]` and `repeat(count, ...)`.
pub(in super::super) fn parse_template(
    text: &str,
    basis: &Basis,
    limit: usize,
) -> Result<LayoutGridTemplate, LayoutMappingError> {
    let invalid = || LayoutMappingError::invalid(format!("unsupported grid track list {text:?}"));
    let over = || LayoutMappingError::limit("grid track list exceeds 256 tracks");
    let mut out = LayoutGridTemplate::default();
    if text == "none" {
        return Ok(out);
    }
    let mut names = Names::new();
    for word in top_level_words(text) {
        if let Some(inner) = bracketed(word) {
            names.name(inner);
        } else if let Some(inner) =
            word.strip_prefix("repeat(").and_then(|rest| rest.strip_suffix(')'))
        {
            let (count, list) = inner.split_once(',').ok_or_else(invalid)?;
            let words = top_level_words(list.trim());
            let fit = match count.trim() {
                "auto-fill" => Some(false),
                "auto-fit" => Some(true),
                _ => None,
            };
            if let Some(fit) = fit {
                if out.repeat.is_some() {
                    return Err(invalid());
                }
                let start = out.tracks.len();
                let mut inner_names = Names::new();
                for part in words {
                    if let Some(set) = bracketed(part) {
                        inner_names.name(set);
                    } else {
                        out.tracks.push(one_track(part, basis).ok_or_else(invalid)?);
                        inner_names.track();
                    }
                }
                let len = out.tracks.len() - start;
                if len == 0 {
                    return Err(invalid());
                }
                out.repeat =
                    Some(LayoutGridRepeat { start, len, fit, names: inner_names.finish() });
                names.track();
            } else {
                let count: usize = count.trim().parse().map_err(|_| invalid())?;
                let mut group = Vec::with_capacity(words.len());
                for part in words {
                    group.push(match bracketed(part) {
                        Some(set) => (Some(set), None),
                        None => (None, Some(one_track(part, basis).ok_or_else(invalid)?)),
                    });
                }
                for _ in 0..count {
                    for &(set, track) in &group {
                        if let Some(set) = set {
                            names.name(set);
                        }
                        if let Some(track) = track {
                            out.tracks.push(track);
                            names.track();
                        }
                    }
                    if out.tracks.len() > limit {
                        return Err(over());
                    }
                }
            }
        } else {
            out.tracks.push(one_track(word, basis).ok_or_else(invalid)?);
            names.track();
        }
        if out.tracks.len() > limit {
            return Err(over());
        }
    }
    out.names = names.finish();
    Ok(out)
}

/// Decode lowered `grid-template-areas`: `none`, or one quoted string per row.
pub(in super::super) fn parse_areas(text: &str) -> Result<LayoutGridAreas, LayoutMappingError> {
    let invalid =
        || LayoutMappingError::invalid(format!("unsupported grid-template-areas {text:?}"));
    let mut areas: Vec<LayoutGridNamedArea> = Vec::new();
    // Cells each area covers, to prove it is one filled rectangle.
    let mut cells: Vec<usize> = Vec::new();
    if text == "none" {
        return Ok(LayoutGridAreas::default());
    }
    let (mut rows, mut columns) = (0_usize, None);
    for word in top_level_words(text) {
        let row =
            word.strip_prefix('"').and_then(|rest| rest.strip_suffix('"')).ok_or_else(invalid)?;
        rows += 1;
        let mut width = 0_usize;
        for name in row.split_whitespace() {
            width += 1;
            if rows > crate::MAX_LAYOUT_GRID_TRACKS || width > crate::MAX_LAYOUT_GRID_TRACKS {
                return Err(LayoutMappingError::limit("grid-template-areas exceeds 256 tracks"));
            }
            if name.bytes().all(|byte| byte == b'.') {
                continue;
            }
            let line = |value: usize| u16::try_from(value).map_err(|_| invalid());
            let (row_line, column_line) = (line(rows)?, line(width)?);
            if let Some(index) = areas.iter().position(|area| area.name == name) {
                let area = &mut areas[index];
                area.row_end = area.row_end.max(row_line + 1);
                area.column_start = area.column_start.min(column_line);
                area.column_end = area.column_end.max(column_line + 1);
                cells[index] += 1;
            } else {
                areas.push(LayoutGridNamedArea {
                    name: name.to_owned(),
                    row_start: row_line,
                    row_end: row_line + 1,
                    column_start: column_line,
                    column_end: column_line + 1,
                });
                cells.push(1);
            }
        }
        if width == 0 || *columns.get_or_insert(width) != width {
            return Err(invalid());
        }
    }
    let filled = areas.iter().zip(cells).all(|(area, cells)| {
        cells
            == usize::from(area.row_end - area.row_start)
                * usize::from(area.column_end - area.column_start)
    });
    if !filled {
        return Err(invalid());
    }
    let count = |value: usize| u16::try_from(value).map_err(|_| invalid());
    Ok(LayoutGridAreas { named: areas, rows: count(rows)?, columns: count(columns.unwrap_or(0))? })
}

/// Decode `auto`, `3`, `span 2`, `name`, `name 2`, `span name` or `span 2 name`.
pub(in super::super) fn parse_line(text: &str) -> Result<LayoutGridLine, LayoutMappingError> {
    let invalid = || LayoutMappingError::invalid(format!("unsupported grid placement {text:?}"));
    if text == "auto" {
        return Ok(LayoutGridLine::Auto);
    }
    let (span, rest) = match text.strip_prefix("span ") {
        Some(rest) => (true, rest.trim()),
        None => (false, text),
    };
    let mut words = rest.split_whitespace();
    let (first, second) = (words.next().ok_or_else(invalid)?, words.next());
    if words.next().is_some() {
        return Err(invalid());
    }
    if span {
        return match (first.parse(), second) {
            (Ok(count), None) => Ok(LayoutGridLine::Span(count)),
            (Ok(count), Some(name)) => Ok(LayoutGridLine::NamedSpan(name.into(), count)),
            (Err(_), None) => Ok(LayoutGridLine::NamedSpan(first.into(), 1)),
            (Err(_), Some(_)) => Err(invalid()),
        };
    }
    if first.starts_with(|first: char| first.is_ascii_digit() || first == '-' || first == '+')
        && second.is_none()
    {
        return first.parse().map(LayoutGridLine::Line).map_err(|_| invalid());
    }
    let index = match second {
        Some(index) => index.parse().map_err(|_| invalid())?,
        None => 0,
    };
    Ok(LayoutGridLine::Named(first.into(), index))
}

pub(in super::super) fn parse_flow(text: &str) -> Result<LayoutGridFlow, LayoutMappingError> {
    let mut flow = LayoutGridFlow::default();
    for word in text.split(' ') {
        match word {
            "row" => {}
            "column" => flow.column = true,
            "dense" => flow.dense = true,
            _ => {
                return Err(LayoutMappingError::invalid(format!(
                    "unsupported grid-auto-flow {text:?}"
                )));
            }
        }
    }
    Ok(flow)
}

/// Apply one placement key to `area`.
pub(in super::super) fn set_line(area: &mut LayoutGridArea, key: &str, line: LayoutGridLine) {
    match key {
        "grid-column-start" => area.column_start = line,
        "grid-column-end" => area.column_end = line,
        "grid-row-start" => area.row_start = line,
        _ => area.row_end = line,
    }
}
