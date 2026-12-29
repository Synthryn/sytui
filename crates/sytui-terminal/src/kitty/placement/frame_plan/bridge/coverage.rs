//! Which cells a surface paints, so that only those are kept from being hidden under images.

use std::collections::{BTreeMap, BTreeSet};

use super::super::model::{KittyFramePlacement, KittyFramePlan, KittyFrameResource};

/// The cells each placement of a plan paints.
pub(super) struct Coverage<'a> {
    resources: BTreeMap<(u64, u64), &'a KittyFrameResource>,
    cell: (i64, i64),
}

impl<'a> Coverage<'a> {
    pub(super) fn of(plan: &'a KittyFramePlan) -> Self {
        Self {
            resources: plan
                .resources
                .iter()
                .map(|resource| ((resource.id, resource.generation), resource))
                .collect(),
            cell: (
                i64::from(plan.geometry.cell_width.max(1)),
                i64::from(plan.geometry.cell_height.max(1)),
            ),
        }
    }

    /// The cells `placement` paints, as `(column, row)`: those in which its image has a pixel
    /// that is not fully transparent. A scaled or cropped image counts for every cell it spans.
    pub(super) fn painted(
        &self,
        placement: &'a KittyFramePlacement,
    ) -> impl Iterator<Item = (i64, i64)> {
        let resource =
            self.resources.get(&(placement.resource_id, placement.resource_generation)).copied();
        // Pixels can be looked up only where one image pixel lands on one screen pixel.
        let pixels = resource.filter(|resource| {
            placement.crop.is_none()
                && resource.width == placement.destination.width
                && resource.height == placement.destination.height
        });
        let (width, height) = self.cell;
        placement.visible_destination.into_iter().flat_map(move |visible| {
            let (left, top) = (i64::from(visible.x), i64::from(visible.y));
            let (right, bottom) =
                (left + i64::from(visible.width), top + i64::from(visible.height));
            let columns = left.div_euclid(width)..(right + width - 1).div_euclid(width);
            (top.div_euclid(height)..(bottom + height - 1).div_euclid(height))
                .flat_map(move |row| columns.clone().map(move |column| (column, row)))
                .filter(move |&(column, row)| {
                    pixels.is_none_or(|resource| {
                        let origin = (
                            i64::from(placement.destination.x),
                            i64::from(placement.destination.y),
                        );
                        let span = |start: i64, size: i64, low: i64, high: i64, origin: i64| {
                            let from = (start * size).max(low) - origin;
                            let to = ((start + 1) * size).min(high) - origin;
                            (usize::try_from(from).unwrap_or(0), usize::try_from(to).unwrap_or(0))
                        };
                        paints(
                            resource,
                            span(column, width, left, right, origin.0),
                            span(row, height, top, bottom, origin.1),
                        )
                    })
                })
        })
    }
}

/// Whether any pixel of the columns and rows of `resource` shows.
fn paints(resource: &KittyFrameResource, columns: (usize, usize), rows: (usize, usize)) -> bool {
    let stride = resource.width as usize * 4;
    (rows.0..rows.1).any(|row| {
        resource
            .rgba
            .get(row * stride + columns.0 * 4..row * stride + columns.1 * 4)
            .is_some_and(|line| line.as_chunks::<4>().0.iter().any(|pixel| pixel[3] != 0))
    })
}

/// The source orders of the surfaces drawn by cells: `deferred`, and every surface under one of
/// them that paints a cell it paints. Images cover cell backgrounds and text, so a scrim in cells
/// would dim nothing an image shows, and a popover in cells would vanish behind the card below
/// it. Where a surface is transparent, such as inside a frame's ring, it hides nothing.
///
/// A surface goes whole: an admitted band of it would draw its text a second time over the cells.
pub(super) fn with_covered_surfaces(
    plan: &KittyFramePlan,
    mut deferred: BTreeSet<u64>,
) -> BTreeSet<u64> {
    if deferred.is_empty() {
        return deferred;
    }
    let coverage = Coverage::of(plan);
    let mut surfaces = BTreeMap::<(i32, u64), Vec<&KittyFramePlacement>>::new();
    for placement in &plan.placements {
        if placement.visible_destination.is_some() {
            surfaces
                .entry((placement.z_index, placement.engine_source_order()))
                .or_default()
                .push(placement);
        }
    }
    let mut covered = BTreeSet::<(i64, i64)>::new();
    for ((_, order), parts) in surfaces.into_iter().rev() {
        let hidden = deferred.contains(&order)
            || (!covered.is_empty()
                && parts
                    .iter()
                    .any(|part| coverage.painted(part).any(|cell| covered.contains(&cell))));
        if hidden {
            deferred.insert(order);
            for part in parts {
                covered.extend(coverage.painted(part));
            }
        }
    }
    deferred
}
