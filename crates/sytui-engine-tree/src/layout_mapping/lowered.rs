//! Decode lowered CSS values (`sum()/min()/max()` lengths, track lists, placements)
//! and resolve them to whole cells at layout time.
//!
//! Lengths stay unquantized until here: pixel-derived terms are divided by the
//! measured cell size of the property's axis and rounded once, with
//! `q(0) = 0` and `q(x) = sign(x) * max(1, floor(|x| + 1/2))` for every nonzero
//! result. Padding, margin and gap may round otherwise
//! ([`SpacingRounding`]). Percentages resolve against the property's containing basis in cells.
//! `vw` and `ch` are lengths of columns and `vh` of rows, wherever they are written.

use crate::{LayoutAspectRatio, LayoutCalcLength};
use crate::{SpacingRounding, StyleResolutionContext, StyleUnitAxis};

use super::LayoutMappingError;
use super::model::KnownAxes;

mod grid;

pub(super) use grid::{parse_areas, parse_flow, parse_line, parse_template, set_line};

/// Fixed-point scale of decoded components (five decimals, like the lowered encoding).
const SCALE: i128 = 100_000;
const MAX_DEPTH: usize = 8;

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Expr {
    /// `px, percent, vw, vh, em, ch`, scaled by [`SCALE`]; `ch` counts columns.
    Sum([i128; 6]),
    Min(Vec<Expr>),
    Max(Vec<Expr>),
}

/// A decoded lowered length.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Parsed {
    Auto,
    MinContent,
    MaxContent,
    FitContent,
    None,
    Full,
    Expr(Expr),
}

/// A lowered length resolved against one property's axis.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Resolved {
    Auto,
    /// Sizing keyword with no whole-cell value (`min-content`, `max-content`, `fit-content`, `none`).
    Content,
    /// Signed basis points of the containing basis.
    Percent(i32),
    /// Signed whole cells.
    Cells(i64),
    /// A percentage inside `calc()`, `min()` or `max()` whose basis is known only after the solve.
    /// It counts as `auto`, as no bound, or as zero, whichever the property takes.
    Unknown,
}

/// Whether `text` is in the lowered length encoding rather than an authored token.
pub(super) fn is_lowered(text: &str) -> bool {
    text.starts_with("sum(")
        || text.starts_with("min(")
        || text.starts_with("max(")
        || matches!(text, "min-content" | "max-content" | "fit-content" | "none" | "full")
}

pub(super) fn parse(text: &str) -> Option<Parsed> {
    match text {
        "auto" => return Some(Parsed::Auto),
        "min-content" => return Some(Parsed::MinContent),
        "max-content" => return Some(Parsed::MaxContent),
        "fit-content" => return Some(Parsed::FitContent),
        "none" => return Some(Parsed::None),
        "full" => return Some(Parsed::Full),
        _ => {}
    }
    let mut reader = Reader { text: text.as_bytes(), at: 0 };
    let expr = reader.expr(0)?;
    (reader.at == text.len()).then_some(Parsed::Expr(expr))
}

struct Reader<'a> {
    text: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn eat(&mut self, byte: u8) -> bool {
        if self.text.get(self.at) == Some(&byte) {
            self.at += 1;
            true
        } else {
            false
        }
    }

    fn word(&mut self) -> &str {
        let start = self.at;
        while self.text.get(self.at).is_some_and(u8::is_ascii_alphabetic) {
            self.at += 1;
        }
        std::str::from_utf8(&self.text[start..self.at]).unwrap_or("")
    }

    fn number(&mut self) -> Option<i128> {
        let start = self.at;
        while self.text.get(self.at).is_some_and(|byte| {
            byte.is_ascii_digit() || matches!(byte, b'-' | b'+' | b'.' | b'e' | b'E')
        }) {
            self.at += 1;
        }
        let value: f64 = std::str::from_utf8(&self.text[start..self.at]).ok()?.parse().ok()?;
        if !value.is_finite() || value.abs() > 1.0e9 {
            return None;
        }
        #[expect(
            clippy::cast_possible_truncation,
            reason = "bounded finite value scaled to five decimals"
        )]
        Some((value * 100_000.0).round() as i128)
    }

    fn expr(&mut self, depth: usize) -> Option<Expr> {
        if depth > MAX_DEPTH {
            return None;
        }
        let name = self.word().to_owned();
        if !self.eat(b'(') {
            return None;
        }
        let expr = match name.as_str() {
            "sum" => {
                let mut parts = [0_i128; 6];
                for (index, part) in parts.iter_mut().enumerate() {
                    if index > 0 && !self.eat(b',') {
                        return None;
                    }
                    *part = self.number()?;
                }
                Expr::Sum(parts)
            }
            "min" | "max" => {
                let mut parts = vec![self.expr(depth + 1)?];
                while self.eat(b',') {
                    parts.push(self.expr(depth + 1)?);
                }
                if name == "min" { Expr::Min(parts) } else { Expr::Max(parts) }
            }
            _ => return None,
        };
        self.eat(b')').then_some(expr)
    }
}

/// Axis resolution inputs.
pub(super) struct Basis {
    /// Units per cell on the property's axis.
    metric: i128,
    /// Containing content size on the property's axis, in cells.
    percent_of: Option<i128>,
    /// Viewport size in cells.
    columns: i128,
    rows: i128,
    /// Units per column and per row.
    cell: (i128, i128),
    /// What `1ch` is of a column: a whole one, or the layout units a cell is wide.
    ch: i128,
    /// Units per logical pixel.
    per_pixel: i128,
    rounding: SpacingRounding,
    /// Whether `min()` and `max()` skip a part whose percentage basis is unknown.
    lenient: bool,
}

impl Basis {
    pub(super) fn new(
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: KnownAxes,
    ) -> Self {
        let cell = context.cell_metrics();
        let metric = |axis| i128::from(cell.along(axis).max(1));
        Self {
            metric: metric(axis),
            cell: (metric(StyleUnitAxis::Width), metric(StyleUnitAxis::Height)),
            ch: i128::from(context.units.columns),
            per_pixel: i128::from(cell.per_pixel()),
            percent_of: containing_available
                .on(axis)
                .then(|| i128::from(axis.select(context.containing))),
            columns: i128::from(context.viewport.columns),
            rows: i128::from(context.viewport.rows),
            rounding: SpacingRounding::Up,
            lenient: false,
        }
    }

    /// For an upper bound and a grid track: the known parts of `min()` and `max()` answer until
    /// the solve, so `min(100%, 40rem)` still bounds a box at 40rem.
    pub(super) fn lenient(self) -> Self {
        Self { lenient: true, ..self }
    }

    /// The basis for padding, margins and gaps: a percentage of an unknown size counts as zero,
    /// alone or inside a math function.
    pub(super) fn or_zero(self) -> Self {
        Self { percent_of: self.percent_of.or(Some(0)), ..self }
    }

    /// Padding, margin and gap round with the node's density; every other property rounds up.
    pub(super) fn with_density(self, key: &str, context: &StyleResolutionContext) -> Self {
        let spacing = key.starts_with("padding")
            || key.starts_with("margin")
            || key.ends_with("gap")
            || key.ends_with("Gap");
        if spacing { Self { rounding: context.spacing, ..self } } else { self }
    }
}

/// `None` where the value needs a percentage basis that is not known yet.
fn evaluate(expr: &Expr, basis: &Basis) -> Option<i128> {
    match expr {
        Expr::Sum([px, percent, vw, vh, em, ch]) => {
            let columns = ch * basis.ch + vw * basis.columns / 100;
            let rows = vh * basis.rows / 100;
            let pixels = (px + em * 16) * basis.per_pixel;
            let mut total = (pixels + columns * basis.cell.0 + rows * basis.cell.1) / basis.metric;
            if *percent != 0 {
                total += percent * basis.percent_of? / 100;
            }
            Some(total)
        }
        Expr::Min(parts) => extreme(parts, basis, Iterator::min),
        Expr::Max(parts) => extreme(parts, basis, Iterator::max),
    }
}

fn extreme(
    parts: &[Expr],
    basis: &Basis,
    pick: impl FnOnce(std::vec::IntoIter<i128>) -> Option<i128>,
) -> Option<i128> {
    let known: Vec<i128> = parts.iter().filter_map(|part| evaluate(part, basis)).collect();
    if !basis.lenient && known.len() < parts.len() {
        return None;
    }
    pick(known.into_iter())
}

/// Resolve a fixed-point cell value with the layout length resolution.
pub(super) fn quantize(scaled: i128, rounding: SpacingRounding) -> i64 {
    if scaled == 0 {
        return 0;
    }
    let nearest = (2 * scaled.abs() + SCALE) / (2 * SCALE);
    let cells = match rounding {
        SpacingRounding::Up => nearest.max(1),
        SpacingRounding::Nearest => nearest,
        SpacingRounding::Floor => scaled.abs() / SCALE,
    };
    let cells = i64::try_from(cells).unwrap_or(i64::MAX);
    if scaled < 0 { -cells } else { cells }
}

/// Resolve one decoded length for a property on `axis`.
pub(super) fn resolve(parsed: &Parsed, basis: &Basis) -> Resolved {
    match parsed {
        Parsed::Auto => Resolved::Auto,
        Parsed::MinContent | Parsed::MaxContent | Parsed::FitContent | Parsed::None => {
            Resolved::Content
        }
        Parsed::Full => Resolved::Percent(10_000),
        Parsed::Expr(Expr::Sum([px, percent, vw, vh, em, ch]))
            if *percent != 0 && *px == 0 && *vw == 0 && *vh == 0 && *em == 0 && *ch == 0 =>
        {
            // Halves round away from zero, so `-left-1/3` mirrors `left-1/3`.
            let basis_points = (percent + 500 * percent.signum()) / 1000;
            Resolved::Percent(i32::try_from(basis_points).unwrap_or(i32::MAX))
        }
        Parsed::Expr(expr) => evaluate(expr, basis)
            .map_or(Resolved::Unknown, |cells| Resolved::Cells(quantize(cells, basis.rounding))),
    }
}

/// The length the solver finishes: one that names a percentage which `basis` cannot resolve, or,
/// with `always`, any percentage.
///
/// A plain percentage is left to the solver's own percentages unless `always` is set. `scale` is
/// the cells the property's axis takes for one cell of the basis' axis, as a fraction.
pub(super) fn calc(
    parsed: &Parsed,
    basis: &Basis,
    always: bool,
    scale: (i128, i128),
) -> Option<LayoutCalcLength> {
    let Parsed::Expr(expr) = parsed else {
        return None;
    };
    let plain = matches!(expr, Expr::Sum([0, _, 0, 0, 0, 0]));
    if !has_percent(expr) || (!always && (plain || basis.percent_of.is_some())) {
        return None;
    }
    calc_length(expr, basis, scale)
}

fn has_percent(expr: &Expr) -> bool {
    match expr {
        Expr::Sum(parts) => parts[1] != 0,
        Expr::Min(parts) | Expr::Max(parts) => parts.iter().any(has_percent),
    }
}

fn calc_length(expr: &Expr, basis: &Basis, scale: (i128, i128)) -> Option<LayoutCalcLength> {
    let parts = |parts: &[Expr]| {
        parts.iter().map(|part| calc_length(part, basis, scale)).collect::<Option<_>>()
    };
    Some(match expr {
        Expr::Sum([px, percent, vw, vh, em, ch]) => {
            let offset = evaluate(&Expr::Sum([*px, 0, *vw, *vh, *em, *ch]), basis)?;
            let percent = percent * scale.0 / scale.1;
            LayoutCalcLength::Sum {
                basis_points: i32::try_from((percent + 500 * percent.signum()) / 1000).ok()?,
                offset: i64::try_from(offset).ok()?,
            }
        }
        Expr::Min(list) => LayoutCalcLength::Min(parts(list)?),
        Expr::Max(list) => LayoutCalcLength::Max(parts(list)?),
    })
}

/// Containing-percent of a resolved length in cells, for properties that only hold cells.
pub(super) fn cells_of(resolved: Resolved, basis: &Basis) -> Option<i64> {
    match resolved {
        Resolved::Cells(value) => Some(value),
        Resolved::Percent(points) => basis
            .percent_of
            .map(|of| quantize(i128::from(points) * of * SCALE / 10_000, basis.rounding)),
        Resolved::Auto | Resolved::Content | Resolved::Unknown => None,
    }
}

/// Decode the lowered `aspect-ratio` (`auto` or reduced `width/height` thousandths of a pixel
/// ratio) into cell space: a pixel ratio `w / h` on cells of `cw x ch` pixels spans
/// `w * ch / (h * cw)` cells wide per cell high.
pub(super) fn aspect_ratio(
    text: &str,
    context: &StyleResolutionContext,
) -> Result<Option<LayoutAspectRatio>, LayoutMappingError> {
    if text == "auto" {
        return Ok(None);
    }
    let invalid = || LayoutMappingError::invalid(format!("unsupported aspect-ratio {text:?}"));
    let (width, height) = text.split_once('/').ok_or_else(invalid)?;
    let (width, height): (u64, u64) =
        (width.parse().map_err(|_| invalid())?, height.parse().map_err(|_| invalid())?);
    let cell = context.cell_metrics();
    let metric = |axis| u64::from(cell.along(axis).max(1));
    let width = width.checked_mul(metric(StyleUnitAxis::Height)).ok_or_else(invalid)?;
    let height = height.checked_mul(metric(StyleUnitAxis::Width)).ok_or_else(invalid)?;
    if width == 0 || height == 0 {
        return Err(invalid());
    }
    Ok(Some(LayoutAspectRatio { width, height }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn basis(metric: i128, percent_of: Option<i128>) -> Basis {
        Basis {
            metric,
            percent_of,
            columns: 80,
            rows: 24,
            cell: (metric, 16),
            ch: 1,
            per_pixel: 1,
            rounding: SpacingRounding::Up,
            lenient: false,
        }
    }

    /// Cells of a width on columns of `metric` pixels.
    fn cells(text: &str, metric: i128) -> Resolved {
        resolve(&parse(text).expect("lowered length"), &basis(metric, Some(40)))
    }

    #[test]
    fn rounds_half_away_from_zero_with_a_nonzero_floor() {
        assert_eq!(cells("sum(12,0,0,0,0,0)", 8), Resolved::Cells(2));
        assert_eq!(cells("sum(4,0,0,0,0,0)", 8), Resolved::Cells(1));
        assert_eq!(cells("sum(3,0,0,0,0,0)", 8), Resolved::Cells(1));
        assert_eq!(cells("sum(0,0,0,0,0,0)", 8), Resolved::Cells(0));
        assert_eq!(cells("sum(-4,0,0,0,0,0)", 8), Resolved::Cells(-1));
        assert_eq!(cells("sum(20,0,0,0,0,0)", 8), Resolved::Cells(3));
        assert_eq!(cells("sum(16,0,0,0,0,0)", 16), Resolved::Cells(1));
    }

    #[test]
    fn density_drops_small_spacing_but_never_a_size() {
        let context = StyleResolutionContext {
            spacing: SpacingRounding::Nearest,
            ..StyleResolutionContext::default()
        };
        let parsed = parse("sum(4,0,0,0,0,0)").expect("lowered length");
        let basis =
            || Basis { metric: 16, ..Basis::new(&context, StyleUnitAxis::Height, KnownAxes::BOTH) };
        for key in ["padding-top", "margin", "gap", "rowGap"] {
            assert_eq!(resolve(&parsed, &basis().with_density(key, &context)), Resolved::Cells(0));
        }
        for key in ["width", "border-top-width", "top"] {
            assert_eq!(resolve(&parsed, &basis().with_density(key, &context)), Resolved::Cells(1));
        }
        assert_eq!(quantize(SCALE / 2, SpacingRounding::Nearest), 1);
        assert_eq!(quantize(-SCALE / 2, SpacingRounding::Floor), 0);
        assert_eq!(quantize(3 * SCALE / 2, SpacingRounding::Floor), 1);
    }

    #[test]
    fn ch_is_one_cell_whatever_the_cell_size() {
        assert_eq!(cells("sum(0,0,0,0,0,37)", 8), Resolved::Cells(37));
        assert_eq!(cells("sum(0,0,0,0,0,37)", 19), Resolved::Cells(37));
        assert_eq!(cells("sum(8,0,0,0,0,2)", 8), Resolved::Cells(3));
    }

    /// At 8x16 cells and a viewport of 120x44, as Chrome gives them: `10vh` is 70 px wide,
    /// `10vw` 96 px high and `6ch` 48 px high.
    #[test]
    fn viewport_and_character_units_convert_between_the_axes() {
        let on = |text: &str, metric: i128| {
            let basis = Basis { columns: 120, rows: 44, cell: (8, 16), ..basis(metric, None) };
            resolve(&parse(text).expect("lowered length"), &basis)
        };
        assert_eq!(on("sum(0,0,0,10,0,0)", 8), Resolved::Cells(9));
        assert_eq!(on("sum(0,0,10,0,0,0)", 16), Resolved::Cells(6));
        assert_eq!(on("sum(0,0,0,0,0,6)", 16), Resolved::Cells(3));
        assert_eq!(on("sum(0,0,10,0,0,0)", 8), Resolved::Cells(12));
        assert_eq!(on("sum(0,0,0,50,0,0)", 16), Resolved::Cells(22));
    }

    #[test]
    fn percent_and_nested_expressions_resolve_in_cells() {
        assert_eq!(cells("sum(0,50,0,0,0,0)", 8), Resolved::Percent(5_000));
        assert_eq!(cells("sum(8,50,0,0,0,0)", 8), Resolved::Cells(21));
        assert_eq!(cells("min(sum(160,0,0,0,0,0),sum(0,25,0,0,0,0))", 8), Resolved::Cells(10));
    }

    #[test]
    fn an_unknown_percentage_leaves_a_bound_alone_and_is_zero_for_padding() {
        let text = "min(sum(160,0,0,0,0,0),sum(0,5,0,0,0,0))";
        let parsed = parse(text).expect("lowered length");
        let unknown = || basis(8, None);
        assert_eq!(resolve(&parsed, &unknown()), Resolved::Unknown);
        assert_eq!(resolve(&parsed, &unknown().lenient()), Resolved::Cells(20));
        assert_eq!(resolve(&parsed, &unknown().or_zero()), Resolved::Cells(0));
        let sum = parse("sum(8,5,0,0,0,0)").expect("lowered length");
        assert_eq!(resolve(&sum, &unknown()), Resolved::Unknown);
        assert_eq!(resolve(&sum, &unknown().or_zero()), Resolved::Cells(1));
    }
}
