//! Bounded `calc()`/`min()`/`max()`/`clamp()` evaluation to unquantized length expressions.
use super::{
    tokens::Tok,
    value::{
        LengthExpr, LengthSum, MAX_COMPONENT, MAX_EXPR_DEPTH, MAX_EXPR_NODES, Reason, Res, fail,
        invalid, unsupported,
    },
};

/// Result of evaluating one math node.
#[derive(Clone, Debug, PartialEq)]
pub(super) enum Calc {
    Num(f64),
    Len(LengthExpr),
}

const PX_PER_REM: f64 = 16.0;

/// Convert a dimension to a length sum; `None` when the unit is not a length.
pub(super) fn dimension(value: f64, unit: &str) -> Option<LengthExpr> {
    let mut sum = LengthSum::default();
    match unit {
        "px" => sum.px = value,
        // A line is one row, which is one rem high whatever the font.
        "rem" | "lh" | "rlh" => sum.px = value * PX_PER_REM,
        "em" => sum.em = value,
        // A character is one column wide.
        "ch" => sum.ch = value,
        "vw" | "svw" | "lvw" | "dvw" | "vi" => sum.vw = value,
        "vh" | "svh" | "lvh" | "dvh" | "vb" => sum.vh = value,
        "in" => sum.px = value * 96.0,
        "cm" => sum.px = value * 96.0 / 2.54,
        "mm" => sum.px = value * 96.0 / 25.4,
        "q" => sum.px = value * 96.0 / 101.6,
        "pt" => sum.px = value * 4.0 / 3.0,
        "pc" => sum.px = value * 16.0,
        "vmin" | "svmin" | "lvmin" | "dvmin" | "vmax" | "svmax" | "lvmax" | "dvmax" => {
            let sides = vec![
                LengthExpr::Sum(LengthSum { vw: 1.0, ..sum }),
                LengthExpr::Sum(LengthSum { vh: 1.0, ..sum }),
            ];
            let side =
                if unit.ends_with("min") { LengthExpr::Min(sides) } else { LengthExpr::Max(sides) };
            return Some(scale(side, value));
        }
        _ => return None,
    }
    Some(LengthExpr::Sum(sum))
}

pub(super) fn percent(value: f64) -> LengthSum {
    LengthSum { percent: value, ..LengthSum::default() }
}

fn map_sum(sum: LengthSum, f: impl Fn(f64) -> f64) -> LengthSum {
    LengthSum {
        px: f(sum.px),
        percent: f(sum.percent),
        vw: f(sum.vw),
        vh: f(sum.vh),
        em: f(sum.em),
        ch: f(sum.ch),
    }
}

fn add_sum(a: LengthSum, b: LengthSum) -> LengthSum {
    LengthSum {
        px: a.px + b.px,
        percent: a.percent + b.percent,
        vw: a.vw + b.vw,
        vh: a.vh + b.vh,
        em: a.em + b.em,
        ch: a.ch + b.ch,
    }
}

fn components(sum: LengthSum) -> [f64; 6] {
    [sum.px, sum.percent, sum.vw, sum.vh, sum.em, sum.ch]
}

enum Axis {
    Zero,
    One(usize),
    Mixed,
}

fn single_axis(sum: LengthSum) -> Axis {
    let mut found = Axis::Zero;
    for (index, value) in components(sum).into_iter().enumerate() {
        if value != 0.0 {
            if !matches!(found, Axis::Zero) {
                return Axis::Mixed;
            }
            found = Axis::One(index);
        }
    }
    found
}

fn scale(expr: LengthExpr, factor: f64) -> LengthExpr {
    match expr {
        // Zero components stay zero so `infinity * 1px` does not poison unrelated units.
        LengthExpr::Sum(sum) => {
            LengthExpr::Sum(map_sum(sum, |v| if v == 0.0 { 0.0 } else { v * factor }))
        }
        LengthExpr::Min(_) | LengthExpr::Max(_) if factor == 0.0 => {
            LengthExpr::Sum(LengthSum::default())
        }
        LengthExpr::Min(items) => {
            let items = items.into_iter().map(|item| scale(item, factor)).collect();
            if factor < 0.0 { LengthExpr::Max(items) } else { LengthExpr::Min(items) }
        }
        LengthExpr::Max(items) => {
            let items = items.into_iter().map(|item| scale(item, factor)).collect();
            if factor < 0.0 { LengthExpr::Min(items) } else { LengthExpr::Max(items) }
        }
    }
}

fn add_expr(a: LengthExpr, b: LengthExpr) -> Res<LengthExpr> {
    Ok(match (a, b) {
        (LengthExpr::Sum(a), LengthExpr::Sum(b)) => LengthExpr::Sum(add_sum(a, b)),
        (LengthExpr::Min(items), LengthExpr::Sum(sum))
        | (LengthExpr::Sum(sum), LengthExpr::Min(items)) => LengthExpr::Min(
            items
                .into_iter()
                .map(|item| add_expr(item, LengthExpr::Sum(sum)))
                .collect::<Res<_>>()?,
        ),
        (LengthExpr::Max(items), LengthExpr::Sum(sum))
        | (LengthExpr::Sum(sum), LengthExpr::Max(items)) => LengthExpr::Max(
            items
                .into_iter()
                .map(|item| add_expr(item, LengthExpr::Sum(sum)))
                .collect::<Res<_>>()?,
        ),
        _ => return unsupported("sum of two min()/max() terms is not representable"),
    })
}

fn nodes(expr: &LengthExpr) -> usize {
    match expr {
        LengthExpr::Sum(_) => 1,
        LengthExpr::Min(items) | LengthExpr::Max(items) => {
            1 + items.iter().map(nodes).sum::<usize>()
        }
    }
}

fn depth(expr: &LengthExpr) -> usize {
    match expr {
        LengthExpr::Sum(_) => 0,
        LengthExpr::Min(items) | LengthExpr::Max(items) => {
            1 + items.iter().map(depth).max().unwrap_or(0)
        }
    }
}

/// Reject non-finite or out-of-bound components and oversized trees.
pub(super) fn check_expr(expr: &LengthExpr, allow_infinite: bool) -> Res<()> {
    if nodes(expr) > MAX_EXPR_NODES || depth(expr) > MAX_EXPR_DEPTH {
        return fail(Reason::LimitExceeded, "min()/max()/clamp() tree exceeds 32 nodes or depth 4");
    }
    check_components(expr, allow_infinite)
}

fn check_components(expr: &LengthExpr, allow_infinite: bool) -> Res<()> {
    match expr {
        LengthExpr::Sum(sum) => {
            for value in components(*sum) {
                if value.is_nan() || (!allow_infinite && !value.is_finite()) {
                    return fail(Reason::LimitExceeded, "length is not finite");
                }
                if value.is_finite() && value.abs() > MAX_COMPONENT {
                    return fail(Reason::LimitExceeded, "length component exceeds 1000000");
                }
            }
            Ok(())
        }
        LengthExpr::Min(items) | LengthExpr::Max(items) => {
            items.iter().try_for_each(|item| check_components(item, allow_infinite))
        }
    }
}

fn fold(items: Vec<LengthExpr>, is_min: bool) -> Res<Calc> {
    if items.is_empty() {
        return invalid("min()/max() needs at least one argument");
    }
    // Same-axis sums are totally ordered, so they fold exactly.
    let mut axis = None;
    let mut values = Vec::with_capacity(items.len());
    let foldable = items.iter().all(|item| {
        let LengthExpr::Sum(sum) = item else { return false };
        match single_axis(*sum) {
            Axis::Mixed => false,
            Axis::Zero => {
                values.push(0.0);
                true
            }
            Axis::One(this) => {
                if axis.is_some_and(|known| known != this) {
                    return false;
                }
                axis = Some(this);
                values.push(components(*sum)[this]);
                true
            }
        }
    });
    if foldable {
        let pick = values
            .into_iter()
            .reduce(|a, b| if is_min { a.min(b) } else { a.max(b) })
            .unwrap_or(0.0);
        let mut out = [0.0; 6];
        if let Some(axis) = axis {
            out[axis] = pick;
        }
        return Ok(Calc::Len(LengthExpr::Sum(LengthSum {
            px: out[0],
            percent: out[1],
            vw: out[2],
            vh: out[3],
            em: out[4],
            ch: out[5],
        })));
    }
    let flat = items
        .into_iter()
        .flat_map(|item| match (item, is_min) {
            (LengthExpr::Min(inner), true) | (LengthExpr::Max(inner), false) => inner,
            (other, _) => vec![other],
        })
        .collect();
    Ok(Calc::Len(if is_min { LengthExpr::Min(flat) } else { LengthExpr::Max(flat) }))
}

struct Parser<'a> {
    tokens: &'a [Tok],
    at: usize,
    depth: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<&Tok> {
        self.tokens.get(self.at)
    }

    fn sum(&mut self) -> Res<Calc> {
        let mut left = self.product()?;
        while let Some(op @ (Tok::Plus | Tok::Minus)) = self.peek() {
            let negate = matches!(op, Tok::Minus);
            self.at += 1;
            let right = self.product()?;
            let right = if negate { negate_calc(right) } else { right };
            left = add_calc(left, right)?;
        }
        Ok(left)
    }

    fn product(&mut self) -> Res<Calc> {
        let mut left = self.atom()?;
        while let Some(op @ (Tok::Star | Tok::Slash)) = self.peek() {
            let divide = matches!(op, Tok::Slash);
            self.at += 1;
            let right = self.atom()?;
            left = match (left, right, divide) {
                (Calc::Num(a), Calc::Num(b), false) => Calc::Num(a * b),
                (Calc::Num(a), Calc::Num(b), true) if b != 0.0 => Calc::Num(a / b),
                (Calc::Len(l), Calc::Num(n), false) | (Calc::Num(n), Calc::Len(l), false) => {
                    Calc::Len(scale(l, n))
                }
                (Calc::Len(l), Calc::Num(n), true) if n != 0.0 => Calc::Len(scale(l, 1.0 / n)),
                (_, Calc::Num(_), true) => return invalid("division by zero in calc()"),
                _ => return unsupported("calc() may only multiply or divide by a number"),
            };
        }
        Ok(left)
    }

    fn atom(&mut self) -> Res<Calc> {
        let Some(token) = self.tokens.get(self.at) else {
            return invalid("incomplete calc() expression");
        };
        self.at += 1;
        match token {
            Tok::Minus => self.atom().map(negate_calc),
            Tok::Plus => self.atom(),
            Tok::Num(value) => Ok(Calc::Num(*value)),
            Tok::Pct(value) => Ok(Calc::Len(LengthExpr::Sum(percent(*value)))),
            Tok::Dim(value, unit) => dimension(*value, unit).map_or_else(
                || unsupported(format!("`{unit}` is not a length unit")),
                |length| Ok(Calc::Len(length)),
            ),
            Tok::Ident(name) => match name.as_str() {
                "infinity" => Ok(Calc::Num(f64::INFINITY)),
                "pi" => Ok(Calc::Num(std::f64::consts::PI)),
                "e" => Ok(Calc::Num(std::f64::consts::E)),
                other => unsupported(format!("`{other}` is not allowed in calc()")),
            },
            Tok::Paren(inner) => self.nested(inner),
            Tok::Func(name, args) => self.function(name, args),
            _ => invalid("unexpected token in calc()"),
        }
    }

    fn nested(&mut self, tokens: &[Tok]) -> Res<Calc> {
        if self.depth >= 2 * MAX_EXPR_DEPTH + 8 {
            return fail(Reason::LimitExceeded, "calc() nesting is too deep");
        }
        let mut inner = Parser { tokens, at: 0, depth: self.depth + 1 };
        let value = inner.sum()?;
        if inner.at != tokens.len() {
            return invalid("unexpected token in calc()");
        }
        Ok(value)
    }

    fn function(&mut self, name: &str, args: &[Tok]) -> Res<Calc> {
        match name {
            "calc" => self.nested(args),
            "min" | "max" | "clamp" => {
                let mut values = Vec::new();
                for part in args.split(|tok| matches!(tok, Tok::Comma)) {
                    values.push(self.nested(part)?);
                }
                combine(name, values)
            }
            other => unsupported(format!("`{other}()` is not supported in calc()")),
        }
    }
}

fn negate_calc(value: Calc) -> Calc {
    match value {
        Calc::Num(n) => Calc::Num(-n),
        Calc::Len(l) => Calc::Len(scale(l, -1.0)),
    }
}

fn add_calc(a: Calc, b: Calc) -> Res<Calc> {
    match (a, b) {
        (Calc::Num(a), Calc::Num(b)) => Ok(Calc::Num(a + b)),
        (Calc::Len(a), Calc::Len(b)) => add_expr(a, b).map(Calc::Len),
        _ => invalid("calc() cannot add a number to a length"),
    }
}

fn combine(name: &str, values: Vec<Calc>) -> Res<Calc> {
    if name == "clamp" && values.len() != 3 {
        return invalid("clamp() takes exactly three arguments");
    }
    if values.iter().all(|value| matches!(value, Calc::Num(_))) {
        let numbers: Vec<f64> = values
            .into_iter()
            .filter_map(|value| if let Calc::Num(n) = value { Some(n) } else { None })
            .collect();
        let picked = match name {
            "min" => numbers.iter().copied().reduce(f64::min),
            "max" => numbers.iter().copied().reduce(f64::max),
            _ => Some(numbers[0].max(numbers[1].min(numbers[2]))),
        };
        return picked.map(Calc::Num).map_or_else(|| invalid("min()/max() needs an argument"), Ok);
    }
    let mut exprs = Vec::with_capacity(values.len());
    for value in values {
        match value {
            Calc::Len(expr) => exprs.push(expr),
            Calc::Num(_) => return invalid("min()/max()/clamp() cannot mix numbers and lengths"),
        }
    }
    match name {
        "min" => fold(exprs, true),
        "max" => fold(exprs, false),
        _ => {
            let mut parts = exprs.into_iter();
            let (Some(low), Some(mid), Some(high)) = (parts.next(), parts.next(), parts.next())
            else {
                return invalid("clamp() takes exactly three arguments");
            };
            let Calc::Len(capped) = fold(vec![mid, high], true)? else {
                return invalid("clamp() arguments must be lengths");
            };
            fold(vec![low, capped], false)
        }
    }
}

/// Evaluate a whole token run as one math expression (`calc()` body semantics).
pub(super) fn evaluate(tokens: &[Tok]) -> Res<Calc> {
    let mut parser = Parser { tokens, at: 0, depth: 0 };
    let value = parser.sum()?;
    if parser.at != tokens.len() {
        return invalid("unexpected token after math expression");
    }
    if let Calc::Len(expr) = &value {
        check_expr(expr, true)?;
    } else if let Calc::Num(number) = value
        && number.is_nan()
    {
        return invalid("calc() produced NaN");
    }
    Ok(value)
}

/// True for a token run that must go through [`evaluate`] (math function).
pub(super) fn is_math(tokens: &[Tok]) -> bool {
    matches!(tokens, [Tok::Func(name, _)] if matches!(name.as_str(), "calc" | "min" | "max" | "clamp"))
}
