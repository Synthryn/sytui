mod interpolation;
mod model;
mod scheduling;
mod timing;
mod validation;

#[cfg(test)]
mod tests;

pub use interpolation::{CompiledMotionProperty, MotionPropertyMode};
pub use model::{
    AnimationDeclaration, CompiledAnimation, CompiledKeyframes, CompiledMotionKeyframe,
    CompiledMotionTimeline, CompiledMotionValue, CompiledTransition, KeyframeSet,
    MotionDeclarations, MotionKeyframe, MotionPropertyRef, MotionValueDeclaration,
    TransitionDeclaration,
};
pub use scheduling::{MotionCompiler, compile_keyframes, compile_motion, compile_transition};
pub use timing::{
    MotionDirection, MotionEasing, MotionFill, MotionPlayState, MotionPolicy, MotionRepeat,
    MotionStatus, MotionTiming,
};
pub(crate) use validation::MAX_MOTION_STEPS;
pub use validation::{
    MAX_MOTION_DELAY_MS, MAX_MOTION_DURATION_MS, MAX_MOTION_KEYFRAME_DECLARATIONS,
    MAX_MOTION_KEYFRAMES, MAX_MOTION_NAME_BYTES, MAX_MOTION_OFFSET, MAX_MOTION_PROPERTIES,
    MAX_MOTION_REPEAT, MAX_MOTION_TIMELINES, MotionCompileError, MotionCompileErrorKind,
    MotionDiagnostic, MotionDiagnosticCode, MotionLimits,
};
