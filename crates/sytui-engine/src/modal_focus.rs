//! Bounded modal restoration over exact native scene identities.

use crate::focus::{
    GeometryFailure, GeometryLookup, MAX_FOCUS_DEPTH, geometry_eligible, validate_owners,
    validate_placement, validate_target,
};
use crate::{FocusGeometryErrorKind, FocusTarget, LayoutPlacement, NodeSnapshot};
use std::mem::size_of;
use sytui_protocol::HostHandle;

const MAX_SCOPES: usize = 256;
const MAX_REFERENCES: usize = 65_536;
const MAX_BYTES: usize = 1_048_576;

/// Policy admission or native geometry failure.
#[derive(Debug, PartialEq, Eq)]
pub enum ModalPolicyError {
    /// Malformed complete graph or retained state.
    InvalidInput,
    /// Aggregate retained and staged policy storage exceeds a bound.
    LimitExceeded,
    /// Native geometry admission failed.
    Geometry {
        /// Native geometry failure classification.
        kind: FocusGeometryErrorKind,
        /// Static actionable text, without error-path allocation.
        message: &'static str,
    },
}

impl From<GeometryFailure> for ModalPolicyError {
    fn from(value: GeometryFailure) -> Self {
        Self::Geometry { kind: value.kind, message: value.message }
    }
}

impl std::fmt::Display for ModalPolicyError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidInput => formatter.write_str("invalid-input: repair complete modal graph"),
            Self::LimitExceeded => formatter.write_str("limit-exceeded: reduce modal policy size"),
            Self::Geometry { kind, message } => write!(formatter, "{kind:?}: {message}"),
        }
    }
}
impl std::error::Error for ModalPolicyError {}

/// Authored invoker; absence is represented by `Option` at the call site.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModalInvoker {
    /// Capture current focus.
    Implicit,
    /// Deliberate absence, without implicit capture.
    None,
    /// Preserve exact identity, even when later ineligible.
    Explicit(HostHandle),
}

/// Origin of a captured invoker.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModalProvenance {
    /// Explicit push argument.
    ArgumentExplicit,
    /// Explicit scope invoker.
    ScopeExplicit,
    /// Implicit current focus capture.
    FocusImplicit,
    /// Null push argument.
    ArgumentNull,
    /// Null scope invoker.
    ScopeNull,
}

/// Retained invoker and origin.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ModalCapture {
    /// Generation-bound identity, or deliberate/implicit absence.
    pub node: Option<HostHandle>,
    /// Capture origin.
    pub provenance: ModalProvenance,
}

/// Opaque policy scope; IDs are never interpreted as native node IDs.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalScope {
    /// Printable ASCII identity, 1 through 128 bytes.
    pub id: String,
    /// Parent, absent only for the root.
    pub parent_id: Option<String>,
    /// Whether the scope can be pushed.
    pub modal: bool,
    /// Policy inertness inherited by descendants.
    pub inert: bool,
    /// Nodes in deterministic source order.
    pub nodes: Vec<HostHandle>,
    /// Declaration consulted by an omitted push argument.
    pub invoker: Option<ModalInvoker>,
}

/// Complete candidate graph.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalGraph {
    /// Sole root identity.
    pub root_scope_id: String,
    /// Complete scope records.
    pub scopes: Vec<ModalScope>,
}

/// Modal entry whose capture survives graph replacement unchanged.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalEntry {
    /// Pushed scope identity.
    pub scope_id: String,
    /// Capture taken at push.
    pub invoker: ModalCapture,
}

/// Escape registration with optional modal owner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModalEscape {
    /// Registration identity.
    pub id: String,
    /// Modal owner; unrelated registrations have no owner.
    pub scope_id: Option<String>,
}

/// Synchronous pure-engine operation, independent of transport.
pub enum ModalOperation {
    /// Replace the complete graph.
    Replace(ModalGraph),
    /// Push an existing modal scope.
    Push { scope_id: String, invoker: Option<ModalInvoker> },
    /// Close the top modal scope.
    Pop,
}

/// Legacy return, distinct from newly focused state.
#[derive(Debug, PartialEq, Eq)]
pub enum ModalReturn {
    /// Accepted replacement, including no-op.
    Replaced,
    /// Captured invoker for push; restored focus for pop.
    Node(Option<HostHandle>),
}

/// Borrowed native authority; admission occurs within the aggregate policy preflight.
pub struct ModalFocusScene<'a> {
    placements: &'a [LayoutPlacement],
    targets: &'a [FocusTarget],
    nodes: &'a [NodeSnapshot],
}

impl<'a> ModalFocusScene<'a> {
    /// Describe committed or staged native geometry without allocating indexes.
    ///
    /// # Errors
    /// Rejects arrays exceeding the reference bound. Identity and geometry are
    /// validated by policy admission before any state is published.
    pub fn new(
        placements: &'a [LayoutPlacement],
        targets: &'a [FocusTarget],
        nodes: &'a [NodeSnapshot],
    ) -> Result<Self, ModalPolicyError> {
        if [placements.len(), targets.len(), nodes.len()].into_iter().any(|n| n > MAX_REFERENCES) {
            return Err(ModalPolicyError::LimitExceeded);
        }
        Ok(Self { placements, targets, nodes })
    }
}

/// Capacity-bearing storage provisioned by the native session before admission.
/// Unused capacity is charged; admission and transitions never grow these buffers.
#[derive(Debug, PartialEq, Eq)]
pub struct ModalWorkspace {
    node_index: Vec<u32>,
    placement_index: Vec<u32>,
    target_index: Vec<u32>,
    live_graph_index: Vec<u32>,
    candidate_graph_index: Vec<u32>,
}

impl ModalWorkspace {
    /// Transfer preallocated ordinal buffers, including their actual capacities.
    /// The session must reserve these allocations even while policy work is idle.
    pub const fn new(
        node_index: Vec<u32>,
        placement_index: Vec<u32>,
        target_index: Vec<u32>,
        live_graph_index: Vec<u32>,
        candidate_graph_index: Vec<u32>,
    ) -> Self {
        Self { node_index, placement_index, target_index, live_graph_index, candidate_graph_index }
    }
    fn storage(&self) -> Result<usize, ModalPolicyError> {
        let mut bytes = 0;
        for buffer in [
            &self.node_index,
            &self.placement_index,
            &self.target_index,
            &self.live_graph_index,
            &self.candidate_graph_index,
        ] {
            add_capacity::<u32>(&mut bytes, buffer.capacity())?;
        }
        Ok(bytes)
    }
    fn check_lengths(
        &self,
        scene: &ModalFocusScene<'_>,
        old: usize,
        next: usize,
    ) -> Result<(), ModalPolicyError> {
        for (required, capacity) in [
            (scene.nodes.len(), self.node_index.capacity()),
            (scene.placements.len(), self.placement_index.capacity()),
            (scene.targets.len(), self.target_index.capacity()),
            (old, self.live_graph_index.capacity()),
            (next, self.candidate_graph_index.capacity()),
        ] {
            if required > capacity {
                return Err(ModalPolicyError::LimitExceeded);
            }
        }
        Ok(())
    }
}

fn ordinals(buffer: &mut Vec<u32>, len: usize) -> Result<(), ModalPolicyError> {
    // Capacity and counts are checked before any workspace population.
    buffer.clear();
    for i in 0..len {
        buffer.push(u32::try_from(i).map_err(|_| ModalPolicyError::LimitExceeded)?);
    }
    Ok(())
}

struct SceneView<'a, 'b> {
    scene: &'b ModalFocusScene<'a>,
    nodes: &'b [u32],
    placements: &'b [u32],
    targets: &'b [u32],
    #[cfg(test)]
    comparisons: std::cell::Cell<usize>,
}

impl<'a, 'b> SceneView<'a, 'b> {
    fn admit(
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
    fn present(&self, node: HostHandle) -> bool {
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
struct ScopeTable {
    ids: [usize; MAX_SCOPES],
    offsets: [usize; MAX_SCOPES + 1],
    parents: [Option<usize>; MAX_SCOPES],
}
impl ScopeTable {
    fn build(graph: &ModalGraph) -> Result<Self, ModalPolicyError> {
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
    fn scope(&self, graph: &ModalGraph, id: &str) -> Option<usize> {
        self.ids[..graph.scopes.len()]
            .binary_search_by(|i| graph.scopes[*i].id.as_str().cmp(id))
            .ok()
            .map(|i| self.ids[i])
    }
    fn descendant(&self, scope: usize, ancestor: usize) -> bool {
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
    fn permission(&self, graph: &ModalGraph, active: usize) -> [bool; MAX_SCOPES] {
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

struct GraphView<'a> {
    graph: &'a ModalGraph,
    table: &'a ScopeTable,
    index: &'a [u32],
}
impl<'a> GraphView<'a> {
    fn admit(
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
                if let Some(ModalInvoker::Explicit(node)) = scope.invoker {
                    if !scene.present(node) {
                        return Err(ModalPolicyError::InvalidInput);
                    }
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
    fn containing_scope(&self, node: HostHandle) -> Option<usize> {
        self.index
            .binary_search_by_key(&node.node(), |i| self.table.node(self.graph, *i).1.node())
            .ok()
            .and_then(|i| {
                let (scope, handle) = self.table.node(self.graph, self.index[i]);
                (handle == node).then_some(scope)
            })
    }
    fn eligible(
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
    fn first_eligible(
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

struct TransitionPlan {
    keep: [bool; MAX_SCOPES],
    capture: ModalCapture,
    allowed: [bool; MAX_SCOPES],
    active: usize,
    focused: Option<HostHandle>,
}

/// Rust-owned state; fallible preparation never changes published policy state.
#[derive(Debug, PartialEq, Eq)]
pub struct ModalFocusPolicy {
    graph: ModalGraph,
    stack: [ModalEntry; MAX_SCOPES],
    stack_len: usize,
    active_scope: usize,
    focused_node: Option<HostHandle>,
    selected_nodes: Vec<HostHandle>,
    escapes: Vec<ModalEscape>,
    workspace: ModalWorkspace,
}

impl ModalFocusPolicy {
    /// Create a policy using native-session-provisioned storage.
    ///
    /// # Errors
    /// Rejects malformed graphs, stale identities, insufficient workspace, or
    /// aggregate bounds before publishing state.
    pub fn new(
        graph: ModalGraph,
        scene: &ModalFocusScene<'_>,
        workspace: ModalWorkspace,
    ) -> Result<Self, ModalPolicyError> {
        let mut policy = Self {
            graph,
            stack: std::array::from_fn(|_| ModalEntry {
                scope_id: String::new(),
                invoker: ModalCapture { node: None, provenance: ModalProvenance::FocusImplicit },
            }),
            stack_len: 0,
            active_scope: 0,
            focused_node: None,
            selected_nodes: Vec::new(),
            escapes: Vec::new(),
            workspace,
        };
        policy.preflight(None, scene, None)?;
        let table = ScopeTable::build(&policy.graph)?;
        let scene = SceneView::admit(
            scene,
            &mut policy.workspace.node_index,
            &mut policy.workspace.placement_index,
            &mut policy.workspace.target_index,
        )?;
        let graph = GraphView::admit(
            &policy.graph,
            &table,
            &mut policy.workspace.live_graph_index,
            Some(&scene),
        )?;
        let active = table
            .scope(&policy.graph, &policy.graph.root_scope_id)
            .ok_or(ModalPolicyError::InvalidInput)?;
        let allowed = table.permission(&policy.graph, active);
        policy.focused_node = graph.first_eligible(&allowed, &scene)?;
        policy.active_scope = active;
        Ok(policy)
    }
    /// Complete current graph.
    pub fn graph(&self) -> &ModalGraph {
        &self.graph
    }
    /// Captures in ancestor-ordered stack order.
    pub fn modal_stack(&self) -> &[ModalEntry] {
        &self.stack[..self.stack_len]
    }
    /// Active opaque scope.
    pub fn active_scope_id(&self) -> &str {
        &self.graph.scopes[self.active_scope].id
    }
    /// Actual current focus, not legacy push return.
    pub const fn focused_node(&self) -> Option<HostHandle> {
        self.focused_node
    }
    /// Generation-filtered selected nodes.
    pub fn selected_nodes(&self) -> &[HostHandle] {
        &self.selected_nodes
    }
    /// Surviving escape registrations.
    pub fn escapes(&self) -> &[ModalEscape] {
        &self.escapes
    }

    /// Apply a transition after all fallible checks pass.
    ///
    /// # Errors
    /// Rejects corrupt old/new graphs, stale candidate nodes, invalid pushes,
    /// geometry failures, or aggregate limits without publication. Bound failures
    /// also leave workspace contents and capacities unchanged.
    pub fn transition(
        &mut self,
        operation: ModalOperation,
        scene: &ModalFocusScene<'_>,
    ) -> Result<ModalReturn, ModalPolicyError> {
        let candidate = match &operation {
            ModalOperation::Replace(graph) => Some(graph),
            _ => None,
        };
        self.preflight(candidate, scene, Some(&operation))?;
        let old_table = ScopeTable::build(&self.graph)?;
        let graph = candidate.unwrap_or(&self.graph);
        let next_table = ScopeTable::build(graph)?;
        let scene = SceneView::admit(
            scene,
            &mut self.workspace.node_index,
            &mut self.workspace.placement_index,
            &mut self.workspace.target_index,
        )?;
        GraphView::admit(&self.graph, &old_table, &mut self.workspace.live_graph_index, None)?;
        let next = GraphView::admit(
            graph,
            &next_table,
            &mut self.workspace.candidate_graph_index,
            Some(&scene),
        )?;
        validate_entries(&self.graph, &old_table, &self.stack[..self.stack_len])?;
        if self.active_scope >= self.graph.scopes.len() {
            return Err(ModalPolicyError::InvalidInput);
        }
        for escape in &self.escapes {
            valid_id(&escape.id)?;
            if let Some(id) = &escape.scope_id {
                valid_id(id)?;
            }
        }
        let mut plan = TransitionPlan {
            keep: [false; MAX_SCOPES],
            capture: ModalCapture { node: None, provenance: ModalProvenance::FocusImplicit },
            allowed: [false; MAX_SCOPES],
            active: 0,
            focused: None,
        };
        let mut previous = None;
        for (i, entry) in self.stack[..self.stack_len].iter().enumerate() {
            let scope = next_table.scope(graph, &entry.scope_id);
            let keep = match operation {
                ModalOperation::Replace(_) => scope.is_some_and(|id| graph.scopes[id].modal),
                ModalOperation::Pop => i + 1 < self.stack_len,
                ModalOperation::Push { .. } => true,
            };
            if keep {
                let id = scope.ok_or(ModalPolicyError::InvalidInput)?;
                if previous.is_some_and(|parent| !next_table.descendant(id, parent)) {
                    return Err(ModalPolicyError::InvalidInput);
                }
                previous = Some(id);
                plan.keep[i] = true;
            }
        }
        let prior_active = next_table.scope(graph, &self.graph.scopes[self.active_scope].id);
        let root =
            next_table.scope(graph, &graph.root_scope_id).ok_or(ModalPolicyError::InvalidInput)?;
        plan.active = previous.unwrap_or_else(|| {
            if matches!(operation, ModalOperation::Pop) {
                root
            } else {
                prior_active.unwrap_or(root)
            }
        });
        if let ModalOperation::Push { scope_id, invoker } = &operation {
            valid_id(scope_id)?;
            let id = next_table.scope(graph, scope_id).ok_or(ModalPolicyError::InvalidInput)?;
            let scope = &graph.scopes[id];
            if !scope.modal
                || self.stack[..self.stack_len].iter().any(|entry| entry.scope_id == *scope_id)
                || !next_table.descendant(id, plan.active)
            {
                return Err(ModalPolicyError::InvalidInput);
            }
            plan.capture =
                capture(invoker.or(scope.invoker), invoker.is_some(), self.focused_node, &scene)?;
            plan.active = id;
        }
        plan.allowed = next_table.permission(graph, plan.active);
        if let Some(node) = self.focused_node {
            if next.eligible(node, &plan.allowed, &scene)? {
                plan.focused = Some(node);
            }
        }
        if plan.focused.is_none() && self.stack_len > 0 && !plan.keep[self.stack_len - 1] {
            let top = &self.stack[self.stack_len - 1];
            let mut current = old_table.scope(&self.graph, &top.scope_id);
            while let Some(id) = current {
                if let Some(node) = self.stack[..self.stack_len]
                    .iter()
                    .find(|entry| entry.scope_id == self.graph.scopes[id].id)
                    .and_then(|entry| entry.invoker.node)
                {
                    if next.eligible(node, &plan.allowed, &scene)? {
                        plan.focused = Some(node);
                        break;
                    }
                }
                current = old_table.parents[id];
            }
        }
        if plan.focused.is_none() {
            plan.focused = next.first_eligible(&plan.allowed, &scene)?;
        }
        let result = match &operation {
            ModalOperation::Replace(_) => ModalReturn::Replaced,
            ModalOperation::Push { .. } => ModalReturn::Node(plan.capture.node),
            ModalOperation::Pop => ModalReturn::Node(plan.focused),
        };
        // All fallible work is complete; only moves, bounded compaction and lookups remain.
        self.selected_nodes
            .retain(|node| next.containing_scope(*node).is_some() && scene.present(*node));
        self.escapes.retain(|escape| {
            escape.scope_id.as_deref().is_none_or(|id| {
                next_table.scope(graph, id).is_some()
                    && !self.stack[..self.stack_len]
                        .iter()
                        .enumerate()
                        .any(|(i, entry)| entry.scope_id == id && !plan.keep[i])
            })
        });
        let mut len = 0;
        for i in 0..self.stack_len {
            if plan.keep[i] {
                if i != len {
                    self.stack.swap(i, len);
                }
                len += 1;
            }
        }
        for entry in &mut self.stack[len..self.stack_len] {
            entry.scope_id = String::new();
            entry.invoker.node = None;
        }
        self.stack_len = len;
        if let ModalOperation::Push { scope_id, .. } = operation {
            self.stack[len] = ModalEntry { scope_id, invoker: plan.capture };
            self.stack_len += 1;
        } else if let ModalOperation::Replace(graph) = operation {
            self.graph = graph;
        }
        std::mem::swap(
            &mut self.workspace.live_graph_index,
            &mut self.workspace.candidate_graph_index,
        );
        self.workspace.candidate_graph_index.clear();
        self.active_scope = plan.active;
        self.focused_node = plan.focused;
        Ok(result)
    }

    fn preflight(
        &self,
        candidate: Option<&ModalGraph>,
        scene: &ModalFocusScene<'_>,
        operation: Option<&ModalOperation>,
    ) -> Result<(), ModalPolicyError> {
        if self.stack_len > MAX_SCOPES
            || candidate.is_some_and(|graph| graph.scopes.len() > MAX_SCOPES)
            || self.graph.scopes.len() > MAX_SCOPES
            || [scene.nodes.len(), scene.placements.len(), scene.targets.len()]
                .into_iter()
                .any(|n| n > MAX_REFERENCES)
            || matches!(operation, Some(ModalOperation::Push { .. }))
                && self.stack_len == MAX_SCOPES
        {
            return Err(ModalPolicyError::LimitExceeded);
        }
        let (graph_bytes, mut refs, old_nodes) = self.graph.storage()?;
        let mut bytes = size_of::<Self>();
        // Includes simultaneously resident old/new scope tables, decision plan,
        // geometry ancestry, and bounded scalar/reference preparation frames.
        add(
            &mut bytes,
            3 * size_of::<ScopeTable>()
                + 2 * size_of::<TransitionPlan>()
                + 2 * MAX_FOCUS_DEPTH * size_of::<u64>()
                + 2 * size_of::<ModalOperation>()
                + size_of::<SceneView<'_, '_>>()
                + 2 * size_of::<GraphView<'_>>()
                + 2 * MAX_SCOPES * size_of::<bool>(),
        )?;
        add(&mut bytes, graph_bytes)?;
        let mut scopes = self.graph.scopes.len();
        let next_nodes = if let Some(graph) = candidate {
            let (b, r, n) = graph.storage()?;
            add(&mut bytes, b)?;
            add(&mut refs, r)?;
            add(&mut scopes, graph.scopes.len())?;
            n
        } else {
            old_nodes
        };
        add(&mut bytes, self.workspace.storage()?)?;
        add_capacity::<HostHandle>(&mut bytes, self.selected_nodes.capacity())?;
        add_capacity::<ModalEscape>(&mut bytes, self.escapes.capacity())?;
        add(&mut refs, self.selected_nodes.len())?;
        for entry in &self.stack {
            add(&mut bytes, entry.scope_id.capacity())?;
        }
        for entry in &self.stack[..self.stack_len] {
            add(&mut refs, 1 + usize::from(entry.invoker.node.is_some()))?;
        }
        for escape in &self.escapes {
            add(&mut bytes, escape.id.capacity())?;
            add(&mut refs, 1)?;
            if let Some(id) = &escape.scope_id {
                add(&mut bytes, id.capacity())?;
                add(&mut refs, 1)?;
            }
        }
        add(&mut refs, 1 + usize::from(self.focused_node.is_some()))?;
        if let Some(ModalOperation::Push { scope_id, invoker }) = operation {
            add(&mut bytes, scope_id.capacity())?;
            add(
                &mut refs,
                2 + usize::from(matches!(invoker, Some(ModalInvoker::Explicit(_))))
                    + usize::from(self.focused_node.is_some()),
            )?;
        }
        for n in [
            scene.nodes.len().max(self.workspace.node_index.len()),
            scene.placements.len().max(self.workspace.placement_index.len()),
            scene.targets.len().max(self.workspace.target_index.len()),
            old_nodes.max(self.workspace.live_graph_index.len()),
            (if operation.is_some() { next_nodes } else { 0 })
                .max(self.workspace.candidate_graph_index.len()),
        ] {
            add(&mut refs, n)?;
        }
        // The staged capture and winner are additional identity occurrences.
        add(&mut refs, if operation.is_some() { 2 } else { 1 })?;
        add_scope_references(&mut refs, &self.graph)?;
        if operation.is_some() {
            add_scope_references(&mut refs, candidate.unwrap_or(&self.graph))?;
        }
        if bytes > MAX_BYTES || refs > MAX_REFERENCES || scopes > MAX_SCOPES {
            return Err(ModalPolicyError::LimitExceeded);
        }
        self.workspace.check_lengths(scene, old_nodes, next_nodes)
    }
}

fn capture(
    chosen: Option<ModalInvoker>,
    argument: bool,
    focused: Option<HostHandle>,
    scene: &SceneView<'_, '_>,
) -> Result<ModalCapture, ModalPolicyError> {
    Ok(match chosen {
        Some(ModalInvoker::Explicit(node)) => {
            if !scene.present(node) {
                return Err(ModalPolicyError::InvalidInput);
            }
            ModalCapture {
                node: Some(node),
                provenance: if argument {
                    ModalProvenance::ArgumentExplicit
                } else {
                    ModalProvenance::ScopeExplicit
                },
            }
        }
        Some(ModalInvoker::None) => ModalCapture {
            node: None,
            provenance: if argument {
                ModalProvenance::ArgumentNull
            } else {
                ModalProvenance::ScopeNull
            },
        },
        _ => ModalCapture { node: focused, provenance: ModalProvenance::FocusImplicit },
    })
}

fn validate_entries(
    graph: &ModalGraph,
    table: &ScopeTable,
    entries: &[ModalEntry],
) -> Result<(), ModalPolicyError> {
    let mut seen = [false; MAX_SCOPES];
    let mut previous = None;
    for entry in entries {
        valid_id(&entry.scope_id)?;
        let id = table.scope(graph, &entry.scope_id).ok_or(ModalPolicyError::InvalidInput)?;
        if !graph.scopes[id].modal
            || seen[id]
            || previous.is_some_and(|parent| !table.descendant(id, parent))
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        if matches!(
            entry.invoker.provenance,
            ModalProvenance::ArgumentExplicit | ModalProvenance::ScopeExplicit
        ) && entry.invoker.node.is_none()
            || matches!(
                entry.invoker.provenance,
                ModalProvenance::ArgumentNull | ModalProvenance::ScopeNull
            ) && entry.invoker.node.is_some()
        {
            return Err(ModalPolicyError::InvalidInput);
        }
        seen[id] = true;
        previous = Some(id);
    }
    Ok(())
}

impl ModalGraph {
    fn storage(&self) -> Result<(usize, usize, usize), ModalPolicyError> {
        let mut bytes = self.root_scope_id.capacity();
        add_capacity::<ModalScope>(&mut bytes, self.scopes.capacity())?;
        let mut refs = 1;
        let mut nodes = 0;
        for scope in &self.scopes {
            add(&mut bytes, scope.id.capacity())?;
            if let Some(parent) = &scope.parent_id {
                add(&mut bytes, parent.capacity())?;
                add(&mut refs, 1)?;
            }
            add_capacity::<HostHandle>(&mut bytes, scope.nodes.capacity())?;
            add(&mut nodes, scope.nodes.len())?;
            add(&mut refs, scope.nodes.len())?;
            add(
                &mut refs,
                1 + usize::from(matches!(scope.invoker, Some(ModalInvoker::Explicit(_)))),
            )?;
        }
        if refs > MAX_REFERENCES {
            return Err(ModalPolicyError::LimitExceeded);
        }
        Ok((bytes, refs, nodes))
    }
}
fn add(total: &mut usize, value: usize) -> Result<(), ModalPolicyError> {
    *total = total.checked_add(value).ok_or(ModalPolicyError::LimitExceeded)?;
    Ok(())
}
fn add_capacity<T>(total: &mut usize, capacity: usize) -> Result<(), ModalPolicyError> {
    add(total, capacity.checked_mul(size_of::<T>()).ok_or(ModalPolicyError::LimitExceeded)?)
}
fn valid_id(id: &str) -> Result<(), ModalPolicyError> {
    if id.is_empty() || id.len() > 128 || !id.bytes().all(|byte| (0x21..=0x7e).contains(&byte)) {
        return Err(ModalPolicyError::InvalidInput);
    }
    Ok(())
}

fn add_scope_references(refs: &mut usize, graph: &ModalGraph) -> Result<(), ModalPolicyError> {
    add(refs, graph.scopes.len())?;
    add(refs, graph.scopes.iter().filter(|scope| scope.parent_id.is_some()).count())
}

#[cfg(test)]
mod tests;
