//! Inherited and subtree-wide retained styles: `color` and `filter`.
//!
//! Every node keeps its resolved foreground (`RetainedNode::resolved_foreground`): its own
//! `foreground` unless that is absent or `inherit`, then its parent's. It also keeps the `filter`
//! chain that paints it (`RetainedNode::resolved_filter`): its own functions followed by every
//! ancestor's, innermost first, as CSS applies a filter to the element's rendering and then to
//! the rendering of the element it sits in. Dirty nodes recompute both from their parent; a
//! change propagates to the descendants that depend on it and dirties them for paint, so an
//! ancestor's `text-white` or `grayscale` reaches descendants without a full-tree walk.
use super::{BTreeMap, DirtyFlags, EngineState, NodeGeneration, NodeId, PropertyValue};
use crate::style_css::{MAX_FILTER_FUNCTIONS, chain_text, parse_chain};

fn own_foreground(styles: &BTreeMap<String, PropertyValue>) -> Option<&str> {
    match styles.get("foreground") {
        Some(PropertyValue::Text(value)) if value.as_str() != "inherit" => Some(value.as_str()),
        _ => None,
    }
}

fn own_filter(styles: &BTreeMap<String, PropertyValue>) -> Option<&str> {
    match styles.get("filter") {
        Some(PropertyValue::Text(value)) if !value.as_str().is_empty() => Some(value.as_str()),
        _ => None,
    }
}

/// The chain of a node: its own functions, then its parent's resolved chain.
fn compose_filter(own: Option<&str>, parent: Option<&str>) -> Option<String> {
    let joined = match (own, parent) {
        (None, None) => return None,
        (Some(only), None) | (None, Some(only)) => only.to_owned(),
        (Some(own), Some(parent)) => format!("{own} {parent}"),
    };
    if joined.matches(')').count() > MAX_FILTER_FUNCTIONS {
        // The outermost ancestors' functions, past the cap, are dropped.
        return Some(chain_text(&parse_chain(&joined)));
    }
    Some(joined)
}

impl EngineState {
    /// Recompute the resolved foreground and filter chain of every node in `pending_dirty` and
    /// of the descendants a change reaches.
    pub(super) fn refresh_resolved_inheritance(
        &mut self,
        pending_dirty: &mut BTreeMap<(NodeId, NodeGeneration), DirtyFlags>,
    ) {
        let mut stack: Vec<NodeId> = pending_dirty.keys().map(|(id, _)| *id).collect();
        while let Some(id) = stack.pop() {
            let Some(node) = self.nodes.get(&id) else { continue };
            let parent = node.parent.and_then(|parent| self.nodes.get(&parent));
            let foreground = own_foreground(&node.styles)
                .map(str::to_owned)
                .or_else(|| parent.and_then(|parent| parent.resolved_foreground.clone()));
            let filter = compose_filter(
                own_filter(&node.styles),
                parent.and_then(|parent| parent.resolved_filter.as_deref()),
            );
            if node.resolved_foreground == foreground && node.resolved_filter == filter {
                continue;
            }
            let key = (node.handle.node(), node.handle.generation());
            let children = node.children.clone();
            if let Some(node) = self.node_mut(&id) {
                node.resolved_foreground = foreground;
                node.resolved_filter = filter;
            }
            *pending_dirty.entry(key).or_insert(DirtyFlags::NONE) |= DirtyFlags::PAINT;
            stack.extend(children);
        }
    }
}
