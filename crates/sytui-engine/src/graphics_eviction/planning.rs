use std::collections::{BTreeMap, BTreeSet};

use super::{
    model::{
        AcceptedPlan, GraphicsCleanupToken, GraphicsEvictionError, GraphicsEvictionManager,
        GraphicsEvictionResult, GraphicsResourceContentHash, GraphicsResourceReclaim,
        GraphicsTerminalPlacementDeletion, PendingEviction, PlacementEntry, ResourceEntry,
    },
    validation::plan_fingerprint,
};
use crate::{GraphicsFramePlan, PaintResourceRef};

impl GraphicsEvictionManager {
    /// Prepare a frame reconciliation without changing authoritative state.
    ///
    /// The caller must acknowledge every returned terminal deletion and
    /// resource reclaim before calling [`Self::commit_reconcile`].
    ///
    /// # Errors
    ///
    /// Returns an error when a cleanup is pending, the plan is malformed, or
    /// protected content prevents the configured budget from being met.
    pub fn prepare_reconcile(
        &mut self,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let epoch = self.epoch.checked_add(1).ok_or(GraphicsEvictionError::EpochOverflow)?;
        self.prepare_reconcile_at(epoch, plan)
    }

    /// Prepare a frame reconciliation at an explicit epoch.
    ///
    /// Equal-epoch exact replays return the original result. A different plan
    /// for that epoch is rejected so cleanup cannot be applied twice or lost.
    ///
    /// # Errors
    ///
    /// Returns an error when the epoch or plan is stale, a cleanup is pending,
    /// or protected content prevents the configured budget from being met.
    pub fn prepare_reconcile_at(
        &mut self,
        epoch: u64,
        plan: &GraphicsFramePlan,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let fingerprint = plan_fingerprint(plan);
        if let Some(pending) = &self.pending {
            let Some((revision, pending_fingerprint)) = pending.plan else {
                return Err(GraphicsEvictionError::PendingCleanup);
            };
            if pending.epoch == epoch
                && revision == plan.revision()
                && pending_fingerprint == fingerprint
            {
                return Ok(pending.result.clone());
            }
            return Err(GraphicsEvictionError::PendingCleanup);
        }
        if epoch < self.epoch {
            return Err(GraphicsEvictionError::StaleEpoch {
                current: self.epoch,
                requested: epoch,
            });
        }
        if epoch == self.epoch {
            if let Some(accepted) = &self.accepted {
                if accepted.epoch == epoch
                    && accepted.revision == plan.revision()
                    && accepted.fingerprint == fingerprint
                {
                    return Ok(accepted.result.clone());
                }
                return Err(GraphicsEvictionError::ConflictingEpoch { epoch });
            }
            if self.resources.is_empty() && self.placements.is_empty() {
                // Permit an explicit zero-epoch first frame on a fresh manager.
            } else {
                return Err(GraphicsEvictionError::ConflictingEpoch { epoch });
            }
        }
        plan.validate().map_err(GraphicsEvictionError::Plan)?;
        let token = self.next_cleanup_token()?;
        let base_state = self.state_fingerprint();
        let mut candidate = self.clone_without_pending();
        let result = candidate.apply_plan(epoch, plan, token)?;
        self.advance_cleanup_token(token);
        candidate.next_cleanup_generation = self.next_cleanup_generation;
        self.pending = Some(Box::new(PendingEviction {
            base_state,
            token,
            epoch,
            plan: Some((plan.revision(), fingerprint)),
            candidate: Box::new(candidate),
            result: result.clone(),
            acknowledged_terminal: BTreeSet::new(),
            acknowledged_resources: BTreeSet::new(),
        }));
        Ok(result)
    }

    /// Acknowledge one terminal placement deletion in the prepared cleanup.
    ///
    /// Repeated acknowledgements are idempotent, allowing a failed terminal
    /// write to be retried by the adapter before committing.
    ///
    /// # Errors
    ///
    /// Returns an error when no cleanup is pending or `id` is not an intent.
    pub fn acknowledge_terminal_deletion(
        &mut self,
        token: GraphicsCleanupToken,
        id: u64,
    ) -> Result<bool, GraphicsEvictionError> {
        let Some(pending) = self.pending.as_mut() else {
            let expected = self.accepted.as_ref().map(|accepted| accepted.result.token());
            return Err(GraphicsEvictionError::StaleCleanupToken { expected, actual: token });
        };
        let expected = pending.token;
        if expected != token {
            return Err(GraphicsEvictionError::StaleCleanupToken {
                expected: Some(expected),
                actual: token,
            });
        }
        if !pending.result.terminal_deletions().iter().any(|deletion| deletion.id() == id) {
            return Err(GraphicsEvictionError::UnknownIntent);
        }
        Ok(pending.acknowledged_terminal.insert(id))
    }

    /// Acknowledge one application-resource reclaim in the prepared cleanup.
    ///
    /// # Errors
    ///
    /// Returns an error when no cleanup is pending or `resource` is not an
    /// intent.
    pub fn acknowledge_resource_reclaim(
        &mut self,
        token: GraphicsCleanupToken,
        resource: PaintResourceRef,
    ) -> Result<bool, GraphicsEvictionError> {
        let Some(pending) = self.pending.as_mut() else {
            let expected = self.accepted.as_ref().map(|accepted| accepted.result.token());
            return Err(GraphicsEvictionError::StaleCleanupToken { expected, actual: token });
        };
        let expected = pending.token;
        if expected != token {
            return Err(GraphicsEvictionError::StaleCleanupToken {
                expected: Some(expected),
                actual: token,
            });
        }
        if !pending.result.resource_reclaims().iter().any(|reclaim| reclaim.resource() == resource)
        {
            return Err(GraphicsEvictionError::UnknownIntent);
        }
        Ok(pending.acknowledged_resources.insert(resource))
    }

    /// Commit the prepared cleanup after every required acknowledgement.
    ///
    /// Until this succeeds, authoritative resource and placement state is
    /// unchanged. Terminal and application acknowledgements may arrive in any
    /// order and can be retried independently.
    ///
    /// # Errors
    ///
    /// Returns an error when no cleanup is pending, an intent is unacknowledged,
    /// or manager state changed since preparation.
    pub fn commit_reconcile(&mut self) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        let Some(pending) = self.pending.take() else {
            return Err(GraphicsEvictionError::MissingCleanup);
        };
        let terminal = pending
            .result
            .terminal_deletions()
            .iter()
            .filter(|deletion| !pending.acknowledged_terminal.contains(&deletion.id()))
            .count();
        let resources = pending
            .result
            .resource_reclaims()
            .iter()
            .filter(|reclaim| !pending.acknowledged_resources.contains(&reclaim.resource()))
            .count();
        if terminal != 0 || resources != 0 {
            self.pending = Some(pending);
            return Err(GraphicsEvictionError::UnacknowledgedCleanup { terminal, resources });
        }
        if pending.base_state != self.state_fingerprint() {
            self.pending = Some(pending);
            return Err(GraphicsEvictionError::StaleCleanup);
        }
        let plan = pending.plan;
        let result = pending.result.clone();
        let epoch = pending.epoch;
        let mut candidate = *pending.candidate;
        candidate.pending = None;
        candidate.accepted = match plan {
            Some((revision, fingerprint)) => {
                Some(AcceptedPlan { epoch, revision, fingerprint, result: result.clone() })
            }
            None if result.is_empty() => self.accepted.clone(),
            None => None,
        };
        *self = candidate;
        Ok(result)
    }

    /// Discard a prepared cleanup before any acknowledgement.
    ///
    /// # Errors
    ///
    /// Returns an error after any terminal or resource acknowledgement so a
    /// partially completed cleanup cannot lose its retry state.
    pub fn discard_reconcile(&mut self) -> Result<bool, GraphicsEvictionError> {
        let Some(pending) = self.pending.take() else {
            return Ok(false);
        };
        if pending.acknowledged_terminal.is_empty() && pending.acknowledged_resources.is_empty() {
            Ok(true)
        } else {
            self.pending = Some(pending);
            Err(GraphicsEvictionError::DiscardAfterAcknowledgement)
        }
    }

    /// Prepare pressure cleanup without changing authoritative state.
    ///
    /// The returned intents use the same acknowledgement and commit protocol
    /// as frame reconciliation.
    ///
    /// # Errors
    ///
    /// Returns an error when another cleanup is pending or protected content
    /// prevents the configured budget from being met.
    pub fn prepare_eviction(&mut self) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        if self.pending.is_some() {
            return Err(GraphicsEvictionError::PendingCleanup);
        }
        let token = self.next_cleanup_token()?;
        let base_state = self.state_fingerprint();
        let mut candidate = self.clone_without_pending();
        let mut result = GraphicsEvictionResult::new(token, self.epoch);
        candidate.enforce_budget(&mut result)?;
        result.resource_reclaims.sort_by_key(|reclaim| reclaim.resource);
        self.advance_cleanup_token(token);
        candidate.next_cleanup_generation = self.next_cleanup_generation;
        self.pending = Some(Box::new(PendingEviction {
            base_state,
            token,
            epoch: self.epoch,
            plan: None,
            candidate: Box::new(candidate),
            result: result.clone(),
            acknowledged_terminal: BTreeSet::new(),
            acknowledged_resources: BTreeSet::new(),
        }));
        Ok(result)
    }

    /// Prepare teardown for one owned placement and resource only.
    ///
    /// Other placements and resources remain in the candidate state. The
    /// caller must acknowledge the returned intents before committing, just
    /// as with ordinary reconciliation. Whole-session cleanup remains the
    /// responsibility of [`Self::prepare_eviction`] or reconciliation.
    ///
    /// # Errors
    ///
    /// Returns an error when the epoch is stale, cleanup is pending, or the
    /// placement/resource pair is not retained by this manager.
    pub fn prepare_surface_cleanup(
        &mut self,
        epoch: u64,
        resource: PaintResourceRef,
        placement_id: u64,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        self.ensure_no_pending()?;
        if epoch < self.epoch {
            return Err(GraphicsEvictionError::StaleEpoch {
                current: self.epoch,
                requested: epoch,
            });
        }
        let placement = self
            .placements
            .get(&placement_id)
            .copied()
            .ok_or(GraphicsEvictionError::UnknownIntent)?
            .placement;
        if placement.resource() != resource {
            return Err(GraphicsEvictionError::UnknownIntent);
        }
        if !self.resources.contains_key(&resource) {
            return Err(GraphicsEvictionError::MissingResource { resource });
        }

        let token = self.next_cleanup_token()?;
        let base_state = self.state_fingerprint();
        let mut candidate = self.clone_without_pending();
        candidate.epoch = epoch;
        candidate.placements.remove(&placement_id);
        let mut result = GraphicsEvictionResult::new(token, epoch);
        result.terminal_deletions.push(GraphicsTerminalPlacementDeletion { token, placement });
        let reclaimable = candidate.resources.get(&resource).is_some_and(|entry| {
            entry.references == 0
                && !entry.explicit_visible
                && !candidate.placement_uses_resource(resource)
        });
        if reclaimable {
            let entry = candidate
                .resources
                .remove(&resource)
                .ok_or(GraphicsEvictionError::MissingResource { resource })?;
            result.resource_reclaims.push(GraphicsResourceReclaim {
                token,
                resource,
                bytes: entry.bytes,
            });
        }
        self.advance_cleanup_token(token);
        candidate.next_cleanup_generation = self.next_cleanup_generation;
        self.pending = Some(Box::new(PendingEviction {
            base_state,
            token,
            epoch,
            plan: None,
            candidate: Box::new(candidate),
            result: result.clone(),
            acknowledged_terminal: BTreeSet::new(),
            acknowledged_resources: BTreeSet::new(),
        }));
        Ok(result)
    }

    pub(super) fn clone_without_pending(&self) -> Self {
        let mut clone = self.clone();
        clone.pending = None;
        clone
    }

    pub(super) fn next_cleanup_token(&self) -> Result<GraphicsCleanupToken, GraphicsEvictionError> {
        if self.next_cleanup_generation == 0 {
            return Err(GraphicsEvictionError::CleanupGenerationExhausted);
        }
        GraphicsCleanupToken::new(self.next_cleanup_generation)
    }

    pub(super) fn advance_cleanup_token(&mut self, token: GraphicsCleanupToken) {
        self.next_cleanup_generation = token.generation().checked_add(1).unwrap_or(0);
    }

    pub(super) fn apply_plan(
        &mut self,
        epoch: u64,
        plan: &GraphicsFramePlan,
        token: GraphicsCleanupToken,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        self.epoch = epoch;
        let mut result = GraphicsEvictionResult::new(token, epoch);
        let incoming = plan
            .resources()
            .iter()
            .map(|resource| (resource.resource(), resource))
            .collect::<BTreeMap<_, _>>();
        for (identity, resource) in &incoming {
            self.budget
                .check_resource(resource.width(), resource.height(), resource.byte_len())
                .map_err(GraphicsEvictionError::Budget)?;
            if let Some(existing) = self.resources.get(identity) {
                if existing.width != resource.width()
                    || existing.height != resource.height()
                    || existing.bytes != resource.byte_len()
                    || existing.content_hash
                        != GraphicsResourceContentHash::from_bytes(resource.rgba())
                {
                    return Err(GraphicsEvictionError::IdentityCollision { resource: *identity });
                }
            } else {
                self.resources.insert(
                    *identity,
                    ResourceEntry {
                        content_hash: GraphicsResourceContentHash::from_bytes(resource.rgba()),
                        bytes: resource.byte_len(),
                        width: resource.width(),
                        height: resource.height(),
                        references: 0,
                        explicit_visible: false,
                        last_used: epoch,
                        hidden_since: None,
                    },
                );
            }
            if let Some(entry) = self.resources.get_mut(identity) {
                entry.last_used = epoch;
                entry.hidden_since = None;
            }
        }

        let desired = plan
            .placements()
            .iter()
            .filter(|placement| placement.is_visible())
            .map(|placement| (placement.id(), *placement))
            .collect::<BTreeMap<_, _>>();
        let old_ids = self.placements.keys().copied().collect::<Vec<_>>();
        for id in old_ids {
            let Some(old) = self.placements.get(&id).copied() else { continue };
            if desired.get(&id).is_none_or(|next| *next != old.placement) {
                result
                    .terminal_deletions
                    .push(GraphicsTerminalPlacementDeletion { token, placement: old.placement });
                self.placements.remove(&id);
            }
        }
        for (id, placement) in desired {
            self.placements.insert(id, PlacementEntry { placement });
            if let Some(entry) = self.resources.get_mut(&placement.resource()) {
                entry.last_used = epoch;
                entry.hidden_since = None;
            }
        }
        let visible_resources = self
            .placements
            .values()
            .map(|entry| entry.placement.resource())
            .collect::<BTreeSet<_>>();
        for (identity, entry) in &mut self.resources {
            let visible = entry.explicit_visible || visible_resources.contains(identity);
            if visible || entry.references != 0 {
                entry.hidden_since = None;
            } else {
                entry.hidden_since.get_or_insert(epoch);
            }
        }
        self.budget
            .check_placements(self.placements.len())
            .map_err(GraphicsEvictionError::Budget)?;
        self.enforce_budget(&mut result)?;
        result.terminal_deletions.sort_by_key(|deletion| deletion.id());
        result.resource_reclaims.sort_by_key(|reclaim| reclaim.resource);
        Ok(result)
    }
}
