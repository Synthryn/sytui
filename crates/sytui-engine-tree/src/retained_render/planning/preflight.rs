//! Admission of a frame's raster surfaces against the aggregate graphics budget: surfaces that
//! do not fit are shed to the cell layer one at a time, largest first.

use std::collections::{BTreeMap, BTreeSet};

use super::super::model::intersect_rect;
use super::super::raster_key::RasterKey;
use super::super::rasterize::{Candidate, Source};
use super::{
    FramePipelineError, GraphicsBudget, PaintNode, PaintOrder, PaintRect, context_clip_until,
    graphics_node_bounds,
};

fn budget_error(error: crate::GraphicsBudgetError) -> FramePipelineError {
    FramePipelineError::Graphics(crate::GraphicsFramePlanError::budget(error))
}

/// Running totals of every surface the retained raster work will allocate.
#[derive(Clone, Default)]
struct RasterTotals {
    pixels: usize,
    bytes: usize,
    work: usize,
    scratch_surfaces: usize,
}

impl RasterTotals {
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

    fn add(&mut self, other: &Self) {
        self.pixels = self.pixels.saturating_add(other.pixels);
        self.bytes = self.bytes.saturating_add(other.bytes);
        self.work = self.work.saturating_add(other.work);
        self.scratch_surfaces = self.scratch_surfaces.saturating_add(other.scratch_surfaces);
    }

    fn sub(&mut self, other: &Self) {
        self.pixels = self.pixels.saturating_sub(other.pixels);
        self.bytes = self.bytes.saturating_sub(other.bytes);
        self.work = self.work.saturating_sub(other.work);
        self.scratch_surfaces = self.scratch_surfaces.saturating_sub(other.scratch_surfaces);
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

    /// Checks the totals of `placements` placements of `surfaces` distinct surfaces, beside the
    /// `reserved` bytes the frame's promotion analysis already holds against the same bound.
    fn check_totals(
        &self,
        budget: GraphicsBudget,
        (placements, surfaces): (usize, usize),
        reserved: usize,
    ) -> Result<(), FramePipelineError> {
        budget.check_resources(surfaces).map_err(budget_error)?;
        budget.check_placements(placements).map_err(budget_error)?;
        let total_surfaces = checked_graphics_add(
            surfaces,
            self.scratch_surfaces,
            crate::GraphicsBudgetArithmetic::Count,
        )?;
        budget.check_surfaces(total_surfaces).map_err(budget_error)?;
        budget.check_decoded_bytes(self.bytes.saturating_add(reserved)).map_err(budget_error)?;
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

/// The surfaces a frame's raster work can keep within the graphics budget.
///
/// A surface is addressed by its content, so candidates that share a key share one raster and
/// one resource and are charged once. A frame whose surfaces together exceed the aggregate
/// bounds sheds the largest of them to the cell layer, which paints them without an image,
/// until the rest fit: the frame stays on the pixel route and only the surfaces that do not fit
/// degrade. A corner surface of a rounded box is never shed, because the surfaces around it
/// hold a hole it fills. A frame where nothing fits keeps no image at all, so it is one limit
/// error and the whole frame goes to cells.
pub(super) fn fit_raster_candidates<'p, 'o>(
    candidates: Vec<Candidate<'p, 'o>>,
    order: &PaintOrder<'_>,
    budget: (GraphicsBudget, usize),
) -> Result<Vec<Candidate<'p, 'o>>, FramePipelineError> {
    let had_candidates = !candidates.is_empty();
    let kept = shed_to_fit(candidates, order, budget)?;
    if had_candidates && kept.is_empty() {
        return Err(FramePipelineError::Graphics(crate::GraphicsFramePlanError::limit(
            "no raster surface fits the graphics budget",
        )));
    }
    Ok(kept)
}

fn shed_to_fit<'p, 'o>(
    candidates: Vec<Candidate<'p, 'o>>,
    order: &PaintOrder<'_>,
    (budget, reserved): (GraphicsBudget, usize),
) -> Result<Vec<Candidate<'p, 'o>>, FramePipelineError> {
    let mut costs: BTreeMap<RasterKey, RasterTotals> = BTreeMap::new();
    let mut shed: BTreeSet<RasterKey> = BTreeSet::new();
    for candidate in &candidates {
        if costs.contains_key(&candidate.key) || shed.contains(&candidate.key) {
            continue;
        }
        match candidate_cost(candidate, order, budget) {
            Ok(cost) => {
                costs.insert(candidate.key, cost);
            }
            // A surface wider or taller than one image may be, or past the pixel bound alone.
            Err(FramePipelineError::Graphics(error)) if error.is_cell_safe_limit() => {
                if is_corner_surface(candidate) {
                    return Err(FramePipelineError::Graphics(error));
                }
                shed.insert(candidate.key);
            }
            Err(error) => return Err(error),
        }
    }
    let mut kept: Vec<Candidate<'p, 'o>> =
        candidates.into_iter().filter(|candidate| !shed.contains(&candidate.key)).collect();
    let mut total = RasterTotals::default();
    for cost in costs.values() {
        total.add(cost);
    }
    if total.check_totals(budget, (kept.len(), costs.len()), reserved).is_ok() {
        return Ok(kept);
    }
    let mut largest: Vec<(RasterKey, usize)> = kept
        .iter()
        .filter(|candidate| !is_corner_surface(candidate))
        .filter_map(|candidate| costs.get(&candidate.key).map(|cost| (candidate.key, cost.pixels)))
        .collect();
    largest.sort_unstable_by_key(|&(key, pixels)| (std::cmp::Reverse(pixels), key));
    largest.dedup_by_key(|entry| entry.0);
    let (initial, initial_counts) = (total.clone(), (kept.len(), costs.len()));
    for (key, _) in largest {
        if total.check_totals(budget, (kept.len(), costs.len()), reserved).is_ok() {
            return Ok(kept);
        }
        if let Some(cost) = costs.remove(&key) {
            total.sub(&cost);
            kept.retain(|candidate| candidate.key != key);
        }
    }
    if kept.is_empty() {
        // Nothing fits: the frame reports the limit it exceeded as a whole.
        initial.check_totals(budget, initial_counts, reserved)?;
    }
    total.check_totals(budget, (kept.len(), costs.len()), reserved)?;
    Ok(kept)
}

fn is_corner_surface(candidate: &Candidate<'_, '_>) -> bool {
    matches!(&candidate.source, Source::Group(group) if !group.inside.is_empty())
}

fn candidate_cost(
    candidate: &Candidate<'_, '_>,
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
) -> Result<RasterTotals, FramePipelineError> {
    let mut cost = RasterTotals::default();
    let bounds = candidate.bounds;
    let pixels = cost.charge_surface(budget, bounds.width, bounds.height)?;
    match &candidate.source {
        Source::Context(context) => {
            let work = surface_work(
                pixels,
                bounds,
                super::context_entries(context, order).map(|entry| entry.node),
            )?;
            cost.add_work(work)?;
        }
        Source::Group(group) => {
            let work = surface_work(pixels, bounds, group.entries.iter().map(|entry| entry.node))?;
            cost.add_work(work)?;
            for entry in &group.entries {
                if context_clip_until(order, entry.context, Some(group.context))?.is_none() {
                    continue;
                }
                let Some(own) = graphics_node_bounds(entry.node)? else { continue };
                let Some(bounds) = intersect_rect(own, bounds) else { continue };
                cost.charge_scratch(budget, bounds.width, bounds.height)?;
            }
        }
    }
    Ok(cost)
}

/// Work to raster one surface: clearing it once plus each node's own area.
/// Nodes rasterize within their own bounds and the surface, so a surface spanning the screen
/// must not cost its full area per node.
pub(super) fn surface_work<'a>(
    surface_pixels: usize,
    surface: PaintRect,
    nodes: impl Iterator<Item = &'a PaintNode>,
) -> Result<usize, FramePipelineError> {
    let mut work = surface_pixels;
    for node in nodes {
        let own = graphics_node_bounds(node)?.and_then(|own| intersect_rect(own, surface));
        let Some(own) = own else { continue };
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
