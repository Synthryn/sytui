//! Lowering of retained layout nodes to the layout runtime's style.

use taffy::geometry::Point;
use taffy::prelude::{
    AlignItems, BoxSizing, Dimension, Display, FlexDirection, FlexWrap, GridAutoFlow,
    JustifyContent, LengthPercentageAuto, Position, Rect, Size, Style,
};
use taffy::{GridTemplateComponent, Line};

use super::super::model::{
    LayoutAlign, LayoutAxis, LayoutJustify, LayoutLength, LayoutNode, LayoutPosition,
    LayoutViewport,
};
use super::super::style::LayoutDisplay;
use super::convert::{
    aspect_ratio, bound, content_alignment, dimension, float, inset, item_alignment, justification,
    length, margin, overflow, placement, root_dimension, track,
};
use super::{ParentContext, baseline_evidence};

/// Lower one retained node to its runtime style.
pub(super) fn lower_style(
    node: &LayoutNode,
    parent: ParentContext,
    root: Option<LayoutViewport>,
) -> Style {
    let display = match node.display {
        LayoutDisplay::Flex => Display::Flex,
        LayoutDisplay::Block => Display::Block,
        LayoutDisplay::Grid => Display::Grid,
        LayoutDisplay::None => Display::None,
    };
    let mut style = Style { display, ..Style::default() };
    style.box_sizing = if node.content_box { BoxSizing::ContentBox } else { BoxSizing::BorderBox };
    let (overflow_x, overflow_y) = super::super::helpers::overflow_axes(node);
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
    lower_box_model(&mut style, node);
    style.flex_direction = match (node.direction, node.reverse) {
        (LayoutAxis::Row, false) => FlexDirection::Row,
        (LayoutAxis::Row, true) => FlexDirection::RowReverse,
        (LayoutAxis::Column, false) => FlexDirection::Column,
        (LayoutAxis::Column, true) => FlexDirection::ColumnReverse,
    };
    style.flex_wrap = match (node.wrap, node.wrap_reverse) {
        (false, _) => FlexWrap::NoWrap,
        (true, false) => FlexWrap::Wrap,
        (true, true) => FlexWrap::WrapReverse,
    };
    // `normal` packs a flex line at main-start (reversed rows included); only a grid stretches.
    style.justify_content = match node.justify {
        LayoutJustify::Stretch if node.display == LayoutDisplay::Flex => JustifyContent::FLEX_START,
        justify => justification(justify),
    };
    style.align_items = item_alignment(node.align);
    style.align_content = content_alignment(node.align_content);
    style.align_self = node.align_self.map(item_alignment);
    style.justify_items = item_alignment(node.justify_items);
    style.justify_self = node.justify_self.map(item_alignment);
    // Block layout stretches an automatic width unless the child is justified to one side.
    if node.shrink_to_fit && parent.block && node.justify_self.is_none() {
        style.justify_self = Some(AlignItems::START);
    }
    lower_grid(&mut style, node);

    lower_flex_item(&mut style, node, parent);
    if node.align_self.unwrap_or(parent.align) == LayoutAlign::Baseline && !baseline_evidence(node)
    {
        style.align_self = Some(AlignItems::FLEX_START);
    }

    lower_root_or_intrinsic(&mut style, node, root);
    style
}

fn lower_box_model(style: &mut Style, node: &LayoutNode) {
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
}

fn lower_grid(style: &mut Style, node: &LayoutNode) {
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
}

fn lower_root_or_intrinsic(style: &mut Style, node: &LayoutNode, root: Option<LayoutViewport>) {
    if let Some(viewport) = root {
        // The root always fills the viewport unless it authors another size, and
        // never offsets itself by its own margin.
        style.size = Size {
            width: root_dimension(node.width, viewport.columns),
            height: if node.fit_height {
                Dimension::auto()
            } else {
                root_dimension(node.height, viewport.rows)
            },
        };
        if node.fit_height {
            style.max_size.height = LengthPercentageAuto::length(float(viewport.rows));
        }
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
}

/// Flex item rules that are not plain CSS: fractions, percentage minimums and how a
/// scroll container's items shrink.
fn lower_flex_item(style: &mut Style, node: &LayoutNode, parent: ParentContext) {
    let main_length = match parent.axis {
        LayoutAxis::Row => node.width,
        LayoutAxis::Column => node.height,
    };
    let (flex_length_grow, flex_length_shrink) = match main_length {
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
    let grow = if node.flex_grow == 0 { flex_length_grow } else { node.flex_grow };
    let mut shrink = if matches!(main_length, LayoutLength::Flex { .. })
        && node.flex_shrink == super::super::model::DEFAULT_FLEX_SHRINK
    {
        flex_length_shrink
    } else {
        node.flex_shrink
    };
    if !parent.flex {
        style.flex_grow = 0.0;
        style.flex_shrink = 0.0;
        return;
    }
    let (child_x, child_y) = super::super::helpers::overflow_axes(node);
    let child_scrolls_main = match parent.axis {
        LayoutAxis::Row => child_x,
        LayoutAxis::Column => child_y,
    }
    .contains();
    let (minimum, percent_minimum) = match parent.axis {
        LayoutAxis::Row => (node.min_width, node.percent_bounds.min_width),
        LayoutAxis::Column => (node.min_height, node.percent_bounds.min_height),
    };
    let fills_container = matches!(main_length, LayoutLength::Flex { .. })
        && (minimum.is_some() || percent_minimum.is_some());
    if parent.scrolls_main && !fills_container {
        shrink = 0;
    }
    // CSS Flexbox 4.5: the automatic minimum is the content size capped by the specified size. The
    // runtime computes it while `min_size` stays `auto`, so a fixed size is not its own minimum.
    // Fractions and percentages are the flexible part of a line and yield completely.
    let automatic = match main_length {
        LayoutLength::Percent(_) | LayoutLength::Flex { .. } => Some(0),
        LayoutLength::Fixed(_) | LayoutLength::Auto if child_scrolls_main => Some(0),
        LayoutLength::Fixed(_) | LayoutLength::Auto => None,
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
