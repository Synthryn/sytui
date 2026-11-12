//! Incremental mirror of the retained layout tree inside the external CSS layout runtime.
//!
//! The runtime tree is kept across solves. Each solve walks the request once,
//! compares every node's lowered runtime style and leaf measurement context with
//! the mirrored ones, and only touches nodes that differ; the runtime's own
//! per-node cache then recomputes just the dirtied paths. Text and intrinsic
//! leaves are measured through [`IntrinsicMeasurementCache`] so measurement keeps
//! the injected entry, weight, visit and depth budgets.

use std::sync::Arc;

use taffy::geometry::Point;
use taffy::prelude::{
    AlignContent, AlignItems, AvailableSpace, BoxSizing, Dimension, Display, FlexDirection,
    FlexWrap, GridAutoFlow, GridPlacement, JustifyContent, Layout, LengthPercentage,
    LengthPercentageAuto, MaxTrackSizingFunction, MinTrackSizingFunction, NodeId, Position, Rect,
    Size, Style, TaffyTree, TrackSizingFunction,
};
use taffy::style::Overflow;
use taffy::{
    Baselines, GridTemplateComponent, Line, compute_leaf_layout, style_helpers::TaffyGridLine,
};

use super::helpers::IdMap;
use super::limits::LayoutError;
use super::measurement::{IntrinsicMeasurementCache, IntrinsicMeasurementKey};
use super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutJustify, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutPosition, LayoutSize, LayoutViewport, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use super::style::{
    LayoutAspectRatio, LayoutDisplay, LayoutGridBound, LayoutGridLine, LayoutGridTrack, LayoutText,
};
use super::text_flow;

/// Measurement context of one childless runtime node.
#[derive(Clone, Debug, PartialEq)]
struct Leaf {
    id: u64,
    generation: u64,
    depth: usize,
    content_revision: u64,
    profile: u64,
    intrinsic: Option<LayoutSize>,
    baseline: Option<u32>,
    text: Option<LayoutText>,
}

#[derive(Clone, Debug)]
struct Entry {
    node: NodeId,
    generation: u64,
    style: Style,
    leaf: Option<Leaf>,
    kids: Vec<NodeId>,
    epoch: u64,
    /// The shared request leaf this entry mirrors; the same allocation under the same parent
    /// context and depth needs no re-lowering.
    source: Option<Arc<LayoutNode>>,
    parent: ParentContext,
    depth: usize,
}

/// What a node's style depends on in its parent.
#[derive(Clone, Copy, Debug, PartialEq)]
struct ParentContext {
    flex: bool,
    axis: LayoutAxis,
    scrolls_main: bool,
    align: LayoutAlign,
}

const FRAME: ParentContext = ParentContext {
    flex: false,
    axis: LayoutAxis::Column,
    scrolls_main: false,
    align: LayoutAlign::Stretch,
};

/// Integer border box of one node relative to its runtime parent.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SolvedBox {
    pub(crate) x: i64,
    pub(crate) y: i64,
    pub(crate) width: i64,
    pub(crate) height: i64,
    pub(crate) margin: [i64; 4],
}

#[derive(Clone, Debug)]
pub(crate) struct LayoutTree {
    tree: TaffyTree<Leaf>,
    frame: NodeId,
    frame_style: Style,
    frame_kids: Vec<NodeId>,
    entries: IdMap<u64, Entry>,
    epoch: u64,
    overlays: Vec<NodeId>,
}

#[expect(
    clippy::cast_possible_truncation,
    reason = "Layout values are bounded by the admitted dimension limits and rounded first."
)]
fn cells(value: f32) -> i64 {
    value.round() as i64
}

#[expect(
    clippy::cast_precision_loss,
    reason = "Admitted cell counts are far below the exact f32 integer range."
)]
fn float(value: u32) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_precision_loss,
    reason = "Admitted signed cell counts are far below the exact f32 integer range."
)]
fn signed(value: i32) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "Negative and fractional space is clamped before conversion."
)]
fn columns(value: f32) -> usize {
    value.max(0.0).round() as usize
}

fn length(value: u32) -> LengthPercentage {
    LengthPercentage::length(float(value))
}

fn percent(basis_points: u32) -> f32 {
    float(basis_points) / float(PERCENT_BASIS_POINTS_PER_HUNDRED)
}

fn dimension(value: LayoutLength) -> Dimension {
    match value {
        LayoutLength::Fixed(cells) => Dimension::length(float(cells)),
        LayoutLength::Percent(points) => Dimension::percent(percent(points)),
        LayoutLength::Auto | LayoutLength::Flex { .. } => Dimension::auto(),
    }
}

#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "A ratio of two bounded terms is only used as an f32 factor."
)]
fn aspect_ratio(value: LayoutAspectRatio) -> f32 {
    (value.width as f64 / value.height as f64) as f32
}

fn bound(cells: Option<u32>, percent_points: Option<u32>) -> LengthPercentageAuto {
    if let Some(points) = percent_points {
        return LengthPercentageAuto::percent(percent(points));
    }
    cells
        .map_or_else(LengthPercentageAuto::auto, |cells| LengthPercentageAuto::length(float(cells)))
}

fn inset(value: LayoutInset) -> LengthPercentageAuto {
    match value {
        LayoutInset::Unset | LayoutInset::Auto => LengthPercentageAuto::auto(),
        LayoutInset::Fixed(cells) => LengthPercentageAuto::length(float(cells)),
        LayoutInset::Percent(points) => LengthPercentageAuto::percent(percent(points)),
        LayoutInset::Signed(cells) => LengthPercentageAuto::length(signed(cells)),
    }
}

fn margin(fixed: i32, auto: bool) -> LengthPercentageAuto {
    if auto { LengthPercentageAuto::auto() } else { LengthPercentageAuto::length(signed(fixed)) }
}

fn overflow(value: LayoutOverflow) -> Overflow {
    match value {
        LayoutOverflow::Visible => Overflow::Visible,
        LayoutOverflow::Clip => Overflow::Clip,
        LayoutOverflow::Hidden => Overflow::Hidden,
        LayoutOverflow::Scroll => Overflow::Scroll,
    }
}

fn item_alignment(value: LayoutAlign) -> AlignItems {
    match value {
        LayoutAlign::Start => AlignItems::FLEX_START,
        LayoutAlign::Center => AlignItems::CENTER,
        LayoutAlign::End => AlignItems::FLEX_END,
        LayoutAlign::Baseline => AlignItems::BASELINE,
        LayoutAlign::Stretch
        | LayoutAlign::SpaceBetween
        | LayoutAlign::SpaceAround
        | LayoutAlign::SpaceEvenly => AlignItems::STRETCH,
    }
}

fn content_alignment(value: LayoutAlign) -> AlignContent {
    match value {
        LayoutAlign::Start | LayoutAlign::Baseline => AlignContent::FLEX_START,
        LayoutAlign::Center => AlignContent::CENTER,
        LayoutAlign::End => AlignContent::FLEX_END,
        LayoutAlign::Stretch => AlignContent::STRETCH,
        LayoutAlign::SpaceBetween => AlignContent::SPACE_BETWEEN,
        LayoutAlign::SpaceAround => AlignContent::SPACE_AROUND,
        LayoutAlign::SpaceEvenly => AlignContent::SPACE_EVENLY,
    }
}

fn justification(value: LayoutJustify) -> JustifyContent {
    match value {
        LayoutJustify::Start => JustifyContent::FLEX_START,
        LayoutJustify::Center => JustifyContent::CENTER,
        LayoutJustify::End => JustifyContent::FLEX_END,
        LayoutJustify::SpaceBetween => JustifyContent::SPACE_BETWEEN,
        LayoutJustify::SpaceAround => JustifyContent::SPACE_AROUND,
        LayoutJustify::SpaceEvenly => JustifyContent::SPACE_EVENLY,
    }
}

fn track_min(bound: LayoutGridBound) -> MinTrackSizingFunction {
    match bound {
        LayoutGridBound::Auto | LayoutGridBound::Fr(_) => MinTrackSizingFunction::auto(),
        LayoutGridBound::MinContent => MinTrackSizingFunction::min_content(),
        LayoutGridBound::MaxContent => MinTrackSizingFunction::max_content(),
        LayoutGridBound::Fixed(cells) => MinTrackSizingFunction::length(float(cells)),
        LayoutGridBound::Percent(points) => MinTrackSizingFunction::percent(percent(points)),
    }
}

fn track_max(bound: LayoutGridBound) -> MaxTrackSizingFunction {
    match bound {
        LayoutGridBound::Auto => MaxTrackSizingFunction::auto(),
        LayoutGridBound::MinContent => MaxTrackSizingFunction::min_content(),
        LayoutGridBound::MaxContent => MaxTrackSizingFunction::max_content(),
        LayoutGridBound::Fixed(cells) => MaxTrackSizingFunction::length(float(cells)),
        LayoutGridBound::Percent(points) => MaxTrackSizingFunction::percent(percent(points)),
        LayoutGridBound::Fr(milli) => MaxTrackSizingFunction::fr(float(milli) / 1000.0),
    }
}

fn track(track: LayoutGridTrack) -> TrackSizingFunction {
    TrackSizingFunction { min: track_min(track.min), max: track_max(track.max) }
}

fn placement(line: LayoutGridLine) -> GridPlacement {
    match line {
        LayoutGridLine::Auto => GridPlacement::Auto,
        LayoutGridLine::Line(index) => {
            GridPlacement::from_line_index(i16::try_from(index).unwrap_or(i16::MAX))
        }
        LayoutGridLine::Span(count) => {
            GridPlacement::Span(u16::try_from(count).unwrap_or(u16::MAX))
        }
    }
}

fn root_dimension(length: LayoutLength, viewport: u32) -> Dimension {
    match length {
        LayoutLength::Auto | LayoutLength::Flex { .. } => Dimension::length(float(viewport)),
        other => dimension(other),
    }
}

/// Lower one retained node to its runtime style.
fn lower_style(node: &LayoutNode, parent: ParentContext, root: Option<LayoutViewport>) -> Style {
    let display = match node.display {
        LayoutDisplay::Flex => Display::Flex,
        LayoutDisplay::Block => Display::Block,
        LayoutDisplay::Grid => Display::Grid,
        LayoutDisplay::None => Display::None,
    };
    let mut style = Style { display, ..Style::default() };
    style.box_sizing = if node.content_box { BoxSizing::ContentBox } else { BoxSizing::BorderBox };
    let (overflow_x, overflow_y) = super::helpers::overflow_axes(node);
    style.overflow = Point { x: overflow(overflow_x), y: overflow(overflow_y) };
    style.scrollbar_width = float(node.scrollbar_width);
    style.position = match node.position {
        LayoutPosition::Static => Position::Static,
        LayoutPosition::Relative | LayoutPosition::Sticky => Position::Relative,
        LayoutPosition::Absolute | LayoutPosition::Fixed => Position::Absolute,
    };
    if node.overlay {
        style.position = Position::Absolute;
    }
    // A sticky box keeps its flow position; its insets only bound the scrollport clamp in `flow`.
    style.inset = if node.position == LayoutPosition::Sticky {
        let auto = LengthPercentageAuto::auto();
        Rect { left: auto, right: auto, top: auto, bottom: auto }
    } else {
        Rect {
            left: inset(node.inset.left),
            right: inset(node.inset.right),
            top: inset(node.inset.top),
            bottom: inset(node.inset.bottom),
        }
    };
    style.size = Size { width: dimension(node.width), height: dimension(node.height) };
    style.aspect_ratio = node.aspect_ratio.map(aspect_ratio);
    let percent_bounds = node.percent_bounds;
    style.min_size = Size {
        width: bound(node.min_width, percent_bounds.min_width),
        height: bound(node.min_height, percent_bounds.min_height),
    };
    style.max_size = Size {
        width: bound(node.max_width, percent_bounds.max_width),
        height: bound(node.max_height, percent_bounds.max_height),
    };
    style.margin = Rect {
        left: margin(node.margin.left, node.margin_auto.left),
        right: margin(node.margin.right, node.margin_auto.right),
        top: margin(node.margin.top, node.margin_auto.top),
        bottom: margin(node.margin.bottom, node.margin_auto.bottom),
    };
    style.padding = Rect {
        left: length(node.padding.left),
        right: length(node.padding.right),
        top: length(node.padding.top),
        bottom: length(node.padding.bottom),
    };
    style.border = Rect {
        left: length(node.border.left),
        right: length(node.border.right),
        top: length(node.border.top),
        bottom: length(node.border.bottom),
    };
    style.gap =
        Size { width: length(node.resolved_column_gap()), height: length(node.resolved_row_gap()) };
    style.flex_direction = match (node.direction, node.reverse) {
        (LayoutAxis::Row, false) => FlexDirection::Row,
        (LayoutAxis::Row, true) => FlexDirection::RowReverse,
        (LayoutAxis::Column, false) => FlexDirection::Column,
        (LayoutAxis::Column, true) => FlexDirection::ColumnReverse,
    };
    style.flex_wrap = match (node.wrap || node.flex_wrap, node.wrap_reverse) {
        (false, _) => FlexWrap::NoWrap,
        (true, false) => FlexWrap::Wrap,
        (true, true) => FlexWrap::WrapReverse,
    };
    style.justify_content = justification(node.justify);
    style.align_items = item_alignment(node.align);
    style.align_content = content_alignment(node.align_content);
    style.align_self = node.align_self.map(item_alignment);
    style.justify_items = item_alignment(node.justify_items);
    style.justify_self = node.justify_self.map(item_alignment);
    style.grid_template_columns = node
        .grid
        .columns
        .iter()
        .copied()
        .map(|value| GridTemplateComponent::Single(track(value)))
        .collect();
    style.grid_template_rows = node
        .grid
        .rows
        .iter()
        .copied()
        .map(|value| GridTemplateComponent::Single(track(value)))
        .collect();
    style.grid_auto_columns = node.grid.auto_columns.iter().copied().map(track).collect();
    style.grid_auto_rows = node.grid.auto_rows.iter().copied().map(track).collect();
    style.grid_auto_flow = match (node.grid.flow.column, node.grid.flow.dense) {
        (false, false) => GridAutoFlow::Row,
        (true, false) => GridAutoFlow::Column,
        (false, true) => GridAutoFlow::RowDense,
        (true, true) => GridAutoFlow::ColumnDense,
    };
    style.grid_column = Line {
        start: placement(node.grid_area.column_start),
        end: placement(node.grid_area.column_end),
    };
    style.grid_row =
        Line { start: placement(node.grid_area.row_start), end: placement(node.grid_area.row_end) };

    lower_flex_item(&mut style, node, parent);
    if node.align_self.unwrap_or(parent.align) == LayoutAlign::Baseline && !baseline_evidence(node)
    {
        style.align_self = Some(AlignItems::FLEX_START);
    }

    if let Some(viewport) = root {
        // The root always fills the viewport unless it authors another size, and
        // never offsets itself by its own margin.
        style.size = Size {
            width: root_dimension(node.width, viewport.columns),
            height: root_dimension(node.height, viewport.rows),
        };
        style.margin = Rect {
            left: LengthPercentageAuto::length(0.0),
            right: LengthPercentageAuto::length(0.0),
            top: LengthPercentageAuto::length(0.0),
            bottom: LengthPercentageAuto::length(0.0),
        };
    } else if let Some(intrinsic) = node.intrinsic.filter(|_| !node.children.is_empty()) {
        // An authored intrinsic size outranks the content of a node that also has children.
        if node.width == LayoutLength::Auto {
            style.size.width = Dimension::length(float(intrinsic.width.saturating_add(
                node.padding.left + node.padding.right + node.border.left + node.border.right,
            )));
        }
        if node.height == LayoutLength::Auto {
            style.size.height = Dimension::length(float(intrinsic.height.saturating_add(
                node.padding.top + node.padding.bottom + node.border.top + node.border.bottom,
            )));
        }
    }
    style
}

/// Flex item rules that are not plain CSS: fractions, fixed-size minimums and
/// scroll-container shrink behaviour retained from the terminal contract.
fn lower_flex_item(style: &mut Style, node: &LayoutNode, parent: ParentContext) {
    let main_length = match parent.axis {
        LayoutAxis::Row => node.width,
        LayoutAxis::Column => node.height,
    };
    let (legacy_grow, legacy_shrink) = match main_length {
        LayoutLength::Flex { grow, shrink } => (grow, shrink),
        _ => (0, 0),
    };
    style.flex_basis = if node.flex_basis == LayoutLength::Auto {
        match main_length {
            LayoutLength::Flex { .. } => Dimension::auto(),
            other => dimension(other),
        }
    } else {
        dimension(node.flex_basis)
    };
    let grow = if node.flex_grow == 0 { legacy_grow } else { node.flex_grow };
    let mut shrink = if matches!(main_length, LayoutLength::Flex { .. })
        && node.flex_shrink == super::model::DEFAULT_FLEX_SHRINK
    {
        legacy_shrink
    } else {
        node.flex_shrink
    };
    if !parent.flex {
        style.flex_grow = 0.0;
        style.flex_shrink = 0.0;
        return;
    }
    let (child_x, child_y) = super::helpers::overflow_axes(node);
    let child_scrolls_main = match parent.axis {
        LayoutAxis::Row => child_x,
        LayoutAxis::Column => child_y,
    }
    .contains();
    let (minimum, maximum, percent_minimum) = match parent.axis {
        LayoutAxis::Row => (node.min_width, node.max_width, node.percent_bounds.min_width),
        LayoutAxis::Column => (node.min_height, node.max_height, node.percent_bounds.min_height),
    };
    let fills_container = matches!(main_length, LayoutLength::Flex { .. })
        && (minimum.is_some() || percent_minimum.is_some());
    if parent.scrolls_main && !fills_container {
        shrink = 0;
    }
    // A fixed size is its own minimum next to flexible siblings; fractions and
    // percentages are the flexible part of a line and yield completely.
    let automatic = match main_length {
        LayoutLength::Fixed(value) => Some(maximum.map_or(value, |maximum| value.min(maximum))),
        LayoutLength::Percent(_) | LayoutLength::Flex { .. } => Some(0),
        LayoutLength::Auto if child_scrolls_main => Some(0),
        LayoutLength::Auto => None,
    };
    if let Some(minimum) = minimum.or(automatic).filter(|_| percent_minimum.is_none()) {
        let value = LengthPercentageAuto::length(float(minimum));
        match parent.axis {
            LayoutAxis::Row => style.min_size.width = value,
            LayoutAxis::Column => style.min_size.height = value,
        }
    }
    style.flex_grow = float(grow);
    style.flex_shrink = float(shrink);
}

fn parent_context(node: &LayoutNode) -> ParentContext {
    let (horizontal, vertical) = super::helpers::overflow_axes(node);
    ParentContext {
        flex: node.display == LayoutDisplay::Flex,
        axis: node.direction,
        scrolls_main: match node.direction {
            LayoutAxis::Row => horizontal,
            LayoutAxis::Column => vertical,
        }
        .contains(),
        align: node.align,
    }
}

/// Whether a node has measured first-line baseline evidence. Items without it
/// align to the cross start instead of synthesizing a baseline from their bottom
/// edge, which has no meaning for terminal cells.
///
/// ponytail: the recursive scan is O(depth) per baseline-aligned item; cache the
/// answer on the mirrored entry if deep baseline trees become hot.
fn baseline_evidence(node: &LayoutNode) -> bool {
    if node.baseline.is_some() {
        return true;
    }
    if node.wrap || node.flex_wrap || node.children.is_empty() {
        return false;
    }
    let is_row = node.direction == LayoutAxis::Row;
    let simple = |align: LayoutAlign| {
        matches!(align, LayoutAlign::Start | LayoutAlign::Stretch | LayoutAlign::Baseline)
    };
    if node.reverse || node.justify != LayoutJustify::Start || (is_row && !simple(node.align)) {
        return false;
    }
    let mut flow = node.children.iter().filter(|child| child.is_in_flow());
    if is_row {
        let children: Vec<&LayoutNode> = flow.map(|child| &**child).collect();
        children.iter().all(|child| simple(child.align_self.unwrap_or(node.align)))
            && children.iter().any(|child| baseline_evidence(child))
    } else {
        flow.next().is_some_and(|child| baseline_evidence(child))
    }
}

fn space_code(space: AvailableSpace) -> u64 {
    match space {
        AvailableSpace::Definite(value) => u64::from(value.to_bits()),
        AvailableSpace::MinContent => 1 << 40,
        AvailableSpace::MaxContent => 2 << 40,
    }
}

fn known_code(value: Option<f32>) -> u64 {
    value.map_or(1 << 40, |value| u64::from(value.to_bits()))
}

fn shape_code(leaf: &Leaf) -> u64 {
    let mut hash = 14_695_981_039_346_656_037_u64;
    let mut mix = |value: u64| super::helpers::fingerprint_u64(&mut hash, value);
    match leaf.intrinsic {
        Some(size) => {
            mix(1);
            mix(u64::from(size.width));
            mix(u64::from(size.height));
        }
        None => mix(0),
    }
    if let Some(text) = &leaf.text {
        mix(2);
        mix(u64::try_from(text.content.len()).unwrap_or(u64::MAX));
        mix(super::helpers::policy_code(&text.policy));
        mix(u64::from(text.size));
    }
    hash
}

struct Measure<'cache> {
    cache: &'cache mut IntrinsicMeasurementCache,
    visits: usize,
    error: Option<LayoutError>,
}

impl Measure<'_> {
    fn content_size(
        &mut self,
        leaf: &Leaf,
        known: Size<Option<f32>>,
        available: Size<AvailableSpace>,
    ) -> LayoutSize {
        let key = IntrinsicMeasurementKey::leaf(
            leaf.id,
            leaf.generation,
            leaf.content_revision,
            leaf.profile,
            shape_code(leaf),
            [known_code(known.width), known_code(known.height)],
            [space_code(available.width), space_code(available.height)],
        );
        if let Some(size) = self.cache.get(&key) {
            return size;
        }
        let size = if let Some(text) = &leaf.text {
            let width = known.width.map(columns).or(match available.width {
                AvailableSpace::Definite(value) => Some(columns(value)),
                AvailableSpace::MinContent => Some(0),
                AvailableSpace::MaxContent => None,
            });
            // A display size lays text out as if each cell were `size` cells.
            let size = text.size.max(1);
            let columns = width.map_or(usize::MAX, |width| width / size as usize);
            let (width, height) = text_flow::measure(&text.content, &text.policy, columns);
            let cells =
                |value: usize| u32::try_from(value).unwrap_or(u32::MAX).saturating_mul(size);
            LayoutSize { width: cells(width), height: cells(height) }
        } else {
            leaf.intrinsic.unwrap_or_default()
        };
        self.cache.insert(&key, size, 1);
        size
    }

    fn leaf(
        &mut self,
        leaf: Option<&Leaf>,
        known: Size<Option<f32>>,
        available: Size<AvailableSpace>,
    ) -> Size<f32> {
        let Some(leaf) = leaf else { return Size::ZERO };
        if let (Some(width), Some(height)) = (known.width, known.height) {
            return Size { width, height };
        }
        self.visits = self.visits.saturating_add(1);
        self.cache.record_visit();
        let limits = self.cache.limits();
        if leaf.depth >= limits.max_depth {
            self.error.get_or_insert_with(|| {
                LayoutError::limit("intrinsic measurement depth", leaf.depth + 1, limits.max_depth)
            });
            return Size::ZERO;
        }
        if self.visits > limits.max_visits {
            self.error.get_or_insert_with(|| {
                LayoutError::limit("intrinsic measurement visits", self.visits, limits.max_visits)
            });
            return Size::ZERO;
        }
        let size = self.content_size(leaf, known, available);
        Size {
            width: known.width.unwrap_or_else(|| float(size.width)),
            height: known.height.unwrap_or_else(|| float(size.height)),
        }
    }
}

impl LayoutTree {
    pub(crate) fn new() -> Result<Self, LayoutError> {
        let mut tree = TaffyTree::new();
        let frame = Self::runtime(tree.new_leaf(Style::default()))?;
        Ok(Self {
            tree,
            frame,
            frame_style: Style::default(),
            frame_kids: Vec::new(),
            entries: IdMap::default(),
            epoch: 0,
            overlays: Vec::new(),
        })
    }

    /// Mirror `root` (and its overlay roots) into the runtime tree.
    pub(crate) fn sync(
        &mut self,
        root: &LayoutNode,
        viewport: LayoutViewport,
    ) -> Result<(), LayoutError> {
        self.epoch = self.epoch.wrapping_add(1);
        self.overlays.clear();
        let mut visited = 0_usize;
        let root_node = self.sync_node(root, None, FRAME, 0, Some(viewport), &mut visited)?;
        let mut kids = Vec::with_capacity(1 + self.overlays.len());
        kids.push(root_node);
        kids.extend(self.overlays.iter().copied());
        let frame_style = Style {
            display: Display::Block,
            position: Position::Relative,
            size: Size {
                width: Dimension::length(float(viewport.columns)),
                height: Dimension::length(float(viewport.rows)),
            },
            ..Style::default()
        };
        if self.frame_style != frame_style {
            Self::runtime(self.tree.set_style(self.frame, frame_style.clone()))?;
            self.frame_style = frame_style;
        }
        if self.frame_kids != kids {
            Self::runtime(self.tree.set_children(self.frame, &kids))?;
            self.frame_kids = kids;
        }
        if visited != self.entries.len() {
            self.sweep()?;
        }
        Ok(())
    }

    fn sweep(&mut self) -> Result<(), LayoutError> {
        let epoch = self.epoch;
        let stale: Vec<u64> = self
            .entries
            .iter()
            .filter(|(_, entry)| entry.epoch != epoch)
            .map(|(id, _)| *id)
            .collect();
        for id in stale {
            if let Some(entry) = self.entries.remove(&id) {
                Self::runtime(self.tree.remove(entry.node))?;
            }
        }
        Ok(())
    }

    fn runtime<T>(result: Result<T, taffy::TaffyError>) -> Result<T, LayoutError> {
        result.map_err(|error| LayoutError::invalid_owned(format!("layout runtime error: {error}")))
    }

    fn sync_node(
        &mut self,
        node: &LayoutNode,
        shared: Option<&Arc<LayoutNode>>,
        parent: ParentContext,
        depth: usize,
        root: Option<LayoutViewport>,
        visited: &mut usize,
    ) -> Result<NodeId, LayoutError> {
        *visited += 1;
        if let (true, Some(shared)) = (node.children.is_empty(), shared) {
            if let Some(entry) = self.entries.get_mut(&node.id).filter(|entry| {
                entry.parent == parent
                    && entry.depth == depth
                    && entry.source.as_ref().is_some_and(|source| Arc::ptr_eq(source, shared))
            }) {
                entry.epoch = self.epoch;
                return Ok(entry.node);
            }
        }
        let mut order: Vec<&Arc<LayoutNode>> = node.children.iter().collect();
        if order.iter().any(|child| child.order != 0) {
            order.sort_by_key(|child| child.order);
        }
        let own = parent_context(node);
        let mut kids = Vec::with_capacity(order.len());
        for child in order {
            let id = self.sync_node(child, Some(child), own, depth + 1, None, visited)?;
            if child.is_viewport_rooted() {
                self.overlays.push(id);
            } else if !child.cell_fallback {
                kids.push(id);
            }
        }
        let style = lower_style(node, parent, root);
        let leaf = kids.is_empty().then(|| Leaf {
            id: node.id,
            generation: node.generation,
            depth,
            content_revision: node.content_revision,
            profile: node.measurement_profile,
            intrinsic: node.intrinsic,
            baseline: node.baseline,
            text: node.text.clone(),
        });
        let epoch = self.epoch;
        if let Some(entry) =
            self.entries.get(&node.id).filter(|entry| entry.generation != node.generation)
        {
            let replaced = entry.node;
            self.entries.remove(&node.id);
            Self::runtime(self.tree.remove(replaced))?;
        }
        if let Some(entry) = self.entries.get_mut(&node.id) {
            entry.epoch = epoch;
            entry.parent = parent;
            entry.depth = depth;
            entry.source = shared.filter(|_| node.children.is_empty()).cloned();
            if entry.style != style {
                Self::runtime(self.tree.set_style(entry.node, style.clone()))?;
                entry.style = style;
            }
            if entry.leaf != leaf {
                Self::runtime(self.tree.set_node_context(entry.node, leaf.clone()))?;
                entry.leaf = leaf;
            }
            if entry.kids != kids {
                Self::runtime(self.tree.set_children(entry.node, &kids))?;
                entry.kids = kids;
            }
            return Ok(entry.node);
        }
        let created = match &leaf {
            Some(context) => {
                Self::runtime(self.tree.new_leaf_with_context(style.clone(), context.clone()))?
            }
            None => Self::runtime(self.tree.new_with_children(style.clone(), &kids))?,
        };
        self.entries.insert(
            node.id,
            Entry {
                node: created,
                generation: node.generation,
                style,
                leaf,
                kids,
                epoch,
                source: shared.filter(|_| node.children.is_empty()).cloned(),
                parent,
                depth,
            },
        );
        Ok(created)
    }

    fn run(
        &mut self,
        root: NodeId,
        available: Size<AvailableSpace>,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<usize, LayoutError> {
        let mut measure = Measure { cache, visits: 0, error: None };
        Self::runtime(self.tree.compute_layout_with_measure(
            root,
            available,
            |inputs, _, context: Option<&mut Leaf>, style| {
                let baseline = context.as_ref().and_then(|leaf| leaf.baseline);
                let mut output = compute_leaf_layout(
                    inputs,
                    style,
                    |_, _| 0.0,
                    |known, available| measure.leaf(context.as_deref(), known, available),
                );
                if let Some(baseline) = baseline {
                    output.baselines = Baselines::from_first(Some(float(baseline)));
                }
                output
            },
        ))?;
        match measure.error {
            Some(error) => Err(error),
            None => Ok(measure.visits),
        }
    }

    /// Solve the viewport frame, returning the measurement visits it needed.
    pub(crate) fn compute(
        &mut self,
        viewport: LayoutViewport,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<usize, LayoutError> {
        let available = Size {
            width: AvailableSpace::Definite(float(viewport.columns)),
            height: AvailableSpace::Definite(float(viewport.rows)),
        };
        let frame = self.frame;
        self.run(frame, available, cache)
    }

    /// Solve a subtree that fills exactly `width` by `height` cells (display fallbacks).
    pub(crate) fn compute_filling(
        &mut self,
        id: u64,
        width: u32,
        height: u32,
        cache: &mut IntrinsicMeasurementCache,
    ) -> Result<usize, LayoutError> {
        let Some(entry) = self.entries.get(&id) else {
            return Err(LayoutError::invalid("layout node is not mirrored"));
        };
        let node = entry.node;
        let mut style = entry.style.clone();
        style.position = Position::Relative;
        style.size = Size {
            width: Dimension::length(float(width)),
            height: Dimension::length(float(height)),
        };
        style.min_size = Size::auto();
        style.max_size = Size::auto();
        style.inset = Rect::auto();
        style.margin = Rect::zero();
        if Self::runtime(self.tree.style(node))? != &style {
            Self::runtime(self.tree.set_style(node, style))?;
        }
        let available = Size {
            width: AvailableSpace::Definite(float(width)),
            height: AvailableSpace::Definite(float(height)),
        };
        self.run(node, available, cache)
    }

    /// Solved border box of a mirrored node relative to its runtime parent.
    pub(crate) fn solved(&self, id: u64) -> Result<SolvedBox, LayoutError> {
        let entry = self
            .entries
            .get(&id)
            .ok_or_else(|| LayoutError::invalid("layout node is not mirrored"))?;
        let layout: &Layout = Self::runtime(self.tree.layout(entry.node))?;
        Ok(SolvedBox {
            x: cells(layout.location.x),
            y: cells(layout.location.y),
            width: cells(layout.size.width),
            height: cells(layout.size.height),
            margin: [
                cells(layout.margin.top),
                cells(layout.margin.right),
                cells(layout.margin.bottom),
                cells(layout.margin.left),
            ],
        })
    }
}
