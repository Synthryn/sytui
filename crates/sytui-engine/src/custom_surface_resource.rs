//! Checked custom cell and raster surface resources.
//!
//! Custom `PaintIR` nodes own the semantic contract. This module only admits
//! their bounded cell or RGBA payloads and provides the existing graphics
//! plan/eviction adapters; it never emits terminal bytes.

use std::{
    collections::{BTreeMap, HashMap},
    fmt,
    num::NonZeroU64,
};

use crate::{
    CustomPaintAuthority, CustomPaintCapability, CustomPaintCellFallback, CustomPaintError,
    CustomPaintId, CustomPaintNode, CustomSurfaceError, CustomSurfaceRenderOutput,
    CustomSurfaceStyle, GraphicsBudget, GraphicsEvictionError, GraphicsEvictionManager,
    GraphicsEvictionResult, GraphicsFramePlacement, GraphicsFramePlan, GraphicsFramePlanError,
    GraphicsFrameResource, NativeTextSource, PaintNode, PaintRect, PaintResourceKind,
    PaintResourceRef, PixelGeometryIdentity, RendererBackendKind, RendererCapabilities,
    RendererCapabilityEvidence, UnicodeClusterKind,
};
/// Maximum update rate admitted for one custom surface.
pub const MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND: u32 = 60;
/// Default update rate for custom surfaces.
pub const DEFAULT_CUSTOM_SURFACE_UPDATES_PER_SECOND: u32 = MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND;
/// Maximum frame window used by the deterministic update-rate tracker.
pub const MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES: u32 = 60;
/// Maximum number of retained logical custom-surface registrations.
pub const MAX_CUSTOM_SURFACE_REGISTRATIONS: usize = crate::MAX_PAINT_NODES;

/// Opaque identity for one admitted custom-surface instance.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct CustomSurfaceInstanceId(NonZeroU64);

impl CustomSurfaceInstanceId {
    /// Return the monotonic instance number.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0.get()
    }
}

/// Classification for custom resource admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CustomSurfaceResourceErrorKind {
    /// A payload or metadata field violates the resource contract.
    InvalidInput,
    /// A payload exceeds an explicit resource limit.
    LimitExceeded,
    /// A resource or frame identity is stale.
    StaleIdentity,
    /// The optional raster capability is not proven for this session.
    UnsupportedCapability,
    /// The update budget was exhausted or moved backwards.
    UpdateRate,
    /// The graphics frame adapter rejected an atomic append.
    GraphicsPlan,
}

/// Error returned when a custom surface resource cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomSurfaceResourceError {
    /// A custom paint node failed its accepted contract validation.
    Paint(CustomPaintError),
    /// A semantic custom surface output failed native validation.
    Surface(CustomSurfaceError),
    /// A resource field or geometry value is invalid.
    InvalidInput(String),
    /// A resource or metadata limit was exceeded.
    LimitExceeded(String),
    /// A resource generation cannot be reused for different content.
    StaleIdentity { current: PaintResourceRef, requested: PaintResourceRef },
    /// A capability or graphics plan carries a different geometry witness.
    StaleGeometry(String),
    /// The requested optional capability is not currently proven.
    UnsupportedCapability { required: CustomPaintCapability },
    /// An update is outside the bounded deterministic rate window.
    UpdateRateExceeded { frame: u64, maximum: u32, window_frames: u32 },
    /// An update uses an older frame epoch than the retained surface.
    StaleFrame { current: u64, requested: u64 },
    /// The graphics plan rejected an atomic resource/placement append.
    GraphicsPlan(GraphicsFramePlanError),
    /// A graphics budget rejected the payload or plan, retaining its category.
    Budget(crate::GraphicsBudgetError),
}

impl CustomSurfaceResourceError {
    fn invalid(message: impl Into<String>) -> Self {
        Self::InvalidInput(message.into())
    }

    fn limit(message: impl Into<String>) -> Self {
        Self::LimitExceeded(message.into())
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> CustomSurfaceResourceErrorKind {
        match self {
            Self::Paint(_) | Self::Surface(_) | Self::InvalidInput(_) => {
                CustomSurfaceResourceErrorKind::InvalidInput
            }
            Self::LimitExceeded(_) | Self::Budget(_) => {
                CustomSurfaceResourceErrorKind::LimitExceeded
            }
            Self::StaleIdentity { .. } | Self::StaleGeometry(_) | Self::StaleFrame { .. } => {
                CustomSurfaceResourceErrorKind::StaleIdentity
            }
            Self::UnsupportedCapability { .. } => {
                CustomSurfaceResourceErrorKind::UnsupportedCapability
            }
            Self::UpdateRateExceeded { .. } => CustomSurfaceResourceErrorKind::UpdateRate,
            Self::GraphicsPlan(_) => CustomSurfaceResourceErrorKind::GraphicsPlan,
        }
    }

    /// Return the actionable diagnostic.
    #[must_use]
    pub fn message(&self) -> String {
        self.to_string()
    }

    /// Return the structured graphics budget failure, if one caused this
    /// admission failure.
    #[must_use]
    pub const fn budget_error(&self) -> Option<crate::GraphicsBudgetError> {
        match self {
            Self::Budget(error) => Some(*error),
            Self::Paint(_)
            | Self::Surface(_)
            | Self::InvalidInput(_)
            | Self::LimitExceeded(_)
            | Self::StaleIdentity { .. }
            | Self::StaleGeometry(_)
            | Self::UnsupportedCapability { .. }
            | Self::UpdateRateExceeded { .. }
            | Self::StaleFrame { .. }
            | Self::GraphicsPlan(_) => None,
        }
    }

    /// Return a stable diagnostic code for this failure.
    #[must_use]
    pub const fn code(&self) -> &'static str {
        match self.kind() {
            CustomSurfaceResourceErrorKind::InvalidInput => "custom_surface.invalid_input",
            CustomSurfaceResourceErrorKind::LimitExceeded => "custom_surface.limit_exceeded",
            CustomSurfaceResourceErrorKind::StaleIdentity => "custom_surface.stale_identity",
            CustomSurfaceResourceErrorKind::UnsupportedCapability => {
                "custom_surface.unsupported_capability"
            }
            CustomSurfaceResourceErrorKind::UpdateRate => "custom_surface.update_rate",
            CustomSurfaceResourceErrorKind::GraphicsPlan => "custom_surface.graphics_plan",
        }
    }
}

impl fmt::Display for CustomSurfaceResourceError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Paint(error) => error.fmt(formatter),
            Self::Surface(error) => error.fmt(formatter),
            Self::InvalidInput(message) | Self::LimitExceeded(message) => {
                formatter.write_str(message)
            }
            Self::StaleIdentity { current, requested } => write!(
                formatter,
                "custom surface resource {requested:?} is stale; current identity is {current:?}"
            ),
            Self::StaleGeometry(message) => formatter.write_str(message),
            Self::UnsupportedCapability { required } => {
                write!(formatter, "custom surface requires proven {required} capability")
            }
            Self::UpdateRateExceeded { frame, maximum, window_frames } => write!(
                formatter,
                "custom surface update at frame {frame} exceeds {maximum} updates per {window_frames} frames"
            ),
            Self::StaleFrame { current, requested } => write!(
                formatter,
                "custom surface update frame {requested} is older than current frame {current}"
            ),
            Self::GraphicsPlan(error) => error.fmt(formatter),
            Self::Budget(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for CustomSurfaceResourceError {}

impl From<CustomPaintError> for CustomSurfaceResourceError {
    fn from(error: CustomPaintError) -> Self {
        if error.kind() == crate::CustomPaintErrorKind::LimitExceeded {
            Self::LimitExceeded(error.to_string())
        } else {
            Self::Paint(error)
        }
    }
}

impl From<CustomSurfaceError> for CustomSurfaceResourceError {
    fn from(error: CustomSurfaceError) -> Self {
        if error.kind() == sytui_protocol::CellSurfaceErrorKind::LimitExceeded {
            Self::LimitExceeded(error.to_string())
        } else {
            Self::Surface(error)
        }
    }
}

impl From<GraphicsFramePlanError> for CustomSurfaceResourceError {
    fn from(error: GraphicsFramePlanError) -> Self {
        map_graphics_error(error)
    }
}

impl From<crate::GraphicsBudgetError> for CustomSurfaceResourceError {
    fn from(error: crate::GraphicsBudgetError) -> Self {
        Self::Budget(error)
    }
}

/// Deterministic update-rate budget for one custom surface.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct CustomSurfaceUpdateRate {
    max_updates: u32,
    window_frames: u32,
}

impl CustomSurfaceUpdateRate {
    /// Construct a rate measured over a nominal 60-frame second.
    ///
    /// # Errors
    ///
    /// Returns an error when the rate is zero or exceeds the native bound.
    pub fn new(max_updates_per_second: u32) -> Result<Self, CustomSurfaceResourceError> {
        Self::with_window_frames(max_updates_per_second, MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES)
    }

    /// Construct a rate over an explicit bounded frame window.
    ///
    /// # Errors
    ///
    /// Returns an error when either value is zero or exceeds its native bound.
    pub fn with_window_frames(
        max_updates: u32,
        window_frames: u32,
    ) -> Result<Self, CustomSurfaceResourceError> {
        if max_updates == 0 || max_updates > MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND {
            return Err(CustomSurfaceResourceError::invalid(
                "custom surface update rate is outside the native bound",
            ));
        }
        if window_frames == 0 || window_frames > MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES {
            return Err(CustomSurfaceResourceError::invalid(
                "custom surface update window is outside the native bound",
            ));
        }
        Ok(Self { max_updates, window_frames })
    }

    /// Construct the default nominal 60 Hz budget.
    #[must_use]
    pub const fn default_rate() -> Self {
        Self {
            max_updates: DEFAULT_CUSTOM_SURFACE_UPDATES_PER_SECOND,
            window_frames: MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES,
        }
    }

    /// Construct a one-update-per-frame budget.
    #[must_use]
    pub const fn per_frame() -> Self {
        Self { max_updates: 1, window_frames: 1 }
    }

    /// Return the maximum updates in the frame window.
    #[must_use]
    pub const fn max_updates(self) -> u32 {
        self.max_updates
    }

    /// Return the configured nominal per-second update ceiling.
    #[must_use]
    pub const fn max_updates_per_second(self) -> u32 {
        self.max_updates
    }

    /// Return the frame window used by this budget.
    #[must_use]
    pub const fn window_frames(self) -> u32 {
        self.window_frames
    }

    fn validate(self) -> Result<(), CustomSurfaceResourceError> {
        Self::with_window_frames(self.max_updates, self.window_frames).map(|_| ())
    }

    fn stricter(self, other: Self) -> Self {
        let left = u64::from(self.max_updates).saturating_mul(u64::from(other.window_frames));
        let right = u64::from(other.max_updates).saturating_mul(u64::from(self.window_frames));
        if left < right || (left == right && self.max_updates <= other.max_updates) {
            self
        } else {
            other
        }
    }
}

impl Default for CustomSurfaceUpdateRate {
    fn default() -> Self {
        Self::default_rate()
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct UpdateTracker {
    rate: CustomSurfaceUpdateRate,
    window_start: Option<u64>,
    updates: u32,
}

impl UpdateTracker {
    fn new(rate: CustomSurfaceUpdateRate) -> Result<Self, CustomSurfaceResourceError> {
        rate.validate()?;
        Ok(Self { rate, window_start: None, updates: 0 })
    }

    fn record(&mut self, frame: u64) -> Result<(), CustomSurfaceResourceError> {
        let Some(start) = self.window_start else {
            self.window_start = Some(frame);
            self.updates = 1;
            return Ok(());
        };
        if frame < start {
            return Err(CustomSurfaceResourceError::StaleFrame {
                current: start,
                requested: frame,
            });
        }
        if frame.saturating_sub(start) >= u64::from(self.rate.window_frames) {
            self.window_start = Some(frame);
            self.updates = 1;
            return Ok(());
        }
        if self.updates >= self.rate.max_updates {
            return Err(CustomSurfaceResourceError::UpdateRateExceeded {
                frame,
                maximum: self.rate.max_updates,
                window_frames: self.rate.window_frames,
            });
        }
        self.updates = self.updates.saturating_add(1);
        Ok(())
    }
}

/// Input for one checked raw cell surface.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomCellSurfaceInput {
    /// Cell-surface resource identity and generation.
    pub resource: PaintResourceRef,
    /// Logical bounds in cell coordinates.
    pub bounds: PaintRect,
    /// Damage that contains every visible cell in this update.
    pub damage: PaintRect,
    /// Native-measured semantic cell output.
    pub output: CustomSurfaceRenderOutput,
    /// Semantic/source text retained independently from cells.
    pub semantic: NativeTextSource,
    /// Bounded deterministic update budget.
    pub update_rate: CustomSurfaceUpdateRate,
    /// Monotonic host frame at which this payload is admitted.
    pub frame: u64,
}

impl CustomCellSurfaceInput {
    /// Construct a cell surface input with the default update budget.
    #[must_use]
    pub fn new(
        resource: PaintResourceRef,
        bounds: PaintRect,
        damage: PaintRect,
        output: CustomSurfaceRenderOutput,
        semantic: NativeTextSource,
    ) -> Self {
        Self {
            resource,
            bounds,
            damage,
            output,
            semantic,
            update_rate: CustomSurfaceUpdateRate::default(),
            frame: 0,
        }
    }

    /// Replace the update budget.
    #[must_use]
    pub const fn with_update_rate(mut self, update_rate: CustomSurfaceUpdateRate) -> Self {
        self.update_rate = update_rate;
        self
    }

    /// Replace the host frame used for admission.
    #[must_use]
    pub const fn with_frame(mut self, frame: u64) -> Self {
        self.frame = frame;
        self
    }
}

#[derive(Clone, Debug, Eq, Hash, PartialEq)]
struct SurfaceKey {
    authority: CustomPaintAuthority,
    logical_id: CustomPaintId,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct SurfaceLedgerEntry {
    resource: PaintResourceRef,
    frame: u64,
    tracker: UpdateTracker,
    instance: CustomSurfaceInstanceId,
    active: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct PreviousRasterState {
    damage: PaintRect,
    bounds: PaintRect,
}

/// Host-owned admission ledger for custom surfaces.
///
/// The ledger retains only authority, logical identity, generation, frame,
/// and quota state. Surface payloads remain owned by the returned immutable
/// resource or cell artifact.
#[derive(Debug)]
pub struct CustomSurfaceLedger {
    entries: HashMap<SurfaceKey, SurfaceLedgerEntry>,
    next_instance: u64,
    active_count: usize,
}

impl Default for CustomSurfaceLedger {
    fn default() -> Self {
        Self { entries: HashMap::new(), next_instance: 1, active_count: 0 }
    }
}

impl CustomSurfaceLedger {
    /// Construct an empty custom-surface ledger.
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Return the number of logical registrations retained by this ledger.
    ///
    /// Tombstones remain counted so the bound and stale-identity history stay
    /// observable. Use [`Self::active_len`] for live instances only.
    #[must_use]
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Return the number of active surface instances.
    #[must_use]
    pub const fn active_len(&self) -> usize {
        self.active_count
    }

    /// Return the number of logical registrations, including tombstones kept
    /// for stale-generation rejection.
    #[must_use]
    pub fn total_len(&self) -> usize {
        self.entries.len()
    }

    /// Return whether no logical registrations, including tombstones, exist.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Return whether an instance is still the active ledger owner.
    #[must_use]
    pub fn is_active(&self, instance: CustomSurfaceInstanceId) -> bool {
        self.entries.values().any(|entry| entry.active && entry.instance == instance)
    }

    /// Admit one native cell surface and record its ownership/quota state.
    ///
    /// # Errors
    ///
    /// Returns an error when validation fails, the logical identity is stale,
    /// or the normalized update quota rejects this frame.
    pub fn admit_cell_surface(
        &mut self,
        node: &CustomPaintNode,
        input: CustomCellSurfaceInput,
    ) -> Result<CustomCellSurface, CustomSurfaceResourceError> {
        let frame = input.frame;
        let initial = UpdateTracker::new(input.update_rate)?;
        let resource = input.resource;
        let update_rate = input.update_rate;
        let mut surface =
            CustomCellSurface::new(node, input, initial, CustomSurfaceInstanceId(NonZeroU64::MIN))?;
        let (tracker, instance) = self.reserve(node, resource, update_rate, frame)?;
        surface.tracker = tracker;
        surface.instance = instance;
        Ok(surface)
    }

    /// Admit a native cell surface from semantic render input.
    ///
    /// # Errors
    ///
    /// Returns an error when native rendering, payload validation, ownership,
    /// generation, or quota admission fails.
    #[expect(
        clippy::too_many_arguments,
        reason = "Render-boundary fields mirror the native CellSurface descriptor."
    )]
    pub fn admit_cell_surface_from_render(
        &mut self,
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        bounds: PaintRect,
        damage: PaintRect,
        render: crate::CustomSurfaceRenderInput,
        semantic: NativeTextSource,
        update_rate: CustomSurfaceUpdateRate,
        frame: u64,
    ) -> Result<CustomCellSurface, CustomSurfaceResourceError> {
        let output = crate::render_custom_surface(render)?;
        self.admit_cell_surface(
            node,
            CustomCellSurfaceInput {
                resource,
                bounds,
                damage,
                output,
                semantic,
                update_rate,
                frame,
            },
        )
    }

    /// Admit one optional raster surface into the scoped graphics plan.
    ///
    /// The plan, current capability evidence, `PaintIR` node, full geometry
    /// identity, ownership ledger, and normalized update quota are checked as
    /// one admission. Unsupported Kitty evidence returns the declared cell or
    /// semantic fallback and does not append graphics data.
    ///
    /// # Errors
    ///
    /// Returns an error when the plan, geometry, payload, ownership, resource
    /// generation, frame epoch, quota, or graphics budget is rejected.
    pub fn admit_raster_surface(
        &mut self,
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        plan: &mut GraphicsFramePlan,
        capabilities: &RendererCapabilities,
    ) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
        self.admit_raster_surface_with_previous(node, input, plan, capabilities, None)
    }

    fn admit_raster_surface_with_previous(
        &mut self,
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        plan: &mut GraphicsFramePlan,
        capabilities: &RendererCapabilities,
        previous: Option<PreviousRasterState>,
    ) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
        let geometry = scoped_geometry(plan, capabilities, node, input.source_order)?;
        validate_raster_input(node, &input, plan.budget())?;
        let mut candidate = self.clone_for_candidate();
        let (tracker, instance) =
            candidate.reserve(node, input.resource, input.update_rate, input.frame)?;
        if !capabilities.supports(RendererBackendKind::KittyGraphics) {
            candidate.teardown(node, input.resource, instance)?;
            *self = candidate;
            return Ok(fallback_admission(node, input.semantic));
        }
        let pixel_geometry = plan.pixel_geometry().ok_or_else(|| {
            CustomSurfaceResourceError::StaleGeometry(
                "custom raster admission requires projected pixel geometry".to_owned(),
            )
        })?;
        let device_bounds = pixel_geometry
            .project_paint_rect(input.bounds)
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        let device_damage = pixel_geometry
            .project_paint_rect(input.damage)
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        let device_visible_bounds = pixel_geometry
            .project_paint_rect(node.visible_bounds().unwrap_or(input.bounds))
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        let mut surface = CustomRasterSurface::new(
            node,
            input,
            plan.budget(),
            capabilities.kitty(),
            geometry,
            tracker,
            instance,
            device_bounds,
            device_damage,
            device_visible_bounds,
        )?;
        if let Some(previous) = previous {
            surface.previous_damage = Some(previous.damage);
            surface.previous_bounds = Some(previous.bounds);
        }
        surface.append_to_plan(plan, capabilities)?;
        *self = candidate;
        Ok(CustomSurfaceAdmission::Raster(Box::new(surface)))
    }

    /// Replace a raster surface through a fresh scoped admission.
    ///
    /// # Errors
    ///
    /// Returns an error when ownership, generation, frame, quota, geometry,
    /// capability, or plan admission fails.
    pub fn replace_raster_surface(
        &mut self,
        current: &CustomRasterSurface,
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        plan: &mut GraphicsFramePlan,
        capabilities: &RendererCapabilities,
    ) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
        ensure_same_owner(&current.node, node)?;
        self.ensure_current(&current.node, current.resource(), current.instance)?;
        let previous = PreviousRasterState { damage: current.damage, bounds: current.bounds };
        self.admit_raster_surface_with_previous(node, input, plan, capabilities, Some(previous))
    }

    /// Replace a cell surface through a fresh ledger admission.
    ///
    /// # Errors
    ///
    /// Returns an error when ownership, generation, frame, quota, or payload
    /// admission fails.
    pub fn replace_cell_surface(
        &mut self,
        current: &CustomCellSurface,
        node: &CustomPaintNode,
        input: CustomCellSurfaceInput,
    ) -> Result<CustomCellSurface, CustomSurfaceResourceError> {
        ensure_same_owner(&current.node, node)?;
        self.ensure_current(&current.node, current.resource(), current.instance)?;
        let old_damage = current.damage;
        let mut replacement = self.admit_cell_surface(node, input)?;
        replacement.previous_damage = Some(old_damage);
        Ok(replacement)
    }

    fn reserve(
        &mut self,
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        requested_rate: CustomSurfaceUpdateRate,
        frame: u64,
    ) -> Result<(UpdateTracker, CustomSurfaceInstanceId), CustomSurfaceResourceError> {
        let authority = node.authority().ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom surface node has no registry authority")
        })?;
        let key = SurfaceKey { authority, logical_id: node.id().clone() };
        let (tracker, next_frame, was_active) = if let Some(entry) = self.entries.get(&key).copied()
        {
            if entry.resource.kind() != resource.kind()
                || entry.resource.get() != resource.get()
                || resource.generation() <= entry.resource.generation()
            {
                return Err(CustomSurfaceResourceError::StaleIdentity {
                    current: entry.resource,
                    requested: resource,
                });
            }
            if frame < entry.frame {
                return Err(CustomSurfaceResourceError::StaleFrame {
                    current: entry.frame,
                    requested: frame,
                });
            }
            let mut tracker = entry.tracker;
            tracker.rate = tracker.rate.stricter(requested_rate);
            tracker.record(frame)?;
            (tracker, frame, entry.active)
        } else {
            let mut tracker = UpdateTracker::new(requested_rate)?;
            tracker.record(frame)?;
            (tracker, frame, false)
        };
        if !self.entries.contains_key(&key)
            && self.entries.len() >= MAX_CUSTOM_SURFACE_REGISTRATIONS
        {
            return Err(CustomSurfaceResourceError::limit(format!(
                "custom surface registrations exceed maximum {MAX_CUSTOM_SURFACE_REGISTRATIONS}"
            )));
        }
        let next_active_count = if was_active {
            self.active_count
        } else {
            let active_count = self.active_count.checked_add(1).ok_or_else(|| {
                CustomSurfaceResourceError::limit(
                    "custom surface active registration count overflowed",
                )
            })?;
            if active_count > MAX_CUSTOM_SURFACE_REGISTRATIONS {
                return Err(CustomSurfaceResourceError::limit(format!(
                    "custom surface registrations exceed maximum {MAX_CUSTOM_SURFACE_REGISTRATIONS}"
                )));
            }
            active_count
        };
        let instance = self.issue_instance()?;
        self.active_count = next_active_count;
        self.entries.insert(
            key,
            SurfaceLedgerEntry { resource, frame: next_frame, tracker, instance, active: true },
        );
        Ok((tracker, instance))
    }

    fn ensure_current(
        &self,
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        instance: CustomSurfaceInstanceId,
    ) -> Result<(), CustomSurfaceResourceError> {
        let authority = node.authority().ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom surface node has no registry authority")
        })?;
        let key = SurfaceKey { authority, logical_id: node.id().clone() };
        let entry = self.entries.get(&key).ok_or(CustomSurfaceResourceError::StaleIdentity {
            current: resource,
            requested: resource,
        })?;
        if !entry.active || entry.resource != resource || entry.instance != instance {
            return Err(CustomSurfaceResourceError::StaleIdentity {
                current: entry.resource,
                requested: resource,
            });
        }
        Ok(())
    }

    fn clone_for_candidate(&self) -> Self {
        Self {
            entries: self.entries.clone(),
            next_instance: self.next_instance,
            active_count: self.active_count,
        }
    }

    fn issue_instance(&mut self) -> Result<CustomSurfaceInstanceId, CustomSurfaceResourceError> {
        let instance = NonZeroU64::new(self.next_instance).ok_or_else(|| {
            CustomSurfaceResourceError::limit("custom surface instance identity is exhausted")
        })?;
        self.next_instance = instance.get().checked_add(1).unwrap_or(0);
        Ok(CustomSurfaceInstanceId(instance))
    }

    /// Tombstone one admitted surface after its terminal cleanup commits.
    ///
    /// Tombstones retain the last resource generation, frame, quota, and
    /// instance identity so stale re-admissions cannot reset accounting.
    ///
    /// # Errors
    ///
    /// Returns a stale-identity error when the handle is not the active owner.
    pub fn teardown(
        &mut self,
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        instance: CustomSurfaceInstanceId,
    ) -> Result<(), CustomSurfaceResourceError> {
        let authority = node.authority().ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom surface node has no registry authority")
        })?;
        let key = SurfaceKey { authority, logical_id: node.id().clone() };
        let entry =
            self.entries.get_mut(&key).ok_or(CustomSurfaceResourceError::StaleIdentity {
                current: resource,
                requested: resource,
            })?;
        if !entry.active || entry.resource != resource || entry.instance != instance {
            return Err(CustomSurfaceResourceError::StaleIdentity {
                current: entry.resource,
                requested: resource,
            });
        }
        let active_count = self.active_count.checked_sub(1).ok_or_else(|| {
            CustomSurfaceResourceError::limit(
                "custom surface active registration accounting is stale",
            )
        })?;
        entry.active = false;
        self.active_count = active_count;
        Ok(())
    }

    /// Tombstone one admitted cell surface after its owner releases it.
    ///
    /// # Errors
    ///
    /// Returns a stale-identity error when `surface` is not the active owner.
    pub fn teardown_cell_surface(
        &mut self,
        surface: &CustomCellSurface,
    ) -> Result<(), CustomSurfaceResourceError> {
        self.teardown(&surface.node, surface.resource, surface.instance)
    }

    /// Tombstone one admitted raster surface after terminal cleanup commits.
    ///
    /// # Errors
    ///
    /// Returns a stale-identity error when `surface` is not the active owner.
    pub fn teardown_raster_surface(
        &mut self,
        surface: &CustomRasterSurface,
    ) -> Result<(), CustomSurfaceResourceError> {
        self.teardown(&surface.node, surface.resource(), surface.instance)
    }
}

/// Checked raw cell surface retained behind one custom `PaintIR` node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomCellSurface {
    node: CustomPaintNode,
    resource: PaintResourceRef,
    bounds: PaintRect,
    damage: PaintRect,
    output: CustomSurfaceRenderOutput,
    semantic: NativeTextSource,
    tracker: UpdateTracker,
    instance: CustomSurfaceInstanceId,
    previous_damage: Option<PaintRect>,
}

impl CustomCellSurface {
    /// Admit one raw cell surface behind an already registered custom node.
    ///
    /// # Errors
    ///
    /// Returns an error before changing any caller-owned state when the node,
    /// output, identity, geometry, semantic metadata, or update budget fails.
    fn new(
        node: &CustomPaintNode,
        input: CustomCellSurfaceInput,
        tracker: UpdateTracker,
        instance: CustomSurfaceInstanceId,
    ) -> Result<Self, CustomSurfaceResourceError> {
        node.validate()?;
        validate_common(node, input.resource, input.bounds, input.damage)?;
        if input.resource.kind() != PaintResourceKind::CellSurface {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell surfaces require a cell-surface resource reference",
            ));
        }
        let visible = node.visible_bounds().unwrap_or(input.bounds);
        validate_cell_output(&input.output, input.bounds, visible, input.damage)?;
        input.semantic.validate().map_err(|error| {
            CustomSurfaceResourceError::invalid(format!(
                "custom cell semantic text is invalid: {error}"
            ))
        })?;
        if input.semantic.semantic_text().is_empty() {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell semantic text must not be empty",
            ));
        }
        Ok(Self {
            node: node.clone(),
            resource: input.resource,
            bounds: input.bounds,
            damage: input.damage,
            output: input.output,
            semantic: input.semantic,
            tracker,
            instance,
            previous_damage: None,
        })
    }

    /// Return the accepted custom `PaintIR` node.
    #[must_use]
    pub const fn node(&self) -> &CustomPaintNode {
        &self.node
    }

    /// Return the cell-surface resource identity.
    #[must_use]
    pub const fn resource(&self) -> PaintResourceRef {
        self.resource
    }

    /// Return the logical cell bounds.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the declared damage region.
    #[must_use]
    pub const fn damage(&self) -> PaintRect {
        self.damage
    }

    /// Return native-measured cells and visual spans.
    #[must_use]
    pub const fn output(&self) -> &CustomSurfaceRenderOutput {
        &self.output
    }

    /// Return semantic/source text retained independently from cell output.
    #[must_use]
    pub const fn semantic(&self) -> &NativeTextSource {
        &self.semantic
    }

    /// Return the opaque custom-paint owner.
    #[must_use]
    pub const fn authority(&self) -> Option<CustomPaintAuthority> {
        self.node.authority()
    }

    /// Return the update budget.
    #[must_use]
    pub const fn update_rate(&self) -> CustomSurfaceUpdateRate {
        self.tracker.rate
    }

    /// Return the opaque identity of this retained surface instance.
    #[must_use]
    pub const fn instance_id(&self) -> CustomSurfaceInstanceId {
        self.instance
    }

    /// Return the damage regions required for this surface's current output,
    /// including the previous output after a replacement.
    #[must_use]
    pub fn damage_regions(&self) -> Vec<PaintRect> {
        self.previous_damage.into_iter().chain(std::iter::once(self.damage)).collect()
    }

    /// Materialize the universal cell `PaintIR` node.
    #[must_use]
    pub fn paint_node(&self) -> PaintNode {
        PaintNode::cell_surface(self.resource, self.bounds).with_stacking(self.node.stacking())
    }
}

/// Input for one optional checked RGBA raster surface.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomRasterSurfaceInput {
    /// Image resource identity and generation.
    pub resource: PaintResourceRef,
    /// Decoded RGBA width in pixels.
    pub width: u32,
    /// Decoded RGBA height in pixels.
    pub height: u32,
    /// Unpremultiplied row-major RGBA bytes.
    pub rgba: Vec<u8>,
    /// Logical destination bounds in cell coordinates. Admission projects
    /// these edges to device pixels using the scoped [`PixelGeometry`].
    pub bounds: PaintRect,
    /// Logical damage that contains every visible cell in this update.
    pub damage: PaintRect,
    /// Canonical source order used by the graphics placement adapter.
    pub source_order: usize,
    /// Stable placement identity. Zero derives a resource-local identity.
    pub placement_id: u64,
    /// Signed z-index used by the graphics placement adapter.
    pub z_index: i32,
    /// Semantic/source text retained independently from raster bytes.
    pub semantic: NativeTextSource,
    /// Bounded deterministic update budget.
    pub update_rate: CustomSurfaceUpdateRate,
    /// Monotonic host frame at which this payload is admitted.
    pub frame: u64,
}

impl CustomRasterSurfaceInput {
    /// Construct a raster input with default placement and update metadata.
    #[must_use]
    pub fn new(
        resource: PaintResourceRef,
        width: u32,
        height: u32,
        rgba: impl Into<Vec<u8>>,
        bounds: PaintRect,
        damage: PaintRect,
        semantic: NativeTextSource,
    ) -> Self {
        Self {
            resource,
            width,
            height,
            rgba: rgba.into(),
            bounds,
            damage,
            source_order: 0,
            placement_id: 0,
            z_index: 0,
            semantic,
            update_rate: CustomSurfaceUpdateRate::default(),
            frame: 0,
        }
    }

    /// Replace the source order used by the placement command.
    #[must_use]
    pub const fn with_source_order(mut self, source_order: usize) -> Self {
        self.source_order = source_order;
        self
    }

    /// Replace the stable placement identity.
    #[must_use]
    pub const fn with_placement_id(mut self, placement_id: u64) -> Self {
        self.placement_id = placement_id;
        self
    }

    /// Replace the signed z-index used by the placement command.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Replace the update budget.
    #[must_use]
    pub const fn with_update_rate(mut self, update_rate: CustomSurfaceUpdateRate) -> Self {
        self.update_rate = update_rate;
        self
    }

    /// Replace the host frame used for admission.
    #[must_use]
    pub const fn with_frame(mut self, frame: u64) -> Self {
        self.frame = frame;
        self
    }
}

/// Checked optional raster surface retained behind one custom `PaintIR` node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomRasterSurface {
    node: CustomPaintNode,
    resource: GraphicsFrameResource,
    placement: GraphicsFramePlacement,
    logical_bounds: PaintRect,
    bounds: PaintRect,
    logical_damage: PaintRect,
    damage: PaintRect,
    semantic: NativeTextSource,
    tracker: UpdateTracker,
    capability: RendererCapabilityEvidence,
    geometry: PixelGeometryIdentity,
    instance: CustomSurfaceInstanceId,
    previous_damage: Option<PaintRect>,
    previous_bounds: Option<PaintRect>,
}

impl CustomRasterSurface {
    /// Admit one RGBA surface behind an already registered custom node.
    ///
    /// The capability is intentionally checked by [`Self::admit`], keeping
    /// validation and payload ownership independent from terminal evidence.
    ///
    /// # Errors
    ///
    /// Returns an error when dimensions, bytes, identity, metadata, geometry,
    /// or update limits fail.
    #[expect(
        clippy::too_many_arguments,
        reason = "The constructor receives the checked logical and projected raster descriptors."
    )]
    fn new(
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        budget: GraphicsBudget,
        capability: RendererCapabilityEvidence,
        geometry: PixelGeometryIdentity,
        tracker: UpdateTracker,
        instance: CustomSurfaceInstanceId,
        device_bounds: PaintRect,
        device_damage: PaintRect,
        device_visible_bounds: PaintRect,
    ) -> Result<Self, CustomSurfaceResourceError> {
        validate_raster_input(node, &input, budget)?;
        device_bounds
            .validate()
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        device_damage
            .validate()
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        device_visible_bounds
            .validate()
            .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        let resource = GraphicsFrameResource::from_vec_with_budget(
            input.resource,
            input.width,
            input.height,
            input.rgba,
            budget,
        )
        .map_err(map_graphics_error)?;
        let placement_id =
            if input.placement_id == 0 { input.resource.get() } else { input.placement_id };
        let placement = GraphicsFramePlacement::new(placement_id, input.resource, device_bounds)
            .with_visible_destination(Some(device_visible_bounds))
            .with_z_index(input.z_index)
            .with_source_order(input.source_order);
        Ok(Self {
            node: node.clone(),
            resource,
            placement,
            logical_bounds: input.bounds,
            bounds: device_bounds,
            logical_damage: input.damage,
            damage: device_damage,
            semantic: input.semantic,
            tracker,
            capability,
            geometry,
            instance,
            previous_damage: None,
            previous_bounds: None,
        })
    }

    fn fallback_admission(&self) -> CustomSurfaceAdmission {
        fallback_admission(&self.node, self.semantic.clone())
    }

    /// Return the cell or semantic result that remains safe when raster output
    /// cannot be used.
    #[must_use]
    pub fn fallback(&self) -> CustomSurfaceAdmission {
        self.fallback_admission()
    }

    /// Return the accepted custom `PaintIR` node.
    #[must_use]
    pub const fn node(&self) -> &CustomPaintNode {
        &self.node
    }

    /// Return the image resource identity.
    #[must_use]
    pub const fn resource(&self) -> PaintResourceRef {
        self.resource.resource()
    }

    /// Return logical cell destination bounds.
    #[must_use]
    #[expect(
        clippy::misnamed_getters,
        reason = "The public bounds API remains logical while device_bounds exposes the projected box."
    )]
    pub const fn bounds(&self) -> PaintRect {
        self.logical_bounds
    }

    /// Return logical cell destination bounds before pixel projection.
    #[must_use]
    pub const fn logical_bounds(&self) -> PaintRect {
        self.logical_bounds
    }

    /// Return device-pixel destination bounds used by the graphics plan.
    #[must_use]
    pub const fn device_bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the declared logical damage region.
    #[must_use]
    #[expect(
        clippy::misnamed_getters,
        reason = "The public damage API remains logical while device_damage exposes projected damage."
    )]
    pub const fn damage(&self) -> PaintRect {
        self.logical_damage
    }

    /// Return device-pixel damage used by the graphics plan.
    #[must_use]
    pub const fn device_damage(&self) -> PaintRect {
        self.damage
    }

    /// Return semantic/source text retained independently from pixels.
    #[must_use]
    pub const fn semantic(&self) -> &NativeTextSource {
        &self.semantic
    }

    /// Return the opaque custom-paint owner.
    #[must_use]
    pub const fn authority(&self) -> Option<CustomPaintAuthority> {
        self.node.authority()
    }

    /// Return the update budget.
    #[must_use]
    pub const fn update_rate(&self) -> CustomSurfaceUpdateRate {
        self.tracker.rate
    }

    /// Return the opaque identity of this retained surface instance.
    #[must_use]
    pub const fn instance_id(&self) -> CustomSurfaceInstanceId {
        self.instance
    }

    /// Return the positive Kitty evidence that admitted this surface.
    #[must_use]
    pub const fn capability(&self) -> RendererCapabilityEvidence {
        self.capability
    }

    /// Return the full geometry identity used for scoped admission.
    #[must_use]
    pub const fn geometry(&self) -> &PixelGeometryIdentity {
        &self.geometry
    }

    /// Return damage for this surface, including a previous replacement when
    /// one exists.
    #[must_use]
    pub fn damage_regions(&self) -> Vec<PaintRect> {
        self.previous_damage.into_iter().chain(std::iter::once(self.damage)).collect()
    }

    /// Append this resource and placement to its scoped graphics plan.
    ///
    /// # Errors
    ///
    /// Returns an error when the plan rejects the resource, placement, or
    /// damage. The original plan remains unchanged.
    fn append_to_plan(
        &self,
        plan: &mut GraphicsFramePlan,
        capabilities: &RendererCapabilities,
    ) -> Result<usize, CustomSurfaceResourceError> {
        if !capabilities.supports(RendererBackendKind::KittyGraphics) {
            return Err(CustomSurfaceResourceError::UnsupportedCapability {
                required: CustomPaintCapability::KittyGraphics,
            });
        }
        if capabilities.kitty() != self.capability {
            return Err(CustomSurfaceResourceError::StaleGeometry(
                "custom raster capability evidence is stale".to_owned(),
            ));
        }
        if capabilities.geometry_identity() != Some(&self.geometry)
            || plan.geometry() != Some(&self.geometry)
        {
            return Err(CustomSurfaceResourceError::StaleGeometry(
                "custom raster plan geometry identity is stale".to_owned(),
            ));
        }
        if !paint_contains_node(plan, &self.node, self.placement.source_order()) {
            return Err(CustomSurfaceResourceError::StaleIdentity {
                current: self.resource(),
                requested: self.resource(),
            });
        }
        let damage_plan = crate::CrossPlaneDamagePlan::custom_surface_with_placement(
            self.previous_damage,
            Some(self.damage),
            self.previous_bounds,
            Some(self.bounds),
            true,
        )
        .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
        plan.preflight_damage_plan(&damage_plan).map_err(CustomSurfaceResourceError::from)?;
        let index = plan
            .push_raster_surface(
                self.resource.clone(),
                self.placement,
                damage_plan.regions().iter().copied(),
            )
            .map_err(CustomSurfaceResourceError::from)?;
        plan.merge_damage_plan(damage_plan).map_err(CustomSurfaceResourceError::from)?;
        Ok(index)
    }

    /// Prepare normal graphics teardown through the shared eviction ledger.
    ///
    /// The returned result still requires the manager's normal terminal and
    /// resource acknowledgements before it can be committed.
    ///
    /// # Errors
    ///
    /// Returns an error when the cleanup epoch is stale, another cleanup is
    /// pending, or the manager rejects the empty replacement plan.
    pub fn prepare_cleanup(
        &self,
        manager: &mut GraphicsEvictionManager,
        epoch: u64,
    ) -> Result<GraphicsEvictionResult, GraphicsEvictionError> {
        manager.prepare_surface_cleanup(epoch, self.resource(), self.placement.id())
    }

    /// Return categorized damage for tearing down this surface.
    ///
    /// The cleanup category retains the old placement region so callers can
    /// merge it with an existing frame explanation before acknowledging the
    /// manager's terminal deletion.
    ///
    /// # Errors
    ///
    /// Returns an error when the retained cleanup region cannot be represented
    /// by the bounded cross-plane damage plan.
    pub fn cleanup_damage_plan(
        &self,
    ) -> Result<crate::CrossPlaneDamagePlan, crate::CrossPlaneClipError> {
        crate::CrossPlaneDamagePlan::custom_surface_with_placement(
            Some(self.damage),
            None,
            Some(self.bounds),
            None,
            false,
        )
    }
}

/// Result of capability-gated custom raster admission.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CustomSurfaceAdmission {
    /// A Kitty-capable route accepted the immutable RGBA surface.
    Raster(Box<CustomRasterSurface>),
    /// The route used the declared portable cell fallback.
    CellFallback { fallback: CustomPaintCellFallback, semantic: NativeTextSource },
    /// The route retained semantic text but has no portable visual fallback.
    SemanticFallback { semantic: NativeTextSource, required: CustomPaintCapability },
}

impl CustomSurfaceAdmission {
    /// Return the accepted raster surface, if one was admitted.
    #[must_use]
    pub fn raster(&self) -> Option<&CustomRasterSurface> {
        match self {
            Self::Raster(surface) => Some(surface.as_ref()),
            Self::CellFallback { .. } | Self::SemanticFallback { .. } => None,
        }
    }

    /// Return the declared cell fallback, if one was retained.
    #[must_use]
    pub const fn cell_fallback(&self) -> Option<&CustomPaintCellFallback> {
        match self {
            Self::CellFallback { fallback, .. } => Some(fallback),
            Self::Raster(_) | Self::SemanticFallback { .. } => None,
        }
    }

    /// Return semantic/source text for every admission result.
    #[must_use]
    pub const fn semantic(&self) -> &NativeTextSource {
        match self {
            Self::Raster(surface) => surface.semantic(),
            Self::CellFallback { semantic, .. } | Self::SemanticFallback { semantic, .. } => {
                semantic
            }
        }
    }

    /// Return whether the optional raster path was selected.
    #[must_use]
    pub const fn is_raster(&self) -> bool {
        matches!(self, Self::Raster(_))
    }

    /// Return whether the result is a portable fallback.
    #[must_use]
    pub const fn is_fallback(&self) -> bool {
        !self.is_raster()
    }
}

/// Admit an optional custom raster with the named helper spelling.
///
/// # Errors
///
/// Returns an error when the custom node or raster payload is malformed or
/// exceeds the supplied graphics budget. Unsupported Kitty evidence is
/// returned as a cell or semantic fallback instead.
pub fn admit_custom_raster(
    ledger: &mut CustomSurfaceLedger,
    node: &CustomPaintNode,
    input: CustomRasterSurfaceInput,
    plan: &mut GraphicsFramePlan,
    capabilities: &RendererCapabilities,
) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
    ledger.admit_raster_surface(node, input, plan, capabilities)
}

/// Alias matching the direction document's raster-surface terminology.
pub type RasterSurface = CustomRasterSurface;
/// Alias matching the raw-cell escape-hatch terminology.
pub type RawCellSurface = CustomCellSurface;

fn fallback_admission(
    node: &CustomPaintNode,
    semantic: NativeTextSource,
) -> CustomSurfaceAdmission {
    match node.fallback() {
        Some(crate::CustomPaintFallback::Cell(fallback)) => {
            CustomSurfaceAdmission::CellFallback { fallback: fallback.clone(), semantic }
        }
        Some(crate::CustomPaintFallback::Unsupported { capability }) => {
            CustomSurfaceAdmission::SemanticFallback { semantic, required: *capability }
        }
        None => CustomSurfaceAdmission::SemanticFallback {
            semantic,
            required: CustomPaintCapability::KittyGraphics,
        },
    }
}

fn paint_contains_node(
    plan: &GraphicsFramePlan,
    node: &CustomPaintNode,
    source_order: usize,
) -> bool {
    plan.paint().is_some_and(|paint| {
        paint.events().any(|event| {
            event.is_enter()
                && event.source_order() == source_order
                && event.node().custom_paint_node().is_some_and(|candidate| candidate == node)
        })
    })
}

fn scoped_geometry(
    plan: &GraphicsFramePlan,
    capabilities: &RendererCapabilities,
    node: &CustomPaintNode,
    source_order: usize,
) -> Result<PixelGeometryIdentity, CustomSurfaceResourceError> {
    plan.validate()?;
    let plan_geometry = plan.geometry().ok_or_else(|| {
        CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission requires a complete plan geometry identity".to_owned(),
        )
    })?;
    if !paint_contains_node(plan, node, source_order) {
        return Err(CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission does not match the scoped PaintIR node".to_owned(),
        ));
    }
    let pixel_geometry = plan.pixel_geometry().ok_or_else(|| {
        CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission requires projected pixel geometry".to_owned(),
        )
    })?;
    if pixel_geometry.identity() != *plan_geometry {
        return Err(CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission pixel projection identity is stale".to_owned(),
        ));
    }
    if !capabilities.supports(RendererBackendKind::KittyGraphics) {
        return Ok(plan_geometry.clone());
    }
    let capability_geometry = capabilities.geometry_identity().ok_or_else(|| {
        CustomSurfaceResourceError::StaleGeometry(
            "custom raster admission requires current capability geometry evidence".to_owned(),
        )
    })?;
    if plan_geometry != capability_geometry {
        return Err(CustomSurfaceResourceError::StaleGeometry(
            "custom raster capability and graphics plan geometry identities differ".to_owned(),
        ));
    }
    Ok(plan_geometry.clone())
}

fn validate_raster_input(
    node: &CustomPaintNode,
    input: &CustomRasterSurfaceInput,
    budget: GraphicsBudget,
) -> Result<(), CustomSurfaceResourceError> {
    node.validate()?;
    budget.validate().map_err(|error| map_graphics_error(GraphicsFramePlanError::from(error)))?;
    validate_common(node, input.resource, input.bounds, input.damage)?;
    if input.resource.kind() != PaintResourceKind::Image {
        return Err(CustomSurfaceResourceError::invalid(
            "custom raster surfaces require an image resource reference",
        ));
    }
    input.semantic.validate().map_err(|error| {
        CustomSurfaceResourceError::invalid(format!(
            "custom raster semantic text is invalid: {error}"
        ))
    })?;
    if input.semantic.semantic_text().is_empty() {
        return Err(CustomSurfaceResourceError::invalid(
            "custom raster semantic text must not be empty",
        ));
    }
    budget
        .check_resource(input.width, input.height, input.rgba.len())
        .map_err(|error| map_graphics_error(GraphicsFramePlanError::from(error)))?;
    let pixels = budget
        .check_dimensions(input.width, input.height)
        .map_err(|error| map_graphics_error(GraphicsFramePlanError::from(error)))?;
    let expected = pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
        CustomSurfaceResourceError::invalid("custom raster RGBA byte count overflowed")
    })?;
    if input.rgba.len() != expected {
        return Err(CustomSurfaceResourceError::invalid(format!(
            "custom raster RGBA bytes {} do not match expected {expected}",
            input.rgba.len()
        )));
    }
    input.update_rate.validate()
}

fn validate_common(
    node: &CustomPaintNode,
    resource: PaintResourceRef,
    bounds: PaintRect,
    damage: PaintRect,
) -> Result<(), CustomSurfaceResourceError> {
    bounds.validate().map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
    damage.validate().map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
    if node.bounds() != bounds {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface bounds must match its PaintIR node bounds",
        ));
    }
    let visible = node.visible_bounds().unwrap_or(bounds);
    if !contains_rect(damage, visible) || !contains_rect(damage, node.damage()) {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface damage must contain visible PaintIR output and declared damage",
        ));
    }
    if resource.get() == 0 || resource.generation() == 0 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface resource identity and generation must be non-zero",
        ));
    }
    Ok(())
}

#[expect(
    clippy::too_many_lines,
    reason = "Cell output admission checks dimensions, graphemes, continuations, and overlap atomically."
)]
fn validate_cell_output(
    output: &CustomSurfaceRenderOutput,
    node_bounds: PaintRect,
    node_visible: PaintRect,
    damage: PaintRect,
) -> Result<(), CustomSurfaceResourceError> {
    crate::custom_surface::validate_render_output(output)
        .map_err(CustomSurfaceResourceError::from)?;
    if output.columns == 0 || output.rows == 0 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output dimensions must be non-zero",
        ));
    }
    if u64::from(output.columns) > u64::from(crate::MAX_CUSTOM_SURFACE_DIMENSION as u32)
        || u64::from(output.rows) > u64::from(crate::MAX_CUSTOM_SURFACE_DIMENSION as u32)
    {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output dimensions exceed the native bound",
        ));
    }
    if output.frame_hash == 0 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output frame hash must be non-zero",
        ));
    }
    if output.spans.len() > crate::MAX_CUSTOM_SURFACE_OUTPUT_SPANS
        || output.cells.len() > crate::MAX_CUSTOM_SURFACE_CELLS
        || output.runs.len() > crate::MAX_CUSTOM_SURFACE_RUNS
    {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output exceeds a bounded collection limit",
        ));
    }
    let entry_count = output.cells.len().checked_add(output.runs.len()).ok_or_else(|| {
        CustomSurfaceResourceError::invalid("custom cell output count overflowed")
    })?;
    if output.spans.len() != entry_count {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output spans do not match cell and run entries",
        ));
    }
    for (span, (column, row, text, width)) in output.spans.iter().zip(
        output
            .cells
            .iter()
            .map(|cell| (cell.column, cell.row, &cell.text, cell.width))
            .chain(output.runs.iter().map(|run| (run.column, run.row, &run.text, run.width))),
    ) {
        if span.column != column || span.row != row || span.text != *text || span.width != width {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual spans do not match their entries",
            ));
        }
    }
    let profile = crate::unicode_profile(&output.profile).ok_or_else(|| {
        CustomSurfaceResourceError::invalid(
            "custom cell output uses an unsupported Unicode profile",
        )
    })?;
    let output_bounds = CellOutputBounds {
        columns: i32::try_from(output.columns).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell columns exceed coordinate range")
        })?,
        rows: i32::try_from(output.rows).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell rows exceed coordinate range")
        })?,
        profile,
        clip: output.clip,
        node_visible,
        damage,
    };
    validate_viewport(output_bounds, output.origin)?;
    if output.origin.column != node_bounds.x || output.origin.row != node_bounds.y {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell viewport origin does not match surface bounds",
        ));
    }
    let mut entry_text_bytes = 0_usize;
    let mut metadata_bytes = 0_usize;
    for cell in &output.cells {
        metadata_bytes = metadata_bytes
            .checked_add(validate_output_metadata(
                cell.style.as_ref(),
                cell.semantic_owner.as_ref(),
                cell.hit_owner.as_ref(),
            )?)
            .ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
            })?;
        validate_output_entry(cell.column, cell.row, cell.width, &cell.text, output_bounds, true)?;
        entry_text_bytes = entry_text_bytes.checked_add(cell.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
    }
    for run in &output.runs {
        metadata_bytes = metadata_bytes
            .checked_add(validate_output_metadata(
                run.style.as_ref(),
                run.semantic_owner.as_ref(),
                run.hit_owner.as_ref(),
            )?)
            .ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
            })?;
        validate_output_entry(run.column, run.row, run.width, &run.text, output_bounds, false)?;
        entry_text_bytes = entry_text_bytes.checked_add(run.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
    }
    if entry_text_bytes > crate::MAX_CUSTOM_SURFACE_TEXT_BYTES {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output text exceeds the native limit",
        ));
    }
    if metadata_bytes > crate::MAX_CUSTOM_SURFACE_METADATA_BYTES {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output metadata exceeds the native limit",
        ));
    }
    if output.malformed_text_clusters > crate::MAX_CUSTOM_SURFACE_TEXT_UNITS {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell malformed text count exceeds the native limit",
        ));
    }
    let mut occupied = BTreeMap::<i32, BTreeMap<i32, i32>>::new();
    let mut text_bytes = 0_usize;
    for span in &output.spans {
        if span.width == 0 || span.width > output.columns || span.text.is_empty() {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual span has invalid width or text",
            ));
        }
        let end = span
            .column
            .checked_add(i32::try_from(span.width).map_err(|_| {
                CustomSurfaceResourceError::invalid(
                    "custom cell span width exceeds coordinate range",
                )
            })?)
            .ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell span coordinate overflowed")
            })?;
        if span.column < output_bounds.clip.column
            || span.row < output_bounds.clip.row
            || end > output_bounds.clip_right()
            || span.row >= output_bounds.clip_bottom()
            || !contains_rect(
                output_bounds.node_visible,
                PaintRect::new(span.column, span.row, span.width, 1),
            )
            || !contains_rect(
                output_bounds.damage,
                PaintRect::new(span.column, span.row, span.width, 1),
            )
        {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual span is outside output bounds",
            ));
        }
        let segmented = crate::try_segment_utf8(span.text.as_bytes(), output_bounds.profile)
            .map_err(|_| {
                CustomSurfaceResourceError::invalid("custom cell visual span text is malformed")
            })?;
        let mut measured_width = 0_u32;
        for cluster in segmented
            .clusters()
            .iter()
            .filter(|cluster| cluster.kind != UnicodeClusterKind::HardBreak)
        {
            let width = u32::try_from(cluster.width).map_err(|_| {
                CustomSurfaceResourceError::invalid("custom cell span width overflowed")
            })?;
            measured_width = measured_width.checked_add(width).ok_or_else(|| {
                CustomSurfaceResourceError::invalid("custom cell span width overflowed")
            })?;
        }
        if measured_width != span.width
            || segmented
                .clusters()
                .iter()
                .any(|cluster| cluster.kind == UnicodeClusterKind::HardBreak)
        {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual span continuation metadata is inconsistent",
            ));
        }
        text_bytes = text_bytes.checked_add(span.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
        if text_bytes > crate::MAX_CUSTOM_SURFACE_TEXT_BYTES {
            return Err(CustomSurfaceResourceError::limit(
                "custom cell output text exceeds the native limit",
            ));
        }
        let row_intervals = occupied.entry(span.row).or_default();
        if row_intervals
            .range(..=span.column)
            .next_back()
            .is_some_and(|(_, previous_end)| *previous_end > span.column)
            || row_intervals.range(span.column..).next().is_some_and(|(start, _)| *start < end)
        {
            return Err(CustomSurfaceResourceError::invalid("custom cell visual spans overlap"));
        }
        row_intervals.insert(span.column, end);
    }
    let total_text_bytes = entry_text_bytes
        .checked_add(text_bytes)
        .ok_or_else(|| CustomSurfaceResourceError::invalid("custom cell output text overflowed"))?;
    if total_text_bytes > crate::MAX_CUSTOM_SURFACE_TEXT_BYTES {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell aggregate text exceeds the native limit",
        ));
    }
    let expected_hash = crate::custom_surface::fingerprint_render_output(output);
    if output.frame_hash != expected_hash {
        return Err(CustomSurfaceResourceError::invalid("custom cell output frame hash is stale"));
    }
    Ok(())
}

#[derive(Clone, Copy)]
struct CellOutputBounds {
    columns: i32,
    rows: i32,
    profile: crate::UnicodeProfile,
    clip: crate::CustomSurfaceRect,
    node_visible: PaintRect,
    damage: PaintRect,
}

impl CellOutputBounds {
    fn clip_right(self) -> i32 {
        self.clip
            .column
            .checked_add(i32::try_from(self.clip.width).unwrap_or(i32::MAX))
            .unwrap_or(i32::MAX)
    }

    fn clip_bottom(self) -> i32 {
        self.clip
            .row
            .checked_add(i32::try_from(self.clip.height).unwrap_or(i32::MAX))
            .unwrap_or(i32::MAX)
    }
}

fn validate_viewport(
    output: CellOutputBounds,
    origin: crate::CustomSurfacePoint,
) -> Result<(), CustomSurfaceResourceError> {
    if output.clip.column < 0
        || output.clip.row < 0
        || output.clip.width > u32::try_from(output.columns).unwrap_or(0)
        || output.clip.height > u32::try_from(output.rows).unwrap_or(0)
        || output.clip_right() > output.columns
        || output.clip_bottom() > output.rows
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell viewport clip is outside its viewport",
        ));
    }
    if origin.column.unsigned_abs() > crate::MAX_CUSTOM_SURFACE_DIMENSION as u32
        || origin.row.unsigned_abs() > crate::MAX_CUSTOM_SURFACE_DIMENSION as u32
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell viewport origin is outside the native coordinate bound",
        ));
    }
    Ok(())
}

fn validate_output_entry(
    column: i32,
    row: i32,
    width: u32,
    text: &str,
    bounds: CellOutputBounds,
    one_grapheme: bool,
) -> Result<(), CustomSurfaceResourceError> {
    if width == 0
        || (one_grapheme && width > 2)
        || (!one_grapheme && u32::try_from(bounds.columns).is_ok_and(|columns| width > columns))
        || text.is_empty()
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output entry has invalid width or text",
        ));
    }
    let end = column
        .checked_add(i32::try_from(width).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell output width exceeds coordinate range")
        })?)
        .ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output coordinate overflowed")
        })?;
    if column < bounds.clip.column
        || row < bounds.clip.row
        || row >= bounds.clip_bottom()
        || end > bounds.clip_right()
        || !contains_rect(bounds.node_visible, PaintRect::new(column, row, width, 1))
        || !contains_rect(bounds.damage, PaintRect::new(column, row, width, 1))
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output entry is outside its bounds",
        ));
    }
    let segmented = crate::try_segment_utf8(text.as_bytes(), bounds.profile).map_err(|_| {
        CustomSurfaceResourceError::invalid("custom cell output entry text is malformed")
    })?;
    if segmented.clusters().is_empty()
        || segmented.clusters().iter().any(|cluster| {
            cluster.kind == UnicodeClusterKind::HardBreak
                || cluster.kind == UnicodeClusterKind::Control
        })
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output entry contains non-display text",
        ));
    }
    if one_grapheme && segmented.clusters().len() != 1 {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output cell must contain one grapheme",
        ));
    }
    let mut measured_width = 0_u32;
    for cluster in segmented.clusters() {
        let width = u32::try_from(cluster.width).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell output width overflowed")
        })?;
        measured_width = measured_width.checked_add(width).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output width overflowed")
        })?;
    }
    if measured_width != width {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output continuation metadata is inconsistent",
        ));
    }
    Ok(())
}

fn validate_output_metadata(
    style: Option<&CustomSurfaceStyle>,
    semantic_owner: Option<&String>,
    hit_owner: Option<&String>,
) -> Result<usize, CustomSurfaceResourceError> {
    crate::custom_surface::validate_metadata(style, semantic_owner, hit_owner)
        .map_err(CustomSurfaceResourceError::from)?;
    let mut bytes = 0_usize;
    for owner in [semantic_owner, hit_owner].into_iter().flatten() {
        if owner.is_empty()
            || owner.len() > 128
            || !owner.bytes().enumerate().all(|(index, byte)| {
                (index == 0 && (byte.is_ascii_alphanumeric() || byte == b'@'))
                    || (index > 0
                        && (byte.is_ascii_alphanumeric()
                            || matches!(byte, b'@' | b'.' | b'_' | b':' | b'+' | b'/' | b'-')))
            })
        {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell output owner is not a bounded identifier",
            ));
        }
        bytes = bytes.checked_add(owner.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
        })?;
    }
    let Some(style) = style else { return Ok(bytes) };
    if style.attributes.len() > 5 {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output style attributes exceed the native limit",
        ));
    }
    let mut attributes = [false; 5];
    for attribute in &style.attributes {
        let index = match attribute.as_str() {
            "bold" => 0,
            "dim" => 1,
            "inverse" => 2,
            "italic" => 3,
            "underline" => 4,
            _ => {
                return Err(CustomSurfaceResourceError::invalid(
                    "custom cell output style attribute is unsupported",
                ));
            }
        };
        if attributes[index] {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell output style attributes must be unique",
            ));
        }
        attributes[index] = true;
        bytes = bytes.checked_add(attribute.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
        })?;
    }
    for color in [style.foreground.as_deref(), style.background.as_deref()].into_iter().flatten() {
        if color.is_empty() || color.len() > 128 || color.chars().any(char::is_control) {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell output color is not bounded",
            ));
        }
        bytes = bytes.checked_add(color.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell metadata overflowed")
        })?;
    }
    Ok(bytes)
}

fn ensure_same_owner(
    current: &CustomPaintNode,
    requested: &CustomPaintNode,
) -> Result<(), CustomSurfaceResourceError> {
    if current.id() != requested.id()
        || current.authority() != requested.authority()
        || current.registration() != requested.registration()
    {
        return Err(CustomSurfaceResourceError::invalid(
            "custom surface replacement changes PaintIR ownership",
        ));
    }
    Ok(())
}

fn contains_rect(outer: PaintRect, inner: PaintRect) -> bool {
    let Some(outer_right) = i64::from(outer.x).checked_add(i64::from(outer.width)) else {
        return false;
    };
    let Some(outer_bottom) = i64::from(outer.y).checked_add(i64::from(outer.height)) else {
        return false;
    };
    let Some(inner_right) = i64::from(inner.x).checked_add(i64::from(inner.width)) else {
        return false;
    };
    let Some(inner_bottom) = i64::from(inner.y).checked_add(i64::from(inner.height)) else {
        return false;
    };
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner_right <= outer_right
        && inner_bottom <= outer_bottom
}

fn map_graphics_error(error: GraphicsFramePlanError) -> CustomSurfaceResourceError {
    if let Some(budget) = error.budget_error() {
        return CustomSurfaceResourceError::Budget(budget);
    }
    match error.kind() {
        crate::GraphicsFramePlanErrorKind::LimitExceeded => {
            CustomSurfaceResourceError::LimitExceeded(error.to_string())
        }
        crate::GraphicsFramePlanErrorKind::InvalidInput
        | crate::GraphicsFramePlanErrorKind::ArithmeticOverflow => {
            CustomSurfaceResourceError::InvalidInput(error.to_string())
        }
        crate::GraphicsFramePlanErrorKind::StaleIdentity => {
            CustomSurfaceResourceError::GraphicsPlan(error)
        }
    }
}
