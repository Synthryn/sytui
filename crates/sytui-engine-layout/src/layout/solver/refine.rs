//! Sizes the runtime cannot work out in one solve.
//!
//! - `calc()` with a percentage whose basis mapping could not know: the runtime has no callback
//!   for it, so the parent is solved first and the size written back. A parent as wide as its
//!   content keeps the width it had with the child at `auto`, as in CSS.
//! - A shrink-wrapped row of `flex-basis: 0` items: the runtime adds up the bases, where CSS
//!   takes the row's max-content width.
//!
//! Every solve starts from the lowered styles again, so it equals a solve of a fresh tree.
//! Subtrees a stacked column has detached keep what their last solve gave them.

use taffy::prelude::{
    AlignItems, AvailableSpace, Dimension, Display, FlexDirection, NodeId, Position, Size, Style,
};

use super::super::limits::LayoutError;
use super::super::model::{LayoutAxis, LayoutLength, LayoutNode, LayoutPosition};
use super::super::style::{LayoutCalc, LayoutCalcLength, LayoutDisplay};
use super::{LayoutTree, Measure};

/// Writes back before giving up: one per level of `calc()` nested inside `calc()`.
const MAX_PASSES: usize = 4;

/// What the solver has to revisit about one node.
#[derive(Clone, Copy, Debug)]
pub(super) struct Refine {
    calc: LayoutCalc,
    row: bool,
    /// Whether the width of a child in flow is a share of this node's width.
    holds_calc: bool,
}

impl Refine {
    pub(super) fn of(node: &LayoutNode) -> Option<Self> {
        let row = is_zero_basis_row(node);
        let holds_calc = node.children.iter().any(|child| {
            child.calc.width.is_some()
                && !matches!(child.position, LayoutPosition::Absolute | LayoutPosition::Fixed)
        });
        (row || holds_calc || node.calc != LayoutCalc::default()).then_some(Self {
            calc: node.calc,
            row,
            holds_calc,
        })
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

    /// Whether the width of `node` is known without looking at its content.
    fn definite_width(&self, root: NodeId, node: NodeId) -> Result<bool, LayoutError> {
        let Some(parent) = self.tree.parent(node).filter(|_| node != root) else {
            return Ok(true);
        };
        let style = self.style_of(node)?;
        let width = style.size.width;
        if width == Dimension::length(width.value()) {
            return Ok(true);
        }
        if width == Dimension::percent(width.value()) {
            return self.definite_width(root, parent);
        }
        if !width.is_auto() {
            return Ok(false);
        }
        if style.position == Position::Absolute {
            return Ok(!style.inset.left.is_auto() && !style.inset.right.is_auto());
        }
        let container = self.style_of(parent)?;
        let fills = match container.display {
            Display::Flex if is_row(container) => {
                style.flex_grow > 0.0 && !style.flex_basis.is_auto()
            }
            Display::Flex => {
                style.align_self.unwrap_or(container.align_items) == AlignItems::STRETCH
                    && !style.margin.left.is_auto()
                    && !style.margin.right.is_auto()
            }
            Display::Grid => {
                style.justify_self.unwrap_or(container.justify_items) == AlignItems::STRETCH
            }
            _ => true,
        };
        Ok(fills && self.definite_width(root, parent)?)
    }

    /// Fix a content-derived width at what the last solve gave it, so that a child resolved
    /// against it cannot change it. Returns whether the width was content-derived.
    fn pin_width(&mut self, root: NodeId, node: NodeId) -> Result<bool, LayoutError> {
        if self.definite_width(root, node)? {
            return Ok(false);
        }
        let mut style = self.style_of(node)?.clone();
        style.size.width = Dimension::length(self.layout_of(node).size.width);
        if let Some(parent) = self.tree.parent(node) {
            let container = self.style_of(parent)?;
            if container.display == Display::Flex && is_row(container) {
                style.flex_basis = style.size.width;
                style.flex_grow = 0.0;
                style.flex_shrink = 0.0;
            }
        }
        Self::runtime(self.tree.set_style(node, style))?;
        Ok(true)
    }

    /// Whether `node` or a node above it is in `changed`, so that its layout is out of date.
    fn is_stale(&self, root: NodeId, node: NodeId, changed: &[NodeId]) -> bool {
        let mut at = Some(node);
        while let Some(current) = at {
            if changed.contains(&current) {
                return true;
            }
            at = self.tree.parent(current).filter(|_| current != root);
        }
        false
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
    ///
    /// A width taken from a parent in `content_sized` keeps one column: CSS lets the content of a
    /// zero-width box overflow and stay visible, but cells draw text only inside its box.
    fn resolve_calc(
        &mut self,
        root: NodeId,
        target: &Target,
        first: bool,
        content_sized: &[NodeId],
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
            if style.size.width.value() < 1.0
                && basis.width >= 1.0
                && content_sized.contains(&parent)
            {
                style.size.width = Dimension::length(1.0);
            }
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

    /// The widest the border box of `node` may become; `None` when its insets or its grid cell
    /// have already sized it.
    fn room(&self, root: NodeId, node: NodeId) -> Result<Option<f32>, LayoutError> {
        let Some(parent) = self.tree.parent(node) else { return Ok(None) };
        let style = self.style_of(node)?;
        let container = self.style_of(parent)?;
        let layout = self.layout_of(node);
        let margins = layout.margin.left + layout.margin.right;
        if style.position == Position::Absolute {
            let padding = self.layout_of(parent).padding;
            let basis = self.inner_size(parent).width + padding.left + padding.right;
            let sides = [style.inset.left, style.inset.right]
                .map(|side| side.resolve_to_option(basis, |_, _| 0.0));
            // Two insets already say how wide it is.
            if let [Some(_), Some(_)] = sides {
                return Ok(None);
            }
            return Ok(Some(basis - sides.into_iter().flatten().sum::<f32>() - margins));
        }
        // Its cell is known to the runtime alone.
        if container.display == Display::Grid
            && (container.grid_template_columns.len() > 1
                || style.justify_self.unwrap_or(container.justify_items) == AlignItems::STRETCH)
        {
            return Ok(None);
        }
        // A wrapper as wide as its content has no room of its own to give: it grows with the row.
        let mut inner = None;
        if let Some(above) = self.tree.parent(parent).filter(|_| parent != root) {
            let above = self.style_of(above)?;
            if container.size.width.is_auto()
                && container.max_size.width.is_auto()
                && !(above.display == Display::Flex && is_row(above))
                && !self.definite_width(root, parent)?
            {
                let layout = self.layout_of(parent);
                let edges = layout.padding.left
                    + layout.padding.right
                    + layout.border.left
                    + layout.border.right;
                inner = self.room(root, parent)?.map(|room| room - edges);
            }
        }
        Ok(Some(inner.unwrap_or_else(|| self.inner_size(parent).width) - margins))
    }

    /// Widen a shrink-wrapped zero-basis row to `min(max-content, available)`. Returns whether
    /// the row was measured, which leaves its subtree to be solved again.
    fn widen_row(
        &mut self,
        root: NodeId,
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
        let Some(available) = self.room(root, target.node)? else { return Ok(false) };
        let width = self.layout_of(target.node).size.width;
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
        // Nodes whose width comes from content, directly or through `calc()` of such a parent.
        let mut content_sized = Vec::new();
        for pass in 0..MAX_PASSES {
            let mut changed = Vec::new();
            for target in &targets {
                // A row is measured once; later passes only follow `calc()`.
                if pass == 0 && target.refine.row && self.widen_row(root, target, measure)? {
                    changed.push(target.node);
                }
                // Below a node that changed, wait for the next solve. A grid item is read back
                // from the first one only.
                let first = pass == 0;
                if self.is_stale(root, target.node, &changed)
                    && !(first && self.in_grid(target.node)?)
                {
                    continue;
                }
                if target.refine.calc.width.is_some()
                    && self.tree.parent(target.node).is_some_and(|at| content_sized.contains(&at))
                    && !content_sized.contains(&target.node)
                {
                    content_sized.push(target.node);
                }
                if target.refine.calc != LayoutCalc::default()
                    && self.resolve_calc(root, target, first, &content_sized)?
                {
                    changed.push(target.node);
                } else if target.refine.holds_calc && self.pin_width(root, target.node)? {
                    content_sized.push(target.node);
                }
            }
            if changed.is_empty() {
                break;
            }
            self.solve_runtime(root, available, measure)?;
        }
        Ok(())
    }
}
