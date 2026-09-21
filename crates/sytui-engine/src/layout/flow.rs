use std::collections::BTreeMap;

use super::context::SolveContext;
use super::helpers::{
    align_content_distribution, baseline_target, cross_gap, distribute_flex, gap_total,
    justify_distribution, main_gap, node_is_wrapped, scroll_axes, track_sum,
};
use super::limits::LayoutError;
use super::model::{LayoutAlign, LayoutAxis, LayoutNode, LayoutPosition, LayoutRect};
use super::rat::{Rat, clamp};
use super::types::{
    ChildPlacement, CrossExtent, NodeBox, NodePlacement, ScrollBounds, ScrollGeometry, Track,
};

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
            if child.position == LayoutPosition::Absolute {
                let child_box = self.absolute_node_box(child, absolute_containing_block)?;
                bounds.include_absolute(&child_box, origin_x, origin_y)?;
                plans.insert(child.id, child_box);
            }
        }
        let scroll_geometry =
            bounds.geometry(node.scroll, available_width, available_height, scroll_axes(node))?;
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
            if child.position == LayoutPosition::Absolute {
                let child_box = self.absolute_node_box(child, absolute_containing_block)?;
                bounds.include_absolute(&child_box, origin_x, origin_y)?;
                plans.insert(child.id, child_box);
            }
        }
        let scroll_geometry =
            bounds.geometry(node.scroll, available_width, available_height, scroll_axes(node))?;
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
}
