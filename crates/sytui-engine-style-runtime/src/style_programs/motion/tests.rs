use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::{
    Curve, Declared, FRAME_MICROS, Keyframes, MotionRepeat, NodeMotion, ProgramMotion, Shown, Timed,
};
use crate::style_css::LoweredValue;

type Declarations = Vec<(&'static str, LoweredValue)>;

fn node() -> NodeId {
    NodeId::new(1).expect("node")
}

fn color(hex: &str) -> PropertyValue {
    PropertyValue::Text(
        sytui_protocol::BoundedText::try_from_str(&format!("truecolor:{hex}"), 64).expect("text"),
    )
}

fn transition(properties: &str, ms: i64, timing: &str) -> Declarations {
    vec![
        ("transition-property", LoweredValue::Text(properties.to_owned())),
        ("transition-duration", LoweredValue::Integer(ms)),
        ("transition-timing-function", LoweredValue::Text(timing.to_owned())),
    ]
}

fn animation(text: &str) -> Declarations {
    vec![("animation", LoweredValue::Text(text.to_owned()))]
}

fn styled(key: &str, value: PropertyValue) -> BTreeMap<String, PropertyValue> {
    BTreeMap::from([(key.to_owned(), value)])
}

fn shown(frame: &Shown, key: &str) -> Option<PropertyValue> {
    frame.styles.iter().find(|(name, _)| *name == key).and_then(|(_, value)| value.clone())
}

#[test]
fn a_colour_change_interpolates_on_the_injected_clock_and_then_goes_idle() {
    let mut motion = ProgramMotion::default();
    let declared = transition("color,background-color", 200, "linear");
    let mut styles = styled("background", color("ff0000"));
    motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
    assert_eq!(motion.wake_delay(|_| true), None, "the first style never transitions");

    motion.now_micros = 1_000_000;
    let shown_before = styles.clone();
    let mut styles = styled("background", color("0000ff"));
    motion.restyle(node(), &declared, false, &mut styles, &shown_before);
    assert_eq!(styles.get("background"), Some(&color("ff0000")), "progress 0 is the old value");
    assert_eq!(motion.wake_delay(|_| true), Some(16_000));

    motion.now_micros = 1_100_000;
    let frames = motion.frames();
    assert_eq!(shown(&frames[0].1, "background"), Some(color("8c53a2")), "halfway in Oklab");
    assert_eq!(motion.wake_delay(|_| true), Some(16_000));

    motion.now_micros = 1_200_000;
    let frames = motion.frames();
    assert_eq!(shown(&frames[0].1, "background"), Some(color("0000ff")), "settled");
    assert_eq!(motion.wake_delay(|_| true), None, "a settled transition schedules nothing");
    assert!(motion.frames().is_empty());
}

#[test]
fn opacity_fades_from_the_initial_value_and_reduced_motion_applies_at_once() {
    let mut motion = ProgramMotion::default();
    let declared = transition("opacity", 100, "linear");
    let mut styles = BTreeMap::new();
    motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
    let mut styles = styled("opacity", PropertyValue::Integer(0));
    motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
    assert_eq!(styles.get("opacity"), Some(&PropertyValue::Integer(255)), "starts opaque");
    motion.now_micros = 50_000;
    let frames = motion.frames();
    assert_eq!(shown(&frames[0].1, "opacity"), Some(PropertyValue::Integer(128)));

    let mut reduced = ProgramMotion::default();
    let mut styles = BTreeMap::new();
    reduced.restyle(node(), &declared, true, &mut styles, &BTreeMap::new());
    let mut styles = styled("opacity", PropertyValue::Integer(0));
    reduced.restyle(node(), &declared, true, &mut styles, &BTreeMap::new());
    assert_eq!(styles.get("opacity"), Some(&PropertyValue::Integer(0)));
    assert_eq!(reduced.wake_delay(|_| true), None);
}

#[test]
fn pulse_dims_opacity_to_half_mid_iteration_and_ping_fades_out() {
    let mut pulse = ProgramMotion::default();
    pulse.restyle(
        node(),
        &animation("pulse|2000|linear|0"),
        false,
        &mut BTreeMap::new(),
        &BTreeMap::new(),
    );
    pulse.now_micros = 1_000_000;
    let frames = pulse.frames();
    assert_eq!(shown(&frames[0].1, "opacity"), Some(PropertyValue::Integer(127)));
    assert_eq!(
        pulse.wake_delay(|_| true),
        Some(16_000),
        "an infinite animation keeps the clock running"
    );
    pulse.now_micros = 2_000_000;
    let frames = pulse.frames();
    assert_eq!(shown(&frames[0].1, "opacity"), Some(PropertyValue::Integer(255)), "wraps");

    let mut ping = ProgramMotion::default();
    ping.restyle(
        node(),
        &animation("ping|1000|linear|0"),
        false,
        &mut BTreeMap::new(),
        &BTreeMap::new(),
    );
    ping.now_micros = 750_000;
    let frames = ping.frames();
    assert_eq!(shown(&frames[0].1, "opacity"), Some(PropertyValue::Integer(0)));
}

#[test]
fn spin_rotates_a_single_glyph_and_restores_it_when_the_animation_ends() {
    let mut motion = ProgramMotion::default();
    motion.restyle(
        node(),
        &animation("spin|1000|linear|0"),
        false,
        &mut BTreeMap::new(),
        &BTreeMap::new(),
    );
    let frames = motion.frames();
    assert_eq!(frames[0].1.glyph, Some('◜'));
    assert_eq!(motion.glyph_text(node(), Some("x"), frames[0].1.glyph), Some("◜".to_owned()));
    motion.now_micros = 300_000;
    let frames = motion.frames();
    assert_eq!(frames[0].1.glyph, Some('◝'));
    assert_eq!(motion.glyph_text(node(), Some("◜"), frames[0].1.glyph), Some("◝".to_owned()));

    motion.restyle(node(), &Vec::new(), false, &mut BTreeMap::new(), &BTreeMap::new());
    let frames = motion.frames();
    assert_eq!(frames[0].1.glyph, None);
    assert_eq!(motion.glyph_text(node(), Some("◝"), None), Some("x".to_owned()));
    assert!(motion.frames().is_empty());
    assert_eq!(motion.wake_delay(|_| true), None);
}

#[test]
fn bounce_hops_one_row_for_the_first_and_last_quarter() {
    let mut motion = ProgramMotion::default();
    motion.restyle(
        node(),
        &animation("bounce|1000|linear|0"),
        false,
        &mut BTreeMap::new(),
        &BTreeMap::new(),
    );
    let frames = motion.frames();
    assert!(shown(&frames[0].1, "top").is_some());
    motion.now_micros = 500_000;
    let frames = motion.frames();
    assert_eq!(shown(&frames[0].1, "top"), None, "on the ground at 50%");
}

#[test]
fn a_linear_spin_wakes_only_at_each_quarter_turn() {
    let mut timing = Timed::new(1000, Curve::LINEAR);
    timing.timing = timing.timing.with_repeat(MotionRepeat::Infinite);
    let mut state = NodeMotion {
        declared: Declared {
            transitions: Vec::new(),
            animation: Some((Keyframes::Spin, timing.clone())),
        },
        authored: BTreeMap::new(),
        tracks: BTreeMap::new(),
        animation_start: Some(1_000_000),
        glyph: None,
        overlaid: false,
    };
    assert_eq!(state.animation_wake(1_100_000, FRAME_MICROS), 151_000);
    state.declared.animation = Some((Keyframes::Pulse, timing));
    assert_eq!(state.animation_wake(1_100_000, FRAME_MICROS), FRAME_MICROS);
    assert_eq!(state.animation_wake(1_100_000, 50_000), 50_000);
}

#[test]
fn a_slow_route_paces_a_playing_transition_at_its_own_interval() {
    let mut motion = ProgramMotion::default();
    motion.set_frame_micros(50_000);
    let declared = transition("color,background-color", 200, "linear");
    let mut styles = styled("background", color("ff0000"));
    motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
    motion.now_micros = 1_000_000;
    let shown_before = styles.clone();
    let mut styles = styled("background", color("0000ff"));
    motion.restyle(node(), &declared, false, &mut styles, &shown_before);
    assert_eq!(motion.wake_delay(|_| true), Some(50_000));
}

#[test]
fn a_playing_transition_on_a_node_nobody_sees_schedules_no_wake() {
    let mut motion = ProgramMotion::default();
    let declared = transition("color,background-color", 200, "linear");
    let mut styles = styled("background", color("ff0000"));
    motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
    motion.now_micros = 1_000_000;
    let shown_before = styles.clone();
    let mut styles = styled("background", color("0000ff"));
    motion.restyle(node(), &declared, false, &mut styles, &shown_before);
    assert_eq!(motion.wake_delay(|_| false), None);
    assert_eq!(motion.wake_delay(|_| true), Some(FRAME_MICROS));
}

#[test]
fn a_transition_turned_back_half_way_takes_half_the_time() {
    let mut motion = ProgramMotion::default();
    let declared = transition("opacity", 100, "linear");
    let restyle = |motion: &mut ProgramMotion, alpha: i64, painted: i64| {
        let painted = styled("opacity", PropertyValue::Integer(painted));
        let mut styles = styled("opacity", PropertyValue::Integer(alpha));
        motion.restyle(node(), &declared, false, &mut styles, &painted);
    };
    restyle(&mut motion, 255, 255);
    restyle(&mut motion, 0, 255);
    motion.now_micros = 50_000;
    restyle(&mut motion, 255, 128);
    motion.now_micros = 99_000;
    assert!(motion.wake_delay(|_| true).is_some());
    motion.now_micros = 101_000;
    let frames = motion.frames();
    assert_eq!(shown(&frames[0].1, "opacity"), Some(PropertyValue::Integer(255)));
}

#[test]
fn a_transition_turned_twice_takes_the_part_it_still_has_to_cover() {
    let mut motion = ProgramMotion::default();
    let declared = transition("opacity", 1000, "linear");
    let restyle = |motion: &mut ProgramMotion, alpha: i64, painted: i64| {
        let painted = styled("opacity", PropertyValue::Integer(painted));
        let mut styles = styled("opacity", PropertyValue::Integer(alpha));
        motion.restyle(node(), &declared, false, &mut styles, &painted);
    };
    restyle(&mut motion, 0, 0);
    // On for 300 ms, off for 100 ms and on again: 0.2 of the way is done, 0.8 is left.
    restyle(&mut motion, 255, 0);
    motion.now_micros = 300_000;
    restyle(&mut motion, 0, 77);
    motion.now_micros = 400_000;
    restyle(&mut motion, 255, 51);
    let halfway = at(&mut motion, 800_000, "opacity");
    assert_eq!(halfway, Some(PropertyValue::Integer(153)));
    assert_ne!(at(&mut motion, 1_190_000, "opacity"), Some(PropertyValue::Integer(255)));
    assert_eq!(at(&mut motion, 1_202_000, "opacity"), Some(PropertyValue::Integer(255)));
}

#[test]
fn a_fade_on_cells_wakes_less_often_than_on_pixels() {
    let mut motion = ProgramMotion::default();
    motion.restyle(
        node(),
        &animation("pulse|2000|linear|0"),
        false,
        &mut BTreeMap::new(),
        &BTreeMap::new(),
    );
    assert_eq!(motion.wake_delay(|_| true), Some(FRAME_MICROS));
    motion.set_cell_frames(true);
    assert_eq!(motion.wake_delay(|_| true), Some(100_000));
}

#[test]
fn a_delayed_animation_waits_and_a_negative_delay_starts_part_way() {
    let pulse = |delay: i64| {
        let mut declared = animation("pulse|1000|linear|0");
        declared.push(("animation-delay", LoweredValue::Integer(delay)));
        // A session younger than the delay it asks to skip.
        let mut motion = ProgramMotion::default();
        let mut styles = BTreeMap::new();
        motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
        styles.get("opacity").cloned()
    };
    assert_eq!(pulse(200), None, "nothing plays before the delay is over");
    assert_eq!(pulse(-500), Some(PropertyValue::Integer(127)), "half way through at once");
}

/// A node with `opacity` or `translate` going from its initial value to the given one at time 0.
fn started(declared: &Declarations, key: &str, to: PropertyValue) -> ProgramMotion {
    let mut motion = ProgramMotion::default();
    motion.restyle(node(), declared, false, &mut BTreeMap::new(), &BTreeMap::new());
    motion.restyle(node(), declared, false, &mut styled(key, to), &BTreeMap::new());
    motion
}

fn at(motion: &mut ProgramMotion, micros: u64, key: &str) -> Option<PropertyValue> {
    motion.now_micros = micros;
    shown(&motion.frames()[0].1, key)
}

fn text_value(value: &str) -> PropertyValue {
    PropertyValue::Text(sytui_protocol::BoundedText::try_from_str(value, 64).expect("text"))
}

#[test]
fn a_negative_delay_starts_a_transition_part_way() {
    let fade = |delay: i64| {
        let mut declared = transition("opacity", 100, "linear");
        declared.push(("transition-delay", LoweredValue::Integer(delay)));
        started(&declared, "opacity", PropertyValue::Integer(0))
    };
    let alpha = |value| Some(PropertyValue::Integer(value));
    let mut motion = fade(-50);
    motion.frame_drawn(0);
    assert_eq!(at(&mut motion, 0, "opacity"), alpha(128), "half way at once");
    assert_eq!(at(&mut motion, 25_000, "opacity"), alpha(64));
    assert_eq!(at(&mut motion, 50_000, "opacity"), alpha(0), "over after the other half");
    assert!(!motion.transitioning(node()));
    assert!(!fade(-100).transitioning(node()), "nothing is left to play");
}

#[test]
fn a_turned_transition_shortens_its_negative_delay_too() {
    let mut declared = transition("opacity", 1000, "linear");
    declared.push(("transition-delay", LoweredValue::Integer(-200)));
    let mut motion = started(&declared, "opacity", PropertyValue::Integer(0));
    // 300 ms and the skipped 200 ms are half the way, so the way back takes 500 ms, less 100 ms.
    motion.now_micros = 300_000;
    let mut styles = BTreeMap::new();
    let painted = styled("opacity", PropertyValue::Integer(127));
    motion.restyle(node(), &declared, false, &mut styles, &painted);
    assert_ne!(at(&mut motion, 690_000, "opacity"), None, "still on its way");
    assert!(motion.transitioning(node()));
    at(&mut motion, 702_000, "opacity");
    assert!(!motion.transitioning(node()));
}

#[test]
fn a_transition_clock_starts_at_the_first_frame_drawn_with_it() {
    let declared = transition("opacity", 100, "linear");
    let mut motion = started(&declared, "opacity", PropertyValue::Integer(0));
    motion.frame_drawn(80_000);
    assert!(motion.transitioning(node()));
    assert_eq!(at(&mut motion, 130_000, "opacity"), Some(PropertyValue::Integer(128)));
    motion.frame_drawn(150_000);
    assert_eq!(at(&mut motion, 180_000, "opacity"), Some(PropertyValue::Integer(0)), "ran once");
    assert!(!motion.transitioning(node()), "over");
}

#[test]
fn each_property_transitions_with_its_own_duration_delay_and_curve() {
    let declared = vec![
        ("transition-property", LoweredValue::Text("opacity,background-color".to_owned())),
        ("transition-duration", LoweredValue::Text("100,400".to_owned())),
        ("transition-timing-function", LoweredValue::Text("linear".to_owned())),
    ];
    let mut motion = ProgramMotion::default();
    let mut styles = styled("background", color("000000"));
    motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
    let before = styles.clone();
    let mut styles = styled("background", color("ffffff"));
    styles.insert("opacity".to_owned(), PropertyValue::Integer(0));
    motion.restyle(node(), &declared, false, &mut styles, &before);
    motion.now_micros = 100_000;
    let frames = motion.frames();
    assert_eq!(shown(&frames[0].1, "opacity"), Some(PropertyValue::Integer(0)));
    assert_eq!(shown(&frames[0].1, "background"), Some(color("222222")));
}

#[test]
fn linear_points_and_jump_steps_shape_the_progress() {
    let fade = |timing: &str, micros: u64| {
        let declared = transition("opacity", 100, timing);
        let mut motion = started(&declared, "opacity", PropertyValue::Integer(0));
        at(&mut motion, micros, "opacity")
    };
    let alpha = |value| Some(PropertyValue::Integer(value));
    assert_eq!(fade("linear(0 0,1 0.25,1 1)", 50_000), alpha(0));
    assert_eq!(fade("linear(0 0,0.5 0.5,0.5 1)", 75_000), alpha(128));
    assert_eq!(fade("steps(3,none)", 10_000), alpha(255), "holds the start");
    assert_eq!(fade("steps(3,none)", 80_000), alpha(0), "reaches the end early");
    assert_eq!(fade("steps(2,both)", 10_000), alpha(171), "leaves the start at once");
}

#[test]
fn an_overshooting_curve_takes_a_translation_past_its_end_but_not_a_colour() {
    let declared = transition("translate", 100, "cubic-bezier(0.5,2,0.5,1)");
    let mut motion = started(&declared, "translate", text_value("10 0 0 0 0 0"));
    let Some(PropertyValue::Text(value)) = at(&mut motion, 60_000, "translate") else {
        panic!("a translation")
    };
    let x: f64 = value.as_str().split(' ').next().and_then(|x| x.parse().ok()).expect("x");
    assert!(x > 10.0, "{x}");
}

#[test]
fn a_scale_has_no_track_on_cells() {
    let declared = transition("scale", 100, "linear");
    let mut motion = ProgramMotion::default();
    motion.set_cell_frames(true);
    motion.restyle(node(), &declared, false, &mut BTreeMap::new(), &BTreeMap::new());
    let mut styles = styled("scale", text_value("2 2"));
    motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
    assert_eq!(styles.get("scale"), Some(&text_value("2 2")));
    assert_eq!(motion.wake_delay(|_| true), None);
}

#[test]
fn a_box_moving_in_from_out_of_sight_keeps_the_clock_running() {
    for (key, from) in [("translate", "10 0 0 0 0 0"), ("scale", "3 3")] {
        let motion = started(&transition(key, 100, "linear"), key, text_value(from));
        assert_eq!(motion.wake_delay(|_| false), Some(FRAME_MICROS), "{key}");
    }
}

#[test]
fn a_node_that_had_nothing_to_play_transitions_from_what_it_showed() {
    let mut motion = ProgramMotion::default();
    let before = styled("translate", text_value("0 0 0 0 0 0"));
    motion.restyle(node(), &[], false, &mut before.clone(), &BTreeMap::new());
    let mut styles = styled("translate", text_value("10 0 0 0 0 0"));
    motion.restyle(node(), &transition("translate", 100, "linear"), false, &mut styles, &before);
    assert_eq!(styles.get("translate"), before.get("translate"));
    assert!(motion.transitioning(node()));
}
