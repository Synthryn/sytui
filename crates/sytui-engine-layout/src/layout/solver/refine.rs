//! Sizes the runtime cannot work out in one solve.
//!
//! - `calc()` with a percentage whose basis mapping could not know: the runtime has no callback
//!   for it, so the parent is solved first and the size written back.
//! - A shrink-wrapped row of `flex-basis: 0` items: the runtime adds up the bases, where CSS
//!   takes the row's max-content width.
//!
//! Every solve starts from the lowered styles again, so it equals a solve of a fresh tree.
//! Subtrees a stacked column has detached keep what their last solve gave them.

use taffy::prelude::{
    AlignItems, AvailableSpace, Dimension, Display, FlexDirection, NodeId, Position, Size, Style,
};

use super::super::limits::LayoutError;
use super::super::model::{LayoutAxis, LayoutLength, LayoutNode};
use super::super::style::{LayoutCalc, LayoutCalcLength, LayoutDisplay};
use super::{LayoutTree, Measure};

/// Writes back before giving up: one per level of `calc()` nested inside `calc()`.
const MAX_PASSES: usize = 4;

/// What the solver has to revisit about one node.
#[derive(Clone, Copy, Debug)]
pub(super) struct Refine {
    calc: LayoutCalc,
    row: bool,
}

impl Refine {
    pub(super) fn of(node: &LayoutNode) -> Option<Self> {
        let row = is_zero_basis_row(node);
        (row || node.calc != LayoutCalc::default()).then_some(Self { calc: node.calc, row })
    }
}

/// Whether `node` is a row that must be measured to know its shrink-wrapped width.
fn is_zero_basis_row(node: &LayoutNode) -> bool {
    node.display == LayoutDisplay::Flex
        && node.direction == LayoutAxis::Row
        && !node.wrap
        && node.width == LayoutLength::Auto
        && node.children.iter().any(|child| {
            child.flex_grow > 0
                && matches!(child.flex_basis, LayoutLength::Fixed(0) | LayoutLength::Percent(0))
        })
}

fn is_row(style: &Style) -> bool {
    matches!(style.flex_direction, FlexDirection::Row | FlexDirection::RowReverse)
}

/// `value` cells of `basis`, rounded half away from zero, never below zero.
fn resolved(length: LayoutCalcLength, basis: f32) -> Dimension {
    #[expect(clippy::cast_precision_loss, reason = "bounded cell counts")]
    let offset = length.offset as f32 / LayoutCalcLength::OFFSET_SCALE as f32;
    #[expect(clippy::cast_precision_loss, reason = "bounded basis points")]
    let share = basis * length.basis_points as f32 / 10_000.0;
    Dimension::length((share + offset).round().max(0.0))
}

/// What one pass writes for one node.
struct Target {
    id: u64,
    node: NodeId,
    depth: usize,
    refine: Refine,
    basis_auto: bool,
}

impl LayoutTree {
    /// Depth of `node` below `root`; `None` when a stacked column has detached it.
    fn depth_below(&self, root: NodeId, node: NodeId) -> Option<usize> {
        let mut depth = 0;
        let mut at = node;
        while at != root {
            at = self.tree.parent(at)?;
            depth += 1;
        }
        Some(depth)
    }

    fn style_of(&self, node: NodeId) -> Result<&Style, LayoutError> {
        Self::runtime(self.tree.style(node))
    }

    fn set_if_changed(&mut self, node: NodeId, style: Style) -> Result<bool, LayoutError> {
        if self.style_of(node)? == &style {
            return Ok(false);
        }
        Self::runtime(self.tree.set_style(node, style))?;
        Ok(true)
    }

    /// Whether CSS knows the height of `node` without looking at its content, which is what
    /// a percentage height below it needs.
    fn definite_height(&self, root: NodeId, node: NodeId) -> Result<bool, LayoutError> {
        let Some(parent) = self.tree.parent(node).filter(|_| node != root) else {
            return Ok(true);
        };
        let style = self.style_of(node)?;
        let height = style.size.height;
        if !height.is_auto() {
            return Ok(height == Dimension::length(height.value())
                || self.definite_height(root, parent)?);
        }
        if style.position == Position::Absolute {
            return Ok(!style.inset.top.is_auto() && !style.inset.bottom.is_auto());
        }
        let container = self.style_of(parent)?;
        let stretched = style.align_self.unwrap_or(container.align_items) == AlignItems::STRETCH;
        Ok(match container.display {
            Display::Flex if is_row(container) => stretched,
            Display::Flex => {
                (style.flex_grow > 0.0 || !style.flex_basis.is_auto())
                    && self.definite_height(root, parent)?
            }
            Display::Grid => stretched,
            _ => false,
        })
    }

    /// Content-box size of a solved node.
    fn inner_size(&self, node: NodeId) -> Size<f32> {
        let layout = self.layout_of(node);
        Size {
            width: (layout.size.width
                - layout.padding.left
                - layout.padding.right
                - layout.border.left
                - layout.border.right
                - layout.scrollbar_size.width)
                .max(0.0),
            height: (layout.size.height
                - layout.padding.top
                - layout.padding.bottom
                - layout.border.top
                - layout.border.bottom
                - layout.scrollbar_size.height)
                .max(0.0),
        }
    }

    /// Put every node to be refined below `root` back to its lowered style, ready to solve.
    fn reset_refined(&mut self, root: NodeId) -> Result<Vec<Target>, LayoutError> {
        let mut targets = Vec::new();
        for (id, refine) in &self.refined {
            let Some(entry) = self.entries.get(id) else { continue };
            let Some(depth) = self.depth_below(root, entry.node) else { continue };
            targets.push(Target {
                id: *id,
                node: entry.node,
                depth,
                refine: *refine,
                basis_auto: entry.style.flex_basis.is_auto(),
            });
        }
        // Parents first: a child resolves against what its parent became.
        targets.sort_unstable_by_key(|target| (target.depth, target.id));
        for target in &targets {
            let Some(mut style) = self.entries.get(&target.id).map(|entry| entry.style.clone())
            else {
                continue;
            };
            // A grid item's percentage refers to its area, which only the runtime knows: the
            // first solve takes the whole of it and reads it back.
            if self.in_grid(target.node)? {
                if target.refine.calc.width.is_some() {
                    style.size.width = Dimension::percent(1.0);
                }
                if target.refine.calc.height.is_some() {
                    style.size.height = Dimension::percent(1.0);
                }
            }
            self.set_if_changed(target.node, style)?;
        }
        Ok(targets)
    }

    fn in_grid(&self, node: NodeId) -> Result<bool, LayoutError> {
        Ok(match self.tree.parent(node) {
            Some(parent) => self.style_of(parent)?.display == Display::Grid,
            None => false,
        })
    }

    /// Write the `calc()` size of one node from what the last solve gave its parent.
    fn resolve_calc(
        &mut self,
        root: NodeId,
        target: &Target,
        first: bool,
    ) -> Result<bool, LayoutError> {
        let Some(parent) = self.tree.parent(target.node) else { return Ok(false) };
        let grid = self.in_grid(target.node)?;
        if grid && !first {
            return Ok(false);
        }
        let mut style = self.style_of(target.node)?.clone();
        let mut basis =
            if grid { self.layout_of(target.node).size } else { self.inner_size(parent) };
        // An absolute box measures against the padding box.
        if !grid && style.position == Position::Absolute {
            let padding = self.layout_of(parent).padding;
            basis.width += padding.left + padding.right;
            basis.height += padding.top + padding.bottom;
        }
        let container = self.style_of(parent)?;
        let main_is_row = (container.display == Display::Flex).then(|| is_row(container));
        if let Some(width) = target.refine.calc.width {
            style.size.width = resolved(width, basis.width);
            if main_is_row == Some(true) && target.basis_auto {
                style.flex_basis = style.size.width;
            }
        }
        if let Some(height) = target.refine.calc.height {
            // A percentage of an indefinite height is `auto`.
            if self.definite_height(root, parent)? {
                style.size.height = resolved(height, basis.height);
                if main_is_row == Some(false) && target.basis_auto {
                    style.flex_basis = style.size.height;
                }
            } else {
                style.size.height = Dimension::auto();
            }
        }
        self.set_if_changed(target.node, style)
    }

    /// Widen a shrink-wrapped zero-basis row to `min(max-content, available)`. Returns whether
    /// the row was measured, which leaves its subtree to be solved again.
    fn widen_row(
        &mut self,
        target: &Target,
        measure: &mut Measure<'_>,
    ) -> Result<bool, LayoutError> {
        let Some(parent) = self.tree.parent(target.node) else { return Ok(false) };
        let style = self.style_of(target.node)?;
        let container = self.style_of(parent)?;
        // Already sized, or sized by its share of a line.
        if !style.size.width.is_auto()
            || (container.display == Display::Flex && is_row(container) && style.flex_grow > 0.0)
        {
            return Ok(false);
        }
        let layout = self.layout_of(target.node);
        let width = layout.size.width;
        let available = self.inner_size(parent).width - layout.margin.left - layout.margin.right;
        // A row that already fills what it may has nothing to gain.
        if width >= available {
            return Ok(false);
        }
        self.solve_runtime(
            target.node,
            Size { width: AvailableSpace::MaxContent, height: AvailableSpace::MaxContent },
            measure,
        )?;
        let wanted = self.layout_of(target.node).size.width.min(available);
        if wanted > width {
            let mut style = self.style_of(target.node)?.clone();
            style.size.width = Dimension::length(wanted);
            Self::runtime(self.tree.set_style(target.node, style))?;
        } else {
            Self::runtime(self.tree.mark_dirty(target.node))?;
        }
        Ok(true)
    }

    /// Solve `root`, then resolve what depended on the solve until nothing moves.
    pub(super) fn solve_refined(
        &mut self,
        root: NodeId,
        available: Size<AvailableSpace>,
        measure: &mut Measure<'_>,
    ) -> Result<(), LayoutError> {
        if self.refined.is_empty() {
            return self.solve_runtime(root, available, measure);
        }
        let targets = self.reset_refined(root)?;
        self.solve_runtime(root, available, measure)?;
        for pass in 0..MAX_PASSES {
            let mut moved = false;
            for target in &targets {
                if target.refine.calc != LayoutCalc::default() {
                    moved |= self.resolve_calc(root, target, pass == 0)?;
                }
                // A row is measured once; later passes only follow `calc()`.
                if pass == 0 && target.refine.row {
                    moved |= self.widen_row(target, measure)?;
                }
            }
            if !moved {
                break;
            }
            self.solve_runtime(root, available, measure)?;
        }
        Ok(())
    }
}
