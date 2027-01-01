//! Lowers the transition and animation properties, their times and timing functions.

use super::{
    Fields, LoweredValue, Res, Tok, invalid, is_none, number, one, split_commas, unsupported,
};

/// `transition-property`: `none`, or a comma list of property names kept as bounded text.
pub(super) fn transition_property(tokens: &[Tok]) -> Res<Fields> {
    if is_none(tokens) {
        return one("transition-property", LoweredValue::Keyword("none"));
    }
    let mut names = Vec::new();
    for group in split_commas(tokens) {
        let [Tok::Ident(name)] = group else {
            return invalid("transition-property takes a comma list of property names");
        };
        names.push(name.as_str());
    }
    one("transition-property", LoweredValue::Text(names.join(",")))
}

/// The first `<time>` of a list, in whole milliseconds (`0..=32768`, the motion contract bound).
pub(super) fn time_ms(tokens: &[Tok]) -> Res<i64> {
    let ms = signed_time_ms(tokens)?;
    if ms < 0 {
        return invalid("time is outside 0..=32768ms");
    }
    Ok(ms)
}

/// A `<time>` that may be negative, as a delay is.
pub(super) fn signed_time_ms(tokens: &[Tok]) -> Res<i64> {
    let groups = split_commas(tokens);
    let Some(&[Tok::Dim(value, ref unit)]) = groups.first().copied() else {
        return invalid("expected a time such as 150ms or 0.2s");
    };
    let ms = match unit.as_str() {
        "ms" => value,
        "s" => value * 1000.0,
        _ => return invalid("a time uses the ms or s unit"),
    };
    if !ms.is_finite() || !(-32_768.0..=32_768.0).contains(&ms) {
        return invalid("time is outside -32768..=32768ms");
    }
    #[expect(clippy::cast_possible_truncation, reason = "bounded to -32768..=32768 above")]
    Ok(ms.round() as i64)
}

/// One time as a number, several as a comma list kept as text.
fn time_field(key: &'static str, times: &[i64]) -> (&'static str, LoweredValue) {
    let value = match times {
        [only] => LoweredValue::Integer(*only),
        _ => LoweredValue::Text(times.iter().map(i64::to_string).collect::<Vec<_>>().join(",")),
    };
    (key, value)
}

/// `transition-duration` and `transition-delay`: a comma list of times, one per property.
pub(super) fn transition_times(key: &'static str, tokens: &[Tok]) -> Res<Fields> {
    let time = if key == "transition-delay" { signed_time_ms } else { time_ms };
    let times = split_commas(tokens).into_iter().map(time).collect::<Res<Vec<_>>>()?;
    if times.is_empty() {
        return invalid("expected a time such as 150ms or 0.2s");
    }
    Ok(vec![time_field(key, &times)])
}

/// `transition-timing-function`: a comma list of curves, joined with `;` because a curve's own
/// text holds commas.
pub(super) fn timing_function(tokens: &[Tok]) -> Res<Fields> {
    let curves = split_commas(tokens).into_iter().map(timing_text).collect::<Res<Vec<_>>>()?;
    if curves.is_empty() {
        return invalid("expected a timing function");
    }
    one("transition-timing-function", LoweredValue::Text(curves.join(";")))
}

/// `linear()` stops as `output input` pairs. A missing input is 0 at the start, 1 at the end and
/// spread evenly between its neighbours; none goes back.
fn linear_text(args: &[Tok]) -> Res<String> {
    let mut points: Vec<(f64, Option<f64>)> = Vec::new();
    for group in split_commas(args) {
        let (mut output, mut inputs) = (None, Vec::new());
        for token in group {
            match token {
                Tok::Num(value) if output.is_none() => output = Some(*value),
                Tok::Pct(value) => inputs.push(*value / 100.0),
                _ => return invalid("a linear() stop is a number and up to two percentages"),
            }
        }
        let Some(output) = output else { return invalid("a linear() stop needs a number") };
        match inputs.as_slice() {
            [] => points.push((output, None)),
            [_] | [_, _] => points.extend(inputs.iter().map(|input| (output, Some(*input)))),
            _ => return invalid("a linear() stop takes at most two percentages"),
        }
    }
    if points.len() < 2 {
        return invalid("linear() takes at least two stops");
    }
    let last = points.len() - 1;
    points[0].1.get_or_insert(0.0);
    let mut reached = f64::MIN;
    for (_, input) in &mut points {
        if let Some(input) = input {
            reached = input.max(reached);
            *input = reached;
        }
    }
    points[last].1.get_or_insert(reached.max(1.0));
    let mut inputs: Vec<f64> = Vec::with_capacity(points.len());
    for (index, (_, input)) in points.iter().enumerate() {
        let input = input.unwrap_or_else(|| {
            let before = inputs.last().copied().unwrap_or(0.0);
            let mut ahead = points[index..].iter().enumerate();
            let (gap, next) = ahead
                .find_map(|(gap, (_, input))| input.map(|input| (gap, input)))
                .unwrap_or((1, 1.0));
            #[expect(clippy::cast_precision_loss, reason = "a handful of stops")]
            let step = (next - before) / (gap + 1) as f64;
            before + step
        });
        inputs.push(input);
    }
    let pairs: Vec<String> = points
        .iter()
        .zip(&inputs)
        .map(|((output, _), input)| format!("{output} {input}"))
        .collect();
    Ok(format!("linear({})", pairs.join(",")))
}

/// Canonical timing text: a named curve, `cubic-bezier(x1,y1,x2,y2)`,
/// `steps(n,start|end|none|both)` or `linear(output input,…)`.
pub(super) fn timing_text(tokens: &[Tok]) -> Res<String> {
    match tokens {
        [Tok::Ident(word)]
            if matches!(
                word.as_str(),
                "ease"
                    | "ease-in"
                    | "ease-out"
                    | "ease-in-out"
                    | "linear"
                    | "step-start"
                    | "step-end"
            ) =>
        {
            Ok(word.clone())
        }
        [Tok::Func(name, args)] if name == "cubic-bezier" => {
            let mut points = Vec::new();
            for group in split_commas(args) {
                points.push(number(group)?);
            }
            let [x1, y1, x2, y2] = points.as_slice() else {
                return invalid("cubic-bezier takes four numbers");
            };
            if ![x1, x2].iter().all(|x| (0.0..=1.0).contains(*x)) {
                return invalid("cubic-bezier takes times within 0..=1");
            }
            Ok(format!("cubic-bezier({x1},{y1},{x2},{y2})"))
        }
        [Tok::Func(name, args)] if name == "steps" => {
            let groups = split_commas(args);
            let count = number(groups.first().copied().unwrap_or_default())?;
            let position = match groups.get(1) {
                None => "end",
                Some([Tok::Ident(word)]) if word == "start" || word == "jump-start" => "start",
                Some([Tok::Ident(word)]) if word == "end" || word == "jump-end" => "end",
                Some([Tok::Ident(word)]) if word == "jump-none" => "none",
                Some([Tok::Ident(word)]) if word == "jump-both" => "both",
                Some(_) => return invalid("unknown step position"),
            };
            let least = if position == "none" { 2.0 } else { 1.0 };
            if count.fract() != 0.0 || !(least..=f64::from(u16::MAX)).contains(&count) {
                return invalid("steps() takes a whole number of steps, at least 2 with jump-none");
            }
            Ok(format!("steps({count},{position})"))
        }
        [Tok::Func(name, args)] if name == "linear" => linear_text(args),
        _ => unsupported("timing function is not a named curve, cubic-bezier, steps or linear"),
    }
}

/// `animation` shorthand of one animation: `name|duration_ms|timing|iterations`
/// (`iterations` 0 is infinite); `none` clears it. Keyframes resolve by name in the evaluator.
/// The delay is its own field, so the cascade orders it against `animation-delay`.
pub(super) fn animation(tokens: &[Tok]) -> Res<Fields> {
    if is_none(tokens) {
        return Ok(vec![
            ("animation", LoweredValue::Keyword("none")),
            ("animation-delay", LoweredValue::Integer(0)),
        ]);
    }
    let groups = split_commas(tokens);
    let [group] = groups.as_slice() else {
        return unsupported("only one animation per element is lowered");
    };
    let (mut name, mut timing, mut iterations) = (None, "ease".to_owned(), 1_i64);
    let mut times = Vec::new();
    let mut at = 0;
    while at < group.len() {
        match &group[at] {
            // The first time is the duration, which cannot be negative; the second is the delay.
            Tok::Dim(..) if times.is_empty() => times.push(time_ms(&group[at..=at])?),
            Tok::Dim(..) => times.push(signed_time_ms(&group[at..=at])?),
            Tok::Num(count) => {
                #[expect(clippy::cast_possible_truncation, reason = "clamped before the cast")]
                {
                    iterations = count.clamp(0.0, 32_768.0).round() as i64;
                };
                // A finite zero count would play nothing; the lowered 0 means infinite.
                iterations = iterations.max(1);
            }
            Tok::Ident(word) if word == "infinite" => iterations = 0,
            Tok::Ident(word)
                if matches!(
                    word.as_str(),
                    "ease"
                        | "ease-in"
                        | "ease-out"
                        | "ease-in-out"
                        | "linear"
                        | "step-start"
                        | "step-end"
                ) =>
            {
                timing.clone_from(word);
            }
            Tok::Func(..) => timing = timing_text(&group[at..=at])?,
            Tok::Ident(word) => name = Some(word.clone()),
            _ => return invalid("unexpected token in animation"),
        }
        at += 1;
    }
    let Some(name) = name else { return invalid("animation needs a keyframes name") };
    let duration = times.first().copied().unwrap_or(0);
    let delay = times.get(1).copied().unwrap_or(0);
    Ok(vec![
        ("animation", LoweredValue::Text(format!("{name}|{duration}|{timing}|{iterations}"))),
        ("animation-delay", LoweredValue::Integer(delay)),
    ])
}

/// `transition` shorthand: a comma list of `[property] [duration] [timing] [delay] [behavior]`,
/// each item with its own timing. `allow-discrete` comes out as a `transition-behavior` field,
/// which lowering reports and drops.
pub(super) fn transition_shorthand(tokens: &[Tok]) -> Res<Fields> {
    if is_none(tokens) {
        return one("transition-property", LoweredValue::Keyword("none"));
    }
    let mut names = Vec::new();
    let (mut durations, mut delays, mut curves) = (Vec::new(), Vec::new(), Vec::new());
    let mut discrete = false;
    for group in split_commas(tokens) {
        let (mut name, mut timing, mut times) = ("all".to_owned(), "ease".to_owned(), Vec::new());
        for token in group {
            let token = std::slice::from_ref(token);
            match token {
                // The first time is the duration, which cannot be negative; the second is the delay.
                [Tok::Dim(..)] if times.is_empty() => times.push(time_ms(token)?),
                [Tok::Dim(..)] => times.push(signed_time_ms(token)?),
                [Tok::Func(..)] => timing = timing_text(token)?,
                [Tok::Ident(word)] if word == "normal" => {}
                [Tok::Ident(word)] if word == "allow-discrete" => discrete = true,
                [Tok::Ident(word)] => match timing_text(token) {
                    Ok(curve) => timing = curve,
                    Err(_) => name.clone_from(word),
                },
                _ => return invalid("unexpected token in transition"),
            }
        }
        durations.push(times.first().copied().unwrap_or(0));
        delays.push(times.get(1).copied().unwrap_or(0));
        curves.push(timing);
        names.push(name);
    }
    if names.is_empty() {
        return invalid("empty transition");
    }
    // One value stands for every property.
    if durations.windows(2).all(|pair| pair[0] == pair[1]) {
        durations.truncate(1);
    }
    if delays.windows(2).all(|pair| pair[0] == pair[1]) {
        delays.truncate(1);
    }
    if curves.windows(2).all(|pair| pair[0] == pair[1]) {
        curves.truncate(1);
    }
    let mut fields = vec![
        ("transition-property", LoweredValue::Text(names.join(","))),
        time_field("transition-duration", &durations),
        time_field("transition-delay", &delays),
        ("transition-timing-function", LoweredValue::Text(curves.join(";"))),
    ];
    if discrete {
        fields.push(("transition-behavior", LoweredValue::Keyword("allow-discrete")));
    }
    Ok(fields)
}
