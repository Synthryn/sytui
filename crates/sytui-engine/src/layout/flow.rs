use std::collections::BTreeMap;

use super::context::SolveContext;
use super::helpers::{
    align_content_distribution, baseline_target, cross_gap, distribute_flex, gap_total,
    justify_distribution, main_gap, node_is_wrapped, scroll_axes, track_sum,
};
use super::limits::LayoutError;
use super::model::{
    LayoutAlign, LayoutAxis, LayoutNode, LayoutPlacement, LayoutPosition, LayoutRect,
    LayoutVisibleChildAnchor,
};
use super::paths::node_at_path;
use super::rat::{Rat, clamp, quantize};
use super::types::{
    ChildPlacement, CrossExtent, NodeBox, NodePlacement, ScrollBounds, ScrollGeometry, Track,
};

#[derive(Clone, Copy)]
enum ScrollAnchor {
    End,
    Child(LayoutVisibleChildAnchor),
}

impl SolveContext<'_, '_> {
    #[expect(
        clippy::too_many_arguments,
        clippy::too_many_lines,
        reason = "Placement keeps the bounded flow, scroll, clipping, and containing-block inputs together."
    )]
    pub(crate) fn place_children(
        &mut self,
        node: &LayoutNode,
        origin_x: Rat,
        origin_y: Rat,
        available_width: Rat,
        available_height: Rat,
        child_clip: Option<LayoutRect>,
        absolute_containing_block: NodeBox,
    ) -> Result<ScrollGeometry, LayoutError> {
        if node.children.is_empty() {
            return ScrollGeometry::new(
                available_width,
                available_height,
                node.scroll,
                scroll_axes(node),
            );
        }
        let main_available = match node.direction {
            LayoutAxis::Row => available_width,
            LayoutAxis::Column => available_height,
        };
        let cross_available = match node.direction {
            LayoutAxis::Row => available_height,
            LayoutAxis::Column => available_width,
        };
        let mut tracks = self.build_tracks(node, main_available, cross_available)?;
        let gap = Rat::integer(main_gap(node, node.direction));
        if node_is_wrapped(node) {
            return self.place_wrapped_children(
                node,
                origin_x,
                origin_y,
                available_width,
                available_height,
                main_available,
                cross_available,
                child_clip,
                tracks,
                absolute_containing_block,
            );
        }
        let margins = tracks.iter().try_fold(Rat::zero(), |sum, track| {
            sum.add(Rat::integer(track.main_before))?.add(Rat::integer(track.main_after))
        })?;
        let gaps = if tracks.len() > 1 {
            gap.multiply(Rat::integer(
                u32::try_from(tracks.len() - 1).map_err(|_| LayoutError::overflow())?,
            ))?
        } else {
            Rat::zero()
        };
        distribute_flex(&mut tracks, main_available.subtract(margins)?.subtract(gaps)?)?;
        let baseline_target = baseline_target(node.direction, &tracks, false)?;
        let used = track_sum(&tracks)?.add(margins)?.add(gaps)?;
        let free = main_available.subtract(used)?.maximum(Rat::zero());
        let (leading, between) = justify_distribution(node.justify, free, tracks.len())?;
        let child_count = tracks.len();
        let mut plans = BTreeMap::new();
        let mut bounds = ScrollBounds::new(available_width, available_height);
        let mut cursor = leading;
        for (index, track) in tracks.into_iter().enumerate() {
            let placement = ChildPlacement {
                node,
                origin_x,
                origin_y,
                cross_origin: match node.direction {
                    LayoutAxis::Row => origin_y,
                    LayoutAxis::Column => origin_x,
                },
                cross_available,
                main_available,
                cross_reverse: false,
                baseline_target,
                reverse: node.reverse,
                cursor,
                gap,
                between,
                has_next: index + 1 < child_count,
            };
            let (next_cursor, child_box) = Self::plan_track(&placement, &track)?;
            let child_box =
                Self::relative_node_box(track.child, child_box, available_width, available_height)?;
            bounds.include(&child_box, origin_x, origin_y, &track, node.direction)?;
            plans.insert(track.child.id, child_box);
            cursor = next_cursor;
        }
        for child in &node.children {
            if child.position == LayoutPosition::Absolute && !child.overlay && !child.cell_fallback
            {
                let child_box = self.absolute_node_box(child, absolute_containing_block)?;
                bounds.include_absolute(&child_box, origin_x, origin_y)?;
                plans.insert(child.id, child_box);
            }
        }
        let scroll_geometry = self.scroll_geometry(
            node,
            &plans,
            origin_y,
            available_width,
            available_height,
            bounds,
        )?;
        let child_containing_block = NodeBox {
            x: absolute_containing_block
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?,
            y: absolute_containing_block
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?,
            ..absolute_containing_block
        };
        for child in &node.children {
            if child.cell_fallback {
                self.place_or_reuse(
                    child,
                    NodeBox {
                        x: origin_x,
                        y: origin_y,
                        width: available_width,
                        height: available_height,
                    },
                    NodePlacement {
                        owner_id: Some(node.id),
                        inherited_clip: child_clip,
                        containing_block: None,
                    },
                )?;
                continue;
            }
            if child.overlay {
                self.place_overlay_root(child, node.id)?;
                continue;
            }
            let Some(node_box) = plans.get(&child.id).copied() else { continue };
            let child_x = node_box
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?;
            let child_y = node_box
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?;
            self.place_or_reuse(
                child,
                NodeBox { x: child_x, y: child_y, width: node_box.width, height: node_box.height },
                NodePlacement {
                    owner_id: Some(node.id),
                    inherited_clip: child_clip,
                    containing_block: Some(child_containing_block),
                },
            )?;
        }
        Ok(scroll_geometry)
    }

    #[expect(
        clippy::too_many_arguments,
        clippy::too_many_lines,
        reason = "Wrapped placement receives one immutable solve context and its bounded geometry inputs."
    )]
    pub(crate) fn place_wrapped_children(
        &mut self,
        node: &LayoutNode,
        origin_x: Rat,
        origin_y: Rat,
        available_width: Rat,
        available_height: Rat,
        main_available: Rat,
        cross_available: Rat,
        child_clip: Option<LayoutRect>,
        tracks: Vec<Track<'_>>,
        absolute_containing_block: NodeBox,
    ) -> Result<ScrollGeometry, LayoutError> {
        let main_gap = Rat::integer(main_gap(node, node.direction));
        let cross_gap = Rat::integer(cross_gap(node, node.direction));
        let mut lines: Vec<Vec<Track<'_>>> = Vec::new();
        let mut line = Vec::new();
        let mut line_used = Rat::zero();
        for track in tracks {
            let outer = Rat::integer(track.main_before)
                .add(track.main)?
                .add(Rat::integer(track.main_after))?;
            let candidate =
                if line.is_empty() { outer } else { line_used.add(main_gap)?.add(outer)? };
            if !line.is_empty()
                && main_available.is_positive()
                && candidate.compare(main_available).is_gt()
            {
                lines.push(line);
                line = Vec::new();
                line_used = Rat::zero();
            }
            line_used =
                if line.is_empty() { outer } else { line_used.add(main_gap)?.add(outer)? };
            line.push(track);
        }
        if !line.is_empty() {
            lines.push(line);
        }

        let mut line_cross_sizes = Vec::with_capacity(lines.len());
        for line in &mut lines {
            let margins = line.iter().try_fold(Rat::zero(), |sum, track| {
                sum.add(Rat::integer(track.main_before))?.add(Rat::integer(track.main_after))
            })?;
            let gaps = gap_total(main_gap, line.len())?;
            distribute_flex(line, main_available.subtract(margins)?.subtract(gaps)?)?;
            let mut cross_extent = CrossExtent::default();
            for track in line.iter() {
                cross_extent.include(
                    node.direction,
                    track.cross,
                    track.cross_before,
                    track.cross_after,
                    track.align,
                    if node.wrap_reverse { None } else { track.baseline },
                )?;
            }
            line_cross_sizes.push(cross_extent.finish(node.direction)?);
        }

        let line_gaps = gap_total(cross_gap, line_cross_sizes.len())?;
        let line_total = line_cross_sizes.iter().try_fold(line_gaps, |sum, size| sum.add(*size))?;
        let free_cross = cross_available.subtract(line_total)?.maximum(Rat::zero());
        let (leading_cross, between_cross, stretch_cross) =
            align_content_distribution(node.align_content, free_cross, line_cross_sizes.len())?;
        if stretch_cross.is_positive() {
            for size in &mut line_cross_sizes {
                *size = size.add(stretch_cross)?;
            }
        }

        let mut plans = BTreeMap::new();
        let mut bounds = ScrollBounds::new(available_width, available_height);
        let mut cross_cursor = if node.wrap_reverse {
            cross_available.subtract(leading_cross)?
        } else {
            leading_cross
        };
        let line_gap = cross_gap.add(between_cross)?;
        for (line, line_cross) in lines.into_iter().zip(line_cross_sizes) {
            let cross_origin = if node.wrap_reverse {
                cross_cursor = cross_cursor.subtract(line_cross)?;
                cross_cursor
            } else {
                cross_cursor
            };
            let line_main = line.iter().try_fold(Rat::zero(), |sum, track| {
                sum.add(Rat::integer(track.main_before))?
                    .add(track.main)?
                    .add(Rat::integer(track.main_after))
            })?;
            let fixed_main_gaps = gap_total(main_gap, line.len())?;
            let free_main =
                main_available.subtract(line_main)?.subtract(fixed_main_gaps)?.maximum(Rat::zero());
            let (leading_main, between_main) =
                justify_distribution(node.justify, free_main, line.len())?;
            let mut cursor = leading_main;
            let line_len = line.len();
            let baseline_target = baseline_target(node.direction, &line, node.wrap_reverse)?;
            for (index, mut track) in line.into_iter().enumerate() {
                if track.cross_auto && track.align == LayoutAlign::Stretch {
                    let stretched = line_cross
                        .subtract(Rat::integer(track.cross_before))?
                        .subtract(Rat::integer(track.cross_after))?
                        .maximum(Rat::zero());
                    let (minimum, maximum) = match node.direction {
                        LayoutAxis::Row => (track.child.min_height, track.child.max_height),
                        LayoutAxis::Column => (track.child.min_width, track.child.max_width),
                    };
                    track.cross = clamp(stretched, minimum, maximum);
                }
                let placement = ChildPlacement {
                    node,
                    origin_x,
                    origin_y,
                    cross_origin,
                    cross_available: line_cross,
                    main_available,
                    cross_reverse: node.wrap_reverse,
                    baseline_target,
                    reverse: node.reverse,
                    cursor,
                    gap: main_gap,
                    between: between_main,
                    has_next: index + 1 < line_len,
                };
                let (next_cursor, child_box) = Self::plan_track(&placement, &track)?;
                let child_box = Self::relative_node_box(
                    track.child,
                    child_box,
                    available_width,
                    available_height,
                )?;
                bounds.include(&child_box, origin_x, origin_y, &track, node.direction)?;
                plans.insert(track.child.id, child_box);
                cursor = next_cursor;
            }
            if node.wrap_reverse {
                cross_cursor = cross_cursor.subtract(line_gap)?;
            } else {
                cross_cursor = cross_cursor.add(line_cross)?.add(line_gap)?;
            }
        }

        for child in &node.children {
            if child.position == LayoutPosition::Absolute && !child.overlay && !child.cell_fallback
            {
                let child_box = self.absolute_node_box(child, absolute_containing_block)?;
                bounds.include_absolute(&child_box, origin_x, origin_y)?;
                plans.insert(child.id, child_box);
            }
        }
        let scroll_geometry = self.scroll_geometry(
            node,
            &plans,
            origin_y,
            available_width,
            available_height,
            bounds,
        )?;
        let child_containing_block = NodeBox {
            x: absolute_containing_block
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?,
            y: absolute_containing_block
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?,
            ..absolute_containing_block
        };
        for child in &node.children {
            if child.cell_fallback {
                self.place_or_reuse(
                    child,
                    NodeBox {
                        x: origin_x,
                        y: origin_y,
                        width: available_width,
                        height: available_height,
                    },
                    NodePlacement {
                        owner_id: Some(node.id),
                        inherited_clip: child_clip,
                        containing_block: None,
                    },
                )?;
                continue;
            }
            if child.overlay {
                self.place_overlay_root(child, node.id)?;
                continue;
            }
            let Some(node_box) = plans.get(&child.id).copied() else { continue };
            let child_x = node_box
                .x
                .subtract(Rat::from_i128(scroll_geometry.leading_x, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.columns))?;
            let child_y = node_box
                .y
                .subtract(Rat::from_i128(scroll_geometry.leading_y, 1)?)?
                .subtract(Rat::integer(scroll_geometry.offset.rows))?;
            self.place_or_reuse(
                child,
                NodeBox { x: child_x, y: child_y, width: node_box.width, height: node_box.height },
                NodePlacement {
                    owner_id: Some(node.id),
                    inherited_clip: child_clip,
                    containing_block: Some(child_containing_block),
                },
            )?;
        }
        Ok(scroll_geometry)
    }

    fn scroll_geometry(
        &self,
        node: &LayoutNode,
        plans: &BTreeMap<u64, NodeBox>,
        origin_y: Rat,
        available_width: Rat,
        available_height: Rat,
        bounds: ScrollBounds,
    ) -> Result<ScrollGeometry, LayoutError> {
        let mut geometry =
            bounds.geometry(node.scroll, available_width, available_height, scroll_axes(node))?;
        if self.scroll_intents.contains(&(node.id, node.generation)) {
            return Ok(geometry);
        }
        // Keep the previous visible child row fixed unless the prior layout was at its end.
        let Some(anchor) = self.previous_scroll_anchor(node) else { return Ok(geometry) };
        let max_rows = geometry.extent.height.saturating_sub(geometry.viewport.height);
        let ScrollAnchor::Child(anchor) = anchor else {
            if node.follow_end {
                geometry.offset.rows = max_rows;
            }
            return Ok(geometry);
        };
        if anchor.owner_id != node.id || anchor.owner_generation != node.generation {
            return Ok(geometry);
        }
        let Some(child) = node.children.iter().find(|child| {
            child.id == anchor.child_id
                && child.generation == anchor.child_generation
                && child.is_in_flow()
        }) else {
            return Ok(geometry);
        };
        let Some(child_box) = plans.get(&child.id).copied() else { return Ok(geometry) };
        let child_rect =
            Self::quantize_rect(child_box.x, child_box.y, child_box.width, child_box.height)?;
        if child_rect.height == 0 {
            return Ok(geometry);
        }
        let leading_y = Rat::from_i128(geometry.leading_y, 1)?;
        let child_top = quantize(child_box.y.subtract(leading_y)?)?;
        let viewport_top = quantize(origin_y)?;
        let child_top = child_top.checked_sub(viewport_top).ok_or_else(LayoutError::overflow)?;
        // A shrunken child cannot retain a row it no longer contains.
        let intra_row = anchor.intra_child_row.min(child_rect.height.saturating_sub(1));
        let rows = child_top
            .checked_add(i128::from(intra_row))
            .and_then(|rows| rows.checked_sub(i128::from(anchor.viewport_row)))
            .ok_or_else(LayoutError::overflow)?;
        geometry.offset.rows = u32::try_from(rows.clamp(0, i128::from(max_rows)))
            .map_err(|_| LayoutError::overflow())?;
        Ok(geometry)
    }

    fn previous_scroll_anchor(&self, node: &LayoutNode) -> Option<ScrollAnchor> {
        let previous = self.previous?;
        let path = previous.node_paths.get(&(node.id, node.generation))?;
        let previous_node = node_at_path(&previous.request.root, path)?;
        if previous_node.scroll.rows != node.scroll.rows || !scroll_axes(node).rows {
            return None;
        }
        let previous_owner = previous_placement(previous, previous_node)?;
        if !previous_owner.scroll_axes.rows {
            return None;
        }
        let old_end =
            previous_owner.scroll_extent.height.saturating_sub(previous_owner.content_rect.height);
        if previous_owner.scroll_offset.rows >= old_end {
            return Some(ScrollAnchor::End);
        }

        previous
            .visible_scroll_anchors
            .binary_search_by_key(&(node.id, node.generation), |anchor| {
                (anchor.owner_id, anchor.owner_generation)
            })
            .ok()
            .and_then(|index| previous.visible_scroll_anchors.get(index))
            .copied()
            .map(ScrollAnchor::Child)
    }
}

pub(super) fn committed_scroll_anchors(
    root: &LayoutNode,
    placements: &[LayoutPlacement],
    overlays: &[super::model::LayoutOverlay],
) -> Result<Vec<LayoutVisibleChildAnchor>, LayoutError> {
    if !placements.iter().any(|placement| !placement.is_overlay && placement.scroll_axes.rows) {
        return Ok(Vec::new());
    }
    let mut placements_by_id = placements
        .iter()
        .filter(|placement| !placement.is_overlay)
        .map(|placement| (placement.id, *placement))
        .collect::<BTreeMap<_, _>>();
    for (projected, overlay) in
        placements.iter().skip(placements.len().saturating_sub(overlays.len())).zip(overlays)
    {
        if overlay.retained_root_id().is_none() {
            continue;
        }
        let owner = placements_by_id
            .get_mut(&overlay.owner_id)
            .ok_or_else(|| LayoutError::invalid("retained scroll projection owner is missing"))?;
        *owner = LayoutPlacement {
            id: owner.id,
            owner_id: owner.owner_id,
            is_overlay: false,
            source_order: owner.source_order,
            ..*projected
        };
    }
    let mut anchors = Vec::new();
    let mut stack = vec![root];
    while let Some(node) = stack.pop() {
        if scroll_axes(node).rows {
            let owner = placements_by_id
                .get(&node.id)
                .copied()
                .filter(|placement| placement.generation == node.generation)
                .ok_or_else(|| LayoutError::invalid("scroll anchor owner placement is missing"))?;
            if owner.scroll_axes.rows {
                if let Some(anchor) = visible_child_anchor(
                    node,
                    owner.content_rect.y,
                    node.children.iter().filter_map(|child| {
                        if !child.is_in_flow() {
                            return None;
                        }
                        let placement = placements_by_id.get(&child.id).copied()?;
                        (placement.generation == child.generation).then_some((child, placement))
                    }),
                ) {
                    anchors.push(anchor);
                }
            }
        }
        stack.extend(node.children.iter().rev());
    }
    // Keep prior-owner lookup logarithmic across independent scroll containers.
    anchors.sort_unstable_by_key(|anchor| (anchor.owner_id, anchor.owner_generation));
    Ok(anchors)
}

fn visible_child_anchor<'a>(
    owner: &LayoutNode,
    viewport_top: i32,
    children: impl Iterator<Item = (&'a LayoutNode, LayoutPlacement)>,
) -> Option<LayoutVisibleChildAnchor> {
    children
        .filter_map(|(child, placement)| {
            if !child.is_in_flow()
                || placement.id != child.id
                || placement.generation != child.generation
                || placement.owner_id != Some(owner.id)
                || placement.is_overlay
                || !placement.visible
                || placement.rect.height == 0
            {
                return None;
            }
            let screen_top = i64::from(placement.rect.y).checked_sub(i64::from(viewport_top))?;
            let visible_bottom = screen_top.checked_add(i64::from(placement.rect.height))?;
            let (priority, distance) = if screen_top <= 0 && visible_bottom > 0 {
                (0, screen_top.saturating_abs())
            } else if screen_top > 0 {
                (1, screen_top)
            } else {
                return None;
            };
            let (intra_child_row, viewport_row) = if screen_top < 0 {
                (u32::try_from(screen_top.saturating_abs()).ok()?, 0)
            } else {
                (0, u32::try_from(screen_top).ok()?)
            };
            Some((
                priority,
                distance,
                placement.source_order,
                LayoutVisibleChildAnchor {
                    owner_id: owner.id,
                    owner_generation: owner.generation,
                    child_id: child.id,
                    child_generation: child.generation,
                    intra_child_row,
                    viewport_row,
                },
            ))
        })
        .min_by_key(|(priority, distance, order, _)| (*priority, *distance, *order))
        .map(|(_, _, _, anchor)| anchor)
}

fn previous_placement(
    snapshot: &super::work::LayoutSnapshot,
    node: &LayoutNode,
) -> Option<LayoutPlacement> {
    let (start, _) = snapshot.placement_ranges.get(&node.id).copied()?;
    let placement = snapshot.result.placements.get(start).copied()?;
    (placement.id == node.id && placement.generation == node.generation && !placement.is_overlay)
        .then_some(placement)
}
