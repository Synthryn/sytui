//! Frame bridge that turns a graphics frame plan into Kitty commands and tracks uploads.

use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, Mutex},
};

use super::model::{
    KittyFramePlan, MAX_KITTY_ENCODED_BYTES, MAX_KITTY_FRAME_OUTPUT_BYTES,
    MAX_KITTY_IN_FLIGHT_UPLOADS,
};
use super::validation::{
    KittyFramePlanError, KittyFramePlanErrorKind, bounded_output_budget, ensure_output_budget,
    failure_cleanup_commands, preflight_cleanup_budget, preflight_output_budget, proof_matches,
    validate_encoded_budget, validate_plan,
};
use crate::kitty::transfer::temp_file::sweep_stale_kitty_temp_files;
use crate::kitty_crop::KittyCropResult;
use crate::{
    GraphicsResourceKey, GraphicsResourceLedger, KittyFrameEnvelope, KittyPlacementMode,
    KittyProbeCapabilities, KittyTempFileLedger, TerminalImageResidencyLedger,
    TerminalPlacementLedger, TerminalTextGeometryCapabilities,
};

mod ahead;
mod budget;
mod coverage;
mod kept;
mod placeholder_cells;
mod scrolled;
mod supported;
mod tint;
mod uploads;
use supported::push_frees;

pub use scrolled::KittyScrollGuard;
pub use uploads::KittyPreparedUploads;
#[cfg(test)]
pub(super) use uploads::PAYLOADS_BUILT;
/// A session-local retained graphics bridge for frame-to-frame reuse.
///
/// The bridge owns terminal image and placement identities, while the input
/// plan remains immutable application/engine data. A prepared candidate is
/// committed by the caller only after its complete cell-plus-graphics envelope
/// is accepted by the terminal session.
///
/// Each frame admits at most 4 MiB of decoded uploads (8 MiB framed), keeping
/// packing/compression bounded even for highly compressible resources, or 32 MiB
/// when the pixels go through temporary files. Deferred
/// placements leave the caller's cell fallback intact and retry on later frames.
/// A 64 MiB decoded-image quota retains visible resources, smallest first, ahead of LRU overscan;
/// eviction deletes placements before freeing their terminal image.
///
/// Where the plan may wait and the screen stands in pictures, no surface is left to cells: the
/// images go ahead over several frames, and the earlier frame stays until the last one is there.
#[derive(Clone, Debug)]
pub struct KittyFrameBridge {
    pub(super) generation: Option<(u64, String)>,
    pub(super) resize_generation: u64,
    pub(super) resources: Arc<GraphicsResourceLedger>,
    pub(super) images: TerminalImageResidencyLedger,
    pub(super) placements: TerminalPlacementLedger,
    pub(super) resource_keys: BTreeMap<(u64, u64), GraphicsResourceKey>,
    pub(super) resource_ids: BTreeSet<u64>,
    pub(super) placement_tokens: BTreeMap<u64, crate::TerminalPlacement>,
    pub(super) placement_geometry: BTreeMap<u64, KittyCropResult>,
    pub(super) last_cell_bytes: Option<Vec<u8>>,
    pub(in crate::kitty::placement::frame_plan) resource_budget: budget::KittyResourceBudget,
    /// Images of closed content the terminal still holds, oldest first.
    kept: Vec<kept::KeptImage>,
    /// What is on the screen and what it waits for.
    progress: ahead::Progress,
    placement_mode: KittyPlacementMode,
    tmux_passthrough: bool,
    virtual_placements_on_upload: bool,
    /// Cells of the frame being prepared, for the placeholder cells drawn over them.
    pub(super) placeholder_backdrop: Option<Arc<crate::KittyPlaceholderBackdrop>>,
    /// Text cells written again over the colour of the image under them, by row and column.
    placeholder_tints: BTreeMap<(u32, u32), tint::PlaceholderTint>,
    /// How the terminal reads uploaded image samples.
    pub(super) image_color_space: crate::KittyImageColorSpace,
    /// Temporary files the terminal may not have read yet, shared by clones and generations.
    pub(super) temp_files: Arc<Mutex<KittyTempFileLedger>>,
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct KittyUploadSlots {
    pub(super) in_flight: usize,
}

impl KittyUploadSlots {
    pub(super) fn reserve(&mut self) -> Result<(), KittyFramePlanError> {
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

    pub(super) fn release(&mut self) {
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
        sweep_stale_kitty_temp_files();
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
            resource_budget: budget::KittyResourceBudget::default(),
            kept: Vec::new(),
            progress: ahead::Progress::default(),
            placement_mode: KittyPlacementMode::Direct,
            tmux_passthrough: false,
            virtual_placements_on_upload: false,
            placeholder_backdrop: None,
            placeholder_tints: BTreeMap::new(),
            image_color_space: crate::KittyImageColorSpace::Srgb,
            temp_files: Arc::default(),
        }
    }

    /// Give the cells of the next frame. Placeholder cells replace the cells under an image, so
    /// they repeat these backgrounds, leave cells with a glyph alone, and are blanked from these
    /// backgrounds where a placement left. A glyph the backdrop can write again is written over
    /// the image's colour where that is one opaque colour. Direct placements ignore them.
    pub fn set_placeholder_backdrop(&mut self, backdrop: Option<crate::KittyPlaceholderBackdrop>) {
        self.placeholder_backdrop = backdrop.map(Arc::new);
    }

    /// Choose how images reach the screen on this route.
    ///
    /// `behind_tmux` wraps every Kitty command in a tmux passthrough. The route
    /// stays with the bridge across generation replacements; switching it
    /// leaves already-placed images to the next cleanup.
    #[must_use]
    pub const fn with_placement_route(
        mut self,
        mode: KittyPlacementMode,
        behind_tmux: bool,
    ) -> Self {
        self.placement_mode = mode;
        self.tmux_passthrough = behind_tmux;
        self
    }

    /// Give every uploaded image a virtual placement (`a=p,U=1`). Kitty before 0.38.1 frees an
    /// image without any placement on the next image free. Only for a terminal that reads `U`:
    /// others would draw the image at the cursor.
    #[must_use]
    pub const fn with_virtual_placements_on_upload(mut self, enabled: bool) -> Self {
        self.virtual_placements_on_upload = enabled;
        self
    }

    /// Upload image samples encoded for a terminal that reads them in `space`,
    /// so they match its cell colors. Images already resident keep their samples.
    #[must_use]
    pub const fn with_image_color_space(mut self, space: crate::KittyImageColorSpace) -> Self {
        self.image_color_space = space;
        self
    }

    /// Return the placement mode in force.
    #[must_use]
    pub const fn placement_mode(&self) -> KittyPlacementMode {
        self.placement_mode
    }

    /// Whether Kitty commands are wrapped for tmux.
    #[must_use]
    pub const fn behind_tmux(&self) -> bool {
        self.tmux_passthrough
    }

    pub(super) fn envelope(&self, bytes: Vec<u8>) -> KittyFrameEnvelope {
        KittyFrameEnvelope::new(bytes).with_tmux_passthrough(self.tmux_passthrough)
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
        graphics: Option<&KittyProbeCapabilities>,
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
        graphics: Option<&KittyProbeCapabilities>,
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
        graphics: Option<&KittyProbeCapabilities>,
        maximum_output: usize,
        maximum_encoded_bytes: usize,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        self.prepare_frame(
            cell_bytes,
            plan,
            None,
            geometry,
            graphics,
            maximum_output,
            maximum_encoded_bytes,
        )
    }

    /// [`Self::prepare_with_graphics_budget`] for the plan of `uploads`, taking from them the
    /// digests and payloads they already hold. The envelope is the same bytes either way.
    ///
    /// # Errors
    ///
    /// Returns an error when either budget or the plan is invalid.
    pub fn prepare_with_uploads(
        &self,
        cell_bytes: &[u8],
        uploads: &KittyPreparedUploads,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyProbeCapabilities>,
        maximum_output: usize,
        maximum_encoded_bytes: usize,
    ) -> Result<(Self, KittyFrameEnvelope), KittyFramePlanError> {
        self.prepare_frame(
            cell_bytes,
            uploads.plan(),
            Some(uploads),
            geometry,
            graphics,
            maximum_output,
            maximum_encoded_bytes,
        )
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "one frame is admitted against its proofs and both budgets at once"
    )]
    fn prepare_frame(
        &self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        uploads: Option<&KittyPreparedUploads>,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyProbeCapabilities>,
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
        preflight_output_budget(self, cell_bytes, plan, maximum_output)?;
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
            uploads,
        )?;
        if let Some(stale_cleanup) = stale_cleanup {
            envelope.prepend_graphics(stale_cleanup.as_bytes());
        }
        envelope.keep_queued_by_tmux();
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
        let mut envelope = candidate.envelope(Vec::new());
        let mut deletes = Vec::new();
        candidate.progress = ahead::Progress::default();
        let retired =
            candidate.retire_missing_resources(&|_| false, &BTreeSet::new(), None, &mut deletes)?;
        push_frees(&deletes, &mut envelope)?;
        push_frees(&retired, &mut envelope)?;
        candidate.cleanup_all_images(&mut envelope)?;
        envelope.push_cells_after_graphics(candidate.untint());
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
            let replacement = self
                .for_generation(endpoint.0, endpoint.1.to_owned())
                .without_state()
                .with_cell_bytes(cell_bytes);
            return Ok((replacement, KittyFrameEnvelope::new(cell_bytes.to_vec())));
        }
        let graphics = if source_matches(self) {
            failure_cleanup_commands(self, candidate)?
        } else {
            failure_cleanup_commands(candidate, candidate)?
        };
        let mut envelope = self.envelope(Vec::new());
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
            self.for_generation(endpoint.0, endpoint.1.to_owned()).with_cell_bytes(cell_bytes);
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
        let candidate = self
            .for_generation(generation.session(), generation.route().to_owned())
            .without_state()
            .with_cell_bytes(cell_bytes);
        let mut envelope = self.envelope(Vec::new());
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

    /// Keep only the terminal-side image and placement identities.
    ///
    /// Failure cleanup deletes by those identities and never reads resource
    /// payloads, so a bridge retained while terminal replies are pending must
    /// not pin decoded images the live bridge has already evicted.
    #[must_use]
    pub fn into_cleanup_snapshot(mut self) -> Self {
        self.resources = Arc::new(GraphicsResourceLedger::new());
        self.resource_keys.clear();
        self.resource_ids.clear();
        self
    }

    /// Return whether the bridge retains any terminal-side identity.
    #[must_use]
    pub fn has_state(&self) -> bool {
        !self.resources.is_empty()
            || !self.images.is_empty()
            || !self.placement_tokens.is_empty()
            || !self.placement_geometry.is_empty()
            || !self.placeholder_tints.is_empty()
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
        if !changed {
            return (candidate, KittyFrameEnvelope::new(Vec::new()));
        }
        candidate.last_cell_bytes = Some(cell_bytes.to_vec());
        // The cell bytes may write a tinted cell, which the bridge could then no longer put back.
        let mut bytes = candidate.untint();
        bytes.extend_from_slice(cell_bytes);
        let envelope = KittyFrameEnvelope::new(bytes);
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
        self.kept.clear();
        self.progress = ahead::Progress::default();
        self.placeholder_tints.clear();
        self.last_cell_bytes = None;
        self.resource_budget = self.resource_budget.cleared();
        self
    }

    fn for_plan_generation(&self, plan: &KittyFramePlan) -> Self {
        let generation = (plan.geometry.session_generation, plan.geometry.route_generation.clone());
        if self.generation.as_ref() == Some(&generation) {
            return self.clone();
        }
        self.for_generation(generation.0, generation.1)
    }

    fn for_generation(&self, session_generation: u64, route_generation: String) -> Self {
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
            resource_budget: self.resource_budget.cleared(),
            kept: Vec::new(),
            progress: ahead::Progress::default(),
            placement_mode: self.placement_mode,
            tmux_passthrough: self.tmux_passthrough,
            virtual_placements_on_upload: self.virtual_placements_on_upload,
            placeholder_backdrop: self.placeholder_backdrop.clone(),
            placeholder_tints: BTreeMap::new(),
            image_color_space: self.image_color_space,
            temp_files: Arc::clone(&self.temp_files),
        }
    }
}
