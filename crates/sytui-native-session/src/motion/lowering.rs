use sytui_engine::{
    CompiledAnimation, CompiledKeyframes, CompiledMotionKeyframe, CompiledMotionProperty,
    CompiledMotionTimeline, CompiledMotionValue, CompiledTransition, LayoutLength,
    MotionDiagnostic, MotionDirection, MotionEasing, MotionFill, MotionPlayState, MotionRepeat,
    MotionStatus, MotionTiming, PaintColor, StyleSemanticColor, StyleValue,
};

use super::{
    NativeMotionAnimation, NativeMotionColor, NativeMotionCubicBezier, NativeMotionDiagnostic,
    NativeMotionKeyframe, NativeMotionKeyframes, NativeMotionLength, NativeMotionProperty,
    NativeMotionSemanticColor, NativeMotionSteps, NativeMotionTimeline, NativeMotionTiming,
    NativeMotionTransition, NativeMotionValue,
};

pub(super) fn project_timeline(timeline: &CompiledMotionTimeline) -> NativeMotionTimeline {
    NativeMotionTimeline {
        policy: timeline.policy().as_str().to_owned(),
        transitions: timeline.transitions().iter().map(project_transition).collect(),
        keyframes: timeline.keyframes().iter().map(project_keyframes).collect(),
        animations: timeline.animations().iter().map(project_animation).collect(),
        diagnostics: timeline.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

fn project_transition(value: &CompiledTransition) -> NativeMotionTransition {
    NativeMotionTransition {
        properties: value.properties().iter().map(project_property).collect(),
        timing: project_timing(value.timing()),
        status: status_name(value.status()).to_owned(),
        diagnostics: value.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

fn project_keyframes(value: &CompiledKeyframes) -> NativeMotionKeyframes {
    NativeMotionKeyframes {
        name: value.name().to_owned(),
        frames: value.frames().iter().map(project_keyframe).collect(),
        properties: value.properties().iter().map(project_property).collect(),
        diagnostics: value.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

fn project_keyframe(value: &CompiledMotionKeyframe) -> NativeMotionKeyframe {
    NativeMotionKeyframe {
        offset: u32::from(value.offset()),
        declarations: value.declarations().iter().map(project_value).collect(),
    }
}

fn project_animation(value: &CompiledAnimation) -> NativeMotionAnimation {
    NativeMotionAnimation {
        name: value.name().to_owned(),
        timing: project_timing(value.timing()),
        status: status_name(value.status()).to_owned(),
        keyframes: project_keyframes(value.keyframes()),
        diagnostics: value.diagnostics().iter().map(project_diagnostic).collect(),
    }
}

pub(super) fn project_property(value: &CompiledMotionProperty) -> NativeMotionProperty {
    NativeMotionProperty {
        id: value.id().get(),
        name: value.name().to_owned(),
        mode: if value.is_interpolated() { "interpolated" } else { "discrete" }.to_owned(),
        value_kind: value.value_kind().as_str().to_owned(),
        invalidation: value.invalidation().as_str().to_owned(),
    }
}

fn project_value(value: &CompiledMotionValue) -> NativeMotionValue {
    let typed = project_style_value(value.value());
    NativeMotionValue { property: project_property(value.property()), ..typed }
}

pub(super) fn project_style_value(value: &StyleValue) -> NativeMotionValue {
    let mut output = NativeMotionValue {
        property: NativeMotionProperty {
            id: 0,
            name: String::new(),
            mode: String::new(),
            value_kind: String::new(),
            invalidation: String::new(),
        },
        kind: value.kind().as_str().to_owned(),
        boolean: None,
        integer: None,
        raw: None,
        scale: None,
        numerator: None,
        denominator: None,
        length: None,
        color: None,
        semantic_color: None,
        text: None,
        bytes: None,
        enumeration: None,
    };
    match value {
        StyleValue::Boolean(value) => output.boolean = Some(*value),
        StyleValue::Integer(value) => output.integer = Some(value.to_string()),
        StyleValue::FixedPoint { raw, scale } => {
            output.raw = Some(raw.to_string());
            output.scale = Some(u32::from(*scale));
        }
        StyleValue::Fraction { numerator, denominator } => {
            output.numerator = Some(numerator.to_string());
            output.denominator = Some(denominator.to_string());
        }
        StyleValue::Length(value) => output.length = Some(project_length(*value)),
        StyleValue::Color(value) => output.color = Some(project_color(*value)),
        StyleValue::SemanticColor(value) => {
            output.semantic_color = Some(project_semantic_color(value));
        }
        StyleValue::Text(value) => output.text = Some(value.clone()),
        StyleValue::Bytes(value) => {
            output.bytes = Some(value.iter().map(|value| u32::from(*value)).collect());
        }
        StyleValue::Enum(value) => output.enumeration = Some(value.clone()),
    }
    output
}

fn project_length(value: LayoutLength) -> NativeMotionLength {
    match value {
        LayoutLength::Fixed(value) => NativeMotionLength {
            kind: "fixed".to_owned(),
            value: Some(value),
            grow: None,
            shrink: None,
        },
        LayoutLength::Percent(value) => NativeMotionLength {
            kind: "percent".to_owned(),
            value: Some(value),
            grow: None,
            shrink: None,
        },
        LayoutLength::Auto => {
            NativeMotionLength { kind: "auto".to_owned(), value: None, grow: None, shrink: None }
        }
        LayoutLength::Flex { grow, shrink } => NativeMotionLength {
            kind: "flex".to_owned(),
            value: None,
            grow: Some(grow),
            shrink: Some(shrink),
        },
    }
}

fn project_color(value: PaintColor) -> NativeMotionColor {
    NativeMotionColor {
        red: u32::from(value.red),
        green: u32::from(value.green),
        blue: u32::from(value.blue),
        alpha: u32::from(value.alpha),
    }
}

fn project_semantic_color(value: &StyleSemanticColor) -> NativeMotionSemanticColor {
    match value {
        StyleSemanticColor::TerminalDefault => {
            NativeMotionSemanticColor { kind: "terminal-default".to_owned(), name: None }
        }
        StyleSemanticColor::Token(name) => {
            NativeMotionSemanticColor { kind: "token".to_owned(), name: Some(name.clone()) }
        }
    }
}

fn project_diagnostic(value: &MotionDiagnostic) -> NativeMotionDiagnostic {
    NativeMotionDiagnostic {
        code: value.code().to_owned(),
        property: value.property_name().map(str::to_owned),
        detail: value.detail().to_owned(),
    }
}

fn project_timing(value: MotionTiming) -> NativeMotionTiming {
    let (easing, cubic_bezier, steps) = match value.easing() {
        MotionEasing::CubicBezier { x1, y1, x2, y2 } => (
            "cubic-bezier".to_owned(),
            Some(NativeMotionCubicBezier {
                x1: i32::from(x1),
                y1: i32::from(y1),
                x2: i32::from(x2),
                y2: i32::from(y2),
            }),
            None,
        ),
        MotionEasing::Steps { count, start } => {
            ("steps".to_owned(), None, Some(NativeMotionSteps { count: u32::from(count), start }))
        }
        easing => (easing.as_str().to_owned(), None, None),
    };
    let (repeat, infinite) = match value.repeat() {
        MotionRepeat::Count(value) => (Some(value), false),
        MotionRepeat::Infinite => (None, true),
    };
    NativeMotionTiming {
        duration_ms: value.duration_ms(),
        delay_ms: value.delay_ms(),
        easing,
        cubic_bezier,
        steps,
        repeat,
        infinite,
        fill: fill_name(value.fill()).to_owned(),
        direction: direction_name(value.direction()).to_owned(),
        play_state: play_state_name(value.play_state()).to_owned(),
    }
}

const fn status_name(value: MotionStatus) -> &'static str {
    match value {
        MotionStatus::Enabled => "enabled",
        MotionStatus::Simplified => "simplified",
        MotionStatus::Disabled => "disabled",
    }
}

const fn fill_name(value: MotionFill) -> &'static str {
    match value {
        MotionFill::None => "none",
        MotionFill::Backwards => "backwards",
        MotionFill::Forwards => "forwards",
        MotionFill::Both => "both",
    }
}

const fn direction_name(value: MotionDirection) -> &'static str {
    match value {
        MotionDirection::Normal => "normal",
        MotionDirection::Reverse => "reverse",
        MotionDirection::Alternate => "alternate",
        MotionDirection::AlternateReverse => "alternate-reverse",
    }
}

const fn play_state_name(value: MotionPlayState) -> &'static str {
    match value {
        MotionPlayState::Running => "running",
        MotionPlayState::Paused => "paused",
    }
}
