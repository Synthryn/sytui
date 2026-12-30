//! Graphics frame plan model: resources, placements, crops, bounds and plan errors.

use std::{
    collections::{BTreeMap, BTreeSet},
    fmt,
};

use crate::{
    GraphicsBudget, GraphicsBudgetError, GraphicsBudgetLimit, MAX_CROSS_PLANE_DAMAGE_REGIONS,
    PaintError, PaintIR, PaintRect, PaintResourceRef, PixelGeometry, PixelGeometryIdentity,
    PixelPlacement, SharedPixels,
};

/// Maximum damage regions retained by one graphics frame plan.
pub const MAX_GRAPHICS_FRAME_DAMAGE_REGIONS: usize = MAX_CROSS_PLANE_DAMAGE_REGIONS;

/// A source rectangle in an immutable graphics resource.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Hash)]
pub struct GraphicsFrameCrop {
    /// Source horizontal origin in pixels.
    pub x: u32,
    /// Source vertical origin in pixels.
    pub y: u32,
    /// Source width in pixels.
    pub width: u32,
    /// Source height in pixels.
    pub height: u32,
}

impl GraphicsFrameCrop {
    /// Construct a source crop without applying resource bounds.
    #[must_use]
    pub const fn new(x: u32, y: u32, width: u32, height: u32) -> Self {
        Self { x, y, width, height }
    }
}

/// One immutable RGBA resource produced by the engine raster path.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsFrameResource {
    pub(super) resource: PaintResourceRef,
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) rgba: SharedPixels,
}

/// One visible or retired placement intent in a graphics frame.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct GraphicsFramePlacement {
    id: u64,
    resource: PaintResourceRef,
    destination: PaintRect,
    visible_destination: Option<PaintRect>,
    crop: Option<GraphicsFrameCrop>,
    z_index: i32,
    source_order: usize,
}

impl GraphicsFramePlacement {
    /// Construct a placement with a fully visible destination.
    #[must_use]
    pub const fn new(id: u64, resource: PaintResourceRef, destination: PaintRect) -> Self {
        Self {
            id,
            resource,
            destination,
            visible_destination: Some(destination),
            crop: None,
            z_index: 0,
            source_order: 0,
        }
    }

    /// Construct a placement from the engine's current pixel projection.
    ///
    /// Hidden placements are retained as intents with no visible destination,
    /// allowing the terminal adapter to retire an older placement.
    #[must_use]
    pub fn from_pixel_placement(resource: PaintResourceRef, placement: &PixelPlacement) -> Self {
        let destination = placement.rect().device();
        let destination = PaintRect::new(
            destination.x(),
            destination.y(),
            destination.width(),
            destination.height(),
        );
        let visible_destination = placement
            .visible()
            .then(|| {
                placement.clipped_rect().map(|bounds| {
                    let device = bounds.device();
                    PaintRect::new(device.x(), device.y(), device.width(), device.height())
                })
            })
            .flatten();
        Self {
            id: placement.id(),
            resource,
            destination,
            visible_destination,
            crop: None,
            z_index: placement.z_index(),
            source_order: placement.source_order(),
        }
    }

    /// Replace the visible clipped destination. `None` retires this intent.
    #[must_use]
    pub const fn with_visible_destination(mut self, visible: Option<PaintRect>) -> Self {
        self.visible_destination = visible;
        self
    }

    /// Replace the source crop.
    #[must_use]
    pub const fn with_crop(mut self, crop: GraphicsFrameCrop) -> Self {
        self.crop = Some(crop);
        self
    }

    /// Replace signed paint order.
    #[must_use]
    pub const fn with_z_index(mut self, z_index: i32) -> Self {
        self.z_index = z_index;
        self
    }

    /// Replace canonical source order.
    #[must_use]
    pub const fn with_source_order(mut self, source_order: usize) -> Self {
        self.source_order = source_order;
        self
    }

    /// Return stable placement identity.
    #[must_use]
    pub const fn id(self) -> u64 {
        self.id
    }

    /// Return referenced resource identity.
    #[must_use]
    pub const fn resource(self) -> PaintResourceRef {
        self.resource
    }

    /// Return full destination pixels before clipping.
    #[must_use]
    pub const fn destination(self) -> PaintRect {
        self.destination
    }

    /// Return visible clipped destination pixels, if any.
    #[must_use]
    pub const fn visible_destination(self) -> Option<PaintRect> {
        self.visible_destination
    }

    /// Return optional source crop.
    #[must_use]
    pub const fn crop(self) -> Option<GraphicsFrameCrop> {
        self.crop
    }

    /// Return signed paint order.
    #[must_use]
    pub const fn z_index(self) -> i32 {
        self.z_index
    }

    /// Return canonical source order.
    #[must_use]
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return whether this intent currently has visible output.
    #[must_use]
    pub const fn is_visible(self) -> bool {
        self.visible_destination.is_some()
    }
}

/// Classification for graphics frame plan admission failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[non_exhaustive]
pub enum GraphicsFramePlanErrorKind {
    /// A plan value violates the renderer-neutral contract.
    InvalidInput,
    /// A plan exceeds an explicit bounded resource or collection limit.
    LimitExceeded,
    /// Checked geometry or byte arithmetic overflowed.
    ArithmeticOverflow,
    /// A resource or geometry identity is not current for this plan.
    StaleIdentity,
}

/// Error returned when a graphics frame plan cannot be admitted.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsFramePlanError {
    kind: GraphicsFramePlanErrorKind,
    message: String,
    budget: Option<GraphicsBudgetLimit>,
    budget_error: Option<GraphicsBudgetError>,
}

impl GraphicsFramePlanError {
    /// Create an invalid-input error.
    pub fn invalid(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::InvalidInput,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    /// Create a limit-exceeded error.
    pub fn limit(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::LimitExceeded,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(crate) fn arithmetic(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::ArithmeticOverflow,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    pub(crate) fn stale(message: impl Into<String>) -> Self {
        Self {
            kind: GraphicsFramePlanErrorKind::StaleIdentity,
            message: message.into(),
            budget: None,
            budget_error: None,
        }
    }

    /// Convert a graphics budget error into a plan error.
    #[must_use]
    pub fn budget(error: GraphicsBudgetError) -> Self {
        let kind = match error.kind() {
            crate::GraphicsBudgetErrorKind::InvalidLimit
            | crate::GraphicsBudgetErrorKind::InvalidDimensions => {
                GraphicsFramePlanErrorKind::InvalidInput
            }
            crate::GraphicsBudgetErrorKind::ArithmeticOverflow => {
                GraphicsFramePlanErrorKind::ArithmeticOverflow
            }
            crate::GraphicsBudgetErrorKind::DimensionLimitExceeded
            | crate::GraphicsBudgetErrorKind::PixelLimitExceeded
            | crate::GraphicsBudgetErrorKind::DecodedBytesLimitExceeded
            | crate::GraphicsBudgetErrorKind::EncodedBytesLimitExceeded
            | crate::GraphicsBudgetErrorKind::ResourceLimitExceeded
            | crate::GraphicsBudgetErrorKind::PlacementLimitExceeded
            | crate::GraphicsBudgetErrorKind::SurfaceLimitExceeded
            | crate::GraphicsBudgetErrorKind::InFlightUploadLimitExceeded
            | crate::GraphicsBudgetErrorKind::DamageRegionLimitExceeded => {
                GraphicsFramePlanErrorKind::LimitExceeded
            }
        };
        Self { kind, message: error.to_string(), budget: error.limit(), budget_error: Some(error) }
    }

    /// Convert a raster promotion error into a plan error.
    #[must_use]
    pub fn promotion(error: &crate::RasterPromotionError) -> Self {
        match error.kind() {
            crate::RasterPromotionErrorKind::LimitExceeded => Self::limit(error.message()),
            _ => Self::invalid(error.message()),
        }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> GraphicsFramePlanErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }

    /// Return the exact graphics budget that rejected the value, if any.
    #[must_use]
    pub const fn budget_limit(&self) -> Option<GraphicsBudgetLimit> {
        self.budget
    }

    /// Return the original structured budget failure, if this error came from
    /// graphics budget admission.
    #[must_use]
    pub const fn budget_error(&self) -> Option<GraphicsBudgetError> {
        self.budget_error
    }

    /// Return whether the failure is a limit that cell rendering can safely absorb.
    #[must_use]
    pub const fn is_cell_safe_limit(&self) -> bool {
        matches!(self.kind, GraphicsFramePlanErrorKind::LimitExceeded)
    }
}

impl fmt::Display for GraphicsFramePlanError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for GraphicsFramePlanError {}

impl From<GraphicsBudgetError> for GraphicsFramePlanError {
    fn from(error: GraphicsBudgetError) -> Self {
        Self::budget(error)
    }
}

impl From<PaintError> for GraphicsFramePlanError {
    fn from(error: PaintError) -> Self {
        match error.kind() {
            crate::PaintErrorKind::LimitExceeded => Self::limit(error.message()),
            crate::PaintErrorKind::ArithmeticOverflow => Self::arithmetic(error.message()),
            _ => Self::invalid(error.message()),
        }
    }
}

/// A rounded box the cell layer fills, in cells: its bounds and the blocks
/// its corner images cover.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CellInterior {
    /// Bounds of the rounded box in cells.
    pub bounds: PaintRect,
    /// Corner blocks covered by corner images.
    pub corners: Vec<PaintRect>,
}

/// Bounded renderer-neutral graphics work for one committed frame.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsFramePlan {
    pub(super) revision: u64,
    pub(super) budget: GraphicsBudget,
    pub(super) fallback: Option<GraphicsFramePlanError>,
    pub(super) geometry: Option<PixelGeometryIdentity>,
    pub(super) pixel_geometry: Option<PixelGeometry>,
    pub(super) paint: Option<std::sync::Arc<PaintIR>>,
    pub(super) promotion: Option<crate::RasterPromotionPlan>,
    pub(super) promotion_profile: Option<crate::RasterPromotionProfile>,
    pub(super) promotion_bytes: usize,
    pub(super) resources: Vec<GraphicsFrameResource>,
    pub(super) resource_bytes: usize,
    pub(super) surface_count: usize,
    pub(super) placements: Vec<GraphicsFramePlacement>,
    pub(super) opacity_raster_coverage: BTreeMap<u64, (usize, u64)>,
    /// Text anchors (by placement order) drawn into a visible raster placement.
    pub(super) text_raster_coverage: BTreeMap<u64, (usize, u64)>,
    /// Text anchors (by placement order) the pixels show nothing of: a clip cuts all their ink off.
    pub(super) unseen_text: BTreeSet<u64>,
    /// Retained placement orders owned by accepted raster surfaces.
    pub(super) raster_coverage: BTreeMap<u64, (usize, u64)>,
    /// Rounded boxes (by placement order) whose pixels are only their
    /// corners: the cell layer fills the rest.
    pub(super) cell_interiors: BTreeMap<u64, CellInterior>,
    pub(super) damage: Vec<PaintRect>,
    pub(super) damage_plan: Option<crate::CrossPlaneDamagePlan>,
    /// Source orders of the placements shown above the text of the cells.
    pub(super) above_text: BTreeSet<usize>,
    /// The caret, with the placement order of the text it stands in.
    pub(super) caret: Option<(PictureCaret, u64)>,
}

/// The caret of the focused field, where the text of that field is a picture.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PictureCaret {
    /// The placement with this source order draws it.
    Drawn(usize),
    /// It is out of sight: something covers it, or a clip cuts it off.
    Unseen,
}

/// A terminal's verdict on which planned placements it cannot show this frame.
///
/// A placement whose image is not resident (its upload is deferred by the
/// terminal's byte budget) draws nothing, so the cell layer must paint the
/// surface itself until the image lands.
pub trait GraphicsDeferral {
    /// Source orders of `plan` placements the terminal will not display.
    fn deferred_source_orders(&self, plan: &GraphicsFramePlan) -> BTreeSet<usize>;
}

/// The terminal shows every placement, so the cell layer sits wholly under it.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoGraphicsDeferral;

impl GraphicsDeferral for NoGraphicsDeferral {
    fn deferred_source_orders(&self, _plan: &GraphicsFramePlan) -> BTreeSet<usize> {
        BTreeSet::new()
    }
}

impl GraphicsFramePlan {
    /// Return the configured graphics budget.
    #[must_use]
    pub const fn budget(&self) -> GraphicsBudget {
        self.budget
    }

    /// Return the retained engine revision that produced this plan.
    #[must_use]
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Bind this plan to the revision that produced it.
    #[must_use]
    pub const fn with_revision(mut self, revision: u64) -> Self {
        self.revision = revision;
        self
    }

    /// Return the optional geometry identity bound to this plan.
    #[must_use]
    pub const fn geometry(&self) -> Option<&PixelGeometryIdentity> {
        self.geometry.as_ref()
    }

    /// Return the authoritative projected geometry retained by this frame.
    #[must_use]
    pub const fn pixel_geometry(&self) -> Option<&PixelGeometry> {
        self.pixel_geometry.as_ref()
    }

    /// Return the retained [`PaintIR`], if one was supplied.
    ///
    /// This is absent for cell-only frames.
    #[must_use]
    pub fn paint(&self) -> Option<&PaintIR> {
        self.paint.as_deref()
    }

    /// Return the deterministic promotion analysis retained with this plan.
    #[must_use]
    pub const fn promotion(&self) -> Option<&crate::RasterPromotionPlan> {
        self.promotion.as_ref()
    }

    /// Return aggregate bounded bytes reserved by promotion allocations.
    #[must_use]
    pub const fn promotion_bytes(&self) -> usize {
        self.promotion_bytes
    }

    /// Return admitted resources in stable source order.
    #[must_use]
    pub fn resources(&self) -> &[GraphicsFrameResource] {
        &self.resources
    }

    /// Return total RGBA bytes retained by this plan.
    #[must_use]
    pub const fn resource_bytes(&self) -> usize {
        self.resource_bytes
    }

    /// Return the number of raster surfaces retained by this plan.
    #[must_use]
    pub const fn surface_count(&self) -> usize {
        self.surface_count
    }

    /// Return placement intents in source order.
    #[must_use]
    pub fn placements(&self) -> &[GraphicsFramePlacement] {
        &self.placements
    }

    /// Whether the coverage entry for `order` belongs to a placement in
    /// `deferred`, whose image the terminal will not show this frame.
    fn covered_by(
        map: &BTreeMap<u64, (usize, u64)>,
        order: u64,
        deferred: &BTreeSet<usize>,
    ) -> bool {
        map.get(&order).is_some_and(|(source_order, _)| deferred.contains(source_order))
    }

    /// Return whether the raster at `order` is covered, ignoring the deferred placements.
    #[must_use]
    pub fn raster_coverage_deferred(&self, order: u64, deferred: &BTreeSet<usize>) -> bool {
        Self::covered_by(&self.raster_coverage, order, deferred)
    }

    /// Return whether the text raster at `order` is covered, ignoring the deferred placements.
    #[must_use]
    pub fn text_raster_coverage_deferred(&self, order: u64, deferred: &BTreeSet<usize>) -> bool {
        Self::covered_by(&self.text_raster_coverage, order, deferred)
    }

    /// Return whether the opacity raster at `order` is covered, ignoring the deferred placements.
    #[must_use]
    pub fn opacity_raster_coverage_deferred(&self, order: u64, deferred: &BTreeSet<usize>) -> bool {
        Self::covered_by(&self.opacity_raster_coverage, order, deferred)
    }

    /// Record that an opacity raster was placed from the given placement.
    pub fn record_opacity_raster_coverage(
        &mut self,
        opacity_order: u64,
        placement_source_order: usize,
    ) {
        self.opacity_raster_coverage.insert(opacity_order, (placement_source_order, self.revision));
    }

    /// Record that a text raster was placed from the given placement.
    pub fn record_text_raster_coverage(&mut self, text_order: u64, placement_source_order: usize) {
        self.text_raster_coverage.insert(text_order, (placement_source_order, self.revision));
    }

    /// Whether the text anchor with this placement order is drawn into a raster
    /// placement of this revision, so cells must not draw it. A transform may have moved
    /// that placement out of the window: cells would show the text where layout put it.
    #[must_use]
    pub fn has_text_raster_coverage(&self, text_order: u64) -> bool {
        self.text_raster_coverage.get(&text_order).is_some_and(|(source_order, revision)| {
            *revision == self.revision
                && self.placements.iter().any(|placement| placement.source_order() == *source_order)
        })
    }

    /// Record the texts whose ink a clip cuts off whole, by placement order.
    pub fn record_unseen_text(&mut self, text_orders: BTreeSet<u64>) {
        self.unseen_text = text_orders;
    }

    /// Whether cells must leave out the text with this placement order: a raster placement the
    /// terminal shows draws it, or a clip leaves nothing of what one would draw.
    #[must_use]
    pub fn hides_cell_text(&self, text_order: u64, deferred: &BTreeSet<usize>) -> bool {
        if self.has_text_raster_coverage(text_order) {
            !self.text_raster_coverage_deferred(text_order, deferred)
        } else {
            self.unseen_text.contains(&text_order)
        }
    }

    /// Return whether an opacity raster at `opacity_order` is recorded for this revision.
    #[must_use]
    pub fn has_opacity_raster_coverage(&self, opacity_order: u64) -> bool {
        self.opacity_raster_coverage.get(&opacity_order).is_some_and(|(source_order, revision)| {
            *revision == self.revision
                && self.placements.iter().any(|placement| placement.source_order() == *source_order)
        })
    }

    /// Record that a raster was placed from the given source order.
    pub fn record_raster_coverage(&mut self, order: u64, source_order: usize) {
        self.raster_coverage.insert(order, (source_order, self.revision));
    }

    /// Record the cell interior filled for the rounded box at `order`.
    pub fn record_cell_interior(&mut self, order: u64, interior: CellInterior) {
        self.cell_interiors.insert(order, interior);
    }

    /// Return the recorded cell interiors by paint order.
    #[must_use]
    pub const fn cell_interiors(&self) -> &BTreeMap<u64, CellInterior> {
        &self.cell_interiors
    }

    /// Return whether a raster at `order` is recorded for this revision.
    #[must_use]
    pub fn has_raster_coverage(&self, order: u64) -> bool {
        self.raster_coverage.get(&order).is_some_and(|(source_order, revision)| {
            *revision == self.revision
                && self.placements.iter().any(|placement| placement.source_order() == *source_order)
        })
    }

    /// Whether the placement at `source_order` draws text and nothing else.
    #[must_use]
    pub fn draws_only_text(&self, source_order: usize) -> bool {
        let owned = |map: &BTreeMap<u64, (usize, u64)>, order: &u64| {
            map.get(order).is_some_and(|(owner, _)| *owner == source_order)
        };
        self.text_raster_coverage.keys().any(|order| owned(&self.text_raster_coverage, order))
            && !self.opacity_raster_coverage.values().any(|(owner, _)| *owner == source_order)
            && self
                .raster_coverage
                .keys()
                .filter(|order| owned(&self.raster_coverage, order))
                .all(|order| owned(&self.text_raster_coverage, order))
    }

    /// Record who draws the caret of the focused field, whose text has the placement order `text`.
    pub fn record_caret(&mut self, caret: PictureCaret, text: u64) {
        self.caret = Some((caret, text));
    }

    /// Leave the caret to the terminal's cursor where the text it stands in is `deferred`, and so in
    /// cells: the letters are not where its picture is. Returns its placement, which then has no
    /// visible destination.
    pub fn release_caret(&mut self, deferred: &BTreeSet<usize>) -> Option<usize> {
        let (caret, text) = self.caret?;
        let PictureCaret::Drawn(picture) = caret else { return None };
        if !self.text_raster_coverage_deferred(text, deferred) {
            return None;
        }
        self.caret = None;
        let mut placements = self.placements.iter_mut();
        let placement = placements.find(|placement| placement.source_order() == picture)?;
        *placement = placement.with_visible_destination(None);
        Some(picture)
    }

    /// The caret of the focused field; `None` when the terminal's cursor is the caret.
    #[must_use]
    pub fn caret(&self) -> Option<PictureCaret> {
        self.caret.map(|(caret, _)| caret)
    }

    /// Show the placements at `source_orders` above the text of the cells, not below it.
    pub fn show_above_text(&mut self, source_orders: BTreeSet<usize>) {
        self.above_text = source_orders;
    }

    /// Whether the placement at `source_order` is shown above the text of the cells.
    #[must_use]
    pub fn is_above_text(&self, source_order: usize) -> bool {
        self.above_text.contains(&source_order)
    }

    /// Return bounded pixel damage regions.
    #[must_use]
    pub fn damage(&self) -> &[PaintRect] {
        &self.damage
    }

    /// Return the localized cross-plane damage explanation, if one was kept.
    #[must_use]
    pub const fn damage_plan(&self) -> Option<&crate::CrossPlaneDamagePlan> {
        self.damage_plan.as_ref()
    }

    /// Return whether a placement source order has a planner fallback.
    ///
    /// A fallback keeps the exact native cell/raster path and therefore must
    /// not leave a stale terminal placement visible for that source order.
    #[must_use]
    pub fn has_promotion_fallback(&self, source_order: usize) -> bool {
        self.promotion.as_ref().is_some_and(|plan| {
            plan.fallbacks().iter().any(|fallback| fallback.source_order() == source_order)
        })
    }

    /// Return whether a placement may be emitted by a graphics adapter.
    ///
    /// Plans without paint analysis retain the image-only behavior. Once
    /// analysis exists, blocked native-text candidates suppress their
    /// graphical placement so the exact cell fallback owns that output.
    #[must_use]
    pub fn admits_placement_source_order(&self, source_order: usize) -> bool {
        !self.has_promotion_fallback(source_order)
    }

    /// Return whether no graphical output is required.
    #[must_use]
    pub fn is_noop(&self) -> bool {
        self.damage.is_empty() && self.placements.iter().all(|placement| !placement.is_visible())
    }

    /// Return whether no frame plan data was admitted.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.paint.is_none()
            && self.resources.is_empty()
            && self.placements.is_empty()
            && self.damage.is_empty()
    }
}

impl Default for GraphicsFramePlan {
    fn default() -> Self {
        Self::empty()
    }
}
