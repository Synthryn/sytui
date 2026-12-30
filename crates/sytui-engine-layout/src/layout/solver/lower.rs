//! Lowering of retained layout nodes to the layout runtime's style.

use taffy::geometry::Point;
use taffy::prelude::{
    AlignItems, BoxSizing, Dimension, Display, FlexDirection, FlexWrap, GridAutoFlow,
    JustifyContent, LengthPercentageAuto, Position, Rect, Size, Style,
};
use taffy::{
    Direction, GridTemplateArea, GridTemplateAreas, GridTemplateComponent, GridTemplateRepetition,
    Line, RepetitionCount,
};

use super::super::helpers::{authored_overflow, fills_its_box, overflow_axes};
use super::super::model::{
    LayoutAlign, LayoutAxis, LayoutJustify, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutPosition, LayoutViewport,
};
use super::super::style::{LayoutCalcProperty, LayoutDisplay};
use super::super::{LayoutGridAreas, LayoutGridTemplate, LayoutGridTrack};
use super::ParentContext;
use super::convert::{
    aspect_ratio, bound, content_alignment, content_dimension, dimension, float, inset,
    item_alignment, justification, length, margin, overflow, placement, root_dimension, track,
};

/// Lower one retained node to its runtime style.
pub(super) fn lower_style(
    node: &LayoutNode,
    parent: ParentContext,
    root: Option<LayoutViewport>,
) -> Style {
    let display = match node.display {
        LayoutDisplay::Flex => Display::Flex,
        LayoutDisplay::Block | LayoutDisplay::Inline => Display::Block,
        LayoutDisplay::Grid => Display::Grid,
        LayoutDisplay::None => Display::None,
    };
    let mut style = Style { display, ..Style::default() };
    if node.rtl {
        style.direction = Direction::Rtl;
    }
    style.box_sizing = if node.content_box { BoxSizing::ContentBox } else { BoxSizing::BorderBox };
    let (computed_x, computed_y) = overflow_axes(node);
    let (authored_x, authored_y) = authored_overflow(node);
    // Only an axis authored to scroll keeps room for its scrollbar.
    let runtime = |computed: LayoutOverflow, authored| {
        overflow(if computed == authored { computed } else { LayoutOverflow::Hidden })
    };
    style.overflow =
        Point { x: runtime(computed_x, authored_x), y: runtime(computed_y, authored_y) };
    if fills_its_box(node) && !computed_x.contains() && !computed_y.contains() {
        style.overflow =
            Point { x: overflow(LayoutOverflow::Clip), y: overflow(LayoutOverflow::Clip) };
    }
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
    let content = node.content_sizes;
    style.size = Size {
        width: content_dimension(node.width, content.width),
        height: content_dimension(node.height, content.height),
    };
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
        (true, false) if is_one_line_column(node, parent) => FlexWrap::NoWrap,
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

    lower_root_or_intrinsic(&mut style, node, root);
    style
}

/// Whether `node` is a wrapping column with room for all of its content, so that it never wraps. The
/// runtime takes the smallest height of a wrapping column to be that of its highest item.
fn is_one_line_column(node: &LayoutNode, parent: ParentContext) -> bool {
    let grows_with_content = node.height == LayoutLength::Auto
        && node.content_sizes.height.is_none()
        && node.max_height.is_none()
        && node.percent_bounds.max_height.is_none()
        && node.content_sizes.max_height.is_none()
        && node.is_in_flow()
        && !node.calc.iter().any(|calc| {
            matches!(calc.property, LayoutCalcProperty::Height | LayoutCalcProperty::MaxHeight)
        });
    let keeps_content = parent.block
        || (parent.flex
            && parent.axis == LayoutAxis::Column
            && node.min_height.is_none()
            && node.percent_bounds.min_height.is_none()
            && !overflow_axes(node).1.contains());
    node.display == LayoutDisplay::Flex
        && node.direction == LayoutAxis::Column
        && node.align_content == LayoutAlign::Stretch
        && grows_with_content
        && keeps_content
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

type Template = (Vec<GridTemplateComponent<String>>, Vec<Vec<String>>);

/// Taffy's track components and line names of one axis.
fn template(axis: &LayoutGridTemplate) -> Template {
    let single = |value: &LayoutGridTrack| GridTemplateComponent::Single(track(*value));
    let mut components = Vec::with_capacity(axis.tracks.len());
    match &axis.repeat {
        Some(repeat) => {
            let end = repeat.start + repeat.len;
            components.extend(axis.tracks[..repeat.start].iter().map(single));
            components.push(GridTemplateComponent::Repeat(GridTemplateRepetition {
                count: if repeat.fit {
                    RepetitionCount::AutoFit
                } else {
                    RepetitionCount::AutoFill
                },
                tracks: axis.tracks[repeat.start..end].iter().copied().map(track).collect(),
                line_names: repeat.names.clone(),
            }));
            components.extend(axis.tracks[end..].iter().map(single));
        }
        None => components.extend(axis.tracks.iter().map(single)),
    }
    (components, axis.names.clone())
}

fn grid_areas(areas: &LayoutGridAreas) -> GridTemplateAreas<String> {
    GridTemplateAreas {
        areas: areas
            .named
            .iter()
            .map(|area| GridTemplateArea {
                name: area.name.clone(),
                row_start: area.row_start,
                row_end: area.row_end,
                column_start: area.column_start,
                column_end: area.column_end,
            })
            .collect(),
        row_count: areas.rows,
        column_count: areas.columns,
    }
}

fn lower_grid(style: &mut Style, node: &LayoutNode) {
    (style.grid_template_columns, style.grid_template_column_names) = template(&node.grid.columns);
    (style.grid_template_rows, style.grid_template_row_names) = template(&node.grid.rows);
    style.grid_template_areas = (node.grid.areas.rows > 0).then(|| grid_areas(&node.grid.areas));
    style.grid_auto_columns = node.grid.auto_columns.iter().copied().map(track).collect();
    style.grid_auto_rows = node.grid.auto_rows.iter().copied().map(track).collect();
    style.grid_auto_flow = match (node.grid.flow.column, node.grid.flow.dense) {
        (false, false) => GridAutoFlow::Row,
        (true, false) => GridAutoFlow::Column,
        (false, true) => GridAutoFlow::RowDense,
        (true, true) => GridAutoFlow::ColumnDense,
    };
    style.grid_column = Line {
        start: placement(&node.grid_area.column_start),
        end: placement(&node.grid_area.column_end),
    };
    style.grid_row = Line {
        start: placement(&node.grid_area.row_start),
        end: placement(&node.grid_area.row_end),
    };
}

fn lower_root_or_intrinsic(style: &mut Style, node: &LayoutNode, root: Option<LayoutViewport>) {
    if let Some(viewport) = root {
        // The root always fills the viewport unless it authors another size, and
        // never offsets itself by its own margin.
        style.size = Size {
            width: root_dimension(node.width, node.content_sizes.width, viewport.columns),
            height: if node.fit_height {
                Dimension::auto()
            } else {
                root_dimension(node.height, node.content_sizes.height, viewport.rows)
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

/// The flex factors, basis and minimum of an item, with the fractions CSS does not have.
fn lower_flex_item(style: &mut Style, node: &LayoutNode, parent: ParentContext) {
    let main_length = match parent.axis {
        LayoutAxis::Row => node.width,
        LayoutAxis::Column => node.height,
    };
    let (flex_length_grow, flex_length_shrink) = match main_length {
        LayoutLength::Flex { grow, shrink } => (grow, shrink),
        _ => (0, 0),
    };
    let basis_content = node.content_sizes.flex_basis;
    style.flex_basis = if node.flex_basis == LayoutLength::Auto && basis_content.is_none() {
        match main_length {
            LayoutLength::Flex { .. } => Dimension::auto(),
            other => dimension(other),
        }
    } else {
        content_dimension(node.flex_basis, basis_content)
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
    let (minimum, percent_minimum) = match parent.axis {
        LayoutAxis::Row => (node.min_width, node.percent_bounds.min_width),
        LayoutAxis::Column => (node.min_height, node.percent_bounds.min_height),
    };
    // Unlike in CSS, a box in a scrolling column that only clips keeps its height: squeezed, it
    // would hide rows the column could have scrolled to. A minimum of its own lets it shrink.
    if parent.scrolling_column
        && overflow_axes(node).1.contains()
        && authored_overflow(node).1 != LayoutOverflow::Scroll
        && minimum.is_none()
        && percent_minimum.is_none()
    {
        shrink = 0;
    }
    // CSS Flexbox 4.5: the automatic minimum is the content size capped by the specified size. The
    // runtime computes it while `min_size` stays `auto`, so a fixed size is not its own minimum.
    // Fractions are the flexible part of a line and yield completely.
    let automatic = matches!(main_length, LayoutLength::Flex { .. }).then_some(0);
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
