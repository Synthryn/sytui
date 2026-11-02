use std::num::NonZeroU64;

use super::{
    authorization::KittyRasterAuthorization,
    lifecycle::{CustomSurfaceUpdateRate, UpdateTracker},
    model::{
        CustomCellSurface, CustomCellSurfaceInput, CustomRasterSurface, CustomRasterSurfaceInput,
        CustomSurfaceInstanceId, CustomSurfaceLedger, CustomSurfaceResourceError,
        PreviousRasterState,
    },
    validation::{ensure_same_owner, scoped_geometry, validate_raster_input},
};
use crate::{
    CustomPaintCapability, CustomPaintCellFallback, CustomPaintNode, GraphicsFramePlan,
    NativeTextSource, PaintRect, PaintResourceRef,
};

impl CustomSurfaceLedger {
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
        authorization: Option<&KittyRasterAuthorization>,
    ) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
        self.admit_raster_surface_with_previous(node, input, plan, authorization, None)
    }

    fn admit_raster_surface_with_previous(
        &mut self,
        node: &CustomPaintNode,
        input: CustomRasterSurfaceInput,
        plan: &mut GraphicsFramePlan,
        authorization: Option<&KittyRasterAuthorization>,
        previous: Option<PreviousRasterState>,
    ) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
        scoped_geometry(plan, authorization, node, input.source_order)?;
        validate_raster_input(node, &input, plan.budget())?;
        let mut candidate = self.clone_for_candidate();
        let (tracker, instance) =
            candidate.reserve(node, input.resource, input.update_rate, input.frame)?;
        let Some(authorization) = authorization else {
            candidate.teardown(node, input.resource, instance)?;
            *self = candidate;
            return Ok(fallback_admission(node, input.semantic));
        };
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
        let device_visible_bounds = node
            .visible_bounds()
            .map(|visible| {
                pixel_geometry
                    .project_paint_rect(visible)
                    .map_err(|error| CustomSurfaceResourceError::invalid(error.to_string()))
            })
            .transpose()?;
        let mut surface = CustomRasterSurface::new(
            node,
            input,
            plan.budget(),
            authorization.clone(),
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
        surface.append_to_plan(plan, authorization)?;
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
        authorization: Option<&KittyRasterAuthorization>,
    ) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
        ensure_same_owner(&current.node, node)?;
        self.ensure_current(&current.node, current.resource(), current.instance)?;
        let previous = current
            .placement
            .visible_destination()
            .map(|_| PreviousRasterState { damage: current.damage, bounds: current.bounds });
        self.admit_raster_surface_with_previous(node, input, plan, authorization, previous)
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
        let old_damage = current.node.visible_bounds().map(|_| current.damage);
        let mut replacement = self.admit_cell_surface(node, input)?;
        replacement.previous_damage = old_damage;
        Ok(replacement)
    }
}

impl CustomRasterSurface {
    fn fallback_admission(&self) -> CustomSurfaceAdmission {
        fallback_admission(&self.node, self.semantic.clone())
    }

    /// Return the cell or semantic result that remains safe when raster output
    /// cannot be used.
    #[must_use]
    pub fn fallback(&self) -> CustomSurfaceAdmission {
        self.fallback_admission()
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
    authorization: Option<&KittyRasterAuthorization>,
) -> Result<CustomSurfaceAdmission, CustomSurfaceResourceError> {
    ledger.admit_raster_surface(node, input, plan, authorization)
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
