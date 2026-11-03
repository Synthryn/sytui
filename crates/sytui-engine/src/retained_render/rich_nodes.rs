use crate::rich_style_budget::{RichStyleMeasure, reserve_rich_vector, vector_bytes};
use crate::{EngineError, FramePipelineError, PaintNode, PaintRect, RichStyleBudget};

pub(super) struct RichPaintNodes {
    pub(super) nodes: Vec<PaintNode>,
    pub(super) rich: bool,
    pub(super) validation_scratch: usize,
    charged: usize,
}

impl RichPaintNodes {
    pub(super) const fn new() -> Self {
        Self { nodes: Vec::new(), rich: false, validation_scratch: 0, charged: 0 }
    }

    pub(super) fn push(
        &mut self,
        node: PaintNode,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<(), FramePipelineError> {
        let (rich, scratch) = node_info(&node)?;
        if self.rich || rich {
            if let Some(owner) = budget.as_mut() {
                reserve_rich_vector(&mut self.nodes, 1, &mut self.charged, *owner)
                    .map_err(FramePipelineError::Engine)?;
            }
        }
        self.nodes.push(node);
        self.rich |= rich;
        self.validation_scratch = self.validation_scratch.max(scratch);
        Ok(())
    }

    /// Charge a path's command and alt storage, which `rich_style_bytes` counts
    /// as retained, before the node is owned.
    pub(super) fn push_path(
        &mut self,
        path: crate::paint::Path,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<(), FramePipelineError> {
        let overflow = || {
            FramePipelineError::Engine(EngineError::invalid_input("rich path storage overflowed"))
        };
        let bytes = vector_bytes(&path.commands, RichStyleMeasure::Resident)
            .and_then(|bytes| bytes.checked_add(path.alt.as_ref().map_or(0, String::len)))
            .ok_or_else(overflow)?;
        crate::rich_style_budget::reserve_rich(budget, bytes)
            .map_err(FramePipelineError::Engine)?;
        self.push(PaintNode::Path(path), budget)
    }

    pub(super) fn extend(
        &mut self,
        other: Self,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<(), FramePipelineError> {
        if self.rich || other.rich {
            if let Some(owner) = budget.as_mut() {
                reserve_rich_vector(&mut self.nodes, other.nodes.len(), &mut self.charged, *owner)
                    .map_err(FramePipelineError::Engine)?;
            }
        }
        self.rich |= other.rich;
        self.validation_scratch = self.validation_scratch.max(other.validation_scratch);
        for node in other.nodes {
            self.nodes.push(node);
        }
        if other.charged != 0 {
            if let Some(owner) = budget.as_mut() {
                owner.release_after_drop(other.charged).map_err(FramePipelineError::Engine)?;
            }
        }
        Ok(())
    }

    pub(super) fn wrap(
        self,
        wrapper: impl FnOnce(Vec<PaintNode>) -> PaintNode,
        scratch: usize,
        budget: &mut Option<&mut dyn RichStyleBudget>,
    ) -> Result<Self, FramePipelineError> {
        let charged =
            if self.rich && budget.is_some() { core::mem::size_of::<PaintNode>() } else { 0 };
        if charged != 0 {
            if let Some(owner) = budget.as_mut() {
                owner.reserve(charged).map_err(FramePipelineError::Engine)?;
            }
        }
        let node = wrapper(self.nodes);
        let nodes = vec![node];
        Ok(Self {
            nodes,
            rich: self.rich,
            validation_scratch: self.validation_scratch.max(scratch),
            charged,
        })
    }
}

fn node_info(node: &PaintNode) -> Result<(bool, usize), FramePipelineError> {
    match node {
        PaintNode::Path(_) | PaintNode::Gradient(_) | PaintNode::Shadow(_) => Ok((true, 0)),
        PaintNode::Clip(value) => child_info(&value.children),
        PaintNode::Transform(value) => child_info(&value.children),
        PaintNode::OpacityGroup(value) => child_info(&value.children),
        PaintNode::ClipChain(value) => {
            let (rich, scratch) = child_info(&value.children)?;
            let own = if rich {
                value
                    .chain
                    .len()
                    .checked_mul(
                        core::mem::size_of::<Option<PaintRect>>() + core::mem::size_of::<usize>(),
                    )
                    .ok_or_else(|| {
                        FramePipelineError::Engine(EngineError::invalid_input(
                            "rich clip scratch size overflowed",
                        ))
                    })?
            } else {
                0
            };
            Ok((rich, scratch.max(own)))
        }
        PaintNode::Custom(_)
        | PaintNode::NativeTextAnchor(_)
        | PaintNode::CellSurface(_)
        | PaintNode::Rect(_)
        | PaintNode::RoundedRect(_)
        | PaintNode::Image(_) => Ok((false, 0)),
    }
}

fn child_info(nodes: &[PaintNode]) -> Result<(bool, usize), FramePipelineError> {
    let mut rich = false;
    let mut scratch = 0;
    for node in nodes {
        let (child_rich, child_scratch) = node_info(node)?;
        rich |= child_rich;
        scratch = scratch.max(child_scratch);
    }
    Ok((rich, scratch))
}

pub(super) fn with_rich_scratch<T>(
    budget: &mut Option<&mut dyn RichStyleBudget>,
    bytes: usize,
    operation: impl FnOnce() -> Result<T, FramePipelineError>,
) -> Result<T, FramePipelineError> {
    crate::rich_style_budget::reserve_rich(budget, bytes).map_err(FramePipelineError::Engine)?;
    let result = operation();
    crate::rich_style_budget::release_rich(budget, bytes).map_err(FramePipelineError::Engine)?;
    result
}

pub(super) fn validation_scratch(
    paint: Option<&crate::PaintIR>,
) -> Result<usize, FramePipelineError> {
    paint.map_or(Ok(0), |paint| child_info(paint.nodes()).map(|(_, scratch)| scratch))
}
