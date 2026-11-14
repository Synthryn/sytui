//! Semantic authority and input observables for native sessions.

use std::collections::{BTreeSet, HashMap};
use std::sync::{Arc, Mutex};

use sytui_engine::{Engine, InvalidationRevision, NodeKind, NodeSnapshotRef};
use sytui_frontend::DispatchOutcome;
use sytui_protocol::{
    BoundedText, EventSequence, HostHandle, Mutation, MutationBatch, SemanticRole,
    semantic_property_bool, semantic_property_optional_bool,
};

use crate::{
    BindingError, BindingResult, NativeAuthoritySnapshot, NativeEventObservation,
    NativeFocusSnapshot, NativeInputObservation, NativeSceneNodeSnapshot, NativeSceneSnapshot,
    NativeSemanticNodeSnapshot, NativeSemanticSnapshot, NativeSemanticStateSnapshot,
    NativeSemanticTextProjection, NativeSemanticTextRange, NativeStyleSnapshot,
};

use super::input::{key_name, modifier_names};
use super::types::{CommitContext, MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES, PendingInput, SessionState};
use super::worker::{EmittedCommand, NativeInputDispatch, NativeInputDispatcher};

pub(super) fn focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    engine.node_ref(handle).ok().is_some_and(|node| focusable(engine, &node))
}

fn focusable(engine: &Engine, node: &NodeSnapshotRef<'_>) -> bool {
    // Styles first: the fallback test walks the ancestors, and few nodes are focusable.
    property_bool(node.styles(), "focusable")
        && !property_bool(node.styles(), "disabled")
        && !engine.is_cell_fallback_node(node.handle()).unwrap_or(true)
}

pub(super) fn semantic_focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    focusable_node(engine, handle)
        && engine
            .node_ref(handle)
            .ok()
            .is_some_and(|node| semantic_role_ref(node.properties()).is_some())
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
                spec_revision: String::from("0.4"),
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

    /// Applies a commit whose batch is a [`PatchableBatch`], in time proportional to the nodes
    /// the engine dirtied since this snapshot. Those are the only nodes whose text (a batch
    /// edit or a motion glyph) or merged styles (a program, state evidence or motion) can
    /// differ. `None` means a node's focusability or semantics changed; build a fresh snapshot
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
            if node.text() == old_scene.text.as_deref() {
                continue;
            }
            let scene = scene_node_snapshot(&node);
            if scene.kind != old_scene.kind || scene.children != old_scene.children {
                return Ok(None);
            }
            next.text_bytes =
                next.text_bytes - scene_text_bytes(old_scene) + scene_text_bytes(&scene);
            next.scene[slot.scene] = Arc::new(scene);
            let display_only = engine.is_cell_fallback_node(*handle).unwrap_or(true);
            let has_semantics = !display_only && semantic_role_ref(node.properties()).is_some();
            if has_semantics != slot.semantic.is_some() {
                return Ok(None);
            }
            let Some(index) = slot.semantic else { continue };
            let parent_id = next.semantic[index].parent_id.clone();
            let Some(semantic) = semantic_node_content(&node, parent_id) else { return Ok(None) };
            let projection = text_projection(index, &semantic);
            next.text_bytes = next.text_bytes
                - semantic_text_bytes(&next.semantic[index])
                - projection_text_bytes(&next.projection[index])
                + semantic_text_bytes(&semantic)
                + projection_text_bytes(&projection);
            next.semantic[index] = Arc::new(semantic);
            next.projection[index] = Arc::new(projection);
        }
        next.session_generation = context.session_generation.to_string();
        next.revision = transaction.to_string();
        next.focused_node_id = focused_node.map(|handle| handle.node().get().to_string());
        if let Some(focused) = next.focused_node_id.as_deref() {
            if next.semantic_node(focused).is_none() {
                return Err(BindingError::invalid_input(
                    "focused node is missing from the semantic snapshot",
                ));
            }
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

/// A batch that leaves tree structure, properties, class sources and callbacks alone: the
/// previous authority snapshot can be patched and the input routes kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum PatchableBatch {
    /// Text edits at most: a commit that also solves nothing keeps its geometry.
    Text,
    /// Scroll offsets or style programs too: paint order and hit regions may move.
    Layout,
}

pub(super) fn patchable_batch(batch: &MutationBatch) -> Option<PatchableBatch> {
    let mut kind = PatchableBatch::Text;
    for operation in batch.operations() {
        match operation {
            Mutation::SetText { .. }
            | Mutation::InsertText { .. }
            | Mutation::DeleteText { .. }
            | Mutation::Commit { .. } => {}
            // No observable reads a scroll offset or a program; what programs restyle is
            // dirtied, and `patched` checks it.
            Mutation::RegisterPrograms { .. }
            | Mutation::AttachPrograms { .. }
            | Mutation::RetirePrograms { .. } => kind = PatchableBatch::Layout,
            Mutation::SetProperty { name, .. } if name.as_str() == "offsetRow" => {
                kind = PatchableBatch::Layout;
            }
            _ => return None,
        }
    }
    Some(kind)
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
    if let Some(focused) = focused_node_id.as_deref() {
        if !semantic.iter().any(|node| node.id == focused) {
            return Err(BindingError::invalid_input(
                "focused node is missing from the semantic snapshot",
            ));
        }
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
    let explicit_name = semantic_property_text_ref(node.properties(), &["semanticName", "label"]);
    let name = if redacted {
        explicit_name.unwrap_or_else(|| role.as_str())
    } else {
        explicit_name
            .or_else(|| (!text.is_empty()).then_some(text))
            .unwrap_or_else(|| role.as_str())
    };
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
    names.iter().find_map(|name| match properties.get(*name) {
        Some(sytui_protocol::PropertyValue::Text(value)) => Some(value.as_str().to_owned()),
        _ => None,
    })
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
    let explicit_name = semantic_property_text_ref(node.properties(), &["semanticName", "label"]);
    let name = if redacted {
        explicit_name.map_or_else(|| role.as_str().to_owned(), ToOwned::to_owned)
    } else {
        explicit_name
            .or_else(|| (!text.is_empty()).then_some(text))
            .map_or_else(|| role.as_str().to_owned(), ToOwned::to_owned)
    };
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

pub(super) fn native_input_dispatch(
    state: &Arc<Mutex<SessionState>>,
    dispatcher: &NativeInputDispatcher,
    pending: &PendingInput,
) -> BindingResult<Option<NativeInputDispatch>> {
    if !matches!(pending.record.event, sytui_terminal::InputEvent::Key(_)) {
        return Ok(None);
    }
    let Some(protocol_event) = pending.protocol_event.clone() else { return Ok(None) };
    let mut dispatch = dispatcher.dispatch(protocol_event);
    if dispatch.emitted.is_some() {
        let sequence = reserve_owner_event_sequence(state)?;
        dispatcher.dispatch_command(&mut dispatch, sequence);
    }
    Ok(Some(dispatch))
}

fn reserve_owner_event_sequence(state: &Arc<Mutex<SessionState>>) -> BindingResult<EventSequence> {
    let mut state = state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
    let mut assembler = state.assembler()?.clone();
    let sequence = assembler.reserve_owner_sequence().map_err(|error| {
        BindingError::invalid_state(format!("native owner event sequence failed: {error}"))
    })?;
    state.assembler = Some(assembler);
    Ok(sequence)
}

pub(super) fn native_input_observation(
    dispatcher: &NativeInputDispatcher,
    pending: &PendingInput,
    dispatch: &NativeInputDispatch,
) -> Option<(NativeInputObservation, Vec<NativeEventObservation>)> {
    let sytui_terminal::InputEvent::Key(key) = &pending.record.event else { return None };
    let key_name = key_name(&key.key);
    let modifiers = modifier_names(key.modifiers.bits());
    let key_receipt = dispatch.key.as_ref().ok().copied();
    let command_receipt = dispatch
        .command
        .as_ref()
        .and_then(|(_, receipt)| receipt.as_ref().ok().copied())
        .filter(|receipt| receipt.is_dispatched());
    let route = dispatch
        .command
        .as_ref()
        .map(|(command, _)| command.input_route.clone())
        .or_else(|| {
            key_receipt
                .and_then(|receipt| dispatcher.route(receipt))
                .map(|route| route.input_route.clone())
        })
        .unwrap_or_else(|| String::from("keyboard"));
    let command_id = dispatch
        .command
        .as_ref()
        .map(|(command, _)| command.command.as_str().to_owned())
        .unwrap_or_default();
    let outcome = if command_receipt.is_some() {
        "completed"
    } else if dispatch_failure_is_stale(dispatch) {
        "stale"
    } else {
        "rejected"
    };
    let target = key_receipt.and_then(DispatchOutcome::target);
    let target_id = target.map(|target| target.node().get().to_string());
    let target_generation = target.map(|target| target.generation().get().to_string());
    let sequence =
        key_receipt.map_or(pending.sequence, |receipt| receipt.sequence().get()).to_string();
    let callback_token =
        key_receipt.and_then(DispatchOutcome::token).map(|token| token.get().to_string());
    let registration = key_receipt
        .and_then(DispatchOutcome::registration)
        .map(|registration| registration.to_string());
    let scene_revision = input_scene_revision(pending);
    let session_generation = pending.context.session_generation.to_string();
    let root_epoch = pending.context.root_epoch.to_string();
    let route_generation = pending.record.route_generation.clone();
    let input = NativeInputObservation {
        callback_token,
        command_id: command_id.clone(),
        key: key_name.clone(),
        modifiers: modifiers.clone(),
        outcome: String::from(outcome),
        registration,
        route: route.clone(),
        sequence,
        target_id,
        target_generation,
        session_generation,
        scene_revision,
        root_epoch,
        route_generation,
    };
    let mut events =
        vec![native_keyboard_observation(pending, &dispatch.key, key_receipt, key_name, modifiers)];
    if let (Some(receipt), Some((command, _))) = (command_receipt, dispatch.command.as_ref()) {
        events.push(native_action_observation(pending, receipt, command, command_id, route));
    }
    Some((input, events))
}

fn native_keyboard_observation(
    pending: &PendingInput,
    outcome: &Result<DispatchOutcome, sytui_frontend::DispatchError>,
    receipt: Option<DispatchOutcome>,
    key: String,
    modifiers: Vec<String>,
) -> NativeEventObservation {
    NativeEventObservation {
        callback_token: receipt
            .and_then(DispatchOutcome::token)
            .map(|token| token.get().to_string()),
        kind: String::from("keyboard"),
        key: Some(key),
        modifiers: Some(modifiers),
        sequence: receipt.map_or(pending.sequence, |receipt| receipt.sequence().get()).to_string(),
        target_id: receipt
            .and_then(DispatchOutcome::target)
            .map(|target| target.node().get().to_string()),
        action_id: None,
        command_id: None,
        input_route: None,
        outcome: Some(String::from(dispatch_outcome_name(outcome))),
        registration: receipt
            .and_then(DispatchOutcome::registration)
            .map(|value| value.to_string()),
        target_generation: receipt
            .and_then(DispatchOutcome::target)
            .map(|target| target.generation().get().to_string()),
        session_generation: pending.context.session_generation.to_string(),
        scene_revision: input_scene_revision(pending),
        root_epoch: pending.context.root_epoch.to_string(),
        route_generation: pending.record.route_generation.clone(),
    }
}

fn native_action_observation(
    pending: &PendingInput,
    receipt: DispatchOutcome,
    command: &EmittedCommand,
    command_id: String,
    route: String,
) -> NativeEventObservation {
    NativeEventObservation {
        callback_token: receipt.token().map(|token| token.get().to_string()),
        kind: String::from("action"),
        key: None,
        modifiers: None,
        sequence: receipt.sequence().get().to_string(),
        target_id: receipt.target().map(|target| target.node().get().to_string()),
        action_id: Some(command.action_id.clone()),
        command_id: Some(command_id),
        input_route: Some(route),
        outcome: Some(String::from("completed")),
        registration: receipt.registration().map(|value| value.to_string()),
        target_generation: receipt.target().map(|target| target.generation().get().to_string()),
        session_generation: pending.context.session_generation.to_string(),
        scene_revision: input_scene_revision(pending),
        root_epoch: pending.context.root_epoch.to_string(),
        route_generation: pending.record.route_generation.clone(),
    }
}

fn input_scene_revision(pending: &PendingInput) -> String {
    if pending.context.scene_revision == 0 {
        pending.transaction.to_string()
    } else {
        pending.context.scene_revision.to_string()
    }
}

fn dispatch_failure_is_stale(dispatch: &NativeInputDispatch) -> bool {
    matches!(
        dispatch.key,
        Err(sytui_frontend::DispatchError::StaleToken(_)
            | sytui_frontend::DispatchError::ForeignTarget { .. })
    ) || matches!(
        dispatch.command.as_ref().map(|(_, receipt)| receipt),
        Some(Err(sytui_frontend::DispatchError::StaleToken(_)
            | sytui_frontend::DispatchError::ForeignTarget { .. }))
    )
}

fn dispatch_outcome_name(
    outcome: &Result<DispatchOutcome, sytui_frontend::DispatchError>,
) -> &'static str {
    match outcome {
        Ok(DispatchOutcome::Ignored { .. }) => "ignored",
        Ok(DispatchOutcome::Queued { .. }) => "queued",
        Ok(DispatchOutcome::Dispatched { .. }) => "dispatched",
        Err(
            sytui_frontend::DispatchError::StaleToken(_)
            | sytui_frontend::DispatchError::ForeignTarget { .. },
        ) => "stale",
        Err(_) => "rejected",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    use crate::BindingErrorKind;
    use sytui_protocol::{
        CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, NodeGeneration, NodeId,
        PropertyValue, SessionId, TransactionId,
    };

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn bounded_text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
    }

    fn apply(engine: &mut Engine, mut operations: Vec<Mutation>, transaction: u64) {
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
        engine.apply_batch(&batch).expect("batch applies");
    }

    fn clipped_scene(text_nodes: usize) -> Engine {
        let root = handle(1);
        let clipped = handle(2);
        let mut engine = Engine::new();
        apply(
            &mut engine,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: clipped, parent: root },
                Mutation::SetStyle {
                    handle: clipped,
                    name: bounded_text("overflow"),
                    value: PropertyValue::Text(bounded_text("hidden")),
                },
                Mutation::SetStyleClasses { handle: clipped, source: bounded_text("p-1 p-1") },
                Mutation::Append { parent: root, child: clipped },
            ],
            1,
        );

        let text = bounded_text(&"x".repeat(MAX_TEXT_BYTES as usize));
        let ids = (3..3 + text_nodes as u64).collect::<Vec<_>>();
        for (batch_index, chunk) in ids.chunks(12).enumerate() {
            let mut operations = Vec::with_capacity(chunk.len() * 3);
            for id in chunk {
                let child = handle(*id);
                operations.extend([
                    Mutation::CreateText { handle: child, parent: clipped, text: text.clone() },
                    Mutation::SetProperty {
                        handle: child,
                        name: bounded_text("semanticRole"),
                        value: PropertyValue::Text(bounded_text("button")),
                    },
                    Mutation::Append { parent: clipped, child },
                ]);
            }
            apply(&mut engine, operations, batch_index as u64 + 2);
        }
        engine
    }

    fn class_heavy_scene(class_nodes: usize) -> Engine {
        let root = handle(1);
        let mut engine = Engine::new();
        apply(&mut engine, vec![Mutation::CreateRoot { handle: root }], 1);

        // `w-1` is a single declaration; shorthands such as `p-1` expand fivefold and would
        // hit the declaration limit before the snapshot text budget under test.
        let source = std::iter::repeat_n("w-1", 256).collect::<Vec<_>>().join(" ");
        let classes = bounded_text(&source);
        let ids = (2..2 + class_nodes as u64).collect::<Vec<_>>();
        for (batch_index, chunk) in ids.chunks(24).enumerate() {
            let mut operations = Vec::with_capacity(chunk.len() * 3);
            for id in chunk {
                let child = handle(*id);
                operations.extend([
                    Mutation::CreateView { handle: child, parent: root },
                    Mutation::SetStyleClasses { handle: child, source: classes.clone() },
                    Mutation::Append { parent: root, child },
                ]);
            }
            apply(&mut engine, operations, batch_index as u64 + 2);
        }
        engine
    }

    #[test]
    fn aggregate_clipped_text_is_rejected_before_snapshot_construction() {
        let engine = clipped_scene(22);

        let error = authority_snapshot(&engine, 3, &CommitContext::default(), None)
            .expect_err("aggregate snapshot text exceeds its budget");

        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("native authority snapshot text exceeds"));
    }

    #[test]
    fn repeated_class_tokens_are_charged_per_retained_occurrence() {
        let engine = class_heavy_scene(2);

        let error = preflight_authority_snapshot(&engine, 1_000)
            .expect_err("repeated class strings exceed the snapshot budget");

        assert_eq!(error.kind(), BindingErrorKind::InvalidState);
        assert!(error.message().contains("native authority snapshot text exceeds"));
    }

    #[test]
    fn retained_snapshot_text_stays_within_budget() {
        let engine = clipped_scene(1);

        let snapshot = authority_snapshot(&engine, 2, &CommitContext::default(), None)
            .expect("bounded snapshot");
        let text_bytes = snapshot.text_bytes();

        assert_eq!(text_bytes, MAX_TEXT_BYTES as usize * 3 + 6);
        assert_eq!(text_bytes, snapshot.recount_text_bytes());
        assert_eq!(snapshot.to_native().style.classes, ["p-1", "p-1"]);
        assert!(text_bytes <= MAX_AUTHORITY_SNAPSHOT_TEXT_BYTES);
    }

    #[test]
    fn fallback_text_is_display_only_without_duplicate_semantics_or_tab_stops() {
        let mut engine = Engine::new();
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::CreateView { handle: handle(3), parent: handle(2) },
            Mutation::CreateText {
                handle: handle(4),
                parent: handle(3),
                text: bounded_text("duplicate"),
            },
            Mutation::SetProperty {
                handle: handle(3),
                name: bounded_text("cellFallback"),
                value: PropertyValue::Bool(true),
            },
        ];
        for id in [2, 3, 4] {
            operations.extend([
                Mutation::SetProperty {
                    handle: handle(id),
                    name: bounded_text("semanticRole"),
                    value: PropertyValue::Text(bounded_text("button")),
                },
                Mutation::SetStyle {
                    handle: handle(id),
                    name: bounded_text("focusable"),
                    value: PropertyValue::Bool(true),
                },
            ]);
        }
        apply(&mut engine, operations, 1);
        assert!(focusable_node(&engine, handle(2)));
        assert!(!focusable_node(&engine, handle(3)));
        assert!(!focusable_node(&engine, handle(4)));
        let snapshot = authority_snapshot(&engine, 1, &CommitContext::default(), None)
            .expect("snapshot")
            .to_native();
        assert_eq!(snapshot.focus.order, ["2"]);
        assert!(
            snapshot.semantic_snapshot.nodes.iter().all(|node| node.id != "3" && node.id != "4")
        );
        assert!(
            snapshot
                .semantic_snapshot
                .textual_projection
                .iter()
                .all(|text| !text.text.contains("duplicate"))
        );
    }

    #[test]
    fn text_updates_patch_to_exactly_the_rebuilt_snapshot() {
        let mut engine = Engine::new();
        apply(
            &mut engine,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateView { handle: handle(2), parent: handle(1) },
                Mutation::CreateText {
                    handle: handle(3),
                    parent: handle(2),
                    text: bounded_text("a"),
                },
                Mutation::CreateText {
                    handle: handle(4),
                    parent: handle(2),
                    text: bounded_text("b"),
                },
                Mutation::SetProperty {
                    handle: handle(2),
                    name: bounded_text("semanticRole"),
                    value: PropertyValue::Text(bounded_text("button")),
                },
                Mutation::SetProperty {
                    handle: handle(3),
                    name: bounded_text("semanticRole"),
                    value: PropertyValue::Text(bounded_text("textbox")),
                },
                Mutation::SetProperty {
                    handle: handle(3),
                    name: bounded_text("semanticValue"),
                    value: PropertyValue::Text(bounded_text("old value")),
                },
                Mutation::SetStyle {
                    handle: handle(3),
                    name: bounded_text("focusable"),
                    value: PropertyValue::Bool(true),
                },
                Mutation::Append { parent: handle(2), child: handle(3) },
                Mutation::Append { parent: handle(2), child: handle(4) },
            ],
            1,
        );
        let context = CommitContext::default();
        let before = authority_snapshot(&engine, 1, &context, Some(handle(3))).expect("snapshot");

        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::SetText { handle: handle(3), text: bounded_text("a longer text") },
                Mutation::SetText { handle: handle(4), text: bounded_text("c") },
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ],
        )
        .expect("batch");
        assert_eq!(patchable_batch(&batch), Some(PatchableBatch::Text));
        engine.apply_batch(&batch).expect("batch applies");

        let patched = before
            .patched(&engine, 2, &context, Some(handle(3)))
            .expect("patch")
            .expect("patchable");
        let rebuilt = authority_snapshot(&engine, 2, &context, Some(handle(3))).expect("rebuilt");
        assert_eq!(format!("{:?}", patched.to_native()), format!("{:?}", rebuilt.to_native()));
        assert_eq!(patched.text_bytes(), rebuilt.text_bytes());
        assert_eq!(patched.text_bytes(), patched.recount_text_bytes());
        assert_ne!(patched.text_bytes(), before.text_bytes());
    }

    #[test]
    fn batches_that_change_observables_are_not_patchable() {
        let kind = |other: Mutation| {
            let batch = MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::SetText { handle: handle(3), text: bounded_text("x") },
                    other,
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("batch");
            patchable_batch(&batch)
        };
        let property = |name: &str| Mutation::SetProperty {
            handle: handle(3),
            name: bounded_text(name),
            value: PropertyValue::Integer(1),
        };
        assert_eq!(kind(property("offsetRow")), Some(PatchableBatch::Layout));
        assert_eq!(
            kind(Mutation::RetirePrograms { program_ids: vec![1] }),
            Some(PatchableBatch::Layout)
        );
        // Any other property may be a role, a name, a route or the cell fallback mark.
        assert_eq!(kind(property("semanticRole")), None);
        assert_eq!(
            kind(Mutation::RemoveProperty { handle: handle(3), name: bounded_text("offsetRow") }),
            None
        );
        assert_eq!(
            kind(Mutation::SetStyleClasses { handle: handle(3), source: bounded_text("p-1") }),
            None
        );
        assert_eq!(
            kind(Mutation::SetStyle {
                handle: handle(3),
                name: bounded_text("focusable"),
                value: PropertyValue::Bool(true),
            }),
            None
        );
    }
}
