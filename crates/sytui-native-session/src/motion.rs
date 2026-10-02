//! Rust-owned Node-API admission for bounded motion declarations.
//!
//! The binding accepts records, immediately turns them into the engine's
//! `MotionDeclarations`, and returns only the compiled clock-free projection.
//! It never owns a clock, scheduler, or playback state.

mod admission;
mod lifecycle;
mod lowering;
mod model;
mod validation;

#[cfg(test)]
mod tests;

pub use admission::NativeMotionAuthoring;
pub use model::{
    NativeMotionAnimation, NativeMotionColor, NativeMotionCommitAcknowledgement,
    NativeMotionCubicBezier, NativeMotionDiagnostic, NativeMotionFrame, NativeMotionKeyframe,
    NativeMotionKeyframes, NativeMotionLength, NativeMotionProperty, NativeMotionSemanticColor,
    NativeMotionStart, NativeMotionStartRequest, NativeMotionSteps, NativeMotionTimeline,
    NativeMotionTiming, NativeMotionTransition, NativeMotionTransitionTrack, NativeMotionValue,
};

pub(crate) use lifecycle::{
    motion_owner_error, motion_start_request, project_motion_commit, project_motion_frame,
    project_motion_start,
};
pub(crate) use validation::{
    parse_motion_generation, parse_motion_identity, parse_motion_transaction,
};
