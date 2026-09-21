//! Semantic authority and input observables for native sessions.

use std::collections::BTreeSet;
use std::sync::{Arc, Mutex};

use sytui_engine::{Engine, NodeKind};
use sytui_frontend::DispatchOutcome;
use sytui_protocol::{
    BoundedText, EventSequence, HostHandle, semantic_property_bool,
    semantic_property_optional_bool, semantic_property_text, semantic_role,
};

use crate::{
    BindingError, BindingResult, NativeAuthoritySnapshot, NativeEventObservation,
    NativeFocusSnapshot, NativeInputObservation, NativeSceneNodeSnapshot, NativeSceneSnapshot,
    NativeSemanticNodeSnapshot, NativeSemanticSnapshot, NativeSemanticStateSnapshot,
    NativeSemanticTextProjection, NativeSemanticTextRange, NativeStyleSnapshot,
};

use super::input::{key_name, modifier_names};
use super::types::{CommitContext, PendingInput, SessionState};
use super::worker::{EmittedCommand, NativeInputDispatch, NativeInputDispatcher};

pub(super) fn focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    engine.node(handle).ok().is_some_and(|node| {
        property_bool(node.styles(), "focusable") && !property_bool(node.styles(), "disabled")
    })
}

pub(super) fn semantic_focusable_node(engine: &Engine, handle: HostHandle) -> bool {
    focusable_node(engine, handle)
        && engine.node(handle).ok().is_some_and(|node| semantic_role(node.properties()).is_some())
}

pub(super) fn set_focus_observables(
    snapshot: &mut NativeAuthoritySnapshot,
    focused_node: Option<HostHandle>,
) {
    let focused_node_id = focused_node.map(|handle| handle.node().get().to_string());
    snapshot.focus.focused_node_id.clone_from(&focused_node_id);
    snapshot.semantic_snapshot.focused_node_id = focused_node_id;
}

pub(super) fn authority_snapshot(
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<NativeAuthoritySnapshot> {
    let mut handles = Vec::new();
    for root in engine.roots() {
        collect_scene_handles(engine, root, &mut handles)?;
    }
    let root_id = engine.roots().first().map(|root| root.node().get().to_string());
    let mut nodes = Vec::with_capacity(handles.len());
    let mut classes = Vec::new();
    let mut focus_order = Vec::new();
    let mut semantic_handles = BTreeSet::new();
    for handle in &handles {
        let node = engine.node(*handle).map_err(|error| {
            BindingError::internal(format!("native scene snapshot failed: {error}"))
        })?;
        let kind = match node.kind() {
            NodeKind::Root | NodeKind::View => "view",
            NodeKind::Text => "text",
        };
        if !node.class_source().is_empty() {
            classes.extend(node.class_source().split_whitespace().map(String::from));
        }
        if property_bool(node.styles(), "focusable") && !property_bool(node.styles(), "disabled") {
            focus_order.push(handle.node().get().to_string());
        }
        if semantic_role(node.properties()).is_some() {
            semantic_handles.insert(handle.node().get());
        }
        nodes.push(NativeSceneNodeSnapshot {
            id: handle.node().get().to_string(),
            kind: String::from(kind),
            children: node.children().iter().map(|child| child.node().get().to_string()).collect(),
            text: node.text().map(String::from),
        });
    }
    let mut semantic_nodes = Vec::new();
    for handle in &handles {
        let node = engine.node(*handle).map_err(|error| {
            BindingError::internal(format!("native semantic node failed: {error}"))
        })?;
        if let Some(snapshot) = semantic_node_snapshot(engine, &node, &semantic_handles)? {
            semantic_nodes.push(snapshot);
        }
    }
    let textual_projection = semantic_nodes
        .iter()
        .enumerate()
        .map(|(order, node)| NativeSemanticTextProjection {
            node_id: node.id.clone(),
            order: u32::try_from(order).unwrap_or(u32::MAX),
            text: if node.redacted {
                String::new()
            } else {
                node.value.clone().or_else(|| Some(node.name.clone())).unwrap_or_default()
            },
        })
        .collect();
    if let Some(focused_node) = focused_node {
        if !semantic_nodes.iter().any(|node| node.id == focused_node.node().get().to_string()) {
            return Err(BindingError::invalid_input(
                "focused node is missing from the semantic snapshot",
            ));
        }
    }
    Ok(NativeAuthoritySnapshot {
        scene: NativeSceneSnapshot { root_id, nodes },
        style: NativeStyleSnapshot { classes },
        focus: NativeFocusSnapshot {
            focused_node_id: focused_node.map(|handle| handle.node().get().to_string()),
            order: focus_order,
            scope: String::from("root"),
        },
        semantic_snapshot: NativeSemanticSnapshot {
            spec_contract_id: String::from("accessibility"),
            spec_revision: String::from("0.4"),
            session_generation: context.session_generation.to_string(),
            revision: transaction.to_string(),
            focused_node_id: focused_node.map(|handle| handle.node().get().to_string()),
            nodes: semantic_nodes,
            textual_projection,
            live_updates: Vec::new(),
            full_resync: true,
        },
        input: None,
        events: Vec::new(),
    })
}

pub(super) fn collect_scene_handles(
    engine: &Engine,
    handle: HostHandle,
    output: &mut Vec<HostHandle>,
) -> BindingResult<()> {
    output.push(handle);
    let node = engine.node(handle).map_err(|error| {
        BindingError::internal(format!("native scene traversal failed: {error}"))
    })?;
    for child in node.children() {
        collect_scene_handles(engine, *child, output)?;
    }
    Ok(())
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

pub(super) fn semantic_node_snapshot(
    engine: &Engine,
    node: &sytui_engine::NodeSnapshot,
    semantic_handles: &BTreeSet<u64>,
) -> BindingResult<Option<NativeSemanticNodeSnapshot>> {
    let Some(role) = semantic_role(node.properties()) else {
        return Ok(None);
    };
    let id = node.handle().node().get();
    let mut parent = node.parent();
    let parent_id = loop {
        let Some(candidate) = parent else { break None };
        if semantic_handles.contains(&candidate.node().get()) {
            break Some(candidate.node().get().to_string());
        }
        parent = engine
            .node(candidate)
            .map_err(|error| {
                BindingError::internal(format!("native semantic parent failed: {error}"))
            })?
            .parent();
    };
    let text = node.text().unwrap_or_default();
    let redacted = semantic_property_bool(node.properties(), "semanticSensitive");
    let explicit_name = semantic_property_text(node.properties(), &["semanticName", "label"]);
    let name = if redacted {
        explicit_name.unwrap_or_else(|| role.as_str().to_owned())
    } else {
        explicit_name
            .or_else(|| (!text.is_empty()).then(|| text.to_owned()))
            .unwrap_or_else(|| role.as_str().to_owned())
    };
    let value = if redacted {
        None
    } else {
        semantic_property_text(node.properties(), &["semanticValue", "value"])
    };
    let text_range = if redacted {
        None
    } else {
        Some(NativeSemanticTextRange {
            start: 0,
            end: u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX),
        })
    };
    Ok(Some(NativeSemanticNodeSnapshot {
        actions: Vec::new(),
        bounds: None,
        description: if redacted {
            None
        } else {
            semantic_property_text(node.properties(), &["semanticDescription", "description"])
        },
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
    }))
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
