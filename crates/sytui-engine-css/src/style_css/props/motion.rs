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

/// A `<time>` that may be negative, as an animation delay is.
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
        return invalid("time is outside 0..=32768ms");
    }
    #[expect(clippy::cast_possible_truncation, reason = "bounded to -32768..=32768 above")]
    Ok(ms.round() as i64)
}

/// Canonical timing text: a named curve, `cubic-bezier(x1,y1,x2,y2)` or `steps(n,start|end)`.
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
            Ok(format!("cubic-bezier({x1},{y1},{x2},{y2})"))
        }
        [Tok::Func(name, args)] if name == "steps" => {
            let groups = split_commas(args);
            let count = number(groups.first().copied().unwrap_or_default())?;
            let position = match groups.get(1) {
                None => "end",
                Some([Tok::Ident(word)]) if word == "start" || word == "jump-start" => "start",
                Some([Tok::Ident(word)]) if word == "end" || word == "jump-end" => "end",
                Some(_) => return unsupported("this step position is not built; use start or end"),
            };
            Ok(format!("steps({count},{position})"))
        }
        _ => unsupported("timing function is not a bounded named curve, cubic-bezier or steps"),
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

/// `transition` shorthand: a comma list of `[property] [duration] [timing] [delay] [behavior]`. An
/// element has one timing, so items whose timings differ are refused instead of played wrongly.
/// `allow-discrete` comes out as a `transition-behavior` field, which lowering reports and drops.
pub(super) fn transition_shorthand(tokens: &[Tok]) -> Res<Fields> {
    if is_none(tokens) {
        return one("transition-property", LoweredValue::Keyword("none"));
    }
    let mut names = Vec::new();
    let mut discrete = false;
    let mut shared: Option<(i64, i64, String)> = None;
    for group in split_commas(tokens) {
        let (mut name, mut timing, mut times) = ("all".to_owned(), "ease".to_owned(), Vec::new());
        for token in group {
            let token = std::slice::from_ref(token);
            match token {
                [Tok::Dim(..)] => times.push(time_ms(token)?),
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
        let item =
            (times.first().copied().unwrap_or(0), times.get(1).copied().unwrap_or(0), timing);
        if shared.as_ref().is_some_and(|other| *other != item) {
            return unsupported(
                "the transitions of one element share one duration, delay and curve",
            );
        }
        shared = Some(item);
        names.push(name);
    }
    let Some((duration, delay, timing)) = shared else { return invalid("empty transition") };
    let mut fields = vec![
        ("transition-property", LoweredValue::Text(names.join(","))),
        ("transition-duration", LoweredValue::Integer(duration)),
        ("transition-delay", LoweredValue::Integer(delay)),
        ("transition-timing-function", LoweredValue::Text(timing)),
    ];
    if discrete {
        fields.push(("transition-behavior", LoweredValue::Keyword("allow-discrete")));
    }
    Ok(fields)
}
