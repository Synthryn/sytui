//! Minimum and maximum sizes taken from the content: measured, then written back as lengths.

use taffy::prelude::{
    AvailableSpace, BoxSizing, Dimension, LengthPercentageAuto, NodeId, Position, Rect, Size,
};

use super::super::super::limits::LayoutError;
use super::super::super::style::{LayoutContentSize, LayoutContentSizes};
use super::super::{LayoutTree, Measure};
use super::Target;

impl LayoutTree {
    /// The border box `node` takes in `available` with no size or bounds of its own, or with
    /// `width` as its width. Its subtree is left to be solved again.
    fn content_size(
        &mut self,
        node: NodeId,
        width: Option<f32>,
        available: AvailableSpace,
        measure: &mut Measure<'_>,
    ) -> Result<Size<f32>, LayoutError> {
        let lowered = self.style_of(node)?.clone();
        let mut style = lowered.clone();
        style.size = Size::auto();
        style.min_size = Size::auto();
        style.max_size = Size::auto();
        style.position = Position::Relative;
        style.margin = Rect::zero();
        if let Some(width) = width {
            style.box_sizing = BoxSizing::BorderBox;
            style.size.width = Dimension::length(width);
        }
        Self::runtime(self.tree.set_style(node, style))?;
        let space = Size { width: available, height: AvailableSpace::MaxContent };
        self.solve_runtime(node, space, measure)?;
        let size = self.layout_of(node).size;
        Self::runtime(self.tree.set_style(node, lowered))?;
        Ok(size)
    }

    /// The width a bound of `fit-content` may fill: what the box around `target` leaves it.
    fn fit_room(&self, target: &Target) -> Result<f32, LayoutError> {
        let margin = self.layout_of(target.node).margin;
        let style = self.style_of(target.node)?;
        let room = match (self.tree.parent(target.node), target.area) {
            (Some(parent), _) if style.position == Position::Absolute => {
                self.inset_room(parent, style).0
            }
            (_, Some(area)) => area.width,
            (Some(parent), None) => self.inner_size(parent).width,
            (None, None) => 0.0,
        };
        Ok(room - margin.left - margin.right)
    }

    /// Write the width bounds `target` takes from its content, `fit` being its fit-content width.
    fn write_width_bounds(&mut self, target: &Target, fit: f32) -> Result<bool, LayoutError> {
        let Some((least, most)) = target.content else { return Ok(false) };
        let edges = self.box_edges(target.node)?.width;
        let cells = |bound| {
            let border_box = match bound {
                LayoutContentSize::Min => least,
                LayoutContentSize::Max => most,
                LayoutContentSize::Fit => fit,
            };
            LengthPercentageAuto::length((border_box - edges).max(0.0))
        };
        let LayoutContentSizes { min_width, max_width, .. } = target.refine.bounds;
        let mut style = self.style_of(target.node)?.clone();
        if let Some(bound) = min_width {
            style.min_size.width = cells(bound);
        }
        if let Some(bound) = max_width {
            style.max_size.width = cells(bound);
        }
        self.set_if_changed(target.node, style)
    }

    /// Follow the room of a box bounded by its fit-content width.
    pub(super) fn fit_width(&mut self, target: &Target) -> Result<bool, LayoutError> {
        let Some((least, most)) = target.content.filter(|_| target.refine.fits_width()) else {
            return Ok(false);
        };
        let room = self.fit_room(target)?;
        self.write_width_bounds(target, most.min(room.max(least)))
    }

    /// Measure the content of the boxes with width bounds and write the bounds: inner boxes
    /// first, so that what is around them counts theirs. Returns whether there were any.
    pub(super) fn bound_widths(
        &mut self,
        root: NodeId,
        targets: &mut [Target],
        measure: &mut Measure<'_>,
    ) -> Result<bool, LayoutError> {
        let mut rooms = Vec::new();
        for (index, target) in targets.iter().enumerate() {
            let LayoutContentSizes { min_width, max_width, .. } = target.refine.bounds;
            if min_width.is_some() || max_width.is_some() {
                // Measuring overwrites what the solve said about the room.
                rooms.push((index, self.fit_room(target)?));
            }
        }
        for &(index, _) in rooms.iter().rev() {
            let node = targets[index].node;
            let mut content = [0.0; 2];
            for (space, width) in [AvailableSpace::MinContent, AvailableSpace::MaxContent]
                .into_iter()
                .zip(&mut content)
            {
                // Under either constraint a fit-content width is that same content size.
                for inner in &targets[index + 1..] {
                    if inner.refine.fits_width()
                        && let Some((least, most)) = inner.content
                        && self.is_stale(root, inner.node, &[node])
                    {
                        let fit = if space == AvailableSpace::MinContent { least } else { most };
                        self.write_width_bounds(inner, fit)?;
                    }
                }
                *width = self.content_size(node, None, space, measure)?.width;
            }
            targets[index].content = Some((content[0], content[1]));
            self.write_width_bounds(&targets[index], content[1])?;
        }
        for &(index, room) in &rooms {
            if let Some((least, most)) = targets[index].content {
                self.write_width_bounds(&targets[index], most.min(room.max(least)))?;
            }
        }
        Ok(!rooms.is_empty())
    }

    /// Write the height bounds taken from the content of the boxes whose width moved since they
    /// were measured, inner boxes first. Returns the nodes that have to be solved again.
    pub(super) fn bound_heights(
        &mut self,
        root: NodeId,
        targets: &mut [Target],
        measure: &mut Measure<'_>,
    ) -> Result<Vec<NodeId>, LayoutError> {
        let mut changed = Vec::new();
        for target in targets.iter_mut().rev() {
            let LayoutContentSizes { min_height, max_height, .. } = target.refine.bounds;
            if min_height.is_none() && max_height.is_none() {
                continue;
            }
            let width = self.layout_of(target.node).size.width;
            if target.measured_at == Some(width)
                && !changed.iter().any(|inner| self.is_stale(root, *inner, &[target.node]))
            {
                continue;
            }
            target.measured_at = Some(width);
            let edges = self.box_edges(target.node)?.height;
            let space = AvailableSpace::Definite(width);
            let height = self.content_size(target.node, Some(width), space, measure)?.height;
            // A block is as high as its content whichever of the three keywords is written.
            let bound = LengthPercentageAuto::length(height - edges);
            let mut style = self.style_of(target.node)?.clone();
            if min_height.is_some() {
                style.min_size.height = bound;
            }
            if max_height.is_some() {
                style.max_size.height = bound;
            }
            self.set_if_changed(target.node, style)?;
            changed.push(target.node);
        }
        Ok(changed)
    }
}
