use super::{
    curves::{ease_motion_progress, interpolate_style_value},
    model::{
        MOTION_PROGRESS_MAX, MotionInterpolationError, MotionInterpolationErrorKind, MotionSample,
        MotionSampleKind, MotionSampledValue, MotionTimelinePhase, MotionTimingSample,
    },
    validation::{validate_progress, validate_sampled_value, validate_transition_value},
};
use crate::{
    CompiledKeyframes, CompiledMotionProperty, CompiledMotionValue, MotionDirection,
    MotionPlayState, MotionRepeat, MotionTiming, StyleValue, StyleValueKind,
};

/// Apply scheduler elapsed time to one timing contract.
///
/// `elapsed_ms` is supplied by the owning scheduler; this function does not
/// read a clock. A paused scheduler should pass the elapsed value at which it
/// stopped. Cancellation always produces a non-applying cancelled sample.
///
/// # Errors
///
/// Returns an error when timing metadata exceeds the bounded scheduler
/// contract, easing metadata is malformed, or checked arithmetic overflows.
pub fn sample_motion_timing(
    timing: MotionTiming,
    elapsed_ms: u64,
    cancelled: bool,
) -> Result<MotionTimingSample, MotionInterpolationError> {
    if timing.duration_ms() > crate::MAX_MOTION_DURATION_MS
        || timing.delay_ms() > crate::MAX_MOTION_DELAY_MS
        || matches!(timing.repeat(), MotionRepeat::Count(value) if value > crate::MAX_MOTION_REPEAT)
    {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::InvalidTiming,
            "motion timing exceeds the bounded scheduler contract",
        ));
    }
    let paused = matches!(timing.play_state(), MotionPlayState::Paused);
    if cancelled {
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::Cancelled,
            paused,
            ..MotionTimingSample::default()
        });
    }

    let delay = u64::from(timing.delay_ms());
    if elapsed_ms < delay {
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::BeforeDelay,
            progress: direction_progress(timing.direction(), 0, 0),
            eased_progress: direction_progress(timing.direction(), 0, 0),
            paused,
            has_iteration: !matches!(timing.repeat(), MotionRepeat::Count(0)),
            ..MotionTimingSample::default()
        });
    }

    let Some(iterations) = timing.repeat().count_value() else {
        if timing.duration_ms() == 0 {
            let phase = if elapsed_ms == delay {
                MotionTimelinePhase::Active
            } else {
                MotionTimelinePhase::After
            };
            return sample_instant(timing, 0, paused, phase, true);
        }
        return sample_running_timeline(timing, elapsed_ms - delay, None, paused);
    };
    if iterations == 0 {
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::After,
            paused,
            ..MotionTimingSample::default()
        });
    }

    let duration = u64::from(timing.duration_ms());
    if duration == 0 {
        let iteration = u64::from(iterations - 1);
        let phase = if elapsed_ms == delay {
            MotionTimelinePhase::Active
        } else {
            MotionTimelinePhase::After
        };
        return sample_instant(timing, iteration, paused, phase, true);
    }
    let total = duration.checked_mul(u64::from(iterations)).ok_or_else(|| {
        MotionInterpolationError::arithmetic("motion timeline duration overflowed")
    })?;
    let active_ms = elapsed_ms - delay;
    if active_ms >= total {
        let iteration = u64::from(iterations - 1);
        return Ok(MotionTimingSample {
            phase: MotionTimelinePhase::After,
            iteration,
            progress: direction_progress(timing.direction(), iteration, MOTION_PROGRESS_MAX),
            eased_progress: ease_motion_progress(
                timing.easing(),
                direction_progress(timing.direction(), iteration, MOTION_PROGRESS_MAX),
            )?,
            reversed: reverses(timing.direction(), iteration),
            paused,
            has_iteration: true,
            terminal: true,
        });
    }
    sample_running_timeline(timing, active_ms, Some(duration), paused)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn sample_running_timeline(
    timing: MotionTiming,
    active_ms: u64,
    duration: Option<u64>,
    paused: bool,
) -> Result<MotionTimingSample, MotionInterpolationError> {
    let duration = duration.unwrap_or_else(|| u64::from(timing.duration_ms()));
    if duration == 0 {
        return sample_instant(timing, 0, paused, MotionTimelinePhase::Active, false);
    }
    let iteration = active_ms / duration;
    let remainder = active_ms % duration;
    let raw = u16::try_from(
        remainder
            .checked_mul(u64::from(MOTION_PROGRESS_MAX))
            .ok_or_else(|| MotionInterpolationError::arithmetic("motion progress overflowed"))?
            / duration,
    )
    .map_err(|_| MotionInterpolationError::arithmetic("motion progress was not representable"))?;
    let progress = direction_progress(timing.direction(), iteration, raw);
    Ok(MotionTimingSample {
        phase: MotionTimelinePhase::Active,
        iteration,
        progress,
        eased_progress: ease_motion_progress(timing.easing(), progress)?,
        reversed: reverses(timing.direction(), iteration),
        paused,
        has_iteration: true,
        terminal: false,
    })
}

fn sample_instant(
    timing: MotionTiming,
    iteration: u64,
    paused: bool,
    phase: MotionTimelinePhase,
    terminal: bool,
) -> Result<MotionTimingSample, MotionInterpolationError> {
    let progress = direction_progress(timing.direction(), iteration, MOTION_PROGRESS_MAX);
    Ok(MotionTimingSample {
        phase,
        iteration,
        progress,
        eased_progress: ease_motion_progress(timing.easing(), progress)?,
        reversed: reverses(timing.direction(), iteration),
        paused,
        has_iteration: true,
        terminal,
    })
}

fn reverses(direction: MotionDirection, iteration: u64) -> bool {
    match direction {
        MotionDirection::Normal => false,
        MotionDirection::Reverse => true,
        MotionDirection::Alternate => iteration % 2 == 1,
        MotionDirection::AlternateReverse => iteration % 2 == 0,
    }
}

fn direction_progress(direction: MotionDirection, iteration: u64, progress: u16) -> u16 {
    if reverses(direction, iteration) { MOTION_PROGRESS_MAX - progress } else { progress }
}

/// Sample two compiled values, selecting discrete values at the segment end.
///
/// # Errors
///
/// Returns an error when progress is invalid, properties differ, or a
/// compiled interpolated value violates its typed family.
pub fn sample_compiled_values(
    from: &CompiledMotionValue,
    to: &CompiledMotionValue,
    progress: u16,
) -> Result<MotionSampledValue, MotionInterpolationError> {
    validate_progress(progress)?;
    if from.property().id() != to.property().id() {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::PropertyMismatch,
            "compiled motion values belong to different properties",
        ));
    }
    let property = from.property();
    if property.mode().is_interpolated() && to.property().mode().is_interpolated() {
        let value = interpolate_style_value(from.value(), to.value(), progress)?;
        validate_sampled_value(property.value_type(), &value)?;
        Ok(MotionSampledValue::new(property, value, MotionSampleKind::Interpolated))
    } else {
        let value =
            if progress == MOTION_PROGRESS_MAX { to.value().clone() } else { from.value().clone() };
        let kind = if property.value_kind() == StyleValueKind::Text {
            MotionSampleKind::Unsupported
        } else {
            MotionSampleKind::Discrete
        };
        Ok(MotionSampledValue::new(property, value, kind))
    }
}

/// Sample one transition value against a compiled property contract.
///
/// Transition declarations carry property metadata but not values. This
/// helper keeps the value validation and interpolation on the engine side so
/// native playback owners do not need to reconstruct the interpolation rules.
/// Discrete properties retain the source value until the terminal sample.
///
/// # Errors
///
/// Returns an error when either value violates the property's schema, the
/// values cannot be interpolated, or the requested progress is invalid.
pub fn sample_compiled_transition_value(
    property: &CompiledMotionProperty,
    from: &StyleValue,
    to: &StyleValue,
    progress: u16,
) -> Result<MotionSampledValue, MotionInterpolationError> {
    validate_progress(progress)?;
    validate_transition_value(property, from)?;
    validate_transition_value(property, to)?;
    if property.is_interpolated() {
        let value = interpolate_style_value(from, to, progress)?;
        validate_sampled_value(property.value_type(), &value)?;
        return Ok(MotionSampledValue::new(property, value, MotionSampleKind::Interpolated));
    }
    let value = if progress == MOTION_PROGRESS_MAX { to.clone() } else { from.clone() };
    Ok(MotionSampledValue::new(property, value, MotionSampleKind::Discrete))
}

/// Sample a compiled keyframe set at a direction/easing-adjusted progress.
///
/// # Errors
///
/// Returns an error when progress is invalid or a compiled property has no
/// value to sample.
pub fn sample_compiled_keyframes_at(
    keyframes: &CompiledKeyframes,
    progress: u16,
) -> Result<MotionSample, MotionInterpolationError> {
    validate_progress(progress)?;
    let mut values = Vec::with_capacity(keyframes.properties().len());
    for property in keyframes.properties() {
        let property_values = keyframes
            .frames()
            .iter()
            .flat_map(|frame| {
                frame
                    .declarations()
                    .iter()
                    .filter(|value| value.property().id() == property.id())
                    .map(move |value| (frame.offset(), value))
            })
            .collect::<Vec<_>>();
        let sampled = sample_property(property, &property_values, progress)?;
        values.push(sampled);
    }
    Ok(MotionSample::new(
        MotionTimingSample {
            phase: MotionTimelinePhase::Active,
            progress,
            eased_progress: progress,
            has_iteration: true,
            ..MotionTimingSample::default()
        },
        values,
    ))
}

/// Sample a compiled keyframe set using a scheduler-owned elapsed timestamp.
///
/// # Errors
///
/// Returns an error when timing, easing, value, or arithmetic bounds cannot
/// be represented safely.
pub fn sample_compiled_keyframes(
    keyframes: &CompiledKeyframes,
    timing: MotionTiming,
    elapsed_ms: u64,
    cancelled: bool,
) -> Result<Option<MotionSample>, MotionInterpolationError> {
    let timing_sample = sample_motion_timing(timing, elapsed_ms, cancelled)?;
    if !timing_sample.should_apply(timing.fill()) {
        return Ok(None);
    }
    let mut sample = sample_compiled_keyframes_at(keyframes, timing_sample.eased_progress())?;
    sample.timing = timing_sample;
    Ok(Some(sample))
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn sample_property(
    property: &CompiledMotionProperty,
    values: &[(u16, &CompiledMotionValue)],
    progress: u16,
) -> Result<MotionSampledValue, MotionInterpolationError> {
    let Some((first_offset, first)) = values.first() else {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::MissingValue,
            format!("keyframe property {} has no value", property.name()),
        ));
    };
    if let Some((_, value)) = values.iter().rev().find(|(offset, _)| *offset == progress) {
        return Ok(MotionSampledValue::new(
            property,
            value.value().clone(),
            if property.is_interpolated() {
                MotionSampleKind::Interpolated
            } else {
                MotionSampleKind::Discrete
            },
        ));
    }
    if values.len() == 1 {
        return Ok(MotionSampledValue::new(
            property,
            first.value().clone(),
            MotionSampleKind::Discrete,
        ));
    }
    if progress <= *first_offset {
        let (_, first) =
            values.iter().take_while(|(offset, _)| *offset == *first_offset).last().ok_or_else(
                || {
                    MotionInterpolationError::new(
                        MotionInterpolationErrorKind::MissingValue,
                        format!("keyframe property {} has no value", property.name()),
                    )
                },
            )?;
        return Ok(MotionSampledValue::new(
            property,
            first.value().clone(),
            if property.is_interpolated() {
                MotionSampleKind::Interpolated
            } else {
                MotionSampleKind::Discrete
            },
        ));
    }
    let Some((last_offset, last)) = values.last() else {
        return Err(MotionInterpolationError::new(
            MotionInterpolationErrorKind::MissingValue,
            format!("keyframe property {} has no value", property.name()),
        ));
    };
    if progress >= *last_offset {
        return Ok(MotionSampledValue::new(
            property,
            last.value().clone(),
            if property.is_interpolated() {
                MotionSampleKind::Interpolated
            } else {
                MotionSampleKind::Discrete
            },
        ));
    }
    for pair in values.windows(2) {
        let (left_offset, left) = pair[0];
        let (right_offset, right) = pair[1];
        if progress > right_offset {
            continue;
        }
        let span = u32::from(right_offset - left_offset);
        if span == 0 {
            return Ok(MotionSampledValue::new(
                property,
                right.value().clone(),
                MotionSampleKind::Discrete,
            ));
        }
        let local = u32::from(progress - left_offset) * u32::from(MOTION_PROGRESS_MAX) / span;
        let local = u16::try_from(local).map_err(|_| {
            MotionInterpolationError::arithmetic("keyframe segment progress was not representable")
        })?;
        return sample_compiled_values(left, right, local);
    }
    Ok(MotionSampledValue::new(property, last.value().clone(), MotionSampleKind::Discrete))
}
