use super::context::SolveContext;
use super::helpers::is_visible;
use super::limits::LayoutError;
use super::model::LayoutNode;
use super::paths::node_at_path;
use super::types::{NodeBox, NodePlacement};

impl SolveContext<'_, '_> {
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
        if !self.allow_reuse {
            return Ok(false);
        }
        let Some(previous) = self.previous else {
            return Ok(false);
        };
        let key = (node.id, node.generation);
        if self.subtree_dirty.get(&key).copied().unwrap_or(true) {
            return Ok(false);
        }
        let Some(path) = previous.node_paths.get(&key) else {
            return Ok(false);
        };
        let Some(previous_node) = node_at_path(&previous.request.root, path) else {
            return Ok(false);
        };
        if previous_node != node {
            return Ok(false);
        }
        let Some(fingerprint) = self.subtree_fingerprints.get(&key).copied() else {
            return Ok(false);
        };
        if previous.fingerprints.get(&key).copied() != Some(fingerprint) {
            return Ok(false);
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
        if previous_placement.id != node.id
            || previous_placement.owner_id != placement.owner_id
            || previous_placement.rect != geometry.rect
            || previous_placement.content_rect != geometry.content_rect
            || previous_placement.clipped_rect != geometry.clipped_rect
            || previous_placement.visible != is_visible(geometry.clipped_rect)
            || previous.inherited_clips.get(&node.id).copied() != Some(placement.inherited_clip)
            || previous.containing_blocks.get(&node.id).copied() != Some(placement.containing_block)
        {
            return Ok(false);
        }
        let Some(previous_placements) = previous.result.placements.get(start..end) else {
            return Ok(false);
        };
        for old in previous_placements {
            let mut copied = *old;
            copied.source_order = self.placements.len();
            self.placements.push(copied);
            let inherited_clip = previous
                .inherited_clips
                .get(&old.id)
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout inherited clip is missing"))?;
            self.inherited_clips.insert(old.id, inherited_clip);
            let containing_block = previous
                .containing_blocks
                .get(&old.id)
                .copied()
                .ok_or_else(|| LayoutError::invalid("layout containing block is missing"))?;
            self.containing_blocks.insert(old.id, containing_block);
        }
        self.work.reused_nodes = self.work.reused_nodes.saturating_add(expected_count);
        Ok(true)
    }
}
