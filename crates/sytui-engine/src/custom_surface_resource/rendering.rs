use super::{
    model::{CustomCellSurface, CustomRasterSurface, CustomSurfaceResourceError},
    validation::paint_contains_node,
};
use crate::{
    CustomPaintCapability, GraphicsEvictionError, GraphicsEvictionManager, GraphicsEvictionResult,
    GraphicsFramePlan, PaintNode, RendererBackendKind, RendererCapabilities,
};

impl CustomCellSurface {
    /// Materialize the universal cell `PaintIR` node.
    #[must_use]
    pub fn paint_node(&self) -> PaintNode {
        PaintNode::cell_surface(self.resource, self.bounds).with_stacking(self.node.stacking())
    }
}

impl CustomRasterSurface {
    /// Append this resource and placement to its scoped graphics plan.
    ///
    /// # Errors
    ///
    /// Returns an error when the plan rejects the resource, placement, or
    /// damage. The original plan remains unchanged.
    pub(super) fn append_to_plan(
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
        let visible = self.placement.visible_destination().is_some();
        let damage_plan = crate::CrossPlaneDamagePlan::custom_surface_with_placement(
            self.previous_damage,
            visible.then_some(self.damage),
            self.previous_bounds,
            visible.then_some(self.bounds),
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
            self.placement.visible_destination().map(|_| self.damage),
            None,
            self.placement.visible_destination().map(|_| self.bounds),
            None,
            false,
        )
    }
}
