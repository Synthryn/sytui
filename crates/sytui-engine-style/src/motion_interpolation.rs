//! Pure, deterministic sampling for compiled motion declarations.
//!
//! The scheduler owns the monotonic clock and supplies elapsed milliseconds.
//! This module only maps that value to a typed keyframe value. It never reads
//! time, mutates a scene, or lowers a value to a terminal protocol.

mod curves;
mod model;
mod sampling;
mod validation;

#[cfg(test)]
mod tests;

pub use curves::{
    ease_motion_progress, interpolate_paint_transform, interpolate_paint_transform_with_bounds,
    interpolate_style_value,
};
pub use model::{
    MOTION_PROGRESS_MAX, MotionInterpolationError, MotionInterpolationErrorKind, MotionSample,
    MotionSampleKind, MotionSampledValue, MotionTimelinePhase, MotionTimingSample,
};
pub use sampling::{
    sample_compiled_keyframes, sample_compiled_keyframes_at, sample_compiled_transition_value,
    sample_compiled_values, sample_motion_timing,
};

#[cfg(test)]
use validation::validate_sampled_value;
