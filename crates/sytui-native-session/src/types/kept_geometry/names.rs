//! What a commit knows of a box that its place does not say, and no scroll changes: what the host
//! calls it, whether the host listens to it, and where it ranks in the order of painting.
//!
//! Nothing of it is kept for each box. The bindings are those of the commit, and a box ranks with
//! the stacking context it is in, so a node that comes or goes costs what stacks boxes apart.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::sync::Arc;

use sytui_engine::{
    IdMap, IdSet, LayoutPlacements, LocalPlacement, PaintLevels, VisitStage, count_visits,
};

use super::super::TargetBindings;
use crate::error::{BindingError, BindingResult};

/// The ranks of a box that stacks what is in it apart, and of the ordinary boxes in it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Stack {
    own: u32,
    content: u32,
}

/// The names of the placements of one layout.
#[derive(Debug)]
pub(crate) struct Names {
    bindings: Arc<TargetBindings>,
    backdrops: BTreeSet<u64>,
    /// The overlays by number.
    overlays: Overlays,
    /// The root of the modal scope a placement is in, by position.
    scopes: BTreeMap<usize, usize>,
    /// The rank of what is in no stacking context of the page.
    page: u32,
    stacks: IdMap<u64, Stack>,
    /// The ranks of the overlays, by position.
    raised: BTreeMap<usize, u32>,
    /// Whether the host calls a node anything but its native number.
    renamed: bool,
    /// The root of the modal scope on top, by position.
    top_scope: Option<usize>,
    /// Whether two hit regions have the same target and owner, which then name neither.
    repeats_region: bool,
}

/// The overlays of a layout by number, behind the boxes of the page.
#[derive(Debug, PartialEq, Eq)]
struct Overlays(IdMap<u64, usize>);

impl Overlays {
    fn of(placements: &LayoutPlacements) -> Self {
        let overlays = placements.overlays();
        Self(overlays.filter_map(|index| Some((placements.local_at(index)?.id, index))).collect())
    }

    /// The position of the placement with the number `id`, be it of a node or of an overlay.
    fn find(&self, placements: &LayoutPlacements, id: u64) -> Option<usize> {
        self.0.get(&id).copied().or_else(|| placements.index_of(id))
    }
}

impl Names {
    /// The names of `placements` under `bindings`. `levels` are those the engine paints the boxes
    /// at.
    ///
    /// The host derives bindings from the last frame it was shown, so they can name a node that
    /// this layout does not place, or an older generation of one it does. Such a binding has
    /// nothing to bind and is left out.
    pub(crate) fn of(
        placements: &LayoutPlacements,
        bindings: &Arc<TargetBindings>,
        backdrops: &BTreeSet<u64>,
        levels: &PaintLevels,
    ) -> BindingResult<Self> {
        let overlays = Overlays::of(placements);
        let scopes = modal_scopes(placements, &overlays, backdrops)?;
        let mut names = Self {
            bindings: Arc::clone(bindings),
            backdrops: backdrops.clone(),
            overlays,
            scopes,
            page: 0,
            stacks: IdMap::default(),
            raised: BTreeMap::new(),
            renamed: false,
            top_scope: None,
            repeats_region: false,
        };
        names.rank(placements, levels);
        names.renamed = names.renames(placements)?;
        names.top_scope = names.topmost_scope(placements);
        names.repeats_region = names.finds_region_twice(placements);
        Ok(names)
    }

    /// What the host calls the node of `own`.
    pub(crate) fn node(&self, own: &LocalPlacement) -> u64 {
        if !self.renamed {
            return own.id;
        }
        let binding = self.bindings.of_native(own.id).filter(|_| self.is_bound(own));
        binding.map_or(own.id, |binding| binding.public_node)
    }

    /// Whether the host binds the node of `own`, so that it is a target of the pointer.
    pub(crate) fn is_bound(&self, own: &LocalPlacement) -> bool {
        let is_current =
            |binding: &super::super::TargetBinding| binding.generation == own.generation;
        self.bindings.of_native(own.id).is_some_and(is_current)
            && (own.is_overlay || !self.overlays.0.contains_key(&own.id))
    }

    /// Whether `own` is a passive backdrop.
    pub(crate) fn is_backdrop(&self, own: &LocalPlacement) -> bool {
        self.backdrops.contains(&own.id)
    }

    /// The root of the modal scope that the placement at `index` is in, by position.
    pub(crate) fn modal(&self, index: usize) -> Option<usize> {
        self.scopes.get(&index).copied()
    }

    /// The rank of the placement at `index` in the order of painting. Those of one rank are
    /// painted in the order of their positions.
    pub(crate) fn paint_rank(&self, placements: &LayoutPlacements, index: usize) -> u32 {
        if let Some(rank) = self.raised.get(&index) {
            return *rank;
        }
        if self.stacks.is_empty() {
            return self.page;
        }
        let mut around = Some(index);
        while let Some(at) = around {
            let node = placements.node_at(at);
            if let Some(stack) = node.and_then(|node| self.stacks.get(&node)) {
                return if at == index { stack.own } else { stack.content };
            }
            around = placements.around(at);
        }
        self.page
    }

    pub(crate) const fn are_renamed(&self) -> bool {
        self.renamed
    }

    pub(crate) const fn top_scope(&self) -> Option<usize> {
        self.top_scope
    }

    /// Whether each placement and each hit region has a name of its own, so that a host that was
    /// sent all of them can be sent changes by name.
    pub(crate) const fn are_distinct(&self) -> bool {
        !self.repeats_region
    }

    /// Whether the two say the same of the same placements.
    pub(crate) fn are_those_of(&self, other: &Self) -> bool {
        self.bindings.are_those_of(&other.bindings)
            && self.scopes == other.scopes
            && self.keeps_overlays_of(other)
            && self.page == other.page
            && self.stacks == other.stacks
            && self.repeats_region == other.repeats_region
    }

    /// Whether the two say the same of the same overlays.
    fn keeps_overlays_of(&self, other: &Self) -> bool {
        self.backdrops == other.backdrops
            && self.overlays == other.overlays
            && self.raised == other.raised
    }

    /// The first position from which on these names of `placements` can say something else of a
    /// placement than `before` does, of one with the same node and the same boxes around it in
    /// `placed_before`.
    pub(super) fn steady_until(
        &self,
        placements: &LayoutPlacements,
        before: &Self,
        placed_before: &LayoutPlacements,
    ) -> usize {
        if self.renamed || before.renamed || self.page != before.page {
            return 0;
        }
        let keeps_scopes = self.scopes == before.scopes && self.keeps_overlays_of(before);
        let page = if keeps_scopes { usize::MAX } else { placements.overlays().start };
        // A backdrop can be a box of the page.
        let backdrops = self.backdrops.symmetric_difference(&before.backdrops).copied();
        let roots = |side: &Self| side.scopes.values().copied().collect::<BTreeSet<_>>();
        let roots = roots(self).symmetric_difference(&roots(before)).copied().collect::<Vec<_>>();
        let bound = self.bindings.changed_in(&before.bindings);
        let stacks =
            self.stacks.iter().filter(|(node, stack)| before.stacks.get(node) != Some(stack));
        let gone = before.stacks.keys().filter(|node| !self.stacks.contains_key(node));
        let first = |node: u64| {
            let now = self.overlays.find(placements, node);
            now.into_iter().chain(before.overlays.find(placed_before, node))
        };
        let nodes =
            backdrops.chain(bound).chain(stacks.map(|(node, _)| *node)).chain(gone.copied());
        nodes.flat_map(first).chain(roots).chain([page]).min().unwrap_or(usize::MAX)
    }

    pub(super) fn resident_bytes(&self) -> usize {
        let entry = size_of::<(u64, Stack)>();
        (self.stacks.capacity() + self.overlays.0.capacity() + self.raised.len())
            .saturating_add(self.scopes.len() + self.backdrops.len())
            .saturating_mul(entry)
    }

    /// Ranks the placements in the order of painting. The overlay layer, the modal group and the
    /// backdrop outrank the CSS stacking level, which with the source order is the order the
    /// painter stacks the boxes in.
    // shortcut: a stacking context's own text ranks with its box, under its negative
    // z-index children; upgrade when a region can rank its text apart from its box.
    fn rank(&mut self, placements: &LayoutPlacements, levels: &PaintLevels) {
        const PAGE: (i32, usize, bool) = (0, 0, true);
        let raised: Vec<_> = levels
            .overlays()
            .iter()
            .filter_map(|(index, level)| {
                let own = placements.local_at(*index)?;
                let scope = self.modal(*index).unwrap_or(*index);
                let group = if own.z_index == 2 { scope } else { 0 };
                Some((*index, ((own.z_index, group, !self.is_backdrop(&own)), *level)))
            })
            .collect();
        // A backdrop that is a box of the page is under the others on its level.
        let of_own = |node: u64| (0, 0, !self.backdrops.contains(&node));
        let mut stacks: Vec<_> = levels
            .stacks()
            .map(|(node, own, content)| (node, (of_own(node), own), (PAGE, content)))
            .collect();
        let apart: BTreeSet<u64> = stacks.iter().map(|(node, ..)| *node).collect();
        for node in self.backdrops.iter().filter(|node| !apart.contains(node)) {
            let Some(index) = placements.index_of(*node) else { continue };
            let mut around = placements.around(index);
            let level = loop {
                let Some(at) = around else { break levels.page() };
                let held = placements.node_at(at);
                let stack =
                    stacks.iter().find(|(node, ..)| Some(*node) == held && apart.contains(node));
                if let Some((.., (_, content))) = stack {
                    break *content;
                }
                around = placements.around(at);
            };
            stacks.push((*node, (of_own(*node), level), (PAGE, level)));
        }
        let page = (PAGE, levels.page());
        let mut order: Vec<_> = stacks
            .iter()
            .flat_map(|(_, own, content)| [*own, *content])
            .chain(raised.iter().map(|(_, key)| *key))
            .chain([page])
            .collect();
        order.sort_unstable();
        order.dedup();
        let rank =
            |key| u32::try_from(order.partition_point(|held| *held < key)).unwrap_or(u32::MAX);
        self.page = rank(page);
        self.raised = raised.into_iter().map(|(index, key)| (index, rank(key))).collect();
        self.stacks = stacks
            .into_iter()
            .map(|(node, own, content)| (node, Stack { own: rank(own), content: rank(content) }))
            .collect();
    }

    /// Whether the host calls a node that is placed anything but its native number.
    fn renames(&mut self, placements: &LayoutPlacements) -> BindingResult<bool> {
        // Native numbers are distinct by themselves.
        if !self.bindings.are_renamed() {
            return Ok(false);
        }
        self.renamed = true;
        count_visits(VisitStage::Names, placements.len());
        let (mut renamed, mut known) = (false, IdSet::default());
        for own in (0..placements.len()).filter_map(|index| placements.local_at(index)) {
            let node = self.node(&own);
            renamed |= node != own.id;
            if !known.insert(node) {
                return Err(BindingError::invalid_input(
                    "native target bindings produce duplicate public nodes",
                ));
            }
        }
        Ok(renamed)
    }

    /// The root of the modal scope of the topmost overlay that has one and is no backdrop.
    fn topmost_scope(&self, placements: &LayoutPlacements) -> Option<usize> {
        let scoped = self.overlays.0.values().filter_map(|index| {
            let (own, scope) = (placements.local_at(*index)?, self.modal(*index)?);
            (!self.is_backdrop(&own)).then_some((own.z_index, *index, scope))
        });
        scoped.max().map(|(.., scope)| scope)
    }

    fn finds_region_twice(&self, placements: &LayoutPlacements) -> bool {
        let bound =
            |index: usize| placements.local_at(index).is_some_and(|own| self.is_bound(&own));
        let mut targets = HashSet::with_capacity(self.overlays.0.len());
        self.overlays.0.iter().any(|(id, index)| {
            if placements.index_of(*id).is_some() {
                return true;
            }
            let owner = placements.local_at(*index).and_then(|overlay| overlay.owner_id);
            let Some(target) = owner.and_then(|owner| placements.index_of(owner)) else {
                return false;
            };
            if !bound(target) {
                return false;
            }
            // The region over an overlay has its node as target and owner; that over the node
            // itself has so too where the host does not bind what is around it.
            !placements.around(target).is_some_and(bound) || !targets.insert(target)
        })
    }
}

/// The position of the root of the modal scope each placement is in, by position.
fn modal_scopes(
    placements: &LayoutPlacements,
    overlays: &Overlays,
    backdrops: &BTreeSet<u64>,
) -> BindingResult<BTreeMap<usize, usize>> {
    let invalid = |reason: &str| BindingError::invalid_input(reason.to_owned());
    let mut roots = BTreeSet::new();
    for backdrop in backdrops {
        let backdrop = overlays
            .find(placements, *backdrop)
            .and_then(|index| placements.local_at(index))
            .ok_or_else(|| invalid("native backdrop does not name a layout placement"))?;
        if !backdrop.is_overlay || backdrop.z_index != 2 {
            continue;
        }
        let owner = backdrop
            .owner_id
            .ok_or_else(|| invalid("native modal backdrop has no retained owner"))?;
        let owner = placements
            .index_of(owner)
            .and_then(|index| placements.local_at(index))
            .ok_or_else(|| invalid("native modal backdrop owner is missing"))?;
        let scope = owner
            .owner_id
            .ok_or_else(|| invalid("native modal backdrop is not owned by a modal root"))?;
        let scope = placements
            .index_of(scope)
            .ok_or_else(|| invalid("native modal backdrop scope root is missing"))?;
        if !roots.insert(scope) {
            return Err(invalid("native modal scope has multiple explicit backdrops"));
        }
    }
    let mut scopes: BTreeMap<usize, usize> = roots.iter().map(|root| (*root, *root)).collect();
    for index in overlays.0.values() {
        let Some(overlay) = placements.local_at(*index).filter(|overlay| overlay.z_index == 2)
        else {
            continue;
        };
        let Some(owner) = overlay.owner_id else { continue };
        let root = nearest_root(placements, owner, &roots)
            .ok_or_else(|| invalid("native modal overlay has no explicit backdrop owner"))?;
        scopes.insert(*index, root);
    }
    Ok(scopes)
}

fn nearest_root(
    placements: &LayoutPlacements,
    node: u64,
    roots: &BTreeSet<usize>,
) -> Option<usize> {
    let mut next = placements.index_of(node);
    // A box stands behind the one it is in, so the way up ends.
    while let Some(index) = next {
        if roots.contains(&index) {
            return Some(index);
        }
        next = placements
            .local_at(index)
            .and_then(|placement| placements.index_of(placement.owner_id?))
            .filter(|around| *around < index);
    }
    None
}
