//! Cell-route motion owned by the style evaluator: colour, opacity, translate and scale
//! transitions, and Tailwind's four default keyframe animations with their cell fallbacks.
//!
//! Time is injected ([`ProgramMotion::now_micros`]); nothing here reads a clock. A node costs
//! state only while it declares a transition or animation, and [`ProgramMotion::wake_delay`] is
//! `None` whenever nothing plays, so an idle session schedules no work.
use std::collections::BTreeMap;
use sytui_engine_core::SaturatingFrom;

use sytui_protocol::{BoundedText, NodeId, PropertyValue};

use crate::style_css::{LoweredValue, Rgba};
use crate::{
    MOTION_PROGRESS_MAX, MotionEasing, MotionRepeat, MotionTimelinePhase, MotionTiming,
    sample_motion_timing,
};

/// Target cadence of animated frames (the native frame clock), in microseconds.
const FRAME_MICROS: u64 = 16_000;
/// Retained keys a transition interpolates, with the CSS property that names each.
const TRANSITIONED: [(&str, &str); 5] = [
    ("color", "foreground"),
    ("background-color", "background"),
    ("opacity", "opacity"),
    ("translate", "translate"),
    ("scale", "scale"),
];
/// Retained keys the evaluator remembers to restore after an animation.
const REMEMBERED: [&str; 7] =
    ["foreground", "background", "opacity", "top", "position", "translate", "scale"];
/// Numbers of a retained `translate` (`px percent ch` per axis) and `scale` (`x y`).
const TRANSLATE_NUMBERS: usize = 6;
const SCALE_NUMBERS: usize = 2;
const SPIN_GLYPHS: [char; 4] = ['◜', '◝', '◞', '◟'];
/// One cell row in logical pixels: the bounce hop.
const BOUNCE_HOP: &str = "sum(-16,0,0,0,0,0)";

#[derive(Clone, Copy, Debug, PartialEq)]
enum Keyframes {
    Spin,
    Ping,
    Pulse,
    Bounce,
}

impl Keyframes {
    fn named(name: &str) -> Option<Self> {
        Some(match name {
            "spin" => Self::Spin,
            "ping" => Self::Ping,
            "pulse" => Self::Pulse,
            "bounce" => Self::Bounce,
            _ => return None,
        })
    }
}

/// Whether an `animation` declaration (`name|duration|...`) names a keyframe set that plays.
pub(super) fn plays_from_a_class(animation: &str) -> bool {
    animation.split('|').next().and_then(Keyframes::named).is_some()
}

#[derive(Clone, Debug, PartialEq)]
struct Declared {
    /// CSS names; `all` matches every transitioned property.
    properties: Vec<String>,
    timing: MotionTiming,
    animation: Option<(Keyframes, MotionTiming)>,
}

#[derive(Clone, Debug, PartialEq)]
enum Value {
    Color(Rgba),
    Alpha(u8),
    /// The numbers of a retained `translate` or `scale`, interpolated one by one.
    Numbers(Vec<f64>),
}

#[derive(Clone, Debug)]
struct Track {
    from: Value,
    to: Value,
    start: u64,
    timing: MotionTiming,
}

#[derive(Clone, Debug)]
struct NodeMotion {
    declared: Declared,
    authored: BTreeMap<&'static str, PropertyValue>,
    tracks: BTreeMap<&'static str, Track>,
    animation_start: Option<u64>,
    /// `(original, written)` text of a spinning glyph.
    glyph: Option<(String, String)>,
    /// The last frame replaced a style with a keyframe value that must be restored.
    overlaid: bool,
}

/// Motion state of every node that declares a transition or animation.
#[derive(Clone, Debug)]
pub struct ProgramMotion {
    /// Evaluation time of the batch being applied, from the native frame clock.
    pub now_micros: u64,
    /// Delay between the frames of a playing transition or animation.
    frame_micros: u64,
    nodes: BTreeMap<NodeId, NodeMotion>,
}

impl Default for ProgramMotion {
    fn default() -> Self {
        Self { now_micros: 0, frame_micros: FRAME_MICROS, nodes: BTreeMap::new() }
    }
}

/// What an animated node shows right now: a replacement per remembered key (`None` removes it)
/// and the spin glyph.
#[derive(Debug)]
pub struct Shown {
    pub styles: Vec<(&'static str, Option<PropertyValue>)>,
    pub glyph: Option<char>,
}

fn easing(text: &str) -> Option<MotionEasing> {
    if let Some(args) = text.strip_prefix("cubic-bezier(").and_then(|rest| rest.strip_suffix(')')) {
        let points: Vec<f64> = args.split(',').filter_map(|part| part.parse().ok()).collect();
        let [x1, y1, x2, y2] = points.as_slice() else { return None };
        #[expect(clippy::cast_possible_truncation, reason = "bounded by the contract below")]
        let basis = |value: &f64| (value.clamp(-1.0, 2.0) * 10_000.0).round() as i16;
        return MotionEasing::cubic_bezier(basis(x1), basis(y1), basis(x2), basis(y2)).ok();
    }
    if let Some(args) = text.strip_prefix("steps(").and_then(|rest| rest.strip_suffix(')')) {
        let (count, position) = args.split_once(',')?;
        let count: f64 = count.parse().ok()?;
        return MotionEasing::steps(
            u16::saturating_from(count.clamp(1.0, 4096.0)),
            position == "start",
        )
        .ok();
    }
    text.parse().ok()
}

fn millis(value: &LoweredValue) -> u32 {
    match value {
        #[expect(clippy::cast_sign_loss, reason = "lowered 0..=32768")]
        LoweredValue::Integer(ms) => (*ms).clamp(0, 32_768) as u32,
        _ => 0,
    }
}

impl Declared {
    fn parse(declarations: &[(&'static str, LoweredValue)], reduced: bool) -> Self {
        let mut declared =
            Self { properties: Vec::new(), timing: MotionTiming::new(0), animation: None };
        for (key, value) in declarations {
            match (*key, value) {
                ("transition-property", LoweredValue::Text(names)) => {
                    declared.properties = names.split(',').map(str::to_owned).collect();
                }
                ("transition-duration", value) => {
                    declared.timing = declared.timing.with_duration(millis(value));
                }
                ("transition-delay", value) => {
                    declared.timing = declared.timing.with_delay(millis(value));
                }
                ("transition-timing-function", LoweredValue::Text(text)) => {
                    if let Some(curve) = easing(text) {
                        declared.timing = declared.timing.with_easing(curve);
                    }
                }
                ("animation", LoweredValue::Text(text)) => {
                    declared.animation = Self::animation(text);
                }
                _ => {}
            }
        }
        if reduced {
            // Reduced motion: values change at once and keyframes never play.
            declared.properties.clear();
            declared.animation = None;
        }
        declared
    }

    /// Whether nothing is declared that could ever play.
    fn inert(&self) -> bool {
        self.animation.is_none()
            && (self.properties.is_empty()
                || self.timing.duration_ms() + self.timing.delay_ms() == 0)
    }

    fn animation(text: &str) -> Option<(Keyframes, MotionTiming)> {
        let mut parts = text.split('|');
        let kind = Keyframes::named(parts.next()?)?;
        let duration = parts.next()?.parse().ok()?;
        let curve = easing(parts.next()?)?;
        let iterations: u32 = parts.next()?.parse().ok()?;
        let delay = parts.next()?.parse().ok()?;
        let repeat =
            if iterations == 0 { MotionRepeat::Infinite } else { MotionRepeat::Count(iterations) };
        let timing =
            MotionTiming::new(duration).with_delay(delay).with_easing(curve).with_repeat(repeat);
        Some((kind, timing))
    }

    fn transitions(&self, key: &str) -> bool {
        TRANSITIONED.iter().any(|(css, retained)| {
            *retained == key && self.properties.iter().any(|name| name == css || name == "all")
        })
    }
}

fn parse_color(text: &str) -> Option<Rgba> {
    if text == "transparent" {
        return Some(Rgba { r: 0, g: 0, b: 0, a: 0 });
    }
    let hex = text.strip_prefix("truecolor:")?;
    let byte = |at: usize| u8::from_str_radix(hex.get(at..at + 2)?, 16).ok();
    let alpha = if hex.len() == 8 { byte(6)? } else { u8::MAX };
    Some(Rgba { r: byte(0)?, g: byte(2)?, b: byte(4)?, a: alpha })
}

fn color_text(color: Rgba) -> String {
    match color.a {
        0 => "transparent".to_owned(),
        u8::MAX => format!("truecolor:{:02x}{:02x}{:02x}", color.r, color.g, color.b),
        alpha => format!("truecolor:{:02x}{:02x}{:02x}{alpha:02x}", color.r, color.g, color.b),
    }
}

/// A retained value as a track endpoint; an absent value is the property's initial value.
fn endpoint(key: &str, value: Option<&PropertyValue>) -> Option<Value> {
    match (key, value) {
        ("opacity", None) => Some(Value::Alpha(u8::MAX)),
        ("opacity", Some(PropertyValue::Integer(alpha))) => {
            u8::try_from(*alpha).ok().map(Value::Alpha)
        }
        ("background", None) => Some(Value::Color(Rgba { r: 0, g: 0, b: 0, a: 0 })),
        ("background" | "foreground", Some(PropertyValue::Text(text))) => {
            parse_color(text.as_str()).map(Value::Color)
        }
        ("translate", None) => Some(Value::Numbers(vec![0.0; TRANSLATE_NUMBERS])),
        ("scale", None) => Some(Value::Numbers(vec![1.0; SCALE_NUMBERS])),
        ("translate" | "scale", Some(PropertyValue::Text(text))) => {
            let numbers: Vec<f64> =
                text.as_str().split(' ').filter_map(|part| part.parse().ok()).collect();
            let expected = if key == "scale" { SCALE_NUMBERS } else { TRANSLATE_NUMBERS };
            (numbers.len() == expected).then_some(Value::Numbers(numbers))
        }
        _ => None,
    }
}

fn mix(from: u8, to: u8, progress: u32) -> u8 {
    let (from, to) = (i64::from(from), i64::from(to));
    let value = from + (to - from) * i64::from(progress) / i64::from(MOTION_PROGRESS_MAX);
    u8::try_from(value.clamp(0, 255)).unwrap_or(u8::MAX)
}

impl Track {
    /// The value now and whether the track is finished.
    fn sample(&self, now: u64) -> (Value, bool) {
        let elapsed_ms = now.saturating_sub(self.start) / 1_000;
        let Ok(sample) = sample_motion_timing(self.timing, elapsed_ms, false) else {
            return (self.to.clone(), true);
        };
        if sample.phase() == MotionTimelinePhase::BeforeDelay {
            return (self.from.clone(), false);
        }
        let progress = u32::from(sample.eased_progress());
        let value = match (&self.from, &self.to) {
            (Value::Alpha(from), Value::Alpha(to)) => Value::Alpha(mix(*from, *to, progress)),
            (Value::Color(from), Value::Color(to)) => {
                // A transparent end keeps the other end's hue, so fades never pass through black.
                let seed = |own: Rgba, other: Rgba| if own.a == 0 { other } else { own };
                let (a, b) = (seed(*from, *to), seed(*to, *from));
                Value::Color(Rgba {
                    r: mix(a.r, b.r, progress),
                    g: mix(a.g, b.g, progress),
                    b: mix(a.b, b.b, progress),
                    a: mix(from.a, to.a, progress),
                })
            }
            (Value::Numbers(from), Value::Numbers(to)) => Value::Numbers(
                from.iter()
                    .zip(to)
                    .map(|(from, to)| {
                        from + (to - from) * f64::from(progress) / f64::from(MOTION_PROGRESS_MAX)
                    })
                    .collect(),
            ),
            _ => self.to.clone(),
        };
        (value, sample.is_terminal())
    }
}

fn retained(value: &Value) -> Option<PropertyValue> {
    match value {
        Value::Alpha(alpha) => Some(PropertyValue::Integer(i64::from(*alpha))),
        Value::Color(color) => {
            BoundedText::try_from_str(&color_text(*color), 64).ok().map(PropertyValue::Text)
        }
        Value::Numbers(numbers) => {
            // Four decimals keep the retained text stable and well inside the bound.
            let parts: Vec<String> = numbers
                .iter()
                .map(|number| ((number * 10_000.0).round() / 10_000.0).to_string())
                .collect();
            text(&parts.join(" "))
        }
    }
}

impl NodeMotion {
    /// Fraction in basis points of the keyframe timeline, or `None` before it starts or after
    /// it ends without fill.
    fn animation_progress(&self, now: u64) -> Option<(Keyframes, u32)> {
        let (kind, timing) = self.declared.animation?;
        let start = self.animation_start?;
        let sample = sample_motion_timing(timing, now.saturating_sub(start) / 1_000, false).ok()?;
        if sample.phase() == MotionTimelinePhase::BeforeDelay || sample.is_terminal() {
            return None;
        }
        // The keyframe curves below are authored over the iteration, so ease it linearly here
        // and apply the declared curve to the iteration position the sampler reports.
        Some((kind, u32::from(sample.eased_progress())))
    }

    /// Whether keyframes still play at `now` (a delay counts: the first frame is coming).
    fn animation_live(&self, now: u64) -> bool {
        let (Some((_, timing)), Some(start)) = (self.declared.animation, self.animation_start)
        else {
            return false;
        };
        sample_motion_timing(timing, now.saturating_sub(start) / 1_000, false)
            .is_ok_and(|sample| !sample.is_terminal())
    }

    /// Delay to the next visible change of a live keyframe animation. A linear spin shows one of
    /// four glyphs, so it only needs a frame at each quarter turn; anything else runs per frame.
    fn animation_wake(&self, now: u64, frame_micros: u64) -> u64 {
        let (Some((Keyframes::Spin, timing)), Some(start)) =
            (self.declared.animation, self.animation_start)
        else {
            return frame_micros;
        };
        let quarter = u64::from(timing.duration_ms()) * 250;
        let elapsed = now.saturating_sub(start);
        let delay = u64::from(timing.delay_ms()) * 1_000;
        if timing.easing() != MotionEasing::Linear || quarter == 0 || elapsed < delay {
            return frame_micros;
        }
        // The millisecond margin keeps the wake past the boundary after the sampler truncates.
        quarter - (elapsed - delay) % quarter + 1_000
    }

    fn shown(&self, now: u64) -> Shown {
        let mut styles = Vec::new();
        for key in REMEMBERED {
            let authored = self.authored.get(key).cloned();
            let value = match self.tracks.get(key) {
                Some(track) => {
                    let (value, finished) = track.sample(now);
                    if finished { authored } else { retained(&value) }
                }
                None => authored,
            };
            styles.push((key, value));
        }
        let mut glyph = None;
        if let Some((kind, progress)) = self.animation_progress(now) {
            let max = u32::from(MOTION_PROGRESS_MAX);
            match kind {
                Keyframes::Spin => {
                    let at = usize::try_from(progress * 4 / max).unwrap_or(0).min(3);
                    glyph = Some(SPIN_GLYPHS[at]);
                }
                Keyframes::Pulse => {
                    // 0% and 100% opaque, 50% at 0.5.
                    let half = max / 2;
                    let distance = progress.abs_diff(half);
                    scale_opacity(&mut styles, max / 2 + distance, max);
                }
                Keyframes::Ping => {
                    // Opaque until the 75% mark fades to nothing, then stays clear.
                    let factor = max.saturating_sub(progress * 4 / 3).min(max);
                    scale_opacity(&mut styles, factor, max);
                }
                Keyframes::Bounce => {
                    if progress < max / 4 || progress >= max * 3 / 4 {
                        set(&mut styles, "position", text("relative"));
                        set(&mut styles, "top", text(BOUNCE_HOP));
                    }
                }
            }
        }
        Shown { styles, glyph }
    }
}

fn text(value: &str) -> Option<PropertyValue> {
    BoundedText::try_from_str(value, 64).ok().map(PropertyValue::Text)
}

fn set(
    styles: &mut [(&'static str, Option<PropertyValue>)],
    key: &str,
    value: Option<PropertyValue>,
) {
    if let Some(slot) = styles.iter_mut().find(|(name, _)| *name == key) {
        slot.1 = value;
    }
}

fn scale_opacity(
    styles: &mut [(&'static str, Option<PropertyValue>)],
    numerator: u32,
    denominator: u32,
) {
    let base = match styles.iter().find(|(name, _)| *name == "opacity") {
        Some((_, Some(PropertyValue::Integer(alpha)))) => u32::try_from(*alpha).unwrap_or(255),
        _ => 255,
    };
    let scaled = base * numerator / denominator.max(1);
    set(styles, "opacity", Some(PropertyValue::Integer(i64::from(scaled.min(255)))));
}

impl ProgramMotion {
    /// Re-evaluate a node whose retained styles were just recomputed. `styles` holds the
    /// authored values and receives what the node shows now; `shown` is what it showed before.
    pub fn restyle(
        &mut self,
        node: NodeId,
        declarations: &[(&'static str, LoweredValue)],
        reduced: bool,
        styles: &mut BTreeMap<String, PropertyValue>,
        shown: &BTreeMap<String, PropertyValue>,
    ) {
        let now = self.now_micros;
        let declared = Declared::parse(declarations, reduced);
        let restoring =
            self.nodes.get(&node).is_some_and(|motion| motion.glyph.is_some() || motion.overlaid);
        if declared.inert() && !restoring {
            self.nodes.remove(&node);
            return;
        }
        let first = !self.nodes.contains_key(&node);
        let slot = self.nodes.entry(node).or_insert_with(|| NodeMotion {
            declared: declared.clone(),
            authored: BTreeMap::new(),
            tracks: BTreeMap::new(),
            animation_start: None,
            glyph: None,
            overlaid: false,
        });
        let animated_before =
            slot.declared.animation == declared.animation && slot.animation_start.is_some();
        slot.declared = declared;
        for key in REMEMBERED {
            let target = styles.get(key).cloned();
            let before = slot.authored.get(key).cloned();
            if target != before && !first && slot.declared.transitions(key) {
                let from = endpoint(key, shown.get(key));
                let to = endpoint(key, target.as_ref());
                if let (Some(from), Some(to)) = (from, to) {
                    if from == to {
                        slot.tracks.remove(key);
                    } else {
                        slot.tracks.insert(
                            key,
                            Track { from, to, start: now, timing: slot.declared.timing },
                        );
                    }
                }
            } else if !slot.declared.transitions(key) {
                slot.tracks.remove(key);
            }
            match target {
                Some(value) => slot.authored.insert(key, value),
                None => slot.authored.remove(key),
            };
        }
        slot.animation_start = match (slot.declared.animation, animated_before) {
            (Some(_), true) => slot.animation_start,
            (Some(_), false) => Some(now),
            (None, _) => None,
        };
        let current = slot.shown(now);
        for (key, value) in current.styles {
            match value {
                Some(value) => styles.insert(key.to_owned(), value),
                None => styles.remove(key),
            };
        }
    }

    /// Whether no node declares motion.
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }

    /// Pace the frames of playing transitions and animations at `micros` instead of the native
    /// frame clock, for a route that cannot carry every frame.
    pub fn set_frame_micros(&mut self, micros: u64) {
        self.frame_micros = micros;
    }

    /// Forget a node that left the tree or lost its programs.
    pub fn forget(&mut self, node: NodeId) {
        self.nodes.remove(&node);
    }

    /// Nodes that play something right now, with what they show at the injected time. Finished
    /// tracks are dropped after their final value is reported.
    pub fn frames(&mut self) -> Vec<(NodeId, Shown)> {
        let now = self.now_micros;
        let mut frames = Vec::new();
        for (node, motion) in &mut self.nodes {
            let live = motion.animation_progress(now).is_some();
            if live || motion.overlaid || motion.glyph.is_some() || !motion.tracks.is_empty() {
                frames.push((*node, motion.shown(now)));
                motion.tracks.retain(|_, track| !track.sample(now).1);
                motion.overlaid = live;
            }
        }
        self.nodes.retain(|_, motion| {
            !motion.declared.inert()
                || motion.glyph.is_some()
                || motion.overlaid
                || !motion.tracks.is_empty()
        });
        frames
    }

    /// The text a spinning node should show instead of `current` (`None`: unchanged).
    pub fn glyph_text(
        &mut self,
        node: NodeId,
        current: Option<&str>,
        glyph: Option<char>,
    ) -> Option<String> {
        let motion = self.nodes.get_mut(&node)?;
        match (glyph, motion.glyph.take()) {
            (Some(glyph), previous) => {
                let original = match (&previous, current) {
                    (Some((original, written)), Some(now)) if now == written => original.clone(),
                    (_, Some(now)) if now.chars().count() == 1 => now.to_owned(),
                    _ => return None,
                };
                let written = glyph.to_string();
                motion.glyph = Some((original, written.clone()));
                (current != Some(written.as_str())).then_some(written)
            }
            (None, Some((original, written))) => {
                (current == Some(written.as_str())).then_some(original)
            }
            (None, None) => None,
        }
    }

    /// Delay until the next frame while anything visible plays; `None` when the session is idle.
    /// A node `visible` rejects (scrolled out, clipped, hidden) schedules nothing: its state
    /// follows the clock, so the next commit that shows it samples it where it stands.
    pub fn wake_delay(&self, visible: impl Fn(NodeId) -> bool) -> Option<u64> {
        self.nodes
            .iter()
            .filter(|(node, _)| visible(**node))
            .filter_map(|(_, motion)| {
                if !motion.tracks.is_empty() {
                    return Some(self.frame_micros);
                }
                motion
                    .animation_live(self.now_micros)
                    .then(|| motion.animation_wake(self.now_micros, self.frame_micros))
            })
            .min()
    }
}

#[cfg(test)]
mod tests {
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
            sytui_protocol::BoundedText::try_from_str(&format!("truecolor:{hex}"), 64)
                .expect("text"),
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
}
