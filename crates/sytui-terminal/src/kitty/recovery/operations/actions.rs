use super::super::*;
use super::protocol::{
    absolute_cursor_position, encode_transfer, kitty_format, placement_command,
    transfer_chunk_count,
};

impl KittyRecovery {
    pub(in crate::kitty::recovery) fn admit_visible_resources(
        &mut self,
    ) -> Result<(), KittyRecoveryError> {
        let visible = self
            .resources
            .visible_resources()
            .map(|metadata| (metadata.key(), kitty_format(metadata.format())))
            .collect::<Vec<_>>();
        for (resource, format) in visible {
            let format = format?;
            let key = TerminalImageResidencyKey::new(resource, format);
            let resident = self.images.lookup(key).is_ok_and(|image| !image.is_lost());
            if !resident {
                self.ensure_residency_internal(resource, format, false)?;
            }
        }
        Ok(())
    }

    pub(in crate::kitty::recovery) fn allocate_placement_id(
        &mut self,
    ) -> Result<KittyRecoveryPlacementId, KittyRecoveryError> {
        let id = KittyRecoveryPlacementId::new(self.next_placement)
            .ok_or(KittyRecoveryError::GenerationExhausted)?;
        self.next_placement =
            self.next_placement.checked_add(1).ok_or(KittyRecoveryError::GenerationExhausted)?;
        Ok(id)
    }

    pub(in crate::kitty::recovery) fn rebuild_plan(
        &self,
        session_generation: u64,
    ) -> Result<BTreeMap<GraphicsResourceKey, BTreeSet<KittyFormat>>, KittyRecoveryError> {
        let mut formats = BTreeMap::<GraphicsResourceKey, BTreeSet<KittyFormat>>::new();
        for metadata in self.resources.visible_resources() {
            let format = kitty_format(metadata.format())?;
            formats.entry(metadata.key()).or_default().insert(format);
        }
        for (resource, requested) in &self.requested_formats {
            if let Ok(metadata) = self.resources.lookup(*resource) {
                let expected = kitty_format(metadata.format())?;
                if requested.iter().any(|format| *format != expected) {
                    return Err(KittyRecoveryError::FormatMismatch {
                        encoding: metadata.format(),
                        requested: requested
                            .iter()
                            .copied()
                            .find(|format| *format != expected)
                            .unwrap_or(expected),
                    });
                }
                // An explicit residency request is a retained dependency even
                // when the resource is hidden. Unrequested hidden resources
                // stay absent and are uploaded only on demand.
                formats.entry(*resource).or_default().extend(requested.iter().copied());
            }
        }
        for (id, spec) in &self.intents {
            if self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&spec.resource)
            {
                continue;
            }
            let metadata = self.resources.lookup(spec.resource)?;
            let expected = kitty_format(metadata.format())?;
            if spec.format != expected {
                return Err(KittyRecoveryError::FormatMismatch {
                    encoding: metadata.format(),
                    requested: spec.format,
                });
            }
            formats.entry(spec.resource).or_default().insert(spec.format);
        }
        if session_generation <= self.session_generation() {
            return Err(KittyRecoveryError::SessionGenerationRollback {
                current: self.session_generation(),
                requested: session_generation,
            });
        }
        Ok(formats)
    }

    pub(in crate::kitty::recovery) fn build_ledgers(
        &self,
        session_generation: u64,
        formats: &BTreeMap<GraphicsResourceKey, BTreeSet<KittyFormat>>,
    ) -> Result<
        (
            TerminalImageResidencyLedger,
            TerminalPlacementLedger,
            BTreeMap<KittyRecoveryPlacementId, TerminalPlacement>,
        ),
        KittyRecoveryError,
    > {
        let mut images = TerminalImageResidencyLedger::with_limits_for_session(
            self.images.limits(),
            session_generation,
        )?;
        let mut placements = TerminalPlacementLedger::with_limits_for_session(
            self.placements.limits(),
            session_generation,
        )?;
        let mut image_tokens =
            BTreeMap::<(GraphicsResourceKey, KittyFormat), TerminalImageResidency>::new();
        for (resource, resource_formats) in formats {
            for format in resource_formats {
                let image = images.upload(*resource, *format)?;
                image_tokens.insert((*resource, *format), image);
            }
        }
        let mut current = BTreeMap::new();
        for (id, spec) in &self.intents {
            if self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&spec.resource)
            {
                continue;
            }
            let image = image_tokens.get(&(spec.resource, spec.format)).copied().ok_or(
                KittyRecoveryError::Residency(TerminalImageResidencyError::Missing {
                    key: crate::TerminalImageResidencyKey::new(spec.resource, spec.format),
                }),
            )?;
            let placement = placements.create(
                &images,
                TerminalPlacementSpec {
                    image,
                    geometry: spec.geometry,
                    crop: spec.crop,
                    z_index: spec.z_index,
                },
            )?;
            current.insert(*id, placement);
        }
        Ok((images, placements, current))
    }

    pub(in crate::kitty::recovery) fn prepare_actions(&mut self) -> Result<(), KittyRecoveryError> {
        if !self.pending.is_empty() {
            return Ok(());
        }
        let prepared = self.precompute_actions()?;
        let actions = prepared
            .into_iter()
            .map(|action| {
                let transfer = if action.transfer_chunks == 0 {
                    None
                } else {
                    Some(encode_transfer(&self.resources, action.image, self.limits.transfer)?)
                };
                let placement_commands = action
                    .placements
                    .into_iter()
                    .map(|(id, placement)| {
                        Ok((
                            id,
                            absolute_cursor_position(placement.geometry())?,
                            placement_command(placement)?,
                        ))
                    })
                    .collect::<Result<Vec<_>, KittyRecoveryError>>()?;
                Ok(RecoveryAction { image: action.image, transfer, placements: placement_commands })
            })
            .collect::<Result<Vec<_>, KittyRecoveryError>>()?;
        self.pending = actions;
        self.next_action = 0;
        Ok(())
    }

    pub(in crate::kitty::recovery) fn precompute_actions(
        &self,
    ) -> Result<Vec<PreparedAction>, KittyRecoveryError> {
        let mut grouped = BTreeMap::<
            TerminalImageResidencyKey,
            (TerminalImageResidency, usize, Vec<(KittyRecoveryPlacementId, TerminalPlacement)>),
        >::new();
        let mut actions = self.cleanup.iter().map(|work| work.plan.remaining()).sum::<usize>();
        for (id, placement) in &self.current {
            if self.transmitted_placements.contains(id)
                || self.deleting_placements.contains(id)
                || self.retiring_resources.contains(&placement.resource())
            {
                continue;
            }
            let image = placement.image();
            if image.is_lost() {
                continue;
            }
            actions = actions.checked_add(1).ok_or(KittyRecoveryError::ActionLimitExceeded {
                actions: usize::MAX,
                maximum: self.limits.max_actions,
            })?;
            let entry = grouped.entry(image.key()).or_insert((image, 0, Vec::new()));
            entry.2.push((*id, *placement));
        }
        for image in self.images.residencies() {
            if image.is_lost()
                || image.is_confirmed()
                || self.transmitted.contains(&TransmissionToken::new(image))
                || self.retiring_resources.contains(&image.resource())
                || !self.image_is_desired(image)
            {
                continue;
            }
            let chunks = transfer_chunk_count(&self.resources, image, self.limits.transfer)?;
            actions =
                actions.checked_add(chunks).ok_or(KittyRecoveryError::ActionLimitExceeded {
                    actions: usize::MAX,
                    maximum: self.limits.max_actions,
                })?;
            let entry = grouped.entry(image.key()).or_insert((image, 0, Vec::new()));
            entry.1 = chunks;
        }
        if actions > self.limits.max_actions {
            return Err(KittyRecoveryError::ActionLimitExceeded {
                actions,
                maximum: self.limits.max_actions,
            });
        }
        Ok(grouped
            .into_values()
            .map(|(image, transfer_chunks, placements)| PreparedAction {
                image,
                transfer_chunks,
                placements,
            })
            .collect())
    }

    pub(in crate::kitty::recovery) fn image_is_desired(
        &self,
        image: TerminalImageResidency,
    ) -> bool {
        self.image_is_desired_except(image, None)
    }

    pub(in crate::kitty::recovery) fn image_is_desired_except(
        &self,
        image: TerminalImageResidency,
        ignored_placement: Option<KittyRecoveryPlacementId>,
    ) -> bool {
        self.resources.lookup(image.resource()).is_ok_and(GraphicsResourceMetadata::is_visible)
            || self
                .requested_formats
                .get(&image.resource())
                .is_some_and(|formats| formats.contains(&image.format()))
            || self.intents.iter().any(|(id, spec)| {
                Some(*id) != ignored_placement
                    && !self.deleting_placements.contains(id)
                    && spec.resource == image.resource()
                    && spec.format == image.format()
            })
    }

    pub(in crate::kitty::recovery) fn finalize_close(&mut self) {
        self.pending.clear();
        self.next_action = 0;
        self.transmitted.clear();
        self.transmitted_placements.clear();
        self.cleanup.clear();
        self.deleting_placements.clear();
        self.retiring_resources.clear();
        self.pending_replacements.clear();
        self.current.clear();
        self.intents.clear();
        self.images.reset();
        self.placements.reset();
        self.state = KittyRecoveryState::Closed;
    }
}
