//! Colours that are only known while painting: stops at a length, and a running transition.
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_css_common;

use style_css_common::{TestResult, assert_close, lower, value};
use sytui_engine::style_css::{
    Gradient, LoweredSet, LoweredValue, Rgba, stops_on_line, transition_sample,
};

fn grad(set: &LoweredSet) -> Result<&Gradient, String> {
    match value(set, "background-image")? {
        LoweredValue::Gradient(Some(gradient)) => Ok(gradient),
        other => Err(format!("not a gradient: {other:?}")),
    }
}

#[test]
fn stop_lengths_are_placed_once_the_line_is_known() -> TestResult {
    let on = |css: &str, line: f64| -> Result<Vec<f64>, String> {
        let set = lower(&[("background-image", css)]);
        let text = grad(&set)?.lengths.clone().ok_or_else(|| format!("{css} has no lengths"))?;
        let stops = stops_on_line(&text, line).ok_or_else(|| format!("unread: {text}"))?;
        Ok(stops.iter().map(|stop| stop.position).collect())
    };
    let inset = "linear-gradient(red 20px, blue calc(100% - 20px))";
    assert_eq!(on(inset, 200.0)?, [10.0, 90.0]);
    assert_eq!(on(inset, 80.0)?, [25.0, 75.0]);
    // No stop stands before the one it follows.
    assert_eq!(on("linear-gradient(red 2rem, blue 50%)", 40.0)?[0], 80.0);
    let stripes = "repeating-linear-gradient(red 0 10px, blue 10px 20px)";
    assert_eq!(on(stripes, 40.0)?, [0.0, 25.0, 25.0, 50.0, 50.0, 75.0, 75.0, 100.0]);
    // More stripes than one gradient holds are wider, and reach the end of the line.
    let long = on(stripes, 20_000.0)?;
    assert!(long.len() <= 256 && long.last() == Some(&100.0), "{long:?}");
    assert!(
        grad(&lower(&[("background-image", "linear-gradient(red 5%, blue)")]))?.lengths.is_none()
    );
    Ok(())
}

#[test]
fn a_colour_fading_in_keeps_its_hue_and_an_overshoot_stays_a_colour() {
    let clear = Rgba { r: 0, g: 0, b: 0, a: 0 };
    let orange = Rgba { r: 240, g: 120, b: 20, a: 255 };
    for (from, to) in [(clear, orange), (orange, clear)] {
        assert_close(transition_sample(from, to, 0.5), [240, 120, 20, 128], 1);
    }
    let (black, grey) = (Rgba { a: 255, ..clear }, Rgba { r: 99, g: 99, b: 99, a: 255 });
    assert!(transition_sample(black, grey, 1.1).r > 99, "follows the curve past its end");
    assert_close(transition_sample(grey, black, 1.1), [0, 0, 0, 255], 1);
}

#[test]
fn a_repeating_pattern_of_many_stops_is_drawn_on_any_line() -> TestResult {
    let stops: Vec<_> = (0..90)
        .map(|at| format!("{} {}px", if at % 2 == 0 { "red" } else { "blue" }, at * 2))
        .collect();
    let set =
        lower(&[("background-image", &format!("repeating-linear-gradient({})", stops.join(",")))]);
    let lengths = grad(&set)?.lengths.clone().ok_or("no lengths")?;
    for line in [10.0, 178.0, 400.0, 20_000.0] {
        let stops = stops_on_line(&lengths, line).ok_or_else(|| format!("none on {line}"))?;
        assert_eq!(stops.last().map(|stop| stop.position), Some(100.0), "{line}");
    }
    Ok(())
}
