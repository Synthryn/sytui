use super::context::SolveContext;
use super::helpers::{
    cross_gap, cross_margins, effective_cross_align, main_gap, main_margins_oriented,
    node_is_wrapped,
};
use super::limits::LayoutError;
use super::measurement::{IntrinsicBaseKey, IntrinsicConstraints, IntrinsicMeasurementKey};
use super::model::{
    LayoutAlign, LayoutAxis, LayoutJustify, LayoutLength, LayoutNode, LayoutSize,
    PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use super::rat::{Rat, clamp, quantize};
use super::types::{CrossExtent, ResolvedLength, SizeRat};

impl SolveContext<'_, '_> {
    #[expect(
        clippy::too_many_lines,
        reason = "Intrinsic sizing keeps the bounded cache and recursion policy in one path."
    )]
    pub(crate) fn intrinsic_size(
        &mut self,
        node: &LayoutNode,
        constraints: IntrinsicConstraints,
        depth: usize,
    ) -> Result<SizeRat, LayoutError> {
        if depth >= self.measurement_cache.limits().max_depth {
            return Err(LayoutError::limit(
                "intrinsic measurement depth",
                depth + 1,
                self.measurement_cache.limits().max_depth,
            ));
        }
        self.measurement_visits = self.measurement_visits.saturating_add(1);
        self.measurement_cache.record_visit();
        if self.measurement_visits > self.measurement_cache.limits().max_visits {
            return Err(LayoutError::limit(
                "intrinsic measurement visits",
                self.measurement_visits,
                self.measurement_cache.limits().max_visits,
            ));
        }
        let subtree_fingerprint = self
            .subtree_fingerprints
            .get(&(node.id, node.generation))
            .copied()
            .ok_or_else(|| LayoutError::invalid("layout subtree fingerprint is missing"))?;
        let key = IntrinsicMeasurementKey::from_node(node, constraints, subtree_fingerprint);
        if let Some(cached) = self.measurement_cache.get(&key) {
            return Ok(SizeRat {
                width: Rat::integer(cached.width),
                height: Rat::integer(cached.height),
            });
        }
        let base_key = IntrinsicBaseKey::from_node(node, constraints, subtree_fingerprint);
        if let Some(base) = self.base_measurements.get(&base_key).copied() {
            self.measurement_cache.insert(
                &key,
                Self::cache_value(base)?,
                node.children.len().saturating_add(1),
            );
            return Ok(base);
        }
        let measured = if let Some(intrinsic) = node.intrinsic {
            SizeRat { width: Rat::integer(intrinsic.width), height: Rat::integer(intrinsic.height) }
        } else if node.children.is_empty() {
            SizeRat { width: Rat::zero(), height: Rat::zero() }
        } else if node_is_wrapped(node) {
            self.intrinsic_wrap_size(node, constraints, depth)?
        } else {
            let mut width = Rat::zero();
            let mut height = Rat::zero();
            let mut cross_extent = CrossExtent::default();
            let main_gap = Rat::integer(main_gap(node, node.direction));
            for (index, child) in
                node.children.iter().filter(|child| child.is_in_flow()).enumerate()
            {
                let child_size = self.intrinsic_size(child, constraints, depth + 1)?;
                let child_size = intrinsic_child_contribution(child, node.direction, child_size);
                let child_width = child_size
                    .width
                    .add(Rat::integer(child.margin.left))?
                    .add(Rat::integer(child.margin.right))?;
                let child_height = child_size
                    .height
                    .add(Rat::integer(child.margin.top))?
                    .add(Rat::integer(child.margin.bottom))?;
                match node.direction {
                    LayoutAxis::Row => {
                        width = width.add(child_width)?;
                        let align = effective_cross_align(node, child, child.height);
                        let baseline = if align == LayoutAlign::Baseline {
                            baseline_metric(child)?
                        } else {
                            None
                        };
                        cross_extent.include(
                            LayoutAxis::Row,
                            child_size.height,
                            child.margin.top,
                            child.margin.bottom,
                            align,
                            baseline,
                        )?;
                    }
                    LayoutAxis::Column => {
                        width = width.maximum(child_width);
                        height = height.add(child_height)?;
                    }
                }
                if index > 0 {
                    match node.direction {
                        LayoutAxis::Row => width = width.add(main_gap)?,
                        LayoutAxis::Column => height = height.add(main_gap)?,
                    }
                }
            }
            if node.direction == LayoutAxis::Row {
                height = cross_extent.finish(LayoutAxis::Row)?;
            }
            SizeRat { width, height }
        };
        let horizontal = node
            .padding
            .left
            .checked_add(node.padding.right)
            .and_then(|value| value.checked_add(node.border.left))
            .and_then(|value| value.checked_add(node.border.right))
            .ok_or_else(LayoutError::overflow)?;
        let vertical = node
            .padding
            .top
            .checked_add(node.padding.bottom)
            .and_then(|value| value.checked_add(node.border.top))
            .and_then(|value| value.checked_add(node.border.bottom))
            .ok_or_else(LayoutError::overflow)?;
        let result = SizeRat {
            width: measured.width.add(Rat::integer(horizontal))?,
            height: measured.height.add(Rat::integer(vertical))?,
        };
        self.base_measurements.insert(base_key, result);
        self.measurement_cache.insert(
            &key,
            Self::cache_value(result)?,
            node.children.len().saturating_add(1),
        );
        Ok(result)
    }

    pub(crate) fn intrinsic_wrap_size(
        &mut self,
        node: &LayoutNode,
        constraints: IntrinsicConstraints,
        depth: usize,
    ) -> Result<SizeRat, LayoutError> {
        let main_available = match node.direction {
            LayoutAxis::Row => constraints.width,
            LayoutAxis::Column => constraints.height,
        };
        let cross_available = match node.direction {
            LayoutAxis::Row => constraints.height,
            LayoutAxis::Column => constraints.width,
        };
        let main_gap = Rat::integer(main_gap(node, node.direction));
        let cross_gap = Rat::integer(cross_gap(node, node.direction));
        let mut lines: Vec<(Rat, Rat)> = Vec::new();
        let mut line_main = Rat::zero();
        let mut line_cross = CrossExtent::default();
        let mut line_items = 0_usize;
        for child in node.children.iter().filter(|child| child.is_in_flow()) {
            let child_size = self.intrinsic_size(child, constraints, depth + 1)?;
            let (child_main, child_cross, main_length, cross_length, minimum, maximum) =
                match node.direction {
                    LayoutAxis::Row => (
                        child_size.width,
                        child_size.height,
                        child.width,
                        child.height,
                        child.min_width,
                        child.max_width,
                    ),
                    LayoutAxis::Column => (
                        child_size.height,
                        child_size.width,
                        child.height,
                        child.width,
                        child.min_height,
                        child.max_height,
                    ),
                };
            let basis_length =
                if child.flex_basis == LayoutLength::Auto { main_length } else { child.flex_basis };
            let basis = Self::resolve_length(basis_length, main_available, child_main)?.size;
            let main = clamp(basis, Some(minimum.unwrap_or(0)), maximum);
            let cross = if cross_length == LayoutLength::Auto {
                child_cross
            } else {
                Self::resolve_length(cross_length, cross_available, child_cross)?.size
            };
            let (main_before, main_after) =
                main_margins_oriented(child.margin, node.direction, false);
            let (cross_before, cross_after) = cross_margins(child.margin, node.direction);
            let outer_main = main.add(Rat::integer(main_before))?.add(Rat::integer(main_after))?;
            let candidate = if line_items == 0 {
                outer_main
            } else {
                line_main.add(main_gap)?.add(outer_main)?
            };
            if line_items > 0
                && main_available.is_positive()
                && candidate.compare(main_available).is_gt()
            {
                lines.push((line_main, line_cross.finish(node.direction)?));
                line_main = outer_main;
                line_cross = CrossExtent::default();
                line_items = 0;
            } else {
                line_main = candidate;
            }
            let align = effective_cross_align(node, child, cross_length);
            let baseline = if !node.wrap_reverse && align == LayoutAlign::Baseline {
                baseline_metric(child)?
            } else {
                None
            };
            line_cross.include(
                node.direction,
                cross,
                cross_before,
                cross_after,
                align,
                baseline,
            )?;
            line_items = line_items.saturating_add(1);
        }
        if line_items > 0 {
            lines.push((line_main, line_cross.finish(node.direction)?));
        }
        let mut main_extent = Rat::zero();
        let mut cross_extent = Rat::zero();
        for (index, (line_main, line_cross)) in lines.into_iter().enumerate() {
            main_extent = main_extent.maximum(line_main);
            cross_extent = cross_extent.add(line_cross)?;
            if index > 0 {
                cross_extent = cross_extent.add(cross_gap)?;
            }
        }
        Ok(match node.direction {
            LayoutAxis::Row => SizeRat { width: main_extent, height: cross_extent },
            LayoutAxis::Column => SizeRat { width: cross_extent, height: main_extent },
        })
    }

    pub(crate) fn cache_value(size: SizeRat) -> Result<LayoutSize, LayoutError> {
        Ok(LayoutSize {
            width: u32::try_from(quantize(size.width)?).map_err(|_| LayoutError::overflow())?,
            height: u32::try_from(quantize(size.height)?).map_err(|_| LayoutError::overflow())?,
        })
    }

    pub(crate) fn root_dimension(
        length: LayoutLength,
        viewport: u32,
        intrinsic: Rat,
        minimum: Option<u32>,
        maximum: Option<u32>,
    ) -> Result<Rat, LayoutError> {
        let value = match length {
            LayoutLength::Auto => Rat::integer(viewport),
            _ => Self::resolve_length(length, Rat::integer(viewport), intrinsic)?.size,
        };
        Ok(clamp(value, minimum, maximum))
    }

    pub(crate) fn resolve_length(
        length: LayoutLength,
        available: Rat,
        intrinsic: Rat,
    ) -> Result<ResolvedLength, LayoutError> {
        match length {
            LayoutLength::Fixed(value) => Ok(ResolvedLength {
                size: Rat::integer(value),
                grow: Rat::zero(),
                shrink: Rat::zero(),
            }),
            LayoutLength::Percent(value) => Ok(ResolvedLength {
                size: available.multiply(Rat::from_i128(
                    i128::from(value),
                    i128::from(PERCENT_BASIS_POINTS_PER_HUNDRED),
                )?)?,
                grow: Rat::zero(),
                shrink: Rat::zero(),
            }),
            LayoutLength::Auto => {
                Ok(ResolvedLength { size: intrinsic, grow: Rat::zero(), shrink: Rat::zero() })
            }
            LayoutLength::Flex { grow, shrink } => Ok(ResolvedLength {
                size: intrinsic,
                grow: Rat::integer(grow),
                shrink: Rat::integer(shrink),
            }),
        }
    }
}

pub(crate) fn baseline_metric(node: &LayoutNode) -> Result<Option<Rat>, LayoutError> {
    // ponytail: bounded recursive scans are O(n²); cache per-node metrics if
    // large-tree baseline alignment becomes a measured hot path.
    if let Some(baseline) = node.baseline {
        return Ok(Some(Rat::integer(baseline)));
    }
    if node_is_wrapped(node) || node.children.is_empty() {
        return Ok(None);
    }
    if node.reverse
        || !matches!(node.justify, LayoutJustify::Start)
        || (node.direction == LayoutAxis::Row
            && !matches!(
                node.align,
                LayoutAlign::Start | LayoutAlign::Stretch | LayoutAlign::Baseline
            ))
    {
        return Ok(None);
    }
    if node.direction == LayoutAxis::Row
        && node.children.iter().filter(|child| child.is_in_flow()).any(|child| {
            !matches!(
                effective_cross_align(node, child, child.height),
                LayoutAlign::Start | LayoutAlign::Stretch | LayoutAlign::Baseline
            )
        })
    {
        return Ok(None);
    }
    let content_top =
        node.border.top.checked_add(node.padding.top).ok_or_else(LayoutError::overflow)?;
    let mut children = node.children.iter().filter(|child| child.is_in_flow());
    let baseline = match node.direction {
        LayoutAxis::Column => {
            let Some(child) = children.next() else { return Ok(None) };
            baseline_metric(child)?
                .map(|baseline| baseline.add(Rat::integer(child.margin.top)))
                .transpose()?
        }
        LayoutAxis::Row => {
            let mut maximum = None;
            for child in children {
                let Some(baseline) = baseline_metric(child)? else { continue };
                let baseline = baseline.add(Rat::integer(child.margin.top))?;
                maximum = Some(maximum.map_or(baseline, |current: Rat| current.maximum(baseline)));
            }
            maximum
        }
    };
    baseline.map(|baseline| baseline.add(Rat::integer(content_top))).transpose()
}

fn intrinsic_child_contribution(
    child: &LayoutNode,
    direction: LayoutAxis,
    intrinsic: SizeRat,
) -> SizeRat {
    let mut width = child.width;
    let mut height = child.height;
    if child.flex_basis != LayoutLength::Auto {
        match direction {
            LayoutAxis::Row => width = child.flex_basis,
            LayoutAxis::Column => height = child.flex_basis,
        }
    }
    // Contextual lengths remain intrinsic until the containing box is resolved.
    let width = match width {
        LayoutLength::Fixed(value) => Rat::integer(value),
        _ => intrinsic.width,
    };
    let height = match height {
        LayoutLength::Fixed(value) => Rat::integer(value),
        _ => intrinsic.height,
    };
    SizeRat {
        width: clamp(width, child.min_width, child.max_width),
        height: clamp(height, child.min_height, child.max_height),
    }
}
