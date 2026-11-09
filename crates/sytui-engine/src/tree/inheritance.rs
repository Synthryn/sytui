//! CSS inheritance of the retained styles that inherit: `color`.
//!
//! Every node keeps its resolved foreground (`RetainedNode::resolved_foreground`): its own
//! `foreground` unless that is absent or `inherit`, then its parent's. Dirty nodes recompute it
//! from their parent; a change propagates to the descendants that depend on it and dirties them
//! for paint, so an ancestor's `text-white` reaches descendant text without a full-tree walk.
use super::{BTreeMap, DirtyFlags, EngineState, NodeGeneration, NodeId, PropertyValue};

fn own_foreground(styles: &BTreeMap<String, PropertyValue>) -> Option<&str> {
    match styles.get("foreground") {
        Some(PropertyValue::Text(value)) if value.as_str() != "inherit" => Some(value.as_str()),
        _ => None,
    }
}

impl EngineState {
    /// Recompute the resolved foreground of every node in `pending_dirty` and of the
    /// descendants a change reaches.
    pub(super) fn refresh_resolved_foreground(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) {
        let mut stack: Vec<NodeId> = pending_dirty.keys().map(|(id, _)| *id).collect();
        while let Some(id) = stack.pop() {
            let Some(node) = self.nodes.get(&id) else { continue };
            let parent = node.parent.and_then(|parent| self.nodes.get(&parent));
            let next = own_foreground(&node.styles)
                .map(str::to_owned)
                .or_else(|| parent.and_then(|parent| parent.resolved_foreground.clone()));
            if node.resolved_foreground == next {
                continue;
            }
            let key = (node.handle.node(), node.handle.generation());
            let children = node.children.clone();
            if let Some(node) = self.node_mut(&id) {
                node.resolved_foreground = next;
            }
            *pending_dirty.entry(key).or_insert(DirtyFlags::NONE) |= DirtyFlags::PAINT;
            stack.extend(children);
        }
    }
}
