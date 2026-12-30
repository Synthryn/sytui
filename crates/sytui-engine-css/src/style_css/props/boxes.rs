//! Lowers the properties with a value per side or corner: padding, margin, insets, borders, radii.

use super::{
    Fields, Length, LengthExpr, LengthSum, LoweredValue, RADIUS, Res, SIGNED_AUTO,
    SIGNED_NO_PERCENT, Tok, UNSIGNED, UNSIGNED_NO_PERCENT, invalid, keyword, parse_color,
    parse_length, unsupported, zero_length,
};

#[derive(Clone, Copy)]
pub(super) enum Family {
    Margin,
    Padding,
    Inset,
    ScrollMargin,
    ScrollPadding,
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
        Family::ScrollMargin => [
            "scroll-margin-top",
            "scroll-margin-right",
            "scroll-margin-bottom",
            "scroll-margin-left",
        ],
        Family::ScrollPadding => [
            "scroll-padding-top",
            "scroll-padding-right",
            "scroll-padding-bottom",
            "scroll-padding-left",
        ],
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

/// Side indexes (0 top, 1 right, 2 bottom, 3 left) addressed by a property suffix in a
/// left-to-right box; `mirrored` turns the declarations of a right-to-left one.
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

pub(super) fn box_property(property: &str) -> Option<(Family, &'static [usize])> {
    for (name, family) in [
        ("margin", Family::Margin),
        ("padding", Family::Padding),
        ("scroll-margin", Family::ScrollMargin),
        ("scroll-padding", Family::ScrollPadding),
    ] {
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

pub(super) fn border_width_value(tokens: &[Tok]) -> Res<Length> {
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

pub(super) const BORDER_STYLES: &[(&str, &str)] = &[
    ("none", "none"),
    ("hidden", "hidden"),
    ("solid", "solid"),
    ("dashed", "dashed"),
    ("dotted", "dotted"),
    ("double", "double"),
];

fn side_value(family: Family, tokens: &[Tok]) -> Res<LoweredValue> {
    Ok(match family {
        Family::Margin | Family::Inset => LoweredValue::Length(parse_length(tokens, SIGNED_AUTO)?),
        Family::Padding => LoweredValue::Length(parse_length(tokens, UNSIGNED)?),
        Family::ScrollMargin => LoweredValue::Length(parse_length(tokens, SIGNED_NO_PERCENT)?),
        Family::ScrollPadding => match tokens {
            [Tok::Ident(auto)] if auto == "auto" => LoweredValue::Length(zero_length()),
            _ => LoweredValue::Length(parse_length(tokens, UNSIGNED_NO_PERCENT)?),
        },
        Family::BorderWidth => LoweredValue::Length(border_width_value(tokens)?),
        Family::BorderStyle => LoweredValue::Keyword(keyword(tokens, BORDER_STYLES)?),
        Family::BorderColor => LoweredValue::Color(parse_color(tokens)?),
    })
}

pub(super) fn box_lower(family: Family, targets: &[usize], tokens: &[Tok]) -> Res<Fields> {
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

pub(super) fn radius(property: &str, tokens: &[Tok]) -> Option<Res<Fields>> {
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
