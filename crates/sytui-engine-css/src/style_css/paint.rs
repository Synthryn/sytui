//! `background-image` gradients and `box-shadow` lists.
use super::{
    color::{angle_degrees, gradient_sample, is_color_start, parse_color},
    length::{RADIUS, STOP, parse_length, parse_px},
    tokens::{Tok, split_commas},
    value::{
        Color, ConicShape, Gradient, GradientKind, GradientStop, InterpolationSpace, Length,
        LengthExpr, LinearDirection, MAX_GRADIENT_STOPS, MAX_SHADOWS, RadialRadius, RadialShape,
        Reason, Res, Rgba, Shadow, fail, invalid, unsupported,
    },
};

#[derive(Clone, Copy, PartialEq, Eq)]
enum Shape {
    Linear,
    Radial,
    Conic,
}

/// Lower a `background-image` value; `Ok(None)` is an explicit `none`.
pub(super) fn parse_gradient(tokens: &[Tok]) -> Res<Option<Gradient>> {
    let (name, args) = match tokens {
        [Tok::Ident(none)] if none == "none" => return Ok(None),
        [Tok::Func(name, args)] => (name.as_str(), args.as_slice()),
        [] => return invalid("missing image"),
        _ => return unsupported("exactly one gradient (or none) is supported"),
    };
    let parts = split_commas(args);
    let (head, rest) = match parts.split_first() {
        Some((head, rest)) => (*head, rest),
        None => return invalid("empty gradient"),
    };
    let (name, repeating) =
        name.strip_prefix("repeating-").map_or((name, false), |name| (name, true));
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
        Some(first) => match shape {
            Shape::Linear => angle_degrees(first).is_some(),
            // A colour never starts with a length.
            Shape::Radial => matches!(first, Tok::Dim(..) | Tok::Pct(_)),
            Shape::Conic => false,
        },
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
                size: None,
                at: (50.0, 50.0),
            }),
            Shape::Conic => GradientKind::Conic(ConicShape { from: 0.0, at: (50.0, 50.0) }),
        };
        (kind, InterpolationSpace::Srgb, parts.as_slice())
    };
    // `in oklch longer hue`: the word before `hue` is the method.
    let hue = head
        .windows(2)
        .find(|pair| pair[1].is_ident("hue"))
        .and_then(|pair| match &pair[0] {
            Tok::Ident(method) => Some(method.as_str()),
            _ => None,
        })
        .unwrap_or("shorter");
    let raw = parse_stops(stops, shape == Shape::Conic)?;
    let lengths = if raw.iter().any(|stop| stop.position.is_some_and(|at| at.px != 0.0)) {
        Some(lengths_text(&raw, repeating, space, hue)?)
    } else {
        None
    };
    let stops = lay_out(&raw, 100.0, repeating.then_some(lengths.is_some()), space, hue)?;
    Ok(Some(Gradient { kind, space, stops, lengths }))
}

/// The stops of a line of `line` pixels. `repeating`: whether too many repetitions are widened.
fn lay_out(
    raw: &[RawStop],
    line: f64,
    repeating: Option<bool>,
    space: InterpolationSpace,
    hue: &str,
) -> Res<Vec<GradientStop>> {
    let mut stops = place_stops(raw, line);
    if let Some(widen) = repeating {
        stops = tile(&stops, widen)?;
    }
    Ok(bake(&stops, space, hue))
}

const SPACES: [(&str, InterpolationSpace); 4] = [
    ("srgb", InterpolationSpace::Srgb),
    ("oklab", InterpolationSpace::Oklab),
    ("oklch", InterpolationSpace::Oklch),
    ("hsl", InterpolationSpace::Hsl),
];

/// What [`stops_on_line`] reads: `once|repeat <space> <hue method> <rrggbbaa>[:<percent>:<px>]...`.
fn lengths_text(
    raw: &[RawStop],
    repeating: bool,
    space: InterpolationSpace,
    hue: &str,
) -> Res<String> {
    let space = SPACES.iter().find(|(_, known)| *known == space).map_or("srgb", |(name, _)| *name);
    let mut words = vec![format!("{} {space} {hue}", if repeating { "repeat" } else { "once" })];
    for stop in raw {
        let Color::Rgba(Rgba { r, g, b, a }) = stop.color else {
            return unsupported("`currentcolor` is not lowered in a gradient");
        };
        let place = stop.position.map(|at| format!(":{}:{}", at.percent, at.px));
        words.push(format!("{r:02x}{g:02x}{b:02x}{a:02x}{}", place.unwrap_or_default()));
    }
    Ok(words.join(" "))
}

/// The stops of [`Gradient::lengths`] on a gradient line of `line` CSS pixels; `None` where the
/// text is not one. More repetitions than a gradient holds stops for are drawn wider.
#[must_use]
pub fn stops_on_line(text: &str, line: f64) -> Option<Vec<GradientStop>> {
    let mut words = text.split(' ');
    let repeating = match words.next()? {
        "once" => None,
        "repeat" => Some(true),
        _ => return None,
    };
    let space = words.next()?;
    let space = SPACES.iter().find(|(name, _)| *name == space)?.1;
    let hue = words.next()?;
    let raw = words
        .map(|stop| {
            let mut parts = stop.split(':');
            let [r, g, b, a] = u32::from_str_radix(parts.next()?, 16).ok()?.to_be_bytes();
            let position = match parts.next() {
                Some(percent) => {
                    Some(Place { percent: percent.parse().ok()?, px: parts.next()?.parse().ok()? })
                }
                None => None,
            };
            Some(RawStop { color: Color::Rgba(Rgba { r, g, b, a }), position })
        })
        .collect::<Option<Vec<_>>>()?;
    lay_out(&raw, line.max(1.0), repeating, space, hue).ok()
}

/// Steps each mixed segment is cut into.
const SUB_STEPS: u32 = 8;
/// Steps for a hue method that can go most of the way round the circle: one every 10 degrees of a
/// full turn, which includes the corners of the HSL hexagon.
const ARC_STEPS: u32 = 36;

/// Painters mix neighbouring stops straight in sRGB. Add the stops that make that come out as a
/// browser's mix (in the gradient's space, premultiplied), and cut the line at 0% and 100% with the
/// colour it has there.
fn bake(stops: &[GradientStop], space: InterpolationSpace, hue: &str) -> Vec<GradientStop> {
    let polar = matches!(space, InterpolationSpace::Oklch | InterpolationSpace::Hsl);
    // `longer` goes the whole circle between two equal hues.
    let turns = polar && hue == "longer";
    let mixes = |a: &Color, b: &Color| match (a, b) {
        (Color::Rgba(a), Color::Rgba(b)) if a != b || turns => {
            (space != InterpolationSpace::Srgb || a.a != b.a).then_some((*a, *b))
        }
        _ => None,
    };
    let wanted = if polar && hue != "shorter" { ARC_STEPS } else { SUB_STEPS };
    let room = u32::try_from(MAX_GRADIENT_STOPS / stops.len().max(1)).unwrap_or(1).max(1);
    let cuts = wanted.min(room);
    let mut out: Vec<GradientStop> = Vec::with_capacity(stops.len());
    let mut push = |stop: GradientStop| {
        if out.last() != Some(&stop) && out.len() < MAX_GRADIENT_STOPS {
            out.push(stop);
        }
    };
    for pair in stops.windows(2) {
        let (from, to) = (pair[0], pair[1]);
        let span = to.position - from.position;
        let (start, end) = if span > 0.0 {
            (
                ((0.0 - from.position) / span).clamp(0.0, 1.0),
                ((100.0 - from.position) / span).clamp(0.0, 1.0),
            )
        } else {
            (0.0, 1.0)
        };
        if span > 0.0 && start >= end {
            continue;
        }
        let blend = mixes(&from.color, &to.color);
        let cut = start > 0.0 || end < 1.0;
        let sample = |t: f64| GradientStop {
            color: match (from.color, to.color) {
                (Color::Rgba(a), Color::Rgba(b)) if blend.is_some() || cut && a != b => {
                    Color::Rgba(gradient_sample(a, b, t, space, hue))
                }
                _ if t < 0.5 => from.color,
                _ => to.color,
            },
            position: (from.position + span * t).clamp(0.0, 100.0),
        };
        let count = if blend.is_some() { cuts } else { 1 };
        for step in 0..=count {
            push(sample(start + (end - start) * f64::from(step) / f64::from(count)));
        }
    }
    // Every stop lies on one side of the line: the line has that side's colour.
    if out.is_empty()
        && let Some(edge) = stops.first().filter(|s| s.position > 0.0).or(stops.last())
    {
        out.extend([0.0, 100.0].map(|position| GradientStop { color: edge.color, position }));
    }
    out
}

/// Lay the stops of a `repeating-*` gradient end to end over the whole line: one period is the
/// span from the first to the last stop.
///
/// `widen`: more repetitions than there is room for are drawn as fewer, wider ones.
fn tile(stops: &[GradientStop], widen: bool) -> Res<Vec<GradientStop>> {
    let (Some(first), Some(last)) = (stops.first().copied(), stops.last().copied()) else {
        return Ok(Vec::new());
    };
    let period = last.position - first.position;
    // A period of nothing shows the last colour, as browsers do.
    if period <= 0.0 {
        return Ok([0.0, 100.0]
            .map(|position| GradientStop { color: last.color, position })
            .to_vec());
    }
    let before = (first.position / period).ceil().max(0.0);
    let after = ((100.0 - last.position) / period).ceil().max(0.0);
    #[expect(clippy::cast_precision_loss, reason = "stop counts are bounded by 256")]
    let room = (MAX_GRADIENT_STOPS / stops.len()) as f64;
    if before + after + 1.0 > room {
        if widen && room >= 1.0 {
            // Each side rounds up to a whole repetition of its own. A pattern with no room for
            // three is drawn once over the line, and a little further so that it reaches the end.
            let (start, factor) = if room >= 3.0 {
                (first.position, ((before + after + 1.0) / (room - 2.0)).ceil())
            } else {
                (0.0, 100.01 / period)
            };
            let scaled: Vec<_> = stops
                .iter()
                .map(|stop| GradientStop {
                    color: stop.color,
                    position: start + (stop.position - first.position) * factor,
                })
                .collect();
            return tile(&scaled, widen);
        }
        return fail(Reason::LimitExceeded, "repeating gradient has too many repetitions");
    }
    #[expect(clippy::cast_possible_truncation, reason = "bounded by the stop limit above")]
    let repeats = -(before as i32)..=(after as i32);
    Ok(repeats
        .flat_map(|repeat| {
            let shift = f64::from(repeat) * period;
            stops.iter().map(move |stop| GradientStop {
                color: stop.color,
                position: stop.position + shift,
            })
        })
        .collect())
}

fn interpolation(tokens: &[Tok]) -> Res<InterpolationSpace> {
    match tokens {
        [Tok::Ident(space)] => match space.as_str() {
            "srgb" => Ok(InterpolationSpace::Srgb),
            "oklab" => Ok(InterpolationSpace::Oklab),
            "oklch" => Ok(InterpolationSpace::Oklch),
            "hsl" => Ok(InterpolationSpace::Hsl),
            other => unsupported(format!(
                "gradient interpolation space `{other}` is not lowered; use srgb, hsl, oklab or oklch"
            )),
        },
        [Tok::Ident(space), Tok::Ident(method), Tok::Ident(hue)] if hue == "hue" => {
            if !matches!(method.as_str(), "shorter" | "longer" | "increasing" | "decreasing") {
                return invalid("unknown hue interpolation method");
            }
            match interpolation(&[Tok::Ident(space.clone())])? {
                space @ (InterpolationSpace::Oklch | InterpolationSpace::Hsl) => Ok(space),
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
    let (mut circle, mut ellipse) = (false, false);
    let mut extent = "farthest-corner";
    let mut radii = Vec::new();
    for tok in shape_tokens {
        match tok {
            Tok::Ident(word) if word == "circle" => circle = true,
            Tok::Ident(word) if word == "ellipse" => ellipse = true,
            Tok::Ident(word) => {
                extent = match word.as_str() {
                    "closest-side" => "closest-side",
                    "closest-corner" => "closest-corner",
                    "farthest-side" => "farthest-side",
                    "farthest-corner" => "farthest-corner",
                    _ => return invalid("unrecognized radial-gradient shape keyword"),
                };
            }
            other => radii.push(radial_radius(other)?),
        }
    }
    let size = match radii.as_slice() {
        [] => None,
        // One length is a circle; CSS has no percentage circle.
        [radius @ RadialRadius::Px(_)] if !ellipse => {
            circle = true;
            Some([*radius; 2])
        }
        [across, down] if !circle => Some([*across, *down]),
        _ => return invalid("a radial-gradient size is one length or two lengths or percentages"),
    };
    let at = at_tokens.map_or(Ok((50.0, 50.0)), position)?;
    Ok((GradientKind::Radial(RadialShape { circle, extent, size, at }), space))
}

fn radial_radius(token: &Tok) -> Res<RadialRadius> {
    match parse_length(std::slice::from_ref(token), RADIUS)? {
        Length::Expr(LengthExpr::Sum(sum)) if sum.vw == 0.0 && sum.vh == 0.0 && sum.ch == 0.0 => {
            let px = sum.px + sum.em * 16.0;
            if sum.percent == 0.0 {
                Ok(RadialRadius::Px(px))
            } else if px == 0.0 {
                Ok(RadialRadius::Percent(sum.percent))
            } else {
                unsupported("a radial-gradient radius is a length or a percentage, not a sum")
            }
        }
        _ => unsupported("radial-gradient radii accept px, rem and % lengths"),
    }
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

/// A position on the gradient line: the sum of a share of the line and a length.
#[derive(Clone, Copy)]
struct Place {
    percent: f64,
    px: f64,
}

struct RawStop {
    color: Color,
    position: Option<Place>,
}

fn stop_place(token: &Tok, angular: bool) -> Res<Place> {
    if angular && let Some(degrees) = angle_degrees(token) {
        return Ok(Place { percent: degrees / 3.6, px: 0.0 });
    }
    match parse_length(std::slice::from_ref(token), STOP)? {
        Length::Expr(LengthExpr::Sum(sum)) if sum.vw == 0.0 && sum.vh == 0.0 && sum.ch == 0.0 => {
            let px = sum.px + sum.em * 16.0;
            if angular && px != 0.0 {
                return invalid("a conic-gradient stop takes an angle or a percentage");
            }
            Ok(Place { percent: sum.percent, px })
        }
        _ => unsupported("gradient stop positions accept px, rem and % lengths"),
    }
}

/// `angular`: a conic gradient, whose stops may also be angles (a full turn is 100%).
fn parse_stops(sections: &[&[Tok]], angular: bool) -> Res<Vec<RawStop>> {
    let mut raw: Vec<RawStop> = Vec::new();
    for section in sections {
        let at = section
            .iter()
            .position(|tok| match tok {
                Tok::Pct(_) | Tok::Dim(..) | Tok::Num(_) => true,
                Tok::Func(name, _) => name == "calc",
                _ => false,
            })
            .unwrap_or(section.len());
        if at == 0 {
            return unsupported(
                "gradient interpolation hints are not lowered; give every stop a colour",
            );
        }
        let color = parse_color(&section[..at])?;
        let positions = section[at..]
            .iter()
            .map(|token| stop_place(token, angular))
            .collect::<Res<Vec<_>>>()?;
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
    Ok(raw)
}

/// Stops in percent of a line of `line` pixels: none before the one it follows, and those without
/// a position spread evenly between their neighbours.
fn place_stops(raw: &[RawStop], line: f64) -> Vec<GradientStop> {
    let mut positions: Vec<Option<f64>> =
        raw.iter().map(|stop| stop.position.map(|at| at.percent + at.px / line * 100.0)).collect();
    if let Some(first) = positions.first_mut() {
        first.get_or_insert(0.0);
    }
    if let Some(last) = positions.last_mut() {
        last.get_or_insert(100.0);
    }
    let mut ceiling = f64::NEG_INFINITY;
    for position in positions.iter_mut().flatten() {
        *position = position.max(ceiling);
        ceiling = *position;
    }
    let mut out = Vec::with_capacity(raw.len());
    let mut index = 0;
    while index < raw.len() {
        let Some(position) = positions[index] else {
            let start = index - 1;
            let end = positions[index..]
                .iter()
                .position(Option::is_some)
                .map_or(raw.len() - 1, |n| n + index);
            let (from, to) = (positions[start].unwrap_or(0.0), positions[end].unwrap_or(100.0));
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
    out
}

/// Lower a `box-shadow` list; fully transparent entries have no visual effect and are dropped.
pub(super) fn parse_shadows(tokens: &[Tok]) -> Res<Vec<Shadow>> {
    if matches!(tokens, [Tok::Ident(none)] if none == "none") {
        return Ok(Vec::new());
    }
    if tokens.is_empty() {
        return invalid("missing shadow");
    }
    let parts = split_commas(tokens);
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
