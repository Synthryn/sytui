use super::context::SolveContext;
use super::helpers::{
    cross_margins, effective_cross_align, main_margins_oriented, node_is_wrapped, overflow_axes,
};
use super::intrinsic::baseline_metric;
use super::limits::LayoutError;
use super::measurement::IntrinsicConstraints;
use super::model::DEFAULT_FLEX_SHRINK;
use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutLength, LayoutNode, LayoutPosition,
    PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use super::rat::{Rat, clamp, quantize};
use super::types::{ChildPlacement, NodeBox, Track};

impl SolveContext<'_, '_> {
    pub(crate) fn build_tracks<'node>(
        &mut self,
        node: &'node LayoutNode,
        main_available: Rat,
        cross_available: Rat,
    ) -> Result<Vec<Track<'node>>, LayoutError> {
        let mut tracks = Vec::with_capacity(node.children.len());
        let (parent_horizontal, parent_vertical) = overflow_axes(node);
        // A container that scrolls along its main axis lets its children
        // overflow instead of squeezing them to their content minimum (except
        // fractions with an authored minimum, see `fills_container`).
        let parent_scrolls_main = match node.direction {
            LayoutAxis::Row => parent_horizontal,
            LayoutAxis::Column => parent_vertical,
        }
        .contains();
        for child in node.children.iter().filter(|child| child.is_in_flow()) {
            let constraints = match node.direction {
                LayoutAxis::Row => {
                    IntrinsicConstraints { width: main_available, height: cross_available }
                }
                LayoutAxis::Column => {
                    IntrinsicConstraints { width: cross_available, height: main_available }
                }
            };
            let intrinsic = self.intrinsic_size(child, constraints, 0)?;
            let (main_intrinsic, cross_intrinsic, main_length, cross_length, minimum, maximum) =
                match node.direction {
                    LayoutAxis::Row => (
                        intrinsic.width,
                        intrinsic.height,
                        child.width,
                        child.height,
                        child.min_width,
                        child.max_width,
                    ),
                    LayoutAxis::Column => (
                        intrinsic.height,
                        intrinsic.width,
                        child.height,
                        child.width,
                        child.min_height,
                        child.max_height,
                    ),
                };
            let legacy_flex = match main_length {
                LayoutLength::Flex { grow, shrink } => (grow, shrink),
                _ => (0, 0),
            };
            let basis_length = if child.flex_basis == LayoutLength::Auto
                && !matches!(main_length, LayoutLength::Flex { .. })
            {
                main_length
            } else if child.flex_basis != LayoutLength::Auto {
                child.flex_basis
            } else {
                LayoutLength::Auto
            };
            let resolved = Self::resolve_length(basis_length, main_available, main_intrinsic)?;
            let (child_horizontal, child_vertical) = overflow_axes(child);
            let child_scrolls_main = match node.direction {
                LayoutAxis::Row => child_horizontal,
                LayoutAxis::Column => child_vertical,
            }
            .contains();
            let main_minimum = match minimum {
                Some(minimum) => minimum,
                None => {
                    automatic_minimum(main_length, main_intrinsic, maximum, child_scrolls_main)?
                }
            };
            // A fraction with an authored minimum (the CSS `flex: 1; min-height: 0`
            // idiom) opts into filling the scroll container's own size.
            let fills_container =
                matches!(main_length, LayoutLength::Flex { .. }) && minimum.is_some();
            let shrink = if parent_scrolls_main && !fills_container {
                Rat::zero()
            } else if legacy_flex_shrink_applies(main_length, child.flex_shrink) {
                Rat::integer(legacy_flex.1)
            } else {
                Rat::integer(child.flex_shrink)
            };
            let (main_before, main_after) =
                main_margins_oriented(child.margin, node.direction, node.reverse);
            let (cross_before, cross_after) = cross_margins(child.margin, node.direction);
            let available_cross = cross_available
                .subtract(Rat::integer(cross_before))?
                .subtract(Rat::integer(cross_after))?
                .maximum(Rat::zero());
            let align = effective_cross_align(node, child, cross_length);
            let cross_auto = node_is_wrapped(node) && cross_length == LayoutLength::Auto;
            let cross = if cross_auto {
                let (minimum, maximum) = match node.direction {
                    LayoutAxis::Row => (child.min_height, child.max_height),
                    LayoutAxis::Column => (child.min_width, child.max_width),
                };
                clamp(cross_intrinsic, minimum, maximum)
            } else {
                Self::resolve_cross(
                    child,
                    cross_length,
                    available_cross,
                    cross_intrinsic,
                    align,
                    node.direction,
                )?
            };
            let baseline = baseline_metric(child)?;
            tracks.push(Track {
                child,
                main: clamp(resolved.size, Some(main_minimum), maximum),
                cross,
                basis: resolved.size,
                grow: if child.flex_grow == 0 {
                    resolved.grow.maximum(Rat::integer(legacy_flex.0))
                } else {
                    Rat::integer(child.flex_grow)
                },
                shrink,
                main_minimum,
                main_maximum: maximum,
                main_before,
                main_after,
                cross_before,
                cross_after,
                cross_auto,
                align,
                baseline,
            });
        }
        Ok(tracks)
    }

    pub(crate) fn relative_node_box(
        node: &LayoutNode,
        node_box: NodeBox,
        available_width: Rat,
        available_height: Rat,
    ) -> Result<NodeBox, LayoutError> {
        if node.position != LayoutPosition::Relative {
            return Ok(node_box);
        }
        let horizontal = Self::relative_offset(node.inset.left, node.inset.right, available_width)?;
        let vertical = Self::relative_offset(node.inset.top, node.inset.bottom, available_height)?;
        Ok(NodeBox { x: node_box.x.add(horizontal)?, y: node_box.y.add(vertical)?, ..node_box })
    }

    pub(crate) fn relative_offset(
        leading: LayoutInset,
        trailing: LayoutInset,
        basis: Rat,
    ) -> Result<Rat, LayoutError> {
        if let Some(value) = Self::resolve_inset(leading, basis)? {
            return Ok(value);
        }
        if let Some(value) = Self::resolve_inset(trailing, basis)? {
            return Rat::zero().subtract(value);
        }
        Ok(Rat::zero())
    }

    pub(crate) fn absolute_node_box(
        &mut self,
        node: &LayoutNode,
        containing_block: NodeBox,
    ) -> Result<NodeBox, LayoutError> {
        let intrinsic = self.intrinsic_size(
            node,
            IntrinsicConstraints { width: containing_block.width, height: containing_block.height },
            0,
        )?;
        let (x, width) = Self::resolve_position_axis(
            node.inset.left,
            node.inset.right,
            node.width,
            containing_block.width,
            intrinsic.width,
            node.min_width,
            node.max_width,
        )?;
        let (y, height) = Self::resolve_position_axis(
            node.inset.top,
            node.inset.bottom,
            node.height,
            containing_block.height,
            intrinsic.height,
            node.min_height,
            node.max_height,
        )?;
        Ok(NodeBox { x: containing_block.x.add(x)?, y: containing_block.y.add(y)?, width, height })
    }

    pub(crate) fn resolve_position_axis(
        leading: LayoutInset,
        trailing: LayoutInset,
        length: LayoutLength,
        basis: Rat,
        intrinsic: Rat,
        minimum: Option<u32>,
        maximum: Option<u32>,
    ) -> Result<(Rat, Rat), LayoutError> {
        let leading = Self::resolve_inset(leading, basis)?;
        let trailing = Self::resolve_inset(trailing, basis)?;
        let size =
            if matches!(length, LayoutLength::Auto) && leading.is_some() && trailing.is_some() {
                basis
                    .subtract(leading.unwrap_or_else(Rat::zero))?
                    .subtract(trailing.unwrap_or_else(Rat::zero))?
                    .maximum(Rat::zero())
            } else {
                Self::resolve_length(length, basis, intrinsic)?.size
            };
        let size = clamp(size.maximum(Rat::zero()), minimum, maximum);
        let offset = if let Some(leading) = leading {
            leading
        } else if let Some(trailing) = trailing {
            basis.subtract(trailing)?.subtract(size)?
        } else {
            Rat::zero()
        };
        Ok((offset, size))
    }

    pub(crate) fn resolve_inset(
        inset: LayoutInset,
        basis: Rat,
    ) -> Result<Option<Rat>, LayoutError> {
        match inset {
            LayoutInset::Unset | LayoutInset::Auto => Ok(None),
            LayoutInset::Fixed(value) => Ok(Some(Rat::integer(value))),
            LayoutInset::Percent(value) => Ok(Some(basis.multiply(Rat::from_i128(
                i128::from(value),
                i128::from(PERCENT_BASIS_POINTS_PER_HUNDRED),
            )?)?)),
        }
    }

    pub(crate) fn plan_track(
        placement: &ChildPlacement<'_>,
        track: &Track<'_>,
    ) -> Result<(Rat, NodeBox), LayoutError> {
        let ChildPlacement {
            node,
            origin_x,
            origin_y,
            cross_origin,
            cross_available,
            main_available,
            cross_reverse,
            baseline_target,
            reverse,
            mut cursor,
            gap,
            between,
            has_next,
        } = *placement;
        cursor = cursor.add(Rat::integer(track.main_before))?;
        let cross_free = cross_available
            .subtract(Rat::integer(track.cross_before))?
            .subtract(Rat::integer(track.cross_after))?
            .subtract(track.cross)?
            .maximum(Rat::zero());
        let cross_offset = match track.align {
            LayoutAlign::Center => cross_free.divide(Rat::integer(2))?,
            LayoutAlign::End => cross_free,
            LayoutAlign::Baseline if node.direction == LayoutAxis::Row => {
                baseline_target.zip(track.baseline).map_or(Rat::zero(), |(target, baseline)| {
                    target
                        .subtract(Rat::integer(track.cross_before))
                        .and_then(|target| target.subtract(baseline))
                        .map_or(Rat::zero(), |offset| offset.maximum(Rat::zero()))
                })
            }
            _ => Rat::zero(),
        };
        let cross_position = cross_offset.add(Rat::integer(track.cross_before))?;
        let cross_position = if cross_reverse {
            cross_available.subtract(cross_position)?.subtract(track.cross)?
        } else {
            cross_position
        };
        let logical_end = cursor.add(track.main)?;
        let main_origin = match node.direction {
            LayoutAxis::Row => origin_x,
            LayoutAxis::Column => origin_y,
        };
        let (main_start, main_end) = if reverse {
            (
                main_origin.add(main_available.subtract(logical_end)?)?,
                main_origin.add(main_available.subtract(cursor)?)?,
            )
        } else {
            (main_origin.add(cursor)?, main_origin.add(logical_end)?)
        };
        let (child_x, child_y, child_width, child_height) = match node.direction {
            LayoutAxis::Row => (
                main_start,
                cross_origin.add(cross_position)?,
                main_end.subtract(main_start)?,
                track.cross,
            ),
            LayoutAxis::Column => (
                cross_origin.add(cross_position)?,
                main_start,
                track.cross,
                main_end.subtract(main_start)?,
            ),
        };
        cursor = cursor.add(Rat::integer(track.main_after))?.add(track.main)?;
        if has_next {
            cursor = cursor.add(gap)?.add(between)?;
        }
        Ok((cursor, NodeBox { x: child_x, y: child_y, width: child_width, height: child_height }))
    }

    pub(crate) fn resolve_cross(
        child: &LayoutNode,
        length: LayoutLength,
        available: Rat,
        intrinsic: Rat,
        align: LayoutAlign,
        axis: LayoutAxis,
    ) -> Result<Rat, LayoutError> {
        let resolved = Self::resolve_length(length, available, intrinsic)?;
        let size = if length == LayoutLength::Auto && align == LayoutAlign::Stretch {
            available
        } else {
            resolved.size
        };
        let (minimum, maximum) = match axis {
            LayoutAxis::Row => (child.min_height, child.max_height),
            LayoutAxis::Column => (child.min_width, child.max_width),
        };
        Ok(clamp(size, minimum, maximum))
    }
}

/// A fraction length carries its own shrink weight; it applies while the
/// node's `flex-shrink` is still the default of one.
fn legacy_flex_shrink_applies(main_length: LayoutLength, flex_shrink: u32) -> bool {
    matches!(main_length, LayoutLength::Flex { .. }) && flex_shrink == DEFAULT_FLEX_SHRINK
}

/// Automatic minimum main size (CSS `min-size: auto`) in whole cells.
///
/// * A fixed width/height is its own minimum: unlike a browser, which lets it
///   shrink to its content, a terminal UI expects `h-1` or `w-15` to keep its
///   cells next to flexible siblings. An explicit `min-*` lower than the size
///   makes it shrinkable.
/// * Percentage and fraction sizes are the flexible part of a line and have no
///   minimum, so `h-full` yields to its fixed siblings.
/// * Scroll containers have no content minimum.
/// * Every other item (`auto` size, whatever its flex basis) never shrinks
///   below its content.
fn automatic_minimum(
    main_length: LayoutLength,
    content: Rat,
    maximum: Option<u32>,
    scroll_container: bool,
) -> Result<u32, LayoutError> {
    let minimum = match main_length {
        LayoutLength::Fixed(value) => value,
        LayoutLength::Percent(_) | LayoutLength::Flex { .. } => 0,
        LayoutLength::Auto if scroll_container => 0,
        LayoutLength::Auto => u32::try_from(quantize(content.maximum(Rat::zero()))?)
            .map_err(|_| LayoutError::overflow())?,
    };
    Ok(maximum.map_or(minimum, |maximum| minimum.min(maximum)))
}
