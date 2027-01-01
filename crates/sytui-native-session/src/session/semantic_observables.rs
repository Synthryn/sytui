//! Semantic authority and input observables for native sessions.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use sytui_engine::{
    Engine, InvalidationRevision, NodeKind, NodeSnapshotRef, VisitStage, count_visits,
};
use sytui_protocol::{
    BoundedText, HostHandle, Mutation, MutationBatch, SemanticRole, semantic_property_bool,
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

/// Structure-shared authority observables of one applied commit. Nodes sit
/// behind `Arc`s so a commit that only rewrites text copies pointers, not
/// strings; `to_native` materializes the public shape on demand.
#[derive(Debug, Clone)]
pub(crate) struct AuthoritySnapshot {
    root_id: Option<String>,
    scene: Vec<Arc<NativeSceneNodeSnapshot>>,
    classes: Arc<Vec<String>>,
    focus_order: Arc<Vec<String>>,
    semantic: Vec<Arc<NativeSemanticNodeSnapshot>>,
    projection: Vec<Arc<NativeSemanticTextProjection>>,
    /// Scene and semantic positions and focusability per node. A patch keeps them, so one that
    /// would change any of them rebuilds instead.
    slots: Arc<HashMap<u64, Slot>>,
    /// The engine revision these observables were read at.
    engine_revision: InvalidationRevision,
    session_generation: String,
    revision: String,
    focused_node_id: Option<String>,
    text_bytes: usize,
}

#[derive(Debug, Clone, Copy)]
struct Slot {
    scene: usize,
    semantic: Option<usize>,
    focusable: bool,
}

impl AuthoritySnapshot {
    /// Resident text accounting (string capacities), charged against the snapshot budget.
    pub(super) const fn text_bytes(&self) -> usize {
        self.text_bytes
    }

    pub(super) fn scene_root_id(&self) -> Option<&str> {
        self.root_id.as_deref()
    }

    pub(super) fn scene_node(&self, id: &str) -> Option<&NativeSceneNodeSnapshot> {
        let slot = self.slots.get(&id.parse::<u64>().ok()?)?;
        Some(&**self.scene.get(slot.scene)?).filter(|node| node.id == id)
    }

    pub(super) fn semantic_node(&self, id: &str) -> Option<&NativeSemanticNodeSnapshot> {
        let slot = self.slots.get(&id.parse::<u64>().ok()?)?;
        Some(&**self.semantic.get(slot.semantic?)?).filter(|node| node.id == id)
    }

    pub(super) fn set_focus(&mut self, focused_node: Option<HostHandle>) {
        self.focused_node_id = focused_node.map(|handle| handle.node().get().to_string());
    }

    /// The public snapshot without input or event observations.
    pub(crate) fn to_native(&self) -> NativeAuthoritySnapshot {
        NativeAuthoritySnapshot {
            scene: NativeSceneSnapshot {
                root_id: self.root_id.clone(),
                nodes: self.scene.iter().map(|node| (**node).clone()).collect(),
            },
            style: NativeStyleSnapshot { classes: (*self.classes).clone() },
            focus: NativeFocusSnapshot {
                focused_node_id: self.focused_node_id.clone(),
                order: (*self.focus_order).clone(),
                scope: String::from("root"),
            },
            semantic_snapshot: NativeSemanticSnapshot {
                spec_contract_id: String::from("accessibility"),
                spec_revision: String::from("0.8"),
                session_generation: self.session_generation.clone(),
                revision: self.revision.clone(),
                focused_node_id: self.focused_node_id.clone(),
                nodes: self.semantic.iter().map(|node| (**node).clone()).collect(),
                textual_projection: self.projection.iter().map(|node| (**node).clone()).collect(),
                live_updates: Vec::new(),
                full_resync: true,
            },
            input: None,
            events: Vec::new(),
        }
    }

    /// Applies a commit whose batch [`patches_observables`], in time proportional to the nodes
    /// the engine dirtied since this snapshot. Those are the only nodes whose text (a batch
    /// edit or a motion glyph), value or merged styles (a program, state evidence or motion)
    /// can differ. `None` means a node's focusability or semantics changed; build a fresh snapshot
    /// instead.
    pub(super) fn patched(
        &self,
        engine: &Engine,
        transaction: u64,
        context: &CommitContext,
        focused_node: Option<HostHandle>,
    ) -> BindingResult<Option<Self>> {
        let revision = engine.revision();
        if revision < self.engine_revision {
            return Ok(None);
        }
        let mut next = self.clone();
        next.engine_revision = revision;
        let dirtied = if revision == self.engine_revision {
            Vec::new()
        } else {
            engine.dirtied_since(self.engine_revision)
        };
        for handle in &dirtied {
            let Some(slot) = self.slots.get(&handle.node().get()).copied() else { return Ok(None) };
            let Ok(node) = engine.node_ref(*handle) else { return Ok(None) };
            if focusable(engine, &node) != slot.focusable {
                return Ok(None);
            }
            let old_scene = &next.scene[slot.scene];
            if node.text() != old_scene.text.as_deref() {
                let scene = scene_node_snapshot(&node);
                if scene.kind != old_scene.kind || scene.children != old_scene.children {
                    return Ok(None);
                }
                next.text_bytes =
                    next.text_bytes - scene_text_bytes(old_scene) + scene_text_bytes(&scene);
                next.scene[slot.scene] = Arc::new(scene);
            }
            let display_only = engine.is_cell_fallback_node(*handle).unwrap_or(true);
            let has_semantics = !display_only && semantic_role_ref(node.properties()).is_some();
            if has_semantics != slot.semantic.is_some() {
                return Ok(None);
            }
            let Some(index) = slot.semantic else { continue };
            let held = &next.semantic[index];
            let Some(semantic) = semantic_node_content(&node, held.parent_id.clone()) else {
                return Ok(None);
            };
            if semantic == **held {
                continue;
            }
            let projection = text_projection(index, &semantic);
            next.text_bytes = next.text_bytes
                - semantic_text_bytes(held)
                - projection_text_bytes(&next.projection[index])
                + semantic_text_bytes(&semantic)
                + projection_text_bytes(&projection);
            next.semantic[index] = Arc::new(semantic);
            next.projection[index] = Arc::new(projection);
        }
        next.session_generation = context.session_generation.to_string();
        next.revision = transaction.to_string();
        next.focused_node_id = focused_node.map(|handle| handle.node().get().to_string());
        if let Some(focused) = next.focused_node_id.as_deref()
            && next.semantic_node(focused).is_none()
        {
            return Err(BindingError::invalid_input(
                "focused node is missing from the semantic snapshot",
            ));
        }
        ensure_authority_snapshot_text_budget(next.text_bytes, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES)?;
        Ok(Some(next))
    }

    /// Recounts the retained text from scratch; the stored count must always equal it.
    #[cfg(test)]
    pub(super) fn recount_text_bytes(&self) -> usize {
        self.scene.iter().map(|node| scene_text_bytes(node)).sum::<usize>()
            + self.classes.iter().map(String::capacity).sum::<usize>()
            + self.semantic.iter().map(|node| semantic_text_bytes(node)).sum::<usize>()
            + self.projection.iter().map(|node| projection_text_bytes(node)).sum::<usize>()
    }

    /// Whether this snapshot was patched from `other` (or the reverse) rather than rebuilt.
    #[cfg(test)]
    pub(crate) fn patched_from(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.slots, &other.slots)
    }
}

/// The properties typing, moving a caret and scrolling write. None is a role, a name, a route, a
/// hit state or the cell fallback mark; `value` and `semanticValue` are semantic content, which
/// `patched` compares.
const PATCHED_PROPERTIES: [&str; 12] = [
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

/// Whether writing `name` leaves the observables, input routes and hit states alone or is checked
/// by `patched`. A control writes its state as `data-*`, which only programs read: what those
/// restyle is dirtied. `data-exiting` is different, the engine keeps a node that has it.
fn patches_property(name: &str) -> bool {
    PATCHED_PROPERTIES.contains(&name) || (name.starts_with("data-") && name != "data-exiting")
}

/// Whether a batch leaves tree structure, class sources, callbacks and every property but those
/// of [`patches_property`] alone: the previous authority snapshot can be patched and the input
/// routes kept, and only a restyle or a move can change the interaction geometry.
pub(super) fn patches_observables(batch: &MutationBatch) -> bool {
    batch.operations().iter().all(|operation| match operation {
        // No observable reads a program; what programs restyle is dirtied, and `patched`
        // checks it.
        Mutation::SetText { .. }
        | Mutation::InsertText { .. }
        | Mutation::RegisterPrograms { .. }
        | Mutation::AttachPrograms { .. }
        | Mutation::RetirePrograms { .. }
        | Mutation::Commit { .. } => true,
        Mutation::SetProperty { name, .. } | Mutation::RemoveProperty { name, .. } => {
            patches_property(name.as_str())
        }
        #[cfg(feature = "unsent-mutations")]
        Mutation::DeleteText { .. } => true,
        _ => false,
    })
}

fn scene_node_snapshot(node: &NodeSnapshotRef<'_>) -> NativeSceneNodeSnapshot {
    let kind = match node.kind() {
        NodeKind::Root | NodeKind::View => "view",
        NodeKind::Text => "text",
    };
    NativeSceneNodeSnapshot {
        id: node.handle().node().get().to_string(),
        kind: String::from(kind),
        children: node.children_ids().iter().map(|child| child.get().to_string()).collect(),
        text: node.text().map(String::from),
    }
}

fn text_projection(
    order: usize,
    node: &NativeSemanticNodeSnapshot,
) -> NativeSemanticTextProjection {
    NativeSemanticTextProjection {
        node_id: node.id.clone(),
        order: u32::try_from(order).unwrap_or(u32::MAX),
        text: if node.redacted {
            String::new()
        } else {
            node.value.clone().or_else(|| Some(node.name.clone())).unwrap_or_default()
        },
    }
}

fn scene_text_bytes(node: &NativeSceneNodeSnapshot) -> usize {
    node.text.as_ref().map_or(0, String::capacity)
}

fn semantic_text_bytes(node: &NativeSemanticNodeSnapshot) -> usize {
    node.description.as_ref().map_or(0, String::capacity)
        + node.name.capacity()
        + node.value.as_ref().map_or(0, String::capacity)
}

fn projection_text_bytes(projection: &NativeSemanticTextProjection) -> usize {
    projection.text.capacity()
}

pub(super) fn authority_snapshot(
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<AuthoritySnapshot> {
    let semantic_handles = preflight_authority_snapshot(engine, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES)?;
    let handles = collect_scene_handles(engine)?;
    count_visits(VisitStage::Observables, handles.len());
    let root_id = engine.roots().first().map(|root| root.node().get().to_string());
    let mut scene = Vec::with_capacity(handles.len());
    let mut slots = HashMap::with_capacity(handles.len());
    let mut classes = Vec::new();
    let mut focus_order = Vec::new();
    for handle in &handles {
        let node = engine.node_ref(*handle).map_err(|error| {
            BindingError::internal(format!("native scene snapshot failed: {error}"))
        })?;
        if !node.class_source().is_empty() {
            classes.extend(node.class_source().split_whitespace().map(String::from));
        }
        let focusable = focusable(engine, &node);
        if focusable {
            focus_order.push(handle.node().get().to_string());
        }
        slots.insert(handle.node().get(), Slot { scene: scene.len(), semantic: None, focusable });
        scene.push(Arc::new(scene_node_snapshot(&node)));
    }
    let mut semantic = Vec::new();
    let mut projection = Vec::new();
    for handle in &handles {
        if engine.is_cell_fallback_node(*handle).unwrap_or(true) {
            continue;
        }
        let node = engine.node_ref(*handle).map_err(|error| {
            BindingError::internal(format!("native semantic node failed: {error}"))
        })?;
        if semantic_role_ref(node.properties()).is_none() {
            continue;
        }
        let parent_id =
            semantic_parent_id(engine, &node, &semantic_handles)?.map(|id| id.to_string());
        if let Some(snapshot) = semantic_node_content(&node, parent_id) {
            if let Some(slot) = slots.get_mut(&handle.node().get()) {
                slot.semantic = Some(semantic.len());
            }
            projection.push(Arc::new(text_projection(semantic.len(), &snapshot)));
            semantic.push(Arc::new(snapshot));
        }
    }
    let focused_node_id = focused_node.map(|handle| handle.node().get().to_string());
    if let Some(focused) = focused_node_id.as_deref()
        && !semantic.iter().any(|node| node.id == focused)
    {
        return Err(BindingError::invalid_input(
            "focused node is missing from the semantic snapshot",
        ));
    }
    let mut snapshot = AuthoritySnapshot {
        root_id,
        scene,
        classes: Arc::new(classes),
        focus_order: Arc::new(focus_order),
        semantic,
        projection,
        slots: Arc::new(slots),
        engine_revision: engine.revision(),
        session_generation: context.session_generation.to_string(),
        revision: transaction.to_string(),
        focused_node_id,
        text_bytes: 0,
    };
    snapshot.text_bytes = snapshot.scene.iter().map(|node| scene_text_bytes(node)).sum::<usize>()
        + snapshot.classes.iter().map(String::capacity).sum::<usize>()
        + snapshot.semantic.iter().map(|node| semantic_text_bytes(node)).sum::<usize>()
        + snapshot.projection.iter().map(|node| projection_text_bytes(node)).sum::<usize>();
    ensure_authority_snapshot_text_budget(snapshot.text_bytes, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES)?;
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

fn preflight_authority_snapshot(
    engine: &Engine,
    maximum_bytes: usize,
) -> BindingResult<BTreeSet<u64>> {
    let mut total = 0;
    let mut semantic_handles = BTreeSet::new();
    let mut failure = None;
    engine
        .visit_scene(|node| {
            match projected_node_text_bytes(
                node,
                &mut total,
                &mut semantic_handles,
                maximum_bytes,
                engine.is_cell_fallback_node(node.handle()).unwrap_or(true),
            ) {
                Ok(()) => true,
                Err(error) => {
                    failure = Some(error);
                    false
                }
            }
        })
        .map_err(|error| {
            BindingError::internal(format!("native scene text preflight failed: {error}"))
        })?;
    if let Some(error) = failure {
        return Err(error);
    }
    Ok(semantic_handles)
}

fn projected_node_text_bytes(
    node: NodeSnapshotRef<'_>,
    total: &mut usize,
    semantic_handles: &mut BTreeSet<u64>,
    maximum_bytes: usize,
    display_only: bool,
) -> BindingResult<()> {
    for class in node.class_source().split_whitespace() {
        add_snapshot_text_len(total, class, maximum_bytes)?;
    }
    if let Some(text) = node.text() {
        add_snapshot_text_len(total, text, maximum_bytes)?;
    }
    if display_only {
        return Ok(());
    }
    let Some(role) = semantic_role_ref(node.properties()) else { return Ok(()) };
    semantic_handles.insert(node.handle().node().get());
    let text = node.text().unwrap_or_default();
    let redacted = semantic_property_bool(node.properties(), "semanticSensitive");
    let name = semantic_name(node.properties(), text, role, redacted);
    add_snapshot_text_len(total, name, maximum_bytes)?;
    if let Some(description) =
        semantic_property_text_ref(node.properties(), &["semanticDescription", "description"])
            .filter(|_| !redacted)
    {
        add_snapshot_text_len(total, description, maximum_bytes)?;
    }
    let value = semantic_property_text_ref(node.properties(), &["semanticValue", "value"])
        .filter(|_| !redacted);
    if let Some(value) = value {
        add_snapshot_text_len(total, value, maximum_bytes)?;
    }
    if !redacted {
        add_snapshot_text_len(total, value.unwrap_or(name), maximum_bytes)?;
    }
    Ok(())
}

fn add_snapshot_text_len(
    total: &mut usize,
    value: &str,
    maximum_bytes: usize,
) -> BindingResult<()> {
    *total = total.checked_add(value.len()).ok_or_else(|| {
        BindingError::internal("native authority snapshot text accounting overflowed")
    })?;
    ensure_authority_snapshot_text_budget(*total, maximum_bytes)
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

fn semantic_parent_id(
    engine: &Engine,
    node: &NodeSnapshotRef<'_>,
    semantic_handles: &BTreeSet<u64>,
) -> BindingResult<Option<u64>> {
    let mut parent = node.parent();
    loop {
        let Some(candidate) = parent else { return Ok(None) };
        if semantic_handles.contains(&candidate.node().get()) {
            return Ok(Some(candidate.node().get()));
        }
        parent = engine
            .node_ref(candidate)
            .map_err(|error| {
                BindingError::internal(format!("native semantic parent failed: {error}"))
            })?
            .parent();
    }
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

/// Semantic content of a node that carries a role; the caller resolves its semantic parent.
fn semantic_node_content(
    node: &NodeSnapshotRef<'_>,
    parent_id: Option<String>,
) -> Option<NativeSemanticNodeSnapshot> {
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
        parent_id,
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
