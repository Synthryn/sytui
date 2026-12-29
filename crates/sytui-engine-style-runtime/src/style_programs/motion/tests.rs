use std::collections::BTreeMap;

use sytui_protocol::{NodeId, PropertyValue};

use super::{
    Declared, FRAME_MICROS, Keyframes, MotionEasing, MotionRepeat, MotionTiming, NodeMotion,
    ProgramMotion, Shown,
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
    assert_eq!(shown(&frames[0].1, "background"), Some(color("80007f")), "halfway");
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
        &animation("pulse|2000|linear|0|0"),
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
        &animation("ping|1000|linear|0|0"),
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
        &animation("spin|1000|linear|0|0"),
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
        &animation("bounce|1000|linear|0|0"),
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
    let timing = MotionTiming::new(1000)
        .with_easing(MotionEasing::Linear)
        .with_repeat(MotionRepeat::Infinite);
    let mut state = NodeMotion {
        declared: Declared {
            properties: Vec::new(),
            timing: MotionTiming::new(0),
            animation: Some((Keyframes::Spin, timing)),
            advance_ms: 0,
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
fn a_fade_on_cells_wakes_less_often_than_on_pixels() {
    let mut motion = ProgramMotion::default();
    motion.restyle(
        node(),
        &animation("pulse|2000|linear|0|0"),
        false,
        &mut BTreeMap::new(),
        &BTreeMap::new(),
    );
    assert_eq!(motion.wake_delay(|_| true), Some(FRAME_MICROS));
    motion.set_cell_frames(true);
    assert_eq!(motion.wake_delay(|_| true), Some(100_000));
}

#[test]
fn an_animation_delay_overrides_the_shorthand_and_a_negative_one_starts_part_way() {
    let pulse = |delay: i64| {
        let mut declared = animation("pulse|1000|linear|0|0");
        declared.push(("animation-delay", LoweredValue::Integer(delay)));
        let mut motion = ProgramMotion { now_micros: 2_000_000, ..ProgramMotion::default() };
        let mut styles = BTreeMap::new();
        motion.restyle(node(), &declared, false, &mut styles, &BTreeMap::new());
        styles.get("opacity").cloned()
    };
    assert_eq!(pulse(200), None, "nothing plays before the delay is over");
    assert_eq!(pulse(-500), Some(PropertyValue::Integer(127)), "half way through at once");
}
