//! Images that go ahead of the frame that shows them, while the earlier frame stays on the screen.
//!
//! A surface left to cells takes every picture under it along, so a dialog that needs more than
//! one write would turn the whole window into cells and back. Where the screen stands in pictures
//! it keeps them instead, as a browser keeps the last frame until the next one is ready: the
//! missing images go out in small writes of their own, and then the frame is written.
//! Only photographs beside other content are not waited for.
//!
//! A page that moves does not wait: with each key or wheel step the screen would stand still.

use std::collections::{BTreeMap, BTreeSet};

use super::super::model::{
    KittyFramePlan, KittyFrameResource, MAX_FRAME_TRANSFER_BYTES, area_estimate, transfer_estimate,
};
use super::super::validation::{KittyFramePlanError, KittyFramePlanErrorKind, resource_identity};
use super::KittyFrameBridge;
use super::budget::visible_resource_keys;
use super::coverage::with_covered_surfaces;
use super::kept::decoded_bytes;
use super::supported::{PlannedEdit, ScreenCell, first_cells, push_frees};
use super::uploads::KittyPreparedUploads;
use crate::{KittyCommand, KittyFormat, KittyFrameEnvelope, KittyProbeCapabilities};

/// Encoded image bytes after which a write sends no further image ahead: a key pressed meanwhile
/// waits for what is on its way. What is left and no more than this goes with the frame.
pub(super) const AHEAD_BYTES: usize = 32 * 1024;
/// What a frame may still send by the estimate where its images do not fit beside the shown ones.
const MAX_REST_BYTES: usize = 4 * MAX_FRAME_TRANSFER_BYTES;
/// The pictures that move in a frame besides the spinners and carets in it.
const FEW_PICTURES: usize = 3;

/// What is on the screen and what it waits for.
#[derive(Clone, Debug, Default)]
pub(super) struct Progress {
    /// The last frame left no surface to cells.
    stands: bool,
    /// The images sent ahead of a frame that is not written yet, and where they will be seen.
    ahead: BTreeMap<(u64, u64), ScreenCell>,
    /// How much of its photographs is still to come, falling with every write.
    owed: usize,
}

/// What became of the images a frame is not shown without.
#[derive(Debug)]
pub enum KittyImagesAhead {
    /// The frame does not wait for them: cells stand in for what the terminal lacks.
    NotAwaited,
    /// What is still missing goes with the frame.
    Ready,
    /// A write with some of them, and the state once it is written.
    Part(Box<KittyFrameBridge>, KittyFrameEnvelope),
    /// Too many of them have no room beside the images on the screen.
    NoRoom,
}

impl Progress {
    /// A frame is on the screen; `owed` of its pictures follow later.
    pub(super) const fn shown(whole: bool, owed: usize) -> Self {
        Self { stands: whole, ahead: BTreeMap::new(), owed }
    }

    /// The images sent ahead of a frame and the cells they will be seen in.
    pub(super) fn awaited_cells(&self) -> impl Iterator<Item = ((u64, u64), ScreenCell)> {
        self.ahead.iter().map(|(key, at)| (*key, *at))
    }
}

/// What a frame draws for one element.
#[derive(Default)]
struct Surface {
    area: u64,
    missing: BTreeSet<(u64, u64)>,
}

/// What a frame that may wait still needs.
pub(super) struct Ahead<'p> {
    /// Source orders of the photographs it is shown without.
    pub(super) late: BTreeSet<u64>,
    /// Images the terminal holds that only change in part.
    pub(super) edits: BTreeMap<(u64, u64), PlannedEdit>,
    /// Images it cannot be shown without.
    pub(super) required: Vec<&'p KittyFrameResource>,
    /// Photographs, then images just outside the window where those have room.
    pub(super) optional: Vec<&'p KittyFrameResource>,
}

impl KittyFrameBridge {
    /// The next write of images `plan` is not shown without, if it waits for them. Nothing on the
    /// screen changes with it.
    ///
    /// # Errors
    ///
    /// Returns an error when an image cannot be admitted or encoded.
    pub fn prepare_images_ahead(
        &self,
        plan: &KittyFramePlan,
        graphics: &KittyProbeCapabilities,
        maximum_output: usize,
    ) -> Result<KittyImagesAhead, KittyFramePlanError> {
        if !self.waits_for(plan) {
            return Ok(KittyImagesAhead::NotAwaited);
        }
        let ahead =
            self.plan_ahead(plan, self.late_photographs(plan), graphics.supports_frame_edit());
        let cost = |limit: usize| {
            ahead.required.iter().fold(0, |sum, resource| {
                if sum > limit { sum } else { sum + transfer_estimate(resource, limit) }
            })
        };
        if cost(AHEAD_BYTES) <= AHEAD_BYTES {
            return Ok(KittyImagesAhead::Ready);
        }
        let mut next = self.clone();
        let mut envelope = next.envelope(Vec::new());
        let mut frees = Vec::new();
        let (sent, _) =
            next.send_ahead(plan, &ahead, None, graphics, AHEAD_BYTES, &mut envelope, &mut frees)?;
        if sent == 0 {
            // They take the room of the images on the screen, in the write that replaces those.
            return Ok(if cost(MAX_REST_BYTES) > MAX_REST_BYTES {
                KittyImagesAhead::NoRoom
            } else {
                KittyImagesAhead::Ready
            });
        }
        push_frees(&frees, &mut envelope)?;
        if envelope.len() > maximum_output {
            return Ok(KittyImagesAhead::NoRoom);
        }
        next.progress.ahead = first_cells(plan);
        Ok(KittyImagesAhead::Part(Box::new(next), envelope))
    }

    /// A measure of what is still to come for the last frame, zero once it is whole.
    #[must_use]
    pub const fn owed_images(&self) -> usize {
        self.progress.owed
    }

    /// Whether the screen keeps its frame until `plan` can be shown. The answer stays the same
    /// from the composition of a frame to its write. A terminal that does not answer may never
    /// take the images, so what is typed goes to cells there.
    pub(super) fn waits_for(&self, plan: &KittyFramePlan) -> bool {
        plan.may_wait
            && self.progress.stands
            && !self.uploads_held()
            && !self.placement_tokens.is_empty()
            && !self.placement_mode.is_placeholder()
            && self.resize_generation == plan.geometry.resize_generation
            && self.generation.as_ref().is_some_and(|(session, route)| {
                *session == plan.geometry.session_generation
                    && *route == plan.geometry.route_generation
            })
            && self.fits_when_shown(plan)
            && !self.moves_page(plan)
    }

    /// Whether `plan` shows more than a few pictures of the last frame, sent or shown, at another
    /// place.
    fn moves_page(&self, plan: &KittyFramePlan) -> bool {
        let held = self.held_by_cell();
        let before = held.values().flatten().collect::<BTreeSet<_>>();
        let moved = first_cells(plan)
            .iter()
            .filter(|(key, at)| {
                before.contains(key) && !held.get(at).is_some_and(|keys| keys.contains(key))
            })
            .count();
        moved > FEW_PICTURES
    }

    fn fits_when_shown(&self, plan: &KittyFramePlan) -> bool {
        let visible = visible_resource_keys(plan);
        let bytes = plan
            .resources
            .iter()
            .filter(|resource| visible.contains(&(resource.id, resource.generation)))
            .map(|resource| resource.rgba.len())
            .sum::<usize>();
        bytes <= self.resource_budget.quota
    }

    /// How much of the photographs `late` is still to come.
    fn owed_late(&self, plan: &KittyFramePlan, late: &BTreeSet<u64>) -> usize {
        plan.placements
            .iter()
            .filter(|placement| {
                placement.visible_destination.is_some()
                    && late.contains(&placement.engine_source_order())
            })
            .map(|placement| {
                let key = (placement.resource_id, placement.resource_generation);
                1 + usize::from(!self.resource_keys.contains_key(&key))
            })
            .sum()
    }

    fn holds(&self, resource: &KittyFrameResource) -> bool {
        let key = (resource.id, resource.generation);
        self.resource_keys.contains_key(&key) || self.keeps(key)
    }

    /// The source orders of new photographs that would keep the rest of the frame waiting: most of
    /// their pixels differ from their neighbours, together they are more than one write, and each
    /// leaves half of the window to other content. One that takes the place of an image of its
    /// size is waited for.
    pub(super) fn late_photographs(&self, plan: &KittyFramePlan) -> BTreeSet<u64> {
        let resources = plan
            .resources
            .iter()
            .filter(|resource| !self.holds(resource))
            .map(|resource| ((resource.id, resource.generation), resource))
            .collect::<BTreeMap<_, _>>();
        let new_bytes = resources.values().map(|resource| resource.rgba.len()).sum::<usize>();
        if new_bytes <= MAX_FRAME_TRANSFER_BYTES {
            return BTreeSet::new();
        }
        let mut surfaces = BTreeMap::<u64, Surface>::new();
        for placement in &plan.placements {
            if placement.visible_destination.is_none() {
                continue;
            }
            let surface = surfaces.entry(placement.engine_source_order()).or_default();
            let size = placement.destination;
            surface.area += u64::from(size.width) * u64::from(size.height);
            let key = (placement.resource_id, placement.resource_generation);
            if resources.contains_key(&key) {
                surface.missing.insert(key);
            }
        }
        let window = u64::from(plan.geometry.window_width) * u64::from(plan.geometry.window_height);
        let leaving = self.retiring_resources(&plan.resident_resource_keys());
        let mut bytes = 0;
        let mut late = BTreeSet::new();
        for (order, surface) in surfaces {
            let parts = || surface.missing.iter().filter_map(|key| resources.get(key));
            let size = parts().map(|part| part.rgba.len()).sum::<usize>();
            if size == 0
                || surface.area > window / 2
                || parts().any(|part| leaving.contains_key(&(part.width, part.height)))
            {
                continue;
            }
            let half = size / 2;
            let detail = parts().fold(0, |sum, part| {
                if sum > half { sum } else { sum + transfer_estimate(part, half - sum) }
            });
            if detail > half {
                bytes += size;
                late.insert(order);
            }
        }
        if bytes > MAX_FRAME_TRANSFER_BYTES { late } else { BTreeSet::new() }
    }

    /// The photographs cells stand in for until they are there. Where cells would take pictures
    /// under them along, what lies beneath shows instead.
    pub(super) fn photographs_in_cells(&self, plan: &KittyFramePlan) -> BTreeSet<u64> {
        let late = self.late_photographs(plan);
        if with_covered_surfaces(plan, late.clone()) == late { late } else { BTreeSet::new() }
    }

    /// Whether the images just outside the window fit beside those in it and on the screen.
    fn has_room_for_near(&self, plan: &KittyFramePlan) -> bool {
        let wanted = plan.resident_resource_keys();
        let bytes = plan
            .resources
            .iter()
            .filter(|resource| wanted.contains(&(resource.id, resource.generation)))
            .map(|resource| resource.rgba.len())
            .sum::<usize>();
        let shown = self
            .shown_images()
            .into_iter()
            .filter(|image| {
                !self.resource_keys.iter().any(|(key, resource)| {
                    wanted.contains(key) && resource_identity(*resource) == *image
                })
            })
            .collect::<BTreeSet<_>>();
        let leaving = self
            .images
            .residencies()
            .filter(|image| shown.contains(&resource_identity(image.resource())))
            .map(decoded_bytes)
            .sum::<usize>();
        bytes + leaving <= self.resource_budget.quota
    }

    /// The images on the screen.
    fn shown_images(&self) -> BTreeSet<(u64, u64)> {
        self.placement_tokens
            .values()
            .map(|token| resource_identity(token.image().resource()))
            .collect()
    }

    /// What `plan` needs that the terminal does not hold. `in_place`: it can write into an image.
    pub(super) fn plan_ahead<'p>(
        &self,
        plan: &'p KittyFramePlan,
        late: BTreeSet<u64>,
        in_place: bool,
    ) -> Ahead<'p> {
        let near = self.has_room_for_near(plan);
        let wanted = plan.resident_resource_keys();
        let needed = plan
            .placements
            .iter()
            .filter(|placement| {
                placement.visible_destination.is_some()
                    && !late.contains(&placement.engine_source_order())
            })
            .map(|placement| (placement.resource_id, placement.resource_generation))
            .collect::<BTreeSet<_>>();
        let desired = plan
            .resources
            .iter()
            .map(|resource| ((resource.id, resource.generation), resource))
            .filter(|(key, _)| wanted.contains(key))
            .collect::<BTreeMap<_, _>>();
        let mut planned = self.plan_frame_edits(plan, &desired).into_iter().collect::<Vec<_>>();
        planned.sort_by_key(|(key, edit)| (edit.pixels(), *key));
        let mut left = MAX_FRAME_TRANSFER_BYTES;
        planned.retain(|(key, edit)| {
            let cost = desired.get(key).map_or(0, |resource| {
                edit.regions.iter().fold(0, |sum: usize, region| {
                    let area = (region.x, region.y, region.width, region.height);
                    sum + area_estimate(resource, area, left)
                })
            });
            let keeps = cost <= left && (in_place || edit.regions.is_empty());
            left -= if keeps { cost } else { 0 };
            keeps
        });
        let edits = planned.into_iter().collect::<BTreeMap<_, _>>();
        let visible = visible_resource_keys(plan);
        let (required, mut optional) = plan
            .resources
            .iter()
            .filter(|resource| {
                let key = (resource.id, resource.generation);
                wanted.contains(&key) && !self.holds(resource) && !edits.contains_key(&key)
            })
            .partition::<Vec<_>, _>(|resource| {
                needed.contains(&(resource.id, resource.generation))
            });
        optional.retain(|resource| near || visible.contains(&(resource.id, resource.generation)));
        optional.sort_by_key(|resource| !visible.contains(&(resource.id, resource.generation)));
        Ahead { late, edits, required, optional }
    }

    /// Send the images of `ahead` a frame is not shown without, until `allowance` is used up. Returns
    /// the bytes sent and the room left for other images. The commands that free images nothing
    /// needs are added to `frees`. An image without room stays for the write that shows the frame.
    #[expect(clippy::too_many_arguments, reason = "the two writes that send images share it")]
    fn send_ahead(
        &mut self,
        plan: &KittyFramePlan,
        ahead: &Ahead<'_>,
        uploads: Option<&KittyPreparedUploads>,
        graphics: &KittyProbeCapabilities,
        allowance: usize,
        envelope: &mut KittyFrameEnvelope,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<(usize, usize), KittyFramePlanError> {
        let shown = self.shown_images();
        self.release_replaced(plan, ahead, &shown, frees)?;
        let required = ahead.required.iter().map(|resource| resource.rgba.len()).sum::<usize>();
        let live = self.resource_keys.values().map(|key| {
            let size = key.dimensions();
            size.width as usize * size.height as usize * 4
        });
        self.trim_kept_images(live.sum::<usize>() + required, frees)?;
        let held = self.images.residencies().map(decoded_bytes).sum::<usize>();
        let mut room = self.resource_budget.quota.saturating_sub(held);
        let mut sent = 0;
        for resource in &ahead.required {
            if sent >= allowance {
                break;
            }
            if resource.rgba.len() <= room && !self.resource_ids.contains(&resource.id) {
                room -= resource.rgba.len();
                sent += self.send_image(resource, uploads, graphics, envelope)?;
            }
        }
        Ok((sent, room))
    }

    /// Send what a frame is written with: every image it is not shown without, and as many of the
    /// others as one write holds.
    pub(super) fn send_with_frame(
        &mut self,
        plan: &KittyFramePlan,
        ahead: &Ahead<'_>,
        uploads: Option<&KittyPreparedUploads>,
        graphics: &KittyProbeCapabilities,
        envelope: &mut KittyFrameEnvelope,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<(), KittyFramePlanError> {
        let (mut sent, mut room) =
            self.send_ahead(plan, ahead, uploads, graphics, usize::MAX, envelope, frees)?;
        for resource in &ahead.optional {
            if sent >= AHEAD_BYTES {
                break;
            }
            if resource.rgba.len() <= room && !self.resource_ids.contains(&resource.id) {
                room -= resource.rgba.len();
                sent += self.send_image(resource, uploads, graphics, envelope)?;
            }
        }
        Ok(())
    }

    /// The images a frame is shown with, once what it waited for is there.
    pub(super) fn admit_whole(
        &mut self,
        plan: &KittyFramePlan,
        ahead: &Ahead<'_>,
    ) -> BTreeSet<(u64, u64)> {
        let required = ahead
            .required
            .iter()
            .map(|resource| (resource.id, resource.generation))
            .chain(ahead.edits.keys().copied())
            .collect::<BTreeSet<_>>();
        let admitted = plan
            .resident_resource_keys()
            .into_iter()
            .filter(|key| {
                required.contains(key) || self.resource_keys.contains_key(key) || self.keeps(*key)
            })
            .collect();
        self.resource_budget.note_used(&admitted, &visible_resource_keys(plan));
        admitted
    }

    /// Note that the frame of `plan` is on the screen without the photographs `late`.
    pub(super) fn show_whole(&mut self, plan: &KittyFramePlan, late: &BTreeSet<u64>) {
        self.progress = Progress::shown(true, self.owed_late(plan, late));
    }

    /// Forget images sent ahead for a frame that another one took the place of.
    fn release_replaced(
        &mut self,
        plan: &KittyFramePlan,
        ahead: &Ahead<'_>,
        shown: &BTreeSet<(u64, u64)>,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<(), KittyFramePlanError> {
        let sources = ahead.edits.values().map(|edit| resource_identity(edit.old.resource()));
        let used = shown.iter().copied().chain(sources).collect::<BTreeSet<_>>();
        let mut wanted = if self.has_room_for_near(plan) {
            plan.resident_resource_keys()
        } else {
            visible_resource_keys(plan)
        };
        wanted.extend(self.resource_keys.iter().filter_map(|(key, resource)| {
            used.contains(&resource_identity(*resource)).then_some(*key)
        }));
        let mut deletes = Vec::new();
        let retired = self.retire_missing_resources(
            &|key| wanted.contains(&key),
            &BTreeSet::new(),
            None,
            &mut deletes,
        )?;
        frees.extend(deletes);
        frees.extend(retired);
        Ok(())
    }

    /// Send one new image and return its encoded bytes.
    fn send_image(
        &mut self,
        resource: &KittyFrameResource,
        uploads: Option<&KittyPreparedUploads>,
        graphics: &KittyProbeCapabilities,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<usize, KittyFramePlanError> {
        let (id, generation) = (resource.id, resource.generation);
        let hash = uploads.and_then(|uploads| uploads.hash((id, generation)));
        let key = self.admit_resource(id, generation, resource, hash)?;
        let image = self.images.upload(key, KittyFormat::Rgba).map_err(|error| {
            KittyFramePlanError::new(KittyFramePlanErrorKind::LimitExceeded, error.to_string())
        })?;
        let transfer = self.in_band_transfer(resource, image, uploads, graphics)?;
        self.push_upload(image, &transfer, envelope)?;
        Ok(transfer.as_bytes().len())
    }
}
