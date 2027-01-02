//! Packs kept geometry into the fixed-width records of [`NativeGeometryPacked`].

use std::collections::BTreeSet;
use std::ops::Range;
use std::sync::Arc;

use sytui_engine::{
    LayoutRect, LayoutSize, LocalClip, LocalFrame, LocalPlacement, VisitStage, count_visits,
};

use super::delta::{self, Change, Delta, ShiftRun};
use super::{
    Ends, KeptGeometry, NativeGeometryMask, NativeGeometryTarget, NativeGeometryVisibleChildAnchor,
    NativeId, scroll_locked, scroll_margin, scroll_padding,
};
use crate::error::{BindingError, BindingResult};
use crate::types::{NativeGeometryPacked, NativeGeometryRect, NativeGeometrySides};

/// The number of the format, which a reader checks before anything else.
const VERSION: u32 = 2;

pub(super) const PLACEMENT_WORDS: usize = 37;
pub(super) const FRAME_WORDS: usize = 22;
pub(super) const HIT_REGION_WORDS: usize = 34;

/// What a record says of a placement.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct PlacementFacts {
    pub(super) own: LocalPlacement,
    pub(super) node: u64,
    pub(super) owner: Option<u64>,
    pub(super) backdrop: bool,
    pub(super) modal_scope: Option<NativeGeometryTarget>,
    pub(super) position: usize,
    /// Its rank in the order of painting.
    pub(super) paint_rank: u32,
}

/// What a record says of a hit region beside its mask.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct RegionFacts {
    pub(super) target: NativeGeometryTarget,
    pub(super) owner: NativeGeometryTarget,
    /// The native nodes of the placement it is over and of the one that owns it.
    pub(super) placed: u64,
    pub(super) placed_owner: u64,
    /// Its rank in the order of painting, in which its position follows.
    pub(super) paint_rank: u32,
    pub(super) position: usize,
    pub(super) backdrop: bool,
    pub(super) modal_scope: Option<NativeGeometryTarget>,
}

type RegionKey = (u64, u64);

impl KeptGeometry {
    /// All of this geometry, to replace whatever the host has.
    pub(crate) fn packed_snapshot(&self) -> BindingResult<NativeGeometryPacked> {
        let regions: Vec<usize> = (0..self.placements.len()).collect();
        let placements = Delta { changed: regions.clone(), ..Delta::default() };
        let regions = Delta { changed: regions, ..Delta::default() };
        let frames = (0..self.placements.frame_count()).collect();
        self.pack(false, &placements, &regions, frames)
    }

    /// What a host that holds `baseline` needs to have this geometry. `None` (send all of it) when
    /// it was shown another session or size, when an entry has no name of its own, or when most
    /// entries it holds would have to be sent again to keep their order.
    pub(crate) fn packed_delta_from(
        &self,
        baseline: &Self,
    ) -> BindingResult<Option<NativeGeometryPacked>> {
        if self.scope != baseline.scope || !self.is_delta_baseline() {
            return Ok(None);
        }
        let nodes = self.placements.same_nodes_until(&baseline.placements);
        let same_names = Arc::ptr_eq(&self.names, &baseline.names);
        let steady = if same_names {
            nodes
        } else {
            let (now, before) = (&self.placements, &baseline.placements);
            nodes.min(self.names.steady_until(now, &baseline.names, before))
        };
        let stretches: Vec<_> = self
            .placements
            .stretches_changed_from(&baseline.placements)
            .into_iter()
            .map(|stretch| stretch.start..stretch.end.min(steady))
            .collect();
        let tail = |side: &Self| -> Vec<u64> {
            (steady..side.placements.len()).filter_map(|at| side.placements.node_at(at)).collect()
        };
        let (before, now) = (tail(baseline), tail(self));
        count_visits(VisitStage::Told, before.len() + now.len());
        let placements =
            delta::from_head(steady, stretches.clone(), (&before, &now), |from, to| {
                self.placement_change(baseline, from, to)
            });
        let same_regions = same_names && before.is_empty() && now.is_empty();
        let regions = if same_regions && self.masks == baseline.masks {
            Some(Delta::default())
        } else {
            self.regions_from(baseline, steady, stretches)
        };
        let (Some(placements), Some(regions)) = (placements, regions) else { return Ok(None) };
        self.pack(true, &placements, &regions, self.frames_from(baseline, nodes)).map(Some)
    }

    /// Whether a host that was sent all of this can be sent what another geometry has otherwise.
    pub(crate) fn is_delta_baseline(&self) -> bool {
        self.names.are_distinct()
    }

    fn pack(
        &self,
        is_delta: bool,
        placements: &Delta<u64>,
        regions: &Delta<RegionKey>,
        frames: Vec<usize>,
    ) -> BindingResult<NativeGeometryPacked> {
        let units = self.placements.units();
        let (cell_width, cell_height) = self.cell.unwrap_or_default();
        let header = vec![
            VERSION,
            is_delta.into(),
            units.columns,
            units.rows,
            cell_width,
            cell_height,
            word(self.placements.frame_count()),
        ];
        let mut packed = NativeGeometryPacked {
            header,
            placements: Vec::with_capacity(placements.changed.len() * PLACEMENT_WORDS),
            frames: Vec::with_capacity(frames.len() * FRAME_WORDS),
            hit_regions: Vec::with_capacity(regions.changed.len() * HIT_REGION_WORDS),
            shifts: placements.runs.iter().flat_map(shift_words).collect(),
            removed_placements: placements.removed.iter().flat_map(|node| id(*node)).collect(),
            ..NativeGeometryPacked::default()
        };
        for facts in placements.changed.iter().filter_map(|index| self.placement_facts(*index)) {
            pack_placement(&mut packed.placements, &facts);
            pack_scroll_style(&mut packed.scroll_styles, &facts.own);
        }
        for index in &regions.changed {
            let Some(facts) = self.region_facts(*index) else { continue };
            let mask = self.masks.get(index);
            pack_region(&mut packed.hit_regions, &mut packed.masks, &facts, mask)?;
        }
        for (target, owner) in &regions.removed {
            packed.removed_hit_regions.extend(id(*target));
            packed.removed_hit_regions.extend(id(*owner));
        }
        for index in frames {
            let Some(frame) = self.placements.local_frame(index) else { continue };
            let anchor = frame.opener.filter(|_| frame.is_port).and_then(|node| self.anchor(node));
            pack_frame(&mut packed.frames, index, &frame, anchor.as_ref());
        }
        self.pack_view(&mut packed);
        Ok(packed)
    }

    /// What shows, which every message has all of.
    fn pack_view(&self, packed: &mut NativeGeometryPacked) {
        let node = |index| self.placements.local_at(index).map(|own| own.id);
        for index in self.shown() {
            let Some(node) = node(index) else { continue };
            packed.in_view.extend(id(node));
            for part in self.parts_over(index).iter().flatten() {
                packed.hit_region_parts.extend(id(node));
                push_rect(&mut packed.hit_region_parts, Some(part));
                packed.hit_region_parts.push(0);
            }
        }
        for (index, pixels) in &self.half_rows {
            let Some(node) = node(*index) else { continue };
            packed.half_rows.extend(id(node));
            packed.half_rows.push(signed(*pixels));
        }
    }

    /// The parts of the hit region over the placement at `index`, when it has any.
    fn parts_over(&self, index: usize) -> Option<Vec<NativeGeometryRect>> {
        let own = self.placements.local_at(index)?;
        let Ends { target, .. } = self.ends(index, &own)?;
        self.inline_parts(target)?;
        self.hit_region(index)?.parts
    }

    fn placement_facts(&self, index: usize) -> Option<PlacementFacts> {
        let own = self.placements.local_at(index)?;
        Some(PlacementFacts {
            own,
            node: self.names.node(&own),
            owner: own.owner_id.map(|owner| self.name_of(owner)),
            backdrop: self.names.is_backdrop(&own),
            modal_scope: self.modal_scope(index),
            position: index,
            paint_rank: self.names.paint_rank(&self.placements, index),
        })
    }

    /// How the placement at `to` compares with that at `from` of `baseline`.
    fn placement_change(&self, baseline: &Self, from: usize, to: usize) -> Change {
        count_visits(VisitStage::Told, 1);
        let (Some(before), Some(now)) = (baseline.placement_facts(from), self.placement_facts(to))
        else {
            return Change::Other;
        };
        if before == now {
            return Change::Same;
        }
        let by = now
            .own
            .rect
            .x
            .checked_sub(before.own.rect.x)
            .zip(now.own.rect.y.checked_sub(before.own.rect.y));
        // A run tells the host to move all three rectangles, so they have to have moved alike.
        let moved = by.filter(|by| {
            moved(&before.own, *by).is_some_and(|own| PlacementFacts { own, ..before } == now)
        });
        moved.map_or(Change::Other, Change::Moved)
    }

    fn region_facts(&self, index: usize) -> Option<RegionFacts> {
        let own = self.placements.local_at(index)?;
        let Ends { target: at, owner: owner_at } = self.ends(index, &own)?;
        let target = self.target_at(at)?;
        Some(RegionFacts {
            target,
            owner: if self.is_bound(owner_at) { self.target_at(owner_at)? } else { target },
            placed: own.id,
            placed_owner: self.placements.local_at(owner_at)?.id,
            paint_rank: self.names.paint_rank(&self.placements, index),
            position: index,
            backdrop: self.names.is_backdrop(&own),
            modal_scope: self.modal_scope(index).or_else(|| self.modal_scope(at)),
        })
    }

    /// The positions from `start` on of the placements with hit regions, and the key of each region.
    fn region_keys(&self, start: usize) -> (Vec<usize>, Vec<RegionKey>) {
        let keys = (start..self.placements.len()).filter_map(|index| {
            let own = self.placements.local_at(index)?;
            let Ends { target, owner } = self.ends(index, &own)?;
            let owner = if self.is_bound(owner) { owner } else { target };
            Some((index, (self.placements.node_at(target)?, self.placements.node_at(owner)?)))
        });
        keys.unzip()
    }

    /// The regions over the placements up to `steady` are those of `baseline` in all but
    /// `stretches`.
    fn regions_from(
        &self,
        baseline: &Self,
        steady: usize,
        mut stretches: Vec<Range<usize>>,
    ) -> Option<Delta<RegionKey>> {
        let (held, before) = baseline.region_keys(steady);
        let (own, now) = self.region_keys(steady);
        count_visits(VisitStage::Told, before.len() + now.len());
        // A mask is put on after the commit, so the boxes do not tell that it changed.
        let masked = self.masks.keys().chain(baseline.masks.keys()).copied();
        let is_told = |index: &usize| stretches.iter().any(|stretch| stretch.contains(index));
        let masked: BTreeSet<usize> =
            masked.filter(|index| *index < steady && !is_told(index)).collect();
        stretches.extend(masked.into_iter().map(|index| index..index + 1));
        stretches.sort_unstable_by_key(|stretch| stretch.start);
        let position = |list: &[usize], at: usize| {
            at.checked_sub(steady).map_or(Some(at), |behind| list.get(behind).copied())
        };
        let facts = |side: &Self, at: Option<usize>| {
            let index = at?;
            Some((side.region_facts(index)?, side.masks.get(&index).cloned()))
        };
        let mut found = delta::from_head(steady, stretches, (&before, &now), |from, to| {
            count_visits(VisitStage::Told, 1);
            if facts(baseline, position(&held, from)) == facts(self, position(&own, to)) {
                Change::Same
            } else {
                Change::Other
            }
        })?;
        for changed in &mut found.changed {
            *changed = position(&own, *changed)?;
        }
        Some(found)
    }

    /// The numbers, ascending, of the frames that are not as in `baseline` or have another anchor.
    /// Both place the same nodes up to the position `nodes`.
    fn frames_from(&self, baseline: &Self, nodes: usize) -> Vec<usize> {
        let mut changed = self.placements.frames_changed_from(&baseline.placements, nodes);
        let owners = |side: &Self| -> std::collections::BTreeSet<u64> {
            side.placements.scroll_anchors().iter().map(|anchor| anchor.owner_id).collect()
        };
        let owners = owners(self).into_iter().chain(owners(baseline));
        for owner in owners.filter(|owner| self.anchor(*owner) != baseline.anchor(*owner)) {
            changed.extend(self.placements.ports_of(owner));
        }
        changed.sort_unstable();
        changed.dedup();
        changed
    }
}

/// `own` where a run that moves by `by` puts it.
fn moved(own: &LocalPlacement, by: (i32, i32)) -> Option<LocalPlacement> {
    let moved = |rect: LayoutRect| {
        Some(LayoutRect { x: rect.x.checked_add(by.0)?, y: rect.y.checked_add(by.1)?, ..rect })
    };
    let clip = match own.clip {
        LocalClip::Rect(rect) => LocalClip::Rect(moved(rect)?),
        clip => clip,
    };
    Some(LocalPlacement {
        rect: moved(own.rect)?,
        content_rect: moved(own.content_rect)?,
        clip,
        ..*own
    })
}

pub(super) fn pack_placement(words: &mut Vec<u32>, facts: &PlacementFacts) {
    let PlacementFacts { own, node, owner, backdrop, modal_scope, position, paint_rank } = facts;
    let (is_rect, is_nothing, clip) = clip_words(own.clip);
    words.push(
        flag(0, owner.is_some())
            | flag(1, own.owner_id.is_some())
            | flag(2, is_rect)
            | flag(3, is_nothing)
            | flag(4, own.is_overlay)
            | flag(5, *backdrop)
            | flag(6, modal_scope.is_some())
            | flag(7, own.port != 0),
    );
    for value in [*node, own.generation, owner.unwrap_or(0), own.id, own.owner_id.unwrap_or(0)] {
        words.extend(id(value));
    }
    words.push(word(own.frame));
    words.extend(rect_words(own.rect));
    words.extend(rect_words(own.content_rect));
    words.extend(clip);
    let LayoutSize { width, height } = own.scroll_extent;
    words.extend([width, height, signed(own.z_index), word(*position)]);
    push_target(words, modal_scope.as_ref());
    words.extend([word(own.port), *paint_rank, 0]);
}

pub(super) fn pack_scroll_style(words: &mut Vec<u32>, own: &LocalPlacement) {
    let (margin, padding) = (scroll_margin(own), scroll_padding(own));
    let locked = scroll_locked(own);
    if margin.is_none() && padding.is_none() && locked.is_none() {
        return;
    }
    let locked = locked.unwrap_or_default();
    words.extend(id(own.id));
    words.push(flag(0, locked.columns) | flag(1, locked.rows));
    for sides in [margin, padding] {
        let NativeGeometrySides { top, right, bottom, left } = sides.unwrap_or_default();
        words.extend([top, right, bottom, left].map(signed));
    }
}

pub(super) fn pack_frame(
    words: &mut Vec<u32>,
    index: usize,
    frame: &LocalFrame,
    anchor: Option<&NativeGeometryVisibleChildAnchor>,
) {
    let (is_rect, is_nothing, clip) = clip_words(frame.clip);
    words.extend([word(index), word(frame.parent)]);
    words.extend(id(frame.opener.unwrap_or(0)));
    words.push(flag(0, is_rect) | flag(1, is_nothing) | flag(2, anchor.is_some()));
    words.extend([signed(frame.shift.0), signed(frame.shift.1)]);
    words.extend(clip);
    words.extend([frame.scroll_offset.columns, frame.scroll_offset.rows]);
    push_target(words, anchor.map(|anchor| &anchor.child));
    words.extend([
        anchor.map_or(0, |anchor| anchor.intra_child_row),
        anchor.map_or(0, |anchor| anchor.viewport_row),
        0,
    ]);
}

pub(super) fn pack_region(
    words: &mut Vec<u32>,
    masks: &mut Vec<u8>,
    facts: &RegionFacts,
    mask: Option<&NativeGeometryMask>,
) -> BindingResult<()> {
    // Bits 3 and 4, for a region that takes no pointer and a disabled one, are never set: what
    // takes the pointer is decided here, and the host is not asked.
    words.push(
        flag(0, true)
            | flag(1, facts.backdrop)
            | flag(2, facts.modal_scope.is_some())
            | flag(5, mask.is_some()),
    );
    push_target(words, Some(&facts.target));
    push_target(words, Some(&facts.owner));
    words.extend(id(facts.placed));
    words.extend(id(facts.placed_owner));
    words.push(facts.paint_rank);
    push_target(words, facts.modal_scope.as_ref());
    push_rect(words, mask.map(|mask| &mask.bounds));
    words.push(mask.map_or(0, |mask| mask.depth));
    let generation = mask.map_or(Ok(0), |mask| mask.shape_generation.parse::<u64>());
    words.extend(id(generation.map_err(|cause| {
        BindingError::internal("native hit mask shape generation is no unsigned 64-bit integer")
            .with_source(&cause)
    })?));
    let bytes = mask.map_or(&[][..], |mask| mask.data.as_slice());
    let count = u32::try_from(bytes.len())
        .map_err(|_| BindingError::internal("native hit region rounded mask is too large"))?;
    words.extend([count, word(facts.position), 0]);
    masks.extend_from_slice(bytes);
    Ok(())
}

/// Whether the clip is a rectangle, whether it lets nothing through, and the rectangle.
const fn clip_words(clip: LocalClip) -> (bool, bool, [u32; 4]) {
    match clip {
        LocalClip::Everywhere => (false, false, [0; 4]),
        LocalClip::Rect(rect) => (true, false, rect_words(rect)),
        LocalClip::Nothing => (false, true, [0; 4]),
    }
}

fn shift_words(run: &ShiftRun) -> [u32; 4] {
    [word(run.start), word(run.count), signed(run.by.0), signed(run.by.1)]
}

fn flag(bit: u32, set: bool) -> u32 {
    u32::from(set) << bit
}

/// A position or count, which the limits of a layout keep far below the range of a word.
fn word(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

const fn signed(value: i32) -> u32 {
    value.cast_unsigned()
}

/// The low and the high word of `value`.
const fn id(value: u64) -> [u32; 2] {
    let [b0, b1, b2, b3, b4, b5, b6, b7] = value.to_le_bytes();
    [u32::from_le_bytes([b0, b1, b2, b3]), u32::from_le_bytes([b4, b5, b6, b7])]
}

fn push_target(words: &mut Vec<u32>, target: Option<&NativeGeometryTarget>) {
    let NativeGeometryTarget { node, generation, native_node } =
        target.copied().unwrap_or(NativeGeometryTarget {
            node: NativeId(0),
            generation: NativeId(0),
            native_node: NativeId(0),
        });
    for value in [node, generation, native_node] {
        words.extend(id(value.get()));
    }
}

const fn rect_words(rect: LayoutRect) -> [u32; 4] {
    [signed(rect.x), signed(rect.y), rect.width, rect.height]
}

fn push_rect(words: &mut Vec<u32>, rect: Option<&NativeGeometryRect>) {
    words.extend(
        rect.map_or([0; 4], |rect| {
            [signed(rect.column), signed(rect.row), rect.width, rect.height]
        }),
    );
}
