use super::*;

const _: fn(MotionTimingSample) -> u32 = MotionTimingSample::iteration;
use crate::{
    CompiledKeyframes, KeyframeSet, LayoutLength, MotionDirection, MotionEasing, MotionFill,
    MotionKeyframe, MotionRepeat, MotionTiming, PaintColor, PaintRect, PaintTransform, StyleValue,
    StyleValueType, canonical_style_catalog,
};

fn catalog() -> &'static crate::StyleCatalog {
    canonical_style_catalog().expect("canonical catalog")
}

fn compiled(name: &str, frames: [MotionKeyframe; 2]) -> CompiledKeyframes {
    crate::compile_keyframes(catalog(), &KeyframeSet::new(name, frames).expect("keyframes"))
        .expect("compiled keyframes")
}

#[test]
fn transition_sampling_uses_the_compiled_property_contract() {
    let declaration =
        crate::TransitionDeclaration::new(["opacity"], 100).expect("transition declaration");
    let transition =
        crate::compile_transition(catalog(), &declaration).expect("compiled transition");
    let property = &transition.properties()[0];
    let sample = sample_compiled_transition_value(
        property,
        &StyleValue::fixed_point(0, 3),
        &StyleValue::fixed_point(1_000, 3),
        5_000,
    )
    .expect("transition sample");
    assert_eq!(sample.value(), &StyleValue::fixed_point(500, 3));
    assert_eq!(sample.kind(), MotionSampleKind::Interpolated);
}

#[test]
fn integer_fixed_fraction_color_and_lengths_are_deterministic() {
    assert_eq!(
        interpolate_style_value(&StyleValue::Integer(0), &StyleValue::Integer(9), 5_000)
            .expect("integer"),
        StyleValue::Integer(5)
    );
    assert_eq!(
        interpolate_style_value(
            &StyleValue::fixed_point(0, 3),
            &StyleValue::fixed_point(1_000, 3),
            5_000,
        )
        .expect("fixed point"),
        StyleValue::fixed_point(500, 3)
    );
    assert_eq!(
        interpolate_style_value(&StyleValue::fraction(1, 2), &StyleValue::fraction(3, 4), 5_000,)
            .expect("fraction"),
        StyleValue::fraction(5, 8)
    );
    assert_eq!(
        interpolate_style_value(
            &StyleValue::Color(PaintColor::rgb(0, 0, 0)),
            &StyleValue::Color(PaintColor::rgba(255, 100, 1, 200)),
            5_000,
        )
        .expect("color"),
        StyleValue::Color(PaintColor::rgba(128, 50, 1, 228))
    );
    assert_eq!(
        interpolate_style_value(
            &StyleValue::Length(LayoutLength::Fixed(0)),
            &StyleValue::Length(LayoutLength::Fixed(10)),
            5_000,
        )
        .expect("length"),
        StyleValue::Length(LayoutLength::Fixed(5))
    );
}

#[test]
fn mismatched_and_unsupported_values_fail_closed() {
    let error =
        interpolate_style_value(&StyleValue::Integer(0), &StyleValue::Text("x".into()), 5_000)
            .expect_err("kind mismatch");
    assert_eq!(error.kind(), MotionInterpolationErrorKind::ValueKindMismatch);
    let error =
        interpolate_style_value(&StyleValue::Boolean(false), &StyleValue::Boolean(true), 5_000)
            .expect_err("discrete value");
    assert_eq!(error.kind(), MotionInterpolationErrorKind::UnsupportedValue);
    let error = interpolate_style_value(
        &StyleValue::Length(LayoutLength::Fixed(1)),
        &StyleValue::Length(LayoutLength::Percent(1)),
        5_000,
    )
    .expect_err("mixed length families");
    assert_eq!(error.kind(), MotionInterpolationErrorKind::ValueKindMismatch);
}

#[test]
fn easing_and_timing_cover_delay_repeat_direction_fill_and_cancel() {
    assert_eq!(ease_motion_progress(MotionEasing::Linear, 2_500).expect("linear"), 2_500);
    assert_eq!(ease_motion_progress(MotionEasing::StepStart, 0).expect("step start"), 10_000);
    assert_eq!(ease_motion_progress(MotionEasing::StepEnd, 0).expect("step end"), 0);
    let timing = MotionTiming::new(100)
        .with_delay(20)
        .with_repeat(MotionRepeat::count(2))
        .with_direction(MotionDirection::Alternate)
        .with_fill(MotionFill::Both);
    let before = sample_motion_timing(timing, 10, false).expect("before");
    assert_eq!(before.phase(), MotionTimelinePhase::BeforeDelay);
    assert!(before.should_apply(timing.fill()));
    let second = sample_motion_timing(timing, 120, false).expect("second iteration");
    assert_eq!(second.iteration(), 1);
    assert!(second.is_reversed());
    let after = sample_motion_timing(timing, 220, false).expect("after");
    assert_eq!(after.phase(), MotionTimelinePhase::After);
    assert!(after.should_apply(timing.fill()));
    let cancelled = sample_motion_timing(timing, 50, true).expect("cancelled");
    assert_eq!(cancelled.phase(), MotionTimelinePhase::Cancelled);
    assert!(!cancelled.should_apply(timing.fill()));
}

#[test]
fn infinite_alternating_motion_preserves_iteration_parity_past_u32() {
    let timing = MotionTiming::new(1)
        .with_repeat(MotionRepeat::Infinite)
        .with_direction(MotionDirection::Alternate);
    let last_u32_iteration = u64::from(u32::MAX);

    let odd = sample_motion_timing(timing, last_u32_iteration, false).expect("odd iteration");
    assert_eq!(odd.iteration(), u32::MAX);
    assert!(odd.is_reversed());
    assert_eq!(odd.progress(), MOTION_PROGRESS_MAX);

    let even = sample_motion_timing(timing, last_u32_iteration + 1, false)
        .expect("first iteration past u32");
    assert_eq!(even.iteration(), u32::MAX);
    assert!(!even.is_reversed());
    assert_eq!(even.progress(), 0);
}

#[test]
fn zero_duration_is_one_terminal_sample_and_honors_fill() {
    let keyframes = compiled(
        "instant",
        [
            MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                .expect("first"),
            MotionKeyframe::from_values(
                MOTION_PROGRESS_MAX,
                [("opacity", StyleValue::fixed_point(1_000, 3))],
            )
            .expect("last"),
        ],
    );
    for (fill, retains_after) in [
        (MotionFill::None, false),
        (MotionFill::Backwards, false),
        (MotionFill::Forwards, true),
        (MotionFill::Both, true),
    ] {
        let timing = MotionTiming::new(0).with_fill(fill);
        let initial = sample_compiled_keyframes(&keyframes, timing, 0, false)
            .expect("initial sample")
            .expect("zero-duration sample");
        assert_eq!(initial.timing().phase(), MotionTimelinePhase::Active);
        assert!(initial.timing().is_terminal());
        assert_eq!(initial.values()[0].value(), &StyleValue::fixed_point(1_000, 3));
        let later =
            sample_compiled_keyframes(&keyframes, timing, 1, false).expect("terminal sample");
        assert_eq!(later.as_ref().is_some(), retains_after);
        assert!(later.as_ref().is_none_or(|sample| sample.timing().is_complete()));
    }
}

#[test]
fn keyframe_sampling_preserves_discrete_values_and_invalidation() {
    let keyframes = compiled(
        "fade",
        [
            MotionKeyframe::from_values(
                0,
                [
                    ("opacity", StyleValue::fixed_point(0, 3)),
                    ("display", StyleValue::enum_member("block")),
                ],
            )
            .expect("first"),
            MotionKeyframe::from_values(
                MOTION_PROGRESS_MAX,
                [
                    ("opacity", StyleValue::fixed_point(1_000, 3)),
                    ("display", StyleValue::enum_member("grid")),
                ],
            )
            .expect("last"),
        ],
    );
    let sample = sample_compiled_keyframes_at(&keyframes, 5_000).expect("sample");
    assert_eq!(sample.values().len(), 2);
    let opacity =
        sample.values().iter().find(|value| value.property().name() == "opacity").expect("opacity");
    assert_eq!(opacity.value(), &StyleValue::fixed_point(500, 3));
    assert_eq!(opacity.kind(), MotionSampleKind::Interpolated);
    let display =
        sample.values().iter().find(|value| value.property().name() == "display").expect("display");
    assert_eq!(display.value(), &StyleValue::enum_member("block"));
    assert_eq!(display.kind(), MotionSampleKind::Discrete);
    assert!(!sample.affects_layout());
    assert!(sample.is_paint_only());
}

#[test]
fn duplicate_keyframe_offsets_choose_the_last_source_value() {
    let frames = KeyframeSet::new(
        "duplicates",
        [
            MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                .expect("zero first"),
            MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(100, 3))])
                .expect("zero last"),
            MotionKeyframe::from_values(5_000, [("opacity", StyleValue::fixed_point(200, 3))])
                .expect("internal first"),
            MotionKeyframe::from_values(5_000, [("opacity", StyleValue::fixed_point(300, 3))])
                .expect("internal last"),
            MotionKeyframe::from_values(
                MOTION_PROGRESS_MAX,
                [("opacity", StyleValue::fixed_point(400, 3))],
            )
            .expect("final first"),
            MotionKeyframe::from_values(
                MOTION_PROGRESS_MAX,
                [("opacity", StyleValue::fixed_point(500, 3))],
            )
            .expect("final last"),
        ],
    )
    .expect("keyframes");
    let compiled = crate::compile_keyframes(catalog(), &frames).expect("compiled keyframes");
    for (progress, expected) in [(0, 100), (5_000, 300), (MOTION_PROGRESS_MAX, 500)] {
        let sample = sample_compiled_keyframes_at(&compiled, progress).expect("sample");
        assert_eq!(sample.values()[0].value(), &StyleValue::fixed_point(expected, 3));
    }
}

#[test]
fn transforms_require_valid_damage_bounds() {
    let from = PaintTransform::translation(0, 0);
    let to = PaintTransform::translation(10, 0);
    assert_eq!(
        interpolate_paint_transform_with_bounds(from, to, 5_000, PaintRect::new(0, 0, 2, 2))
            .expect("transform"),
        PaintTransform::translation(5, 0)
    );
    let error = interpolate_paint_transform_with_bounds(
        from,
        PaintTransform::translation(1_000_000, 0),
        5_000,
        PaintRect::new(32_768, 0, 1, 1),
    )
    .expect_err("damage bounds");
    assert_eq!(error.kind(), MotionInterpolationErrorKind::BoundsExceeded);
}

#[test]
fn reduced_motion_zero_duration_samples_immediately() {
    let keyframes = compiled(
        "reduced",
        [
            MotionKeyframe::from_values(0, [("opacity", StyleValue::fixed_point(0, 3))])
                .expect("first"),
            MotionKeyframe::from_values(
                MOTION_PROGRESS_MAX,
                [("opacity", StyleValue::fixed_point(1_000, 3))],
            )
            .expect("last"),
        ],
    );
    let timing = MotionTiming::new(0).with_fill(MotionFill::None);
    let sample = sample_compiled_keyframes(&keyframes, timing, 0, false)
        .expect("reduced sample")
        .expect("immediate value");
    assert_eq!(sample.values()[0].value(), &StyleValue::fixed_point(1_000, 3));
}

#[test]
fn fractions_preserve_endpoints_reduce_large_operands_and_respect_schema_bounds() {
    let from = StyleValue::fraction(2, 4);
    let to = StyleValue::fraction(6, 8);
    assert_eq!(interpolate_style_value(&from, &to, 0).expect("first endpoint"), from);
    assert_eq!(
        interpolate_style_value(&from, &to, MOTION_PROGRESS_MAX).expect("last endpoint"),
        to
    );

    let factor = 1_u64 << 32;
    let from = StyleValue::fraction(
        i64::try_from(1_000_000_000_u64 * factor).expect("large numerator"),
        2_000_000_000_u64 * factor,
    );
    let to = StyleValue::fraction(
        i64::try_from(2_000_000_000_u64 * factor).expect("large numerator"),
        3_000_000_000_u64 * factor,
    );
    assert_eq!(
        interpolate_style_value(&from, &to, 5_000).expect("reduced large fractions"),
        StyleValue::fraction(7, 12)
    );
    assert!(
        validate_sampled_value(
            &StyleValueType::fraction(10, 0, 10).expect("fraction schema"),
            &StyleValue::fraction(7, 12),
        )
        .is_err()
    );
}
