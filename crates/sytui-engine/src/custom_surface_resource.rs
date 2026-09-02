//! Checked custom cell and raster surface resources.
//!
//! Custom `PaintIR` nodes own the semantic contract. This module only admits
//! their bounded cell or RGBA payloads and provides the existing graphics
//! plan/eviction adapters; it never emits terminal bytes.

use std::{collections::BTreeMap, fmt};

use crate::{
    CustomPaintAuthority, CustomPaintCapability, CustomPaintCellFallback, CustomPaintError,
    CustomPaintNode, CustomSurfaceError, CustomSurfaceRenderOutput, CustomSurfaceStyle,
    GraphicsBudget, GraphicsEvictionError, GraphicsEvictionManager, GraphicsEvictionResult,
    GraphicsFramePlacement, GraphicsFramePlan, GraphicsFramePlanError, GraphicsFrameResource,
    NativeTextSource, PaintNode, PaintRect, PaintResourceKind, PaintResourceRef,
    RendererBackendKind, RendererCapabilities, RendererCapabilityEvidence, UnicodeClusterKind,
};
/// Maximum update rate admitted for one custom surface.
pub const MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND: u32 = 60;
/// Default update rate for custom surfaces.
pub const DEFAULT_CUSTOM_SURFACE_UPDATES_PER_SECOND: u32 = MAX_CUSTOM_SURFACE_UPDATES_PER_SECOND;
/// Maximum frame window used by the deterministic update-rate tracker.
pub const MAX_CUSTOM_SURFACE_UPDATE_WINDOW_FRAMES: u32 = 60;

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
            Self::StaleIdentity { .. } | Self::StaleFrame { .. } => {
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
        }
    }

    /// Replace the update budget.
    #[must_use]
    pub const fn with_update_rate(mut self, update_rate: CustomSurfaceUpdateRate) -> Self {
        self.update_rate = update_rate;
        self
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
}

impl CustomCellSurface {
    /// Admit one raw cell surface behind an already registered custom node.
    ///
    /// # Errors
    ///
    /// Returns an error before changing any caller-owned state when the node,
    /// output, identity, geometry, semantic metadata, or update budget fails.
    pub fn new(
        node: &CustomPaintNode,
        input: CustomCellSurfaceInput,
    ) -> Result<Self, CustomSurfaceResourceError> {
        node.validate()?;
        validate_common(node, input.resource, input.bounds, input.damage)?;
        if input.resource.kind() != PaintResourceKind::CellSurface {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell surfaces require a cell-surface resource reference",
            ));
        }
        validate_cell_output(&input.output, input.bounds)?;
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
        let tracker = UpdateTracker::new(input.update_rate)?;
        Ok(Self {
            node: node.clone(),
            resource: input.resource,
            bounds: input.bounds,
            damage: input.damage,
            output: input.output,
            semantic: input.semantic,
            tracker,
        })
    }

    /// Render and admit a raw cell surface in one checked operation.
    ///
    /// # Errors
    ///
    /// Returns an error when native rendering or resource admission fails.
    pub fn from_render(
        node: &CustomPaintNode,
        resource: PaintResourceRef,
        bounds: PaintRect,
        damage: PaintRect,
        render: crate::CustomSurfaceRenderInput,
        semantic: NativeTextSource,
        update_rate: CustomSurfaceUpdateRate,
    ) -> Result<Self, CustomSurfaceResourceError> {
        let output = crate::render_custom_surface(render)?;
        Self::new(
            node,
            CustomCellSurfaceInput { resource, bounds, damage, output, semantic, update_rate },
        )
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

    /// Record one accepted update without changing the cell payload.
    ///
    /// # Errors
    ///
    /// Returns an error when the supplied frame is stale or exceeds the rate.
    pub fn record_update(&mut self, frame: u64) -> Result<(), CustomSurfaceResourceError> {
        let mut tracker = self.tracker;
        tracker.record(frame)?;
        self.tracker = tracker;
        Ok(())
    }

    /// Replace the surface atomically and return old/new damage coverage.
    ///
    /// # Errors
    ///
    /// Returns an error when ownership changes, the resource generation is
    /// stale, or the update budget rejects the replacement.
    pub fn replace(
        &mut self,
        replacement: Self,
        frame: u64,
    ) -> Result<PaintRect, CustomSurfaceResourceError> {
        ensure_same_owner(&self.node, &replacement.node)?;
        ensure_new_generation(self.resource, replacement.resource)?;
        let mut tracker = self.tracker;
        tracker.record(frame)?;
        let damage = union_rect(self.damage, replacement.damage)?;
        let mut replacement = replacement;
        replacement.tracker = tracker;
        *self = replacement;
        Ok(damage)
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
    /// Destination bounds in the renderer-neutral coordinate space.
    pub bounds: PaintRect,
    /// Damage that contains every visible pixel in this update.
    pub damage: PaintRect,
    /// Canonical source order used by the graphics placement adapter.
    pub source_order: usize,
    /// Signed z-index used by the graphics placement adapter.
    pub z_index: i32,
    /// Semantic/source text retained independently from raster bytes.
    pub semantic: NativeTextSource,
    /// Bounded deterministic update budget.
    pub update_rate: CustomSurfaceUpdateRate,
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
            z_index: 0,
            semantic,
            update_rate: CustomSurfaceUpdateRate::default(),
        }
    }

    /// Replace the source order used by the placement command.
    #[must_use]
    pub const fn with_source_order(mut self, source_order: usize) -> Self {
        self.source_order = source_order;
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
}

/// Checked optional raster surface retained behind one custom `PaintIR` node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomRasterSurface {
    node: CustomPaintNode,
    resource: GraphicsFrameResource,
    placement: GraphicsFramePlacement,
    bounds: PaintRect,
    damage: PaintRect,
    semantic: NativeTextSource,
    tracker: UpdateTracker,
    capability: Option<RendererCapabilityEvidence>,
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
    pub fn new(
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        budget: GraphicsBudget,
    ) -> Result<Self, CustomSurfaceResourceError> {
        validate_raster_input(node, &input, budget)?;
        let resource = GraphicsFrameResource::new_with_budget(
            input.resource,
            input.width,
            input.height,
            input.rgba,
            budget,
        )
        .map_err(map_graphics_error)?;
        let placement =
            GraphicsFramePlacement::new(input.resource.get(), input.resource, input.bounds)
                .with_z_index(input.z_index)
                .with_source_order(input.source_order);
        let tracker = UpdateTracker::new(input.update_rate)?;
        Ok(Self {
            node: node.clone(),
            resource,
            placement,
            bounds: input.bounds,
            damage: input.damage,
            semantic: input.semantic,
            tracker,
            capability: None,
        })
    }

    /// Admit a raster surface only when current Kitty capability evidence is
    /// positive; otherwise retain the declared cell or semantic fallback.
    ///
    /// All dimensions, bytes, identity, and semantic metadata are validated
    /// before capability selection, so unsupported routes never accept a
    /// malformed payload merely because they will fall back.
    ///
    /// # Errors
    ///
    /// Returns an error for malformed or oversized payloads. Unsupported
    /// capability evidence is represented as a fallback result.
    pub fn admit(
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        capabilities: &RendererCapabilities,
        budget: GraphicsBudget,
    ) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
        validate_raster_input(node, &input, budget)?;
        if !capabilities.supports(RendererBackendKind::KittyGraphics) {
            return Ok(fallback_admission(node, input.semantic));
        }
        let mut surface = Self::new(node, input, budget)?;
        surface.capability = Some(capabilities.kitty());
        Ok(CustomSurfaceAdmission::Raster(Box::new(surface)))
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

    /// Return the retained RGBA resource.
    #[must_use]
    pub const fn frame_resource(&self) -> &GraphicsFrameResource {
        &self.resource
    }

    /// Return the placement intent.
    #[must_use]
    pub const fn placement(&self) -> GraphicsFramePlacement {
        self.placement
    }

    /// Return logical destination bounds.
    #[must_use]
    pub const fn bounds(&self) -> PaintRect {
        self.bounds
    }

    /// Return the declared damage region.
    #[must_use]
    pub const fn damage(&self) -> PaintRect {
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

    /// Return the positive Kitty evidence that admitted this surface.
    #[must_use]
    pub const fn capability(&self) -> Option<RendererCapabilityEvidence> {
        self.capability
    }

    /// Record one accepted update without changing the raster payload.
    ///
    /// # Errors
    ///
    /// Returns an error when the supplied frame is stale or exceeds the rate.
    pub fn record_update(&mut self, frame: u64) -> Result<(), CustomSurfaceResourceError> {
        let mut tracker = self.tracker;
        tracker.record(frame)?;
        self.tracker = tracker;
        Ok(())
    }

    /// Replace the surface atomically and return old/new damage coverage.
    ///
    /// # Errors
    ///
    /// Returns an error when ownership changes, the resource generation is
    /// stale, or the update budget rejects the replacement.
    pub fn replace(
        &mut self,
        replacement: Self,
        frame: u64,
    ) -> Result<PaintRect, CustomSurfaceResourceError> {
        ensure_same_owner(&self.node, &replacement.node)?;
        ensure_new_generation(self.resource(), replacement.resource())?;
        let mut tracker = self.tracker;
        tracker.record(frame)?;
        let damage = union_rect(self.damage, replacement.damage)?;
        let mut replacement = replacement;
        replacement.tracker = tracker;
        replacement.capability = self.capability;
        *self = replacement;
        Ok(damage)
    }

    /// Append this resource and placement to a graphics plan atomically.
    ///
    /// The candidate plan is validated before replacing the caller's plan,
    /// so a failed placement or damage append cannot leave partial state.
    ///
    /// # Errors
    ///
    /// Returns an error when the plan rejects the resource, placement, or
    /// damage. The original plan remains unchanged.
    pub fn append_to_plan(
        &self,
        plan: &mut GraphicsFramePlan,
    ) -> Result<usize, CustomSurfaceResourceError> {
        if self.capability.is_none() {
            return Err(CustomSurfaceResourceError::UnsupportedCapability {
                required: CustomPaintCapability::KittyGraphics,
            });
        }
        let mut candidate = plan.clone();
        let resource_index = candidate.push_resource(self.resource.clone())?;
        candidate.push_placement(self.placement)?;
        let mut damage = candidate.damage().to_vec();
        damage.push(self.damage);
        candidate.set_damage(damage)?;
        candidate.validate()?;
        *plan = candidate;
        Ok(resource_index)
    }

    /// Append this surface after checking current Kitty capability evidence.
    ///
    /// # Errors
    ///
    /// Returns an error when evidence is stale/unsupported or plan admission
    /// fails. The original plan remains unchanged.
    pub fn append_to_plan_with_capabilities(
        &self,
        plan: &mut GraphicsFramePlan,
        capabilities: &RendererCapabilities,
    ) -> Result<usize, CustomSurfaceResourceError> {
        if !capabilities.supports(RendererBackendKind::KittyGraphics)
            || self.capability != Some(capabilities.kitty())
        {
            return Err(CustomSurfaceResourceError::UnsupportedCapability {
                required: CustomPaintCapability::KittyGraphics,
            });
        }
        self.append_to_plan(plan)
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
        let plan = GraphicsFramePlan::empty_with_budget(manager.budget())?;
        manager.prepare_reconcile_at(epoch, &plan)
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
    node: &CustomPaintNode,
    input: CustomRasterSurfaceInput,
    capabilities: &RendererCapabilities,
    budget: GraphicsBudget,
) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
    CustomRasterSurface::admit(node, input, capabilities, budget)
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
    bounds: PaintRect,
) -> Result<(), CustomSurfaceResourceError> {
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
    if bounds.width != output.columns || bounds.height != output.rows {
        return Err(CustomSurfaceResourceError::invalid(
            "custom cell output dimensions do not match surface bounds",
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
    let bounds = CellOutputBounds {
        columns: i32::try_from(output.columns).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell columns exceed coordinate range")
        })?,
        rows: i32::try_from(output.rows).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom cell rows exceed coordinate range")
        })?,
        profile,
    };
    let mut entry_text_bytes = 0_usize;
    for cell in &output.cells {
        validate_output_metadata(
            cell.style.as_ref(),
            cell.semantic_owner.as_ref(),
            cell.hit_owner.as_ref(),
        )?;
        validate_output_entry(cell.column, cell.row, cell.width, &cell.text, bounds, true)?;
        entry_text_bytes = entry_text_bytes.checked_add(cell.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
    }
    for run in &output.runs {
        validate_output_metadata(
            run.style.as_ref(),
            run.semantic_owner.as_ref(),
            run.hit_owner.as_ref(),
        )?;
        validate_output_entry(run.column, run.row, run.width, &run.text, bounds, false)?;
        entry_text_bytes = entry_text_bytes.checked_add(run.text.len()).ok_or_else(|| {
            CustomSurfaceResourceError::invalid("custom cell output text overflowed")
        })?;
    }
    if entry_text_bytes > crate::MAX_CUSTOM_SURFACE_TEXT_BYTES {
        return Err(CustomSurfaceResourceError::limit(
            "custom cell output text exceeds the native limit",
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
        if span.column < 0 || span.row < 0 || end > bounds.columns || span.row >= bounds.rows {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell visual span is outside output bounds",
            ));
        }
        let segmented =
            crate::try_segment_utf8(span.text.as_bytes(), bounds.profile).map_err(|_| {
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
    Ok(())
}

#[derive(Clone, Copy)]
struct CellOutputBounds {
    columns: i32,
    rows: i32,
    profile: crate::UnicodeProfile,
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
    if column < 0 || row < 0 || row >= bounds.rows || end > bounds.columns {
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
) -> Result<(), CustomSurfaceResourceError> {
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
    }
    let Some(style) = style else { return Ok(()) };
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
    }
    for color in [style.foreground.as_deref(), style.background.as_deref()].into_iter().flatten() {
        if color.is_empty() || color.len() > 128 || color.chars().any(char::is_control) {
            return Err(CustomSurfaceResourceError::invalid(
                "custom cell output color is not bounded",
            ));
        }
    }
    Ok(())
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

fn ensure_new_generation(
    current: PaintResourceRef,
    requested: PaintResourceRef,
) -> Result<(), CustomSurfaceResourceError> {
    if current.kind() != requested.kind() || current.get() != requested.get() {
        return Err(CustomSurfaceResourceError::StaleIdentity { current, requested });
    }
    if requested.generation() <= current.generation() {
        return Err(CustomSurfaceResourceError::StaleIdentity { current, requested });
    }
    Ok(())
}

fn contains_rect(outer: PaintRect, inner: PaintRect) -> bool {
    let outer_right = i64::from(outer.x).saturating_add(i64::from(outer.width));
    let outer_bottom = i64::from(outer.y).saturating_add(i64::from(outer.height));
    let inner_right = i64::from(inner.x).saturating_add(i64::from(inner.width));
    let inner_bottom = i64::from(inner.y).saturating_add(i64::from(inner.height));
    inner.x >= outer.x
        && inner.y >= outer.y
        && inner_right <= outer_right
        && inner_bottom <= outer_bottom
}

fn union_rect(left: PaintRect, right: PaintRect) -> Result<PaintRect, CustomSurfaceResourceError> {
    let right_edge = i64::from(left.x)
        .checked_add(i64::from(left.width))
        .and_then(|edge| Some(edge.max(i64::from(right.x).checked_add(i64::from(right.width))?)))
        .ok_or_else(|| CustomSurfaceResourceError::invalid("custom surface damage overflowed"))?;
    let bottom_edge = i64::from(left.y)
        .checked_add(i64::from(left.height))
        .and_then(|edge| Some(edge.max(i64::from(right.y).checked_add(i64::from(right.height))?)))
        .ok_or_else(|| CustomSurfaceResourceError::invalid("custom surface damage overflowed"))?;
    let x = i64::from(left.x).min(i64::from(right.x));
    let y = i64::from(left.y).min(i64::from(right.y));
    let width = u32::try_from(right_edge.checked_sub(x).ok_or_else(|| {
        CustomSurfaceResourceError::invalid("custom surface damage width underflowed")
    })?)
    .map_err(|_| CustomSurfaceResourceError::invalid("custom surface damage width overflowed"))?;
    let height = u32::try_from(bottom_edge.checked_sub(y).ok_or_else(|| {
        CustomSurfaceResourceError::invalid("custom surface damage height underflowed")
    })?)
    .map_err(|_| CustomSurfaceResourceError::invalid("custom surface damage height overflowed"))?;
    let output = PaintRect::new(
        i32::try_from(x).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom surface damage x overflowed")
        })?,
        i32::try_from(y).map_err(|_| {
            CustomSurfaceResourceError::invalid("custom surface damage y overflowed")
        })?,
        width,
        height,
    );
    output.validate().map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))?;
    Ok(output)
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
