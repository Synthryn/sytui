//! Ordinal views of the scene, scope table and graph that modal transitions plan against.

use super::{
    FocusTarget, GeometryLookup, HostHandle, LayoutPlacement, MAX_SCOPES, ModalCapture,
    ModalFocusScene, ModalGraph, ModalInvoker, ModalPolicyError, NodeSnapshot, geometry_eligible,
    valid_id, validate_owners, validate_placement, validate_target,
};

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
fn ordinals(buffer: &mut Vec<u32>, len: usize) -> Result<(), ModalPolicyError> {
    // Capacity and counts are checked before any workspace population.
    buffer.clear();
    for i in 0..len {
        buffer.push(u32::try_from(i).map_err(|_| ModalPolicyError::LimitExceeded)?);
    }
    Ok(())
}

pub(super) struct SceneView<'a, 'b> {
    scene: &'b ModalFocusScene<'a>,
    nodes: &'b [u32],
    placements: &'b [u32],
    targets: &'b [u32],
    #[cfg(test)]
    pub(super) comparisons: std::cell::Cell<usize>,
}

impl<'a, 'b> SceneView<'a, 'b> {
    pub(super) fn admit(
        scene: &'b ModalFocusScene<'a>,
        node_index: &'b mut Vec<u32>,
        placement_index: &'b mut Vec<u32>,
        target_index: &'b mut Vec<u32>,
    ) -> Result<Self, ModalPolicyError> {
        ordinals(node_index, scene.nodes.len())?;
        node_index.sort_unstable_by_key(|i| scene.nodes[*i as usize].handle().node());
        if node_index.windows(2).any(|pair| {
            scene.nodes[pair[0] as usize].handle().node()
                == scene.nodes[pair[1] as usize].handle().node()
        }) {
            return Err(ModalPolicyError::InvalidInput);
        }
        for node in scene.nodes {
            if scene
                .nodes
                .first()
                .is_some_and(|first| first.handle().session() != node.handle().session())
            {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        ordinals(placement_index, scene.placements.len())?;
        placement_index.sort_unstable_by_key(|i| scene.placements[*i as usize].id);
        ordinals(target_index, scene.targets.len())?;
        target_index.sort_unstable_by_key(|i| scene.targets[*i as usize].id);
        let view = Self {
            scene,
            nodes: node_index,
            placements: placement_index,
            targets: target_index,
            #[cfg(test)]
            comparisons: std::cell::Cell::new(0),
        };
        for node in scene.nodes {
            if node.parent().is_some_and(|parent| !view.present(parent)) {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        for placement in scene.placements {
            validate_placement(placement)?;
            let native = view.node(placement.id).ok_or(ModalPolicyError::InvalidInput)?;
            if native.handle().generation().get() != placement.generation {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        if view.placements.windows(2).any(|pair| {
            scene.placements[pair[0] as usize].id == scene.placements[pair[1] as usize].id
        }) {
            return Err(ModalPolicyError::InvalidInput);
        }
        validate_owners(scene.placements, &view)?;
        for target in scene.targets {
            validate_target(target, &view)?;
        }
        if view
            .targets
            .windows(2)
            .any(|pair| scene.targets[pair[0] as usize].id == scene.targets[pair[1] as usize].id)
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        Ok(view)
    }
    #[cfg_attr(
        not(test),
        expect(clippy::unused_self, reason = "only the test build counts comparisons on self")
    )]
    fn lookup(&self, index: &[u32], id: u64, key: impl Fn(u32) -> u64) -> Option<usize> {
        index
            .binary_search_by(|ordinal| {
                #[cfg(test)]
                self.comparisons.set(self.comparisons.get() + 1);
                key(*ordinal).cmp(&id)
            })
            .ok()
            .map(|i| index[i] as usize)
    }
    fn node(&self, id: u64) -> Option<&NodeSnapshot> {
        self.lookup(self.nodes, id, |i| self.scene.nodes[i as usize].handle().node().get())
            .map(|i| &self.scene.nodes[i])
    }
    pub(super) fn present(&self, node: HostHandle) -> bool {
        self.node(node.node().get()).is_some_and(|native| native.handle() == node)
    }
    fn eligible(&self, node: HostHandle) -> Result<bool, ModalPolicyError> {
        if !self.present(node) {
            return Ok(false);
        }
        Ok(geometry_eligible(self, node.node().get())?)
    }
}

impl GeometryLookup for SceneView<'_, '_> {
    fn lookup_placement(&self, id: u64) -> Option<&LayoutPlacement> {
        self.lookup(self.placements, id, |i| self.scene.placements[i as usize].id)
            .map(|i| &self.scene.placements[i])
    }
    fn lookup_target(&self, id: u64) -> Option<&FocusTarget> {
        self.lookup(self.targets, id, |i| self.scene.targets[i as usize].id)
            .map(|i| &self.scene.targets[i])
    }
}

#[derive(Clone, Copy)]
pub(super) struct ScopeTable {
    ids: [usize; MAX_SCOPES],
    offsets: [usize; MAX_SCOPES + 1],
    pub(super) parents: [Option<usize>; MAX_SCOPES],
}
impl ScopeTable {
    pub(super) fn build(graph: &ModalGraph) -> Result<Self, ModalPolicyError> {
        valid_id(&graph.root_scope_id)?;
        let mut table = Self {
            ids: [0; MAX_SCOPES],
            offsets: [0; MAX_SCOPES + 1],
            parents: [None; MAX_SCOPES],
        };
        for (i, scope) in graph.scopes.iter().enumerate() {
            valid_id(&scope.id)?;
            table.ids[i] = i;
            table.offsets[i + 1] = table.offsets[i]
                .checked_add(scope.nodes.len())
                .ok_or(ModalPolicyError::LimitExceeded)?;
        }
        table.ids[..graph.scopes.len()]
            .sort_unstable_by(|a, b| graph.scopes[*a].id.cmp(&graph.scopes[*b].id));
        if table.ids[..graph.scopes.len()]
            .windows(2)
            .any(|pair| graph.scopes[pair[0]].id == graph.scopes[pair[1]].id)
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        let root =
            table.scope(graph, &graph.root_scope_id).ok_or(ModalPolicyError::InvalidInput)?;
        for (i, scope) in graph.scopes.iter().enumerate() {
            table.parents[i] = match scope.parent_id.as_deref() {
                Some(parent) => {
                    valid_id(parent)?;
                    Some(table.scope(graph, parent).ok_or(ModalPolicyError::InvalidInput)?)
                }
                None if i == root => None,
                None => return Err(ModalPolicyError::InvalidInput),
            };
        }
        if table.parents[root].is_some() {
            return Err(ModalPolicyError::InvalidInput);
        }
        for i in 0..graph.scopes.len() {
            if !table.descendant(i, root) {
                return Err(ModalPolicyError::InvalidInput);
            }
        }
        Ok(table)
    }
    pub(super) fn scope(&self, graph: &ModalGraph, id: &str) -> Option<usize> {
        self.ids[..graph.scopes.len()]
            .binary_search_by(|i| graph.scopes[*i].id.as_str().cmp(id))
            .ok()
            .map(|i| self.ids[i])
    }
    pub(super) fn descendant(&self, scope: usize, ancestor: usize) -> bool {
        let mut current = Some(scope);
        for _ in 0..MAX_SCOPES {
            let Some(id) = current else { return false };
            if id == ancestor {
                return true;
            }
            current = self.parents[id];
        }
        false
    }
    fn node(&self, graph: &ModalGraph, ordinal: u32) -> (usize, HostHandle) {
        let ordinal = ordinal as usize;
        let scope =
            self.offsets[..=graph.scopes.len()].partition_point(|offset| *offset <= ordinal) - 1;
        (scope, graph.scopes[scope].nodes[ordinal - self.offsets[scope]])
    }
    pub(super) fn permission(&self, graph: &ModalGraph, active: usize) -> [bool; MAX_SCOPES] {
        let mut allowed = [false; MAX_SCOPES];
        for (i, flag) in allowed[..graph.scopes.len()].iter_mut().enumerate() {
            if !self.descendant(i, active) {
                continue;
            }
            let mut current = Some(i);
            let mut below_active = true;
            *flag = true;
            while let Some(id) = current {
                below_active &= id != active;
                let scope = &graph.scopes[id];
                if scope.inert || scope.modal && below_active {
                    *flag = false;
                    break;
                }
                current = self.parents[id];
            }
        }
        allowed
    }
}

pub(super) struct GraphView<'a> {
    graph: &'a ModalGraph,
    table: &'a ScopeTable,
    index: &'a [u32],
}
impl<'a> GraphView<'a> {
    pub(super) fn admit(
        graph: &'a ModalGraph,
        table: &'a ScopeTable,
        index: &'a mut Vec<u32>,
        scene: Option<&SceneView<'_, '_>>,
    ) -> Result<Self, ModalPolicyError> {
        ordinals(index, table.offsets[graph.scopes.len()])?;
        index.sort_unstable_by_key(|i| table.node(graph, *i).1.node());
        if index
            .windows(2)
            .any(|pair| table.node(graph, pair[0]).1.node() == table.node(graph, pair[1]).1.node())
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        if let Some(scene) = scene {
            for scope in &graph.scopes {
                if let Some(ModalInvoker::Explicit(node)) = scope.invoker
                    && !scene.present(node)
                {
                    return Err(ModalPolicyError::InvalidInput);
                }
                for node in &scope.nodes {
                    if !scene.present(*node)
                        || scene.lookup_placement(node.node().get()).is_none()
                        || scene.lookup_target(node.node().get()).is_none()
                    {
                        return Err(ModalPolicyError::InvalidInput);
                    }
                }
            }
        }
        Ok(Self { graph, table, index })
    }
    pub(super) fn containing_scope(&self, node: HostHandle) -> Option<usize> {
        self.index
            .binary_search_by_key(&node.node(), |i| self.table.node(self.graph, *i).1.node())
            .ok()
            .and_then(|i| {
                let (scope, handle) = self.table.node(self.graph, self.index[i]);
                (handle == node).then_some(scope)
            })
    }
    pub(super) fn eligible(
        &self,
        node: HostHandle,
        allowed: &[bool; MAX_SCOPES],
        scene: &SceneView<'_, '_>,
    ) -> Result<bool, ModalPolicyError> {
        if !self.containing_scope(node).is_some_and(|scope| allowed[scope]) {
            return Ok(false);
        }
        scene.eligible(node)
    }
    pub(super) fn first_eligible(
        &self,
        allowed: &[bool; MAX_SCOPES],
        scene: &SceneView<'_, '_>,
    ) -> Result<Option<HostHandle>, ModalPolicyError> {
        for (i, scope) in self.graph.scopes.iter().enumerate() {
            if !allowed[i] {
                continue;
            }
            for node in &scope.nodes {
                if scene.eligible(*node)? {
                    return Ok(Some(*node));
                }
            }
        }
        Ok(None)
    }
}

pub(super) struct TransitionPlan {
    pub(super) keep: [bool; MAX_SCOPES],
    pub(super) capture: ModalCapture,
    pub(super) allowed: [bool; MAX_SCOPES],
    pub(super) active: usize,
    pub(super) focused: Option<HostHandle>,
}
