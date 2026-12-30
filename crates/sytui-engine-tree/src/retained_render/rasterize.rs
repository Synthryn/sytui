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
    /// The identity of its placement: a surface drawn in parts has one for each.
    pub(super) source_order: usize,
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
                RasterOutput::surface(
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
    let keys: Vec<RasterKey> = candidates.iter().map(|candidate| candidate.key).collect();
    Ok(share_equal_surfaces(&keys, &resolved))
}

/// The output of each candidate, with surfaces of equal pixels sharing one resource.
///
/// Different paint can rasterize to the same image (a card and its twin with another label
/// elsewhere, a row hovered and not). Placing one image for all of them leaves the terminal
/// one upload and one residency to keep. The resource kept is the one of the least key among
/// the equal surfaces of the frame, so it does not change while the same surfaces are shown.
fn share_equal_surfaces(
    keys: &[RasterKey],
    resolved: &BTreeMap<RasterKey, RasterOutput>,
) -> Vec<RasterOutput> {
    let mut shared: BTreeMap<(u32, u32, u64), (RasterKey, &GraphicsFrameResource)> =
        BTreeMap::new();
    for key in keys {
        let Some(RasterOutput::Surface { resource, digest }) = resolved.get(key) else {
            continue;
        };
        let slot = shared.entry((resource.width(), resource.height(), *digest));
        slot.and_modify(|kept| {
            if *key < kept.0 && same_pixels(kept.1, resource) {
                *kept = (*key, resource);
            }
        })
        .or_insert((*key, resource));
    }
    keys.iter()
        .map(|key| match resolved.get(key) {
            Some(RasterOutput::Surface { resource, digest }) => {
                let kept = shared
                    .get(&(resource.width(), resource.height(), *digest))
                    .map(|(_, kept)| *kept)
                    .filter(|kept| same_pixels(kept, resource));
                RasterOutput::Surface {
                    resource: kept.unwrap_or(resource).clone(),
                    digest: *digest,
                }
            }
            Some(RasterOutput::Blank) | None => RasterOutput::Blank,
        })
        .collect()
}

/// A cached surface is usually the very one it is compared with, so its bytes need no reading.
fn same_pixels(left: &GraphicsFrameResource, right: &GraphicsFrameResource) -> bool {
    std::ptr::eq(left.rgba(), right.rgba()) || left.rgba() == right.rgba()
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
    // Asked once per process: on Linux every call reads the cgroup files again.
    static HARDWARE: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    let paint = |(key, group, bounds, holes): &Independent<'_, '_>| {
        (*key, raster_graphics_group(group, *bounds, order, budget, None, holes))
    };
    let mut workers = groups.len().min(MAX_RASTER_WORKERS);
    if workers > 1 {
        workers = workers.min(*HARDWARE.get_or_init(|| {
            std::thread::available_parallelism().map_or(1, std::num::NonZeroUsize::get)
        }));
    }
    if workers < 2 {
        return groups.iter().map(paint).collect();
    }
    let next = AtomicUsize::new(0);
    let work = || {
        let mut done = Vec::new();
        loop {
            let index = next.fetch_add(1, Ordering::Relaxed);
            let Some(group) = groups.get(index) else { break };
            done.push((index, paint(group)));
        }
        done
    };
    let mut results: Vec<_> = std::thread::scope(|scope| {
        let mut handles = Vec::with_capacity(workers);
        for _ in 0..workers {
            let thread = std::thread::Builder::new().name(String::from("sytui-raster"));
            // A thread the system refuses leaves its share to the others.
            let Ok(handle) = thread.spawn_scoped(scope, work) else { break };
            handles.push(handle);
        }
        let mut results = Vec::with_capacity(groups.len());
        if handles.is_empty() {
            results.extend(work());
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::PaintResourceRef;

    fn surface(id: u64, color: u8) -> (RasterKey, RasterOutput) {
        let resource = PaintResourceRef::image(id, id).expect("resource");
        let rgba = vec![color; 4 * 4 * 4];
        let output = RasterOutput::surface(
            GraphicsFrameResource::new(resource, 4, 4, rgba).expect("surface"),
        );
        (RasterKey::from_parts(id, id), output)
    }

    fn reference(id: u64) -> PaintResourceRef {
        PaintResourceRef::image(id, id).expect("resource")
    }

    fn resource_of(output: &RasterOutput) -> PaintResourceRef {
        match output {
            RasterOutput::Surface { resource, .. } => resource.resource(),
            RasterOutput::Blank => unreachable!("only surfaces are built here"),
        }
    }

    #[test]
    fn equal_pixels_share_the_resource_of_the_least_key() {
        let resolved: BTreeMap<_, _> =
            [surface(3, 7), surface(1, 9), surface(2, 7)].into_iter().collect();
        let keys: Vec<_> = [3, 1, 2].map(|id| RasterKey::from_parts(id, id)).to_vec();
        let shared = share_equal_surfaces(&keys, &resolved);
        let refs: Vec<_> = shared.iter().map(resource_of).collect();
        assert_eq!(
            refs,
            [2, 1, 2].map(reference),
            "keys 3 and 2 draw the same pixels; key 1 differs"
        );
    }

    #[test]
    fn a_surface_alone_with_its_pixels_keeps_its_own_resource() {
        let resolved: BTreeMap<_, _> = [surface(3, 7), surface(1, 9)].into_iter().collect();
        let keys: Vec<_> = [3, 1].map(|id| RasterKey::from_parts(id, id)).to_vec();
        let refs: Vec<_> = share_equal_surfaces(&keys, &resolved).iter().map(resource_of).collect();
        assert_eq!(refs, [3, 1].map(reference));
    }
}
