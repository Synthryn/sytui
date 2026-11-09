//! `background-image` gradients and `box-shadow` lists.
use super::{
    color::{angle_degrees, is_color_start, parse_color},
    length::parse_px,
    tokens::Tok,
    value::{
        Color, ConicShape, Gradient, GradientKind, GradientStop, InterpolationSpace,
        LinearDirection, MAX_GRADIENT_STOPS, MAX_SHADOWS, RadialShape, Reason, Res, Shadow, fail,
        invalid, unsupported,
    },
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    Linear,
    Radial,
    Conic,
}

fn sections(args: &[Tok]) -> Vec<&[Tok]> {
    args.split(|tok| matches!(tok, Tok::Comma)).collect()
}

/// Lower a `background-image` value; `Ok(None)` is an explicit `none`.
pub(super) fn parse_gradient(tokens: &[Tok]) -> Res<Option<Gradient>> {
    let (name, args) = match tokens {
        [Tok::Ident(none)] if none == "none" => return Ok(None),
        [Tok::Func(name, args)] => (name.as_str(), args.as_slice()),
        [] => return invalid("missing image"),
        _ => return unsupported("exactly one gradient (or none) is supported"),
    };
    let parts = sections(args);
    let (head, rest) = match parts.split_first() {
        Some((head, rest)) => (*head, rest),
        None => return invalid("empty gradient"),
    };
    let shape = match name {
        "linear-gradient" => Shape::Linear,
        "radial-gradient" => Shape::Radial,
        "conic-gradient" => Shape::Conic,
        other => {
            return unsupported(format!(
                "`{other}()` is not lowered; use linear-gradient(), radial-gradient() or conic-gradient()"
            ));
        }
    };
    let starts_prelude = match head.first() {
        Some(Tok::Ident(word)) => {
            matches!(word.as_str(), "to" | "in" | "circle" | "ellipsis" | "ellipse" | "at" | "from")
                || word.starts_with("closest-")
                || word.starts_with("farthest-")
        }
        Some(first) => shape == Shape::Linear && angle_degrees(first).is_some(),
        None => return invalid("empty gradient argument"),
    };
    let (kind, space, stops) = if starts_prelude {
        let (kind, space) = match shape {
            Shape::Linear => linear_prelude(head)?,
            Shape::Radial => radial_prelude(head)?,
            Shape::Conic => conic_prelude(head)?,
        };
        (kind, space, rest)
    } else {
        let kind = match shape {
            Shape::Linear => GradientKind::Linear(LinearDirection::Angle(180.0)),
            Shape::Radial => GradientKind::Radial(RadialShape {
                circle: false,
                extent: "farthest-corner",
                at: (50.0, 50.0),
            }),
            Shape::Conic => GradientKind::Conic(ConicShape { from: 0.0, at: (50.0, 50.0) }),
        };
        (kind, InterpolationSpace::Srgb, parts.as_slice())
    };
    Ok(Some(Gradient { kind, space, stops: resolve_stops(stops, shape == Shape::Conic)? }))
}

fn interpolation(tokens: &[Tok]) -> Res<InterpolationSpace> {
    match tokens {
        [Tok::Ident(space)] => match space.as_str() {
            "srgb" => Ok(InterpolationSpace::Srgb),
            "oklab" => Ok(InterpolationSpace::Oklab),
            "oklch" => Ok(InterpolationSpace::Oklch),
            other => unsupported(format!(
                "gradient interpolation space `{other}` is not lowered; use srgb, oklab or oklch"
            )),
        },
        [Tok::Ident(space), Tok::Ident(_), Tok::Ident(hue)] if hue == "hue" => {
            match interpolation(&[Tok::Ident(space.clone())])? {
                InterpolationSpace::Oklch => unsupported(
                    "gradient hue interpolation methods are not lowered; omit `<method> hue`",
                ),
                _ => invalid("hue interpolation applies only to polar spaces"),
            }
        }
        _ => invalid("expected `in <space>`"),
    }
}

/// Split a prelude at a top-level `in` keyword: `(geometry, interpolation)`.
fn split_in(prelude: &[Tok]) -> (&[Tok], Option<&[Tok]>) {
    match prelude.iter().position(|tok| tok.is_ident("in")) {
        Some(at) => (&prelude[..at], Some(&prelude[at + 1..])),
        None => (prelude, None),
    }
}

fn linear_prelude(prelude: &[Tok]) -> Res<(GradientKind, InterpolationSpace)> {
    let (geometry, space) = split_in(prelude);
    let space = space.map_or(Ok(InterpolationSpace::Srgb), interpolation)?;
    let direction = match geometry {
        [] => LinearDirection::Angle(180.0),
        [Tok::Ident(to), Tok::Ident(side)] if to == "to" => match side.as_str() {
            "top" => LinearDirection::Angle(0.0),
            "right" => LinearDirection::Angle(90.0),
            "bottom" => LinearDirection::Angle(180.0),
            "left" => LinearDirection::Angle(270.0),
            _ => return invalid("expected a side keyword after `to`"),
        },
        [Tok::Ident(to), Tok::Ident(a), Tok::Ident(b)] if to == "to" => {
            let corner = match (a.as_str(), b.as_str()) {
                ("top", "right") | ("right", "top") => "top-right",
                ("top", "left") | ("left", "top") => "top-left",
                ("bottom", "right") | ("right", "bottom") => "bottom-right",
                ("bottom", "left") | ("left", "bottom") => "bottom-left",
                _ => return invalid("expected one vertical and one horizontal corner keyword"),
            };
            LinearDirection::Corner(corner)
        }
        [angle] => match angle_degrees(angle) {
            Some(degrees) if degrees.is_finite() => {
                LinearDirection::Angle(degrees.rem_euclid(360.0))
            }
            _ => return invalid("expected an angle"),
        },
        _ => return invalid("unrecognized linear-gradient direction"),
    };
    Ok((GradientKind::Linear(direction), space))
}

fn radial_prelude(prelude: &[Tok]) -> Res<(GradientKind, InterpolationSpace)> {
    let (geometry, space) = split_in(prelude);
    let space = space.map_or(Ok(InterpolationSpace::Srgb), interpolation)?;
    let (shape_tokens, at_tokens) = match geometry.iter().position(|tok| tok.is_ident("at")) {
        Some(at) => (&geometry[..at], Some(&geometry[at + 1..])),
        None => (geometry, None),
    };
    let mut circle = false;
    let mut extent = "farthest-corner";
    for tok in shape_tokens {
        match tok {
            Tok::Ident(word) if word == "circle" => circle = true,
            Tok::Ident(word) if word == "ellipse" => circle = false,
            Tok::Ident(word) => {
                extent = match word.as_str() {
                    "closest-side" => "closest-side",
                    "closest-corner" => "closest-corner",
                    "farthest-side" => "farthest-side",
                    "farthest-corner" => "farthest-corner",
                    _ => return invalid("unrecognized radial-gradient shape keyword"),
                };
            }
            _ => {
                return unsupported(
                    "explicit radial-gradient sizes are not lowered; use an extent keyword",
                );
            }
        }
    }
    let at = at_tokens.map_or(Ok((50.0, 50.0)), position)?;
    Ok((GradientKind::Radial(RadialShape { circle, extent, at }), space))
}

/// `[from <angle>]? [at <position>]? [in <space>]?` of a conic gradient.
fn conic_prelude(prelude: &[Tok]) -> Res<(GradientKind, InterpolationSpace)> {
    let (geometry, space) = split_in(prelude);
    let space = space.map_or(Ok(InterpolationSpace::Srgb), interpolation)?;
    let (from_tokens, at_tokens) = match geometry.iter().position(|tok| tok.is_ident("at")) {
        Some(at) => (&geometry[..at], Some(&geometry[at + 1..])),
        None => (geometry, None),
    };
    let from = match from_tokens {
        [] => 0.0,
        [from, angle] if from.is_ident("from") => match angle_degrees(angle) {
            Some(degrees) if degrees.is_finite() => degrees.rem_euclid(360.0),
            _ => return invalid("conic-gradient `from` takes an angle"),
        },
        _ => return invalid("unrecognized conic-gradient prelude"),
    };
    let at = at_tokens.map_or(Ok((50.0, 50.0)), position)?;
    Ok((GradientKind::Conic(ConicShape { from, at }), space))
}

fn axis_value(tok: &Tok, horizontal: bool) -> Option<f64> {
    match tok {
        Tok::Pct(value) => Some(*value),
        Tok::Ident(word) => match (word.as_str(), horizontal) {
            ("left", true) | ("top", false) => Some(0.0),
            ("right", true) | ("bottom", false) => Some(100.0),
            ("center", _) => Some(50.0),
            _ => None,
        },
        _ => None,
    }
}

fn position(tokens: &[Tok]) -> Res<(f64, f64)> {
    let bad = || unsupported("radial-gradient centre accepts keywords and percentages");
    match tokens {
        [one] => match one {
            Tok::Ident(word) if word == "top" || word == "bottom" => {
                axis_value(one, false).map(|y| (50.0, y)).map_or_else(bad, Ok)
            }
            _ => axis_value(one, true).map(|x| (x, 50.0)).map_or_else(bad, Ok),
        },
        [first, second] => {
            let vertical_first = matches!(first, Tok::Ident(w) if w == "top" || w == "bottom")
                || matches!(second, Tok::Ident(w) if w == "left" || w == "right");
            let (x, y) = if vertical_first { (second, first) } else { (first, second) };
            match (axis_value(x, true), axis_value(y, false)) {
                (Some(x), Some(y)) => Ok((x, y)),
                _ => bad(),
            }
        }
        _ => invalid("radial-gradient centre takes one or two values"),
    }
}

struct RawStop {
    color: Color,
    position: Option<f64>,
}

/// `angular`: a conic gradient, whose stops may also be angles (a full turn is 100%).
fn resolve_stops(sections: &[&[Tok]], angular: bool) -> Res<Vec<GradientStop>> {
    let mut raw: Vec<RawStop> = Vec::new();
    for section in sections {
        let at = section
            .iter()
            .position(|tok| matches!(tok, Tok::Pct(_) | Tok::Dim(..)) || matches!(tok, Tok::Num(_)))
            .unwrap_or(section.len());
        if at == 0 {
            return unsupported(
                "gradient interpolation hints are not lowered; give every stop a colour",
            );
        }
        let color = parse_color(&section[..at])?;
        let mut positions = Vec::new();
        for tok in &section[at..] {
            match tok {
                Tok::Pct(value) => positions.push(*value),
                Tok::Num(zero) if *zero == 0.0 => positions.push(0.0),
                Tok::Dim(..) if angular && angle_degrees(tok).is_some() => {
                    positions.push(angle_degrees(tok).unwrap_or(0.0) / 3.6);
                }
                _ => {
                    return unsupported(
                        "gradient stop positions must be percentages (length positions need the box size)",
                    );
                }
            }
        }
        match positions.as_slice() {
            [] => raw.push(RawStop { color, position: None }),
            [one] => raw.push(RawStop { color, position: Some(*one) }),
            [first, second] => {
                raw.push(RawStop { color, position: Some(*first) });
                raw.push(RawStop { color, position: Some(*second) });
            }
            _ => return invalid("a colour stop takes at most two positions"),
        }
        if raw.len() > MAX_GRADIENT_STOPS {
            return fail(Reason::LimitExceeded, "gradient exceeds 256 stops");
        }
    }
    if raw.len() < 2 {
        return invalid("a gradient needs at least two colour stops");
    }
    if let Some(first) = raw.first_mut() {
        first.position.get_or_insert(0.0);
    }
    if let Some(last) = raw.last_mut() {
        last.position.get_or_insert(100.0);
    }
    let mut ceiling = f64::NEG_INFINITY;
    for stop in &mut raw {
        if let Some(position) = stop.position.as_mut() {
            *position = position.max(ceiling);
            ceiling = *position;
        }
    }
    let mut out = Vec::with_capacity(raw.len());
    let mut index = 0;
    while index < raw.len() {
        let Some(position) = raw[index].position else {
            let start = index - 1;
            let end = raw[index..]
                .iter()
                .position(|stop| stop.position.is_some())
                .map_or(raw.len() - 1, |n| n + index);
            let (from, to) =
                (raw[start].position.unwrap_or(0.0), raw[end].position.unwrap_or(100.0));
            #[expect(clippy::cast_precision_loss, reason = "stop counts are bounded by 256")]
            let span = (end - start) as f64;
            for (step, stop) in raw[index..end].iter().enumerate() {
                #[expect(clippy::cast_precision_loss, reason = "stop counts are bounded by 256")]
                let n = (index + step - start) as f64;
                out.push(GradientStop {
                    color: stop.color,
                    position: from + (to - from) * n / span,
                });
            }
            index = end;
            continue;
        };
        out.push(GradientStop { color: raw[index].color, position });
        index += 1;
    }
    Ok(out)
}

/// Lower a `box-shadow` list; fully transparent entries have no visual effect and are dropped.
pub(super) fn parse_shadows(tokens: &[Tok]) -> Res<Vec<Shadow>> {
    if matches!(tokens, [Tok::Ident(none)] if none == "none") {
        return Ok(Vec::new());
    }
    if tokens.is_empty() {
        return invalid("missing shadow");
    }
    let parts = sections(tokens);
    if parts.len() > 4 * MAX_SHADOWS {
        return fail(Reason::LimitExceeded, "box-shadow list is too long");
    }
    let mut out = Vec::new();
    for part in parts {
        let shadow = shadow(part)?;
        if matches!(shadow.color, Color::Rgba(rgba) if rgba.a == 0) {
            continue;
        }
        out.push(shadow);
        if out.len() > MAX_SHADOWS {
            return fail(Reason::LimitExceeded, "box-shadow exceeds 16 visible shadows");
        }
    }
    Ok(out)
}

fn shadow(part: &[Tok]) -> Res<Shadow> {
    let mut inset = false;
    let mut color = None;
    let mut lengths: Vec<f64> = Vec::new();
    for tok in part {
        if tok.is_ident("inset") {
            if inset {
                return invalid("`inset` appears twice");
            }
            inset = true;
        } else if is_color_start(tok) {
            if color.is_some() {
                return invalid("a shadow has one colour");
            }
            color = Some(parse_color(std::slice::from_ref(tok))?);
        } else {
            lengths.push(parse_px(std::slice::from_ref(tok), true)?);
        }
    }
    let [x, y, rest @ ..] = lengths.as_slice() else {
        return invalid("a shadow needs at least horizontal and vertical offsets");
    };
    let (blur, spread) = match rest {
        [] => (0.0, 0.0),
        [blur] => (*blur, 0.0),
        [blur, spread] => (*blur, *spread),
        _ => return invalid("a shadow takes at most four lengths"),
    };
    if blur < 0.0 {
        return invalid("shadow blur must not be negative");
    }
    Ok(Shadow {
        inset,
        x: *x,
        y: *y,
        blur,
        spread,
        color: color.unwrap_or(Color::CurrentColor { alpha: 255 }),
    })
}
