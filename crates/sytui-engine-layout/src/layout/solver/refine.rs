//! Sizes the runtime cannot work out in one solve.
//!
//! - `calc()`, `min()` and `max()` with a percentage whose basis mapping could not know: the
//!   runtime has no callback for them, so the parent is solved first and the length written back.
//!   A parent as wide as its content keeps the width it had with the child at `auto`, as in CSS.
//! - A shrink-wrapped row of `flex-basis: 0` items: the runtime adds up the bases, where CSS
//!   takes the row's max-content width.
//! - Minimum and maximum sizes taken from the content: the runtime bounds a box by lengths only,
//!   so the box is measured and the length written back.
//! - The height of a box as wide as its content in a column: the runtime takes it at the
//!   column's width.
//!
//! Every solve starts from the lowered styles again, so it equals a solve of a fresh tree.
//! Subtrees a stacked column has detached keep what their last solve gave them.

use std::sync::Arc;

use taffy::prelude::{
    AlignItems, AvailableSpace, BoxSizing, Dimension, Display, FlexDirection, LengthPercentage,
    LengthPercentageAuto, NodeId, Position, Size, Style,
};

use super::super::limits::LayoutError;
use super::super::model::{LayoutAxis, LayoutLength, LayoutNode, LayoutPosition};
use super::super::style::{
    LayoutCalc, LayoutCalcLength, LayoutCalcProperty, LayoutContentSize, LayoutContentSizes,
    LayoutDisplay,
};
use super::convert::float;
use super::{LayoutTree, Measure};

mod content_bounds;

/// Writes back before giving up: one per level of `calc()` nested inside `calc()`, and one for
/// the heights taken from the content.
const MAX_PASSES: usize = 5;

/// What the solver has to revisit about one node.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Refine {
    pub(super) calc: Option<Arc<[LayoutCalc]>>,
    row: bool,
    /// Bounds taken from the content.
    bounds: LayoutContentSizes,
    /// Whether the width is the content's narrowest or widest.
    content_width: bool,
    /// Whether a length of a child in flow is a share of this node's width.
    holds_calc: bool,
}

impl Refine {
    pub(super) fn of(node: &LayoutNode) -> Option<Self> {
        let row = is_zero_basis_row(node);
        let holds_calc = node.children.iter().any(|child| {
            child.calc.iter().any(|calc| is_width_share(calc.property))
                && !matches!(child.position, LayoutPosition::Absolute | LayoutPosition::Fixed)
        });
        let calc = (!node.calc.is_empty()).then(|| {
            // A sticky box's insets bound its scrollport clamp; they never move its flow box.
            let sticky = node.position == LayoutPosition::Sticky;
            node.calc.iter().filter(|calc| !(sticky && is_inset(calc.property))).cloned().collect()
        });
        let bounds = LayoutContentSizes {
            width: None,
            height: None,
            flex_basis: None,
            ..node.content_sizes
        };
        let content_width = matches!(
            node.content_sizes.width,
            Some(LayoutContentSize::Min | LayoutContentSize::Max)
        );
        (row || holds_calc
            || calc.is_some()
            || content_width
            || bounds != LayoutContentSizes::default())
        .then_some(Self { calc, row, bounds, content_width, holds_calc })
    }

    pub(super) fn calc(&self) -> &[LayoutCalc] {
        self.calc.as_deref().unwrap_or_default()
    }

    /// Whether a width bound depends on the room around the box.
    fn fits_width(&self) -> bool {
        let fit = Some(LayoutContentSize::Fit);
        self.bounds.min_width == fit || self.bounds.max_width == fit
    }

    fn sizes(&self, property: LayoutCalcProperty) -> bool {
        self.calc().iter().any(|calc| calc.property == property)
    }
}

/// Whether a percentage of `property` refers to the containing width.
const fn is_width_share(property: LayoutCalcProperty) -> bool {
    use LayoutCalcProperty as P;
    !matches!(
        property,
        P::Height | P::MinHeight | P::MaxHeight | P::Top | P::Bottom | P::RowGap | P::ColumnGap
    )
}

const fn is_inset(property: LayoutCalcProperty) -> bool {
    use LayoutCalcProperty as P;
    matches!(property, P::Top | P::Right | P::Bottom | P::Left)
}

/// Whether `node` is a row that must be measured to know its shrink-wrapped width.
fn is_zero_basis_row(node: &LayoutNode) -> bool {
    node.display == LayoutDisplay::Flex
        && node.direction == LayoutAxis::Row
        && !node.wrap
        && node.width == LayoutLength::Auto
        && node.content_sizes.width != Some(LayoutContentSize::Min)
        && node.children.iter().any(|child| {
            child.flex_grow > 0
                && matches!(child.flex_basis, LayoutLength::Fixed(0) | LayoutLength::Percent(0))
        })
}

fn is_row(style: &Style) -> bool {
    matches!(style.flex_direction, FlexDirection::Row | FlexDirection::RowReverse)
}

/// `length` in cells of `basis`, unrounded.
pub(crate) fn share(length: &LayoutCalcLength, basis: f32) -> f32 {
    match length {
        #[expect(clippy::cast_precision_loss, reason = "bounded cells and basis points")]
        LayoutCalcLength::Sum { basis_points, offset } => {
            basis * *basis_points as f32 / 10_000.0
                + *offset as f32 / LayoutCalcLength::OFFSET_SCALE as f32
        }
        LayoutCalcLength::Min(parts) => {
            parts.iter().map(|part| share(part, basis)).fold(f32::INFINITY, f32::min)
        }
        LayoutCalcLength::Max(parts) => {
            parts.iter().map(|part| share(part, basis)).fold(f32::NEG_INFINITY, f32::max)
        }
    }
}

/// What the shares in the `calc()` lengths of one node refer to.
pub(super) struct CalcBasis {
    /// The containing block.
    pub(super) containing: Size<f32>,
    /// What the node's own size is a share of.
    pub(super) area: Size<f32>,
    pub(super) own_width: f32,
    /// None when it follows the content.
    pub(super) own_height: Option<f32>,
    /// Whether the flex container it is in is a row; none in any other container.
    pub(super) main_is_row: Option<bool>,
    pub(super) basis_auto: bool,
    /// Whether the height of the containing block is known without its content. A percentage of an
    /// indefinite height is `auto`.
    pub(super) definite: bool,
    /// The column a narrower width becomes, where the content decides the container's.
    pub(super) kept_column: Option<f32>,
}

impl CalcBasis {
    /// Write the lengths `calcs` come to into `style`.
    pub(super) fn write(&self, calcs: &[LayoutCalc], style: &mut Style) {
        for calc in calcs {
            use LayoutCalcProperty as P;
            let cells = |basis: f32| share(&calc.length, basis).round();
            let size = |basis: f32| Dimension::length(cells(basis).max(0.0));
            let bound = |basis: f32| LengthPercentageAuto::length(cells(basis).max(0.0));
            let tall = |basis: f32| {
                if self.definite { bound(basis) } else { LengthPercentageAuto::auto() }
            };
            let offset = |basis: f32| LengthPercentageAuto::length(cells(basis));
            let padding = |basis: f32| LengthPercentage::length(cells(basis).max(0.0));
            let width = self.containing.width;
            match calc.property {
                P::Width => {
                    style.size.width = size(self.area.width);
                    if let Some(column) =
                        self.kept_column.filter(|column| self.area.width >= *column)
                    {
                        let width = style.size.width.value().max(column);
                        style.size.width = Dimension::length(width);
                    }
                    if self.main_is_row == Some(true) && self.basis_auto {
                        style.flex_basis = style.size.width;
                    }
                }
                P::Height if self.definite => {
                    style.size.height = size(self.area.height);
                    if self.main_is_row == Some(false) && self.basis_auto {
                        style.flex_basis = style.size.height;
                    }
                }
                P::Height => style.size.height = Dimension::auto(),
                P::MinWidth => style.min_size.width = bound(width),
                P::MaxWidth => style.max_size.width = bound(width),
                P::MinHeight => style.min_size.height = tall(self.containing.height),
                P::MaxHeight => style.max_size.height = tall(self.containing.height),
                P::FlexBasis => {
                    style.flex_basis = match self.main_is_row {
                        Some(true) => size(width),
                        Some(false) if self.definite => size(self.containing.height),
                        _ => Dimension::auto(),
                    };
                }
                P::MarginTop => style.margin.top = offset(width),
                P::MarginRight => style.margin.right = offset(width),
                P::MarginBottom => style.margin.bottom = offset(width),
                P::MarginLeft => style.margin.left = offset(width),
                P::PaddingTop => style.padding.top = padding(width),
                P::PaddingRight => style.padding.right = padding(width),
                P::PaddingBottom => style.padding.bottom = padding(width),
                P::PaddingLeft => style.padding.left = padding(width),
                P::Left => style.inset.left = offset(width),
                P::Right => style.inset.right = offset(width),
                P::Top if self.definite => style.inset.top = offset(self.containing.height),
                P::Bottom if self.definite => style.inset.bottom = offset(self.containing.height),
                P::Top => style.inset.top = LengthPercentageAuto::auto(),
                P::Bottom => style.inset.bottom = LengthPercentageAuto::auto(),
                P::ColumnGap => style.gap.width = padding(self.own_width),
                P::RowGap => style.gap.height = padding(self.own_height.unwrap_or(0.0)),
            }
        }
    }
}

/// What one pass writes for one node.
struct Target {
    id: u64,
    node: NodeId,
    depth: usize,
    refine: Refine,
    basis_auto: bool,
    /// The grid area of a grid item, from the first solve.
    area: Option<Size<f32>>,
    /// The narrowest and the widest its content is, where a width bound asks.
    content: Option<(f32, f32)>,
    /// The width its height bounds were measured at.
    measured_at: Option<f32>,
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

    pub(super) fn style_of(&self, node: NodeId) -> Result<&Style, LayoutError> {
        Self::runtime(self.tree.style(node))
    }

    pub(super) fn set_if_changed(
        &mut self,
        node: NodeId,
        style: Style,
    ) -> Result<bool, LayoutError> {
        if self.style_of(node)? == &style {
            return Ok(false);
        }
        Self::runtime(self.tree.set_style(node, style))?;
        Ok(true)
    }

    /// Whether CSS knows the height of `node` without looking at its content, which is what
    /// a percentage height below it needs.
    pub(super) fn definite_height(&self, node: NodeId) -> Result<bool, LayoutError> {
        let style = self.style_of(node)?;
        let height = style.size.height;
        if height == Dimension::length(height.value()) {
            return Ok(true);
        }
        let Some(parent) = self.parent_of(node) else {
            // A box on a line has its share of the block written as a length.
            return Ok(!self.on_line.contains_key(&u64::from(node)));
        };
        // A height named after the content is as unknown as an automatic one.
        if height.is_sizing_keyword() {
            return Ok(false);
        }
        if !height.is_auto() {
            return self.definite_height(parent);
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
                    && self.definite_height(parent)?
            }
            Display::Grid => stretched,
            _ => false,
        })
    }

    /// [`Self::definite_height`] of the node `id`.
    pub(crate) fn has_definite_height(&self, id: u64) -> Result<bool, LayoutError> {
        self.definite_height(self.entry(id)?.node)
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

    /// Fix the width of `root` as [`Self::pin_width`] does when it is a box on a line, which is as
    /// wide as its content.
    fn pin_line_box(&mut self, root: NodeId) -> Result<(), LayoutError> {
        let holds_calc = |id: u64| self.refined.get(&id).is_some_and(|refine| refine.holds_calc);
        let holder = self.on_line.get(&u64::from(root)).copied().is_some_and(holds_calc);
        if holder && self.style_of(root)?.size.width.is_auto() {
            let edges = self.box_edges(root)?.width;
            let mut style = self.style_of(root)?.clone();
            style.size.width = Dimension::length(self.layout_of(root).size.width - edges);
            Self::runtime(self.tree.set_style(root, style))?;
        }
        Ok(())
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
    pub(super) fn inner_size(&self, node: NodeId) -> Size<f32> {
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
            // The root's own style says what this solve fills.
            let Some(depth) = self.depth_below(root, entry.node).filter(|depth| *depth > 0) else {
                continue;
            };
            targets.push(Target {
                id: *id,
                node: entry.node,
                depth,
                refine: refine.clone(),
                basis_auto: entry.style.flex_basis.is_auto(),
                area: None,
                content: None,
                measured_at: None,
            });
        }
        // Parents first: a child resolves against what its parent became.
        targets.sort_unstable_by_key(|target| (target.depth, target.id));
        for target in &targets {
            let Some(mut style) = self.entries.get(&target.id).map(|entry| entry.style.clone())
            else {
                continue;
            };
            // A grid item's percentage and the room it fits refer to its area, which only the
            // runtime knows: the first solve takes the whole of it and reads it back.
            if self.in_grid(target.node)? {
                if target.refine.sizes(LayoutCalcProperty::Width)
                    || (target.refine.fits_width() && style.position != Position::Absolute)
                {
                    style.size.width = Dimension::percent(1.0);
                }
                if target.refine.sizes(LayoutCalcProperty::Height) {
                    style.size.height = Dimension::percent(1.0);
                }
            }
            self.set_if_changed(target.node, style)?;
        }
        Ok(targets)
    }

    /// Note the areas the first solve gave the grid items, and give back the width of those that
    /// took the whole area for their bounds alone.
    fn read_areas(&mut self, targets: &mut [Target]) -> Result<(), LayoutError> {
        for target in targets {
            if !self.in_grid(target.node)? {
                continue;
            }
            target.area = Some(self.layout_of(target.node).size);
            if target.refine.fits_width()
                && !target.refine.sizes(LayoutCalcProperty::Width)
                && let Some(width) =
                    self.entries.get(&target.id).map(|entry| entry.style.size.width)
            {
                let mut style = self.style_of(target.node)?.clone();
                style.size.width = width;
                self.set_if_changed(target.node, style)?;
            }
        }
        Ok(())
    }

    fn in_grid(&self, node: NodeId) -> Result<bool, LayoutError> {
        Ok(match self.tree.parent(node) {
            Some(parent) => self.style_of(parent)?.display == Display::Grid,
            None => false,
        })
    }

    /// Write the `calc()` lengths of one node from what the last solve gave its parent.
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
        if target.area.is_some() && !first {
            return Ok(false);
        }
        // A gap is a share of the box it sits in, which must not grow with it.
        if target.refine.sizes(LayoutCalcProperty::ColumnGap) {
            self.pin_width(root, target.node)?;
        }
        let mut style = self.style_of(target.node)?.clone();
        let absolute = style.position == Position::Absolute;
        let mut containing = self.inner_size(parent);
        // An absolute box measures against the padding box.
        if absolute {
            let padding = self.layout_of(parent).padding;
            containing.width += padding.left + padding.right;
            containing.height += padding.top + padding.bottom;
        }
        let own = self.inner_size(target.node);
        let container = self.style_of(parent)?;
        let basis = CalcBasis {
            containing,
            // A grid item's own size is measured against its area.
            area: target.area.unwrap_or(containing),
            own_width: own.width,
            own_height: self.definite_height(target.node)?.then_some(own.height),
            main_is_row: (container.display == Display::Flex).then(|| is_row(container)),
            basis_auto: target.basis_auto,
            definite: absolute || self.definite_height(parent)?,
            kept_column: content_sized.contains(&parent).then_some(float(self.units.columns)),
        };
        basis.write(target.refine.calc(), &mut style);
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
            // Two insets already say how wide it is.
            let (width, inset) = self.inset_room(parent, style);
            return Ok((!inset).then_some(width - margins));
        }
        // Its cell is known to the runtime alone.
        if container.display == Display::Grid
            && (container.grid_template_columns.len() > 1
                || matches!(
                    container.grid_template_columns.first(),
                    Some(taffy::GridTemplateComponent::Repeat(_))
                )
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

    /// The width an absolute box may take between its insets in `parent`, and whether both are
    /// given.
    fn inset_room(&self, parent: NodeId, style: &Style) -> (f32, bool) {
        let padding = self.layout_of(parent).padding;
        let basis = self.inner_size(parent).width + padding.left + padding.right;
        let sides = [style.inset.left, style.inset.right]
            .map(|side| side.resolve_to_option(basis, |_, _| 0.0));
        let room = basis - sides.into_iter().flatten().sum::<f32>();
        (room, sides.iter().all(Option::is_some))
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
        let whole = style.size.width == Dimension::max_content();
        if !(whole || style.size.width.is_auto() || style.size.width == Dimension::fit_content())
            || (container.display == Display::Flex && is_row(container) && style.flex_grow > 0.0)
        {
            return Ok(false);
        }
        let available = if whole { Some(f32::INFINITY) } else { self.room(root, target.node)? };
        let Some(available) = available else { return Ok(false) };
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

    /// Fix the boxes of a column that are as wide as their content at the width they were solved
    /// to, which their height then follows.
    fn settle_content_widths(&mut self, targets: &[Target]) -> Result<bool, LayoutError> {
        let mut changed = false;
        for target in targets.iter().filter(|target| target.refine.content_width) {
            let Some(parent) = self.tree.parent(target.node) else { continue };
            let container = self.style_of(parent)?;
            if container.display != Display::Flex || is_row(container) {
                continue;
            }
            let edges = self.box_edges(target.node)?.width;
            let mut style = self.style_of(target.node)?.clone();
            style.size.width = Dimension::length(self.layout_of(target.node).size.width - edges);
            changed |= self.set_if_changed(target.node, style)?;
        }
        Ok(changed)
    }

    /// What a length of `node` leaves out of its border box: padding and border in the content
    /// box model, nothing otherwise.
    pub(super) fn box_edges(&self, node: NodeId) -> Result<Size<f32>, LayoutError> {
        if self.style_of(node)?.box_sizing == BoxSizing::BorderBox {
            return Ok(Size::ZERO);
        }
        let layout = self.layout_of(node);
        Ok((layout.padding + layout.border).sum_axes())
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
        let mut targets = self.reset_refined(root)?;
        self.solve_runtime(root, available, measure)?;
        self.pin_line_box(root)?;
        self.read_areas(&mut targets)?;
        if self.bound_widths(root, &mut targets, measure)? {
            self.solve_runtime(root, available, measure)?;
        }
        // Nodes whose width comes from content, directly or through `calc()` of such a parent.
        let mut content_sized = Vec::new();
        for pass in 0..MAX_PASSES {
            let mut changed = self.bound_heights(root, &mut targets, measure)?;
            for target in &targets {
                // A row is measured once; later passes only follow `calc()`.
                if pass == 0 && target.refine.row && self.widen_row(root, target, measure)? {
                    changed.push(target.node);
                }
                // Below a node that changed, wait for the next solve. A grid item is resolved
                // once, against the area it was given.
                let first = pass == 0;
                if self.is_stale(root, target.node, &changed) && !(first && target.area.is_some()) {
                    continue;
                }
                if self.fit_width(target)? {
                    changed.push(target.node);
                }
                if target.refine.sizes(LayoutCalcProperty::Width)
                    && self.tree.parent(target.node).is_some_and(|at| content_sized.contains(&at))
                    && !content_sized.contains(&target.node)
                {
                    content_sized.push(target.node);
                }
                if target.refine.calc.is_some()
                    && self.resolve_calc(root, target, first, &content_sized)?
                {
                    changed.push(target.node);
                } else if target.refine.holds_calc && self.pin_width(root, target.node)? {
                    content_sized.push(target.node);
                }
            }
            if changed.is_empty() && !self.settle_content_widths(&targets)? {
                break;
            }
            self.solve_runtime(root, available, measure)?;
        }
        Ok(())
    }
}
