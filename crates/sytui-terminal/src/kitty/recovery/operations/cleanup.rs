use super::super::*;
use super::protocol::{
    cleanup_steps, kitty_format, map_cleanup_error, transfer_chunk_count_for_bytes,
    validate_crop_for_replacement, validate_geometry_for_replacement,
};

impl KittyRecovery {
    pub(in crate::kitty::recovery) fn resource_key(
        &self,
        id: crate::GraphicsResourceId,
    ) -> Result<GraphicsResourceKey, KittyRecoveryError> {
        self.resources
            .resources()
            .find(|resource| resource.id() == id)
            .map(GraphicsResourceMetadata::key)
            .ok_or(KittyRecoveryError::Resource(GraphicsResourceError::Missing { id }))
    }

    pub(in crate::kitty::recovery) fn replacement_preflight(
        &mut self,
        input: &GraphicsResourceInput<'_>,
    ) -> Result<
        (GraphicsResourceKey, BTreeSet<KittyFormat>, Vec<CleanupWork>, GraphicsResourceKey),
        KittyRecoveryError,
    > {
        let predicted = self.resources.replacement_key(*input)?;
        let requested = kitty_format(input.format)?;
        let old = self.resource_key(input.id)?;
        if self.retiring_resources.contains(&old) {
            return Err(KittyRecoveryError::InvalidState {
                operation: KittyRecoveryOperation::Upload,
                state: self.state,
            });
        }
        let requested_formats = self.requested_formats.get(&old).cloned().unwrap_or_default();
        if let Some(format) = requested_formats.iter().copied().find(|format| *format != requested)
        {
            return Err(KittyRecoveryError::FormatMismatch {
                encoding: input.format,
                requested: format,
            });
        }
        for spec in self.intents.values().filter(|spec| spec.resource == old) {
            if spec.format != requested {
                return Err(KittyRecoveryError::FormatMismatch {
                    encoding: input.format,
                    requested: spec.format,
                });
            }
            validate_geometry_for_replacement(spec.geometry)?;
            validate_crop_for_replacement(
                crate::GraphicsDimensions {
                    width: input.dimensions.width,
                    height: input.dimensions.height,
                },
                spec.crop,
            )?;
        }
        if predicted == old {
            return Ok((old, requested_formats, Vec::new(), predicted));
        }
        let selection = self.select_resource_cleanup(old);
        let cleanup_actions = cleanup_steps(&selection.images, &selection.placements)?;
        if predicted != old
            && (self.resources.lookup(old)?.is_visible()
                || self.intents.values().any(|spec| spec.resource == old))
        {
            let placements = self.intents.values().filter(|spec| spec.resource == old).count();
            let rebuild_placements = self
                .intents
                .iter()
                .filter(|(id, spec)| spec.resource == old && !self.deleting_placements.contains(id))
                .count();
            let other_placements =
                self.current.values().filter(|placement| placement.resource() != old).count();
            let projected_placements = other_placements.checked_add(placements).ok_or(
                KittyRecoveryError::Placement(TerminalPlacementError::PlacementLimitExceeded {
                    actual: usize::MAX,
                    maximum: self.placements.limits().max_placements,
                }),
            )?;
            if projected_placements > self.placements.limits().max_placements {
                return Err(KittyRecoveryError::Placement(
                    TerminalPlacementError::PlacementLimitExceeded {
                        actual: projected_placements,
                        maximum: self.placements.limits().max_placements,
                    },
                ));
            }
            self.placements.validate_ids_available(rebuild_placements)?;
            self.images.validate_upload(predicted, requested)?;
            let transfer = transfer_chunk_count_for_bytes(
                predicted,
                requested,
                input.bytes,
                self.limits.transfer,
            )?;
            let replacement_actions = transfer.checked_add(placements).ok_or(
                KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                },
            )?;
            let actions = cleanup_actions.checked_add(replacement_actions).ok_or(
                KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                },
            )?;
            self.ensure_action_capacity(actions)?;
        }
        let plans = Self::build_cleanup(selection, None, false)?;
        Ok((old, requested_formats, plans, predicted))
    }

    pub(in crate::kitty::recovery) fn ensure_action_capacity(
        &self,
        additional: usize,
    ) -> Result<(), KittyRecoveryError> {
        let existing = self.cleanup.iter().map(|work| work.plan.remaining()).sum::<usize>();
        let actions =
            existing.checked_add(additional).ok_or(KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: self.limits.max_actions,
            })?;
        if actions > self.limits.max_actions {
            return Err(KittyRecoveryError::ActionLimitExceeded {
                actions,
                maximum: self.limits.max_actions,
            });
        }
        Ok(())
    }

    pub(in crate::kitty::recovery) fn resource_cleanup(
        &mut self,
        resource: GraphicsResourceKey,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<Vec<CleanupWork>, KittyRecoveryError> {
        let selection = self.select_resource_cleanup(resource);
        let steps = cleanup_steps(&selection.images, &selection.placements)?;
        self.ensure_action_capacity(steps)?;
        Self::build_cleanup(selection, replacement, remove_intents)
    }

    pub(in crate::kitty::recovery) fn select_resource_cleanup(
        &mut self,
        resource: GraphicsResourceKey,
    ) -> CleanupSelection {
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        let placements = self.placements.placements(&self.images).collect::<Vec<_>>();
        CleanupSelection { images, placements }
    }

    pub(in crate::kitty::recovery) fn build_cleanup(
        selection: CleanupSelection,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<Vec<CleanupWork>, KittyRecoveryError> {
        let mut work = Vec::new();
        for image in selection.images {
            let plan = KittyDeletePlan::for_image(image, selection.placements.iter().copied())
                .map_err(map_cleanup_error)?;
            work.push(CleanupWork {
                plan,
                placement: None,
                resource: Some(image.resource()),
                replacement,
                remove_intents,
            });
        }
        Ok(work)
    }

    pub(in crate::kitty::recovery) fn queue_cleanup(&mut self, work: Vec<CleanupWork>) {
        self.cleanup.extend(work);
    }

    pub(in crate::kitty::recovery) fn retire_transmissions(
        &mut self,
        resource: GraphicsResourceKey,
    ) {
        self.transmitted.retain(|token| token.key.resource() != resource);
    }

    pub(in crate::kitty::recovery) fn finish_resource_cleanup(
        &mut self,
        resource: GraphicsResourceKey,
        replacement: Option<GraphicsResourceKey>,
        remove_intents: bool,
    ) -> Result<(), KittyRecoveryError> {
        self.retire_transmissions(resource);
        self.reclaim_resource_residencies(resource);
        self.requested_formats.remove(&resource);
        self.current.retain(|_, placement| placement.resource() != resource);
        if remove_intents {
            self.intents.retain(|_, spec| spec.resource != resource);
            self.pending_replacements.remove(&resource);
            self.retiring_resources.remove(&resource);
            return Ok(());
        }
        if let Some(replacement) = replacement {
            if let Err(error) = self.rebuild_resource(replacement) {
                self.retiring_resources.insert(resource);
                self.pending_replacements.insert(resource, replacement);
                return Err(error);
            }
            self.pending_replacements.remove(&resource);
        }
        self.retiring_resources.remove(&resource);
        Ok(())
    }

    pub(in crate::kitty::recovery) fn reclaim_resource_residencies(
        &mut self,
        resource: GraphicsResourceKey,
    ) {
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        for image in images {
            let _ = self.images.remove(image);
        }
    }

    pub(in crate::kitty::recovery) fn mark_resource_lost(&mut self, resource: GraphicsResourceKey) {
        self.retire_transmissions(resource);
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
            .collect::<Vec<_>>();
        for image in images {
            let _ = self.images.mark_lost(image);
        }
    }

    pub(in crate::kitty::recovery) fn rebuild_resource(
        &mut self,
        resource: GraphicsResourceKey,
    ) -> Result<(), KittyRecoveryError> {
        let metadata = self.resources.lookup(resource)?;
        let has_intent = self.intents.values().any(|spec| spec.resource == resource);
        if !metadata.is_visible() && !has_intent {
            return Ok(());
        }
        let format = kitty_format(metadata.format())?;
        let image = self.ensure_residency_internal(resource, format, false)?;
        let intents = self
            .intents
            .iter()
            .filter(|(id, spec)| {
                spec.resource == resource
                    && !self.deleting_placements.contains(id)
                    && !self.current.contains_key(id)
            })
            .map(|(id, spec)| (*id, *spec))
            .collect::<Vec<_>>();
        for (id, spec) in intents {
            let placement = self.placements.create(
                &self.images,
                TerminalPlacementSpec {
                    image,
                    geometry: spec.geometry,
                    crop: spec.crop,
                    z_index: spec.z_index,
                },
            )?;
            self.current.insert(id, placement);
        }
        Ok(())
    }

    pub(in crate::kitty::recovery) fn ensure_not_closed(&self) -> Result<(), KittyRecoveryError> {
        if self.state == KittyRecoveryState::Closed {
            Err(KittyRecoveryError::Closed)
        } else {
            Ok(())
        }
    }

    pub(in crate::kitty::recovery) fn check_generation(
        &self,
        generation: &ProbeGeneration,
    ) -> Result<(), KittyRecoveryError> {
        if &self.generation != generation
            || self.images.session_generation() != generation.session()
            || self.placements.session_generation() != generation.session()
        {
            return Err(KittyRecoveryError::SessionMismatch {
                expected: self.generation.clone(),
                actual: generation.clone(),
            });
        }
        Ok(())
    }

    pub(in crate::kitty::recovery) fn check_session<IO, PLATFORM>(
        &self,
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        Self::ensure_live_session(session)?;
        self.check_generation(session.probe_generation())
    }

    pub(in crate::kitty::recovery) fn ensure_live_session<IO, PLATFORM>(
        session: &TerminalSession<IO, PLATFORM>,
    ) -> Result<(), KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        if !session.is_active() {
            return Err(KittyRecoveryError::Session(SessionError::InvalidState {
                operation: crate::Operation::Write,
                state: session.state(),
            }));
        }
        Ok(())
    }

    pub(in crate::kitty::recovery) fn ensure_mutation(
        &self,
        operation: KittyRecoveryOperation,
    ) -> Result<(), KittyRecoveryError> {
        self.ensure_not_closed()?;
        if self.state == KittyRecoveryState::Closing
            || (self.state == KittyRecoveryState::RecoveryPending
                && operation != KittyRecoveryOperation::Reset)
        {
            return Err(KittyRecoveryError::InvalidState { operation, state: self.state });
        }
        Ok(())
    }

    pub(in crate::kitty::recovery) fn mark_recovery_pending(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        self.state = KittyRecoveryState::RecoveryPending;
    }

    pub(in crate::kitty::recovery) fn write_cleanup_next<IO, PLATFORM>(
        &mut self,
        session: &mut TerminalSession<IO, PLATFORM>,
    ) -> Result<Option<bool>, KittyRecoveryError>
    where
        IO: TerminalIo,
        PLATFORM: TerminalPlatform,
    {
        let Some(work) = self.cleanup.first_mut() else {
            return Ok(None);
        };
        let result = work.plan.write_current(session, &mut self.images, &mut self.placements);
        let completed = match result {
            Ok(written) => written,
            Err(error) => {
                if matches!(error, KittyDeleteError::Session(SessionError::OutputFenced)) {
                    self.mark_recovery_pending();
                }
                return Err(map_cleanup_error(error));
            }
        };
        if !completed {
            return Ok(Some(false));
        }
        if !self.cleanup[0].plan.is_complete() {
            return Ok(Some(true));
        }
        let work = self.cleanup.remove(0);
        if let Some(id) = work.placement {
            self.deleting_placements.remove(&id);
            self.intents.remove(&id);
            self.current.remove(&id);
            self.transmitted_placements.remove(&id);
        }
        if let Some(resource) = work.resource {
            let still_pending =
                self.cleanup.iter().any(|pending| pending.resource == Some(resource));
            if !still_pending {
                self.finish_resource_cleanup(resource, work.replacement, work.remove_intents)?;
            }
        }
        Ok(Some(true))
    }

    pub(in crate::kitty::recovery) fn invalidate_actions(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        if self.state == KittyRecoveryState::Ready {
            self.state = KittyRecoveryState::Uploading;
        }
    }
}
