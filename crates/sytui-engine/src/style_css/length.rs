//! `<length-percentage>` lowering to unquantized [`Length`] values.
use super::{
    math::{self, Calc, check_expr},
    tokens::Tok,
    value::{Length, LengthExpr, LengthSum, Res, invalid, unsupported},
};

/// Which keywords and magnitudes a property accepts.
#[derive(Clone, Copy)]
pub(super) struct LenRule {
    /// Accepted sizing keywords (`auto`, `min-content`, `max-content`, `fit-content`, `none`).
    pub(super) keywords: &'static [&'static str],
    pub(super) negative: bool,
    pub(super) percent: bool,
    /// `calc(infinity * 1px)` becomes [`Length::Full`].
    pub(super) full: bool,
}

pub(super) const SIZE: LenRule = LenRule {
    keywords: &["auto", "min-content", "max-content", "fit-content"],
    negative: false,
    percent: true,
    full: false,
};
pub(super) const MAX_SIZE: LenRule = LenRule {
    keywords: &["none", "min-content", "max-content", "fit-content"],
    negative: false,
    percent: true,
    full: false,
};
pub(super) const SIGNED_AUTO: LenRule =
    LenRule { keywords: &["auto"], negative: true, percent: true, full: false };
pub(super) const UNSIGNED: LenRule =
    LenRule { keywords: &[], negative: false, percent: true, full: false };
pub(super) const UNSIGNED_NO_PERCENT: LenRule =
    LenRule { keywords: &[], negative: false, percent: false, full: false };
pub(super) const SIGNED_NO_PERCENT: LenRule =
    LenRule { keywords: &[], negative: true, percent: false, full: false };
pub(super) const RADIUS: LenRule =
    LenRule { keywords: &[], negative: false, percent: true, full: true };
pub(super) const BASIS: LenRule = LenRule {
    keywords: &["auto", "min-content", "max-content", "fit-content"],
    negative: false,
    percent: true,
    full: false,
};

fn keyword(name: &str) -> Option<Length> {
    Some(match name {
        "auto" => Length::Auto,
        "min-content" => Length::MinContent,
        "max-content" => Length::MaxContent,
        "fit-content" => Length::FitContent,
        "none" => Length::None,
        _ => return None,
    })
}

fn has_percent(expr: &LengthExpr) -> bool {
    match expr {
        LengthExpr::Sum(sum) => sum.percent != 0.0,
        LengthExpr::Min(items) | LengthExpr::Max(items) => items.iter().any(has_percent),
    }
}

/// Lower one length token run.
pub(super) fn parse_length(tokens: &[Tok], rule: LenRule) -> Res<Length> {
    let expr = match tokens {
        [Tok::Ident(name)] => {
            return if rule.keywords.contains(&name.as_str()) {
                keyword(name).map_or_else(|| invalid("unknown keyword"), Ok)
            } else {
                unsupported(format!(
                    "`{name}` is not accepted here (accepted keywords: {})",
                    if rule.keywords.is_empty() {
                        "none".to_owned()
                    } else {
                        rule.keywords.join(", ")
                    }
                ))
            };
        }
        [Tok::Num(zero)] if *zero == 0.0 => LengthExpr::Sum(LengthSum::default()),
        [Tok::Num(_)] => return invalid("a non-zero number needs a length unit"),
        [Tok::Pct(value)] => LengthExpr::Sum(math::percent(*value)),
        [Tok::Dim(value, unit)] => match math::dimension(*value, unit) {
            Some(sum) => LengthExpr::Sum(sum),
            None => return unsupported(format!("`{unit}` is not a supported length unit")),
        },
        tokens if math::is_math(tokens) => match math::evaluate(tokens)? {
            Calc::Len(expr) => expr,
            Calc::Num(_) => return invalid("math expression is a number, expected a length"),
        },
        _ => return invalid("expected a single length value"),
    };
    if let LengthExpr::Sum(sum) = &expr {
        let only_px =
            sum.percent == 0.0 && sum.vw == 0.0 && sum.vh == 0.0 && sum.em == 0.0 && sum.ch == 0.0;
        if rule.full && only_px && sum.px == f64::INFINITY {
            return Ok(Length::Full);
        }
    }
    check_expr(&expr, false)?;
    if !rule.percent && has_percent(&expr) {
        return invalid("percentages are not accepted here");
    }
    if let (false, LengthExpr::Sum(sum)) = (rule.negative, &expr) {
        let parts = [sum.px, sum.percent, sum.vw, sum.vh, sum.em, sum.ch];
        let mut non_zero = parts.iter().filter(|value| **value != 0.0);
        if let (Some(only), None) = (non_zero.next(), non_zero.next()) {
            if *only < 0.0 {
                return invalid("negative lengths are not accepted here");
            }
        }
    }
    Ok(Length::Expr(expr))
}

/// Lower a length that must be a pure pixel value (shadow offsets, gradient-free geometry).
pub(super) fn parse_px(tokens: &[Tok], negative: bool) -> Res<f64> {
    let rule = if negative { SIGNED_NO_PERCENT } else { UNSIGNED_NO_PERCENT };
    match parse_length(tokens, rule)? {
        Length::Expr(LengthExpr::Sum(sum))
            if sum.vw == 0.0 && sum.vh == 0.0 && sum.em == 0.0 && sum.ch == 0.0 =>
        {
            Ok(sum.px)
        }
        _ => unsupported("only absolute lengths (px, rem and absolute units) are accepted here"),
    }
}
