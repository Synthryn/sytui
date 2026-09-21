//! Error classification and structural validation helpers.

use std::fmt;

use super::admission::PlanBudget;
use crate::{
    PaintContextId, PaintError, PaintErrorKind, PaintOrder, PaintOrderError, PaintOrderErrorKind,
    PaintRect,
};

/// Classification for promotion-planner failures.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RasterPromotionErrorKind {
    /// Paint input or retained metadata is inconsistent.
    InvalidInput,
    /// Paint order analysis could not be represented.
    PaintOrder,
    /// A bounded collection or work limit was exceeded.
    LimitExceeded,
}

/// Error returned when a promotion plan cannot be represented safely.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RasterPromotionError {
    kind: RasterPromotionErrorKind,
    message: String,
}

impl RasterPromotionError {
    pub(super) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: RasterPromotionErrorKind::InvalidInput, message: message.into() }
    }

    pub(super) fn order(message: impl Into<String>) -> Self {
        Self { kind: RasterPromotionErrorKind::PaintOrder, message: message.into() }
    }

    pub(super) fn limit(message: impl Into<String>) -> Self {
        Self { kind: RasterPromotionErrorKind::LimitExceeded, message: message.into() }
    }

    /// Return the stable failure classification.
    #[must_use]
    pub const fn kind(&self) -> RasterPromotionErrorKind {
        self.kind
    }

    /// Return the actionable failure message.
    #[must_use]
    pub fn message(&self) -> &str {
        &self.message
    }
}

impl fmt::Display for RasterPromotionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for RasterPromotionError {}
pub(super) fn union_rect(left: Option<PaintRect>, right: Option<PaintRect>) -> Option<PaintRect> {
    match (left, right) {
        (None, value) | (value, None) => value,
        (Some(left), Some(right)) => {
            let right_edge = i64::from(left.x)
                .checked_add(i64::from(left.width))?
                .max(i64::from(right.x).checked_add(i64::from(right.width))?);
            let bottom = i64::from(left.y)
                .checked_add(i64::from(left.height))?
                .max(i64::from(right.y).checked_add(i64::from(right.height))?);
            let x = i64::from(left.x).min(i64::from(right.x));
            let y = i64::from(left.y).min(i64::from(right.y));
            Some(PaintRect::new(
                i32::try_from(x).ok()?,
                i32::try_from(y).ok()?,
                u32::try_from(right_edge - x).ok()?,
                u32::try_from(bottom - y).ok()?,
            ))
        }
    }
}

pub(super) fn is_descendant(
    order: &PaintOrder<'_>,
    ancestor: PaintContextId,
    mut current: PaintContextId,
    budget: &mut PlanBudget,
) -> Result<bool, RasterPromotionError> {
    loop {
        if current == ancestor {
            return Ok(true);
        }
        budget.work(1)?;
        let Some(context) = order.context(current) else { return Ok(false) };
        let Some(parent) = context.parent() else { return Ok(false) };
        current = parent;
    }
}

pub(super) fn common_context(
    order: &PaintOrder<'_>,
    left: PaintContextId,
    right: PaintContextId,
    budget: &mut PlanBudget,
) -> Result<PaintContextId, RasterPromotionError> {
    let mut current = left;
    while !is_descendant(order, current, right, budget)? {
        budget.work(1)?;
        let Some(parent) = order.context(current).and_then(crate::PaintStackingContext::parent)
        else {
            return Ok(PaintContextId::new(0));
        };
        current = parent;
    }
    Ok(current)
}

pub(super) fn outermost_context(
    current: PaintContextId,
    candidate: PaintContextId,
    order: &PaintOrder<'_>,
    budget: &mut PlanBudget,
) -> Result<PaintContextId, RasterPromotionError> {
    if is_descendant(order, candidate, current, budget)? { Ok(candidate) } else { Ok(current) }
}
#[expect(clippy::needless_pass_by_value, reason = "map_err supplies owned bounded error values")]
pub(super) fn paint_error(error: PaintError) -> RasterPromotionError {
    let kind = match error.kind() {
        PaintErrorKind::LimitExceeded => RasterPromotionErrorKind::LimitExceeded,
        PaintErrorKind::InvalidInput
        | PaintErrorKind::InvalidGeometry
        | PaintErrorKind::InvalidResource
        | PaintErrorKind::ArithmeticOverflow => RasterPromotionErrorKind::InvalidInput,
    };
    RasterPromotionError { kind, message: error.message().to_owned() }
}

#[expect(clippy::needless_pass_by_value, reason = "maps the owned lowerer error from Result")]
pub(super) fn cell_error(error: crate::cell_lowering::CellLoweringError) -> RasterPromotionError {
    let kind = match error.kind() {
        crate::cell_lowering::CellLoweringErrorKind::LimitExceeded => {
            RasterPromotionErrorKind::LimitExceeded
        }
        crate::cell_lowering::CellLoweringErrorKind::InvalidInput
        | crate::cell_lowering::CellLoweringErrorKind::PaintOrder
        | crate::cell_lowering::CellLoweringErrorKind::MissingResource => {
            RasterPromotionErrorKind::InvalidInput
        }
    };
    RasterPromotionError { kind, message: error.message().to_owned() }
}

#[expect(clippy::needless_pass_by_value, reason = "map_err supplies owned bounded error values")]
pub(super) fn order_error(error: PaintOrderError) -> RasterPromotionError {
    let kind = match error.kind() {
        PaintOrderErrorKind::LimitExceeded => RasterPromotionErrorKind::LimitExceeded,
        PaintOrderErrorKind::Unsupported | PaintOrderErrorKind::ArithmeticOverflow => {
            RasterPromotionErrorKind::PaintOrder
        }
    };
    RasterPromotionError { kind, message: error.message().to_owned() }
}
