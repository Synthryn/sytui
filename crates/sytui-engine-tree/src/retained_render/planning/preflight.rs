use super::{
    DirectRasterGroup, FramePipelineError, GraphicsBudget, PaintNode, PaintOrder, TextRaster,
    align_to_cells, context_clip_until, graphics_node_bounds, promotion_context_admitted,
};

#[expect(
    clippy::too_many_lines,
    reason = "One preflight pass accounts all retained raster surfaces before allocation."
)]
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
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
            crate::GraphicsBudgetError::ArithmeticOverflow {
                operation: crate::GraphicsBudgetArithmetic::Count,
            },
        ))
    })?;
    budget.check_resources(count).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    budget.check_placements(count).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    let mut pixels = 0_usize;
    let mut bytes = 0_usize;
    let mut work = 0_usize;
    let mut scratch_surfaces = 0_usize;
    // Budget the cell-padded surfaces that are actually allocated.
    for context in promoted {
        let bounds = align_to_cells(context.bounds(), cell)?;
        let context_pixels =
            budget.check_dimensions(bounds.width, bounds.height).map_err(|error| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
            })?;
        pixels =
            checked_graphics_add(pixels, context_pixels, crate::GraphicsBudgetArithmetic::Pixels)?;
        bytes = checked_graphics_add(
            bytes,
            context_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                    },
                ))
            })?,
            crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
        )?;
        let context_work = surface_work(
            context_pixels,
            order
                .entries()
                .iter()
                .filter(|entry| context.source_orders().contains(&entry.source_order))
                .map(|entry| entry.node),
        )?;
        work = checked_graphics_add(work, context_work, crate::GraphicsBudgetArithmetic::Count)?;
    }
    for group in direct_groups {
        let bounds = align_to_cells(group.bounds, cell)?;
        let entry_pixels =
            budget.check_dimensions(bounds.width, bounds.height).map_err(|error| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
            })?;
        pixels =
            checked_graphics_add(pixels, entry_pixels, crate::GraphicsBudgetArithmetic::Pixels)?;
        bytes = checked_graphics_add(
            bytes,
            entry_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                    crate::GraphicsBudgetError::ArithmeticOverflow {
                        operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                    },
                ))
            })?,
            crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
        )?;
        let group_work = surface_work(entry_pixels, group.entries.iter().map(|entry| entry.node))?;
        work = checked_graphics_add(work, group_work, crate::GraphicsBudgetArithmetic::Count)?;
        for entry in &group.entries {
            if context_clip_until(order, entry.context, Some(group.context))?.is_none() {
                continue;
            }
            let Some(bounds) = graphics_node_bounds(entry.node)? else { continue };
            let scratch_pixels =
                budget.check_dimensions(bounds.width, bounds.height).map_err(|error| {
                    FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
                })?;
            scratch_surfaces =
                checked_graphics_add(scratch_surfaces, 1, crate::GraphicsBudgetArithmetic::Count)?;
            pixels = checked_graphics_add(
                pixels,
                scratch_pixels,
                crate::GraphicsBudgetArithmetic::Pixels,
            )?;
            bytes = checked_graphics_add(
                bytes,
                scratch_pixels.checked_mul(crate::RGBA_BYTES_PER_PIXEL).ok_or_else(|| {
                    FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(
                        crate::GraphicsBudgetError::ArithmeticOverflow {
                            operation: crate::GraphicsBudgetArithmetic::DecodedBytes,
                        },
                    ))
                })?,
                crate::GraphicsBudgetArithmetic::AggregateDecodedBytes,
            )?;
            work =
                checked_graphics_add(work, scratch_pixels, crate::GraphicsBudgetArithmetic::Count)?;
        }
    }
    let total_surfaces =
        checked_graphics_add(count, scratch_surfaces, crate::GraphicsBudgetArithmetic::Count)?;
    budget.check_surfaces(total_surfaces).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    budget.check_decoded_bytes(bytes).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    budget.check_pixels(pixels).map_err(|error| {
        FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
    })?;
    if pixels > crate::MAX_RASTER_PROMOTION_PIXELS {
        return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
            "retained raster pixel count exceeds the promotion bound",
        )));
    }
    if bytes > crate::MAX_RASTER_PROMOTION_BYTES {
        return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
            "retained raster byte count exceeds the promotion bound",
        )));
    }
    if work > crate::MAX_RASTER_PROMOTION_WORK {
        return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
            "retained raster work exceeds the promotion bound",
        )));
    }
    Ok(())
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
