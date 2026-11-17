//! Per-context paint facts the promotion planner folds over a stacking chain.

use super::{admission::PlanBudget, validation::RasterPromotionError};
use crate::cell_lowering::axis_aligned;
use crate::{PaintStackingContextKind, PaintStackingScope, PaintTransform};

pub(super) const FACT_OPACITY: u8 = 1;
pub(super) const FACT_TRANSFORM: u8 = 1 << 1;
pub(super) const FACT_CLIP: u8 = 1 << 2;
pub(super) const FACT_ROUNDED_CLIP: u8 = 1 << 3;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub(super) struct ContextFacts {
    pub(super) empty: bool,
    pub(super) features: u8,
}

impl ContextFacts {
    pub(super) const fn has(self, feature: u8) -> bool {
        self.features & feature != 0
    }
}

impl ContextFacts {
    pub(super) fn add(
        &mut self,
        context: &crate::PaintStackingContext<'_>,
        budget: &mut PlanBudget,
    ) -> Result<(), RasterPromotionError> {
        if context.kind() == PaintStackingContextKind::Opacity && context.opacity() != u8::MAX {
            self.features |= FACT_OPACITY;
            if context.opacity() == 0 {
                self.empty = true;
            }
        }
        if context.kind() == PaintStackingContextKind::Transform
            && context.transform() != PaintTransform::identity()
        {
            self.features |= FACT_TRANSFORM;
        }
        if let Some(scope) = context.scope() {
            match scope {
                PaintStackingScope::Clip(_) => self.features |= FACT_CLIP,
                PaintStackingScope::ClipChain(chain) => {
                    budget.work(chain.len())?;
                    if chain.is_effectively_empty() {
                        self.empty = true;
                    } else if !chain.is_unbounded() {
                        self.features |= FACT_CLIP;
                        if chain.clips().iter().any(|entry| !axis_aligned(entry.transform())) {
                            self.features |= FACT_TRANSFORM;
                        }
                        if chain.clips().iter().any(|entry| {
                            matches!(
                                entry.shape(),
                                crate::PaintClipShape::RoundedRect { radii, .. } if !radii.is_zero()
                            )
                        }) {
                            self.features |= FACT_ROUNDED_CLIP;
                        }
                    }
                }
            }
        }
        Ok(())
    }
}
