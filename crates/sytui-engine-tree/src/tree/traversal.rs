//! Read-only traversal of the retained tree: roots, children, snapshots and subtree walks.

use std::collections::BTreeSet;

use sytui_engine_core::IdSet;

use super::{
    Engine, EngineError, EngineResult, EngineState, HostHandle, InvalidationRevision,
    LayoutScrollIntent, NodeId, NodeKind, NodeSnapshotRef, RetainedNode,
};

impl Engine {
    /// Returns root handles in retained creation order.
    pub fn roots(&self) -> Vec<HostHandle> {
        self.state
            .roots
            .iter()
            .filter_map(|id| self.state.nodes.get(id).map(|node| node.handle))
            .collect()
    }

    /// Returns the retained handles some category was dirtied on after revision `since`, in
    /// identifier order. Text and merged styles only change together with such a mark.
    pub fn dirtied_since(&self, since: InvalidationRevision) -> Vec<HostHandle> {
        self.state.nodes.dirtied_after(since).map(|node| node.handle).collect()
    }

    /// Visits nodes reachable from retained roots in deterministic preorder.
    ///
    /// The visitor borrows node text, properties, and class source directly
    /// from the retained tree. Returning `false` stops traversal and makes the
    /// method return `false`; `true` means every retained scene node was visited.
    ///
    /// # Errors
    ///
    /// Returns an error if retained tree structure references a missing node.
    pub fn visit_scene<'a>(
        &'a self,
        mut visitor: impl FnMut(NodeSnapshotRef<'a>) -> bool,
    ) -> EngineResult<bool> {
        for root in &self.state.roots {
            if !self.visit_scene_node(*root, None, &mut visitor)? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    /// The handle of the node `id` in the scene; `None` when no node of that generation is
    /// reachable from a root.
    #[must_use]
    pub fn scene_handle(&self, id: u64, generation: u64) -> Option<HostHandle> {
        let handle = self.scene_node(NodeId::new(id).ok()?)?.handle();
        (handle.generation().get() == generation).then_some(handle)
    }

    /// The node `id`, in whatever generation, when it is reachable from a root.
    #[must_use]
    pub fn scene_node(&self, id: NodeId) -> Option<NodeSnapshotRef<'_>> {
        let nodes = &self.state.nodes;
        let node = nodes.get(&id)?;
        let parent = match node.parent {
            Some(parent) => Some(nodes.get(&parent)?),
            None => None,
        };
        let mut top = parent.unwrap_or(node);
        while let Some(above) = top.parent {
            top = nodes.get(&above)?;
        }
        self.state
            .roots
            .contains(&top.handle.node())
            .then(|| NodeSnapshotRef::from_retained(node, parent.map(|parent| parent.handle)))
    }

    fn visit_scene_node<'a>(
        &'a self,
        id: NodeId,
        parent: Option<HostHandle>,
        visitor: &mut impl FnMut(NodeSnapshotRef<'a>) -> bool,
    ) -> EngineResult<bool> {
        let node = self
            .state
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained scene node disappeared"))?;
        if !visitor(NodeSnapshotRef::from_retained(node, parent)) {
            return Ok(false);
        }
        for child in &node.children {
            if !self.visit_scene_node(*child, Some(node.handle), visitor)? {
                return Ok(false);
            }
        }
        Ok(true)
    }
}

impl EngineState {
    #[cfg(feature = "unsent-mutations")]
    pub(super) fn preceding_sibling_ids(&self, target: NodeId) -> Vec<NodeId> {
        let Some(parent) = self.nodes.get(&target).and_then(|node| node.parent) else {
            return Vec::new();
        };
        let Some(parent) = self.nodes.get(&parent) else { return Vec::new() };
        let Some(position) = parent.children.iter().position(|child| *child == target) else {
            return Vec::new();
        };
        parent.children[..position].to_vec()
    }

    #[cfg(feature = "unsent-mutations")]
    pub(super) fn ancestor_ids(&self, mut current: Option<NodeId>) -> Vec<NodeId> {
        let mut ancestors = Vec::new();
        let mut seen = std::collections::BTreeSet::new();
        while let Some(id) = current {
            if !seen.insert(id) || ancestors.len() >= crate::MAX_LAYOUT_DEPTH {
                break;
            }
            ancestors.push(id);
            current = self.nodes.get(&id).and_then(|node| node.parent);
        }
        ancestors
    }

    pub(super) fn layout_dirty_ids(&self) -> Vec<u64> {
        if !self.layout_cache.has_result() {
            return self
                .nodes
                .values()
                .filter(|node| !self.is_detached_node(node.handle.node()))
                .map(|node| node.handle.node().get())
                .collect();
        }
        self.nodes
            .layout_dirtied_after(self.layout_revision)
            .filter(|node| !self.is_detached_node(node.handle.node()))
            .map(|node| node.handle.node().get())
            .collect()
    }

    /// The nodes waiting to be scrolled, without those that have gone from the tree.
    pub(super) fn scrolled_nodes(&self) -> BTreeSet<u64> {
        let here = |intent: &&LayoutScrollIntent| {
            NodeId::new(intent.node_id).is_ok_and(|id| {
                let generation = self.nodes.get(&id).map(|node| node.handle.generation().get());
                generation == Some(intent.generation) && !self.is_detached_node(id)
            })
        };
        self.pending_scroll_intents.iter().filter(here).map(|intent| intent.node_id).collect()
    }

    /// The root of the innermost overlay that holds `node`; `None` in the page.
    pub(super) fn overlay_around(&self, node: NodeId) -> Option<NodeId> {
        let mut current = self.nodes.get(&node);
        while let Some(node) = current {
            if crate::layout_mapping::is_overlay_root(node).unwrap_or(false) {
                return Some(node.handle.node());
            }
            current = node.parent.and_then(|parent| self.nodes.get(&parent));
        }
        None
    }

    pub(super) fn is_detached_node(&self, id: NodeId) -> bool {
        let mut current = Some(id);
        while let Some(current_id) = current {
            if self.detached.contains(&current_id) {
                return true;
            }
            current = self.nodes.get(&current_id).and_then(|node| node.parent);
        }
        false
    }

    pub(super) fn create_root(&mut self, handle: HostHandle) -> EngineResult<bool> {
        self.check_or_set_session(handle.session())?;
        self.ensure_capacity()?;
        if self.nodes.contains_key(&handle.node()) {
            return Err(EngineError::invalid_state("retained node already exists"));
        }
        self.admit_new_handle(handle)?;
        self.nodes.insert(
            handle.node(),
            std::sync::Arc::new(RetainedNode::new(handle, NodeKind::Root, None)),
        );
        self.roots.push(handle.node());
        Ok(true)
    }

    pub(super) fn create_child(
        &mut self,
        handle: HostHandle,
        parent: HostHandle,
        kind: NodeKind,
        text: Option<&str>,
    ) -> EngineResult<bool> {
        self.check_or_set_session(handle.session())?;
        self.check_session(parent)?;
        if self.nodes.contains_key(&handle.node()) {
            return Err(EngineError::invalid_state("retained node already exists"));
        }
        let parent_id = self.require_handle(parent)?;
        self.ensure_container(parent_id)?;
        let parent_depth = self.depth(parent_id)?;
        if parent_depth >= usize::from(self.limits.max_nesting_depth()) {
            return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
        }
        self.ensure_capacity()?;
        if let Some(text) = text {
            self.ensure_text_limit(text)?;
        }
        self.admit_new_handle(handle)?;

        let mut node = RetainedNode::new(handle, kind, text.map(str::to_owned));
        node.parent = Some(parent_id);
        self.nodes.insert(handle.node(), std::sync::Arc::new(node));
        self.node_mut(parent.node())
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .push(handle.node());
        Ok(true)
    }

    pub(super) fn append(&mut self, parent: HostHandle, child: HostHandle) -> EngineResult<bool> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        if parent_id == child_id {
            return Err(EngineError::invalid_state("retained tree cannot contain a self-child"));
        }
        self.ensure_container(parent_id)?;
        if self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .kind
            == NodeKind::Root
        {
            return Err(EngineError::invalid_state("a root cannot be appended"));
        }
        self.ensure_not_descendant(parent_id, child_id)?;
        self.ensure_reparent_depth(parent_id, child_id)?;

        let old_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if old_parent == Some(parent_id)
            && self
                .nodes
                .get(&parent_id)
                .is_some_and(|node| node.children.last() == Some(&child_id))
        {
            return Ok(false);
        }
        if let Some(old_parent) = old_parent {
            self.node_mut(old_parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|id| *id != child_id);
        } else {
            self.detached.remove(&child_id);
        }
        self.node_mut(child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = Some(parent_id);
        self.node_mut(parent_id)
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .push(child_id);
        Ok(true)
    }

    pub(super) fn remove(&mut self, parent: HostHandle, child: HostHandle) -> EngineResult<bool> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        self.ensure_container(parent_id)?;
        if parent_id == child_id {
            return Err(EngineError::invalid_state("retained tree cannot contain a self-child"));
        }
        let child_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if child_parent != Some(parent_id) {
            return Err(EngineError::invalid_state("retained child is not attached to parent"));
        }
        let mut subtree = Vec::new();
        self.collect_subtree(child_id, &mut subtree)?;
        self.unhittable.extend(subtree);
        self.node_mut(parent_id)
            .ok_or_else(|| EngineError::internal("validated parent disappeared"))?
            .children
            .retain(|id| *id != child_id);
        self.node_mut(child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = None;
        self.detached.insert(child_id);
        Ok(true)
    }

    pub(super) fn delete(
        &mut self,
        handle: HostHandle,
        budget: &mut Option<&mut dyn crate::RichStyleBudget>,
    ) -> EngineResult<bool> {
        let id = self.require_handle(handle)?;
        let parent = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?
            .parent;
        if let Some(parent) = parent {
            self.node_mut(parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|child| *child != id);
        }
        self.roots.retain(|root| *root != id);
        self.detached.remove(&id);
        let mut subtree = Vec::new();
        self.collect_subtree(id, &mut subtree)?;
        self.unhittable.extend_from_slice(&subtree);
        for child in subtree.iter().rev() {
            let node = self
                .nodes
                .remove(child)
                .ok_or_else(|| EngineError::internal("retained subtree node disappeared"))?;
            self.exiting.remove(child);
            let bytes = if budget.is_some() {
                super::rich_residency::rich_node_bytes(&node, crate::RichStyleMeasure::Resident)?
            } else {
                0
            };
            let result: EngineResult<()> =
                (|| {
                    for axis in [crate::ScrollAxis::Rows, crate::ScrollAxis::Columns] {
                        let generation = node.handle.generation().get();
                        self.pending_scroll_intents.remove(&LayoutScrollIntent::new(
                            child.get(),
                            generation,
                            axis,
                        ));
                    }
                    self.handles
                        .as_mut()
                        .ok_or_else(|| EngineError::internal("retained handle arena disappeared"))?
                        .release(node.handle)?;
                    if self.style_evidence.get(*child).is_some_and(|(generation, _)| {
                        *generation == node.handle.generation().get()
                    }) {
                        self.style_evidence.remove(*child);
                    }
                    Ok(())
                })();
            drop(node);
            crate::release_rich(budget, bytes)?;
            result?;
        }
        Ok(true)
    }

    pub(super) fn collect_subtree(&self, id: NodeId, output: &mut Vec<NodeId>) -> EngineResult<()> {
        output.push(id);
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        for child in &node.children {
            self.collect_subtree(*child, output)?;
        }
        Ok(())
    }

    pub(super) fn insert_before(
        &mut self,
        parent: HostHandle,
        child: HostHandle,
        before: HostHandle,
    ) -> EngineResult<bool> {
        let parent_id = self.require_handle(parent)?;
        let child_id = self.require_handle(child)?;
        let before_id = self.require_handle(before)?;
        self.ensure_container(parent_id)?;
        if parent_id == child_id || parent_id == before_id || child_id == before_id {
            return Err(EngineError::invalid_state("insert-before handles must be distinct"));
        }
        if self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .kind
            == NodeKind::Root
        {
            return Err(EngineError::invalid_state("a root cannot be inserted as a child"));
        }
        self.ensure_not_descendant(parent_id, child_id)?;
        self.ensure_reparent_depth(parent_id, child_id)?;
        let before_parent = self
            .nodes
            .get(&before_id)
            .ok_or_else(|| EngineError::internal("validated before node disappeared"))?
            .parent;
        if before_parent != Some(parent_id) {
            return Err(EngineError::invalid_state("before node is not attached to parent"));
        }
        let old_parent = self
            .nodes
            .get(&child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent;
        if old_parent == Some(parent_id)
            && self.nodes.get(&parent_id).and_then(|node| {
                node.children
                    .iter()
                    .position(|id| *id == child_id)
                    .and_then(|index| node.children.get(index + 1))
            }) == Some(&before_id)
        {
            return Ok(false);
        }
        if let Some(old_parent) = old_parent {
            self.node_mut(old_parent)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .children
                .retain(|id| *id != child_id);
        } else {
            self.detached.remove(&child_id);
        }
        let before_index = self
            .nodes
            .get(&parent_id)
            .and_then(|node| node.children.iter().position(|id| *id == before_id))
            .ok_or_else(|| EngineError::internal("before node disappeared from parent"))?;
        self.node_mut(parent_id)
            .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
            .children
            .insert(before_index, child_id);
        self.node_mut(child_id)
            .ok_or_else(|| EngineError::internal("validated child disappeared"))?
            .parent = Some(parent_id);
        Ok(true)
    }

    pub(super) fn ensure_container(&self, id: NodeId) -> EngineResult<()> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("validated node disappeared"))?;
        if node.kind == NodeKind::Text {
            return Err(EngineError::invalid_state("text nodes cannot contain children"));
        }
        Ok(())
    }

    pub(super) fn depth(&self, id: NodeId) -> EngineResult<usize> {
        let mut depth = 1_usize;
        let mut current = id;
        while let Some(parent) = self
            .nodes
            .get(&current)
            .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
            .parent
        {
            depth = depth.saturating_add(1);
            if depth > usize::from(self.limits.max_nesting_depth()) {
                return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
            }
            current = parent;
        }
        Ok(depth)
    }

    pub(super) fn ensure_not_descendant(&self, parent: NodeId, child: NodeId) -> EngineResult<()> {
        let mut current = Some(parent);
        while let Some(id) = current {
            if id == child {
                return Err(EngineError::invalid_state(
                    "retained tree append would create a cycle",
                ));
            }
            current = self
                .nodes
                .get(&id)
                .ok_or_else(|| EngineError::internal("retained parent disappeared"))?
                .parent;
        }
        Ok(())
    }

    pub(super) fn ensure_reparent_depth(&self, parent: NodeId, child: NodeId) -> EngineResult<()> {
        let parent_depth = self.depth(parent)?;
        let child_height = self.subtree_height(child)?;
        if parent_depth.saturating_add(child_height) > usize::from(self.limits.max_nesting_depth())
        {
            return Err(EngineError::invalid_state("retained tree nesting depth exceeded"));
        }
        Ok(())
    }

    pub(super) fn subtree_height(&self, id: NodeId) -> EngineResult<usize> {
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained node disappeared"))?;
        let mut child_height = 0;
        for child in &node.children {
            child_height = child_height.max(self.subtree_height(*child)?);
        }
        Ok(child_height.saturating_add(1))
    }

    pub(super) fn walk_reachable(
        &self,
        id: NodeId,
        depth: usize,
        reachable: &mut IdSet<NodeId>,
    ) -> EngineResult<()> {
        if depth > usize::from(self.limits.max_nesting_depth()) {
            return Err(EngineError::internal("retained tree nesting depth exceeded"));
        }
        if !reachable.insert(id) {
            return Err(EngineError::internal("retained tree contains a cycle or duplicate child"));
        }
        let node = self
            .nodes
            .get(&id)
            .ok_or_else(|| EngineError::internal("retained child disappeared"))?;
        if node.kind == NodeKind::Text && !node.children.is_empty() {
            return Err(EngineError::internal("text node has retained children"));
        }
        for child in &node.children {
            let child_node = self
                .nodes
                .get(child)
                .ok_or_else(|| EngineError::internal("retained child disappeared"))?;
            if child_node.parent != Some(id) {
                return Err(EngineError::internal("retained parent link is broken"));
            }
            self.walk_reachable(*child, depth.saturating_add(1), reachable)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch,
        NodeGeneration, PropertyValue, SessionId, TransactionId,
    };

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
    }

    #[test]
    fn scene_visitor_reuses_retained_payload_allocations() {
        let root = handle(1);
        let child = handle(2);
        let mut engine = Engine::new();
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: child, parent: root, text: text("content") },
                Mutation::SetProperty {
                    handle: child,
                    name: text("semanticName"),
                    value: PropertyValue::Text(text("label")),
                },
                Mutation::SetStyleClasses { handle: child, source: text("p-1") },
                Mutation::Append { parent: root, child },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch");
        engine.apply_batch(&batch).expect("scene applies");

        let mut found = false;
        assert!(
            engine
                .visit_scene(|node| {
                    if node.handle() != child {
                        return true;
                    }
                    found = true;
                    let text_pointer = node.text().expect("text").as_ptr();
                    let property_pointer = match node.properties().get("semanticName") {
                        Some(PropertyValue::Text(value)) => value.as_str().as_ptr(),
                        _ => panic!("semantic name is retained"),
                    };
                    let classes_pointer = node.class_source().as_ptr();
                    let mut nested_found = false;
                    assert!(
                        !engine
                            .visit_scene(|nested| {
                                if nested.handle() != child {
                                    return true;
                                }
                                nested_found = true;
                                assert_eq!(nested.text().expect("text").as_ptr(), text_pointer);
                                let nested_property_pointer =
                                    match nested.properties().get("semanticName") {
                                        Some(PropertyValue::Text(value)) => value.as_str().as_ptr(),
                                        _ => panic!("semantic name is retained"),
                                    };
                                assert_eq!(nested_property_pointer, property_pointer);
                                assert_eq!(nested.class_source().as_ptr(), classes_pointer);
                                false
                            })
                            .expect("nested scene visit")
                    );
                    assert!(nested_found);
                    true
                })
                .expect("scene visit")
        );
        assert!(found);
    }
}
