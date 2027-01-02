//! What a commit knows of a box that its place does not say, and no scroll changes: what the host
//! calls it, whether the host listens to it, and where it ranks in the order of painting.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::num::NonZeroU32;

use sytui_engine::{IdMap, IdSet, LayoutPlacements, VisitStage, count_visits};

use super::super::TargetBinding;
use crate::error::{BindingError, BindingResult};

/// What is known of one placement.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Name {
    /// What the host calls the node.
    pub(crate) node: u64,
    /// Its place in the order the boxes are painted in.
    pub(crate) paint_order: u32,
    /// One past the position of the root of the modal scope it is in.
    modal: Option<NonZeroU32>,
    /// Whether the host binds the node, so that it is a target of the pointer.
    pub(crate) bound: bool,
    /// Whether it is a passive backdrop.
    pub(crate) backdrop: bool,
}

impl Name {
    pub(crate) fn modal(&self) -> Option<usize> {
        usize::try_from(self.modal?.get() - 1).ok()
    }
}

/// The names of the placements of one layout, by position.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Names {
    entries: Vec<Name>,
    /// Whether the host calls a node anything but its native number.
    renamed: bool,
    /// The root of the modal scope on top, by position.
    top_scope: Option<usize>,
    /// Whether two hit regions have the same target and owner, which then name neither.
    repeats_region: bool,
}

/// The overlays of a layout by number, behind the boxes of the page.
struct Overlays(IdMap<u64, usize>);

impl Overlays {
    fn of(placements: &LayoutPlacements) -> Self {
        Self(
            (0..placements.len())
                .rev()
                .map_while(|index| {
                    let placement = placements.local_at(index)?;
                    placement.is_overlay.then_some((placement.id, index))
                })
                .collect(),
        )
    }

    /// The position of the placement with the number `id`, be it of a node or of an overlay.
    fn find(&self, placements: &LayoutPlacements, id: u64) -> Option<usize> {
        self.0.get(&id).copied().or_else(|| placements.index_of(id))
    }
}

impl Names {
    /// The names of `placements` under `bindings`. `paint_levels` holds the level the engine paints
    /// each box at, by position.
    ///
    /// The host derives bindings from the last frame it was shown, so they can name a node that
    /// this layout does not place, or an older generation of one it does. Such a binding has
    /// nothing to bind and is left out.
    pub(crate) fn of(
        placements: &LayoutPlacements,
        bindings: &[TargetBinding],
        backdrops: &BTreeSet<u64>,
        paint_levels: &[i32],
    ) -> BindingResult<Self> {
        count_visits(VisitStage::Names, placements.len());
        let overlays = Overlays::of(placements);
        let scopes = modal_scopes(placements, &overlays, backdrops)?;
        let mut entries = (0..placements.len())
            .filter_map(|index| {
                let id = placements.local_at(index)?.id;
                let modal = scopes.get(&index).copied().map(one_past).transpose();
                Some(modal.map(|modal| Name {
                    node: id,
                    paint_order: 0,
                    modal: modal.flatten(),
                    bound: false,
                    backdrop: !backdrops.is_empty() && backdrops.contains(&id),
                }))
            })
            .collect::<BindingResult<Vec<_>>>()?;
        rank(placements, &mut entries, paint_levels)?;
        let renamed = bind(placements, &overlays, &mut entries, bindings)?;
        let top_scope = top_scope(placements, &entries);
        let repeats_region = repeats_region(placements, &overlays, &entries);
        Ok(Self { entries, renamed, top_scope, repeats_region })
    }

    pub(crate) fn get(&self, index: usize) -> Option<&Name> {
        self.entries.get(index)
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

    pub(super) const fn resident_bytes(&self) -> usize {
        self.entries.capacity().saturating_mul(size_of::<Name>())
    }
}

fn one_past(index: usize) -> BindingResult<Option<NonZeroU32>> {
    let number = u32::try_from(index).ok().and_then(|index| index.checked_add(1));
    number
        .map(NonZeroU32::new)
        .ok_or_else(|| BindingError::internal("native layout has more placements than numbers"))
}

/// Gives each placement its place in the order of painting. The overlay layer, the modal group and
/// the backdrop outrank the CSS stacking level, which with the source order is the order the
/// painter stacks the boxes in.
// shortcut: a stacking context's own text ranks with its box, under its negative
// z-index children; upgrade when a region can rank its text apart from its box.
fn rank(
    placements: &LayoutPlacements,
    entries: &mut [Name],
    paint_levels: &[i32],
) -> BindingResult<()> {
    let mut groups: IdMap<u32, u32> = IdMap::default();
    for (order, name) in (0_u32..).zip(&*entries) {
        if let Some(scope) = name.modal {
            groups.entry(scope.get()).or_insert(order);
        }
    }
    let mut sequence: Vec<_> = (0_u32..)
        .zip(&*entries)
        .enumerate()
        .filter_map(|(index, (order, name))| {
            let layer = placements.local_at(index)?.z_index;
            let group = name.modal.and_then(|scope| groups.get(&scope.get()).copied());
            let level = paint_levels.get(index).copied().unwrap_or(0);
            let group = if layer == 2 { group.unwrap_or(order) } else { 0 };
            Some((layer, group, !name.backdrop, level, order))
        })
        .collect();
    sequence.sort_unstable();
    for (rank, (.., order)) in (0_u32..).zip(sequence) {
        let name = usize::try_from(order).ok().and_then(|index| entries.get_mut(index));
        name.ok_or_else(|| BindingError::internal("native paint order names no placement"))?
            .paint_order = rank;
    }
    Ok(())
}

/// Gives the bound placements the names of the host; whether any differs from the native one.
fn bind(
    placements: &LayoutPlacements,
    overlays: &Overlays,
    entries: &mut [Name],
    bindings: &[TargetBinding],
) -> BindingResult<bool> {
    let mut renamed = false;
    for binding in bindings {
        let Some(index) = overlays.find(placements, binding.native_node) else { continue };
        let is_current = placements
            .local_at(index)
            .is_some_and(|placement| placement.generation == binding.generation);
        let Some(name) = entries.get_mut(index).filter(|_| is_current) else { continue };
        if name.bound {
            return Err(BindingError::invalid_input(
                "native target bindings contain duplicate native nodes",
            ));
        }
        renamed |= binding.public_node != binding.native_node;
        (name.node, name.bound) = (binding.public_node, true);
    }
    // Native numbers are distinct by themselves.
    if renamed {
        let mut known = IdSet::default();
        if !entries.iter().all(|name| known.insert(name.node)) {
            return Err(BindingError::invalid_input(
                "native target bindings produce duplicate public nodes",
            ));
        }
    }
    Ok(renamed)
}

/// The root of the modal scope of the topmost overlay that has one and is no backdrop.
fn top_scope(placements: &LayoutPlacements, entries: &[Name]) -> Option<usize> {
    let scoped = entries.iter().enumerate().filter_map(|(index, name)| {
        let scope = name.modal()?;
        let placement = placements.local_at(index)?;
        (placement.is_overlay && !name.backdrop).then_some((placement.z_index, index, scope))
    });
    scoped.max().map(|(.., scope)| scope)
}

fn repeats_region(placements: &LayoutPlacements, overlays: &Overlays, entries: &[Name]) -> bool {
    let mut targets = HashSet::with_capacity(overlays.0.len());
    overlays.0.iter().any(|(id, index)| {
        if placements.index_of(*id).is_some() {
            return true;
        }
        let owner = placements.local_at(*index).and_then(|overlay| overlay.owner_id);
        let Some(target) = owner.and_then(|owner| placements.index_of(owner)) else { return false };
        if !entries.get(target).is_some_and(|name| name.bound) {
            return false;
        }
        // The region over an overlay has its node as target and owner; that over the node itself
        // has so too where the host does not bind what is around it.
        let around = placements
            .local_at(target)
            .and_then(|node| placements.index_of(node.owner_id?))
            .and_then(|around| entries.get(around));
        !around.is_some_and(|around| around.bound) || !targets.insert(target)
    })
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
