use sytui_protocol::StyleAuthoringRecord;

use super::{
    AuthoringError, AuthoringResult,
    conditions::Conditions,
    fields::{self, Fields},
    theme,
};
use crate::{StyleCacheContext, StyleColorDepth, StyleMotionPreference};

pub(super) fn matches(
    source: StyleAuthoringRecord<'_>,
    context: StyleCacheContext,
    conditions: &Conditions<'_>,
) -> AuthoringResult<bool> {
    let mut predicate = Fields::read(source, ["state", "capabilities", "conditions"], "predicate")?;
    let mut active = true;
    if let Some(state) = predicate.take(0) {
        for entry in fields::record(state, "state predicate")? {
            let entry = entry?;
            let key = theme::state_key(entry.key)
                .ok_or(AuthoringError::Unsupported("state predicate"))?;
            let expected = fields::boolean(entry.value, "state predicate")?;
            active &= context.local_state_evidence(key) == Some(expected);
        }
    }
    if let Some(capabilities) = predicate.take(1) {
        let mut capabilities = Fields::read(
            fields::record(capabilities, "capability predicate")?,
            ["colorDepth", "mouse", "reducedMotion"],
            "capability predicate",
        )?;
        if let Some(depth) = capabilities.take(0) {
            let expected = theme::color_depth(depth)?;
            let observed = context.rich_color_depth();
            active &= observed != StyleColorDepth::Unknown && observed == expected;
        }
        if let Some(mouse) = capabilities.take(1) {
            active &= mouse_evidence(context) == Some(fields::boolean(mouse, "mouse predicate")?);
        }
        if let Some(motion) = capabilities.take(2) {
            active &=
                motion_evidence(context) == Some(fields::boolean(motion, "motion predicate")?);
        }
    }
    if let Some(expected) = predicate.take(2) {
        for condition in theme::conditions(expected)? {
            active &= conditions.contains(fields::text(condition?, "condition")?);
        }
    }
    Ok(active)
}

fn mouse_evidence(context: StyleCacheContext) -> Option<bool> {
    let Some(environment) = context.environment_evidence() else {
        return context.local_mouse();
    };
    let capability = environment.capabilities();
    let generation = context.environment_generations();
    if capability.is_current(generation.profile()) && capability.is_current(generation.route()) {
        capability.mouse()
    } else {
        None
    }
}

fn motion_evidence(context: StyleCacheContext) -> Option<bool> {
    let environment = context.environment_evidence()?;
    let motion = environment.motion();
    if !motion.is_current(context.environment_generations().motion()) {
        return None;
    }
    match motion.preference() {
        StyleMotionPreference::Unknown => None,
        StyleMotionPreference::Standard => Some(false),
        StyleMotionPreference::Reduced => Some(true),
    }
}
