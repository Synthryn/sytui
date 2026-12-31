//! Property table: CSS declaration -> retained fields (shorthands expand to longhands).
use super::{
    color::parse_color,
    filter::parse_filter,
    grid::{
        omitted_end, parse_area, parse_areas, parse_auto_flow, parse_grid_template,
        parse_placement, parse_tracks,
    },
    length::{
        LenRule, MAX_SIZE, RADIUS, SIGNED_AUTO, SIGNED_NO_PERCENT, SIZE, UNSIGNED,
        UNSIGNED_NO_PERCENT, parse_length,
    },
    math::{self, Calc},
    paint::{parse_gradient, parse_shadows},
    tokens::{Tok, split_commas},
    value::{Length, LengthExpr, LengthSum, LoweredValue, Reason, Res, fail, invalid, unsupported},
};

mod boxes;
mod flex;
mod motion;
mod scroll;
use boxes::{BORDER_STYLES, border_width_value, box_lower, box_property, radius};
use flex::{
    DISPLAY, align_content, align_items, aligned, flex_shorthand, flex_weight, gap, gap_value,
    justify_content, justify_item, overflow_value, place,
};
use motion::{
    animation, signed_time_ms, timing_function, transition_property, transition_shorthand,
    transition_times,
};
use scroll::scrolling;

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

/// The CSS pointer shapes, each lowered under its own name.
fn cursor(tokens: &[Tok]) -> Res<Fields> {
    const SHAPES: [&str; 36] = [
        "alias",
        "all-scroll",
        "auto",
        "cell",
        "col-resize",
        "context-menu",
        "copy",
        "crosshair",
        "default",
        "e-resize",
        "ew-resize",
        "grab",
        "grabbing",
        "help",
        "move",
        "n-resize",
        "ne-resize",
        "nesw-resize",
        "no-drop",
        "none",
        "not-allowed",
        "ns-resize",
        "nw-resize",
        "nwse-resize",
        "pointer",
        "progress",
        "row-resize",
        "s-resize",
        "se-resize",
        "sw-resize",
        "text",
        "vertical-text",
        "w-resize",
        "wait",
        "zoom-in",
        "zoom-out",
    ];
    let table = SHAPES.map(|shape| (shape, shape));
    kw("cursor", tokens, &table)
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

pub(super) fn length(key: &'static str, tokens: &[Tok], rule: LenRule) -> Res<Fields> {
    one(key, LoweredValue::Length(parse_length(tokens, rule)?))
}

fn zero_length() -> Length {
    Length::Expr(LengthExpr::Sum(LengthSum::default()))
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

const DECORATION_STYLES: [(&str, &str); 5] = [
    ("solid", "solid"),
    ("double", "double"),
    ("dotted", "dotted"),
    ("dashed", "dashed"),
    ("wavy", "wavy"),
];

/// The shorthand: the lines and, where it does not name one, the straight style.
fn text_decoration_shorthand(tokens: &[Tok]) -> Res<Fields> {
    let named = |tok: &Tok| {
        let Tok::Ident(word) = tok else { return None };
        DECORATION_STYLES.iter().find(|(name, _)| name == word).map(|(_, style)| *style)
    };
    let lines: Vec<Tok> = tokens.iter().filter(|tok| named(tok).is_none()).cloned().collect();
    let style = tokens.iter().find_map(named).unwrap_or("solid");
    if tokens.len() > lines.len() + 1 {
        return invalid("text-decoration takes one style");
    }
    Ok(vec![
        ("text-decoration", LoweredValue::Keyword(text_decoration(&lines)?)),
        ("text-decoration-style", LoweredValue::Keyword(style)),
    ])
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
/// the route-limited effects (`mix-blend-mode: normal`, ...).
pub(super) fn lower_property(property: &str, tokens: &[Tok]) -> Res<Fields> {
    if let Some((family, targets)) = box_property(property) {
        return box_lower(family, targets, tokens);
    }
    if let Some(fields) = radius(property, tokens).or_else(|| scrolling(property, tokens)) {
        return fields;
    }
    lower_flex_grid(property, tokens)
}

/// Display, flex, alignment, gap and grid properties; any other property falls through the
/// groups below, which end in the unsupported-property error.
fn lower_flex_grid(property: &str, tokens: &[Tok]) -> Res<Fields> {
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
        "flex-basis" => length("flex-basis", tokens, SIZE),
        "order" => one("order", LoweredValue::Integer(integer(tokens, -MAX_Z_INDEX, MAX_Z_INDEX)?)),
        "justify-content" => {
            one("justify-content", LoweredValue::Keyword(aligned(tokens, justify_content)?))
        }
        "align-items" => one("align-items", LoweredValue::Keyword(aligned(tokens, align_items)?)),
        "justify-items" => {
            one("justify-items", LoweredValue::Keyword(aligned(tokens, justify_item)?))
        }
        "justify-self" => match tokens {
            [Tok::Ident(auto)] if auto == "auto" => {
                one("justify-self", LoweredValue::Keyword("auto"))
            }
            _ => one("justify-self", LoweredValue::Keyword(aligned(tokens, justify_item)?)),
        },
        "align-self" => match tokens {
            [Tok::Ident(auto)] if auto == "auto" => {
                one("align-self", LoweredValue::Keyword("auto"))
            }
            _ => one("align-self", LoweredValue::Keyword(aligned(tokens, align_items)?)),
        },
        "align-content" => {
            one("align-content", LoweredValue::Keyword(aligned(tokens, align_content)?))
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
        "grid-template-areas" => {
            one("grid-template-areas", LoweredValue::Text(parse_areas(tokens)?))
        }
        "grid-template" => {
            let keys = ["grid-template-rows", "grid-template-columns", "grid-template-areas"];
            Ok(keys.into_iter().zip(parse_grid_template(tokens)?.map(LoweredValue::Text)).collect())
        }
        "grid-area" => {
            let keys = ["grid-row-start", "grid-column-start", "grid-row-end", "grid-column-end"];
            Ok(keys.into_iter().zip(parse_area(tokens)?.map(LoweredValue::Text)).collect())
        }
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
        _ => lower_box(property, tokens),
    }
}

/// Sizes, position, stacking and overflow properties.
fn lower_box(property: &str, tokens: &[Tok]) -> Res<Fields> {
    match property {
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
        "overflow" => overflow_pair(tokens),
        "overflow-x" => one("overflow-x", LoweredValue::Keyword(overflow_value(tokens)?)),
        "overflow-y" => one("overflow-y", LoweredValue::Keyword(overflow_value(tokens)?)),
        _ => lower_text(property, tokens),
    }
}

/// Text and typography properties, plus pointer events and visibility.
fn lower_text(property: &str, tokens: &[Tok]) -> Res<Fields> {
    match property {
        "cursor" => cursor(tokens),
        "pointer-events" => kw("pointer-events", tokens, &[("auto", "auto"), ("none", "none")]),
        "glyph-profile" => {
            kw("glyph-profile", tokens, &[("unicode", "unicode"), ("ascii", "ascii")])
        }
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
        // Only tabular figures are drawn; the other numeric variants have no switch.
        "font-variant-numeric" => kw(
            "font-variant-numeric",
            tokens,
            &[("normal", "normal"), ("tabular-nums", "tabular-nums")],
        ),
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
                ("left", "left"),
                ("center", "center"),
                ("end", "end"),
                ("right", "right"),
            ],
        ),
        "direction" => kw("direction", tokens, &[("ltr", "ltr"), ("rtl", "rtl")]),
        "text-decoration" => text_decoration_shorthand(tokens),
        "text-decoration-line" => {
            one("text-decoration", LoweredValue::Keyword(text_decoration(tokens)?))
        }
        "text-decoration-style" => kw("text-decoration-style", tokens, &DECORATION_STYLES),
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
        _ => lower_paint(property, tokens),
    }
}

/// Colour, background, shadow, opacity and container properties.
fn lower_paint(property: &str, tokens: &[Tok]) -> Res<Fields> {
    match property {
        "color" => one("color", LoweredValue::Color(parse_color(tokens)?)),
        "background-color" => one("background-color", LoweredValue::Color(parse_color(tokens)?)),
        "fill" => auto_color("fill", tokens),
        "accent-color" => auto_color("accent-color", tokens),
        "caret-color" => auto_color("caret-color", tokens),
        "caret-shape" => kw(
            "caret-shape",
            tokens,
            &[("auto", "auto"), ("bar", "bar"), ("block", "block"), ("underscore", "underline")],
        ),
        "outline-color" => one("outline-color", LoweredValue::Color(parse_color(tokens)?)),
        "outline-style" => kw("outline-style", tokens, BORDER_STYLES),
        "outline-width" => one("outline-width", LoweredValue::Length(border_width_value(tokens)?)),
        "outline-offset" => length("outline-offset", tokens, SIGNED_NO_PERCENT),
        "background-clip" | "-webkit-background-clip" => kw(
            "background-clip",
            tokens,
            &[
                ("text", "text"),
                ("border-box", "border-box"),
                ("padding-box", "padding-box"),
                ("content-box", "content-box"),
            ],
        ),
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
        _ => lower_motion(property, tokens),
    }
}

/// Why `allow-discrete` is reported.
pub(super) const DISCRETE_DROPPED: &str =
    "transition-behavior: allow-discrete is accepted and dropped";

/// Transitions, animation, transforms and the route-limited effects.
fn lower_motion(property: &str, tokens: &[Tok]) -> Res<Fields> {
    match property {
        "transition-property" => transition_property(tokens),
        "transition-duration" => transition_times("transition-duration", tokens),
        "transition-delay" => transition_times("transition-delay", tokens),
        "transition-timing-function" => timing_function(tokens),
        "transition-behavior" => route_limited(
            tokens.iter().all(|token| {
                matches!(token, Tok::Ident(word) if word == "normal") || matches!(token, Tok::Comma)
            }),
            DISCRETE_DROPPED,
        ),
        "transition" => transition_shorthand(tokens),
        "animation" => animation(tokens),
        "animation-delay" => one("animation-delay", LoweredValue::Integer(signed_time_ms(tokens)?)),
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
        "text-shadow" => one("text-shadow", LoweredValue::Shadows(parse_shadows(tokens)?)),
        other => fail(
            Reason::UnsupportedProperty,
            format!("property `{other}` is outside the supported set"),
        ),
    }
}

fn overflow_pair(tokens: &[Tok]) -> Res<Fields> {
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
pub(super) fn aspect_ratio(tokens: &[Tok]) -> Res<String> {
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
        None => omitted_end(start),
    };
    Ok(vec![(keys[0], LoweredValue::Text(start_text)), (keys[1], LoweredValue::Text(end_text))])
}
