//! Validation of mutations and style programs against the retained tree, with handle reservation.

use super::{
    Engine, EngineError, EngineResult, EngineState, HostHandle, NodeId, NodeKind, SessionId,
    StyleStates,
};

mod admission;
pub(super) use admission::protocol_error;
#[cfg(feature = "unsent-mutations")]
mod class_styles;
#[cfg(feature = "unsent-mutations")]
pub(super) use class_styles::{
    parse_local_data_prefix, style_program_values, style_program_values_inner,
};
#[cfg(feature = "unsent-mutations")]
mod custom_paint;

impl Engine {
    /// Reserve one generation-checked handle for an owner-thread mutation
    /// transaction.
    ///
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn reserve_host_handle(&mut self, session: SessionId) -> EngineResult<HostHandle> {
        self.state.reserve_host_handle(session)
    }

    /// Abandon handles reserved by an owner-thread transaction.
    ///
    /// # Errors
    ///
    /// Returns an `EngineError` when an argument is invalid or an admission budget is exceeded.
    pub fn abandon_host_handles(
        &mut self,
        session: SessionId,
        handles: &[HostHandle],
    ) -> EngineResult<()> {
        self.state.abandon_host_handles(session, handles)
    }
}

impl EngineState {
    pub(super) fn replace_style_state_evidence(
        &mut self,
        states: &StyleStates,
    ) -> EngineResult<()> {
        let maximum = usize::try_from(self.limits.max_records()).unwrap_or(usize::MAX);
        if states.len() > maximum {
            return Err(EngineError::invalid_input(
                "style state evidence exceeds the retained node limit",
            ));
        }
        self.style_state_changed |= self.style_evidence.follow(states);
        Ok(())
    }

    /// Drop evidence for nodes the tree does not hold. The host derives its
    /// evidence from the last frame it was shown, so a batch that removes a
    /// hovered, pressed or focused node still arrives with that node named;
    /// a node that is gone has no style to resolve.
    pub(super) fn prune_style_state_evidence(&mut self) {
        // Evidence goes stale only when the tree's structure or the evidence itself changed; a
        // batch that touched neither leaves the whole map as the last prune found it.
        if !(self.style_context_changed || self.style_state_changed) {
            return;
        }
        for node_id in self.style_evidence.take_unchecked() {
            let stale = self.style_evidence.get(node_id).is_some_and(|(generation, _)| {
                self.nodes
                    .get(&node_id)
                    .is_none_or(|node| node.handle.generation().get() != *generation)
            });
            if stale {
                self.style_evidence.remove(node_id);
            }
        }
    }
}

#[cfg(test)]
mod tests;
