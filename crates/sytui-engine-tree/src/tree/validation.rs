//! Validation of mutations and style programs against the retained tree, with handle reservation.

use super::{
    Engine, EngineError, EngineResult, EngineState, HostHandle, NodeId, NodeKind, SessionId,
    StyleCacheNodeIdentity, StyleLocalVariantContext,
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
    /// [`Self::replace_style_state_evidence`] from a shared list, skipped when the map holds
    /// exactly what it last took from that list.
    pub(super) fn replace_shared_style_state_evidence(
        &mut self,
        evidence: &std::sync::Arc<Vec<(StyleCacheNodeIdentity, StyleLocalVariantContext)>>,
    ) -> EngineResult<()> {
        if self
            .style_state_source
            .as_ref()
            .is_some_and(|source| std::sync::Arc::ptr_eq(source, evidence))
        {
            return Ok(());
        }
        self.replace_style_state_evidence(evidence)?;
        self.style_state_source = Some(std::sync::Arc::clone(evidence));
        Ok(())
    }

    pub(super) fn replace_style_state_evidence(
        &mut self,
        evidence: &[(StyleCacheNodeIdentity, StyleLocalVariantContext)],
    ) -> EngineResult<()> {
        self.style_state_source = None;
        let maximum = usize::try_from(self.limits.max_records()).unwrap_or(usize::MAX);
        if evidence.len() > maximum {
            return Err(EngineError::invalid_input(
                "style state evidence exceeds the retained node limit",
            ));
        }
        // Only entries that differ are written, so a commit that repeats the evidence of the last
        // one copies none of it and the retained map stays shared with the engine it forked from.
        let mut seen = std::collections::HashSet::with_capacity(evidence.len());
        let mut ids = Vec::with_capacity(evidence.len());
        for (identity, _) in evidence {
            let id = NodeId::new(identity.id)
                .ok()
                .filter(|_| identity.generation != 0)
                .ok_or_else(|| {
                    EngineError::invalid_input("style state evidence identities must be non-zero")
                })?;
            if !seen.insert(identity.id) {
                return Err(EngineError::invalid_input(
                    "style state evidence contains duplicate node identities",
                ));
            }
            ids.push(id);
        }
        let mut changed = false;
        for ((identity, context), id) in evidence.iter().zip(ids) {
            let same = self.style_evidence.get(id).is_some_and(|(generation, known)| {
                *generation == identity.generation && known == context
            });
            if !same {
                self.style_evidence.insert(id, identity.generation, context.clone());
                changed = true;
            }
        }
        if seen.len() != self.style_evidence.len() {
            let gone: Vec<NodeId> =
                self.style_evidence.ids().filter(|id| !seen.contains(&id.get())).collect();
            for id in gone {
                self.style_evidence.remove(id);
            }
            changed = true;
        }
        self.style_state_changed |= changed;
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
                self.style_state_source = None;
                self.style_evidence.remove(node_id);
            }
        }
    }
}

#[cfg(test)]
mod tests;
