use super::helpers::{paint_node_kind_code, renderer_outcome_code, union_region_bounds};
use super::{
    CrossPlaneDamage, MAX_STYLE_INSPECTION_REGIONS, PaintNodeKind, PaintRect, RendererBackendKind,
    RendererFallbackReason, RendererNodeOutcome,
};

/// One bounded damage category projection.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DamageInspection {
    pub(in crate::inspection) changed: bool,
    pub(in crate::inspection) noop: bool,
    pub(in crate::inspection) clears_stale_pixels: bool,
    pub(in crate::inspection) previous: Option<PaintRect>,
    pub(in crate::inspection) current: Option<PaintRect>,
    pub(in crate::inspection) bounds: Option<PaintRect>,
    pub(in crate::inspection) regions: Vec<PaintRect>,
}

impl DamageInspection {
    pub(in crate::inspection) fn from_damage(damage: CrossPlaneDamage) -> Self {
        Self {
            changed: !damage.is_noop(),
            noop: damage.is_noop(),
            clears_stale_pixels: damage.clears_stale_pixels(),
            previous: damage.previous(),
            current: damage.current(),
            bounds: damage.bounds(),
            regions: damage.regions().iter().copied().take(MAX_STYLE_INSPECTION_REGIONS).collect(),
        }
    }

    pub(in crate::inspection) fn from_regions(regions: &[PaintRect]) -> Self {
        Self {
            changed: !regions.is_empty(),
            noop: regions.is_empty(),
            clears_stale_pixels: false,
            previous: None,
            current: None,
            bounds: union_region_bounds(regions),
            regions: regions.iter().copied().take(MAX_STYLE_INSPECTION_REGIONS).collect(),
        }
    }

    /// Return whether this category changed.
    pub const fn changed(&self) -> bool {
        self.changed
    }

    /// Return whether this category is a no-op.
    pub const fn is_noop(&self) -> bool {
        self.noop
    }

    /// Return whether stale old pixels must be cleared.
    pub const fn clears_stale_pixels(&self) -> bool {
        self.clears_stale_pixels
    }

    /// Return previous visible bounds.
    pub const fn previous(&self) -> Option<PaintRect> {
        self.previous
    }

    /// Return current visible bounds.
    pub const fn current(&self) -> Option<PaintRect> {
        self.current
    }

    /// Return the conservative repaint bounds.
    pub const fn bounds(&self) -> Option<PaintRect> {
        self.bounds
    }

    /// Return bounded old/new regions.
    pub fn regions(&self) -> &[PaintRect] {
        &self.regions
    }
}

/// Graphics-frame damage, promotion, and resource-count projection.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The snapshot mirrors independent immutable damage predicates."
)]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GraphicsInspectionSnapshot {
    pub(in crate::inspection) revision: u64,
    pub(in crate::inspection) geometry_bound: bool,
    pub(in crate::inspection) cell: DamageInspection,
    pub(in crate::inspection) raster: DamageInspection,
    pub(in crate::inspection) effect_outset: DamageInspection,
    pub(in crate::inspection) placement: DamageInspection,
    pub(in crate::inspection) cleanup: DamageInspection,
    pub(in crate::inspection) all: DamageInspection,
    pub(in crate::inspection) resources_changed: bool,
    pub(in crate::inspection) full_viewport: bool,
    pub(in crate::inspection) viewport: Option<PaintRect>,
    pub(in crate::inspection) resource_count: usize,
    pub(in crate::inspection) surface_count: usize,
    pub(in crate::inspection) placement_count: usize,
    pub(in crate::inspection) damage_region_count: usize,
    pub(in crate::inspection) promotion_count: usize,
    pub(in crate::inspection) promotion_fallback_count: usize,
    pub(in crate::inspection) truncated: bool,
}

impl GraphicsInspectionSnapshot {
    /// Return the engine revision that produced this graphics plan.
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return whether the plan has a geometry witness.
    pub const fn geometry_bound(&self) -> bool {
        self.geometry_bound
    }

    /// Return aggregate damage.
    pub const fn all(&self) -> &DamageInspection {
        &self.all
    }

    /// Return cell damage.
    pub const fn cell(&self) -> &DamageInspection {
        &self.cell
    }

    /// Return raster damage.
    pub const fn raster(&self) -> &DamageInspection {
        &self.raster
    }

    /// Return effect-outset damage.
    pub const fn effect_outset(&self) -> &DamageInspection {
        &self.effect_outset
    }

    /// Return placement damage.
    pub const fn placement(&self) -> &DamageInspection {
        &self.placement
    }

    /// Return cleanup damage.
    pub const fn cleanup(&self) -> &DamageInspection {
        &self.cleanup
    }

    /// Return whether immutable resource contents changed.
    pub const fn resources_changed(&self) -> bool {
        self.resources_changed
    }

    /// Return whether an explicit full viewport invalidation was requested.
    pub const fn is_full_viewport(&self) -> bool {
        self.full_viewport
    }

    /// Return the explicit invalidated viewport, when present.
    pub const fn viewport(&self) -> Option<PaintRect> {
        self.viewport
    }

    /// Return retained raster resource count; payload bytes are omitted.
    pub const fn resource_count(&self) -> usize {
        self.resource_count
    }

    /// Return retained surface count.
    pub const fn surface_count(&self) -> usize {
        self.surface_count
    }

    /// Return placement count.
    pub const fn placement_count(&self) -> usize {
        self.placement_count
    }

    /// Return aggregate damage-region count.
    pub const fn damage_region_count(&self) -> usize {
        self.damage_region_count
    }

    /// Return selected promotion-context count.
    pub const fn promotion_count(&self) -> usize {
        self.promotion_count
    }

    /// Return blocked promotion-candidate count.
    pub const fn promotion_fallback_count(&self) -> usize {
        self.promotion_fallback_count
    }

    /// Return whether any damage or collection was bounded.
    pub const fn truncated(&self) -> bool {
        self.truncated
    }
}

/// One backend node result with stable outcome codes and no payload.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererNodeInspection {
    pub(in crate::inspection) source_order: usize,
    pub(in crate::inspection) kind: PaintNodeKind,
    pub(in crate::inspection) outcome: RendererNodeOutcome,
}

impl RendererNodeInspection {
    /// Return canonical source order.
    pub const fn source_order(self) -> usize {
        self.source_order
    }

    /// Return source node kind.
    pub const fn kind(self) -> PaintNodeKind {
        self.kind
    }

    /// Return the stable node-kind code.
    pub const fn kind_code(self) -> &'static str {
        paint_node_kind_code(self.kind)
    }

    /// Return selected lowering outcome.
    pub const fn outcome(self) -> RendererNodeOutcome {
        self.outcome
    }

    /// Return the stable lowering-outcome code.
    pub const fn outcome_code(self) -> &'static str {
        renderer_outcome_code(self.outcome)
    }

    /// Return the stable outcome reason code, when one was recorded.
    pub const fn outcome_reason_code(self) -> Option<&'static str> {
        match self.outcome {
            RendererNodeOutcome::Fallback { reason, .. } => Some(reason.as_str()),
            RendererNodeOutcome::Unsupported { reason } => Some(reason.as_str()),
            RendererNodeOutcome::Cell | RendererNodeOutcome::Graphics => None,
        }
    }
}

/// One backend fallback record with stable scalar metadata.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct RendererFallbackInspection {
    pub(in crate::inspection) source_order: Option<usize>,
    pub(in crate::inspection) node_kind: Option<PaintNodeKind>,
    pub(in crate::inspection) from: RendererBackendKind,
    pub(in crate::inspection) target: RendererBackendKind,
    pub(in crate::inspection) reason: RendererFallbackReason,
}

impl RendererFallbackInspection {
    /// Return affected source order, if node-local.
    pub const fn source_order(self) -> Option<usize> {
        self.source_order
    }

    /// Return affected node kind, if node-local.
    pub const fn node_kind(self) -> Option<PaintNodeKind> {
        self.node_kind
    }

    /// Return requested backend.
    pub const fn from(self) -> RendererBackendKind {
        self.from
    }

    /// Return selected backend.
    pub const fn target(self) -> RendererBackendKind {
        self.target
    }

    /// Return stable fallback reason.
    pub const fn reason(self) -> RendererFallbackReason {
        self.reason
    }
}

/// Backend lowering projection for one renderer-neutral plan.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RendererInspectionSnapshot {
    pub(in crate::inspection) revision: u64,
    pub(in crate::inspection) requested: RendererBackendKind,
    pub(in crate::inspection) selected: RendererBackendKind,
    pub(in crate::inspection) fallback: bool,
    pub(in crate::inspection) graphics_cleanup: bool,
    pub(in crate::inspection) nodes: Vec<RendererNodeInspection>,
    pub(in crate::inspection) fallbacks: Vec<RendererFallbackInspection>,
    pub(in crate::inspection) cell_nodes: usize,
    pub(in crate::inspection) resource_requests: usize,
    pub(in crate::inspection) graphics_resource_requests: usize,
    pub(in crate::inspection) placement_commands: usize,
    pub(in crate::inspection) truncated: bool,
}

impl RendererInspectionSnapshot {
    /// Return graphics-plan revision.
    pub const fn revision(&self) -> u64 {
        self.revision
    }

    /// Return originally requested backend.
    pub const fn requested_backend(&self) -> RendererBackendKind {
        self.requested
    }

    /// Return backend selected after capability/fallback decisions.
    pub const fn selected_backend(&self) -> RendererBackendKind {
        self.selected
    }

    /// Return whether backend selection was reduced.
    pub const fn is_fallback(&self) -> bool {
        self.fallback
    }

    /// Return whether stale graphics state must be cleaned up.
    pub const fn requires_graphics_cleanup(&self) -> bool {
        self.graphics_cleanup
    }

    /// Return per-node lowering outcomes.
    pub fn nodes(&self) -> &[RendererNodeInspection] {
        &self.nodes
    }

    /// Return explicit fallback records.
    pub fn fallbacks(&self) -> &[RendererFallbackInspection] {
        &self.fallbacks
    }

    /// Return cell-artifact node count.
    pub const fn cell_nodes(&self) -> usize {
        self.cell_nodes
    }

    /// Return immutable resource-request count.
    pub const fn resource_requests(&self) -> usize {
        self.resource_requests
    }

    /// Return graphics resource-request count.
    pub const fn graphics_resource_requests(&self) -> usize {
        self.graphics_resource_requests
    }

    /// Return placement-command count.
    pub const fn placement_commands(&self) -> usize {
        self.placement_commands
    }

    /// Return whether a backend collection was bounded.
    pub const fn truncated(&self) -> bool {
        self.truncated
    }
}
