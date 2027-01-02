//! Interaction geometry that follows nodes that came, went or got another binding, from the
//! previous commit's.

use std::{cell::OnceCell, cmp::Ordering};

use sytui_engine::{HalfRows, IdMap, LayoutPlacement, LayoutResult, LayoutVisibleChildAnchor};

use super::super::{
    NativeGeometryHitRegion, NativeGeometryPlacement, NativeGeometryScroll, NativeGeometryTarget,
    NativeGeometryWitness, NativeId, NativeInteractionGeometry, NativePointerEvents, TargetBinding,
};
use super::geometry::{native_geometry_placement, native_geometry_rect, native_pixel_box};
use super::geometry_parts::region_parts;
use super::geometry_patch::{GeometryPatch, anchor_for, anchor_of};

/// The target bindings of a commit beside those of the geometry it may follow.
pub(crate) struct BindingEdit<'a> {
    all: &'a [TargetBinding],
    /// The native nodes whose binding came, went or changed, with the generation bound now.
    changed: IdMap<u64, Option<u64>>,
    generations: OnceCell<IdMap<u64, u64>>,
}

impl<'a> BindingEdit<'a> {
    /// `None` when the bindings differ and a node goes by another public name than its native one:
    /// a geometry that follows another names no node anew.
    pub(crate) fn between(before: &[TargetBinding], after: &'a [TargetBinding]) -> Option<Self> {
        let mut changed = IdMap::default();
        if !std::ptr::eq(before, after) {
            // The bindings that stay keep their order, and those that came follow them.
            let mut rest = after.iter().peekable();
            for held in before {
                if rest.next_if_eq(&held).is_none() {
                    let now = rest.next_if(|next| next.native_node == held.native_node);
                    changed.insert(held.native_node, now.map(|binding| binding.generation));
                }
            }
            changed.extend(rest.map(|binding| (binding.native_node, Some(binding.generation))));
        }
        if !changed.is_empty()
            && after.iter().any(|binding| binding.public_node != binding.native_node)
        {
            return None;
        }
        Some(Self { all: after, changed, generations: OnceCell::new() })
    }

    pub(crate) fn is_same(&self) -> bool {
        self.changed.is_empty()
    }

    fn binds(&self, node: u64, generation: u64) -> bool {
        if let Some(bound) = self.changed.get(&node) {
            return *bound == Some(generation);
        }
        let generations = self.generations.get_or_init(|| {
            self.all.iter().map(|binding| (binding.native_node, binding.generation)).collect()
        });
        generations.get(&node) == Some(&generation)
    }
}

/// Where each placement ranks in the order the boxes are painted in.
fn paint_orders(placements: &[LayoutPlacement], levels: &[i32]) -> Option<Vec<u32>> {
    let key = |index: usize| {
        let placement = &placements[index];
        (placement.z_index, levels.get(index).copied().unwrap_or(0), placement.source_order)
    };
    let mut sequence = (0..placements.len()).collect::<Vec<_>>();
    sequence.sort_by(|left, right| match left.cmp(right) {
        Ordering::Equal => Ordering::Equal,
        _ => key(*left).cmp(&key(*right)),
    });
    let mut orders = vec![0; placements.len()];
    for (order, index) in sequence.into_iter().enumerate() {
        orders[index] = u32::try_from(order).ok()?;
    }
    Some(orders)
}

/// The placements of a layout as the regions over them refer to each other.
struct PlacedTree<'a> {
    layout: &'a LayoutResult,
    paint_orders: Vec<u32>,
}

impl PlacedTree<'_> {
    /// The hit region of the placement at `index`, recorded as `entry`, whose owner is the one at
    /// `owner`; `bound` holds which placements have one.
    fn region(
        &self,
        index: usize,
        owner: usize,
        entry: &NativeGeometryPlacement,
        bound: &[bool],
    ) -> NativeGeometryHitRegion {
        let placements: &[LayoutPlacement] = &self.layout.placements;
        let placement = &placements[index];
        let target = native_target(placement);
        let mut region = NativeGeometryHitRegion {
            target,
            owner: if bound[owner] { native_target(&placements[owner]) } else { target },
            rect: entry.hit_rect(),
            clip_rect: entry.clipped_rect,
            owner_span: placements[owner].clipped_rect.map(native_geometry_rect),
            scroll_offset: NativeGeometryScroll { columns: 0, rows: 0 },
            parts: None,
            visible: placement.visible,
            paint_order: self.paint_orders[index],
            backdrop: false,
            modal_scope: None,
            pointer_events: NativePointerEvents::Auto,
            disabled: false,
            rounded_mask: None,
        };
        region.parts = region_parts(&self.layout.placements, &region);
        region
    }
}

impl NativeInteractionGeometry {
    /// The geometry of `layout` as this one with the placements and hit regions of the nodes that
    /// came, went, moved or got another binding rewritten, or `None` when it shows an overlay or
    /// names a node otherwise than natively: both take the whole assembly.
    ///
    /// The caller guarantees of the nodes both geometries place what [`Self::patched`] asks of
    /// all. `paint_levels` holds the engine's resolved paint level of each placement, and
    /// `index_of` finds the placement of a node.
    pub(crate) fn following(
        &self,
        drawn: (&LayoutResult, Option<&HalfRows<'_>>),
        scroll_anchors: &[LayoutVisibleChildAnchor],
        witness: NativeGeometryWitness,
        bindings: &BindingEdit<'_>,
        paint_levels: &[i32],
        index_of: impl Fn(u64) -> Option<usize>,
    ) -> Option<GeometryPatch> {
        let reported: &[LayoutPlacement] = &drawn.0.placements;
        let anchored = |placement| anchor_of(scroll_anchors, placement).is_some();
        if self.packed.is_some()
            || reported.iter().any(|placement| placement.is_overlay)
            || reported.iter().filter(|placement| anchored(placement)).count()
                != scroll_anchors.len()
        {
            return None;
        }
        let tree =
            PlacedTree { layout: drawn.0, paint_orders: paint_orders(reported, paint_levels)? };
        let held_regions = self.regions_of(reported, &index_of)?;
        let bound = reported
            .iter()
            .zip(&held_regions)
            .map(|(placement, held)| match held {
                Held::Placed { region } if !bindings.changed.contains_key(&placement.id) => {
                    region.is_some()
                }
                _ => bindings.binds(placement.id, placement.generation),
            })
            .collect::<Vec<_>>();

        let mut placements = self.placements.clone();
        placements.truncate(reported.len());
        let mut hit_regions = self.hit_regions.clone();
        let mut moved_regions = Vec::new();
        let mut origins = Vec::with_capacity(self.hit_regions.len());
        // The placement above and those around it: a node follows the one it is in.
        let mut around: Vec<usize> = Vec::new();
        for (index, placement) in reported.iter().enumerate() {
            let owner = match placement.owner_id {
                Some(owner) => {
                    while reported[*around.last()?].id != owner {
                        around.pop();
                    }
                    *around.last()?
                }
                None => index,
            };
            around.push(index);
            let anchor = match anchor_of(scroll_anchors, placement) {
                Some(anchor) => {
                    let child = reported.get(index_of(anchor.child_id)?)?;
                    Some(anchor_for(anchor, native_target(child))?)
                }
                None => None,
            };
            let entry = NativeGeometryPlacement {
                pixel_box: native_pixel_box(drawn, index, placement.rect),
                ..native_geometry_placement(
                    placement,
                    &std::collections::BTreeSet::new(),
                    &std::collections::BTreeMap::new(),
                    reported,
                    anchor,
                )
                .ok()?
            };
            placements.put(index, entry);
            if !bound[index] {
                continue;
            }
            let region = tree.region(index, owner, &entry, &bound);
            let origin = held_regions[index].region().filter(|held| {
                let held = &self.hit_regions[*held];
                held.target == region.target && held.owner == region.owner
            });
            let position = origins.len();
            if origin.is_none_or(|held| self.hit_regions[held] != region) {
                moved_regions.push(position);
            }
            origins.push(origin);
            hit_regions.put(position, region);
        }
        hit_regions.truncate(origins.len());
        Some(GeometryPatch {
            geometry: Self {
                geometry_hash: drawn.0.geometry_hash().to_string(),
                witness,
                active_conditions: drawn.0.active_conditions.clone(),
                placements,
                hit_regions,
                packed: None,
            },
            moved_regions,
            origins: Some(origins),
        })
    }

    /// What this geometry holds of each of the `reported` placements. `None` when its hit regions
    /// do not follow its placements in order.
    fn regions_of(
        &self,
        reported: &[LayoutPlacement],
        index_of: impl Fn(u64) -> Option<usize>,
    ) -> Option<Vec<Held>> {
        let mut held = vec![Held::Absent; reported.len()];
        let mut next_region = 0;
        // Most stand right behind the one before them still.
        let mut next = 0;
        for placement in &self.placements {
            let node = placement.native_node;
            let has_region = self
                .hit_regions
                .get(next_region)
                .is_some_and(|region| region.target.native_node == node);
            let region = has_region.then_some(next_region);
            next_region += usize::from(has_region);
            if placement.node != node {
                return None;
            }
            let is_at = |index: &usize| reported.get(*index).is_some_and(|at| at.id == node.get());
            let index = Some(next).filter(is_at).or_else(|| index_of(node.get()).filter(is_at));
            if let Some(index) = index {
                next = index + 1;
                if reported[index].generation == placement.generation.get() {
                    held[index] = Held::Placed { region };
                }
            }
        }
        (next_region == self.hit_regions.len()).then_some(held)
    }
}

/// What the previous geometry holds of a placement.
#[derive(Clone, Copy)]
enum Held {
    Absent,
    /// Its hit region, when it was bound.
    Placed {
        region: Option<usize>,
    },
}

impl Held {
    const fn region(self) -> Option<usize> {
        match self {
            Self::Placed { region } => region,
            Self::Absent => None,
        }
    }
}

const fn native_target(placement: &LayoutPlacement) -> NativeGeometryTarget {
    NativeGeometryTarget {
        node: NativeId(placement.id),
        generation: NativeId(placement.generation),
        native_node: NativeId(placement.id),
    }
}
