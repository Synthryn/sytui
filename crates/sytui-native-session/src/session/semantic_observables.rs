//! Semantic authority and input observables for native sessions.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use sytui_engine::{
    ChunkedMap, Engine, InvalidationRevision, NodeKind, NodeSnapshotRef, VisitStage, count_visits,
};
use sytui_protocol::{
    BoundedText, HostHandle, Mutation, MutationBatch, NodeId, SemanticRole, semantic_property_bool,
    semantic_property_optional_bool,
};

use crate::{
    BindingError, BindingResult, NativeAuthoritySnapshot, NativeFocusSnapshot,
    NativeInteractionGeometry, NativeSceneNodeSnapshot, NativeSceneSnapshot,
    NativeSemanticNodeSnapshot, NativeSemanticSnapshot, NativeSemanticStateSnapshot,
    NativeSemanticTextProjection, NativeSemanticTextRange, NativeStyleSnapshot,
};

use super::types::{CommitContext, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES};

mod input_observation;

pub(super) use input_observation::{native_input_dispatch, native_input_observation};

pub(super) fn focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    engine.node_ref(handle).is_ok_and(|node| focusable(engine, &node))
}

fn focusable(engine: &Engine, node: &NodeSnapshotRef<'_>) -> bool {
    // Styles first: the fallback test walks the ancestors, and few nodes are focusable.
    property_bool(node.styles(), "focusable")
        && !property_bool(node.styles(), "disabled")
        && !engine.is_cell_fallback_node(node.handle()).unwrap_or(true)
}

pub(super) fn semantic_focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    focusable_node(engine, handle)
        && engine.node_ref(handle).is_ok_and(|node| semantic_role_ref(node.properties()).is_some())
}

/// Structure-shared authority observables of one applied commit: what each node of the scene says
/// about itself. Order, tab stops and semantic parents follow from the tree when `to_native`
/// materializes the public shape, so a node that comes or goes changes its own entry and its
/// parent's.
#[derive(Debug, Clone)]
pub(crate) struct AuthoritySnapshot {
    roots: Vec<NodeId>,
    nodes: ChunkedMap<NodeObservables>,
    /// The engine revision these observables were read at.
    engine_revision: InvalidationRevision,
    session_generation: String,
    revision: String,
    focused_node_id: Option<String>,
    text_bytes: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct NodeObservables {
    pub(super) is_text: bool,
    pub(super) children: Arc<[NodeId]>,
    pub(super) text: Option<Arc<str>>,
    classes: Arc<[String]>,
    focusable: bool,
    /// In a cell fallback, which says nothing to a screen reader.
    display_only: bool,
    /// Without its semantic parent, which only the tree knows.
    semantic: Option<Arc<NativeSemanticNodeSnapshot>>,
}

impl NodeObservables {
    fn of(engine: &Engine, node: &NodeSnapshotRef<'_>) -> Self {
        let display_only = engine.is_cell_fallback_node(node.handle()).unwrap_or(true);
        Self {
            is_text: node.kind() == NodeKind::Text,
            children: node.children_ids().into(),
            text: node.text().map(Arc::from),
            classes: node.class_source().split_whitespace().map(String::from).collect(),
            focusable: focusable(engine, node),
            display_only,
            semantic: (!display_only).then(|| semantic_node_content(node)).flatten().map(Arc::new),
        }
    }

    fn scene(&self, id: NodeId) -> NativeSceneNodeSnapshot {
        NativeSceneNodeSnapshot {
            id: id.get().to_string(),
            kind: String::from(if self.is_text { "text" } else { "view" }),
            children: self.children.iter().map(|child| child.get().to_string()).collect(),
            text: self.text.as_deref().map(String::from),
        }
    }

    /// The bytes of every text the public snapshot of this node holds.
    fn text_bytes(&self) -> usize {
        self.text.as_ref().map_or(0, |text| text.len())
            + self.classes.iter().map(String::len).sum::<usize>()
            + self.semantic.as_ref().map_or(0, |node| {
                node.description.as_ref().map_or(0, String::len)
                    + node.name.len()
                    + node.value.as_ref().map_or(0, String::len)
                    + projected_text(node).len()
            })
    }
}

impl AuthoritySnapshot {
    /// Resident text accounting, charged against the snapshot budget.
    pub(super) const fn text_bytes(&self) -> usize {
        self.text_bytes
    }

    pub(super) fn is_scene_root(&self, id: &str) -> bool {
        self.roots.first().is_some_and(|root| node_id(id) == Some(*root))
    }

    pub(super) fn scene_node(&self, id: &str) -> Option<&NodeObservables> {
        self.nodes.get(&node_id(id)?)
    }

    pub(super) fn semantic_node(&self, id: &str) -> Option<&NativeSemanticNodeSnapshot> {
        self.scene_node(id)?.semantic.as_deref()
    }

    pub(super) fn set_focus(&mut self, focused_node: Option<HostHandle>) {
        self.focused_node_id = focused_node.map(|handle| handle.node().get().to_string());
    }

    /// The public snapshot without input or event observations.
    pub(crate) fn to_native(&self) -> NativeAuthoritySnapshot {
        let mut scene = Vec::with_capacity(self.nodes.len());
        let mut classes = Vec::new();
        let mut order = Vec::new();
        let mut semantic = Vec::new();
        let mut projection = Vec::new();
        let mut open = self.roots.iter().rev().map(|root| (*root, None)).collect::<Vec<_>>();
        while let Some((id, semantic_parent)) = open.pop() {
            let Some(node) = self.nodes.get(&id) else { continue };
            scene.push(node.scene(id));
            classes.extend(node.classes.iter().cloned());
            if node.focusable {
                order.push(id.get().to_string());
            }
            let mut parent = semantic_parent;
            if let Some(content) = node.semantic.as_deref() {
                projection.push(NativeSemanticTextProjection {
                    node_id: content.id.clone(),
                    order: u32::try_from(semantic.len()).unwrap_or(u32::MAX),
                    text: projected_text(content).to_owned(),
                });
                semantic.push(NativeSemanticNodeSnapshot {
                    parent_id: semantic_parent.map(|parent: NodeId| parent.get().to_string()),
                    ..content.clone()
                });
                parent = Some(id);
            }
            open.extend(node.children.iter().rev().map(|child| (*child, parent)));
        }
        NativeAuthoritySnapshot {
            scene: NativeSceneSnapshot {
                root_id: self.roots.first().map(|root| root.get().to_string()),
                nodes: scene,
            },
            style: NativeStyleSnapshot { classes },
            focus: NativeFocusSnapshot {
                focused_node_id: self.focused_node_id.clone(),
                order,
                scope: String::from("root"),
            },
            semantic_snapshot: NativeSemanticSnapshot {
                spec_contract_id: String::from("accessibility"),
                spec_revision: String::from("0.8"),
                session_generation: self.session_generation.clone(),
                revision: self.revision.clone(),
                focused_node_id: self.focused_node_id.clone(),
                nodes: semantic,
                textual_projection: projection,
                live_updates: Vec::new(),
                full_resync: true,
            },
            input: None,
            events: Vec::new(),
        }
    }

    /// The observables after another commit to the engine they were read from, in time
    /// proportional to the nodes it dirtied. Those are the only ones that came or whose text (a
    /// batch edit or a motion glyph), properties, children or merged styles (a program, state
    /// evidence or motion) can differ, and one that went was a child of one of them. `None` means
    /// a node went into a cell fallback or left one, which its descendants follow unmarked; build
    /// a fresh snapshot instead.
    pub(super) fn patched(
        &self,
        engine: &Engine,
        transaction: u64,
        context: &CommitContext,
        focused_node: Option<HostHandle>,
    ) -> BindingResult<Option<Self>> {
        let revision = engine.revision();
        let roots = root_ids(engine);
        if revision < self.engine_revision {
            return Ok(None);
        }
        let mut next = self.clone();
        next.engine_revision = revision;
        let mut left: Vec<NodeId> =
            self.roots.iter().filter(|root| !roots.contains(root)).copied().collect();
        next.observe_missing(engine, &roots);
        next.roots = roots;
        let dirtied = if revision == self.engine_revision {
            Vec::new()
        } else {
            engine.dirtied_since(self.engine_revision)
        };
        count_visits(VisitStage::Observables, dirtied.len());
        for handle in dirtied {
            let id = handle.node();
            let Some(node) = engine.scene_node(id) else { continue };
            let fresh = NodeObservables::of(engine, &node);
            let Some(held) = next.nodes.get(&id) else {
                next.observe_missing(engine, &[id]);
                continue;
            };
            if held.display_only != fresh.display_only {
                return Ok(None);
            }
            if *held == fresh {
                continue;
            }
            if held.children != fresh.children {
                let stay = fresh.children.iter().collect::<HashSet<_>>();
                left.extend(held.children.iter().filter(|child| !stay.contains(child)));
                next.observe_missing(engine, &fresh.children);
            }
            next.set(id, fresh);
        }
        next.forget(engine, left);
        next.describe(transaction, context, focused_node)?;
        ensure_authority_snapshot_text_budget(next.text_bytes, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES)?;
        Ok(Some(next))
    }

    fn set(&mut self, id: NodeId, node: NodeObservables) {
        self.text_bytes += node.text_bytes();
        let replaced = self.nodes.insert(id, node);
        self.text_bytes -= replaced.map_or(0, |node| node.text_bytes());
    }

    /// Reads those of `ids` and their descendants that are not held yet.
    fn observe_missing(&mut self, engine: &Engine, ids: &[NodeId]) {
        let mut open = ids.to_vec();
        while let Some(id) = open.pop() {
            if self.nodes.contains_key(&id) {
                continue;
            }
            let Some(node) = engine.scene_node(id) else { continue };
            self.set(id, NodeObservables::of(engine, &node));
            open.extend_from_slice(node.children_ids());
        }
    }

    /// Drops those of `ids` and their descendants that are in the scene no more.
    fn forget(&mut self, engine: &Engine, ids: Vec<NodeId>) {
        let mut open = ids;
        while let Some(id) = open.pop() {
            if engine.scene_node(id).is_some() {
                continue;
            }
            if let Some(node) = self.nodes.remove(&id) {
                self.text_bytes -= node.text_bytes();
                open.extend_from_slice(&node.children);
            }
        }
    }

    /// Takes over what the commit says besides the scene.
    fn describe(
        &mut self,
        transaction: u64,
        context: &CommitContext,
        focused_node: Option<HostHandle>,
    ) -> BindingResult<()> {
        self.session_generation = context.session_generation.to_string();
        self.revision = transaction.to_string();
        self.set_focus(focused_node);
        if let Some(focused) = self.focused_node_id.as_deref()
            && self.semantic_node(focused).is_none()
        {
            return Err(BindingError::invalid_input(
                "focused node is missing from the semantic snapshot",
            ));
        }
        Ok(())
    }
}

fn node_id(id: &str) -> Option<NodeId> {
    NodeId::new(id.parse().ok()?).ok()
}

fn root_ids(engine: &Engine) -> Vec<NodeId> {
    engine.roots().into_iter().map(HostHandle::node).collect()
}

/// What a screen reader that reads the scene as text says for `node`.
fn projected_text(node: &NativeSemanticNodeSnapshot) -> &str {
    if node.redacted { "" } else { node.value.as_deref().unwrap_or(&node.name) }
}

/// The properties typing, moving a caret and scrolling write. None is a route or a hit state.
const PASSIVE_PROPERTIES: [&str; 12] = [
    "inputCursor",
    "inputCursorStartsRow",
    "inputFocused",
    "inputSelectionEnd",
    "inputSelectionStart",
    "inputViewportLeftColumn",
    "inputViewportTopLine",
    "inputWordWrap",
    "inputWrap",
    "offsetRow",
    "semanticValue",
    "value",
];

/// Whether writing `name` leaves the input routes and hit states alone. A control writes its state
/// as `data-*`, which only programs read: what those restyle is dirtied. `data-exiting` is
/// different, the engine keeps a node that has it.
fn is_passive_property(name: &str) -> bool {
    PASSIVE_PROPERTIES.contains(&name) || (name.starts_with("data-") && name != "data-exiting")
}

/// Whether `operation` leaves tree structure, class sources, callbacks and every property but the
/// passive ones alone.
fn is_passive(operation: &Mutation) -> bool {
    match operation {
        // No route reads a program, and the engine reports what programs restyle.
        Mutation::SetText { .. }
        | Mutation::RegisterPrograms { .. }
        | Mutation::AttachPrograms { .. }
        | Mutation::RetirePrograms { .. }
        | Mutation::Commit { .. } => true,
        Mutation::SetProperty { name, .. } | Mutation::RemoveProperty { name, .. } => {
            is_passive_property(name.as_str())
        }
        #[cfg(feature = "unsent-mutations")]
        Mutation::InsertText { .. } | Mutation::DeleteText { .. } => true,
        _ => false,
    }
}

/// Whether a batch leaves the input routes as they are.
pub(super) fn keeps_routes(batch: &MutationBatch) -> bool {
    batch.operations().iter().all(is_passive)
}

/// Whether a batch leaves what a pointer hits and the stacking of every node alone that was there
/// and stays: it may bring nodes, place and describe them, and take nodes out. Only a restyle,
/// which the engine reports, a move or one of those can then change the interaction geometry.
pub(super) fn keeps_hit_states(batch: &MutationBatch) -> bool {
    let mut created = HashSet::new();
    batch.operations().iter().all(|operation| match operation {
        Mutation::CreateView { handle, .. } | Mutation::CreateText { handle, .. } => {
            created.insert(*handle);
            true
        }
        Mutation::Append { child, .. } | Mutation::InsertBefore { child, .. } => {
            created.contains(child)
        }
        Mutation::SetProperty { handle, .. }
        | Mutation::RemoveProperty { handle, .. }
        | Mutation::SetStyle { handle, .. }
            if created.contains(handle) =>
        {
            true
        }
        Mutation::Remove { .. } | Mutation::Delete { .. } => true,
        _ => is_passive(operation),
    })
}

pub(super) fn authority_snapshot(
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<AuthoritySnapshot> {
    bounded_snapshot(engine, transaction, context, focused_node, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES)
}

/// [`authority_snapshot`] that stops at the node whose text passes `maximum_bytes`.
fn bounded_snapshot(
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
    maximum_bytes: usize,
) -> BindingResult<AuthoritySnapshot> {
    let mut snapshot = AuthoritySnapshot {
        roots: root_ids(engine),
        nodes: ChunkedMap::default(),
        engine_revision: engine.revision(),
        session_generation: String::new(),
        revision: String::new(),
        focused_node_id: None,
        text_bytes: 0,
    };
    let mut failure = None;
    engine
        .visit_scene(|node| {
            snapshot.set(node.handle().node(), NodeObservables::of(engine, &node));
            failure =
                ensure_authority_snapshot_text_budget(snapshot.text_bytes, maximum_bytes).err();
            failure.is_none()
        })
        .map_err(|error| {
            BindingError::internal(format!("native scene snapshot failed: {error}"))
        })?;
    if let Some(error) = failure {
        return Err(error);
    }
    count_visits(VisitStage::Observables, snapshot.nodes.len());
    snapshot.describe(transaction, context, focused_node)?;
    Ok(snapshot)
}

fn ensure_authority_snapshot_text_budget(bytes: usize, maximum_bytes: usize) -> BindingResult<()> {
    if bytes > maximum_bytes {
        return Err(BindingError::invalid_state(format!(
            "native authority snapshot text exceeds resident byte limit ({bytes} > {maximum_bytes})"
        )));
    }
    Ok(())
}

fn semantic_property_text_ref<'a>(
    properties: &'a std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    names: &[&str],
) -> Option<&'a str> {
    names.iter().find_map(|name| match properties.get(*name) {
        Some(sytui_protocol::PropertyValue::Text(value)) => Some(value.as_str()),
        _ => None,
    })
}

fn semantic_role_ref(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
) -> Option<SemanticRole> {
    semantic_property_text_ref(properties, &["semanticRole", "role"]).and_then(SemanticRole::parse)
}

/// An explicit name wins, then the node's own text unless redacted, then the role.
fn semantic_name<'a>(
    properties: &'a std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    text: &'a str,
    role: SemanticRole,
    redacted: bool,
) -> &'a str {
    semantic_property_text_ref(properties, &["semanticName", "label"])
        .or_else(|| (!redacted && !text.is_empty()).then_some(text))
        .unwrap_or_else(|| role.as_str())
}

pub(super) fn collect_scene_handles(engine: &Engine) -> BindingResult<Vec<HostHandle>> {
    let mut handles = Vec::new();
    engine
        .visit_scene(|node| {
            handles.push(node.handle());
            true
        })
        .map_err(|error| {
            BindingError::internal(format!("native scene traversal failed: {error}"))
        })?;
    Ok(handles)
}

pub(super) fn property_text(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    names: &[&str],
) -> Option<String> {
    semantic_property_text_ref(properties, names).map(str::to_owned)
}

pub(super) fn property_bounded_text(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    name: &str,
) -> Option<BoundedText> {
    match properties.get(name) {
        Some(sytui_protocol::PropertyValue::Text(value)) => Some(value.clone()),
        _ => None,
    }
}

/// Gives every node the cells it shows in `geometry`; a node scrolled out of view shows none.
/// The observables outlive a scroll that only moves the geometry, so they hold no bounds.
pub(super) fn place_semantics(
    snapshot: &mut NativeSemanticSnapshot,
    geometry: &NativeInteractionGeometry,
) {
    let shown = geometry
        .placements
        .iter()
        .filter(|placement| placement.visible)
        .map(|placement| {
            let bounds = placement.clipped_rect.as_ref().unwrap_or(&placement.rect);
            (placement.native_node.get(), bounds)
        })
        .collect::<HashMap<_, _>>();
    for node in &mut snapshot.nodes {
        node.bounds =
            node.id.parse::<u64>().ok().and_then(|id| shown.get(&id)).map(|bounds| **bounds);
    }
}

pub(super) fn property_bool(
    properties: &std::collections::BTreeMap<String, sytui_protocol::PropertyValue>,
    name: &str,
) -> bool {
    matches!(properties.get(name), Some(sytui_protocol::PropertyValue::Bool(true)))
}

/// Semantic content of a node that carries a role, without its semantic parent.
fn semantic_node_content(node: &NodeSnapshotRef<'_>) -> Option<NativeSemanticNodeSnapshot> {
    let role = semantic_role_ref(node.properties())?;
    let id = node.handle().node().get();
    let text = node.text().unwrap_or_default();
    let redacted = semantic_property_bool(node.properties(), "semanticSensitive");
    let name = semantic_name(node.properties(), text, role, redacted).to_owned();
    let value = if redacted {
        None
    } else {
        semantic_property_text_ref(node.properties(), &["semanticValue", "value"])
            .map(ToOwned::to_owned)
    };
    let description = if redacted {
        None
    } else {
        semantic_property_text_ref(node.properties(), &["semanticDescription", "description"])
            .map(ToOwned::to_owned)
    };
    let text_range = if redacted {
        None
    } else {
        Some(NativeSemanticTextRange {
            start: 0,
            end: u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX),
        })
    };
    Some(NativeSemanticNodeSnapshot {
        actions: Vec::new(),
        bounds: None,
        description,
        id: id.to_string(),
        name,
        parent_id: None,
        redacted,
        relationships: Vec::new(),
        role: role.as_str().to_owned(),
        state: NativeSemanticStateSnapshot {
            checked: semantic_property_optional_bool(node.properties(), "semanticChecked"),
            disabled: semantic_property_bool(node.properties(), "semanticDisabled"),
            expanded: semantic_property_optional_bool(node.properties(), "semanticExpanded"),
            selected: semantic_property_bool(node.properties(), "semanticSelected"),
        },
        text_range,
        value,
    })
}

#[cfg(test)]
mod tests;
