//! Backend-neutral input consumed by the Kitty frame envelope.
//!
//! The engine owns the renderer-neutral frame artifact. This adapter owns the
//! final Kitty ids and commands, and only runs when a current geometry and
//! Kitty-media proof are supplied.

use std::{collections::BTreeMap, fmt, sync::Arc};

use sytui_protocol::ClipRect;

use crate::kitty_crop::{KittyCropRequest, KittyCropResult, KittyPixelGeometry, lower_crop};
use crate::kitty_delete::KittyDeletePlan;
use crate::kitty_geometry::assemble_kitty_geometry;
use crate::{
    GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceInput,
    GraphicsResourceKey, GraphicsResourceKind, GraphicsResourceLedger, KittyFormat,
    KittyFrameEnvelope, KittyFramingError, KittyGraphicsCapabilities, KittyStackingBounds,
    KittyStackingEntry, KittyStackingKind, KittyTransferFrame, KittyTransferPayload,
    TerminalImageResidency, TerminalImageResidencyLedger, TerminalPlacementGeometry,
    TerminalPlacementLedger, TerminalPlacementSpec, TerminalTextGeometryCapabilities,
    TransferLimits,
};

/// One renderer-neutral resource supplied to the Kitty adapter.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFrameResource {
    /// Stable application resource identity.
    pub id: u64,
    /// Application-side resource generation.
    pub generation: u64,
    /// Resource width in pixels.
    pub width: u32,
    /// Resource height in pixels.
    pub height: u32,
    /// Row-major RGBA bytes.
    pub rgba: Vec<u8>,
}

/// One renderer-neutral placement intent supplied to the Kitty adapter.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct KittyFramePlacement {
    /// Stable application placement identity.
    pub id: u64,
    /// Resource identity referenced by this placement.
    pub resource_id: u64,
    /// Resource generation referenced by this placement.
    pub resource_generation: u64,
    /// Full destination rectangle in device pixels.
    pub destination: ClipRect,
    /// Effective clipped destination in device pixels, or `None` when retired.
    pub visible_destination: Option<ClipRect>,
    /// Optional source crop.
    pub crop: Option<crate::CropRect>,
    /// Signed paint order.
    pub z_index: i32,
    /// Explicit paint order tie-breaker.
    pub source_order: u64,
    /// Effective alpha used by stacking admission.
    pub alpha: u8,
    /// Whether the placement is above or below native text.
    pub text_layer: crate::PlacementTextLayer,
}

/// Full geometry witness required before Kitty placement lowering.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFrameGeometry {
    /// Session generation owning the frame.
    pub session_generation: u64,
    /// Route generation owning the frame.
    pub route_generation: String,
    /// Resize generation owning the frame.
    pub resize_generation: u64,
    /// Cell viewport columns.
    pub columns: u16,
    /// Cell viewport rows.
    pub rows: u16,
    /// Observed cell width in pixels.
    pub cell_width: u32,
    /// Observed cell height in pixels.
    pub cell_height: u32,
    /// Observed terminal window width in pixels.
    pub window_width: u32,
    /// Observed terminal window height in pixels.
    pub window_height: u32,
}

/// A bounded graphics input associated with one cell frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFramePlan {
    /// Current session/route/resize and pixel geometry witness.
    pub geometry: KittyFrameGeometry,
    /// Resources referenced by placement intents.
    pub resources: Vec<KittyFrameResource>,
    /// Placement intents in engine source order.
    pub placements: Vec<KittyFramePlacement>,
}

impl KittyFramePlan {
    /// Return whether no visible placement is present.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.placements.iter().all(|placement| placement.visible_destination.is_none())
    }
}

/// A session-local retained graphics bridge for frame-to-frame reuse.
///
/// The bridge owns terminal image and placement identities, while the input
/// plan remains immutable application/engine data. A prepared candidate is
/// committed by the caller only after its complete cell-plus-graphics envelope
/// is accepted by the terminal session.
#[derive(Clone, Debug)]
pub struct KittyFrameBridge {
    generation: Option<(u64, String)>,
    resize_generation: u64,
    resources: Arc<GraphicsResourceLedger>,
    images: TerminalImageResidencyLedger,
    placements: TerminalPlacementLedger,
    resource_keys: BTreeMap<(u64, u64), GraphicsResourceKey>,
    placement_tokens: BTreeMap<u64, crate::TerminalPlacement>,
}

impl Default for KittyFrameBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl KittyFrameBridge {
    /// Construct an empty bridge with no terminal-side identities.
    #[must_use]
    pub fn new() -> Self {
        Self {
            generation: None,
            resize_generation: 0,
            resources: Arc::new(GraphicsResourceLedger::new()),
            images: TerminalImageResidencyLedger::new(),
            placements: TerminalPlacementLedger::new(),
            resource_keys: BTreeMap::new(),
            placement_tokens: BTreeMap::new(),
        }
    }

    /// Return the number of active application resources.
    #[must_use]
    pub fn resource_count(&self) -> usize {
        self.resources.len()
    }

    /// Return the number of active terminal image residencies.
    #[must_use]
    pub fn residency_count(&self) -> usize {
        self.images.len()
    }

    /// Return the number of active terminal placements.
    #[must_use]
    pub fn placement_count(&mut self) -> usize {
        self.placements.len(&self.images)
    }

    /// Prepare one complete frame without publishing bridge state.
    ///
    /// The returned candidate must replace this bridge only after the caller
    /// has successfully written the returned envelope. Missing or stale proof
    /// uses unchanged cell bytes; an active same-route bridge additionally
    /// emits deletes so capability loss cannot leave stale placements visible.
    ///
    /// # Errors
    ///
    /// Returns an error when current positive capability evidence cannot admit
    /// the neutral plan.
    pub fn prepare(
        &self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyGraphicsCapabilities>,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        self.prepare_with_budget(cell_bytes, plan, geometry, graphics, usize::MAX)
    }

    /// Prepare one frame after checking the caller's terminal output budget.
    ///
    /// The byte preflight runs before candidate cloning, resource reservation,
    /// or transfer framing. Unsupported/stale evidence returns the exact cell
    /// bytes and shares the immutable resident resource ledger.
    ///
    /// # Errors
    ///
    /// Returns an error when the plan or conservative output bound is invalid.
    pub fn prepare_with_budget(
        &self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyGraphicsCapabilities>,
        maximum_output: usize,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        validate_plan(plan)?;
        if self.generation.as_ref().is_some_and(|generation| {
            generation.0 == plan.geometry.session_generation
                && generation.1 == plan.geometry.route_generation
                && plan.geometry.resize_generation < self.resize_generation
        }) {
            return Ok((self.clone(), KittyFrameEnvelope::new(cell_bytes.to_vec())));
        }
        if !proof_matches(plan, geometry, graphics) {
            return self.prepare_without_proof(cell_bytes, plan, maximum_output);
        }
        preflight_output_budget(cell_bytes.len(), plan, maximum_output)?;
        let mut candidate = self.for_plan_generation(plan);
        let envelope = candidate.prepare_supported(cell_bytes, plan, geometry, graphics)?;
        Ok((candidate, envelope))
    }

    /// Prepare a cell frame that retires graphics state when the current
    /// session deliberately downgraded to cells.
    ///
    /// The returned bridge is empty only after the caller successfully writes
    /// the delete envelope. A failed write leaves the original ownership
    /// untouched so recovery can retry the exact cleanup.
    ///
    /// # Errors
    ///
    /// Returns an error when the cleanup exceeds the bounded output budget or
    /// a retained placement/image cannot be retired.
    pub fn prepare_cleanup(
        &self,
        cell_bytes: &[u8],
        maximum_output: usize,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        if self.resources.is_empty() && self.images.is_empty() && self.placement_tokens.is_empty() {
            return Ok((self.clone(), KittyFrameEnvelope::new(cell_bytes.to_vec())));
        }
        preflight_cleanup_budget(cell_bytes.len(), self, maximum_output)?;
        let mut candidate = self.clone();
        let mut envelope = KittyFrameEnvelope::new(cell_bytes.to_vec());
        candidate.retire_missing_resources(&BTreeMap::new(), &mut envelope)?;
        candidate.cleanup_all_images(&mut envelope)?;
        Ok((candidate, envelope))
    }

    /// Prepare cleanup against a trusted current terminal generation.
    ///
    /// Same-route cleanup emits bounded delete commands. A changed session or
    /// route cannot safely address the old Kitty ids, so the returned empty
    /// candidate abandons them only after the cell envelope is accepted.
    ///
    /// # Errors
    ///
    /// Returns an error when same-route cleanup exceeds the bounded output
    /// budget or a retained identity cannot be retired.
    pub fn prepare_cleanup_for_generation(
        &self,
        cell_bytes: &[u8],
        maximum_output: usize,
        generation: &crate::ProbeGeneration,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        let same_generation = self.generation.as_ref().is_some_and(|current| {
            current.0 == generation.session() && current.1 == generation.route()
        });
        if same_generation {
            return self.prepare_cleanup(cell_bytes, maximum_output);
        }
        let candidate = Self::for_generation(generation.session(), generation.route().to_owned())
            .without_state();
        Ok((candidate, KittyFrameEnvelope::new(cell_bytes.to_vec())))
    }

    /// Return whether the bridge retains any terminal-side identity.
    #[must_use]
    pub fn has_state(&self) -> bool {
        !self.resources.is_empty() || !self.images.is_empty() || !self.placement_tokens.is_empty()
    }

    fn prepare_without_proof(
        &self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        maximum_output: usize,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        let generation = (plan.geometry.session_generation, plan.geometry.route_generation.clone());
        let same_generation = self.generation.as_ref() == Some(&generation);
        let newer_generation = self.generation.as_ref().is_some_and(|current| {
            generation.0 > current.0 || generation.0 == current.0 && generation.1 != current.1
        });
        if same_generation && plan.geometry.resize_generation >= self.resize_generation {
            return self.prepare_cleanup(cell_bytes, maximum_output);
        }
        if newer_generation {
            // A session/route replacement invalidates old Kitty ids. Do not
            // emit stale deletes on the new route; the empty candidate is
            // published only after its cell envelope succeeds.
            return Ok((
                self.for_plan_generation(plan).without_state(),
                KittyFrameEnvelope::new(cell_bytes.to_vec()),
            ));
        }
        Ok((self.clone(), KittyFrameEnvelope::new(cell_bytes.to_vec())))
    }

    fn without_state(mut self) -> Self {
        let session_generation = self.generation.as_ref().map_or(0, |generation| generation.0);
        self.resources = Arc::new(GraphicsResourceLedger::new());
        self.images = TerminalImageResidencyLedger::for_session(session_generation);
        self.placements = TerminalPlacementLedger::for_session(session_generation);
        self.resource_keys.clear();
        self.placement_tokens.clear();
        self
    }

    fn for_plan_generation(&self, plan: &KittyFramePlan) -> Self {
        let generation = (plan.geometry.session_generation, plan.geometry.route_generation.clone());
        if self.generation.as_ref() == Some(&generation) {
            return self.clone();
        }
        Self::for_generation(generation.0, generation.1)
    }

    fn for_generation(session_generation: u64, route_generation: String) -> Self {
        Self {
            generation: Some((session_generation, route_generation)),
            resize_generation: 0,
            resources: Arc::new(GraphicsResourceLedger::new()),
            images: TerminalImageResidencyLedger::for_session(session_generation),
            placements: TerminalPlacementLedger::for_session(session_generation),
            resource_keys: BTreeMap::new(),
            placement_tokens: BTreeMap::new(),
        }
    }

    #[expect(
        clippy::too_many_lines,
        reason = "The bounded candidate builder keeps resource, crop, placement, and envelope ordering atomic."
    )]
    fn prepare_supported(
        &mut self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyGraphicsCapabilities>,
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
        let mut envelope = KittyFrameEnvelope::new(cell_bytes.to_vec());
        let mut desired_resources = BTreeMap::<(u64, u64), &KittyFrameResource>::new();
        let mut desired_resource_ids = std::collections::BTreeSet::new();
        for resource in &plan.resources {
            if !desired_resource_ids.insert(resource.id) {
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::InvalidInput,
                    "Kitty frame resource identities must be unique per application id",
                ));
            }
            if desired_resources.insert((resource.id, resource.generation), resource).is_some() {
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::InvalidInput,
                    "Kitty frame resource identities must be unique",
                ));
            }
        }
        self.retire_missing_resources(&desired_resources, &mut envelope)?;
        let mut resource_images = BTreeMap::<(u64, u64), TerminalImageResidency>::new();
        for ((id, generation), resource) in &desired_resources {
            let old_keys = self
                .resource_keys
                .keys()
                .copied()
                .filter(|(old_id, old_generation)| *old_id == *id && *old_generation != *generation)
                .collect::<Vec<_>>();
            for old_key in old_keys {
                let Some(old_resource) = self.resource_keys.get(&old_key).copied() else {
                    continue;
                };
                let placement_ids = self
                    .placement_tokens
                    .iter()
                    .filter(|(_, placement)| placement.image().resource() == old_resource)
                    .map(|(placement_id, _)| *placement_id)
                    .collect::<Vec<_>>();
                for placement_id in placement_ids {
                    self.delete_current(placement_id, &mut envelope)?;
                }
                self.retire_resource_images(old_resource, &mut envelope)?;
                self.resource_keys.remove(&old_key);
                let _ = Arc::make_mut(&mut self.resources).release(old_resource);
            }
            let key = self.admit_resource(*id, *generation, resource)?;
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
        let stacking = crate::lower_kitty_stacking(stack_entries).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;

        let existing_ids = self.placement_tokens.keys().copied().collect::<Vec<_>>();
        for id in existing_ids {
            if !desired.contains_key(&id) {
                self.delete_current(id, &mut envelope)?;
            }
        }

        let mut transfer_images = BTreeMap::<(u64, u64), TerminalImageResidency>::new();
        let mut placement_commands = Vec::new();
        for entry in stacking.entries() {
            let Some((placement, image, result)) = desired.get(&entry.identity).copied() else {
                continue;
            };
            let key = (placement.resource_id, placement.resource_generation);
            if !image.is_confirmed() {
                transfer_images.insert(key, image);
            }
            let changed =
                !self.placement_matches(placement.id, image, result, entry.effective_z_index());
            let token =
                self.upsert_placement(placement, image, result, entry.effective_z_index())?;
            let command = assemble_kitty_geometry(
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
            })?;
            if changed {
                placement_commands.push((entry.key(), command));
            }
        }

        for ((id, generation), image) in transfer_images {
            let resource = desired_resources.get(&(id, generation)).copied().ok_or_else(|| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    "Kitty transfer resource disappeared",
                )
            })?;
            let payload =
                KittyTransferPayload::rgba(resource.width, resource.height, &resource.rgba)
                    .map_err(|error| {
                        KittyFramePlanError::new(
                            KittyFramePlanErrorKind::Framing,
                            error.to_string(),
                        )
                    })?;
            let transfer = KittyTransferFrame::new(
                &payload,
                TransferLimits::default_for(crate::TransferMedia::Chunked),
            )?
            .with_image_id(image.image_id())
            .map_err(KittyFramePlanError::from)?;
            envelope = envelope.with_transfer(&transfer);
            self.images.confirm(image).map_err(|error| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    error.to_string(),
                )
            })?;
        }
        placement_commands.sort_by_key(|(key, _)| *key);
        for (_, command) in placement_commands {
            envelope.push_command(&command).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        }
        self.cleanup_unreferenced_images(&mut envelope)?;
        Ok(envelope)
    }

    fn admit_resource(
        &mut self,
        id: u64,
        generation: u64,
        resource: &KittyFrameResource,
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
        let has_old = self.resources.resources().any(|metadata| metadata.id() == resource_id);
        let resources = Arc::make_mut(&mut self.resources);
        let key = if has_old {
            resources.replace(input).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::InvalidInput, error.to_string())
            })?
        } else {
            resources.insert(input).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::InvalidInput, error.to_string())
            })?
        };
        let _ = self.resource_keys.insert((id, generation), key);
        Ok(key)
    }

    fn retire_missing_resources(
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
        for key in stale {
            let Some(old_resource) = self.resource_keys.get(&key).copied() else { continue };
            let ids = self
                .placement_tokens
                .iter()
                .filter(|(_, placement)| placement.image().resource() == old_resource)
                .map(|(id, _)| *id)
                .collect::<Vec<_>>();
            for id in ids {
                self.delete_current(id, envelope)?;
            }
            self.retire_resource_images(old_resource, envelope)?;
            if let Some(resource) = self.resource_keys.remove(&key) {
                let _ = Arc::make_mut(&mut self.resources).release(resource);
            }
        }
        Ok(())
    }

    fn upsert_placement(
        &mut self,
        placement: KittyFramePlacement,
        image: TerminalImageResidency,
        result: KittyCropResult,
        z_index: i32,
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
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    "Kitty placement resource changed without retirement",
                ));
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
        Ok(token)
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
            current.image().key() == image.key()
                && current.geometry() == geometry
                && current.crop() == Some(result.source)
                && current.z_index() == z_index
        })
    }

    fn delete_current(
        &mut self,
        id: u64,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let Some(token) = self.placement_tokens.remove(&id) else { return Ok(()) };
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
            .filter(|image| !used.contains(&image.key()))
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

    fn cleanup_all_images(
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

    fn retire_resource_images(
        &mut self,
        resource: GraphicsResourceKey,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<(), KittyFramePlanError> {
        let images = self
            .images
            .residencies()
            .filter(|image| image.resource() == resource)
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

/// Stable classifications for frame-plan lowering failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum KittyFramePlanErrorKind {
    /// The neutral plan is malformed.
    InvalidInput,
    /// A terminal or Kitty bound rejected the plan.
    LimitExceeded,
    /// The frame references stale session or resource generation data.
    StaleGeneration,
    /// Crop, geometry, or command arithmetic failed.
    Geometry,
    /// Transfer framing failed.
    Framing,
}

/// Error returned while lowering a neutral plan to Kitty bytes.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct KittyFramePlanError {
    kind: KittyFramePlanErrorKind,
    message: String,
}

impl KittyFramePlanError {
    fn new(kind: KittyFramePlanErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> KittyFramePlanErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for KittyFramePlanError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for KittyFramePlanError {}

impl From<KittyFramingError> for KittyFramePlanError {
    fn from(error: KittyFramingError) -> Self {
        Self::new(KittyFramePlanErrorKind::Framing, error.to_string())
    }
}

fn validate_plan(plan: &KittyFramePlan) -> Result<(), KittyFramePlanError> {
    if plan.geometry.session_generation == 0
        || plan.geometry.route_generation.is_empty()
        || plan.geometry.route_generation.len() > 64
        || plan.geometry.route_generation.bytes().any(|byte| byte.is_ascii_control())
        || plan.geometry.columns == 0
        || plan.geometry.rows == 0
        || plan.geometry.cell_width == 0
        || plan.geometry.cell_height == 0
        || plan.geometry.window_width == 0
        || plan.geometry.window_height == 0
    {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::InvalidInput,
            "Kitty frame geometry witness is invalid",
        ));
    }
    if plan.resources.len() > crate::MAX_GRAPHICS_RESOURCE_COUNT
        || plan.placements.len() > crate::MAX_TERMINAL_PLACEMENTS
    {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame plan exceeds its bounded resource or placement limit",
        ));
    }
    let mut resource_ids = std::collections::BTreeSet::new();
    let mut resource_bytes = 0_usize;
    for resource in &plan.resources {
        if resource.id == 0 || resource.generation == 0 || !resource_ids.insert(resource.id) {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::InvalidInput,
                "Kitty frame resource identities must be non-zero and unique",
            ));
        }
        let pixels = u64::from(resource.width)
            .checked_mul(u64::from(resource.height))
            .and_then(|pixels| pixels.checked_mul(4))
            .ok_or_else(|| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::Geometry,
                    "Kitty frame resource byte count overflowed",
                )
            })?;
        if resource.width == 0
            || resource.height == 0
            || pixels
                > u64::try_from(crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES).unwrap_or(u64::MAX)
            || pixels != u64::try_from(resource.rgba.len()).unwrap_or(u64::MAX)
        {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::InvalidInput,
                "Kitty frame resource RGBA bytes do not match its dimensions",
            ));
        }
        resource_bytes = resource_bytes.checked_add(resource.rgba.len()).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame resource byte accounting overflowed",
            )
        })?;
    }
    if resource_bytes > crate::MAX_GRAPHICS_RESOURCE_BYTES {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame aggregate resource bytes exceed the terminal resource bound",
        ));
    }
    let mut placement_ids = std::collections::BTreeSet::new();
    for placement in &plan.placements {
        if placement.id == 0 || !placement_ids.insert(placement.id) {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::InvalidInput,
                "Kitty frame placement identities must be non-zero and unique",
            ));
        }
        placement.destination.validate().map_err(|_| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty frame destination is empty",
            )
        })?;
        if let Some(visible) = placement.visible_destination {
            visible.validate().map_err(|_| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::Geometry,
                    "Kitty frame visible destination is empty",
                )
            })?;
            if !contains_rect(placement.destination, visible) {
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::Geometry,
                    "Kitty frame visible destination is outside its destination",
                ));
            }
        }
    }
    Ok(())
}

fn preflight_output_budget(
    cell_bytes: usize,
    plan: &KittyFramePlan,
    maximum_output: usize,
) -> Result<(), KittyFramePlanError> {
    if maximum_output == usize::MAX {
        return Ok(());
    }
    // Base64 plus APC framing is bounded below by the raw payload and below
    // the conservative two-byte-per-input estimate. Account for command
    // headers before any resource bytes are cloned into a terminal ledger.
    let mut estimate = cell_bytes;
    for resource in &plan.resources {
        let encoded = resource
            .rgba
            .len()
            .checked_mul(2)
            .and_then(|bytes| bytes.checked_add(128))
            .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame output byte estimate overflowed",
            )
        })?;
        estimate = estimate.checked_add(encoded).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame output byte estimate overflowed",
            )
        })?;
    }
    let placement_bytes = plan.placements.len().checked_mul(512).ok_or_else(|| {
        KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame placement byte estimate overflowed",
        )
    })?;
    estimate = estimate.checked_add(placement_bytes).ok_or_else(|| {
        KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame output byte estimate overflowed",
        )
    })?;
    if estimate > maximum_output {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty frame output exceeds the terminal output budget",
        ));
    }
    Ok(())
}

fn preflight_cleanup_budget(
    cell_bytes: usize,
    bridge: &KittyFrameBridge,
    maximum_output: usize,
) -> Result<(), KittyFramePlanError> {
    if maximum_output == usize::MAX {
        return Ok(());
    }
    let identities =
        bridge.placement_tokens.len().checked_add(bridge.images.len()).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty cleanup byte estimate overflowed",
            )
        })?;
    let estimate = identities
        .checked_mul(512)
        .and_then(|bytes| bytes.checked_add(cell_bytes))
        .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty cleanup byte estimate overflowed",
            )
        })?;
    if estimate > maximum_output {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            "Kitty cleanup exceeds the terminal output budget",
        ));
    }
    Ok(())
}

fn contains_rect(destination: ClipRect, visible: ClipRect) -> bool {
    let Some(destination_right) = destination.right() else { return false };
    let Some(destination_bottom) = destination.bottom() else { return false };
    let Some(visible_right) = visible.right() else { return false };
    let Some(visible_bottom) = visible.bottom() else { return false };
    visible.x >= destination.x
        && visible.y >= destination.y
        && visible_right <= destination_right
        && visible_bottom <= destination_bottom
}

fn proof_matches(
    plan: &KittyFramePlan,
    geometry: Option<&TerminalTextGeometryCapabilities>,
    graphics: Option<&KittyGraphicsCapabilities>,
) -> bool {
    let Some(geometry) = geometry else { return false };
    let Some(graphics) = graphics else { return false };
    let visible_placements =
        plan.placements.iter().filter(|placement| placement.visible_destination.is_some()).count();
    geometry_matches(plan, geometry)
        && graphics_matches(plan, graphics)
        && geometry.supports_compositing()
        && graphics.supports_media()
        && (visible_placements <= 1
            || graphics.composition.supports(crate::CompositionFeature::StaticComposition))
}

fn lower_plan_placement(
    plan: &KittyFramePlan,
    placement: &KittyFramePlacement,
    resource: &KittyFrameResource,
    geometry: &TerminalTextGeometryCapabilities,
) -> Result<KittyCropResult, KittyFramePlanError> {
    let visible = placement.visible_destination.ok_or_else(|| {
        KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty frame placement is not visible",
        )
    })?;
    let pixel = KittyPixelGeometry::new(placement.destination, geometry_rect_cell(geometry))
        .map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?
        .with_resolved_visibility(Some(visible))
        .map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?
        .with_generation(plan.geometry.session_generation);
    let request = KittyCropRequest::new(
        GraphicsDimensions { width: resource.width, height: resource.height },
        pixel,
    );
    let request = if let Some(crop) = placement.crop { request.with_crop(crop) } else { request };
    lower_crop(&request)
        .map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?
        .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty frame placement has no visible crop",
            )
        })
}

fn geometry_matches(
    plan: &KittyFramePlan,
    capabilities: &TerminalTextGeometryCapabilities,
) -> bool {
    capabilities.session_generation() == plan.geometry.session_generation
        && capabilities.cell_dimensions().is_some_and(|cell| {
            cell.width == plan.geometry.cell_width && cell.height == plan.geometry.cell_height
        })
        && capabilities.observed.window_pixels.is_some_and(|window| {
            window.width == plan.geometry.window_width
                && window.height == plan.geometry.window_height
        })
}

fn graphics_matches(plan: &KittyFramePlan, capabilities: &KittyGraphicsCapabilities) -> bool {
    capabilities.generation.session() == plan.geometry.session_generation
        && capabilities.generation.route() == plan.geometry.route_generation
}

fn geometry_rect_cell(capabilities: &TerminalTextGeometryCapabilities) -> crate::CellDimensions {
    capabilities.observed.cell_dimensions.unwrap_or(crate::CellDimensions::new(0, 0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord,
        CapabilityEvidenceSource, ProbeGeneration, TransferRoute, TransferRouteEvidence,
    };

    fn geometry() -> KittyFrameGeometry {
        KittyFrameGeometry {
            session_generation: 7,
            route_generation: String::from("kitty"),
            resize_generation: 1,
            columns: 10,
            rows: 5,
            cell_width: 8,
            cell_height: 16,
            window_width: 80,
            window_height: 80,
        }
    }

    fn proof() -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
        let mut text = TerminalTextGeometryCapabilities::new(7);
        text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
        text.observe_window_pixels(crate::WindowPixels::new(80, 80));
        assert_eq!(
            text.reconcile_with_size(crate::TerminalSize::new(10, 5)),
            crate::GeometryConfidence::Observed
        );
        let generation = ProbeGeneration::new(7, "kitty").expect("generation");
        let evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            7,
            1,
        );
        let graphics = KittyGraphicsCapabilities::supported(
            generation,
            TransferRouteEvidence::new(TransferRoute::Local, evidence),
        );
        (text, graphics)
    }

    #[test]
    fn unsupported_proof_preserves_forced_cell_bytes() {
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (text, _) = proof();
        let (_, envelope) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&text), None)
            .expect("cell fallback");
        assert_eq!(envelope.as_bytes(), b"cells");
    }

    fn bridge_plan(destination: ClipRect, visible_destination: Option<ClipRect>) -> KittyFramePlan {
        KittyFramePlan {
            geometry: geometry(),
            resources: vec![KittyFrameResource {
                id: 1,
                generation: 1,
                width: 1,
                height: 1,
                rgba: vec![255; 4],
            }],
            placements: vec![KittyFramePlacement {
                id: 1,
                resource_id: 1,
                resource_generation: 1,
                destination,
                visible_destination,
                crop: None,
                z_index: 0,
                source_order: 0,
                alpha: 255,
                text_layer: crate::PlacementTextLayer::BelowText,
            }],
        }
    }

    #[test]
    fn bridge_reuses_resources_for_movement_and_retires_offscreen_placements() {
        let (text, graphics) = proof();
        let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) = bridge
            .prepare(b"cells", &initial, Some(&text), Some(&graphics))
            .expect("initial frame");
        assert!(first.as_bytes().windows(4).any(|window| window == b"a=t,"));
        assert!(first.as_bytes().windows(4).any(|window| window == b"a=p,"));
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;

        let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
        let (next, movement) =
            bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
        assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
        assert!(movement.as_bytes().windows(4).any(|window| window == b"a=p,"));
        movement.write_to(&mut session, None).expect("movement write");
        bridge = next;

        let retired = bridge_plan(ClipRect::new(8, 0, 8, 16), None);
        let (next, cleanup) =
            bridge.prepare(b"", &retired, Some(&text), Some(&graphics)).expect("retirement frame");
        assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
        cleanup.write_to(&mut session, None).expect("retirement write");
        bridge = next;
        assert_eq!(bridge.placement_count(), 0);
        assert_eq!(bridge.residency_count(), 0);
    }

    #[test]
    fn bridge_candidate_is_not_published_when_the_envelope_write_fails() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let bridge = KittyFrameBridge::new();
        let (candidate, envelope) =
            bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
        let mut io = crate::testing::FakeTerminalIo::default();
        io.fail_after_bytes(2, crate::TerminalIoError::Failed);
        let mut session = crate::TerminalSession::open_headless(
            io,
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        assert!(envelope.write_to(&mut session, None).is_err());
        assert_eq!(bridge.residency_count(), 0);
        let (_, retry) =
            bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("retry frame");
        assert!(retry.as_bytes().windows(4).any(|window| window == b"a=t,"));
        let _ = candidate;
    }

    #[test]
    fn capability_loss_emits_cleanup_without_publishing_until_delete_succeeds() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("initial frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;
        assert_eq!(bridge.residency_count(), 1);

        let (clean, cleanup) = bridge
            .prepare(b"cells", &plan, Some(&text), None)
            .expect("capability downgrade cleanup");
        assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert_eq!(bridge.residency_count(), 1);
        assert_eq!(clean.residency_count(), 0);
        cleanup.write_to(&mut session, None).expect("cleanup write");
    }

    #[test]
    fn route_change_abandons_old_ids_without_sending_them_to_the_new_route() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("initial frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;

        let mut changed = plan;
        changed.geometry.route_generation = String::from("replacement");
        let (candidate, abandoned) =
            bridge.prepare(b"cells", &changed, None, None).expect("route replacement");
        assert!(!abandoned.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert_eq!(bridge.residency_count(), 1);
        assert_eq!(candidate.residency_count(), 0);
    }

    #[test]
    fn output_budget_rejects_before_candidate_admission() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let bridge = KittyFrameBridge::new();
        let error = bridge
            .prepare_with_budget(b"cells", &plan, Some(&text), Some(&graphics), 32)
            .expect_err("output budget");
        assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
        assert_eq!(bridge.residency_count(), 0);
    }

    #[test]
    fn same_generation_resource_metadata_and_bytes_cannot_change_in_place() {
        let (text, graphics) = proof();
        let original = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, _) =
            bridge.prepare(b"", &original, Some(&text), Some(&graphics)).expect("initial frame");
        bridge = next;
        let mut changed = original;
        changed.resources[0].width = 2;
        changed.resources[0].height = 2;
        changed.resources[0].rgba = vec![1; 16];
        let error = bridge
            .prepare(b"", &changed, Some(&text), Some(&graphics))
            .expect_err("same-generation mutation");
        assert_eq!(error.kind(), KittyFramePlanErrorKind::StaleGeneration);
    }

    #[test]
    fn newer_resource_generation_frees_the_old_terminal_image_before_replacement() {
        let (text, graphics) = proof();
        let original = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"", &original, Some(&text), Some(&graphics)).expect("initial frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;

        let mut replacement = original;
        replacement.resources[0].generation = 2;
        replacement.placements[0].resource_generation = 2;
        replacement.resources[0].rgba = vec![1; 4];
        let (_, envelope) = bridge
            .prepare(b"", &replacement, Some(&text), Some(&graphics))
            .expect("replacement frame");
        assert!(envelope.as_bytes().windows(3).any(|window| window == b"d=I"));
        assert!(envelope.as_bytes().windows(4).any(|window| window == b"a=t,"));
    }
}
