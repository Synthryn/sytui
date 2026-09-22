use super::*;
use crate::{LayoutLength, PaintColor, StyleCatalog, StyleValue, canonical_style_catalog};

fn catalog() -> &'static StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

#[test]
fn transition_compilation_is_deterministic_and_typed() {
    let declaration = TransitionDeclaration::with_timing(
        ["opacity", "background-color"],
        MotionTiming::new(150).with_delay(20).with_easing(MotionEasing::EaseInOut),
    )
    .expect("transition declaration");
    let first = compile_transition(catalog(), &declaration).expect("transition");
    let second = compile_transition(catalog(), &declaration).expect("repeat transition");
    assert_eq!(first, second);
    assert_eq!(first.timing().duration_ms(), 150);
    assert_eq!(first.timing().delay_ms(), 20);
    assert!(first.properties().iter().all(CompiledMotionProperty::is_interpolated));
    assert!(first.diagnostics().is_empty());
}

#[test]
fn keyframes_retain_typed_values_and_discrete_diagnostics() {
    let keyframes = KeyframeSet::new(
        "fade",
        [
            MotionKeyframe::from_values(
                0,
                [
                    ("opacity", StyleValue::fixed_point(0, 3)),
                    ("display", StyleValue::enum_member("block")),
                ],
            )
            .expect("first keyframe"),
            MotionKeyframe::from_values(
                MAX_MOTION_OFFSET,
                [
                    ("opacity", StyleValue::fixed_point(1_000, 3)),
                    ("display", StyleValue::enum_member("grid")),
                ],
            )
            .expect("last keyframe"),
        ],
    )
    .expect("keyframe set");
    let compiled = compile_keyframes(catalog(), &keyframes).expect("keyframes");
    assert_eq!(compiled.name(), "fade");
    assert_eq!(compiled.frames().len(), 2);
    assert_eq!(compiled.frames()[0].declarations()[0].value(), &StyleValue::fixed_point(0, 3));
    assert!(compiled.has_discrete_properties());
    assert!(
        compiled
            .diagnostics()
            .iter()
            .any(|diagnostic| diagnostic.code() == "SYTUI_MOTION_UNSUPPORTED_PROPERTY")
    );
}

#[test]
fn invalid_and_non_animatable_values_fail_or_report_stably() {
    let invalid = KeyframeSet::new(
        "bad",
        [MotionKeyframe::from_values(0, [("width", StyleValue::Length(LayoutLength::Fixed(1)))])
            .expect("keyframe")],
    )
    .expect("keyframe set");
    let error = compile_keyframes(catalog(), &invalid).expect_err("missing endpoint");
    assert_eq!(error.kind(), MotionCompileErrorKind::InvalidValue);

    let transition = TransitionDeclaration::new(["display"], 10).expect("transition");
    let compiled = compile_transition(catalog(), &transition).expect("discrete transition");
    assert_eq!(compiled.properties()[0].mode(), MotionPropertyMode::Discrete);
    assert_eq!(compiled.diagnostics()[0].code(), "SYTUI_MOTION_UNSUPPORTED_PROPERTY");

    let color = KeyframeSet::new(
        "color",
        [
            MotionKeyframe::from_values(
                0,
                [("background-color", StyleValue::Color(PaintColor::rgb(0, 0, 0)))],
            )
            .expect("first keyframe"),
            MotionKeyframe::from_values(
                MAX_MOTION_OFFSET,
                [("background-color", StyleValue::Color(PaintColor::rgb(255, 255, 255)))],
            )
            .expect("last keyframe"),
        ],
    )
    .expect("keyframe set");
    assert!(compile_keyframes(catalog(), &color).is_ok());
}

#[test]
fn bounds_and_policy_are_enforced_without_clock_or_output_work() {
    let oversized =
        TransitionDeclaration::new(["opacity"], MAX_MOTION_DURATION_MS + 1).expect("transition");
    let error = compile_transition(catalog(), &oversized).expect_err("duration bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

    let transition =
        TransitionDeclaration::new(["opacity"], 300).expect("transition").with_delay(80);
    let reduced = MotionCompiler::new(catalog())
        .with_policy(MotionPolicy::Reduced)
        .compile_transition(&transition)
        .expect("reduced transition");
    assert_eq!(reduced.status(), MotionStatus::Simplified);
    assert_eq!(reduced.timing().duration_ms(), 0);
    assert_eq!(reduced.timing().delay_ms(), 0);
    assert_eq!(reduced.diagnostics()[0].code(), "SYTUI_MOTION_SIMPLIFIED");

    let disabled = MotionCompiler::new(catalog())
        .with_policy(MotionPolicy::Disabled)
        .compile_transition(&TransitionDeclaration::new(["opacity"], 300).expect("transition"))
        .expect("disabled transition");
    assert_eq!(disabled.status(), MotionStatus::Disabled);
    assert_eq!(disabled.diagnostics()[0].code(), "SYTUI_MOTION_DISABLED");
}

#[test]
fn complete_input_resolves_named_keyframes_transactionally() {
    let keyframes = KeyframeSet::new(
        "pulse",
        [
            MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                .expect("first keyframe"),
            MotionKeyframe::from_values(
                MAX_MOTION_OFFSET,
                [("opacity", StyleValue::fixed_point(1_000, 3))],
            )
            .expect("last keyframe"),
        ],
    )
    .expect("keyframe set");
    let mut input = MotionDeclarations::new();
    input.push_keyframes(keyframes).expect("keyframes");
    input
        .push_animation(
            AnimationDeclaration::with_timing(
                "pulse",
                MotionTiming::new(200).with_repeat(MotionRepeat::Infinite),
            )
            .expect("animation declaration"),
        )
        .expect("animation");
    let compiled = compile_motion(catalog(), &input).expect("motion");
    assert_eq!(compiled.keyframes().len(), 1);
    assert_eq!(compiled.animations().len(), 1);
    assert_eq!(compiled.animations()[0].timing().repeat(), MotionRepeat::Infinite);
}

#[test]
fn constructors_and_insertions_reject_oversized_iterators_without_retaining_them() {
    let error = MotionKeyframe::new(
        0,
        std::iter::repeat_with(|| {
            MotionValueDeclaration::new("opacity", StyleValue::fixed_point(0, 3))
        })
        .take(MAX_MOTION_PROPERTIES + 1),
    )
    .expect_err("keyframe property bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

    let empty_frame = || MotionKeyframe::new(0, std::iter::empty()).expect("empty frame");
    let error = KeyframeSet::new(
        "too-many-frames",
        std::iter::repeat_with(empty_frame).take(MAX_MOTION_KEYFRAMES + 1),
    )
    .expect_err("keyframe bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

    let error = KeyframeSet::new("x".repeat(MAX_MOTION_NAME_BYTES + 1), std::iter::empty())
        .expect_err("keyframe name bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::InvalidValue);

    let error =
        TransitionDeclaration::new(std::iter::repeat("opacity").take(MAX_MOTION_PROPERTIES + 1), 1)
            .expect_err("transition property bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

    let error = AnimationDeclaration::new("x".repeat(MAX_MOTION_NAME_BYTES + 1), 1)
        .expect_err("animation name bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::InvalidValue);

    let transition = TransitionDeclaration::new(["opacity"], 1).expect("transition");
    let mut declarations = MotionDeclarations::new();
    for _ in 0..MAX_MOTION_TIMELINES {
        declarations.push_transition(transition.clone()).expect("timeline capacity");
    }
    let error = declarations.push_transition(transition).expect_err("motion timeline bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);
}

#[test]
fn custom_limits_are_checked_before_compiled_storage() {
    let limits = MotionLimits {
        max_properties: 1,
        max_keyframes: 2,
        max_keyframe_declarations: 2,
        max_name_bytes: 16,
        max_duration_ms: 10,
        max_delay_ms: 10,
        max_repeat: 2,
        max_timelines: 1,
    };
    let compiler = MotionCompiler::with_limits(catalog(), limits).expect("limits");
    let transition = TransitionDeclaration::new(["opacity", "color"], 1).expect("transition");
    let error = compiler.compile_transition(&transition).expect_err("property bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

    let keyframe = |offset| {
        MotionKeyframe::from_values(offset, [("opacity", StyleValue::fixed_point(0, 3))])
            .expect("keyframe")
    };
    let keyframes = KeyframeSet::new("small", [keyframe(0), keyframe(MAX_MOTION_OFFSET)])
        .expect("keyframe set");
    let mut declarations = MotionDeclarations::new();
    declarations.push_keyframes(keyframes).expect("keyframes");
    declarations
        .push_animation(AnimationDeclaration::new("small", 1).expect("animation declaration"))
        .expect("animation");
    let error = compiler.compile(&declarations).expect_err("timeline bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);

    let property_limited =
        MotionCompiler::with_limits(catalog(), MotionLimits { max_timelines: 2, ..limits })
            .expect("property limits");
    let keyframes = KeyframeSet::new(
        "properties",
        [
            MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                .expect("opacity keyframe"),
            MotionKeyframe::from_values(
                MAX_MOTION_OFFSET,
                [("color", StyleValue::Color(PaintColor::rgb(0, 0, 0)))],
            )
            .expect("color keyframe"),
        ],
    )
    .expect("keyframe set");
    let error = property_limited.compile_keyframes(&keyframes).expect_err("property union bound");
    assert_eq!(error.kind(), MotionCompileErrorKind::LimitExceeded);
}

#[test]
fn mixed_length_families_are_discrete_with_a_stable_diagnostic() {
    let keyframes = KeyframeSet::new(
        "resize",
        [
            MotionKeyframe::from_values(0, [("width", StyleValue::Length(LayoutLength::Fixed(2)))])
                .expect("fixed keyframe"),
            MotionKeyframe::from_values(
                MAX_MOTION_OFFSET,
                [("width", StyleValue::Length(LayoutLength::Percent(5_000)))],
            )
            .expect("percent keyframe"),
        ],
    )
    .expect("keyframe set");
    let compiled = compile_keyframes(catalog(), &keyframes).expect("mixed lengths");
    let width = compiled
        .properties()
        .iter()
        .find(|property| property.name() == "width")
        .expect("width property");
    assert_eq!(width.mode(), MotionPropertyMode::Discrete);
    assert!(compiled.diagnostics().iter().any(|diagnostic| {
        diagnostic.code() == "SYTUI_MOTION_VALUE_KIND_MISMATCH"
            && diagnostic.property_name() == Some("width")
    }));
    assert!(compiled.frames().iter().all(|frame| {
        frame.declarations().iter().all(|value| {
            value.property().name() != "width"
                || value.property().mode() == MotionPropertyMode::Discrete
        })
    }));
}
