use std::collections::BTreeMap;

use super::limits::LayoutError;
use super::model::{
    LayoutAlign, LayoutAxis, LayoutNode, LayoutRect, LayoutResult, LayoutScroll, LayoutSize,
};
use super::rat::Rat;

#[expect(
    clippy::struct_field_names,
    reason = "Internal counters intentionally share the admitted node unit."
)]
#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct SolveWork {
    pub(crate) visited_nodes: usize,
    pub(crate) solved_nodes: usize,
    pub(crate) reused_nodes: usize,
    pub(crate) validated_nodes: usize,
    pub(crate) snapshot_nodes: usize,
    pub(crate) result_copy_nodes: usize,
}

pub(crate) struct SolveOutput {
    pub(crate) result: LayoutResult,
    pub(crate) work: SolveWork,
    pub(crate) fingerprints: BTreeMap<(u64, u64), u64>,
    pub(crate) inherited_clips: BTreeMap<u64, Option<LayoutRect>>,
    pub(crate) containing_blocks: BTreeMap<u64, Option<NodeBox>>,
}

#[derive(Clone, Copy)]
pub(crate) struct NodeGeometry {
    pub(crate) rect: LayoutRect,
    pub(crate) content_rect: LayoutRect,
    pub(crate) clipped_rect: Option<LayoutRect>,
    pub(crate) content_x: Rat,
    pub(crate) content_y: Rat,
    pub(crate) content_width: Rat,
    pub(crate) content_height: Rat,
}
#[derive(Clone, Copy, Debug)]
pub(crate) struct SizeRat {
    pub(crate) width: Rat,
    pub(crate) height: Rat,
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct ResolvedLength {
    pub(crate) size: Rat,
    pub(crate) grow: Rat,
    pub(crate) shrink: Rat,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct NodeBox {
    pub(crate) x: Rat,
    pub(crate) y: Rat,
    pub(crate) width: Rat,
    pub(crate) height: Rat,
}

#[derive(Clone, Copy)]
pub(crate) struct NodePlacement {
    pub(crate) owner_id: Option<u64>,
    pub(crate) inherited_clip: Option<LayoutRect>,
    pub(crate) containing_block: Option<NodeBox>,
}

#[derive(Clone, Copy)]
pub(crate) struct ScrollBounds {
    pub(crate) min_x: Rat,
    pub(crate) max_x: Rat,
    pub(crate) min_y: Rat,
    pub(crate) max_y: Rat,
}

#[derive(Clone, Copy)]
pub(crate) struct ScrollGeometry {
    pub(crate) viewport: LayoutSize,
    pub(crate) extent: LayoutSize,
    pub(crate) offset: LayoutScroll,
    pub(crate) leading_x: i128,
    pub(crate) leading_y: i128,
}
#[derive(Clone, Copy)]
pub(crate) struct Track<'a> {
    pub(crate) child: &'a LayoutNode,
    pub(crate) main: Rat,
    pub(crate) basis: Rat,
    pub(crate) cross: Rat,
    pub(crate) grow: Rat,
    pub(crate) shrink: Rat,
    pub(crate) main_minimum: u32,
    pub(crate) main_maximum: Option<u32>,
    pub(crate) main_before: u32,
    pub(crate) main_after: u32,
    pub(crate) cross_before: u32,
    pub(crate) cross_after: u32,
    pub(crate) cross_auto: bool,
    pub(crate) align: LayoutAlign,
    pub(crate) baseline: Option<Rat>,
}

#[derive(Clone, Copy)]
pub(crate) struct CrossExtent {
    // Baseline rows use max ascent plus max descent rather than the largest
    // individual border-box height.
    pub(crate) ordinary: Rat,
    pub(crate) max_ascent: Option<Rat>,
    pub(crate) max_descent: Option<Rat>,
}

impl Default for CrossExtent {
    fn default() -> Self {
        Self { ordinary: Rat::zero(), max_ascent: None, max_descent: None }
    }
}

impl CrossExtent {
    pub(crate) fn include(
        &mut self,
        axis: LayoutAxis,
        size: Rat,
        before: u32,
        after: u32,
        align: LayoutAlign,
        baseline: Option<Rat>,
    ) -> Result<(), LayoutError> {
        let before = Rat::integer(before);
        let after = Rat::integer(after);
        self.ordinary = self.ordinary.maximum(size.add(before)?.add(after)?);
        if axis == LayoutAxis::Row && align == LayoutAlign::Baseline {
            if let Some(baseline) = baseline {
                let ascent = before.add(baseline)?;
                let descent = size.add(after)?.subtract(baseline)?.maximum(Rat::zero());
                self.max_ascent =
                    Some(self.max_ascent.map_or(ascent, |current| current.maximum(ascent)));
                self.max_descent =
                    Some(self.max_descent.map_or(descent, |current| current.maximum(descent)));
            }
        }
        Ok(())
    }

    pub(crate) fn finish(self, axis: LayoutAxis) -> Result<Rat, LayoutError> {
        if axis != LayoutAxis::Row {
            return Ok(self.ordinary);
        }
        let baseline_group = match self.max_ascent.zip(self.max_descent) {
            Some((ascent, descent)) => ascent.add(descent)?,
            None => Rat::zero(),
        };
        Ok(self.ordinary.maximum(baseline_group))
    }
}

#[derive(Clone, Copy)]
pub(crate) struct ChildPlacement<'a> {
    pub(crate) node: &'a LayoutNode,
    pub(crate) origin_x: Rat,
    pub(crate) origin_y: Rat,
    pub(crate) cross_origin: Rat,
    pub(crate) cross_available: Rat,
    pub(crate) main_available: Rat,
    pub(crate) cross_reverse: bool,
    pub(crate) baseline_target: Option<Rat>,
    pub(crate) reverse: bool,
    pub(crate) cursor: Rat,
    pub(crate) gap: Rat,
    pub(crate) between: Rat,
    pub(crate) has_next: bool,
}
