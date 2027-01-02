//! Images that go ahead of the frame that shows them, while the earlier frame stays on the screen.
//!
//! A surface left to cells takes every picture under it along, so a dialog that needs more than
//! one write would turn the whole window into cells and back. Where the screen stands in pictures
//! it keeps them instead, as a browser keeps the last frame until the next one is ready: each
//! write sends some of the missing images, and the one that sends the last also shows the frame.
//! Only photographs beside other content are not waited for.
//!
//! What moves with each key or wheel step cannot wait for long: the screen would stand still. Once
//! a frame is overdue, the pictures that are there move at once and cells stand in for the others.

use std::collections::{BTreeMap, BTreeSet};

use super::super::model::{
    KittyFramePlan, KittyFrameResource, MAX_FRAME_TRANSFER_BYTES, area_estimate, transfer_estimate,
};
use super::super::validation::{KittyFramePlanError, KittyFramePlanErrorKind, resource_identity};
use super::KittyFrameBridge;
use super::budget::visible_resource_keys;
use super::coverage::with_covered_surfaces;
use super::kept::decoded_bytes;
use super::supported::{PlannedEdit, ScreenCell, first_cells};
use super::uploads::KittyPreparedUploads;
use crate::{KittyCommand, KittyFormat, KittyFrameEnvelope, KittyProbeCapabilities};

/// Encoded image bytes after which a write sends no further image ahead: a key pressed meanwhile
/// waits for what is on its way.
pub(super) const AHEAD_BYTES: usize = 32 * 1024;
/// Frames that may each take the place of one still waiting. Every one may send more than the last,
/// so that a picture that never stops changing is shown in the end; after these, cells take over.
const MAX_REPLACED_FRAMES: u32 = 8;
/// What a frame may still send by the estimate where its images do not fit beside the shown ones.
const MAX_REST_BYTES: usize = 4 * MAX_FRAME_TRANSFER_BYTES;
/// The pictures that move or change in a frame besides the spinners and carets in it.
const FEW_PICTURES: usize = 3;
/// New images a frame carries, by the estimate, that moves the page before they are all there. The
/// next step of the same movement waits behind them.
const MOVING_BYTES: usize = 16 * 1024;

/// What is on the screen and what it waits for.
#[derive(Clone, Debug, Default)]
pub(super) struct Progress {
    /// The last frame left no surface to cells.
    stands: bool,
    waiting: Option<Waiting>,
    /// How much is still to come, falling with every write.
    owed: usize,
    behind: Option<Behind>,
}

/// A page that moved ahead of its pictures, until they are all there.
#[derive(Clone, Debug)]
struct Behind {
    /// Writes since it last moved.
    writes: u32,
    /// Its images, the missing ones too, and where they are seen.
    cells: BTreeMap<(u64, u64), ScreenCell>,
}

/// A frame whose images are on their way.
#[derive(Clone, Debug)]
struct Waiting {
    /// Its images and where they will be seen.
    cells: BTreeMap<(u64, u64), ScreenCell>,
    /// Frames it took the place of that were never shown.
    replaced: u32,
}

impl Progress {
    /// A frame is on the screen; `owed` of its pictures follow later.
    pub(super) const fn shown(whole: bool, owed: usize) -> Self {
        Self { stands: whole, waiting: None, owed, behind: None }
    }

    /// A frame is on the screen, `whole` or with cells for the pictures it lacks. `moved`: it was
    /// shown before they came because the page moves.
    pub(super) fn shown_with_cells(&self, plan: &KittyFramePlan, whole: bool, moved: bool) -> Self {
        let writes = if moved { Some(0) } else { self.behind.as_ref().map(|behind| behind.writes) };
        let behind = writes
            .filter(|_| !whole)
            .map(|writes| Behind { writes: writes + 1, cells: first_cells(plan) });
        Self { behind, ..Self::shown(whole, 0) }
    }

    /// The images of the frame that waits and the cells they will be seen in.
    pub(super) fn awaited_cells(&self) -> impl Iterator<Item = ((u64, u64), ScreenCell)> {
        self.waiting.iter().flat_map(|waiting| waiting.cells.iter().map(|(key, at)| (*key, *at)))
    }

    fn wait(&mut self, cells: BTreeMap<(u64, u64), ScreenCell>, owed: usize) {
        let replaced = self
            .waiting
            .as_ref()
            .map_or(0, |before| before.replaced + u32::from(!before.cells.keys().eq(cells.keys())));
        self.waiting = Some(Waiting { cells, replaced });
        self.owed = owed;
    }

    /// Whether a frame of the images `cells` may wait, after those that were never shown.
    fn admits(&self, cells: &BTreeMap<(u64, u64), ScreenCell>) -> bool {
        self.waiting.as_ref().is_none_or(|before| {
            before.replaced < MAX_REPLACED_FRAMES || before.cells.keys().eq(cells.keys())
        })
    }

    fn allowance(&self) -> usize {
        // A key pressed while a frame is on its way takes its place as well, so the first is free.
        let replaced = self.waiting.as_ref().map_or(0, |waiting| waiting.replaced);
        (AHEAD_BYTES << replaced.saturating_sub(1)).min(MAX_FRAME_TRANSFER_BYTES)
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
    /// Whether the last prepared frame only sent images: its cells and placements are still to be
    /// written, and the frame before it is on the screen.
    #[must_use]
    pub const fn keeps_earlier_frame(&self) -> bool {
        self.progress.waiting.is_some()
    }

    /// Whether `plan`, whose images the last frames sent, can go on from where they stopped.
    #[must_use]
    pub fn continues_with(&self, plan: &KittyFramePlan) -> bool {
        self.keeps_earlier_frame() && self.waits_for(plan)
    }

    /// A measure of what is still to come for a frame that may wait, zero once it is whole.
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
            && self.progress.admits(&first_cells(plan))
            && !self.moves_ahead(plan)
    }

    /// Whether `plan` shows the page at another place than the last frame, sent or shown: more than
    /// a few of its pictures are elsewhere or, in place of a frame that waits, new.
    #[must_use]
    pub fn moves_page(&self, plan: &KittyFramePlan) -> bool {
        let cells = first_cells(plan);
        let moved = if let Some(before) = &self.progress.waiting {
            cells.iter().filter(|(key, at)| before.cells.get(key) != Some(at)).count()
        } else if let Some(before) = &self.progress.behind {
            let elsewhere = |(key, at)| before.cells.get(key).is_some_and(|before| before != at);
            cells.iter().filter(|entry| elsewhere(*entry)).count()
        } else {
            let held = self.held_by_cell();
            let shown = held.values().flatten().collect::<BTreeSet<_>>();
            cells
                .iter()
                .filter(|(key, at)| {
                    shown.contains(key) && !held.get(at).is_some_and(|keys| keys.contains(key))
                })
                .count()
        };
        moved > FEW_PICTURES
    }

    /// Whether `plan` is shown before its images are there, because the page moves.
    pub(super) fn moves_ahead(&self, plan: &KittyFramePlan) -> bool {
        plan.may_wait && plan.overdue && self.moves_page(plan)
    }

    /// How many bytes of new images a frame of `plan` may carry while the page is ahead of its
    /// pictures. Once it stands again each write carries more, so that no cells stay.
    pub(super) fn moving_budget(&self, plan: &KittyFramePlan) -> Option<usize> {
        let behind = self.progress.behind.as_ref().map(|behind| behind.writes);
        let writes = if self.moves_ahead(plan) { Some(0) } else { behind };
        writes.map(|writes| (MOVING_BYTES << writes.min(8)).min(MAX_FRAME_TRANSFER_BYTES))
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

    /// Send images of `ahead` until the write is full. Returns whether the frame can be shown now;
    /// if so, `ahead` keeps the edits that go with it. The commands that free images nothing
    /// needs are added to `frees`.
    pub(super) fn send_ahead(
        &mut self,
        plan: &KittyFramePlan,
        ahead: &mut Ahead<'_>,
        uploads: Option<&KittyPreparedUploads>,
        graphics: &KittyProbeCapabilities,
        envelope: &mut KittyFrameEnvelope,
        frees: &mut Vec<KittyCommand>,
    ) -> Result<bool, KittyFramePlanError> {
        let shown = self.shown_images();
        self.release_replaced(plan, ahead, &shown, frees)?;
        let allowance = self.progress.allowance();
        let mut sent = self.edit_unseen(plan, ahead, &shown, graphics, envelope)?;
        let required = ahead.required.iter().map(|resource| resource.rgba.len()).sum::<usize>();
        let live = self.resource_keys.values().map(|key| {
            let size = key.dimensions();
            size.width as usize * size.height as usize * 4
        });
        self.trim_kept_images(live.sum::<usize>() + required, frees)?;
        let held = self.images.residencies().map(decoded_bytes).sum::<usize>();
        let mut room = self.resource_budget.quota.saturating_sub(held);
        let (mut missing, mut rest) = (0, Vec::new());
        for resource in &ahead.required {
            if sent >= allowance {
                missing += 1;
            } else if resource.rgba.len() > room || self.resource_ids.contains(&resource.id) {
                rest.push(*resource);
            } else {
                room -= resource.rgba.len();
                sent += self.send_image(resource, uploads, graphics, envelope)?;
            }
        }
        if missing > 0 {
            let owed = missing + rest.len() + self.owed_late(plan, &ahead.late);
            self.progress.wait(first_cells(plan), owed);
            return Ok(false);
        }
        // These take the room of the images on the screen, in the write that replaces them.
        let cost = rest.iter().fold(0, |sum, resource| {
            if sum > MAX_REST_BYTES {
                sum
            } else {
                sum + transfer_estimate(resource, MAX_REST_BYTES)
            }
        });
        if cost > MAX_REST_BYTES {
            self.progress.waiting =
                Some(Waiting { cells: BTreeMap::new(), replaced: MAX_REPLACED_FRAMES });
            self.progress.owed = usize::MAX;
            return Ok(false);
        }
        for resource in &ahead.optional {
            if sent >= allowance {
                break;
            }
            if resource.rgba.len() <= room && !self.resource_ids.contains(&resource.id) {
                room -= resource.rgba.len();
                sent += self.send_image(resource, uploads, graphics, envelope)?;
            }
        }
        Ok(true)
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

    /// Edit the images among `ahead.edits` that no placement shows yet, and return the bytes sent.
    /// The others change what is on the screen, so they stay for the write that shows the frame.
    fn edit_unseen(
        &mut self,
        plan: &KittyFramePlan,
        ahead: &mut Ahead<'_>,
        shown: &BTreeSet<(u64, u64)>,
        graphics: &KittyProbeCapabilities,
        envelope: &mut KittyFrameEnvelope,
    ) -> Result<usize, KittyFramePlanError> {
        let mut sent = 0;
        for resource in &plan.resources {
            let key = (resource.id, resource.generation);
            let Some(edit) = ahead
                .edits
                .get(&key)
                .filter(|edit| !shown.contains(&resource_identity(edit.old.resource())))
            else {
                continue;
            };
            let old = edit.old.resource();
            let before = self.resource_keys.iter().find(|(_, held)| **held == old);
            if let Some(before) = before.map(|(before, _)| *before) {
                self.release_resource(before);
            }
            let hash = edit.regions.is_empty().then(|| old.hash());
            let resource_key = self.admit_resource(key.0, key.1, resource, hash)?;
            let image = self.images.adopt(edit.old, resource_key).map_err(|error| {
                KittyFramePlanError::new(
                    KittyFramePlanErrorKind::StaleGeneration,
                    error.to_string(),
                )
            })?;
            for transfer in self.frame_edit_transfers(resource, image, &edit.regions, graphics)? {
                sent += transfer.as_bytes().len();
                envelope.push_transfer(&transfer);
            }
            ahead.edits.remove(&key);
        }
        Ok(sent)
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
