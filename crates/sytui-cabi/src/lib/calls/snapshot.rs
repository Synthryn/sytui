use std::{collections::BTreeSet, ptr};

use sytui_engine::{Engine, NodeKind, NodeSnapshot, Runtime, SessionHandle};
use sytui_frontend::{CommandOutcome, HostHandle, KeyPhase, Modifiers, SemanticEvent};
use sytui_protocol::{
    BoundedText, NodeGeneration, NodeId, semantic_property_bool, semantic_property_optional_bool,
    semantic_property_text, semantic_role,
};

use crate::types::{
    AuthoritySnapshot, EventSnapshot, FocusSnapshot, InputSnapshot, SceneNodeSnapshot,
    SceneSnapshot, SemanticNodeSnapshot, SemanticSnapshot, SemanticSpec, SemanticStateSnapshot,
    SemanticTextProjection, SemanticTextRange, StyleSnapshot,
};
use crate::validation::collect_scene_handles;
use crate::{
    DispatcherState, Failure, ObservationState, SYTUI_MAX_SNAPSHOT_BYTES,
    SYTUI_STATUS_INTERNAL_ERROR, SYTUI_STATUS_INVALID_ARGUMENT, SYTUI_STATUS_INVALID_BUFFER,
    SYTUI_STATUS_RUNTIME_ERROR, SytuiSnapshot, map_runtime_error, validate_focus_target,
};

fn semantic_node_snapshot(
    engine: &Engine,
    node: &NodeSnapshot,
    semantic_handles: &BTreeSet<u64>,
) -> Result<Option<SemanticNodeSnapshot>, Failure> {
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
        parent =
            engine.node(candidate).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?.parent();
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
        Some(SemanticTextRange {
            start: 0,
            end: u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX),
        })
    };
    Ok(Some(SemanticNodeSnapshot {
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
        state: SemanticStateSnapshot {
            checked: semantic_property_optional_bool(node.properties(), "semanticChecked"),
            disabled: semantic_property_bool(node.properties(), "semanticDisabled"),
            expanded: semantic_property_optional_bool(node.properties(), "semanticExpanded"),
            selected: semantic_property_bool(node.properties(), "semanticSelected"),
        },
        text_range,
        value,
    }))
}

pub(crate) fn authority_snapshot(
    runtime: &Runtime,
    handle: SessionHandle,
    focused: Option<HostHandle>,
    observations: &ObservationState,
) -> Result<AuthoritySnapshot, Failure> {
    let engine = runtime.engine(handle).map_err(|error| map_runtime_error(&error))?;
    let transaction = runtime
        .last_transaction(handle)
        .map_err(|error| map_runtime_error(&error))?
        .map_or(0, sytui_protocol::TransactionId::get);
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
        let node = engine.node(*handle).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        let kind = match node.kind() {
            NodeKind::Root | NodeKind::View => "view",
            NodeKind::Text => "text",
        };
        if !node.class_source().is_empty() {
            classes.extend(node.class_source().split_whitespace().map(String::from));
        }
        if semantic_property_bool(node.styles(), "focusable")
            && !semantic_property_bool(node.styles(), "disabled")
        {
            focus_order.push(handle.node().get().to_string());
        }
        if semantic_role(node.properties()).is_some() {
            semantic_handles.insert(handle.node().get());
        }
        nodes.push(SceneNodeSnapshot {
            id: handle.node().get().to_string(),
            kind: String::from(kind),
            children: node.children().iter().map(|child| child.node().get().to_string()).collect(),
            text: node.text().map(String::from),
        });
    }
    let mut semantic_nodes = Vec::new();
    for handle in &handles {
        let node = engine.node(*handle).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
        if let Some(snapshot) = semantic_node_snapshot(engine, &node, &semantic_handles)? {
            semantic_nodes.push(snapshot);
        }
    }
    let textual_projection = semantic_nodes
        .iter()
        .enumerate()
        .map(|(order, node)| SemanticTextProjection {
            node_id: node.id.clone(),
            order: u32::try_from(order).unwrap_or(u32::MAX),
            text: if node.redacted {
                String::new()
            } else {
                node.value.clone().or_else(|| Some(node.name.clone())).unwrap_or_default()
            },
        })
        .collect();
    if let Some(target) = focused {
        validate_focus_target(engine, target)?;
        if !semantic_nodes.iter().any(|node| node.id == target.node().get().to_string()) {
            return Err(Failure::new(SYTUI_STATUS_INVALID_ARGUMENT));
        }
    }
    let focused_node_id = focused.map(|target| target.node().get().to_string());
    Ok(AuthoritySnapshot {
        scene: SceneSnapshot { root_id, nodes },
        style: StyleSnapshot { classes },
        focus: FocusSnapshot {
            focused_node_id: focused_node_id.clone(),
            order: focus_order,
            scope: String::from("root"),
        },
        semantic_snapshot: SemanticSnapshot {
            spec: SemanticSpec {
                contract_id: String::from("accessibility"),
                revision: String::from("0.4"),
            },
            session_generation: handle.generation().to_string(),
            revision: transaction.to_string(),
            focused_node_id,
            nodes: semantic_nodes,
            textual_projection,
            live_updates: Vec::new(),
            full_resync: true,
        },
        input: observations.input.clone(),
        events: observations.events.clone(),
    })
}

fn modifier_names(bits: u16) -> Vec<String> {
    [
        (Modifiers::SHIFT, "shift"),
        (Modifiers::ALT, "alt"),
        (Modifiers::CONTROL, "ctrl"),
        (Modifiers::META, "meta"),
        (Modifiers::SUPER, "super"),
        (Modifiers::HYPER, "hyper"),
    ]
    .into_iter()
    .filter(|(bit, _)| bits & bit != 0)
    .map(|(_, name)| String::from(name))
    .collect()
}

pub(crate) fn dispatch_focus(
    runtime: &Runtime,
    handle: SessionHandle,
    node: u64,
    generation: u64,
    focused: bool,
    dispatcher: &mut DispatcherState,
    current: &mut Option<HostHandle>,
) -> Result<(), Failure> {
    let engine = runtime.engine(handle).map_err(|error| map_runtime_error(&error))?;
    let target = if focused || node != 0 || generation != 0 {
        let node = NodeId::new(node).map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
        let generation = NodeGeneration::new(generation)
            .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
        let target = HostHandle::new(handle.session_id(), node, generation);
        validate_focus_target(engine, target)?;
        Some(target)
    } else {
        *current
    };
    let Some(target) = target else {
        *current = None;
        return Ok(());
    };
    let transient_registration = if let Some(token) = engine
        .node(target)
        .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?
        .callback_token()
    {
        dispatcher.register_target(target, token)?;
        None
    } else {
        Some(dispatcher.transient_focus_registration(target)?)
    };
    let event = SemanticEvent::Focus {
        sequence: dispatcher.next_sequence()?,
        target: Some(target),
        focused,
    };
    let receipt = dispatcher
        .dispatcher
        .dispatch_event(event)
        .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
    if !receipt.is_dispatched() {
        return Err(Failure::new(SYTUI_STATUS_RUNTIME_ERROR));
    }
    drop(transient_registration);
    *current = focused.then_some(target);
    Ok(())
}

pub(crate) fn dispatch_key(
    runtime: &Runtime,
    handle: SessionHandle,
    focused: Option<HostHandle>,
    key: &str,
    modifier_bits: u16,
    dispatcher: &mut DispatcherState,
) -> Result<(InputSnapshot, Vec<EventSnapshot>), Failure> {
    let modifiers =
        Modifiers::new(modifier_bits).map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
    let engine = runtime.engine(handle).map_err(|error| map_runtime_error(&error))?;
    if let Some(target) = focused {
        validate_focus_target(engine, target)?;
    }
    let Some(target) = focused else {
        return Ok((
            InputSnapshot {
                command_id: String::new(),
                key: String::from(key),
                modifiers: modifier_names(modifier_bits),
                outcome: String::from("rejected"),
                route: String::from("keyboard"),
            },
            Vec::new(),
        ));
    };
    let node = engine.node(target).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    let command_id = semantic_property_text(node.properties(), &["commandId"]).unwrap_or_default();
    let action_id = semantic_property_text(node.properties(), &["actionId"]);
    let input_key = semantic_property_text(node.properties(), &["inputKey"]);
    let route = semantic_property_text(node.properties(), &["inputRoute"])
        .unwrap_or_else(|| String::from("keyboard"));
    let token = node.callback_token();
    let key_text = BoundedText::try_from_str(key, sytui_protocol::MAX_TEXT_BYTES)
        .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
    let mut events = Vec::new();
    let mut completed = false;
    if let Some(token) = token {
        dispatcher.register_target(target, token)?;
        let sequence = dispatcher.next_sequence()?;
        let key_event = SemanticEvent::Key {
            sequence,
            target: Some(target),
            token: Some(token),
            key: key_text,
            text: None,
            modifiers,
            phase: KeyPhase::Press,
        };
        let key_receipt = dispatcher
            .dispatcher
            .dispatch_event(key_event)
            .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
        if key_receipt.is_dispatched() {
            events.push(EventSnapshot {
                kind: String::from("keyboard"),
                key: Some(String::from(key)),
                modifiers: Some(modifier_names(modifier_bits)),
                sequence: key_receipt.sequence().get().to_string(),
                target_id: Some(target.node().get().to_string()),
                action_id: None,
                command_id: None,
                input_route: None,
                outcome: None,
            });
        }
        if input_key.as_deref() == Some(key) && !command_id.is_empty() {
            let command_text =
                BoundedText::try_from_str(command_id.as_str(), sytui_protocol::MAX_TEXT_BYTES)
                    .map_err(|_| Failure::new(SYTUI_STATUS_INVALID_ARGUMENT))?;
            let command_sequence = dispatcher.next_sequence()?;
            let command_receipt = dispatcher
                .dispatcher
                .dispatch_event(SemanticEvent::Command {
                    sequence: command_sequence,
                    target: Some(target),
                    token,
                    command: command_text,
                    outcome: CommandOutcome::Accepted,
                })
                .map_err(|_| Failure::new(SYTUI_STATUS_RUNTIME_ERROR))?;
            if command_receipt.is_dispatched() {
                completed = true;
                events.push(EventSnapshot {
                    kind: String::from("action"),
                    key: None,
                    modifiers: None,
                    sequence: command_receipt.sequence().get().to_string(),
                    target_id: Some(target.node().get().to_string()),
                    action_id: action_id.or_else(|| Some(token.get().to_string())),
                    command_id: Some(command_id.clone()),
                    input_route: Some(route.clone()),
                    outcome: Some(String::from("completed")),
                });
            }
        }
    }
    Ok((
        InputSnapshot {
            command_id,
            key: String::from(key),
            modifiers: modifier_names(modifier_bits),
            outcome: if completed { String::from("completed") } else { String::from("rejected") },
            route,
        },
        events,
    ))
}

pub(crate) fn snapshot_bytes(snapshot: &AuthoritySnapshot) -> Result<SytuiSnapshot, Failure> {
    let bytes =
        serde_json::to_vec(snapshot).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    let maximum = usize::try_from(SYTUI_MAX_SNAPSHOT_BYTES).unwrap_or(usize::MAX);
    if bytes.len() > maximum {
        return Err(Failure::with_values(
            SYTUI_STATUS_INVALID_BUFFER,
            SYTUI_MAX_SNAPSHOT_BYTES,
            bytes.len() as u64,
        ));
    }
    let mut bytes = bytes.into_boxed_slice();
    let len = u64::try_from(bytes.len()).map_err(|_| Failure::new(SYTUI_STATUS_INTERNAL_ERROR))?;
    let pointer = if bytes.is_empty() { ptr::null_mut() } else { bytes.as_mut_ptr() };
    std::mem::forget(bytes);
    Ok(SytuiSnapshot { bytes: pointer, len })
}
