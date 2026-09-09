//! Backend-neutral input consumed by the Kitty frame envelope.
//!
//! The engine owns the renderer-neutral frame artifact. This adapter owns the
//! final Kitty ids and commands, and only runs when a current geometry and
//! Kitty-media proof are supplied.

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
        validate_visible_destination(plan, placement)?;
    }
    Ok(())
}

fn preflight_output_budget(
    bridge: &KittyFrameBridge,
    cell_bytes: &[u8],
    plan: &KittyFramePlan,
    maximum_output: usize,
    maximum_encoded_bytes: usize,
) -> Result<(), KittyFramePlanError> {
    let maximum_output = bounded_output_budget(maximum_output);
    // Base64 plus APC framing is bounded below by the raw payload and below
    // the conservative two-byte-per-input estimate. Account for command
    // headers before any resource bytes are cloned into a terminal ledger.
    let mut estimate =
        if bridge.last_cell_bytes.as_deref() == Some(cell_bytes) { 0 } else { cell_bytes.len() };
    let resident_resource_keys = plan.resident_resource_keys();
    for resource in &plan.resources {
        if !resident_resource_keys.contains(&(resource.id, resource.generation)) {
            continue;
        }
        let confirmed = bridge
            .resource_keys
            .get(&(resource.id, resource.generation))
            .and_then(|key| {
                bridge.images.lookup(TerminalImageResidencyKey::new(*key, KittyFormat::Rgba)).ok()
            })
            .is_some_and(TerminalImageResidency::is_confirmed);
        if confirmed {
            continue;
        }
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
        check_encoded_budget(encoded, maximum_encoded_bytes)?;
        estimate = estimate.checked_add(encoded).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty frame output byte estimate overflowed",
            )
        })?;
    }
    let visible_placements =
        plan.placements.iter().filter(|placement| placement.visible_destination.is_some()).count();
    let same_route = bridge
        .generation
        .as_ref()
        .is_some_and(|generation| generation.1 == plan.geometry.route_generation);
    let stale_session = bridge
        .generation
        .as_ref()
        .is_some_and(|generation| same_route && plan.geometry.session_generation > generation.0);
    let placement_cleanup = if stale_session {
        bridge.placement_tokens.len()
    } else if same_route {
        // Count the retained placement set as cleanup work. A same-id
        // geometry or image change may require delete-then-create lowering;
        // overestimating here keeps the candidate within its output budget
        // before any bridge state is mutated.
        bridge.placement_tokens.len()
    } else {
        0
    };
    let image_cleanup = if stale_session {
        bridge.images.len()
    } else if same_route {
        bridge
            .images
            .residencies()
            .filter(|image| {
                !resident_resource_keys.iter().any(|pair| {
                    bridge
                        .resource_keys
                        .get(pair)
                        .is_some_and(|resource| *resource == image.resource())
                })
            })
            .count()
    } else {
        0
    };
    let placement_bytes = visible_placements
        .checked_add(placement_cleanup)
        .and_then(|count| count.checked_add(image_cleanup))
        .and_then(|count| count.checked_mul(512))
        .ok_or_else(|| {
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

fn validate_encoded_budget(maximum: usize) -> Result<(), KittyFramePlanError> {
    if maximum == 0 || maximum > MAX_KITTY_ENCODED_BYTES {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            format!(
                "Kitty encoded graphics budget {maximum} exceeds maximum {MAX_KITTY_ENCODED_BYTES}"
            ),
        ));
    }
    Ok(())
}

fn check_encoded_budget(bytes: usize, maximum: usize) -> Result<(), KittyFramePlanError> {
    if bytes > maximum {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::LimitExceeded,
            format!("Kitty encoded graphics bytes {bytes} exceed maximum {maximum}"),
        ));
    }
    Ok(())
}

/// Keep one cell of overscan around the terminal viewport. This admits the
/// next virtualized item without retaining an unbounded offscreen list.
fn resident_resource_keys(plan: &KittyFramePlan) -> BTreeSet<(u64, u64)> {
    let window = ClipRect::new(0, 0, plan.geometry.window_width, plan.geometry.window_height);
    plan.placements
        .iter()
        .filter_map(|placement| {
            if placement.visible_destination.is_some()
                || (placement.destination.intersect(window).is_none()
                    && intersects_near_window(placement.destination, &plan.geometry))
            {
                Some((placement.resource_id, placement.resource_generation))
            } else {
                None
            }
        })
        .collect()
}

fn intersects_near_window(destination: ClipRect, geometry: &KittyFrameGeometry) -> bool {
    let margin_x =
        i64::from(geometry.cell_width).saturating_mul(i64::from(DEFAULT_KITTY_NEAR_VISIBLE_CELLS));
    let margin_y =
        i64::from(geometry.cell_height).saturating_mul(i64::from(DEFAULT_KITTY_NEAR_VISIBLE_CELLS));
    let left = -margin_x;
    let top = -margin_y;
    let right = i64::from(geometry.window_width).saturating_add(margin_x);
    let bottom = i64::from(geometry.window_height).saturating_add(margin_y);
    let destination_left = i64::from(destination.x);
    let destination_top = i64::from(destination.y);
    let destination_right = destination_left.saturating_add(i64::from(destination.width));
    let destination_bottom = destination_top.saturating_add(i64::from(destination.height));
    destination_left < right
        && destination_right > left
        && destination_top < bottom
        && destination_bottom > top
}

fn preflight_cleanup_budget(
    cell_bytes: &[u8],
    bridge: &KittyFrameBridge,
    maximum_output: usize,
) -> Result<(), KittyFramePlanError> {
    let identities =
        bridge.placement_tokens.len().checked_add(bridge.images.len()).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::LimitExceeded,
                "Kitty cleanup byte estimate overflowed",
            )
        })?;
    let cells =
        if bridge.last_cell_bytes.as_deref() == Some(cell_bytes) { 0 } else { cell_bytes.len() };
    let estimate = identities
        .checked_mul(512)
        .and_then(|bytes| bytes.checked_add(cells))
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

fn resource_identity(resource: GraphicsResourceKey) -> (u64, u64) {
    (resource.id().get(), resource.generation())
}

fn validate_visible_destination(
    plan: &KittyFramePlan,
    placement: &KittyFramePlacement,
) -> Result<(), KittyFramePlanError> {
    let Some(visible) = placement.visible_destination else {
        return Ok(());
    };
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
    if !contains_window(plan.geometry.window_width, plan.geometry.window_height, visible) {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty frame visible destination is outside the terminal window",
        ));
    }
    Ok(())
}

fn contains_window(width: u32, height: u32, visible: ClipRect) -> bool {
    let Some(right) = visible.right() else { return false };
    let Some(bottom) = visible.bottom() else { return false };
    visible.x >= 0 && visible.y >= 0 && right <= i64::from(width) && bottom <= i64::from(height)
}

fn absolute_cursor_position(
    footprint: TerminalPlacementGeometry,
) -> Result<Vec<u8>, KittyFramePlanError> {
    if footprint.x < 0 || footprint.y < 0 {
        return Err(KittyFramePlanError::new(
            KittyFramePlanErrorKind::Geometry,
            "Kitty visible placement does not have an absolute terminal origin",
        ));
    }
    let column = u64::try_from(footprint.x)
        .ok()
        .and_then(|column| column.checked_add(1))
        .ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty placement column exceeds the terminal coordinate range",
            )
        })?;
    let row =
        u64::try_from(footprint.y).ok().and_then(|row| row.checked_add(1)).ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty placement row exceeds the terminal coordinate range",
            )
        })?;
    let column = column.to_string();
    let row = row.to_string();
    let mut bytes = Vec::with_capacity(3 + row.len() + column.len());
    bytes.extend_from_slice(b"\x1b[");
    bytes.extend_from_slice(row.as_bytes());
    bytes.push(b';');
    bytes.extend_from_slice(column.as_bytes());
    bytes.push(b'H');
    Ok(bytes)
}

fn ensure_output_budget(
    envelope: &KittyFrameEnvelope,
    maximum_output: usize,
    message: &'static str,
) -> Result<(), KittyFramePlanError> {
    if envelope.len() > bounded_output_budget(maximum_output) {
        return Err(KittyFramePlanError::new(KittyFramePlanErrorKind::LimitExceeded, message));
    }
    Ok(())
}

fn bounded_output_budget(maximum_output: usize) -> usize {
    if maximum_output == usize::MAX { MAX_KITTY_FRAME_OUTPUT_BYTES } else { maximum_output }
}

fn failure_cleanup_commands(
    source: &KittyFrameBridge,
    candidate: &KittyFrameBridge,
) -> Result<Vec<KittyCommand>, KittyFramePlanError> {
    let mut placements = BTreeMap::<(u32, u32), TerminalPlacement>::new();
    let mut images = BTreeMap::<u32, TerminalImageResidency>::new();
    for bridge in [source, candidate] {
        for placement in bridge.placement_tokens.values().copied() {
            placements
                .entry((placement.image_id().get(), placement.id().get()))
                .or_insert(placement);
        }
        for image in bridge.images.residencies() {
            images.entry(image.image_id().get()).or_insert(image);
        }
    }
    let mut commands = Vec::with_capacity(placements.len().saturating_add(images.len()));
    for placement in placements.into_values() {
        let plan = KittyDeletePlan::for_placement(placement).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        let command = plan.commands().next().cloned().ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty placement cleanup plan is empty",
            )
        })?;
        commands.push(command);
    }
    for image in images.into_values() {
        let plan = KittyDeletePlan::for_image(image, []).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::Geometry, error.to_string())
        })?;
        let command = plan.commands().next().cloned().ok_or_else(|| {
            KittyFramePlanError::new(
                KittyFramePlanErrorKind::Geometry,
                "Kitty image cleanup plan is empty",
            )
        })?;
        commands.push(command);
    }
    Ok(commands)
}

fn supports_in_place_update(plan: &KittyFramePlan, graphics: &KittyGraphicsCapabilities) -> bool {
    graphics.generation.session() == plan.geometry.session_generation
        && graphics.generation.route() == plan.geometry.route_generation
        && graphics.composition.supports(crate::CompositionFeature::InteractivePlacement)
        && graphics.transfer.session_generation == plan.geometry.session_generation
        && (graphics.transfer.supports(TransferMedia::Direct)
            || graphics.transfer.supports(TransferMedia::Chunked))
}

fn proof_matches(
    plan: &KittyFramePlan,
    geometry: Option<&TerminalTextGeometryCapabilities>,
    graphics: Option<&KittyGraphicsCapabilities>,
) -> bool {
    let Some(geometry) = geometry else { return false };
    let Some(graphics) = graphics else { return false };
    geometry_matches(plan, geometry)
        && graphics_matches(plan, graphics)
        && geometry.supports_compositing()
        && graphics.supports_media()
        && graphics.encoding.supports_encoding(crate::GraphicsEncoding::RawRgba)
        && static_profile_matches(plan, geometry, graphics)
}

fn static_profile_matches(
    plan: &KittyFramePlan,
    geometry: &TerminalTextGeometryCapabilities,
    graphics: &KittyGraphicsCapabilities,
) -> bool {
    let profile = &graphics.static_profile;
    let generation = &graphics.generation;
    if !profile.supports_base(generation)
        || !profile.supports(KittyStaticFeature::Cleanup, generation)
    {
        return false;
    }
    let visible = plan
        .placements
        .iter()
        .filter(|placement| placement.visible_destination.is_some())
        .collect::<Vec<_>>();
    if visible.is_empty() {
        return true;
    }
    if !profile.supports(KittyStaticFeature::TextCoexistence, generation) {
        return false;
    }
    if visible.len() > 1 && !profile.supports(KittyStaticFeature::StaticComposition, generation) {
        return false;
    }
    visible.iter().all(|placement| {
        (!placement_requires_crop(placement)
            || profile.supports(KittyStaticFeature::Crop, generation))
            && (!placement_requires_offset(placement, geometry)
                || profile.supports(KittyStaticFeature::Offset, generation))
            && (placement.z_index == 0 || profile.supports(KittyStaticFeature::ZOrder, generation))
    })
}

fn placement_requires_crop(placement: &KittyFramePlacement) -> bool {
    placement.crop.is_some()
        || placement.visible_destination.is_some_and(|visible| visible != placement.destination)
}

fn placement_requires_offset(
    placement: &KittyFramePlacement,
    geometry: &TerminalTextGeometryCapabilities,
) -> bool {
    let Some(cell) = geometry.cell_dimensions() else { return true };
    let Some(visible) = placement.visible_destination else { return false };
    visible.x.rem_euclid(i32::try_from(cell.width).unwrap_or(i32::MAX)) != 0
        || visible.y.rem_euclid(i32::try_from(cell.height).unwrap_or(i32::MAX)) != 0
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
        && capabilities.transfer.session_generation == plan.geometry.session_generation
        && (capabilities.transfer.supports(TransferMedia::Direct)
            || capabilities.transfer.supports(TransferMedia::Chunked))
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
    use sytui_engine::{
        CrossPlaneClipChain, Engine, FramePipelineOptions, GraphicsFramePlacement,
        GraphicsFramePlan, GraphicsFrameResource, LayoutResult, LayoutViewport, NativeTextSource,
        PaintClip, PaintClipChain, PaintNode, PaintRect, PaintResourceRef, PixelDimensions,
        PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
        RgbaSurface, RgbaSurfaceLimits,
    };
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation,
        MutationBatch, PropertyValue, TransactionId,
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
        proof_for(7, "kitty")
    }

    fn proof_for(
        session: u64,
        route: &str,
    ) -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
        let mut text = TerminalTextGeometryCapabilities::new(session);
        text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
        text.observe_window_pixels(crate::WindowPixels::new(80, 80));
        assert_eq!(
            text.reconcile_with_size(crate::TerminalSize::new(10, 5)),
            crate::GeometryConfidence::Observed
        );
        let generation = ProbeGeneration::new(session, route).expect("generation");
        let evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            session,
            1,
        );
        let graphics = KittyGraphicsCapabilities::complete_static_for_test(
            generation,
            TransferRouteEvidence::new(TransferRoute::Local, evidence),
        );
        (text, graphics)
    }

    fn interactive_proof() -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
        let (text, mut graphics) = proof();
        graphics.composition.interactive_placement = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            7,
            2,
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

    #[test]
    fn encoded_graphics_budget_is_checked_before_transfer_framing() {
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (text, graphics) = proof();
        let error = KittyFrameBridge::new()
            .prepare_with_graphics_budget(b"cells", &plan, Some(&text), Some(&graphics), 1024, 1)
            .expect_err("encoded budget");
        assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
        assert!(error.message().contains("encoded graphics bytes"));
        assert!(error.message().contains("maximum 1"));
    }

    #[test]
    fn upload_slots_release_after_each_serial_transfer() {
        let mut slots = KittyUploadSlots::default();
        slots.reserve().expect("first upload slot");
        assert!(slots.reserve().is_err());
        slots.release();
        slots.reserve().expect("released upload slot");
        slots.release();
        assert_eq!(slots.in_flight, 0);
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
        let placement = b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\";
        assert!(first.as_bytes().windows(placement.len()).any(|window| window == placement));
        assert!(first.as_bytes().ends_with(b"cells"));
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
        assert_eq!(
            movement.as_bytes(),
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
        movement.write_to(&mut session, None).expect("movement write");
        bridge = next;

        let retired = bridge_plan(ClipRect::new(8, 0, 8, 16), None);
        let (next, cleanup) =
            bridge.prepare(b"", &retired, Some(&text), Some(&graphics)).expect("retirement frame");
        assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\");
        cleanup.write_to(&mut session, None).expect("retirement write");
        bridge = next;
        assert_eq!(bridge.placement_count(), 0);
        assert_eq!(bridge.residency_count(), 0);
    }

    #[test]
    fn bridge_uses_the_current_visible_origin_after_nested_negative_scroll() {
        let (text, graphics) = proof();
        let nested = bridge_plan(ClipRect::new(-24, -16, 32, 32), Some(ClipRect::new(0, 0, 8, 16)));
        let (_, frame) = KittyFrameBridge::new()
            .prepare(b"", &nested, Some(&text), Some(&graphics))
            .expect("negative nested placement");
        assert!(frame.as_bytes().ends_with(
            b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        ));
        assert!(!frame.as_bytes().windows(5).any(|window| window == b"-24"));
        assert!(!frame.as_bytes().windows(4).any(|window| window == b"-16"));
    }

    #[test]
    fn fully_offscreen_plan_does_not_retain_or_transfer_resources() {
        let (text, graphics) = proof();
        let hidden = bridge_plan(ClipRect::new(8, 0, 8, 16), None);
        let (bridge, frame) = KittyFrameBridge::new()
            .prepare(b"cells", &hidden, Some(&text), Some(&graphics))
            .expect("offscreen frame");
        assert_eq!(frame.as_bytes(), b"cells");
        assert!(!frame.has_graphics());
        assert!(!bridge.has_state());
    }

    #[test]
    fn near_visible_resource_is_warmed_without_a_stale_placement() {
        let (text, graphics) = proof();
        let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
        let (mut bridge, frame) = KittyFrameBridge::new()
            .prepare(b"cells", &near, Some(&text), Some(&graphics))
            .expect("near-visible frame");
        assert_eq!(frame.as_bytes(), b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/////w==\x1b\\cells");
        assert_eq!(bridge.resource_count(), 1);
        assert_eq!(bridge.residency_count(), 1);
        assert_eq!(bridge.placement_count(), 0);

        let visible = bridge_plan(ClipRect::new(72, 0, 8, 16), Some(ClipRect::new(72, 0, 8, 16)));
        let (_, frame) = bridge
            .prepare(b"", &visible, Some(&text), Some(&graphics))
            .expect("near-visible entry");
        assert_eq!(
            frame.as_bytes(),
            b"\x1b7\x1b[1;10H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
    }

    #[test]
    fn leaving_the_near_visible_set_retires_the_image_before_cells() {
        let (text, graphics) = proof();
        let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
        let (bridge, _) = KittyFrameBridge::new()
            .prepare(b"", &near, Some(&text), Some(&graphics))
            .expect("near-visible frame");
        let far = bridge_plan(ClipRect::new(96, 0, 8, 16), None);
        let (bridge, cleanup) = bridge
            .prepare(b"cells", &far, Some(&text), Some(&graphics))
            .expect("near-visible retirement");
        assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,d=I\x1b\\cells");
        assert!(!bridge.has_state());
    }

    #[test]
    fn recycled_application_placement_keeps_the_other_resident_resource() {
        let (text, graphics) = proof();
        let second_resource = KittyFrameResource {
            id: 2,
            generation: 1,
            width: 1,
            height: 1,
            rgba: vec![1, 2, 3, 4],
        };
        let mut initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        initial.resources.push(second_resource.clone());
        initial.placements.extend([
            KittyFramePlacement {
                id: 2,
                resource_id: 2,
                destination: ClipRect::new(80, 0, 8, 16),
                visible_destination: None,
                ..initial.placements[0]
            },
            KittyFramePlacement {
                id: 3,
                resource_id: 1,
                destination: ClipRect::new(80, 80, 8, 16),
                visible_destination: None,
                ..initial.placements[0]
            },
        ]);
        let (bridge, _) = KittyFrameBridge::new()
            .prepare(b"", &initial, Some(&text), Some(&graphics))
            .expect("initial resident set");
        assert_eq!(initial.resources.len(), 2);
        assert_eq!(
            initial.resident_resource_keys(),
            [(1, 1), (2, 1)].into_iter().collect::<BTreeSet<_>>()
        );
        assert_eq!(bridge.residency_count(), 2);
        assert_eq!(bridge.resource_count(), 2);

        let mut recycled =
            bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
        recycled.placements[0].resource_id = 2;
        recycled.resources.push(second_resource);
        recycled.placements.push(KittyFramePlacement {
            id: 3,
            resource_id: 1,
            destination: ClipRect::new(80, 80, 8, 16),
            visible_destination: None,
            ..recycled.placements[0]
        });
        let (mut bridge, frame) = bridge
            .prepare(b"", &recycled, Some(&text), Some(&graphics))
            .expect("recycled placement");
        assert!(frame.as_bytes().windows(15).any(|window| window == b"a=d,i=1,p=1,d=i"));
        assert!(frame.as_bytes().windows(11).any(|window| window == b"a=p,i=2,p=2"));
        assert_eq!(bridge.resource_count(), 2);
        assert_eq!(bridge.residency_count(), 2);
        assert_eq!(bridge.placement_count(), 1);
    }

    #[test]
    fn stale_resize_plan_preserves_the_published_graphics_candidate() {
        let (text, graphics) = proof();
        let current = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (mut bridge, _) = KittyFrameBridge::new()
            .prepare(b"", &current, Some(&text), Some(&graphics))
            .expect("current frame");
        let mut stale = current;
        stale.geometry.resize_generation = 0;
        let (mut candidate, frame) = bridge
            .prepare(b"cells", &stale, Some(&text), Some(&graphics))
            .expect("stale frame is held");
        assert_eq!(frame.as_bytes(), b"cells");
        assert!(!frame.has_graphics());
        assert_eq!(candidate.placement_count(), bridge.placement_count());
        assert_eq!(candidate.residency_count(), bridge.residency_count());
    }

    #[test]
    fn subcell_scroll_reissues_the_placement_for_a_changed_pixel_offset() {
        let (text, graphics) = proof();
        let initial = bridge_plan(ClipRect::new(0, 0, 7, 16), Some(ClipRect::new(0, 0, 7, 16)));
        let (bridge, _) = KittyFrameBridge::new()
            .prepare(b"", &initial, Some(&text), Some(&graphics))
            .expect("initial subcell placement");
        let moved = bridge_plan(ClipRect::new(1, 0, 7, 16), Some(ClipRect::new(1, 0, 7, 16)));
        let (_, frame) =
            bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("subcell movement");
        assert_eq!(
            frame.as_bytes(),
            b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,X=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
    }

    #[test]
    fn unsupported_interactive_evidence_recreates_with_absolute_positioning() {
        let (text, graphics) = proof();
        let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;

        let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
        let (_, movement) =
            bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
        assert!(movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert!(movement.as_bytes().windows(6).any(|window| window == b"\x1b[1;2H"));
        assert!(movement.as_bytes().windows(5).any(|window| window == b"p=2,x"));
        assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    }

    #[test]
    fn trusted_interactive_evidence_preserves_same_placement_id() {
        let (text, graphics) = interactive_proof();
        let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;

        let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
        let (_, movement) =
            bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
        assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert!(movement.as_bytes().windows(5).any(|window| window == b"p=1,x"));
        assert!(!movement.as_bytes().windows(5).any(|window| window == b"p=2,x"));
    }

    #[test]
    fn unchanged_frame_emits_no_cell_or_graphics_bytes() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (bridge, first) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&text), Some(&graphics))
            .expect("initial frame");
        assert!(!first.is_empty());

        let (mut candidate, repeat) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("unchanged frame");
        assert!(repeat.is_empty());
        assert!(!repeat.has_graphics());
        assert_eq!(candidate.resource_count(), 1);
        assert_eq!(candidate.residency_count(), 1);
        assert_eq!(candidate.placement_count(), 1);
    }

    #[test]
    fn resize_invalidates_cells_without_retiring_graphics_state() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (mut bridge, _) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&text), Some(&graphics))
            .expect("initial frame");
        bridge.invalidate_cell_cache();

        let mut resized = plan;
        resized.geometry.resize_generation = 2;
        let (mut candidate, frame) = bridge
            .prepare(b"cells", &resized, Some(&text), Some(&graphics))
            .expect("resized frame");
        assert_eq!(frame.as_bytes(), b"cells");
        assert_eq!(candidate.resource_count(), 1);
        assert_eq!(candidate.residency_count(), 1);
        assert_eq!(candidate.placement_count(), 1);
    }

    #[test]
    fn interactive_movement_reuses_resource_and_updates_placement_in_place() {
        let (text, graphics) = interactive_proof();
        let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (bridge, _) = KittyFrameBridge::new()
            .prepare(b"cells", &initial, Some(&text), Some(&graphics))
            .expect("initial frame");

        let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
        let (mut candidate, movement) =
            bridge.prepare(b"cells", &moved, Some(&text), Some(&graphics)).expect("movement frame");
        assert_eq!(
            movement.as_bytes(),
            b"\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
        assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
        assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert_eq!(candidate.resource_count(), 1);
        assert_eq!(candidate.residency_count(), 1);
        assert_eq!(candidate.placement_count(), 1);
    }

    #[test]
    fn cleanup_is_idempotent_after_the_first_successful_retirement() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let (bridge, _) = KittyFrameBridge::new()
            .prepare(b"cells", &plan, Some(&text), Some(&graphics))
            .expect("initial frame");
        let generation = ProbeGeneration::new(7, "kitty").expect("generation");
        let (mut clean, cleanup) = bridge
            .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
            .expect("cleanup");
        assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\");
        assert_eq!(clean.resource_count(), 0);
        assert_eq!(clean.residency_count(), 0);
        assert_eq!(clean.placement_count(), 0);

        let (repeat, idle) = clean
            .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
            .expect("idempotent cleanup");
        assert!(idle.is_empty());
        assert!(!repeat.has_state());
    }

    #[test]
    fn fresh_visibility_recomputes_subcell_offset_even_when_footprint_is_unchanged() {
        let (text, graphics) = interactive_proof();
        let mut initial =
            bridge_plan(ClipRect::new(0, 0, 16, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;
        initial.placements[0].visible_destination = Some(ClipRect::new(1, 0, 7, 16));
        let (_, update) =
            bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("fresh visibility");
        assert!(!update.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert!(update.as_bytes().windows(3).any(|window| window == b"X=1"));
        assert!(update.as_bytes().windows(5).any(|window| window == b"p=1,x"));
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
    fn failed_reflow_cleanup_retains_old_and_candidate_placement_ids() {
        let (text, graphics) = proof();
        let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("initial write");
        bridge = next;

        let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
        let (candidate, _) =
            bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
        let generation = ProbeGeneration::new(7, "kitty").expect("generation");
        let (_, cleanup) = bridge
            .prepare_cleanup_after_failure(&candidate, b"cells", usize::MAX, &generation)
            .expect("failure cleanup");
        let bytes = cleanup.as_bytes();
        assert!(bytes.windows(6).any(|window| window == b"p=1,d="));
        assert!(bytes.windows(6).any(|window| window == b"p=2,d="));
        let first_delete = bytes
            .windows(6)
            .position(|window| window == b"p=1,d=")
            .unwrap_or_else(|| panic!("old placement delete"));
        let second_delete = bytes
            .windows(6)
            .position(|window| window == b"p=2,d=")
            .unwrap_or_else(|| panic!("candidate placement delete"));
        let image_free = bytes
            .windows(3)
            .position(|window| window == b"d=I")
            .unwrap_or_else(|| panic!("image free"));
        assert!(first_delete < second_delete && second_delete < image_free);
        assert!(bytes.ends_with(b"cells"));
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

        let generation = ProbeGeneration::new(7, "kitty").expect("generation");
        let (clean, cleanup) = bridge
            .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
            .expect("capability downgrade cleanup");
        assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert_eq!(bridge.residency_count(), 1);
        assert_eq!(clean.residency_count(), 0);
        cleanup.write_to(&mut session, None).expect("cleanup write");
    }

    #[test]
    fn missing_kitty_proof_keeps_cell_fallback_free_of_unproven_deletes() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let bridge = KittyFrameBridge::new();
        let (bridge, first) =
            bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("write");

        let (_, fallback) =
            bridge.prepare(b"cells", &plan, Some(&text), None).expect("cell fallback");
        assert_eq!(fallback.as_bytes(), b"cells");
        assert!(bridge.has_state());
    }

    #[test]
    fn route_change_never_sends_cleanup_to_the_replacement_endpoint() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let mut bridge = KittyFrameBridge::new();
        let (next, first) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("write");
        bridge = next;
        let candidate = bridge
            .prepare_cleanup_after_failure(
                &bridge,
                b"cells",
                usize::MAX,
                &ProbeGeneration::new(7, "other-route").expect("generation"),
            )
            .expect("route cleanup");
        assert_eq!(candidate.1.as_bytes(), b"cells");
        assert!(!candidate.1.as_bytes().windows(4).any(|window| window == b"a=d,"));
    }

    #[test]
    fn failed_new_route_frame_cleans_current_route_candidate_ids() {
        let (text, graphics) = proof();
        let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let bridge = KittyFrameBridge::new();
        let (bridge, first) =
            bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("frame");
        assert_eq!(
            bridge.generation.as_ref().map(|generation| generation.1.as_str()),
            Some("kitty")
        );
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("write");
        let mut changed = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        changed.geometry.session_generation = 8;
        changed.geometry.route_generation = String::from("other-route");
        changed.placements[0].id = 2;
        changed.placements.push(KittyFramePlacement {
            id: 3,
            source_order: 1,
            ..changed.placements[0]
        });
        let (next_text, mut next_graphics) = proof_for(8, "other-route");
        next_graphics.composition.static_composition = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            8,
            2,
        );
        let (candidate, _) = bridge
            .prepare(b"", &changed, Some(&next_text), Some(&next_graphics))
            .expect("new route frame");
        assert_eq!(
            candidate.generation.as_ref().map(|generation| generation.1.as_str()),
            Some("other-route")
        );
        assert_eq!(candidate.placement_tokens.keys().copied().collect::<Vec<_>>(), vec![2, 3]);
        let cleanup = bridge
            .prepare_cleanup_after_failure(
                &candidate,
                b"cells",
                usize::MAX,
                &ProbeGeneration::new(8, "other-route").expect("generation"),
            )
            .expect("candidate cleanup")
            .1;
        assert!(cleanup.as_bytes().windows(5).any(|window| window == b"p=2,d"));
    }

    #[test]
    fn same_route_resize_cleanup_precedes_cells_before_namespace_reuse() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let bridge = KittyFrameBridge::new();
        let (bridge, first) =
            bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("write");
        let resized = ProbeGeneration::new(8, "kitty").expect("generation");
        let (candidate, cleanup) = bridge
            .prepare_cleanup_for_generation(b"cells", usize::MAX, &resized)
            .expect("same route cleanup");
        assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
        assert!(cleanup.as_bytes().ends_with(b"cells"));
        assert!(!candidate.has_state());
    }

    #[test]
    fn same_route_generation_reset_cleans_old_namespace_before_new_frame() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let bridge = KittyFrameBridge::new();
        let (bridge, first) =
            bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("write");
        let mut next_plan =
            bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        next_plan.geometry.session_generation = 8;
        let (next_text, next_graphics) = proof_for(8, "kitty");
        next_plan.geometry.cell_width = 8;
        next_plan.geometry.cell_height = 16;
        next_plan.geometry.window_width = 80;
        next_plan.geometry.window_height = 80;
        let (_, frame) = bridge
            .prepare(b"cells", &next_plan, Some(&next_text), Some(&next_graphics))
            .expect("reset frame");
        let bytes = frame.as_bytes();
        let delete = bytes
            .windows(4)
            .position(|window| window == b"a=d,")
            .unwrap_or_else(|| panic!("old cleanup"));
        let transfer = bytes
            .windows(4)
            .position(|window| window == b"a=t,")
            .unwrap_or_else(|| panic!("new transfer"));
        assert!(delete < transfer);
        assert!(bytes.ends_with(b"cells"));
    }

    #[test]
    fn older_same_route_generation_cannot_repopulate_graphics_state() {
        let (text, graphics) = proof();
        let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let bridge = KittyFrameBridge::new();
        let (bridge, first) =
            bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
        let mut session = crate::TerminalSession::open_headless(
            crate::testing::FakeTerminalIo::default(),
            crate::testing::FakeTerminalPlatform::default(),
        )
        .expect("session");
        first.write_to(&mut session, None).expect("write");
        let mut stale = plan;
        stale.geometry.session_generation = 6;
        let (mut candidate, fallback) =
            bridge.prepare(b"cells", &stale, Some(&text), Some(&graphics)).expect("stale fallback");
        assert_eq!(fallback.as_bytes(), b"cells");
        assert_eq!(candidate.placement_count(), 1);
    }

    #[test]
    fn oversized_scene_is_rejected_before_bridge_state_admission() {
        let (text, graphics) = proof();
        let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
        let template = plan.placements[0];
        for id in 2..=u64::try_from(crate::MAX_TERMINAL_PLACEMENTS).unwrap_or(u64::MAX) + 1 {
            plan.placements.push(KittyFramePlacement { id, source_order: id, ..template });
        }
        let bridge = KittyFrameBridge::new();
        let error = bridge
            .prepare(b"cells", &plan, Some(&text), Some(&graphics))
            .expect_err("placement bound");
        assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
        assert_eq!(bridge.resource_count(), 0);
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

    const LOCAL_COLUMNS: u16 = 16;
    const LOCAL_ROWS: u32 = 2;
    const LOCAL_ROOT: u64 = 1;
    const LOCAL_NATIVE: u64 = 2;
    const LOCAL_RASTER: u64 = 3;
    const LOCAL_NEIGHBOR: u64 = 4;

    fn local_handle(node: u64) -> sytui_protocol::HostHandle {
        sytui_protocol::HostHandle::new(
            sytui_protocol::SessionId::new(1).expect("session"),
            sytui_protocol::NodeId::new(node).expect("node"),
            sytui_protocol::NodeGeneration::new(1).expect("generation"),
        )
    }

    fn local_text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
    }

    fn local_style(handle: HostHandle, name: &str, value: &str) -> Mutation {
        Mutation::SetStyle {
            handle,
            name: local_text(name),
            value: sytui_protocol::PropertyValue::Text(local_text(value)),
        }
    }

    fn local_style_int(handle: HostHandle, name: &str, value: i64) -> Mutation {
        Mutation::SetStyle { handle, name: local_text(name), value: PropertyValue::Integer(value) }
    }

    fn local_property(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
        Mutation::SetProperty { handle, name: local_text(name), value }
    }

    fn local_batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("mutation batch")
    }

    fn local_scene() -> MutationBatch {
        local_batch(
            1,
            vec![
                Mutation::CreateRoot { handle: local_handle(LOCAL_ROOT) },
                Mutation::CreateView {
                    handle: local_handle(LOCAL_NATIVE),
                    parent: local_handle(LOCAL_ROOT),
                },
                Mutation::CreateView {
                    handle: local_handle(LOCAL_RASTER),
                    parent: local_handle(LOCAL_ROOT),
                },
                Mutation::CreateView {
                    handle: local_handle(LOCAL_NEIGHBOR),
                    parent: local_handle(LOCAL_ROOT),
                },
                local_property(
                    local_handle(LOCAL_NATIVE),
                    "text",
                    PropertyValue::Text(local_text("NAT")),
                ),
                local_property(
                    local_handle(LOCAL_NEIGHBOR),
                    "text",
                    PropertyValue::Text(local_text("NEIGH")),
                ),
                local_style(local_handle(LOCAL_ROOT), "direction", "row"),
                local_style_int(local_handle(LOCAL_ROOT), "width", 16),
                local_style_int(local_handle(LOCAL_ROOT), "height", 2),
                local_style_int(local_handle(LOCAL_ROOT), "gap", 1),
                local_style_int(local_handle(LOCAL_NATIVE), "width", 4),
                local_style_int(local_handle(LOCAL_NATIVE), "height", 1),
                local_style(local_handle(LOCAL_NATIVE), "background", "default"),
                local_style_int(local_handle(LOCAL_RASTER), "width", 5),
                local_style_int(local_handle(LOCAL_RASTER), "height", 2),
                local_style(local_handle(LOCAL_RASTER), "background", "default"),
                local_style_int(local_handle(LOCAL_NEIGHBOR), "width", 5),
                local_style_int(local_handle(LOCAL_NEIGHBOR), "height", 1),
                local_style(local_handle(LOCAL_NEIGHBOR), "background", "default"),
            ],
        )
    }

    fn local_update(transaction: u64, node: u64, background: &str) -> MutationBatch {
        local_batch(transaction, vec![local_style(local_handle(node), "background", background)])
    }

    fn local_native_update() -> MutationBatch {
        local_batch(
            2,
            vec![
                local_style(local_handle(LOCAL_NATIVE), "background", "blue"),
                local_property(
                    local_handle(LOCAL_NATIVE),
                    "inputFocused",
                    PropertyValue::Bool(true),
                ),
                local_property(
                    local_handle(LOCAL_NATIVE),
                    "inputCursor",
                    PropertyValue::Integer(1),
                ),
            ],
        )
    }

    fn local_generation() -> PixelGeometryGeneration {
        PixelGeometryGeneration::new(7, "kitty", 1).expect("geometry generation")
    }

    fn local_witness(layout: &LayoutResult) -> PixelGeometryWitness {
        let generation = local_generation();
        let cell = PixelGeometryEvidence::observed(
            PixelDimensions::try_new(2, 2).expect("cell dimensions"),
            generation.clone(),
        );
        let window = PixelGeometryEvidence::observed(
            PixelDimensions::try_new(
                layout.viewport.columns.saturating_mul(2),
                layout.viewport.rows.saturating_mul(2),
            )
            .expect("window dimensions"),
            generation.clone(),
        );
        PixelGeometryWitness::try_new(layout.viewport, generation, cell, window)
            .expect("geometry witness")
    }

    fn local_paint(
        bounds: PaintRect,
        radius: u32,
        resource: PaintResourceRef,
    ) -> sytui_engine::PaintIR {
        let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, radius))
            .expect("rounded paint clip");
        let text = PaintNode::native_text_with_source(
            resource,
            bounds,
            NativeTextSource::new("raster control").expect("text source"),
        );
        sytui_engine::PaintIR::from_nodes(vec![PaintNode::opacity_group(
            bounds,
            128,
            vec![PaintNode::clip_chain(clip, vec![text])],
        )])
        .expect("paint IR")
    }

    fn local_surface(
        bounds: PaintRect,
        radius: u32,
        pixel: [u8; 4],
    ) -> (RgbaSurface, sytui_engine::CrossPlaneClipVisibility) {
        let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, radius))
            .expect("rounded surface clip");
        let chain = CrossPlaneClipChain::from_paint_chain(clip).expect("cross-plane clip");
        let visibility = chain.resolve_with_mask(bounds).expect("rounded visibility");
        let mut surface = RgbaSurface::from_cross_plane_clip_visibility(
            &visibility,
            RgbaSurfaceLimits::default(),
        )
        .expect("surface allocation")
        .expect("visible surface");
        surface.fill(pixel);
        if let Some(mask) = visibility.mask().cloned() {
            mask.apply_to(&mut surface).expect("rounded mask");
        }
        (surface, visibility)
    }

    fn local_plan(
        pixels: &PixelGeometry,
        revision: u64,
        bounds: PaintRect,
        paint: sytui_engine::PaintIR,
        image: PaintResourceRef,
        surface: &RgbaSurface,
        damage: &[PaintRect],
    ) -> GraphicsFramePlan {
        let mut plan = GraphicsFramePlan::for_geometry_with_paint(pixels, paint)
            .expect("graphics plan paint")
            .with_revision(revision);
        plan.push_resource(GraphicsFrameResource::from_surface(image, surface).expect("resource"))
            .expect("resource admission");
        let window = ClipRect::new(
            0,
            0,
            pixels.identity().window_pixels().width(),
            pixels.identity().window_pixels().height(),
        );
        let visible = as_clip(bounds)
            .intersect(window)
            .map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
        plan.push_placement(
            GraphicsFramePlacement::new(7, image, bounds).with_visible_destination(visible),
        )
        .expect("placement admission");
        plan.set_damage(damage.iter().copied()).expect("damage admission");
        plan.validate().expect("graphics plan validation");
        plan
    }

    fn as_clip(rect: PaintRect) -> ClipRect {
        ClipRect::new(rect.x, rect.y, rect.width, rect.height)
    }

    fn local_kitty_plan(plan: &GraphicsFramePlan) -> KittyFramePlan {
        let identity = plan.geometry().expect("geometry identity");
        let resources = plan
            .resources()
            .iter()
            .map(|resource| KittyFrameResource {
                id: resource.resource().get(),
                generation: resource.resource().generation(),
                width: resource.width(),
                height: resource.height(),
                rgba: resource.rgba().to_vec(),
            })
            .collect();
        let placements = plan
            .placements()
            .iter()
            .map(|placement| KittyFramePlacement {
                id: placement.id(),
                resource_id: placement.resource().get(),
                resource_generation: placement.resource().generation(),
                destination: as_clip(placement.destination()),
                visible_destination: placement.visible_destination().map(as_clip),
                crop: placement
                    .crop()
                    .map(|crop| crate::CropRect::new(crop.x, crop.y, crop.width, crop.height)),
                z_index: placement.z_index(),
                source_order: placement.source_order() as u64,
                alpha: u8::MAX,
                text_layer: crate::PlacementTextLayer::BelowText,
            })
            .collect();
        KittyFramePlan { geometry: local_kitty_geometry(identity), resources, placements }
    }

    fn local_kitty_geometry(identity: &sytui_engine::PixelGeometryIdentity) -> KittyFrameGeometry {
        KittyFrameGeometry {
            session_generation: identity.generation().session(),
            route_generation: identity.generation().route().to_owned(),
            resize_generation: identity.generation().resize(),
            columns: u16::try_from(identity.viewport().columns).expect("bounded columns"),
            rows: u16::try_from(identity.viewport().rows).expect("bounded rows"),
            cell_width: identity.cell_dimensions().width(),
            cell_height: identity.cell_dimensions().height(),
            window_width: identity.window_pixels().width(),
            window_height: identity.window_pixels().height(),
        }
    }

    fn local_proof(
        geometry: &KittyFrameGeometry,
    ) -> (TerminalTextGeometryCapabilities, KittyGraphicsCapabilities) {
        let generation =
            ProbeGeneration::new(geometry.session_generation, geometry.route_generation.clone())
                .expect("terminal generation");
        let mut text = TerminalTextGeometryCapabilities::new(geometry.session_generation);
        text.observe_cell_dimensions(crate::CellDimensions::new(
            geometry.cell_width,
            geometry.cell_height,
        ));
        text.observe_window_pixels(crate::WindowPixels::new(
            geometry.window_width,
            geometry.window_height,
        ));
        assert_eq!(
            text.reconcile_with_size(crate::TerminalSize::new(geometry.columns, geometry.rows)),
            crate::GeometryConfidence::Observed
        );
        let evidence = CapabilityEvidenceRecord::new(
            CapabilityEvidence::Supported,
            CapabilityEvidenceSource::ProbeReply,
            CapabilityConfidence::Confirmed,
            geometry.session_generation,
            1,
        );
        let graphics = KittyGraphicsCapabilities::complete_static_for_test(
            generation,
            TransferRouteEvidence::new(TransferRoute::Local, evidence),
        );
        (text, graphics)
    }

    fn local_apc_frames(bytes: &[u8]) -> (Vec<u8>, Vec<&[u8]>) {
        let mut cells = Vec::new();
        let mut frames = Vec::new();
        let mut offset = 0;
        while offset < bytes.len() {
            let remaining = &bytes[offset..];
            if remaining.starts_with(b"\x1b_G") {
                let end = remaining[3..]
                    .windows(2)
                    .position(|window| window == b"\x1b\\")
                    .map(|end| end + 5)
                    .expect("APC terminator");
                frames.push(&remaining[..end]);
                offset += end;
                continue;
            }
            if remaining.starts_with(KITTY_CURSOR_SAVE)
                || remaining.starts_with(KITTY_CURSOR_RESTORE)
            {
                offset += 2;
                continue;
            }
            if remaining.starts_with(b"\x1b[?2026h") || remaining.starts_with(b"\x1b[?2026l") {
                cells.extend_from_slice(&remaining[..8]);
                offset += 8;
                continue;
            }
            if remaining.starts_with(b"\x1b[") {
                let end = remaining[2..]
                    .iter()
                    .position(|byte| (0x40..=0x7e).contains(byte))
                    .map(|offset| offset + 2)
                    .expect("CSI terminator");
                let sequence = &remaining[..=end];
                if remaining[end] == b'H' && remaining[end + 1..].starts_with(b"\x1b_G") {
                    offset += sequence.len();
                    continue;
                }
                cells.extend_from_slice(sequence);
                offset += sequence.len();
                continue;
            }
            cells.push(remaining[0]);
            offset += 1;
        }
        (cells, frames)
    }

    #[test]
    #[expect(
        clippy::too_many_lines,
        reason = "This one contract test traces the complete retained-to-Kitty pipeline."
    )]
    fn retained_hover_focus_and_raster_damage_cross_the_production_boundaries() {
        let viewport = LayoutViewport { columns: u32::from(LOCAL_COLUMNS), rows: LOCAL_ROWS };
        let mut native = Engine::new();
        native.apply_batch(&local_scene()).expect("native scene");
        let native_layout = native.layout(viewport).expect("native layout");
        let native_baseline = native
            .commit_frame_with_graphics_plan(
                FramePipelineOptions::new(LOCAL_COLUMNS),
                GraphicsFramePlan::empty().with_revision(native.revision()),
            )
            .expect("native baseline");
        assert!(native_baseline.graphics().is_empty());
        native.apply_batch(&local_native_update()).expect("native hover");
        let native_revision = native.revision();
        assert_eq!(
            native.dirty(local_handle(LOCAL_NATIVE)).expect("native dirty").paint_revision(),
            native_revision
        );
        assert_eq!(
            native.dirty(local_handle(LOCAL_NEIGHBOR)).expect("neighbor dirty").paint_revision(),
            1
        );
        native.layout(viewport).expect("native hover layout");
        let native_frame = native
            .commit_frame_with_graphics_plan(
                FramePipelineOptions::new(LOCAL_COLUMNS),
                GraphicsFramePlan::empty().with_revision(native.revision()),
            )
            .expect("native hover frame");
        assert_eq!(native_frame.revision(), native_revision);
        assert!(native_frame.graphics().is_empty());
        assert_eq!(
            native_frame.composite().cursor().map(|cursor| (cursor.column(), cursor.row())),
            Some((1, 0))
        );
        assert!(!native_frame.diff().is_noop());
        assert!(native_frame.diff().operations().iter().all(|operation| match operation {
            sytui_engine::DiffOperation::ReplaceSpan(replacement) => {
                replacement.column < 4
                    && replacement.new.as_ref().map_or(replacement.old_width, |span| span.width)
                        <= 4 - replacement.column
            }
            sytui_engine::DiffOperation::ReplaceStyle(replacement) => {
                replacement.column < 4 && replacement.width <= 4 - replacement.column
            }
            sytui_engine::DiffOperation::Resize { .. } => false,
        }));
        assert_eq!(native_frame.screen().text_at(0, 0), Some("N"));
        assert_eq!(native_frame.screen().text_at(0, 11), Some("N"));
        assert!(!native_frame.ansi().bytes().windows(3).any(|window| window == b"\x1b_G"));
        let native_pixels = PixelGeometry::from_observed(
            &native_layout,
            Some(&local_witness(&native_layout)),
            &local_generation(),
        )
        .expect("native pixel projection")
        .expect("native observed geometry");
        let native_plan = KittyFramePlan {
            geometry: local_kitty_geometry(&native_pixels.identity()),
            resources: Vec::new(),
            placements: Vec::new(),
        };
        let (text_proof, graphics_proof) = local_proof(&native_plan.geometry);
        let (_, native_envelope) = KittyFrameBridge::new()
            .prepare(
                native_frame.ansi().bytes(),
                &native_plan,
                Some(&text_proof),
                Some(&graphics_proof),
            )
            .expect("native envelope");
        assert_eq!(native_envelope.as_bytes(), native_frame.ansi().bytes());
        let (native_prefix, native_frames) = local_apc_frames(native_envelope.as_bytes());
        assert_eq!(native_prefix, native_frame.ansi().bytes());
        assert!(native_frames.is_empty());

        let mut raster = Engine::new();
        raster.apply_batch(&local_scene()).expect("raster scene");
        let raster_layout = raster.layout(viewport).expect("raster layout");
        let pixels = PixelGeometry::from_observed(
            &raster_layout,
            Some(&local_witness(&raster_layout)),
            &local_generation(),
        )
        .expect("pixel projection")
        .expect("observed pixel geometry");
        let raster_placement = raster_layout
            .placements
            .iter()
            .find(|placement| placement.id == LOCAL_RASTER)
            .copied()
            .expect("raster placement");
        let raster_pixels = pixels
            .placements()
            .iter()
            .find(|placement| placement.id() == LOCAL_RASTER)
            .expect("raster pixels");
        let neighbor_pixels = pixels
            .placements()
            .iter()
            .find(|placement| placement.id() == LOCAL_NEIGHBOR)
            .expect("neighbor pixels");
        let old_device = raster_pixels.rect().device();
        let old_bounds =
            PaintRect::new(old_device.x(), old_device.y(), old_device.width(), old_device.height());
        let new_bounds = PaintRect::new(
            old_bounds.x - 2,
            old_bounds.y,
            old_bounds.width + 4,
            old_bounds.height + 2,
        );
        assert_eq!(old_bounds, PaintRect::new(10, 0, 10, 4));
        assert_eq!(new_bounds, PaintRect::new(8, 0, 14, 6));
        assert_eq!(raster_placement.rect.x, 5);
        assert_eq!(neighbor_pixels.rect().device().x(), 22);
        assert_eq!(new_bounds.x + i32::try_from(new_bounds.width).expect("effect width"), 22);

        let image_old = PaintResourceRef::image(91, 1).expect("old image");
        let image_new = PaintResourceRef::image(91, 2).expect("new image");
        let (old_surface, old_visibility) = local_surface(old_bounds, 2, [20, 30, 40, 255]);
        let (new_surface, new_visibility) = local_surface(new_bounds, 3, [50, 60, 70, 255]);
        assert!(old_visibility.requires_mask());
        assert!(new_visibility.requires_mask());
        assert_eq!(old_visibility.visible_bounds(), Some(old_bounds));
        assert_eq!(new_visibility.visible_bounds(), Some(new_bounds));
        assert_eq!(old_surface.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_eq!(new_surface.pixel(0, 0), Some([0, 0, 0, 0]));
        assert_ne!(old_surface.data(), new_surface.data());
        let damage = sytui_engine::damage_regions(Some(old_bounds), Some(new_bounds))
            .expect("raster damage");
        assert_eq!(damage.previous(), Some(old_bounds));
        assert_eq!(damage.current(), Some(new_bounds));
        assert_eq!(damage.regions(), &[old_bounds, new_bounds]);
        assert_eq!(damage.bounds(), Some(new_bounds));

        let old_plan = local_plan(
            &pixels,
            raster.revision(),
            old_bounds,
            local_paint(old_bounds, 2, PaintResourceRef::native_text(92, 1).expect("old text")),
            image_old,
            &old_surface,
            &[old_bounds],
        );
        let new_plan = local_plan(
            &pixels,
            raster.revision().saturating_add(1),
            new_bounds,
            local_paint(new_bounds, 3, PaintResourceRef::native_text(92, 2).expect("new text")),
            image_new,
            &new_surface,
            damage.regions(),
        );
        assert_eq!(old_plan.damage(), &[old_bounds]);
        assert_eq!(new_plan.damage(), &[old_bounds, new_bounds]);
        assert_eq!(old_plan.resources()[0].rgba(), old_surface.data());
        assert_eq!(new_plan.resources()[0].rgba(), new_surface.data());
        assert_eq!(
            old_plan.promotion().expect("old promotion").promotions()[0].bounds(),
            old_bounds
        );
        assert_eq!(
            new_plan.promotion().expect("new promotion").promotions()[0].bounds(),
            new_bounds
        );

        let mut raster_output = raster
            .commit_frame_with_graphics_plan(FramePipelineOptions::new(LOCAL_COLUMNS), old_plan)
            .expect("raster baseline frame");
        assert!(raster_output.graphics().placements()[0].is_visible());
        let old_kitty = local_kitty_plan(raster_output.graphics());
        let (text_proof, graphics_proof) = local_proof(&old_kitty.geometry);
        let (bridge, initial_envelope) = KittyFrameBridge::new()
            .prepare(
                raster_output.ansi().bytes(),
                &old_kitty,
                Some(&text_proof),
                Some(&graphics_proof),
            )
            .expect("initial raster envelope");
        let (initial_prefix, initial_frames) = local_apc_frames(initial_envelope.as_bytes());
        assert_eq!(initial_prefix, raster_output.ansi().bytes());
        assert_eq!(initial_frames.len(), 2);
        let initial_payload = KittyTransferPayload::rgba(
            old_surface.width(),
            old_surface.height(),
            old_surface.data(),
        )
        .expect("initial payload");
        let initial_transfer = KittyTransferFrame::new(
            &initial_payload,
            TransferLimits::default_for(crate::TransferMedia::Chunked),
        )
        .expect("initial transfer")
        .with_image_id(crate::KittyImageId::new(1).expect("initial image"))
        .expect("initial image id");
        assert_eq!(initial_frames[0], initial_transfer.as_bytes());
        assert_eq!(initial_frames[1], b"\x1b_Ga=p,i=1,p=1,x=0,y=0,w=10,h=4,c=5,r=2,C=1,z=-1\x1b\\");

        raster.apply_batch(&local_update(2, LOCAL_RASTER, "blue")).expect("raster hover");
        let raster_revision = raster.revision();
        assert_eq!(
            raster.dirty(local_handle(LOCAL_RASTER)).expect("raster dirty").paint_revision(),
            raster_revision
        );
        assert_eq!(
            raster.dirty(local_handle(LOCAL_NEIGHBOR)).expect("neighbor dirty").paint_revision(),
            1
        );
        raster.layout(viewport).expect("raster hover layout");
        raster_output = raster
            .commit_frame_with_graphics_plan(
                FramePipelineOptions::new(LOCAL_COLUMNS),
                new_plan.clone(),
            )
            .expect("raster hover frame");
        assert!(raster_output.diff().operations().iter().any(|operation| {
            matches!(operation, sytui_engine::DiffOperation::ReplaceStyle(_))
        }));
        assert!(!raster_output.ansi().bytes().is_empty());
        let new_kitty = local_kitty_plan(raster_output.graphics());
        let (next_bridge, hover_envelope) = bridge
            .prepare(
                raster_output.ansi().bytes(),
                &new_kitty,
                Some(&text_proof),
                Some(&graphics_proof),
            )
            .expect("hover raster envelope");
        let (hover_prefix, hover_frames) = local_apc_frames(hover_envelope.as_bytes());
        assert_eq!(hover_prefix, raster_output.ansi().bytes());
        assert_eq!(hover_frames.len(), 4);
        assert!(hover_frames[0].windows(4).any(|window| window == b"a=d,"));
        assert!(hover_frames[1].windows(4).any(|window| window == b"a=d,"));
        assert!(hover_frames[2].windows(4).any(|window| window == b"a=t,"));
        assert!(hover_frames[3].windows(4).any(|window| window == b"a=p,"));
        assert!(
            hover_frames.iter().all(|frame| frame.windows(3).any(|window| window == b"\x1b_G"))
        );
        let hover_payload = KittyTransferPayload::rgba(
            new_surface.width(),
            new_surface.height(),
            new_surface.data(),
        )
        .expect("hover payload");
        let hover_transfer = KittyTransferFrame::new(
            &hover_payload,
            TransferLimits::default_for(crate::TransferMedia::Chunked),
        )
        .expect("hover transfer")
        .with_image_id(crate::KittyImageId::new(2).expect("hover image"))
        .expect("hover image id");
        assert_eq!(hover_frames[2], hover_transfer.as_bytes());
        assert_eq!(hover_frames[3], b"\x1b_Ga=p,i=2,p=2,x=0,y=0,w=14,h=4,c=7,r=2,C=1,z=-1\x1b\\");
        let (_, repeat_envelope) = next_bridge
            .prepare(&[], &new_kitty, Some(&text_proof), Some(&graphics_proof))
            .expect("unchanged hover envelope");
        assert!(repeat_envelope.as_bytes().is_empty());
        assert!(next_bridge.has_state());
        assert_eq!(new_bounds.x + i32::try_from(new_bounds.width).expect("effect width"), 22);

        let mut repeat_raster = Engine::new();
        repeat_raster.apply_batch(&local_scene()).expect("repeat raster scene");
        let repeat_layout = repeat_raster.layout(viewport).expect("repeat raster layout");
        let repeat_pixels = PixelGeometry::from_observed(
            &repeat_layout,
            Some(&local_witness(&repeat_layout)),
            &local_generation(),
        )
        .expect("repeat projection")
        .expect("repeat observed geometry");
        let repeat_old = local_plan(
            &repeat_pixels,
            repeat_raster.revision(),
            old_bounds,
            local_paint(old_bounds, 2, PaintResourceRef::native_text(92, 1).expect("repeat text")),
            image_old,
            &old_surface,
            &[old_bounds],
        );
        let repeat_baseline = repeat_raster
            .commit_frame_with_graphics_plan(FramePipelineOptions::new(LOCAL_COLUMNS), repeat_old)
            .expect("repeat baseline frame");
        let repeat_kitty_baseline = local_kitty_plan(repeat_baseline.graphics());
        let (repeat_bridge, _) = KittyFrameBridge::new()
            .prepare(
                repeat_baseline.ansi().bytes(),
                &repeat_kitty_baseline,
                Some(&text_proof),
                Some(&graphics_proof),
            )
            .expect("repeat baseline envelope");
        repeat_raster.apply_batch(&local_update(2, LOCAL_RASTER, "blue")).expect("repeat hover");
        repeat_raster.layout(viewport).expect("repeat hover layout");
        let repeat_output = repeat_raster
            .commit_frame_with_graphics_plan(FramePipelineOptions::new(LOCAL_COLUMNS), new_plan)
            .expect("repeat hover frame");
        let repeat_kitty = local_kitty_plan(repeat_output.graphics());
        let (_, repeat_envelope) = repeat_bridge
            .prepare(
                repeat_output.ansi().bytes(),
                &repeat_kitty,
                Some(&text_proof),
                Some(&graphics_proof),
            )
            .expect("repeat hover envelope");
        assert_eq!(hover_envelope.as_bytes(), repeat_envelope.as_bytes());
    }
}
