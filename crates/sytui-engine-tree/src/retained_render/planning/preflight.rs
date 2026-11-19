use super::{
    DirectRasterGroup, FramePipelineError, GraphicsBudget, PaintNode, PaintOrder, TextRaster,
    align_to_cells, context_clip_until, graphics_node_bounds, promotion_context_admitted,
};

fn budget_error(error: crate::GraphicsBudgetError) -> FramePipelineError {
    FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
}

/// Running totals of every surface the retained raster work will allocate.
#[derive(Default)]
struct RasterTotals {
    pixels: usize,
    bytes: usize,
    work: usize,
    scratch_surfaces: usize,
}

impl RasterTotals {
    /// Charges one `width` by `height` surface and returns its pixel count.
    fn charge_surface(
        &mut self,
        budget: GraphicsBudget,
        width: u32,
        height: u32,
    ) -> Result<usize, FramePipelineError> {
        let surface_pixels = budget.check_dimensions(width, height).map_err(budget_error)?;
        self.pixels = checked_graphics_add(
            self.pixels,
            surface_pixels,
            crate::GraphicsBudgetArithmetic::Pixels,
        )?;
        self.bytes = checked_graphics_add(
            self.bytes,
            surface_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                budget_error(crate::GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                })
            })?,
            crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
        )?;
        Ok(surface_pixels)
    }

    fn add_work(&mut self, work: usize) -> Result<(), FramePipelineError> {
        self.work = checked_graphics_add(self.work, work, crate::GraphicsBudgetArithmetic::Count)?;
        Ok(())
    }

    /// One scratch surface per clipped direct-group entry.
    fn charge_scratch(
        &mut self,
        budget: GraphicsBudget,
        width: u32,
        height: u32,
    ) -> Result<(), FramePipelineError> {
        let scratch_pixels = budget.check_dimensions(width, height).map_err(budget_error)?;
        self.scratch_surfaces =
            checked_graphics_add(self.scratch_surfaces, 1, crate::GraphicsBudgetArithmetic::Count)?;
        self.pixels = checked_graphics_add(
            self.pixels,
            scratch_pixels,
            crate::GraphicsBudgetArithmetic::Pixels,
        )?;
        self.bytes = checked_graphics_add(
            self.bytes,
            scratch_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                budget_error(crate::GraphicsBudgetError::ArithmeticOverflow {
                    operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                })
            })?,
            crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
        )?;
        self.add_work(scratch_pixels)
    }

    fn check_totals(&self, budget: GraphicsBudget, count: usize) -> Result<(), FramePipelineError> {
        let total_surfaces = checked_graphics_add(
            count,
            self.scratch_surfaces,
            crate::GraphicsBudgetArithmetic::Count,
        )?;
        budget.check_surfaces(total_surfaces).map_err(budget_error)?;
        budget.check_decoded_bytes(self.bytes).map_err(budget_error)?;
        budget.check_pixels(self.pixels).map_err(budget_error)?;
        if self.pixels > crate::MAX_RASTER_PROMOTION_PIXELS {
            return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
                "retained raster pixel count exceeds the promotion bound",
            )));
        }
        if self.bytes > crate::MAX_RASTER_PROMOTION_BYTES {
            return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
                "retained raster byte count exceeds the promotion bound",
            )));
        }
        if self.work > crate::MAX_RASTER_PROMOTION_WORK {
            return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
                "retained raster work exceeds the promotion bound",
            )));
        }
        Ok(())
    }
}

pub(super) fn preflight_raster_work(
    promotion: &crate::RasterPromotionPlan,
    order: &PaintOrder<'_>,
    direct_groups: &[DirectRasterGroup<'_>],
    budget: GraphicsBudget,
    cell: crate::PixelDimensions,
    text: &TextRaster<'_>,
) -> Result<(), FramePipelineError> {
    let promoted = promotion
        .promotions()
        .iter()
        .filter(|context| promotion_context_admitted(context, promotion, order, text))
        .collect::<Vec<_>>();
    let count = promoted.len().checked_add(direct_groups.len()).ok_or_else(|| {
        budget_error(crate::GraphicsBudgetError::ArithmeticOverflow {
            operation: crate::GraphicsBudgetArithmetic::Count,
        })
    })?;
    budget.check_resources(count).map_err(budget_error)?;
    budget.check_placements(count).map_err(budget_error)?;
    let mut totals = RasterTotals::default();
    // Budget the cell-padded surfaces that are actually allocated.
    for context in promoted {
        let bounds = align_to_cells(context.bounds(), cell)?;
        let context_pixels = totals.charge_surface(budget, bounds.width, bounds.height)?;
        let context_work = surface_work(
            context_pixels,
            order
                .entries()
                .iter()
                .filter(|entry| context.source_orders().contains(&entry.source_order))
                .map(|entry| entry.node),
        )?;
        totals.add_work(context_work)?;
    }
    for group in direct_groups {
        let bounds = align_to_cells(group.bounds, cell)?;
        let entry_pixels = totals.charge_surface(budget, bounds.width, bounds.height)?;
        let group_work = surface_work(entry_pixels, group.entries.iter().map(|entry| entry.node))?;
        totals.add_work(group_work)?;
        for entry in &group.entries {
            if context_clip_until(order, entry.context, Some(group.context))?.is_none() {
                continue;
            }
            let Some(bounds) = graphics_node_bounds(entry.node)? else { continue };
            totals.charge_scratch(budget, bounds.width, bounds.height)?;
        }
    }
    totals.check_totals(budget, count)
}

/// Work to raster one surface: clearing it once plus each node's own area.
/// Nodes rasterize within their own bounds, so a surface spanning the screen
/// must not cost its full area per node.
pub(super) fn surface_work<'a>(
    surface_pixels: usize,
    nodes: impl Iterator<Item = &'a PaintNode>,
) -> Result<usize, FramePipelineError> {
    let mut work = surface_pixels;
    for node in nodes {
        let Some(own) = graphics_node_bounds(node)? else { continue };
        let own_pixels =
            (own.width as usize).checked_mul(own.height as usize).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::Count,
                    },
                ))
            })?;
        work = checked_graphics_add(work, own_pixels, crate::GraphicsBudgetArithmetic::Count)?;
    }
    Ok(work)
}

pub(super) fn checked_graphics_add(
    left: usize,
    right: usize,
    operation: crate::GraphicsBudgetArithmetic,
) -> Result<usize, FramePipelineError> {
    left.checked_add(right).ok_or_else(|| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
            crate::GraphicsBudgetError::ArithmeticOverflow { operation },
        ))
    })
}
