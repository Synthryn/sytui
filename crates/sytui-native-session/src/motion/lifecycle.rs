use sytui_engine::{MotionTimelinePhase, canonical_style_catalog};
use sytui_terminal::{
    MotionCommitResult, MotionFrame, MotionOwnerError, MotionStart, MotionStartRequest,
    MotionTransitionValue,
};

use crate::{BindingError, BindingResult};

use super::lowering::{project_property, project_style_value};
use super::validation::{
    motion_binding_error, motion_invalid, motion_limit, motion_property_ref, parse_motion_identity,
    parse_motion_policy, parse_native_timing, style_value_from_native,
};
use super::{
    NativeMotionCommitAcknowledgement, NativeMotionFrame, NativeMotionStart,
    NativeMotionStartRequest, NativeMotionValue,
};

/// Convert a typed Node-API request into the engine-owned transition request.
pub(crate) fn motion_start_request(
    request: &NativeMotionStartRequest,
) -> BindingResult<MotionStartRequest> {
    let identity = parse_motion_identity(&request.identity)?;
    let policy = parse_motion_policy(request.policy.as_deref())?;
    if request.tracks.len() > sytui_engine::MAX_MOTION_PROPERTIES {
        return Err(motion_limit("native motion transition track limit exceeded"));
    }
    let timing = parse_native_timing(&request.timing)?;
    let property_refs = request
        .tracks
        .iter()
        .map(|track| motion_property_ref(&track.property))
        .collect::<BindingResult<Vec<_>>>()?;
    let declaration = sytui_engine::TransitionDeclaration::with_timing(property_refs, timing)
        .map_err(motion_binding_error)?;
    let catalog = canonical_style_catalog().map_err(|error| {
        BindingError::internal(format!("motion catalog admission failed: {error}"))
    })?;
    let transition = sytui_engine::MotionCompiler::new(catalog)
        .with_policy(policy)
        .compile_transition(&declaration)
        .map_err(motion_binding_error)?;
    let mut values = Vec::with_capacity(transition.properties().len());
    for property in transition.properties() {
        let Some(track) = request.tracks.iter().find(|track| {
            track.property.id == property.id().get()
                || (track.property.id == 0 && track.property.name == property.name())
        }) else {
            return Err(motion_invalid(
                "native motion track property disappeared during admission",
            ));
        };
        let from = style_value_from_native(&track.from)?;
        let to = style_value_from_native(&track.to)?;
        values.push(MotionTransitionValue::new(property.clone(), from, to));
    }
    MotionStartRequest::new(identity, values, transition.timing(), policy)
        .map_err(motion_owner_error)
}

/// Project a native owner start into its stable Node-API record.
pub(crate) fn project_motion_start(start: &MotionStart) -> BindingResult<NativeMotionStart> {
    let handle = start.handle();
    Ok(NativeMotionStart {
        identity: handle.id().to_string(),
        generation: handle.generation().to_string(),
        frame: project_motion_frame(start.frame())?,
        active: false,
        next_wake_micros: None,
    })
}

/// Project a sampled frame into its stable Node-API record.
pub(crate) fn project_motion_frame(frame: &MotionFrame) -> BindingResult<NativeMotionFrame> {
    let timing = frame.timing();
    Ok(NativeMotionFrame {
        identity: frame.handle().id().to_string(),
        generation: frame.handle().generation().to_string(),
        sequence: frame.sequence().to_string(),
        time_micros: frame.time_micros().to_string(),
        phase: motion_phase_name(timing.phase()).to_owned(),
        progress: u32::from(timing.progress()),
        eased_progress: u32::from(timing.eased_progress()),
        final_frame: frame.is_final(),
        values: frame
            .values()
            .iter()
            .map(|value| {
                Ok(NativeMotionValue {
                    property: project_property(value.property()),
                    ..project_style_value(value.value())?
                })
            })
            .collect::<BindingResult<_>>()?,
    })
}

/// Project a frame commit result into its stable Node-API record.
pub(crate) fn project_motion_commit(
    result: MotionCommitResult,
    transaction: u64,
) -> NativeMotionCommitAcknowledgement {
    NativeMotionCommitAcknowledgement {
        accepted: result.accepted(),
        active: result.active(),
        cancelled: result.cancelled(),
        transaction: transaction.to_string(),
        next_wake_micros: result.next_wake_micros().map(|value| value.to_string()),
    }
}

pub(crate) fn motion_owner_error(error: MotionOwnerError) -> BindingError {
    match error {
        MotionOwnerError::Sampling(error) => BindingError::invalid_input(error.to_string()),
        MotionOwnerError::Deadline(error) => BindingError::invalid_state(error.to_string()),
        MotionOwnerError::Closed
        | MotionOwnerError::Duplicate
        | MotionOwnerError::Capacity
        | MotionOwnerError::InvalidRequest
        | MotionOwnerError::StaleHandle
        | MotionOwnerError::StaleFrame
        | MotionOwnerError::GenerationOverflow
        | MotionOwnerError::SessionEpochOverflow => BindingError::invalid_state(error.to_string()),
    }
}

fn motion_phase_name(value: MotionTimelinePhase) -> &'static str {
    match value {
        MotionTimelinePhase::BeforeDelay => "before-delay",
        MotionTimelinePhase::Active => "active",
        MotionTimelinePhase::After => "after",
        MotionTimelinePhase::Cancelled => "cancelled",
    }
}
