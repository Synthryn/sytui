use std::{collections::HashMap, fmt, num::NonZeroU64};

use super::lifecycle::{CustomSurfaceUpdateRate, UpdateTracker};
use crate::{
    CustomPaintAuthority, CustomPaintCapability, CustomPaintError, CustomPaintId, CustomPaintNode,
    CustomSurfaceError, CustomSurfaceRenderOutput, GraphicsFramePlacement, GraphicsFramePlanError,
    GraphicsFrameResource, NativeTextSource, PaintRect, PaintResourceRef, PixelGeometryIdentity,
    RendererCapabilityEvidence,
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
pub struct CustomSurfaceInstanceId(pub(super) NonZeroU64);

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
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self::InvalidInput(message.into())
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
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
pub(super) struct SurfaceKey {
    pub(super) authority: CustomPaintAuthority,
    pub(super) logical_id: CustomPaintId,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct SurfaceLedgerEntry {
    pub(super) resource: PaintResourceRef,
    pub(super) frame: u64,
    pub(super) tracker: UpdateTracker,
    pub(super) instance: CustomSurfaceInstanceId,
    pub(super) active: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct PreviousRasterState {
    pub(super) damage: PaintRect,
    pub(super) bounds: PaintRect,
}

/// Host-owned admission ledger for custom surfaces.
///
/// The ledger retains only authority, logical identity, generation, frame,
/// and quota state. Surface payloads remain owned by the returned immutable
/// resource or cell artifact.
#[derive(Debug)]
pub struct CustomSurfaceLedger {
    pub(super) entries: HashMap<SurfaceKey, SurfaceLedgerEntry>,
    pub(super) next_instance: u64,
    pub(super) active_count: usize,
}

/// Checked raw cell surface retained behind one custom `PaintIR` node.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CustomCellSurface {
    pub(super) node: CustomPaintNode,
    pub(super) resource: PaintResourceRef,
    pub(super) bounds: PaintRect,
    pub(super) damage: PaintRect,
    pub(super) output: CustomSurfaceRenderOutput,
    pub(super) semantic: NativeTextSource,
    pub(super) tracker: UpdateTracker,
    pub(super) instance: CustomSurfaceInstanceId,
    pub(super) previous_damage: Option<PaintRect>,
}

impl CustomCellSurface {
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
        if self.node.visible_bounds().is_some() {
            self.previous_damage.into_iter().chain(std::iter::once(self.damage)).collect()
        } else {
            self.previous_damage.into_iter().collect()
        }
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
    /// these edges to device pixels using the scoped [`crate::PixelGeometry`].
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
    pub(super) node: CustomPaintNode,
    pub(super) resource: GraphicsFrameResource,
    pub(super) placement: GraphicsFramePlacement,
    pub(super) logical_bounds: PaintRect,
    pub(super) bounds: PaintRect,
    pub(super) logical_damage: PaintRect,
    pub(super) damage: PaintRect,
    pub(super) semantic: NativeTextSource,
    pub(super) tracker: UpdateTracker,
    pub(super) capability: RendererCapabilityEvidence,
    pub(super) geometry: PixelGeometryIdentity,
    pub(super) instance: CustomSurfaceInstanceId,
    pub(super) previous_damage: Option<PaintRect>,
    pub(super) previous_bounds: Option<PaintRect>,
}

impl CustomRasterSurface {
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
}

pub(super) fn contains_rect(outer: PaintRect, inner: PaintRect) -> bool {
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

pub(super) fn map_graphics_error(error: GraphicsFramePlanError) -> CustomSurfaceResourceError {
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
