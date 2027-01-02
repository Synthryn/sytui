//! Bridge output for terminals with proven Kitty support: transfers and clears.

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
use super::placeholder_cells::PlaceholderPlacement;
use super::uploads::KittyPreparedUploads;
use super::{KittyFrameBridge, KittyUploadSlots};
use crate::kitty_crop::KittyCropResult;
use crate::kitty_delete::KittyDeletePlan;
use crate::kitty_geometry::assemble_kitty_geometry;
use crate::kitty_placeholder::{PlaceholderRect, TouchedCells};
use crate::{
    GraphicsContentHash, GraphicsDimensions, GraphicsEncoding, GraphicsResourceId,
    GraphicsResourceInput, GraphicsResourceKey, GraphicsResourceKind, KITTY_SIGN_OF_LIFE_QUERY,
    KittyAction, KittyCommand, KittyCursorMovement, KittyField, KittyFormat, KittyFrameEnvelope,
    KittyProbeCapabilities, KittyQuiet, KittyStackingBounds, KittyStackingEntry, KittyStackingKey,
    KittyStackingKind, KittyStackingPlan, KittyTransferFrame, TerminalImageResidency,
    TerminalPlacement, TerminalPlacementGeometry, TerminalPlacementSpec,
    TerminalTextGeometryCapabilities, TransferLimits,
};
use crate::{KittyQueryId, KittyTempFile};

mod frame_edit;
mod placements;

pub(super) use frame_edit::{PlannedEdit, Region, ScreenCell, first_cells};
pub(super) use placements::push_frees;

/// The command that places `token`, with every key its geometry gives.
fn placement_command(
    token: TerminalPlacement,
    result: KittyCropResult,
    geometry: &TerminalTextGeometryCapabilities,
    graphics: &KittyProbeCapabilities,
) -> Result<KittyCommand, KittyFramePlanError> {
    let command = assemble_kitty_geometry(
        token,
        result,
        geometry,
        Some(graphics),
        token.session_generation(),
    )
    .map_err(|error| {
        KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
    })?
    .ok_or_else(|| {
        KittyFramePlanError::new(
            KittyFramePlanErrorKind::StaleGeneration,
            "Kitty geometry proof was not usable for a supported frame",
        )
    })?;
    // No answer for each success: one per frame shows the terminal is working, and
    // refusals still arrive.
    Ok(command
        .with_field(KittyField::CursorMovement(KittyCursorMovement::Stay))
        .with_field(KittyField::Quiet(KittyQuiet::SuppressSuccess)))
}

/// The command that places `token` on the screen: at its own size with pixel offsets, or scaled
/// to whole cells without any. Kitty and Ghostty size a placement with both differently.
pub(super) fn direct_placement(
    token: TerminalPlacement,
    result: KittyCropResult,
    geometry: &TerminalTextGeometryCapabilities,
    graphics: &KittyProbeCapabilities,
) -> Result<KittyCommand, KittyFramePlanError> {
    let mut command = placement_command(token, result, geometry, graphics)?;
    let own_size = result.shows_at_source_size();
    command.fields.retain(|field| match field {
        // A moving box sends one of these for every image in it, so the source offsets that say
        // nothing stay out: Kitty's default is zero.
        KittyField::Columns(_)
        | KittyField::Rows(_)
        | KittyField::SourceX(0)
        | KittyField::SourceY(0) => !own_size,
        KittyField::OffsetX(_) | KittyField::OffsetY(_) => own_size,
        _ => true,
    });
    Ok(command)
}

/// Per-frame inputs and decisions shared by the steps that build a supported frame.
struct SupportedFrame<'a> {
    plan: &'a KittyFramePlan,
    geometry: &'a TerminalTextGeometryCapabilities,
    graphics: &'a KittyProbeCapabilities,
    allow_in_place_update: bool,
    clears_screen: bool,
}

/// Which resources a frame holds and which surfaces it leaves out.
struct Admission {
    resident: BTreeSet<(u64, u64)>,
    /// Source orders of the surfaces without a placement.
    deferred: BTreeSet<u64>,
    /// The images to edit, where that is settled already.
    edits: Option<BTreeMap<(u64, u64), PlannedEdit>>,
}

/// Resources admitted for one frame, keyed by application id and generation.
struct StagedResources<'p> {
    retired: Vec<crate::KittyCommand>,
    resident: BTreeSet<(u64, u64)>,
    deferred: BTreeSet<u64>,
    desired: BTreeMap<(u64, u64), &'p KittyFrameResource>,
    images: BTreeMap<(u64, u64), TerminalImageResidency>,
    /// Images that take a new resource's pixels by edit, with the rectangles to write.
    edits: BTreeMap<(u64, u64), Vec<Region>>,
}

type DesiredPlacements =
    BTreeMap<u64, (KittyFramePlacement, TerminalImageResidency, KittyCropResult)>;

/// Commands and cell bytes produced while placing the frame's images in paint order.
#[derive(Default)]
struct PlacedImages {
    commands: Vec<(KittyStackingKey, Vec<u8>, KittyCommand)>,
    placeholders: Vec<PlaceholderPlacement>,
    tint_sources: Vec<(KittyStackingKey, KittyCropResult, KittyFramePlacement)>,
}

impl KittyFrameBridge {
    /// Build a `t=t` transfer for one resource, or `None` when the file cannot be made.
    fn temp_file_transfer(
        &self,
        resource: &KittyFrameResource,
        image_id: KittyQueryId,
    ) -> Option<KittyTransferFrame> {
        let object = KittyTempFile::create(&self.image_color_space.encode(&resource.rgba)).ok()?;
        let transfer = KittyTransferFrame::temp_file(&object, resource.width, resource.height)
            .and_then(|frame| frame.with_image_id(image_id))
            .ok()?;
        self.temp_files.lock().unwrap_or_else(std::sync::PoisonError::into_inner).retain(object);
        Some(transfer)
    }
}

impl KittyFrameBridge {
    pub(super) fn prepare_supported(
        &mut self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyProbeCapabilities>,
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
        // Read before anything changes: the cells were composed for this answer.
        let late = self.waits_for(plan).then(|| self.late_photographs(plan));
        let moves_ahead = self.moves_ahead(plan);
        let resized = self.resize_generation != plan.geometry.resize_generation;
        self.resize_generation = plan.geometry.resize_generation;
        // Placeholder cells name the image and placement they show. Moving a placement under
        // them would need those cells written again, so that route keeps delete and place.
        let allow_in_place_update =
            supports_in_place_update(plan, graphics) && !self.placement_mode.is_placeholder();
        let cells_changed = self.last_cell_bytes.as_deref() != Some(cell_bytes);
        // Kitty and Ghostty drop every placement and free its image data when the screen is
        // erased (Konsole keeps the data), so a clearing repaint goes first, the terminal state
        // is forgotten without delete commands, and every image is uploaded again after the clear
        // and before its placement.
        let clears_screen = cells_changed && clears_screen(cell_bytes);
        let mut envelope = self.start_envelope(cell_bytes, resized, clears_screen)?;
        let placeholder = self.placement_mode.is_placeholder();
        // An erase already emptied the cells earlier placements held.
        let shown_before =
            if placeholder && !clears_screen { self.shown_placeholders() } else { Vec::new() };
        let frame =
            SupportedFrame { plan, geometry, graphics, allow_in_place_update, clears_screen };
        // A changed surface is edited in place where the terminal proved it can, and where the
        // images it holds are still there to edit.
        let allow_frame_edit = graphics.supports_frame_edit() && !placeholder && !clears_screen;

        // The bytes go out as uploads, cells, new placements, then deletes, so what is on screen
        // stays until its replacement is there. Placement ids are never reused, which keeps a
        // late delete from hitting a new put.
        let mut deletes = Vec::new();
        let admission = self.admit_frame(
            &frame,
            late.clone(),
            uploads,
            allow_frame_edit,
            &mut envelope,
            &mut deletes,
        )?;
        let Some(admission) = admission else {
            push_frees(&deletes, &mut envelope)?;
            return Ok(envelope);
        };
        let staged = self.stage_resources(
            plan,
            admission,
            uploads,
            allow_frame_edit,
            (!resized).then_some(plan),
            &mut deletes,
        )?;
        let (desired, stacking) = self.plan_placements(&frame, &staged, &mut deletes)?;
        let mut placed = self.place_images(&frame, &desired, &stacking, &mut deletes)?;
        envelope =
            self.upload_transfers(&frame, &staged, uploads, maximum_encoded_bytes, envelope)?;

        placed.tint_sources.sort_by_key(|(key, _, _)| *key);
        let (untint, tint) =
            self.retint(&placed.tint_sources, &staged.desired, cells_changed, clears_screen);
        envelope.push_cells_after_graphics(untint);
        if cells_changed && !clears_screen {
            envelope.push_cells_after_graphics(cell_bytes);
        }
        if cells_changed || clears_screen {
            self.last_cell_bytes = Some(cell_bytes.to_vec());
        }

        placed.commands.sort_by_key(|(key, _, _)| *key);
        let has_puts = !placed.commands.is_empty();
        let has_placements = has_puts && !placeholder;
        if has_placements {
            // Absolute CSI positioning changes the cursor.  DECSC/DECRC
            // brackets the batch while C=1 suppresses Kitty's own movement.
            envelope.push_graphics(KITTY_CURSOR_SAVE);
        }
        for (_, cursor, command) in placed.commands {
            envelope.push_graphics(cursor);
            envelope.push_command(&command).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        }
        if has_placements {
            envelope.push_graphics(KITTY_CURSOR_RESTORE);
        }
        let touched = TouchedCells::in_frame(cell_bytes, cells_changed, clears_screen);
        let placeholder_cells =
            self.encode_touched_placeholders(&placed.placeholders, &shown_before, touched)?;
        self.push_placeholder_cells(&mut envelope, &shown_before, placeholder_cells, tint);
        // Answered after every command before it. Nothing comes back through tmux.
        if has_puts && !self.tmux_passthrough {
            envelope.push_graphics(KITTY_SIGN_OF_LIFE_QUERY);
        }

        let desired_resource_keys = staged
            .images
            .values()
            .map(|image| resource_identity(image.resource()))
            .collect::<BTreeSet<_>>();
        push_frees(&deletes, &mut envelope)?;
        // Kitty before 0.38.1 frees every unplaced image on any `d=I`, so frees follow the puts.
        push_frees(&staged.retired, &mut envelope)?;
        self.cleanup_unreferenced_images(&desired_resource_keys, &mut envelope)?;
        if let Some(late) = late {
            self.show_whole(plan, &late);
        } else {
            let whole = staged.deferred.is_empty();
            self.progress = self.progress.shown_with_cells(plan, whole, moves_ahead);
        }
        Ok(envelope)
    }

    /// The envelope of a frame, with the cells in it already where they clear the screen.
    fn start_envelope(
        &mut self,
        cell_bytes: &[u8],
        resized: bool,
        clears_screen: bool,
    ) -> Result<KittyFrameEnvelope, KittyFramePlanError> {
        let mut envelope =
            self.envelope(if clears_screen { cell_bytes.to_vec() } else { Vec::new() });
        // Kept images are rasters of the old size, and an erase forgets every image without
        // freeing it.
        if resized || clears_screen {
            let mut frees = Vec::new();
            self.drop_kept_images(&mut frees)?;
            push_frees(&frees, &mut envelope)?;
        }
        if clears_screen {
            // A virtual placement keeps its image through the erase, so it has to be freed.
            if self.virtual_placements_on_upload {
                let images = self.images.residencies().collect::<Vec<_>>();
                let mut frees = Vec::new();
                for image in images {
                    frees.extend(self.forget_image(image)?);
                }
                push_frees(&frees, &mut envelope)?;
            }
            self.forget_terminal_images()?;
        }
        Ok(envelope)
    }

    /// Choose what a frame holds. `None` once images went ahead of it and more have to follow
    /// before it can be shown. `late`: the photographs a frame that may wait is shown without.
    fn admit_frame(
        &mut self,
        frame: &SupportedFrame<'_>,
        late: Option<BTreeSet<u64>>,
        uploads: Option<&KittyPreparedUploads>,
        allow_frame_edit: bool,
        envelope: &mut KittyFrameEnvelope,
        deletes: &mut Vec<crate::KittyCommand>,
    ) -> Result<Option<Admission>, KittyFramePlanError> {
        let plan = frame.plan;
        let Some(late) = late else {
            let resident = self.admit_frame_resources(plan);
            let deferred = super::budget::deferred_orders(plan, &resident);
            return Ok(Some(Admission { resident, deferred, edits: None }));
        };
        let mut ahead = self.plan_ahead(plan, late, allow_frame_edit);
        if !frame.clears_screen
            && !self.send_ahead(plan, &mut ahead, uploads, frame.graphics, envelope, deletes)?
        {
            return Ok(None);
        }
        let resident = self.admit_whole(plan, &ahead);
        Ok(Some(Admission { resident, deferred: ahead.late, edits: Some(ahead.edits) }))
    }

    /// Admit the frame's resources, retire the ones it does not name, and upload the rest.
    fn stage_resources<'p>(
        &mut self,
        plan: &'p KittyFramePlan,
        admission: Admission,
        uploads: Option<&KittyPreparedUploads>,
        allow_frame_edit: bool,
        keep_closed: Option<&KittyFramePlan>,
        deletes: &mut Vec<crate::KittyCommand>,
    ) -> Result<StagedResources<'p>, KittyFramePlanError> {
        let mut desired = BTreeMap::<(u64, u64), &KittyFrameResource>::new();
        let mut desired_resource_ids = BTreeSet::new();
        let Admission { resident, deferred, edits: planned } = admission;
        for resource in &plan.resources {
            if !desired_resource_ids.insert(resource.id) {
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::InvalidInput,
                    "Kitty frame resource identities must be unique per application id",
                ));
            }
            if resident.contains(&(resource.id, resource.generation)) {
                desired.insert((resource.id, resource.generation), resource);
            }
        }
        let mut planned = planned.unwrap_or_else(|| {
            if allow_frame_edit { self.plan_frame_edits(plan, &desired) } else { BTreeMap::new() }
        });
        // An adopted image outlives its retiring resource: only that resource's placements go.
        let adopted = planned
            .values()
            .map(|edit| resource_identity(edit.old.resource()))
            .collect::<BTreeSet<_>>();
        let mut retired = self.retire_missing_resources(
            &|key| desired.contains_key(&key),
            &adopted,
            keep_closed,
            deletes,
        )?;
        let mut images = BTreeMap::<(u64, u64), TerminalImageResidency>::new();
        let mut edits = BTreeMap::new();
        for ((id, generation), resource) in &desired {
            let same = planned.get(&(*id, *generation)).filter(|edit| edit.regions.is_empty());
            let hash = same
                .map(|edit| edit.old.resource().hash())
                .or_else(|| uploads.and_then(|uploads| uploads.hash((*id, *generation))));
            let key = self.admit_resource(*id, *generation, resource, hash)?;
            let admitted = match planned.remove(&(*id, *generation)) {
                Some(edit) => {
                    edits.insert((*id, *generation), edit.regions);
                    let adopted = self.images.adopt(edit.old, key);
                    if let Ok(image) = adopted {
                        self.follow_image(edit.old, image)?;
                    }
                    adopted
                }
                None => match self.revive_image((*id, *generation), key, &mut retired)? {
                    Some(revived) => Ok(revived),
                    None => self.images.upload(key, KittyFormat::Rgba),
                },
            };
            let image = admitted.map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::LimitExceeded, error.to_string())
            })?;
            images.insert((*id, *generation), image);
        }
        // Live images come first: kept ones only fill what they leave of the quota.
        let live_bytes = desired.values().map(|resource| resource.rgba.len()).sum();
        self.trim_kept_images(live_bytes, &mut retired)?;
        Ok(StagedResources { retired, resident, deferred, desired, images, edits })
    }

    /// Lower the visible placements, then rebind or delete the placements that changed.
    fn plan_placements(
        &mut self,
        frame: &SupportedFrame<'_>,
        staged: &StagedResources<'_>,
        deletes: &mut Vec<crate::KittyCommand>,
    ) -> Result<(DesiredPlacements, KittyStackingPlan), KittyFramePlanError> {
        let mut desired = DesiredPlacements::new();
        let mut stack_entries = Vec::new();
        for placement in &frame.plan.placements {
            if placement.visible_destination.is_none() {
                continue;
            }
            if staged.deferred.contains(&placement.engine_source_order()) {
                continue;
            }
            if !staged.resident.contains(&(placement.resource_id, placement.resource_generation)) {
                continue;
            }
            let image = staged
                .images
                .get(&(placement.resource_id, placement.resource_generation))
                .copied()
                .ok_or_else(|| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        "Kitty frame placement references an unknown resource generation",
                    )
                })?;
            let resource = staged
                .desired
                .get(&(placement.resource_id, placement.resource_generation))
                .copied()
                .ok_or_else(|| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        "Kitty frame placement resource disappeared",
                    )
                })?;
            let result = lower_plan_placement(frame.plan, placement, resource, frame.geometry)?;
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
        }
        if frame.allow_in_place_update {
            self.rebind_placements(&desired, deletes)?;
        }
        for entry in &mut stack_entries {
            let previous = self.placement_tokens.get(&entry.identity).filter(|token| {
                desired
                    .get(&entry.identity)
                    .is_some_and(|(_, image, _)| token.image().key() == image.key())
            });
            *entry = entry.with_previous_z_index(previous.map(|token| token.z_index()));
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

        let existing_ids = self.placement_tokens.keys().copied().collect::<Vec<_>>();
        for id in existing_ids {
            if !desired.contains_key(&id) {
                self.delete_current(id, deletes)?;
            }
        }
        Ok((desired, stacking))
    }

    /// Upsert every desired placement in paint order and build its Kitty command.
    fn place_images(
        &mut self,
        frame: &SupportedFrame<'_>,
        desired: &DesiredPlacements,
        stacking: &KittyStackingPlan,
        deletes: &mut Vec<crate::KittyCommand>,
    ) -> Result<PlacedImages, KittyFramePlanError> {
        let placeholder = self.placement_mode.is_placeholder();
        let mut placed = PlacedImages::default();
        for entry in stacking.entries() {
            let Some((placement, image, result)) = desired.get(&entry.identity).copied() else {
                continue;
            };
            let changed =
                !self.placement_matches(placement.id, image, result, entry.effective_z_index());
            // A virtual placement holds the whole box, and the cells choose the visible part by
            // their row and column marks. Terminals do not agree on cropping one.
            // shortcut: a box with more rows or columns than there are marks is cropped instead.
            let (boxed, origin) = if placeholder {
                whole_box(result, image.dimensions(), placement.crop)?
            } else {
                (result, (0, 0))
            };
            let token = self.upsert_placement(
                placement,
                image,
                result,
                entry.effective_z_index(),
                frame.allow_in_place_update,
                deletes,
            )?;
            let command = if placeholder {
                let mut command = placement_command(token, boxed, frame.geometry, frame.graphics)?;
                // A virtual placement has no screen position, offset or layer:
                // the placeholder cells carry them.
                command.fields.retain(|field| {
                    !matches!(
                        field,
                        KittyField::OffsetX(_) | KittyField::OffsetY(_) | KittyField::ZIndex(_)
                    )
                });
                command.with_field(KittyField::VirtualPlacement)
            } else {
                direct_placement(token, result, frame.geometry, frame.graphics)?
            };
            self.placement_geometry.insert(placement.id, result);
            if placeholder {
                placed.tint_sources.push((entry.key(), result, placement));
                let rect = PlaceholderRect::of(result.footprint).map_err(|reason| {
                    KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, reason)
                })?;
                placed.placeholders.push(PlaceholderPlacement {
                    key: entry.key(),
                    token,
                    rect,
                    origin,
                    changed,
                });
                if changed || frame.clears_screen {
                    placed.commands.push((entry.key(), Vec::new(), command));
                }
            } else if changed || frame.clears_screen {
                let cursor = absolute_cursor_position(result.footprint)?;
                placed.commands.push((entry.key(), cursor, command));
            }
        }
        Ok(placed)
    }

    /// Transfer every image the terminal has not confirmed yet, within the upload budget.
    fn upload_transfers(
        &mut self,
        frame: &SupportedFrame<'_>,
        staged: &StagedResources<'_>,
        uploads: Option<&KittyPreparedUploads>,
        maximum_encoded_bytes: usize,
        mut envelope: KittyFrameEnvelope,
    ) -> Result<KittyFrameEnvelope, KittyFramePlanError> {
        let graphics = frame.graphics;
        let by_file = self.file_uploads(
            graphics,
            staged
                .images
                .iter()
                .filter(|(key, image)| !image.is_confirmed() && !staged.edits.contains_key(key))
                .filter_map(|(key, _)| Some((*key, staged.desired.get(key)?.rgba.len()))),
        );
        let mut upload_slots = KittyUploadSlots::default();
        let mut encoded_upload_bytes = 0_usize;
        for (&(id, generation), &image) in &staged.images {
            if let Some(regions) = staged.edits.get(&(id, generation)) {
                let resource = staged.desired.get(&(id, generation)).copied().ok_or_else(|| {
                    KittyFramePlanError::new(
                        KittyFramePlanErrorKind::StaleGeneration,
                        "Kitty edit resource disappeared",
                    )
                })?;
                for transfer in self.frame_edit_transfers(resource, image, regions, graphics)? {
                    upload_slots.reserve()?;
                    encoded_upload_bytes += transfer.as_bytes().len();
                    upload_slots.release();
                    check_encoded_budget(
                        encoded_upload_bytes,
                        maximum_encoded_bytes.min(super::budget::MAX_FRAME_ENCODED_UPLOAD_BYTES),
                    )?;
                    envelope = envelope.with_transfer(&transfer);
                }
                continue;
            }
            if image.is_confirmed() {
                continue;
            }
            let resource = staged.desired.get(&(id, generation)).copied().ok_or_else(|| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    "Kitty transfer resource disappeared",
                )
            })?;
            upload_slots.reserve()?;
            // The file holds raw pixels, so no zlib pass; any failure falls back to the in-band
            // chunked transfer.
            let by_path = by_file
                .contains(&(id, generation))
                .then(|| self.temp_file_transfer(resource, image.image_id()))
                .flatten();
            let transfer = match by_path {
                Some(transfer) => Ok(transfer),
                None => {
                    self.in_band_transfer(resource, image, uploads, graphics).and_then(|transfer| {
                        encoded_upload_bytes += transfer.as_bytes().len();
                        check_encoded_budget(
                            encoded_upload_bytes,
                            maximum_encoded_bytes
                                .min(super::budget::MAX_FRAME_ENCODED_UPLOAD_BYTES),
                        )?;
                        Ok(transfer)
                    })
                }
            };
            upload_slots.release();
            self.push_upload(image, &transfer?, &mut envelope)?;
        }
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
        let images = self.images.residencies().collect::<Vec<_>>();
        for image in images {
            let lost = if image.is_lost() {
                image
            } else {
                self.images.mark_lost(image).map_err(|error| stale_error(error.to_string()))?
            };
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = self.images.remove(lost);
        }
        Ok(())
    }

    pub(super) fn admit_resource(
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
                && self.resources.pixels(key).is_ok_and(|pixels| *pixels == resource.rgba)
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
            resource.rgba.clone(),
        );
        let has_old = self.resource_ids.contains(&id);
        let resources = Arc::make_mut(&mut self.resources);
        let key = if has_old {
            resources.replace_hashed(&input, hash).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::InvalidInput, error.to_string())
            })?
        } else {
            resources.insert_hashed(&input, hash).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::InvalidInput, error.to_string())
            })?
        };
        let _ = self.resource_keys.insert((id, generation), key);
        self.resource_ids.insert(id);
        Ok(key)
    }
}

/// The box of the virtual placement for `visible`, and the column and row of it that the first
/// visible cell shows.
fn whole_box(
    visible: KittyCropResult,
    dimensions: GraphicsDimensions,
    crop: Option<crate::CropRect>,
) -> Result<(KittyCropResult, (u32, u32)), KittyFramePlanError> {
    let whole = visible.unclipped(dimensions, crop).map_err(|error| {
        KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
    })?;
    let marks = crate::kitty_placeholder::KITTY_PLACEHOLDER_DIACRITICS.len();
    let fits = |cells: u32| usize::try_from(cells).is_ok_and(|cells| cells <= marks);
    Ok(whole
        .filter(|whole| fits(whole.footprint.columns) && fits(whole.footprint.rows))
        .and_then(|whole| {
            let column = u32::try_from(visible.footprint.x - whole.footprint.x).ok()?;
            let row = u32::try_from(visible.footprint.y - whole.footprint.y).ok()?;
            Some((whole, (column, row)))
        })
        .unwrap_or((visible, (0, 0))))
}

/// A virtual placement shows nothing by itself. It has no placement id, so no delete of a real
/// placement takes it and only the image free does.
pub(super) fn keepalive_placement(image_id: KittyQueryId) -> KittyCommand {
    KittyCommand::new(KittyAction::Put)
        .with_field(KittyField::ImageId(image_id))
        .with_field(KittyField::Columns(1))
        .with_field(KittyField::Rows(1))
        .with_field(KittyField::VirtualPlacement)
        .with_field(KittyField::Quiet(KittyQuiet::SuppressSuccess))
}

/// Whether cell bytes erase the whole screen (ED 2 or ED 3), which removes Kitty placements.
fn clears_screen(cell_bytes: &[u8]) -> bool {
    cell_bytes.windows(4).any(|window| window == b"\x1b[2J" || window == b"\x1b[3J")
}
