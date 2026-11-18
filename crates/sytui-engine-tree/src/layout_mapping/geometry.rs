use crate::{
    LayoutInsets, LayoutLength, LayoutNode, LayoutOverflow, LayoutSize,
    PERCENT_BASIS_POINTS_PER_HUNDRED,
};

use super::model::LayoutMappingError;

#[derive(Clone, Copy)]
enum ContainingDimension {
    BorderBox(u32),
    ContentBox(u32),
}

pub(super) fn node_containing_size(
    node: &LayoutNode,
    fallback: Option<LayoutSize>,
) -> Result<Option<LayoutSize>, LayoutMappingError> {
    let Some(width) = containing_dimension(
        node.width,
        fallback.map(|size| size.width),
        node.intrinsic.map(|size| size.width),
    )?
    else {
        return Ok(None);
    };
    let Some(height) = containing_dimension(
        node.height,
        fallback.map(|size| size.height),
        node.intrinsic.map(|size| size.height),
    )?
    else {
        return Ok(None);
    };
    let (horizontal, vertical) = content_box_insets(node)?;
    Ok(Some(LayoutSize {
        width: containing_content_dimension(width, horizontal),
        height: containing_content_dimension(height, vertical),
    }))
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
    content_box_size(node, LayoutSize { width, height }).map(Some)
}

fn content_box_size(
    node: &LayoutNode,
    border_box: LayoutSize,
) -> Result<LayoutSize, LayoutMappingError> {
    let (horizontal, vertical) = content_box_insets(node)?;
    Ok(LayoutSize {
        width: containing_content_dimension(
            ContainingDimension::BorderBox(border_box.width),
            horizontal,
        ),
        height: containing_content_dimension(
            ContainingDimension::BorderBox(border_box.height),
            vertical,
        ),
    })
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

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn declared_dimension(
    length: LayoutLength,
    containing: Option<u32>,
) -> Result<Option<u32>, LayoutMappingError> {
    match length {
        LayoutLength::Fixed(value) => Ok(Some(value)),
        LayoutLength::Percent(basis_points) => {
            let Some(containing) = containing else { return Ok(None) };
            let numerator = u128::from(containing)
                .checked_mul(u128::from(basis_points))
                .ok_or_else(|| LayoutMappingError::limit("declared percentage overflows"))?;
            let denominator = u128::from(PERCENT_BASIS_POINTS_PER_HUNDRED);
            let quotient = numerator / denominator;
            let remainder = numerator % denominator;
            let doubled = remainder.saturating_mul(2);
            let rounded = if doubled < denominator || (doubled == denominator && quotient % 2 == 0)
            {
                quotient
            } else {
                quotient
                    .checked_add(1)
                    .ok_or_else(|| LayoutMappingError::limit("declared percentage overflows"))?
            };
            Ok(Some(u32::try_from(rounded).map_err(|_| {
                LayoutMappingError::limit("declared percentage exceeds layout bounds")
            })?))
        }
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

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn containing_dimension(
    length: LayoutLength,
    fallback: Option<u32>,
    intrinsic: Option<u32>,
) -> Result<Option<ContainingDimension>, LayoutMappingError> {
    match length {
        LayoutLength::Fixed(value) => Ok(Some(ContainingDimension::BorderBox(value))),
        LayoutLength::Percent(basis_points) => {
            let Some(fallback) = fallback else { return Ok(None) };
            let numerator = u128::from(fallback)
                .checked_mul(u128::from(basis_points))
                .ok_or_else(|| LayoutMappingError::limit("containing percentage overflows"))?;
            let denominator = u128::from(PERCENT_BASIS_POINTS_PER_HUNDRED);
            let quotient = numerator / denominator;
            let remainder = numerator % denominator;
            let doubled = remainder.saturating_mul(2);
            let rounded = if doubled < denominator || (doubled == denominator && quotient % 2 == 0)
            {
                quotient
            } else {
                quotient
                    .checked_add(1)
                    .ok_or_else(|| LayoutMappingError::limit("containing percentage overflows"))?
            };
            Ok(Some(ContainingDimension::BorderBox(
                u32::try_from(rounded).map_err(|_| {
                    LayoutMappingError::limit("containing percentage exceeds bounds")
                })?,
            )))
        }
        LayoutLength::Auto => Ok(intrinsic.map(ContainingDimension::ContentBox)),
        // Flex allocation depends on sibling tracks, gaps, and shrinkage; the
        // mapping pass has no actual allocated dimension to expose yet.
        LayoutLength::Flex { .. } => Ok(None),
    }
}

pub(super) fn uniform_insets(value: u32) -> LayoutInsets {
    LayoutInsets { top: value, right: value, bottom: value, left: value }
}
