use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use super::super::model::{KITTY_CURSOR_RESTORE, KITTY_CURSOR_SAVE};
use super::super::model::{KittyFramePlacement, KittyFramePlan, KittyFrameResource};
use super::super::validation::{
    KittyFramePlanError, KittyFramePlanErrorKind, absolute_cursor_position, check_encoded_budget,
    lower_plan_placement, resource_identity, supports_in_place_update,
};
use super::uploads::{KittyPreparedUploads, transfer_payload};
use super::{KittyFrameBridge, KittyUploadSlots};
use crate::kitty_crop::KittyCropResult;
use crate::kitty_delete::KittyDeletePlan;
use crate::kitty_geometry::assemble_kitty_geometry;
use crate::kitty_placeholder::{PlaceholderRect, encode_placeholder_cells};
use crate::{
    GraphicsContentHash, GraphicsDimensions, GraphicsEncoding, GraphicsResourceId,
    GraphicsResourceInput, GraphicsResourceKey, GraphicsResourceKind, KittyCursorMovement,
    KittyField, KittyFormat, KittyFrameEnvelope, KittyGraphicsCapabilities, KittyStackingBounds,
    KittyStackingEntry, KittyStackingKind, KittyTransferFrame, TerminalImageResidency,
    TerminalPlacementGeometry, TerminalPlacementSpec, TerminalTextGeometryCapabilities,
    TransferLimits,
};
use crate::{KittyImageId, KittyTempFile, TransferMedia};

impl KittyFrameBridge {
    /// Build a `t=t` transfer for one resource, or `None` when the file cannot be made or the
    /// terminal still has too many files to read.
    fn temp_file_transfer(
        &self,
        resource: &KittyFrameResource,
        image_id: KittyImageId,
    ) -> Option<KittyTransferFrame> {
        let has_room =
            self.temp_files.lock().unwrap_or_else(std::sync::PoisonError::into_inner).has_room();
        if !has_room {
            return None;
        }
        let object = KittyTempFile::create(&self.image_color_space.encode(&resource.rgba)).ok()?;
        let transfer = KittyTransferFrame::temp_file(&object, resource.width, resource.height)
            .and_then(|frame| frame.with_image_id(image_id))
            .ok()?;
        self.temp_files.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(object);
        Some(transfer)
    }
}

impl KittyFrameBridge {
    #[expect(
        clippy::too_many_lines,
        reason = "The bounded candidate builder keeps resource, crop, placement, and envelope ordering atomic."
    )]
    pub(super) fn prepare_supported(
        &mut self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyGraphicsCapabilities>,
        maximum_encoded_bytes: usize,
        uploads: Option<&KittyPreparedUploads>,
    ) -> Result<KittyFrameEnvelope, KittyFramePlanError> {
        let geometry = geometry.ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::StaleGeneration,
                "Kitty frame geometry proof is missing",
            )
        })?;
        let graphics = graphics.ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::StaleGeneration,
                "Kitty frame graphics proof is missing",
            )
        })?;
        self.resize_generation = plan.geometry.resize_generation;
        // Placeholder cells name the image and placement they show. Moving a placement under
        // them would need those cells written again, so that route keeps delete and place.
        let allow_in_place_update =
            supports_in_place_update(plan, graphics) && !self.placement_mode.is_placeholder();
        let cells_changed = self.last_cell_bytes.as_deref() != Some(cell_bytes);
        // Kitty frees every uploaded image and drops every placement when the
        // screen is erased, so a clearing repaint goes first, the terminal
        // state is forgotten without delete commands, and every image is
        // uploaded again after the clear and before its placement.
        let clears_screen = cells_changed && clears_screen(cell_bytes);
        let mut envelope =
            self.envelope(if clears_screen { cell_bytes.to_vec() } else { Vec::new() });
        if clears_screen {
            self.forget_terminal_images()?;
        }
        let placeholder = self.placement_mode.is_placeholder();
        // An erase already emptied the cells earlier placements held.
        let rects_before =
            if placeholder && !clears_screen { self.placeholder_rects() } else { Vec::new() };
        let mut desired_resources = BTreeMap::<(u64, u64), &KittyFrameResource>::new();
        let mut desired_resource_ids = std::collections::BTreeSet::new();
        let resident_resource_keys = self.admit_frame_resources(plan);
        for resource in &plan.resources {
            if !desired_resource_ids.insert(resource.id) {
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::InvalidInput,
                    "Kitty frame resource identities must be unique per application id",
                ));
            }
            if resident_resource_keys.contains(&(resource.id, resource.generation)) {
                desired_resources.insert((resource.id, resource.generation), resource);
            }
        }
        self.retire_missing_resources(&desired_resources, &mut envelope)?;
        let mut resource_images = BTreeMap::<(u64, u64), TerminalImageResidency>::new();
        for ((id, generation), resource) in &desired_resources {
            let hash = uploads.and_then(|uploads| uploads.hash((*id, *generation)));
            let key = self.admit_resource(*id, *generation, resource, hash)?;
            let image = self.images.upload(key, KittyFormat::Rgba).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::LimitExceeded, error.to_string())
            })?;
            resource_images.insert((*id, *generation), image);
        }

        let mut desired =
            BTreeMap::<u64, (KittyFramePlacement, TerminalImageResidency, KittyCropResult)>::new();
        let mut stack_entries = Vec::new();
        for placement in &plan.placements {
            let Some(visible) = placement.visible_destination else { continue };
            if !resident_resource_keys
                .contains(&(placement.resource_id, placement.resource_generation))
            {
                continue;
            }
            let image = resource_images
                .get(&(placement.resource_id, placement.resource_generation))
                .copied()
                .ok_or_else(|| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        "Kitty frame placement references an unknown resource generation",
                    )
                })?;
            let resource = desired_resources
                .get(&(placement.resource_id, placement.resource_generation))
                .copied()
                .ok_or_else(|| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        "Kitty frame placement resource disappeared",
                    )
                })?;
            let result = lower_plan_placement(plan, placement, resource, geometry)?;
            let entry = KittyStackingEntry::from_stacking(
                placement.id,
                KittyStackingKind::Image,
                placement.z_index,
                placement.source_order,
                placement.source_order,
                placement.alpha,
                KittyStackingBounds::new(
                    result.footprint.x,
                    result.footprint.y,
                    result.footprint.columns,
                    result.footprint.rows,
                ),
            )
            .with_text_layer(placement.text_layer);
            stack_entries.push(entry);
            desired.insert(placement.id, (*placement, image, result));
            let _ = visible;
        }
        let stacking = if stack_entries
            .iter()
            .all(|entry| entry.kind.is_image() && entry.cell_background.is_absent())
        {
            crate::kitty_stacking::lower_kitty_image_only_stacking(stack_entries)
        } else {
            crate::lower_kitty_stacking(stack_entries)
        }
        .map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;

        if allow_in_place_update {
            self.rebind_placements(&desired, &mut envelope)?;
        }
        let existing_ids = self.placement_tokens.keys().copied().collect::<Vec<_>>();
        for id in existing_ids {
            if !desired.contains_key(&id) {
                self.delete_current(id, &mut envelope)?;
            }
        }

        let mut transfer_images = BTreeMap::<(u64, u64), TerminalImageResidency>::new();
        for ((id, generation), image) in &resource_images {
            if !image.is_confirmed() {
                transfer_images.insert((*id, *generation), *image);
            }
        }
        let mut placement_commands = Vec::new();
        let mut placeholder_cells = Vec::new();
        let mut tint_sources = Vec::new();
        for entry in stacking.entries() {
            let Some((placement, image, result)) = desired.get(&entry.identity).copied() else {
                continue;
            };
            let changed =
                !self.placement_matches(placement.id, image, result, entry.effective_z_index());
            let token = self.upsert_placement(
                placement,
                image,
                result,
                entry.effective_z_index(),
                allow_in_place_update,
                &mut envelope,
            )?;
            let mut command = assemble_kitty_geometry(
                token,
                result,
                geometry,
                Some(graphics),
                plan.geometry.session_generation,
            )
            .map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?
            .ok_or_else(|| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    "Kitty geometry proof was not usable for a supported frame",
                )
            })?
            .with_field(KittyField::CursorMovement(KittyCursorMovement::Stay));
            if placeholder {
                // A virtual placement has no screen position, offset or layer:
                // the placeholder cells carry them.
                command.fields.retain(|field| {
                    !matches!(
                        field,
                        KittyField::OffsetX(_) | KittyField::OffsetY(_) | KittyField::ZIndex(_)
                    )
                });
                command = command.with_field(KittyField::VirtualPlacement);
            } else if result.shows_at_source_size() {
                command
                    .fields
                    .retain(|field| !matches!(field, KittyField::Columns(_) | KittyField::Rows(_)));
            }
            self.placement_geometry.insert(placement.id, result);
            if placeholder {
                tint_sources.push((entry.key(), result, placement));
                if changed || cells_changed {
                    let cells = PlaceholderRect::of(result.footprint)
                        .and_then(|rect| {
                            encode_placeholder_cells(
                                token.image_id().get(),
                                token.id().get(),
                                rect,
                                self.placeholder_backdrop.as_deref(),
                            )
                        })
                        .map_err(|reason| {
                            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, reason)
                        })?;
                    // Every cell of the footprint may hold text of its own.
                    if !cells.is_empty() {
                        placeholder_cells.push((entry.key(), cells));
                    }
                }
                if changed || clears_screen {
                    placement_commands.push((entry.key(), Vec::new(), command));
                }
            } else if changed || clears_screen {
                let cursor = absolute_cursor_position(result.footprint)?;
                placement_commands.push((entry.key(), cursor, command));
            }
        }

        let mut upload_slots = KittyUploadSlots::default();
        let mut encoded_upload_bytes = 0_usize;
        for ((id, generation), image) in transfer_images {
            let resource = desired_resources.get(&(id, generation)).copied().ok_or_else(|| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    "Kitty transfer resource disappeared",
                )
            })?;
            upload_slots.reserve()?;
            let transfer = (|| -> Result<KittyTransferFrame, KittyFramePlanError> {
                // The file holds raw pixels, so no zlib pass; any failure falls back to the
                // in-band chunked transfer below.
                if graphics.transfer.supports(TransferMedia::TemporaryFile) {
                    if let Some(transfer) = self.temp_file_transfer(resource, image.image_id()) {
                        return Ok(transfer);
                    }
                }
                let prepared = uploads.and_then(|uploads| {
                    uploads.payload(self.image_color_space, &graphics.encoding, (id, generation))
                });
                let built;
                let payload = if let Some(payload) = prepared {
                    payload
                } else {
                    built = transfer_payload(self.image_color_space, &graphics.encoding, resource)
                        .map_err(|error| {
                            KittyFramePlanError::new(
                                KittyFramePlanErrorKind::Framing,
                                error.to_string(),
                            )
                        })?;
                    &built
                };
                let transfer = KittyTransferFrame::new(
                    payload,
                    TransferLimits::default_for(crate::TransferMedia::Chunked),
                )?
                .with_image_id(image.image_id())
                .map_err(KittyFramePlanError::from)?;
                encoded_upload_bytes += transfer.as_bytes().len();
                check_encoded_budget(
                    encoded_upload_bytes,
                    maximum_encoded_bytes.min(super::budget::MAX_FRAME_ENCODED_UPLOAD_BYTES),
                )?;
                Ok(transfer)
            })();
            upload_slots.release();
            let transfer = transfer?;
            envelope = envelope.with_transfer(&transfer);
            self.images.confirm(image).map_err(|error| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    error.to_string(),
                )
            })?;
        }
        placement_commands.sort_by_key(|(key, _, _)| *key);
        let has_placements = !placement_commands.is_empty() && !placeholder;
        if clears_screen {
            self.last_cell_bytes = Some(cell_bytes.to_vec());
        }
        if has_placements {
            // Absolute CSI positioning changes the cursor.  DECSC/DECRC
            // brackets the batch while C=1 suppresses Kitty's own movement.
            envelope.push_graphics(KITTY_CURSOR_SAVE);
        }
        for (_, cursor, command) in placement_commands {
            envelope.push_graphics(cursor);
            envelope.push_command(&command).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        }
        if has_placements {
            envelope.push_graphics(KITTY_CURSOR_RESTORE);
        }
        let desired_resource_keys = resource_images
            .values()
            .map(|image| resource_identity(image.resource()))
            .collect::<BTreeSet<_>>();
        self.cleanup_unreferenced_images(&desired_resource_keys, &mut envelope)?;
        let (untint, tint) =
            self.retint(tint_sources, &desired_resources, cells_changed, clears_screen);
        envelope.push_cells_after_graphics(untint);
        if cells_changed && !clears_screen {
            envelope.push_cells_after_graphics(cell_bytes);
            self.last_cell_bytes = Some(cell_bytes.to_vec());
        }
        self.push_placeholder_cells(&mut envelope, &rects_before, placeholder_cells, tint);
        Ok(envelope)
    }

    /// Drop all placement and image residency without emitting deletes: the
    /// terminal has already freed them on a full-screen erase.
    fn forget_terminal_images(&mut self) -> Result<(), KittyFramePlanError> {
        let stale_error = |error: String| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::StaleGeneration, error)
        };
        let tokens = std::mem::take(&mut self.placement_tokens);
        self.placement_geometry.clear();
        for token in tokens.into_values() {
            self.placements.delete(token).map_err(|error| stale_error(error.to_string()))?;
        }
        #[expect(
            clippy::needless_collect,
            reason = "the loop mutates the ledger that `residencies` borrows"
        )]
        let images = self.images.residencies().collect::<Vec<_>>();
        for image in images {
            let lost = if image.is_lost() {
                image
            } else {
                self.images.mark_lost(image).map_err(|error| stale_error(error.to_string()))?
            };
            let _ = self.images.remove(lost);
        }
        Ok(())
    }

    fn admit_resource(
        &mut self,
        id: u64,
        generation: u64,
        resource: &KittyFrameResource,
        hash: Option<GraphicsContentHash>,
    ) -> Result<GraphicsResourceKey, KittyFramePlanError> {
        if let Some(key) = self.resource_keys.get(&(id, generation)).copied() {
            if key.format() == GraphicsEncoding::RawRgba
                && key.dimensions()
                    == (GraphicsDimensions { width: resource.width, height: resource.height })
                && self.resources.bytes(key).is_ok_and(|bytes| bytes == resource.rgba.as_slice())
            {
                return Ok(key);
            }
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::StaleGeneration,
                "Kitty frame resource changed without a new generation",
            ));
        }
        let resource_id = GraphicsResourceId::new(id).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::InvalidInput, error.to_string())
        })?;
        let input = GraphicsResourceInput::new(
            resource_id,
            GraphicsResourceKind::Media,
            GraphicsEncoding::RawRgba,
            resource.width,
            resource.height,
            &resource.rgba,
        );
        let has_old = self.resource_ids.contains(&id);
        let resources = Arc::make_mut(&mut self.resources);
        let key = if has_old {
            resources.replace_hashed(input, hash).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::InvalidInput, error.to_string())
            })?
        } else {
            resources.insert_hashed(input, hash).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::InvalidInput, error.to_string())
            })?
        };
        let _ = self.resource_keys.insert((id, generation), key);
        self.resource_ids.insert(id);
        Ok(key)
    }

    pub(super) fn retire_missing_resources(
        &mut self,
        desired: &BTreeMap<(u64, u64), &KittyFrameResource>,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let stale = self
            .resource_keys
            .keys()
            .copied()
            .filter(|key| !desired.contains_key(key))
            .collect::<Vec<_>>();
        let placement_ids_by_resource = self.placement_ids_by_resource();
        let mut retired_resources = Vec::new();
        for key in stale {
            let Some(old_resource) = self.resource_keys.get(&key).copied() else { continue };
            let old_identity = resource_identity(old_resource);
            for id in placement_ids_by_resource.get(&old_identity).into_iter().flatten().copied() {
                self.delete_current(id, envelope)?;
            }
            retired_resources.push(old_resource);
            if let Some(resource) = self.resource_keys.remove(&key) {
                let _ = Arc::make_mut(&mut self.resources).release(resource);
            }
            self.resource_ids.remove(&key.0);
        }
        self.retire_resource_images_grouped(&retired_resources, envelope)?;
        Ok(())
    }

    fn upsert_placement(
        &mut self,
        placement: KittyFramePlacement,
        image: TerminalImageResidency,
        result: KittyCropResult,
        z_index: i32,
        allow_in_place_update: bool,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<crate::TerminalPlacement, KittyFramePlanError> {
        let geometry = TerminalPlacementGeometry::new(
            result.footprint.x,
            result.footprint.y,
            result.footprint.columns,
            result.footprint.rows,
        );
        if let Some(current) = self.placement_tokens.get(&placement.id).copied() {
            if current.image().key() == image.key()
                && current.geometry() == geometry
                && current.crop() == Some(result.source)
                && current.z_index() == z_index
            {
                return Ok(current);
            }
            if current.image().key() != image.key() {
                // Application placement ids may be recycled by a virtualized
                // list. Retire the old terminal placement before binding the
                // id to its new image instead of leaving a stale placement.
                self.delete_current(placement.id, envelope)?;
                let token = self
                    .placements
                    .create(
                        &self.images,
                        TerminalPlacementSpec::new(image, geometry)
                            .with_crop(result.source)
                            .with_z_index(z_index),
                    )
                    .map_err(|error| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::Geometry,
                            error.to_string(),
                        )
                    })?;
                self.placement_tokens.insert(placement.id, token);
                self.placement_geometry.insert(placement.id, result);
                return Ok(token);
            }
            if !allow_in_place_update {
                self.delete_current(placement.id, envelope)?;
                let token = self
                    .placements
                    .create(
                        &self.images,
                        TerminalPlacementSpec::new(image, geometry)
                            .with_crop(result.source)
                            .with_z_index(z_index),
                    )
                    .map_err(|error| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::Geometry,
                            error.to_string(),
                        )
                    })?;
                self.placement_tokens.insert(placement.id, token);
                self.placement_geometry.insert(placement.id, result);
                return Ok(token);
            }
            let updated = self
                .placements
                .update(
                    &self.images,
                    current,
                    crate::TerminalPlacementUpdate {
                        geometry: Some(geometry),
                        crop: Some(Some(result.source)),
                        z_index: Some(z_index),
                        ..crate::TerminalPlacementUpdate::default()
                    },
                )
                .map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
            self.placement_tokens.insert(placement.id, updated);
            self.placement_geometry.insert(placement.id, result);
            return Ok(updated);
        }
        let token = self
            .placements
            .create(
                &self.images,
                TerminalPlacementSpec::new(image, geometry)
                    .with_crop(result.source)
                    .with_z_index(z_index),
            )
            .map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        self.placement_tokens.insert(placement.id, token);
        self.placement_geometry.insert(placement.id, result);
        Ok(token)
    }

    /// Hand each terminal placement whose id left the frame, or now names another image, to an
    /// id that shows the same image and has no placement of it yet.
    ///
    /// Ids follow paint order, which shifts whenever content scrolls in or out of view, while
    /// the images are addressed by content. Without this every scrolled image would be deleted
    /// under its old id and placed under a new one instead of moved.
    fn rebind_placements(
        &mut self,
        desired: &BTreeMap<u64, (KittyFramePlacement, TerminalImageResidency, KittyCropResult)>,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let shows = |tokens: &BTreeMap<u64, crate::TerminalPlacement>, id: &u64| {
            let token = tokens.get(id)?;
            let (_, image, _) = desired.get(id)?;
            (token.image().key() == image.key()).then_some(())
        };
        let mut free = BTreeMap::<(u64, u64), Vec<u64>>::new();
        for (id, token) in &self.placement_tokens {
            if shows(&self.placement_tokens, id).is_none() {
                free.entry(resource_identity(token.image().resource())).or_default().push(*id);
            }
        }
        if free.is_empty() {
            return Ok(());
        }
        let mut moves = Vec::new();
        for (id, (_, image, _)) in desired {
            if shows(&self.placement_tokens, id).is_some() {
                continue;
            }
            let source = free
                .get_mut(&resource_identity(image.resource()))
                .and_then(|ids| ids.iter().position(|from| from != id).map(|at| ids.remove(at)));
            if let Some(from) = source {
                moves.push((from, *id));
            }
        }
        // Every source is taken out before any target is written, so a chain of moves through
        // the same id cannot overwrite a placement that is still to be moved.
        let mut taken = Vec::with_capacity(moves.len());
        for (from, to) in moves {
            if let Some(token) = self.placement_tokens.remove(&from) {
                taken.push((to, token, self.placement_geometry.remove(&from)));
            }
        }
        for (to, token, geometry) in taken {
            // What the target id still holds is a placement of another image nobody took.
            self.delete_current(to, envelope)?;
            self.placement_tokens.insert(to, token);
            if let Some(geometry) = geometry {
                self.placement_geometry.insert(to, geometry);
            }
        }
        Ok(())
    }

    fn placement_matches(
        &self,
        id: u64,
        image: TerminalImageResidency,
        result: KittyCropResult,
        z_index: i32,
    ) -> bool {
        let geometry = TerminalPlacementGeometry::new(
            result.footprint.x,
            result.footprint.y,
            result.footprint.columns,
            result.footprint.rows,
        );
        self.placement_tokens.get(&id).is_some_and(|current| {
            self.placement_geometry.get(&id).copied() == Some(result)
                && current.image().key() == image.key()
                && current.geometry() == geometry
                && current.crop() == Some(result.source)
                && current.z_index() == z_index
        })
    }

    fn placement_ids_by_resource(&self) -> BTreeMap<(u64, u64), Vec<u64>> {
        let mut grouped = BTreeMap::new();
        for (id, placement) in &self.placement_tokens {
            grouped
                .entry(resource_identity(placement.image().resource()))
                .or_insert_with(Vec::new)
                .push(*id);
        }
        grouped
    }

    fn delete_current(
        &mut self,
        id: u64,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let Some(token) = self.placement_tokens.remove(&id) else {
            self.placement_geometry.remove(&id);
            return Ok(());
        };
        self.placement_geometry.remove(&id);
        let plan = KittyDeletePlan::for_placement(token).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        for command in plan.commands() {
            envelope.push_command(command).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        }
        self.placements.delete(token).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        Ok(())
    }

    fn cleanup_unreferenced_images(
        &mut self,
        desired_resource_keys: &BTreeSet<(u64, u64)>,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let used = self
            .placement_tokens
            .values()
            .map(|placement| placement.image().key())
            .collect::<std::collections::BTreeSet<_>>();
        let stale = self
            .images
            .residencies()
            .filter(|image| {
                !used.contains(&image.key())
                    && !desired_resource_keys.contains(&resource_identity(image.resource()))
            })
            .collect::<Vec<_>>();
        for image in stale {
            if image.is_confirmed() {
                let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
                for command in plan.commands() {
                    envelope.push_command(command).map_err(|error| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::Geometry,
                            error.to_string(),
                        )
                    })?;
                }
                let lost = self.images.mark_lost(image).map_err(|error| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        error.to_string(),
                    )
                })?;
                let _ = self.images.remove(lost);
                continue;
            }
            if let Ok(lost) = self.images.mark_lost(image) {
                let _ = self.images.remove(lost);
            }
        }
        Ok(())
    }

    pub(super) fn cleanup_all_images(
        &mut self,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let images = self.images.residencies().collect::<Vec<_>>();
        for image in images {
            let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
            for command in plan.commands() {
                envelope.push_command(command).map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
            }
            let lost = if image.is_lost() {
                image
            } else {
                self.images.mark_lost(image).map_err(|error| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        error.to_string(),
                    )
                })?
            };
            let _ = self.images.remove(lost);
        }
        Ok(())
    }

    fn retire_resource_images_grouped(
        &mut self,
        resources: &[GraphicsResourceKey],
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let resource_ids =
            resources.iter().map(|resource| resource_identity(*resource)).collect::<BTreeSet<_>>();
        let images = self
            .images
            .residencies()
            .filter(|image| resource_ids.contains(&resource_identity(image.resource())))
            .collect::<Vec<_>>();
        for image in images {
            let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
            for command in plan.commands() {
                envelope.push_command(command).map_err(|error| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
                })?;
            }
            let lost = if image.is_lost() {
                image
            } else {
                self.images.mark_lost(image).map_err(|error| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        error.to_string(),
                    )
                })?
            };
            let _ = self.images.remove(lost);
        }
        Ok(())
    }
}

/// Whether cell bytes erase the whole screen (ED 2 or ED 3), which removes Kitty placements.
fn clears_screen(cell_bytes: &[u8]) -> bool {
    cell_bytes.windows(4).any(|window| window == b"\x1b[2J" || window == b"\x1b[3J")
}
