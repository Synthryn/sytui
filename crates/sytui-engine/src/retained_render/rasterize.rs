//! Resolve raster groups to pixels: serve what the cache holds, rasterize only
//! the content that is new, and share each result between every placement.
//!
//! Group identity is decided first (`raster_key`), from the paint alone. Only
//! groups whose content the cache has not seen reach a rasterizer, so a frame
//! that merely moves or scrolls its groups paints nothing.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::lowering::{raster_graphics_group, raster_promotion_context};
use super::model::DirectRasterGroup;
use super::raster_cache::{RasterCache, RasterOutput};
use super::raster_key::RasterKey;
use super::text::TextRaster;
use crate::{
    FramePipelineError, GraphicsBudget, GraphicsFrameResource, PaintContextId, PaintOrder,
    PaintRect, RasterPromotionContext, RgbaSurface,
};

/// Most threads rasterizing independent groups at once. Groups are CPU-bound
/// and memory-heavy, so a fixed small bound keeps a dense frame from starving
/// the input loop that shares the machine.
pub(super) const MAX_RASTER_WORKERS: usize = 4;

/// Mutable raster state one engine keeps across frames.
pub(crate) struct RasterResources<'a, 't> {
    pub(crate) text: &'a mut TextRaster<'t>,
    pub(crate) cache: &'a mut RasterCache,
}

/// What a candidate rasterizes from.
pub(super) enum Source<'p, 'o> {
    /// A promoted stacking context, which may draw native text.
    Context(&'p RasterPromotionContext),
    /// Rich paint that must stay in painter order without text.
    Group(&'p DirectRasterGroup<'o>),
}

impl Source<'_, '_> {
    pub(super) fn context(&self) -> PaintContextId {
        match self {
            Self::Context(context) => context.context(),
            Self::Group(group) => group.context,
        }
    }
}

/// One group to place, addressed by its content.
pub(super) struct Candidate<'p, 'o> {
    pub(super) source: Source<'p, 'o>,
    pub(super) bounds: PaintRect,
    pub(super) key: RasterKey,
    /// Corner blocks of the boxes around the group that draw its paint there.
    pub(super) holes: Vec<PaintRect>,
}

/// Resolve every candidate to cached or freshly rasterized output.
///
/// # Errors
/// Returns the first (in candidate order) rasterization or budget failure.
pub(super) fn resolve(
    candidates: &[Candidate<'_, '_>],
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
    resources: &mut RasterResources<'_, '_>,
) -> Result<Vec<RasterOutput>, FramePipelineError> {
    let mut resolved: BTreeMap<RasterKey, RasterOutput> = BTreeMap::new();
    let mut misses: Vec<&Candidate<'_, '_>> = Vec::new();
    for candidate in candidates {
        if resolved.contains_key(&candidate.key) || misses.iter().any(|m| m.key == candidate.key) {
            continue;
        }
        match resources.cache.get(candidate.key) {
            Some(output) => {
                resolved.insert(candidate.key, output);
            }
            None => misses.push(candidate),
        }
    }
    // Native text needs the engine's font state, so promoted contexts and the corner
    // surfaces that draw paint inside their box paint one after another; other rich groups
    // are independent and paint in parallel.
    let mut painted: Vec<(RasterKey, Result<Option<RgbaSurface>, FramePipelineError>)> = Vec::new();
    let mut groups: Vec<Independent<'_, '_>> = Vec::new();
    for miss in &misses {
        let (bounds, holes) = (miss.bounds, miss.holes.as_slice());
        match &miss.source {
            Source::Context(context) => painted.push((
                miss.key,
                raster_promotion_context(context, bounds, order, budget, resources.text, holes),
            )),
            Source::Group(group) if !group.inside.is_empty() => {
                let text = Some(&mut *resources.text);
                painted.push((
                    miss.key,
                    raster_graphics_group(group, bounds, order, budget, text, holes),
                ));
            }
            Source::Group(group) => groups.push((miss.key, group, bounds, holes)),
        }
    }
    painted.extend(raster_groups(&groups, order, budget));
    for (key, surface) in painted {
        let output = match surface? {
            Some(surface) => {
                let resource =
                    key.resource().map_err(|error| FramePipelineError::Graphics(error.into()))?;
                RasterOutput::Surface(
                    GraphicsFrameResource::from_surface_owned_with_budget(
                        resource, surface, budget,
                    )
                    .map_err(FramePipelineError::Graphics)?,
                )
            }
            None => RasterOutput::Blank,
        };
        resources.cache.insert(key, output.clone());
        resolved.insert(key, output);
    }
    Ok(candidates
        .iter()
        .map(|candidate| resolved.get(&candidate.key).cloned().unwrap_or(RasterOutput::Blank))
        .collect())
}

/// One group that paints without text: its key, bounds and holes.
type Independent<'p, 'o> = (RasterKey, &'p DirectRasterGroup<'o>, PaintRect, &'p [PaintRect]);

/// Paint independent groups on at most [`MAX_RASTER_WORKERS`] threads. Results
/// keep the input order, so the first failure reported is deterministic.
fn raster_groups(
    groups: &[Independent<'_, '_>],
    order: &PaintOrder<'_>,
    budget: GraphicsBudget,
) -> Vec<(RasterKey, Result<Option<RgbaSurface>, FramePipelineError>)> {
    let paint = |(key, group, bounds, holes): &Independent<'_, '_>| {
        (*key, raster_graphics_group(group, *bounds, order, budget, None, holes))
    };
    let hardware = std::thread::available_parallelism().map_or(1, std::num::NonZeroUsize::get);
    let workers = groups.len().min(MAX_RASTER_WORKERS).min(hardware);
    if workers < 2 {
        return groups.iter().map(paint).collect();
    }
    let next = AtomicUsize::new(0);
    let mut results: Vec<_> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(workers);
        for _ in 0..workers {
            handles.push(scope.spawn(|| {
                let mut done = Vec::new();
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    let Some(group) = groups.get(index) else { break };
                    done.push((index, paint(group)));
                }
                done
            }));
        }
        let mut results = Vec::with_capacity(groups.len());
        for handle in handles {
            match handle.join() {
                Ok(done) => results.extend(done),
                Err(panic) => std::panic::resume_unwind(panic),
            }
        }
        results
    });
    results.sort_by_key(|(index, _)| *index);
    results.into_iter().map(|(_, result)| result).collect()
}
