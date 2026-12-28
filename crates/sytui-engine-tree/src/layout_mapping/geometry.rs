use crate::{
    LayoutAlign, LayoutInsets, LayoutLength, LayoutNode, LayoutOverflow, LayoutPosition,
    LayoutSize, PERCENT_BASIS_POINTS_PER_HUNDRED,
};

use super::model::{AutoWidth, Containing, LayoutMappingError};

#[derive(Clone, Copy)]
enum ContainingDimension {
    BorderBox(u32),
    ContentBox(u32),
}

/// The content box `node` gives its children, each axis on its own: a width is enough for the
/// widths and paddings inside it, whether or not the height is known.
pub(super) fn node_containing_size(
    node: &LayoutNode,
    fallback: Containing,
    auto_width: AutoWidth,
) -> Result<Containing, LayoutMappingError> {
    let width = match filled_width(node, fallback.width, auto_width) {
        Some(width) => Some(ContainingDimension::BorderBox(width)),
        None => {
            containing_dimension(node.width, fallback.width, node.intrinsic.map(|size| size.width))?
        }
    };
    let height =
        containing_dimension(node.height, fallback.height, node.intrinsic.map(|size| size.height))?;
    let (horizontal, vertical) = content_box_insets(node)?;
    Ok(Containing {
        width: width.map(|width| containing_content_dimension(width, horizontal)),
        height: height.map(|height| containing_content_dimension(height, vertical)),
    })
}

/// The border-box width of an `auto`-width child that fills its container, within its own bounds.
fn filled_width(node: &LayoutNode, container: Option<u32>, auto_width: AutoWidth) -> Option<u32> {
    let in_flow =
        !node.overlay && !matches!(node.position, LayoutPosition::Absolute | LayoutPosition::Fixed);
    let fills = match auto_width {
        AutoWidth::Block => node.align_self != Some(LayoutAlign::Start) && !node.shrink_to_fit,
        AutoWidth::Column(align) => {
            node.align_self.unwrap_or(align) == LayoutAlign::Stretch
                && !node.margin_auto.left
                && !node.margin_auto.right
        }
        AutoWidth::Grid | AutoWidth::Content => false,
    };
    if node.width != LayoutLength::Auto || node.aspect_ratio.is_some() || !in_flow || !fills {
        return None;
    }
    let container = container?;
    let bound = |cells: Option<u32>, points: Option<u32>| {
        points.and_then(|points| percent_of(container, points)).or(cells)
    };
    let margins = i64::from(node.margin.left) + i64::from(node.margin.right);
    let width = u32::try_from((i64::from(container) - margins).max(0)).ok()?;
    let maximum = bound(node.max_width, node.percent_bounds.max_width).unwrap_or(u32::MAX);
    let minimum = bound(node.min_width, node.percent_bounds.min_width).unwrap_or(0);
    Some(width.min(maximum).max(minimum))
}

pub(super) fn declared_content_size(
    node: &LayoutNode,
    containing: Option<LayoutSize>,
) -> Result<Option<LayoutSize>, LayoutMappingError> {
    let Some(width) = declared_dimension(node.width, containing.map(|size| size.width))? else {
        return Ok(None);
    };
    let Some(height) = declared_dimension(node.height, containing.map(|size| size.height))? else {
        return Ok(None);
    };
    let (horizontal, vertical) = content_box_insets(node)?;
    Ok(Some(LayoutSize {
        width: width.saturating_sub(horizontal),
        height: height.saturating_sub(vertical),
    }))
}

fn content_box_insets(node: &LayoutNode) -> Result<(u32, u32), LayoutMappingError> {
    let horizontal = node
        .border
        .left
        .checked_add(node.padding.left)
        .and_then(|value| value.checked_add(node.border.right))
        .and_then(|value| value.checked_add(node.padding.right))
        .and_then(|value| value.checked_add(declared_scrollbar_columns(node)))
        .ok_or_else(|| LayoutMappingError::limit("horizontal content-box extent overflows"))?;
    let vertical = node
        .border
        .top
        .checked_add(node.padding.top)
        .and_then(|value| value.checked_add(node.border.bottom))
        .and_then(|value| value.checked_add(node.padding.bottom))
        .and_then(|value| value.checked_add(declared_scrollbar_rows(node)))
        .ok_or_else(|| LayoutMappingError::limit("vertical content-box extent overflows"))?;
    Ok((horizontal, vertical))
}

fn containing_content_dimension(dimension: ContainingDimension, inset: u32) -> u32 {
    match dimension {
        ContainingDimension::BorderBox(value) => value.saturating_sub(inset),
        ContainingDimension::ContentBox(value) => value,
    }
}

/// `basis_points` of `containing`, rounded half to even; `None` when it does not fit a `u32`.
fn percent_of(containing: u32, basis_points: u32) -> Option<u32> {
    let numerator = u64::from(containing) * u64::from(basis_points);
    let denominator = u64::from(PERCENT_BASIS_POINTS_PER_HUNDRED);
    let quotient = numerator / denominator;
    let doubled = (numerator % denominator) * 2;
    let up = doubled > denominator || (doubled == denominator && quotient % 2 == 1);
    u32::try_from(quotient + u64::from(up)).ok()
}

fn declared_dimension(
    length: LayoutLength,
    containing: Option<u32>,
) -> Result<Option<u32>, LayoutMappingError> {
    match length {
        LayoutLength::Fixed(value) => Ok(Some(value)),
        LayoutLength::Percent(basis_points) => containing
            .map(|containing| {
                percent_of(containing, basis_points).ok_or_else(|| {
                    LayoutMappingError::limit("declared percentage exceeds layout bounds")
                })
            })
            .transpose(),
        LayoutLength::Auto | LayoutLength::Flex { .. } => Ok(None),
    }
}

fn declared_scrollbar_columns(node: &LayoutNode) -> u32 {
    if node.overflow_y.unwrap_or(node.overflow) == LayoutOverflow::Scroll {
        node.scrollbar_width
    } else {
        0
    }
}

fn declared_scrollbar_rows(node: &LayoutNode) -> u32 {
    if node.overflow_x.unwrap_or(node.overflow) == LayoutOverflow::Scroll {
        node.scrollbar_width
    } else {
        0
    }
}

fn containing_dimension(
    length: LayoutLength,
    fallback: Option<u32>,
    intrinsic: Option<u32>,
) -> Result<Option<ContainingDimension>, LayoutMappingError> {
    match length {
        LayoutLength::Fixed(value) => Ok(Some(ContainingDimension::BorderBox(value))),
        LayoutLength::Percent(basis_points) => fallback
            .map(|fallback| {
                percent_of(fallback, basis_points).map(ContainingDimension::BorderBox).ok_or_else(
                    || LayoutMappingError::limit("containing percentage exceeds bounds"),
                )
            })
            .transpose(),
        LayoutLength::Auto => Ok(intrinsic.map(ContainingDimension::ContentBox)),
        // Flex allocation depends on sibling tracks, gaps and shrinkage, unknown while mapping.
        LayoutLength::Flex { .. } => Ok(None),
    }
}

pub(super) fn uniform_insets(value: u32) -> LayoutInsets {
    LayoutInsets { top: value, right: value, bottom: value, left: value }
}
