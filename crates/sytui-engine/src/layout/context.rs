use std::collections::{BTreeMap, BTreeSet};

use super::helpers::{
    fingerprint_bool, fingerprint_insets, fingerprint_layout_align, fingerprint_layout_axis,
    fingerprint_layout_justify, fingerprint_layout_length, fingerprint_layout_overflow,
    fingerprint_layout_position, fingerprint_option_layout_align,
    fingerprint_option_layout_overflow, fingerprint_option_u32, fingerprint_position_insets,
    fingerprint_u64,
};
use super::limits::LayoutError;
use super::limits::LayoutLimits;
use super::measurement::{IntrinsicBaseKey, IntrinsicMeasurementCache};
use super::model::{
    LayoutCondition, LayoutInset, LayoutInsets, LayoutLength, LayoutNode, LayoutOverlay,
    LayoutOverlayGeometry, LayoutPlacement, LayoutPositionInsets, LayoutRect, LayoutViewport,
    MAX_FLEX_WEIGHT, MAX_PERCENT_BASIS_POINTS,
};
use super::types::{NodeBox, SizeRat, SolveWork};
use super::work::LayoutSnapshot;

pub(crate) struct SolveContext<'cache, 'previous> {
    pub(crate) limits: LayoutLimits,
    pub(crate) viewport: LayoutViewport,
    pub(crate) measurement_cache: &'cache mut IntrinsicMeasurementCache,
    pub(crate) previous: Option<&'previous LayoutSnapshot>,
    pub(crate) dirty_ids: &'previous BTreeSet<u64>,
    pub(crate) scroll_intents: &'previous BTreeSet<(u64, u64)>,
    pub(crate) allow_reuse: bool,
    pub(crate) measurement_visits: usize,
    pub(crate) base_measurements: BTreeMap<IntrinsicBaseKey, SizeRat>,
    pub(crate) subtree_fingerprints: BTreeMap<(u64, u64), u64>,
    pub(crate) subtree_counts: BTreeMap<(u64, u64), usize>,
    pub(crate) subtree_dirty: BTreeMap<(u64, u64), bool>,
    pub(crate) inherited_clips: BTreeMap<u64, Option<LayoutRect>>,
    pub(crate) containing_blocks: BTreeMap<u64, Option<NodeBox>>,
    pub(crate) seen: BTreeSet<u64>,
    pub(crate) node_count: usize,
    pub(crate) placements: Vec<LayoutPlacement>,
    pub(crate) work: SolveWork,
}

impl<'cache, 'previous> SolveContext<'cache, 'previous> {
    pub(crate) fn new(
        limits: LayoutLimits,
        measurement_cache: &'cache mut IntrinsicMeasurementCache,
        viewport: LayoutViewport,
        previous: Option<&'previous LayoutSnapshot>,
        dirty_ids: &'previous BTreeSet<u64>,
        scroll_intents: &'previous BTreeSet<(u64, u64)>,
        allow_reuse: bool,
    ) -> Result<Self, LayoutError> {
        if viewport.columns > limits.max_dimension {
            return Err(LayoutError::limit(
                "viewport columns",
                usize::try_from(viewport.columns).unwrap_or(usize::MAX),
                usize::try_from(limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        if viewport.rows > limits.max_dimension {
            return Err(LayoutError::limit(
                "viewport rows",
                usize::try_from(viewport.rows).unwrap_or(usize::MAX),
                usize::try_from(limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        Ok(Self {
            limits,
            viewport,
            measurement_cache,
            previous,
            dirty_ids,
            scroll_intents,
            allow_reuse,
            measurement_visits: 0,
            base_measurements: BTreeMap::new(),
            subtree_fingerprints: BTreeMap::new(),
            subtree_counts: BTreeMap::new(),
            subtree_dirty: BTreeMap::new(),
            inherited_clips: BTreeMap::new(),
            containing_blocks: BTreeMap::new(),
            seen: BTreeSet::new(),
            node_count: 0,
            placements: Vec::new(),
            work: SolveWork::default(),
        })
    }

    pub(crate) fn validate_node(
        &mut self,
        node: &LayoutNode,
        depth: usize,
    ) -> Result<(), LayoutError> {
        if depth >= self.limits.max_depth {
            return Err(LayoutError::limit("layout depth", depth + 1, self.limits.max_depth));
        }
        if node.id == 0 {
            return Err(LayoutError::invalid("layout node IDs must be non-zero"));
        }
        if node.generation == 0 {
            return Err(LayoutError::invalid("layout node generations must be non-zero"));
        }
        if !self.seen.insert(node.id) {
            return Err(LayoutError::invalid_owned(format!(
                "layout node ID {} is duplicated",
                node.id
            )));
        }
        self.node_count = self.node_count.checked_add(1).ok_or_else(LayoutError::overflow)?;
        if self.node_count > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout node count",
                self.node_count,
                self.limits.max_nodes,
            ));
        }
        self.work.validated_nodes = self.work.validated_nodes.saturating_add(1);
        self.validate_length(node.width)?;
        self.validate_length(node.height)?;
        self.validate_length(node.flex_basis)?;
        self.validate_position_insets(node.inset)?;
        if matches!(node.flex_basis, LayoutLength::Flex { .. }) {
            return Err(LayoutError::invalid(
                "explicit flex basis cannot carry grow or shrink weights",
            ));
        }
        Self::validate_flex_weight(node.flex_grow, "flex grow weight")?;
        Self::validate_flex_weight(node.flex_shrink, "flex shrink weight")?;
        self.validate_bounds(node.min_width, node.max_width, "width")?;
        self.validate_bounds(node.min_height, node.max_height, "height")?;
        self.validate_insets(node.margin)?;
        self.validate_insets(node.padding)?;
        self.validate_insets(node.border)?;
        self.validate_dimension(node.gap, "layout gap")?;
        self.validate_dimension(node.row_gap, "row gap")?;
        self.validate_dimension(node.column_gap, "column gap")?;
        self.validate_dimension(node.scrollbar_width, "scrollbar width")?;
        self.validate_dimension(node.scroll.columns, "horizontal scroll offset")?;
        self.validate_dimension(node.scroll.rows, "vertical scroll offset")?;
        if let Some(intrinsic) = node.intrinsic {
            self.validate_dimension(intrinsic.width, "intrinsic width")?;
            self.validate_dimension(intrinsic.height, "intrinsic height")?;
        }
        if let Some(baseline) = node.baseline {
            self.validate_dimension(baseline, "baseline metric")?;
        }
        for child in &node.children {
            self.validate_node(child, depth + 1)?;
        }
        let fingerprint = self.subtree_fingerprint(node)?;
        let key = (node.id, node.generation);
        let child_count = node.children.iter().try_fold(0_usize, |count, child| {
            let child_key = (child.id, child.generation);
            let child_count = self
                .subtree_counts
                .get(&child_key)
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout subtree count is missing"))?;
            count.checked_add(child_count).ok_or_else(LayoutError::overflow)
        })?;
        let subtree_count = child_count.checked_add(1).ok_or_else(LayoutError::overflow)?;
        let subtree_dirty = self.dirty_ids.contains(&node.id)
            || node.children.iter().any(|child| {
                self.subtree_dirty.get(&(child.id, child.generation)).copied().unwrap_or(true)
            });
        self.subtree_fingerprints.insert(key, fingerprint);
        self.subtree_counts.insert(key, subtree_count);
        self.subtree_dirty.insert(key, subtree_dirty);
        Ok(())
    }

    fn subtree_fingerprint(&self, node: &LayoutNode) -> Result<u64, LayoutError> {
        let mut hash = 14_695_981_039_346_656_037_u64;
        fingerprint_u64(&mut hash, node.id);
        fingerprint_u64(&mut hash, node.generation);
        fingerprint_u64(&mut hash, node.content_revision);
        fingerprint_u64(&mut hash, node.measurement_profile);
        fingerprint_layout_axis(&mut hash, node.direction);
        fingerprint_layout_position(&mut hash, node.position);
        fingerprint_position_insets(&mut hash, node.inset);
        fingerprint_bool(&mut hash, node.reverse);
        fingerprint_bool(&mut hash, node.wrap);
        fingerprint_bool(&mut hash, node.flex_wrap);
        fingerprint_bool(&mut hash, node.wrap_reverse);
        fingerprint_layout_length(&mut hash, node.width);
        fingerprint_layout_length(&mut hash, node.height);
        fingerprint_layout_length(&mut hash, node.flex_basis);
        fingerprint_u64(&mut hash, u64::from(node.flex_grow));
        fingerprint_u64(&mut hash, u64::from(node.flex_shrink));
        fingerprint_option_u32(&mut hash, node.min_width);
        fingerprint_option_u32(&mut hash, node.max_width);
        fingerprint_option_u32(&mut hash, node.min_height);
        fingerprint_option_u32(&mut hash, node.max_height);
        fingerprint_insets(&mut hash, node.margin);
        fingerprint_insets(&mut hash, node.padding);
        fingerprint_insets(&mut hash, node.border);
        fingerprint_u64(&mut hash, u64::from(node.gap));
        fingerprint_u64(&mut hash, u64::from(node.row_gap));
        fingerprint_u64(&mut hash, u64::from(node.column_gap));
        fingerprint_layout_justify(&mut hash, node.justify);
        fingerprint_layout_align(&mut hash, node.align);
        fingerprint_layout_align(&mut hash, node.align_content);
        fingerprint_option_layout_align(&mut hash, node.align_self);
        fingerprint_bool(&mut hash, node.overlay);
        fingerprint_bool(&mut hash, node.cell_fallback);
        fingerprint_layout_overflow(&mut hash, node.overflow);
        fingerprint_option_layout_overflow(&mut hash, node.overflow_x);
        fingerprint_option_layout_overflow(&mut hash, node.overflow_y);
        fingerprint_u64(&mut hash, u64::from(node.scrollbar_width));
        fingerprint_u64(&mut hash, u64::from(node.scroll.columns));
        fingerprint_u64(&mut hash, u64::from(node.scroll.rows));
        match node.intrinsic {
            Some(size) => {
                fingerprint_u64(&mut hash, 1);
                fingerprint_u64(&mut hash, u64::from(size.width));
                fingerprint_u64(&mut hash, u64::from(size.height));
            }
            None => fingerprint_u64(&mut hash, 0),
        }
        fingerprint_option_u32(&mut hash, node.baseline);
        fingerprint_u64(
            &mut hash,
            u64::try_from(node.children.len()).map_err(|_| LayoutError::overflow())?,
        );
        for child in &node.children {
            let child_fingerprint = self
                .subtree_fingerprints
                .get(&(child.id, child.generation))
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout subtree fingerprint is missing"))?;
            fingerprint_u64(&mut hash, child_fingerprint);
        }
        Ok(hash)
    }

    pub(crate) fn validate_conditions(
        &self,
        conditions: &[LayoutCondition],
    ) -> Result<(), LayoutError> {
        let mut names = BTreeSet::new();
        for condition in conditions {
            if condition.name.is_empty() || condition.name.len() > 64 {
                return Err(LayoutError::invalid(
                    "layout condition names must contain 1..=64 bytes",
                ));
            }
            if !names.insert(condition.name.as_str()) {
                return Err(LayoutError::invalid_owned(format!(
                    "layout condition {:?} is duplicated",
                    condition.name
                )));
            }
            self.validate_optional_bound(condition.min_columns, "condition minimum columns")?;
            self.validate_optional_bound(condition.max_columns, "condition maximum columns")?;
            self.validate_optional_bound(condition.min_rows, "condition minimum rows")?;
            self.validate_optional_bound(condition.max_rows, "condition maximum rows")?;
            if let (Some(minimum), Some(maximum)) = (condition.min_columns, condition.max_columns) {
                if minimum > maximum {
                    return Err(LayoutError::invalid(
                        "condition minimum columns cannot exceed maximum columns",
                    ));
                }
            }
            if let (Some(minimum), Some(maximum)) = (condition.min_rows, condition.max_rows) {
                if minimum > maximum {
                    return Err(LayoutError::invalid(
                        "condition minimum rows cannot exceed maximum rows",
                    ));
                }
            }
        }
        Ok(())
    }

    fn validate_optional_bound(&self, value: Option<u32>, label: &str) -> Result<(), LayoutError> {
        if let Some(value) = value {
            self.validate_dimension(value, label)?;
        }
        Ok(())
    }

    pub(crate) fn validate_overlays(&self, overlays: &[LayoutOverlay]) -> Result<(), LayoutError> {
        if overlays.len() > self.limits.max_nodes {
            return Err(LayoutError::limit(
                "layout overlay count",
                overlays.len(),
                self.limits.max_nodes,
            ));
        }
        let mut overlay_ids = BTreeSet::new();
        for overlay in overlays {
            if overlay.id == 0 || self.seen.contains(&overlay.id) {
                return Err(LayoutError::invalid_owned(format!(
                    "overlay ID {} must be non-zero and distinct from nodes",
                    overlay.id
                )));
            }
            if !overlay_ids.insert(overlay.id) {
                return Err(LayoutError::invalid_owned(format!(
                    "overlay ID {} is duplicated",
                    overlay.id
                )));
            }
            if !self.seen.contains(&overlay.owner_id) {
                return Err(LayoutError::invalid_owned(format!(
                    "overlay owner {} does not exist",
                    overlay.owner_id
                )));
            }
            if let LayoutOverlayGeometry::Rectangle { rect, .. } = overlay.geometry {
                self.validate_dimension(rect.width, "overlay width")?;
                self.validate_dimension(rect.height, "overlay height")?;
            }
        }
        Ok(())
    }

    fn validate_length(&self, length: LayoutLength) -> Result<(), LayoutError> {
        match length {
            LayoutLength::Fixed(value) => self.validate_dimension(value, "fixed layout length"),
            LayoutLength::Percent(value) if value <= MAX_PERCENT_BASIS_POINTS => Ok(()),
            LayoutLength::Percent(_) => {
                Err(LayoutError::invalid("layout percentage exceeds 1000%"))
            }
            LayoutLength::Auto => Ok(()),
            LayoutLength::Flex { grow, shrink }
                if grow <= MAX_FLEX_WEIGHT && shrink <= MAX_FLEX_WEIGHT =>
            {
                Ok(())
            }
            LayoutLength::Flex { .. } => Err(LayoutError::invalid("flex weight exceeds the bound")),
        }
    }

    fn validate_flex_weight(value: u32, label: &str) -> Result<(), LayoutError> {
        if value > MAX_FLEX_WEIGHT {
            return Err(LayoutError::invalid_owned(format!(
                "{label} exceeds the bound of {MAX_FLEX_WEIGHT}"
            )));
        }
        Ok(())
    }

    fn validate_bounds(
        &self,
        minimum: Option<u32>,
        maximum: Option<u32>,
        axis: &str,
    ) -> Result<(), LayoutError> {
        if let Some(value) = minimum {
            self.validate_dimension(value, "minimum dimension")?;
        }
        if let Some(value) = maximum {
            self.validate_dimension(value, "maximum dimension")?;
        }
        if let (Some(minimum), Some(maximum)) = (minimum, maximum) {
            if minimum > maximum {
                return Err(LayoutError::invalid_owned(format!(
                    "minimum {axis} cannot exceed maximum {axis}"
                )));
            }
        }
        Ok(())
    }

    fn validate_insets(&self, insets: LayoutInsets) -> Result<(), LayoutError> {
        for value in [insets.top, insets.right, insets.bottom, insets.left] {
            self.validate_dimension(value, "layout inset")?;
        }
        Ok(())
    }

    fn validate_position_insets(&self, insets: LayoutPositionInsets) -> Result<(), LayoutError> {
        for value in [insets.top, insets.right, insets.bottom, insets.left] {
            match value {
                LayoutInset::Fixed(value) => self.validate_dimension(value, "position inset")?,
                LayoutInset::Percent(value) if value <= MAX_PERCENT_BASIS_POINTS => {}
                LayoutInset::Percent(_) => {
                    return Err(LayoutError::invalid("position inset percentage exceeds 1000%"));
                }
                LayoutInset::Auto | LayoutInset::Unset => {}
            }
        }
        Ok(())
    }

    fn validate_dimension(&self, value: u32, label: &str) -> Result<(), LayoutError> {
        if value > self.limits.max_dimension {
            return Err(LayoutError::limit(
                label,
                usize::try_from(value).unwrap_or(usize::MAX),
                usize::try_from(self.limits.max_dimension).unwrap_or(usize::MAX),
            ));
        }
        Ok(())
    }
}
