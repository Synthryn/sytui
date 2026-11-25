//! Reuse of the previous solve's placements for subtrees that did not change, moved or not.

use super::context::SolveContext;
use super::helpers::{intersect, is_visible};
use super::limits::LayoutError;
use super::model::{LayoutNode, LayoutPlacement, LayoutRect};
use super::paths::node_at_path;
use super::types::{NodeBox, NodePlacement};
use super::work::LayoutSnapshot;

/// Whether `node` is an inline run or a chain of boxes that hold nothing but one.
fn holds_inline_run(node: &LayoutNode) -> bool {
    node.inline.is_some() || matches!(node.children.as_slice(), [only] if holds_inline_run(only))
}

/// `rect` moved by `shift`, or `None` when it leaves the coordinate range.
fn translated(rect: LayoutRect, shift: (i64, i64)) -> Option<LayoutRect> {
    Some(LayoutRect {
        x: i32::try_from(i64::from(rect.x) + shift.0).ok()?,
        y: i32::try_from(i64::from(rect.y) + shift.1).ok()?,
        ..rect
    })
}

const fn translated_box(node_box: NodeBox, shift: (i64, i64)) -> NodeBox {
    NodeBox { x: node_box.x + shift.0, y: node_box.y + shift.1, ..node_box }
}

impl<'previous> SolveContext<'_, 'previous> {
    /// The previous solve's children of `node`, looked up once for a node with enough children
    /// that matching each by position beats finding each by its path.
    pub(crate) fn prior_children(
        &self,
        node: &LayoutNode,
    ) -> Option<&'previous [std::rc::Rc<LayoutNode>]> {
        let previous = self.previous.filter(|_| self.allow_reuse && node.children.len() >= 16)?;
        let path = previous.node_paths.get(&(node.id, node.generation))?;
        node_at_path(&previous.request.root, path).map(|prior| prior.children.as_slice())
    }
}

impl SolveContext<'_, '_> {
    /// Append `previous_placements`, a reused subtree's placements, moved by `shift`. A scrolled
    /// container moves every box of an unchanged subtree alike, and each placement then differs
    /// from its earlier self by the shift and the clip it meets. `false`, with nothing appended,
    /// when a descendant has a clip of its own (its clip would not move by the shift alone), is
    /// an overlay, or has no containing block recorded.
    fn copy_translated(
        &mut self,
        previous: &LayoutSnapshot,
        previous_placements: &[LayoutPlacement],
        clip: Option<LayoutRect>,
        shift: (i64, i64),
    ) -> bool {
        let movable = previous_placements.iter().all(|old| {
            !old.is_overlay
                && old.inherited_clip == clip
                && translated(old.rect, shift).is_some()
                && translated(old.content_rect, shift).is_some()
        });
        if !movable {
            return false;
        }
        let first = self.placements.len();
        for old in previous_placements {
            let (Some(rect), Some(content_rect)) =
                (translated(old.rect, shift), translated(old.content_rect, shift))
            else {
                continue;
            };
            let clipped_rect = intersect(clip, rect);
            let mut copied = *old;
            copied.rect = rect;
            copied.content_rect = content_rect;
            copied.clipped_rect = clipped_rect;
            copied.visible = is_visible(clipped_rect);
            copied.source_order = self.placements.len();
            let Some(block) = previous.containing_blocks.get(&old.id).copied() else {
                // No block recorded: the subtree is placed anew, which rewrites what was added.
                self.placements.truncate(first);
                return false;
            };
            self.placements.push(copied);
            self.containing_blocks.insert(old.id, block.map(|block| translated_box(block, shift)));
        }
        true
    }

    pub(crate) fn place_or_reuse(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<(), LayoutError> {
        if self.try_reuse(node, node_box, placement)? {
            return Ok(());
        }
        self.place_node(node, node_box, placement)
    }

    pub(crate) fn try_reuse(
        &mut self,
        node: &LayoutNode,
        node_box: NodeBox,
        placement: NodePlacement,
    ) -> Result<bool, LayoutError> {
        let prior = self.prior_node.take();
        if !self.allow_reuse {
            return Ok(false);
        }
        // A run's lead depends on its siblings, which this subtree's fingerprint does not cover.
        if holds_inline_run(node) {
            return Ok(false);
        }
        let Some(previous) = self.previous else {
            return Ok(false);
        };
        let key = (node.id, node.generation);
        if self.subtree_dirty.get(&key).copied().unwrap_or(!self.skipping) {
            return Ok(false);
        }
        // The very allocation the previous solve placed at this position: unchanged by identity,
        // with the fingerprint it had.
        if !prior.is_some_and(|prior| std::ptr::eq(prior, node)) {
            let Some(path) = previous.node_paths.get(&key) else {
                return Ok(false);
            };
            let Some(previous_node) = node_at_path(&previous.request.root, path) else {
                return Ok(false);
            };
            if !std::ptr::eq(previous_node, node) && previous_node != node {
                return Ok(false);
            }
            let Some(fingerprint) = self.subtree_fingerprints.get(&key).copied() else {
                return Ok(false);
            };
            if previous.fingerprints.get(&key).copied() != Some(fingerprint) {
                return Ok(false);
            }
        }
        let geometry = Self::node_geometry(node, node_box, placement.inherited_clip)?;
        let Some((start, end)) = previous.placement_ranges.get(&node.id).copied() else {
            return Ok(false);
        };
        let expected_count = self.subtree_counts.get(&key).copied().unwrap_or(0);
        if end.saturating_sub(start) != expected_count {
            return Ok(false);
        }
        let Some(previous_placement) = previous.result.placements.get(start).copied() else {
            return Ok(false);
        };
        let shift = (
            i64::from(geometry.rect.x) - i64::from(previous_placement.rect.x),
            i64::from(geometry.rect.y) - i64::from(previous_placement.rect.y),
        );
        let moved = shift != (0, 0);
        let same_box = if moved {
            geometry.rect.width == previous_placement.rect.width
                && geometry.rect.height == previous_placement.rect.height
                && translated(previous_placement.content_rect, shift) == Some(geometry.content_rect)
        } else {
            previous_placement.rect == geometry.rect
                && previous_placement.content_rect == geometry.content_rect
                && previous_placement.clipped_rect == geometry.clipped_rect
                && previous_placement.visible == is_visible(geometry.clipped_rect)
        };
        let previous_block = previous.containing_blocks.get(&node.id).copied();
        let same_block = if moved {
            previous_block.map(|block| block.map(|block| translated_box(block, shift)))
                == Some(placement.containing_block)
        } else {
            previous_block == Some(placement.containing_block)
        };
        if previous_placement.id != node.id
            || previous_placement.owner_id != placement.owner_id
            || !same_box
            || previous.inherited_clips.get(&node.id).copied() != Some(placement.inherited_clip)
            || !same_block
        {
            return Ok(false);
        }
        let Some(previous_placements) = previous.result.placements.get(start..end) else {
            return Ok(false);
        };
        if moved {
            if !self.copy_translated(previous, previous_placements, placement.inherited_clip, shift)
            {
                return Ok(false);
            }
        } else if previous_placements
            .first()
            .is_some_and(|first| first.source_order == self.placements.len())
        {
            // The run keeps its position in the result, so every source order is already right.
            self.placements.extend_from_slice(previous_placements);
        } else {
            for old in previous_placements {
                let mut copied = *old;
                copied.source_order = self.placements.len();
                self.placements.push(copied);
            }
        }
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(expected_count);
        Ok(true)
    }
}
