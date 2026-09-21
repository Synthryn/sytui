use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
    sync::Arc,
};

use sytui_protocol::ClipRect;

use crate::kitty_crop::{KittyCropRequest, KittyCropResult, KittyPixelGeometry, lower_crop};
use crate::kitty_delete::KittyDeletePlan;
use crate::kitty_geometry::assemble_kitty_geometry;
use crate::{
    GraphicsDimensions, GraphicsEncoding, GraphicsResourceId, GraphicsResourceInput,
    GraphicsResourceKey, GraphicsResourceKind, GraphicsResourceLedger, KittyCommand,
    KittyCursorMovement, KittyField, KittyFormat, KittyFrameEnvelope, KittyFramingError,
    KittyGraphicsCapabilities, KittyStackingBounds, KittyStackingEntry, KittyStackingKind,
    KittyStaticFeature, KittyTransferFrame, KittyTransferPayload, TerminalImageResidency,
    TerminalImageResidencyKey, TerminalImageResidencyLedger, TerminalPlacement,
    TerminalPlacementGeometry, TerminalPlacementLedger, TerminalPlacementSpec,
    TerminalTextGeometryCapabilities, TransferLimits, TransferMedia,
};

/// Number of terminal cells retained as graphics overscan for virtualized
/// placements.
pub const DEFAULT_KITTY_NEAR_VISIBLE_CELLS: u32 = 1;
/// Maximum encoded graphics bytes admitted by one Kitty frame.
pub const MAX_KITTY_ENCODED_BYTES: usize = crate::MAX_GRAPHICS_RESOURCE_BYTES;
/// Maximum simultaneous Kitty uploads admitted by the frame builder.
pub const MAX_KITTY_IN_FLIGHT_UPLOADS: usize = 1;
/// Default finite output bound used by the production convenience entrypoint.
pub const MAX_KITTY_FRAME_OUTPUT_BYTES: usize = MAX_KITTY_ENCODED_BYTES;

const KITTY_CURSOR_SAVE: &[u8] = b"\x1b7";
const KITTY_CURSOR_RESTORE: &[u8] = b"\x1b8";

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

    /// Return application resource generations needed by this frame.
    ///
    /// Visible placements are admitted directly. Placements just outside the
    /// terminal window receive one cell of bounded overscan so a virtualized
    /// scroll can enter them without an upload in the visible frame. Explicit
    /// retirement requests inside the current window are never treated as
    /// near-visible.
    #[must_use]
    pub fn resident_resource_keys(&self) -> BTreeSet<(u64, u64)> {
        resident_resource_keys(self)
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
    resource_ids: BTreeSet<u64>,
    placement_tokens: BTreeMap<u64, crate::TerminalPlacement>,
    placement_geometry: BTreeMap<u64, KittyCropResult>,
    last_cell_bytes: Option<Vec<u8>>,
}

#[derive(Clone, Copy, Debug, Default)]
struct KittyUploadSlots {
    in_flight: usize,
}

impl KittyUploadSlots {
    fn reserve(&mut self) -> Result<(), KittyFramePlanError> {
        let next = self.in_flight.checked_add(1).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty in-flight upload count overflowed",
            )
        })?;
        if next > MAX_KITTY_IN_FLIGHT_UPLOADS {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                format!(
                    "Kitty in-flight upload count {next} exceeds maximum {MAX_KITTY_IN_FLIGHT_UPLOADS}"
                ),
            ));
        }
        self.in_flight = next;
        Ok(())
    }

    fn release(&mut self) {
        self.in_flight = self.in_flight.saturating_sub(1);
    }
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
            resource_ids: BTreeSet::new(),
            placement_tokens: BTreeMap::new(),
            placement_geometry: BTreeMap::new(),
            last_cell_bytes: None,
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
    /// uses unchanged cell bytes. Call
    /// [`Self::prepare_cleanup_for_generation`] with the trusted current
    /// endpoint when a downgrade must retire existing graphics.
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
        self.prepare_with_budget(cell_bytes, plan, geometry, graphics, MAX_KITTY_FRAME_OUTPUT_BYTES)
    }

    /// Prepare one frame after checking the caller's terminal output budget.
    ///
    /// The byte preflight runs before candidate cloning, resource reservation,
    /// or transfer framing. Unsupported/stale evidence returns changed cell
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
        self.prepare_with_graphics_budget(
            cell_bytes,
            plan,
            geometry,
            graphics,
            maximum_output,
            MAX_KITTY_ENCODED_BYTES,
        )
    }

    /// Prepare one frame with explicit output and encoded-graphics budgets.
    ///
    /// The encoded budget is checked before transfer framing and again against
    /// the actual framed bytes before the candidate can be published.
    ///
    /// # Errors
    ///
    /// Returns an error when either budget or the plan is invalid.
    pub fn prepare_with_graphics_budget(
        &self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyGraphicsCapabilities>,
        maximum_output: usize,
        maximum_encoded_bytes: usize,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        let maximum_output = bounded_output_budget(maximum_output);
        validate_encoded_budget(maximum_encoded_bytes)?;
        if cell_bytes.len() > maximum_output {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame cell bytes exceed the terminal output budget",
            ));
        }
        validate_plan(plan)?;
        if self.generation.as_ref().is_some_and(|generation| {
            generation.0 == plan.geometry.session_generation
                && generation.1 == plan.geometry.route_generation
                && plan.geometry.resize_generation < self.resize_generation
        }) {
            return Ok(self.prepare_cell_only(cell_bytes));
        }
        if self
            .generation
            .as_ref()
            .is_some_and(|generation| generation.0 > plan.geometry.session_generation)
        {
            return Ok(self.prepare_cell_only(cell_bytes));
        }
        if !proof_matches(plan, geometry, graphics) {
            return Ok(self.prepare_without_proof(cell_bytes, plan));
        }
        preflight_output_budget(self, cell_bytes, plan, maximum_output, maximum_encoded_bytes)?;
        let stale_cleanup = self
            .generation
            .as_ref()
            .filter(|current| {
                current.1 == plan.geometry.route_generation
                    && plan.geometry.session_generation > current.0
            })
            .map(|_| self.prepare_cleanup(&[], maximum_output))
            .transpose()?
            .map(|(_, envelope)| envelope);
        let mut candidate = self.for_plan_generation(plan);
        let mut envelope = candidate.prepare_supported(
            cell_bytes,
            plan,
            geometry,
            graphics,
            maximum_encoded_bytes,
        )?;
        if let Some(stale_cleanup) = stale_cleanup {
            envelope.prepend_graphics(stale_cleanup.as_bytes());
        }
        if envelope.len() > maximum_output {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame exceeds the terminal output budget",
            ));
        }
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
    fn prepare_cleanup(
        &self,
        cell_bytes: &[u8],
        maximum_output: usize,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        if self.resources.is_empty() && self.images.is_empty() && self.placement_tokens.is_empty() {
            return Ok(self.prepare_cell_only(cell_bytes));
        }
        preflight_cleanup_budget(cell_bytes, self, maximum_output)?;
        let mut candidate = self.clone();
        let cells_changed = candidate.last_cell_bytes.as_deref() != Some(cell_bytes);
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        candidate.retire_missing_resources(&BTreeMap::new(), &mut envelope)?;
        candidate.cleanup_all_images(&mut envelope)?;
        if cells_changed {
            envelope.push_cells_after_graphics(cell_bytes);
            candidate.last_cell_bytes = Some(cell_bytes.to_vec());
        }
        if envelope.len() > maximum_output {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty cleanup exceeds the terminal output budget",
            ));
        }
        Ok((candidate, envelope))
    }

    /// Prepare cleanup for an output candidate while retaining every image or
    /// placement that could have reached the terminal in the failed write.
    ///
    /// `candidate` must belong to the current route endpoint. A route change
    /// abandons source-state cleanup but still retires candidate ids that may
    /// have reached the replacement endpoint.
    ///
    /// # Errors
    ///
    /// Returns an error when cleanup cannot be framed within the output bound
    /// or generated cleanup bytes are malformed.
    pub fn prepare_cleanup_after_failure(
        &self,
        candidate: &Self,
        cell_bytes: &[u8],
        maximum_output: usize,
        generation: &crate::ProbeGeneration,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        let maximum_output = bounded_output_budget(maximum_output);
        let endpoint = (generation.session(), generation.route());
        let source_matches = |bridge: &Self| {
            bridge
                .generation
                .as_ref()
                .is_none_or(|current| current.1 == endpoint.1 && endpoint.0 >= current.0)
        };
        let candidate_matches = candidate
            .generation
            .as_ref()
            .is_some_and(|current| current.0 == endpoint.0 && current.1 == endpoint.1);
        if !candidate_matches {
            if cell_bytes.len() > maximum_output {
                return Err(KittyFramePlanError::new(
                    KittyFramePlanErrorKind::LimitExceeded,
                    "Kitty failure cleanup cell bytes exceed the terminal output budget",
                ));
            }
            let replacement = Self::for_generation(endpoint.0, endpoint.1.to_owned())
                .without_state()
                .with_cell_bytes(cell_bytes);
            return Ok((replacement, KittyFrameEnvelope::new(cell_bytes.to_vec())));
        }
        let graphics = if source_matches(self) {
            failure_cleanup_commands(self, candidate)?
        } else {
            failure_cleanup_commands(candidate, candidate)?
        };
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        for command in graphics {
            envelope.push_command(&command).map_err(|error| {
                KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
            })?;
        }
        if self.last_cell_bytes.as_deref() != Some(cell_bytes) {
            envelope.push_cells_after_graphics(cell_bytes);
        }
        ensure_output_budget(
            &envelope,
            maximum_output,
            "Kitty failure cleanup exceeds the terminal output budget",
        )?;
        let replacement =
            Self::for_generation(endpoint.0, endpoint.1.to_owned()).with_cell_bytes(cell_bytes);
        Ok((replacement, envelope))
    }

    /// Prepare cleanup against a trusted current terminal endpoint.
    ///
    /// Same-route cleanup emits bounded delete commands even when a resize has
    /// advanced the session generation. A changed route cannot safely address
    /// the old Kitty ids, so the returned empty candidate abandons them.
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
        let maximum_output = bounded_output_budget(maximum_output);
        let same_route = self.generation.as_ref().is_some_and(|current| {
            current.1 == generation.route() && generation.session() >= current.0
        });
        if same_route
            && self.generation.as_ref().is_some_and(|current| current.0 == generation.session())
        {
            return self.prepare_cleanup(cell_bytes, maximum_output);
        }
        if cell_bytes.len() > maximum_output {
            return Err(KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty cleanup cell bytes exceed the terminal output budget",
            ));
        }
        let old_cleanup = if same_route {
            self.prepare_cleanup(&[], maximum_output)?.1
        } else {
            KittyFrameEnvelope::new(Vec::new())
        };
        let same_endpoint = self.generation.as_ref().is_some_and(|current| {
            current.0 == generation.session() && current.1 == generation.route()
        });
        let cells_changed = !same_endpoint || self.last_cell_bytes.as_deref() != Some(cell_bytes);
        let candidate = Self::for_generation(generation.session(), generation.route().to_owned())
            .without_state()
            .with_cell_bytes(cell_bytes);
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        envelope.push_graphics(old_cleanup.into_bytes());
        if cells_changed {
            envelope.push_cells_after_graphics(cell_bytes);
        }
        ensure_output_budget(
            &envelope,
            maximum_output,
            "Kitty cleanup exceeds the terminal output budget",
        )?;
        Ok((candidate, envelope))
    }

    /// Return whether the bridge retains any terminal-side identity.
    #[must_use]
    pub fn has_state(&self) -> bool {
        !self.resources.is_empty()
            || !self.images.is_empty()
            || !self.placement_tokens.is_empty()
            || !self.placement_geometry.is_empty()
    }

    /// Record a successfully written cell frame for idle-frame suppression.
    ///
    /// Cell-only callers bypass graphics preparation, so they use this small
    /// commit hook to keep the bridge's output cache aligned with the terminal.
    pub fn commit_cell_bytes(&mut self, cell_bytes: &[u8]) {
        self.last_cell_bytes = Some(cell_bytes.to_vec());
    }

    /// Invalidate the retained cell frame without retiring graphics state.
    ///
    /// A successful resize changes the terminal cell viewport while existing
    /// Kitty identities still require explicit cleanup by the next frame.
    pub fn invalidate_cell_cache(&mut self) {
        self.last_cell_bytes = None;
    }

    fn prepare_without_proof(
        &self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
    ) -> (Self, KittyFrameEnvelope) {
        let generation = (plan.geometry.session_generation, plan.geometry.route_generation.clone());
        let newer_generation = self.generation.as_ref().is_some_and(|current| {
            generation.0 > current.0 || generation.0 == current.0 && generation.1 != current.1
        });
        if newer_generation {
            // A session/route replacement cannot prove the old endpoint still
            // owns these ids. Do not emit stale deletes on the new route; the
            // empty candidate is published only after its cell envelope
            // succeeds.
            let candidate =
                self.for_plan_generation(plan).without_state().with_cell_bytes(cell_bytes);
            return (candidate, KittyFrameEnvelope::new(cell_bytes.to_vec()));
        }
        self.prepare_cell_only(cell_bytes)
    }

    fn prepare_cell_only(&self, cell_bytes: &[u8]) -> (Self, KittyFrameEnvelope) {
        let changed = self.last_cell_bytes.as_deref() != Some(cell_bytes);
        let mut candidate = self.clone();
        if changed {
            candidate.last_cell_bytes = Some(cell_bytes.to_vec());
        }
        let envelope = if changed {
            KittyFrameEnvelope::new(cell_bytes.to_vec())
        } else {
            KittyFrameEnvelope::new(Vec::new())
        };
        (candidate, envelope)
    }

    fn with_cell_bytes(mut self, cell_bytes: &[u8]) -> Self {
        self.last_cell_bytes = Some(cell_bytes.to_vec());
        self
    }

    fn without_state(mut self) -> Self {
        let session_generation = self.generation.as_ref().map_or(0, |generation| generation.0);
        self.resources = Arc::new(GraphicsResourceLedger::new());
        self.images = TerminalImageResidencyLedger::for_session(session_generation);
        self.placements = TerminalPlacementLedger::for_session(session_generation);
        self.resource_keys.clear();
        self.resource_ids.clear();
        self.placement_tokens.clear();
        self.placement_geometry.clear();
        self.last_cell_bytes = None;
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
            resource_ids: BTreeSet::new(),
            placement_tokens: BTreeMap::new(),
            placement_geometry: BTreeMap::new(),
            last_cell_bytes: None,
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
        maximum_encoded_bytes: usize,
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
        let allow_in_place_update = supports_in_place_update(plan, graphics);
        let cells_changed = self.last_cell_bytes.as_deref() != Some(cell_bytes);
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        let mut desired_resources = BTreeMap::<(u64, u64), &KittyFrameResource>::new();
        let mut desired_resource_ids = std::collections::BTreeSet::new();
        let resident_resource_keys = plan.resident_resource_keys();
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
            })?
            .with_field(KittyField::CursorMovement(KittyCursorMovement::Stay));
            self.placement_geometry.insert(placement.id, result);
            if changed {
                let cursor = absolute_cursor_position(result.footprint)?;
                placement_commands.push((entry.key(), cursor, command));
            }
        }

        let mut upload_slots = KittyUploadSlots::default();
        for ((id, generation), image) in transfer_images {
            let resource = desired_resources.get(&(id, generation)).copied().ok_or_else(|| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    "Kitty transfer resource disappeared",
                )
            })?;
            upload_slots.reserve()?;
            let transfer = (|| -> Result<KittyTransferFrame, KittyFramePlanError> {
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
                check_encoded_budget(transfer.as_bytes().len(), maximum_encoded_bytes)?;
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
        let has_placements = !placement_commands.is_empty();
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
        if cells_changed {
            envelope.push_cells_after_graphics(cell_bytes);
            self.last_cell_bytes = Some(cell_bytes.to_vec());
        }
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
        let has_old = self.resource_ids.contains(&id);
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
        self.resource_ids.insert(id);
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
