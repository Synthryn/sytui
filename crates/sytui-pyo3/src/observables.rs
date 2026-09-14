//! Rust-owned snapshots exposed by the Python session boundary.

use std::collections::BTreeSet;

use pyo3::prelude::*;
use pyo3::types::{PyDict, PyDictMethods, PyList, PyListMethods};
use sytui_engine::{Engine, NodeKind, NodeSnapshot};
use sytui_protocol::{CommandOutcome, Modifiers, PropertyValue, SemanticEvent, SemanticRole};

const SESSION_GENERATION: &str = "1";
const ACCESSIBILITY_REVISION: &str = "0.4";

#[derive(Clone, Debug, Default)]
pub(crate) struct AuthoritySnapshot {
    pub(crate) scene: SceneSnapshot,
    pub(crate) style: StyleSnapshot,
    pub(crate) focus: FocusSnapshot,
    semantic_snapshot: SemanticSnapshot,
    pub(crate) input: Option<InputSnapshot>,
    pub(crate) events: Vec<EventSnapshot>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct SceneSnapshot {
    root_id: Option<String>,
    nodes: Vec<SceneNodeSnapshot>,
}

#[derive(Clone, Debug)]
struct SceneNodeSnapshot {
    id: String,
    kind: &'static str,
    children: Vec<String>,
    text: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct StyleSnapshot {
    classes: Vec<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct FocusSnapshot {
    focused_node_id: Option<String>,
    order: Vec<String>,
    scope: &'static str,
}

#[derive(Clone, Debug, Default)]
struct SemanticSnapshot {
    revision: u64,
    focused_node_id: Option<String>,
    nodes: Vec<SemanticNodeSnapshot>,
}

#[derive(Clone, Debug)]
struct SemanticNodeSnapshot {
    id: String,
    name: String,
    description: Option<String>,
    parent_id: Option<String>,
    redacted: bool,
    role: String,
    value: Option<String>,
    text_end: Option<u32>,
    checked: Option<bool>,
    disabled: bool,
    expanded: Option<bool>,
    selected: bool,
}

#[derive(Clone, Debug)]
pub(crate) struct InputSnapshot {
    command_id: String,
    key: String,
    modifiers: Vec<String>,
    outcome: &'static str,
    route: String,
}

#[derive(Clone, Debug)]
pub(crate) enum EventSnapshot {
    Keyboard {
        key: String,
        modifiers: Vec<String>,
        sequence: u64,
        target_id: Option<u64>,
    },
    Action {
        action_id: String,
        command_id: String,
        input_route: String,
        outcome: &'static str,
        sequence: u64,
        target_id: Option<u64>,
    },
}

pub(crate) fn from_engine(
    engine: &Engine,
    revision: u64,
    events: &[SemanticEvent],
    focus_seen: bool,
    focused_target: Option<(u64, u64, u64)>,
) -> AuthoritySnapshot {
    let handles = scene_handles(engine);
    let root_id = handles.first().map(|handle| handle.node().get().to_string());
    let mut nodes = Vec::with_capacity(handles.len());
    let mut classes = Vec::new();
    let mut focus_order = Vec::new();
    let mut semantic_handles = BTreeSet::new();

    for handle in &handles {
        let Ok(node) = engine.node(*handle) else { continue };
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
        if semantic_role(&node).is_some() {
            semantic_handles.insert(handle.node().get());
        }
        nodes.push(SceneNodeSnapshot {
            id: handle.node().get().to_string(),
            kind,
            children: node.children().iter().map(|child| child.node().get().to_string()).collect(),
            text: node.text().map(String::from),
        });
    }

    let semantic_nodes = handles
        .iter()
        .filter_map(|handle| engine.node(*handle).ok())
        .filter_map(|node| semantic_node(engine, &node, &semantic_handles))
        .collect::<Vec<_>>();
    let input = input_snapshot(engine, events);
    let events = event_snapshots(engine, events);
    let focused_node_id = focused_node_id(&focus_order, &handles, focus_seen, focused_target);
    AuthoritySnapshot {
        scene: SceneSnapshot { root_id, nodes },
        style: StyleSnapshot { classes },
        focus: FocusSnapshot {
            focused_node_id: focused_node_id.clone(),
            order: focus_order,
            scope: "root",
        },
        semantic_snapshot: SemanticSnapshot { revision, focused_node_id, nodes: semantic_nodes },
        input,
        events,
    }
}

fn focused_node_id(
    focus_order: &[String],
    handles: &[sytui_protocol::HostHandle],
    focus_seen: bool,
    focused_target: Option<(u64, u64, u64)>,
) -> Option<String> {
    if !focus_seen {
        return None;
    }
    let (session, node, generation) = focused_target?;
    handles
        .iter()
        .find(|handle| {
            handle.session().get() == session
                && handle.node().get() == node
                && handle.generation().get() == generation
                && focus_order.iter().any(|id| id == &node.to_string())
        })
        .map(|handle| handle.node().get().to_string())
}

fn scene_handles(engine: &Engine) -> Vec<sytui_protocol::HostHandle> {
    fn visit(
        engine: &Engine,
        handle: sytui_protocol::HostHandle,
        output: &mut Vec<sytui_protocol::HostHandle>,
    ) {
        output.push(handle);
        let Ok(node) = engine.node(handle) else { return };
        for child in node.children() {
            visit(engine, *child, output);
        }
    }
    let mut handles = Vec::new();
    for root in engine.roots() {
        visit(engine, root, &mut handles);
    }
    handles
}

fn property_text(
    properties: &std::collections::BTreeMap<String, PropertyValue>,
    names: &[&str],
) -> Option<String> {
    names.iter().find_map(|name| match properties.get(*name) {
        Some(PropertyValue::Text(value)) => Some(value.as_str().to_owned()),
        _ => None,
    })
}

fn property_bool(
    properties: &std::collections::BTreeMap<String, PropertyValue>,
    name: &str,
) -> bool {
    matches!(properties.get(name), Some(PropertyValue::Bool(true)))
}

fn property_optional_bool(
    properties: &std::collections::BTreeMap<String, PropertyValue>,
    name: &str,
) -> Option<bool> {
    match properties.get(name) {
        Some(PropertyValue::Bool(value)) => Some(*value),
        _ => None,
    }
}

fn semantic_role(node: &NodeSnapshot) -> Option<SemanticRole> {
    property_text(node.properties(), &["semanticRole", "role"])
        .as_deref()
        .and_then(SemanticRole::parse)
}

fn semantic_node(
    engine: &Engine,
    node: &NodeSnapshot,
    semantic_handles: &BTreeSet<u64>,
) -> Option<SemanticNodeSnapshot> {
    let role = semantic_role(node)?;
    let id = node.handle().node().get();
    let mut parent = node.parent();
    let parent_id = loop {
        let Some(candidate) = parent else { break None };
        if semantic_handles.contains(&candidate.node().get()) {
            break Some(candidate.node().get().to_string());
        }
        parent = engine.node(candidate).ok()?.parent();
    };
    let text = node.text().unwrap_or_default();
    let redacted = property_bool(node.properties(), "semanticSensitive");
    let explicit_name = property_text(node.properties(), &["semanticName", "label"]);
    let name = if redacted {
        explicit_name.unwrap_or_else(|| role.as_str().to_owned())
    } else {
        explicit_name
            .or_else(|| (!text.is_empty()).then(|| text.to_owned()))
            .unwrap_or_else(|| role.as_str().to_owned())
    };
    let value =
        if redacted { None } else { property_text(node.properties(), &["semanticValue", "value"]) };
    let text_end = if redacted {
        None
    } else {
        Some(u32::try_from(text.encode_utf16().count()).unwrap_or(u32::MAX))
    };
    Some(SemanticNodeSnapshot {
        id: id.to_string(),
        name,
        description: if redacted {
            None
        } else {
            property_text(node.properties(), &["semanticDescription", "description"])
        },
        parent_id,
        redacted,
        role: role.as_str().to_owned(),
        value,
        text_end,
        checked: property_optional_bool(node.properties(), "semanticChecked"),
        disabled: property_bool(node.properties(), "semanticDisabled"),
        expanded: property_optional_bool(node.properties(), "semanticExpanded"),
        selected: property_bool(node.properties(), "semanticSelected"),
    })
}

fn modifier_names(modifiers: Modifiers) -> Vec<String> {
    [
        (Modifiers::SHIFT, "shift"),
        (Modifiers::ALT, "alt"),
        (Modifiers::CONTROL, "ctrl"),
        (Modifiers::META, "meta"),
        (Modifiers::SUPER, "super"),
        (Modifiers::HYPER, "hyper"),
    ]
    .into_iter()
    .filter(|(bit, _)| modifiers.contains(*bit))
    .map(|(_, name)| String::from(name))
    .collect()
}

fn target_id(target: Option<sytui_protocol::HostHandle>) -> Option<u64> {
    target.map(|target| target.node().get())
}

fn input_route(engine: &Engine, target: Option<sytui_protocol::HostHandle>) -> String {
    target
        .and_then(|target| engine.node(target).ok())
        .and_then(|node| property_text(node.properties(), &["inputRoute"]))
        .unwrap_or_else(|| String::from("keyboard"))
}

fn command_outcome(outcome: CommandOutcome) -> &'static str {
    match outcome {
        CommandOutcome::Accepted => "completed",
        CommandOutcome::Rejected => "rejected",
        CommandOutcome::Cancelled => "cancelled",
    }
}

fn input_snapshot(engine: &Engine, events: &[SemanticEvent]) -> Option<InputSnapshot> {
    let key = events.iter().find_map(|event| match event {
        SemanticEvent::Key { key, modifiers, .. } => Some((key.as_str().to_owned(), *modifiers)),
        _ => None,
    })?;
    let command = events.iter().find_map(|event| match event {
        SemanticEvent::Command { command, outcome, target, .. } => {
            Some((command.as_str().to_owned(), command_outcome(*outcome), *target))
        }
        _ => None,
    });
    let (command_id, outcome, target) = command.unwrap_or_else(|| {
        (
            String::new(),
            "rejected",
            events.iter().find_map(|event| match event {
                SemanticEvent::Key { target, .. } => *target,
                _ => None,
            }),
        )
    });
    Some(InputSnapshot {
        command_id,
        key: key.0,
        modifiers: modifier_names(key.1),
        outcome,
        route: input_route(engine, target),
    })
}

fn event_snapshots(engine: &Engine, events: &[SemanticEvent]) -> Vec<EventSnapshot> {
    events
        .iter()
        .filter_map(|event| match event {
            SemanticEvent::Key { sequence, target, key, modifiers, .. } => {
                Some(EventSnapshot::Keyboard {
                    key: key.as_str().to_owned(),
                    modifiers: modifier_names(*modifiers),
                    sequence: sequence.get(),
                    target_id: target_id(*target),
                })
            }
            SemanticEvent::Command { sequence, target, token, command, outcome } => {
                let action_id = target
                    .and_then(|target| engine.node(target).ok())
                    .and_then(|node| property_text(node.properties(), &["actionId"]))
                    .unwrap_or_else(|| token.get().to_string());
                Some(EventSnapshot::Action {
                    action_id,
                    command_id: command.as_str().to_owned(),
                    input_route: input_route(engine, *target),
                    outcome: command_outcome(*outcome),
                    sequence: sequence.get(),
                    target_id: target_id(*target),
                })
            }
            _ => None,
        })
        .collect()
}

impl AuthoritySnapshot {
    pub(crate) fn to_py<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let snapshot = PyDict::new(py);
        snapshot.set_item("scene", scene_to_py(py, &self.scene)?)?;
        snapshot.set_item("style", style_to_py(py, &self.style)?)?;
        snapshot.set_item("focus", focus_to_py(py, &self.focus)?)?;
        snapshot.set_item("semanticSnapshot", semantic_to_py(py, &self.semantic_snapshot)?)?;
        match &self.input {
            Some(input) => snapshot.set_item("input", input_to_py(py, input)?)?,
            None => snapshot.set_item("input", py.None())?,
        }
        snapshot.set_item("events", events_to_py(py, &self.events)?)?;
        Ok(snapshot)
    }
}

fn scene_to_py<'py>(py: Python<'py>, scene: &SceneSnapshot) -> PyResult<Bound<'py, PyDict>> {
    let value = PyDict::new(py);
    match &scene.root_id {
        Some(root_id) => value.set_item("rootId", root_id)?,
        None => value.set_item("rootId", py.None())?,
    }
    let nodes = PyList::empty(py);
    for node in &scene.nodes {
        let item = PyDict::new(py);
        item.set_item("id", &node.id)?;
        item.set_item("kind", node.kind)?;
        item.set_item("children", &node.children)?;
        if let Some(text) = &node.text {
            item.set_item("text", text)?;
        }
        nodes.append(item)?;
    }
    value.set_item("nodes", nodes)?;
    Ok(value)
}

fn style_to_py<'py>(py: Python<'py>, style: &StyleSnapshot) -> PyResult<Bound<'py, PyDict>> {
    let value = PyDict::new(py);
    value.set_item("classes", &style.classes)?;
    Ok(value)
}

fn focus_to_py<'py>(py: Python<'py>, focus: &FocusSnapshot) -> PyResult<Bound<'py, PyDict>> {
    let value = PyDict::new(py);
    match &focus.focused_node_id {
        Some(id) => value.set_item("focusedNodeId", id)?,
        None => value.set_item("focusedNodeId", py.None())?,
    }
    value.set_item("order", &focus.order)?;
    value.set_item("scope", focus.scope)?;
    Ok(value)
}

fn semantic_to_py<'py>(
    py: Python<'py>,
    semantic: &SemanticSnapshot,
) -> PyResult<Bound<'py, PyDict>> {
    let value = PyDict::new(py);
    match &semantic.focused_node_id {
        Some(id) => value.set_item("focusedNodeId", id)?,
        None => value.set_item("focusedNodeId", py.None())?,
    }
    value.set_item("fullResync", true)?;
    value.set_item("liveUpdates", PyList::empty(py))?;
    let nodes = PyList::empty(py);
    for node in &semantic.nodes {
        let item = PyDict::new(py);
        item.set_item("actions", PyList::empty(py))?;
        item.set_item("bounds", py.None())?;
        match &node.description {
            Some(description) => item.set_item("description", description)?,
            None => item.set_item("description", py.None())?,
        }
        item.set_item("id", &node.id)?;
        item.set_item("name", &node.name)?;
        match &node.parent_id {
            Some(parent_id) => item.set_item("parentId", parent_id)?,
            None => item.set_item("parentId", py.None())?,
        }
        item.set_item("redacted", node.redacted)?;
        item.set_item("relationships", PyList::empty(py))?;
        item.set_item("role", &node.role)?;
        let state = PyDict::new(py);
        match node.checked {
            Some(checked) => state.set_item("checked", checked)?,
            None => state.set_item("checked", py.None())?,
        }
        state.set_item("disabled", node.disabled)?;
        match node.expanded {
            Some(expanded) => state.set_item("expanded", expanded)?,
            None => state.set_item("expanded", py.None())?,
        }
        state.set_item("selected", node.selected)?;
        item.set_item("state", state)?;
        match node.text_end {
            Some(end) => {
                let range = PyDict::new(py);
                range.set_item("end", end)?;
                range.set_item("start", 0_u32)?;
                item.set_item("textRange", range)?;
            }
            None => item.set_item("textRange", py.None())?,
        }
        match &node.value {
            Some(value) => item.set_item("value", value)?,
            None => item.set_item("value", py.None())?,
        }
        nodes.append(item)?;
    }
    value.set_item("nodes", nodes)?;
    value.set_item("revision", semantic.revision.to_string())?;
    value.set_item("sessionGeneration", SESSION_GENERATION)?;
    let spec = PyDict::new(py);
    spec.set_item("contractId", "accessibility")?;
    spec.set_item("revision", ACCESSIBILITY_REVISION)?;
    value.set_item("spec", spec)?;
    let projection = PyList::empty(py);
    for (order, node) in semantic.nodes.iter().enumerate() {
        let item = PyDict::new(py);
        item.set_item("nodeId", &node.id)?;
        item.set_item("order", u32::try_from(order).unwrap_or(u32::MAX))?;
        item.set_item(
            "text",
            if node.redacted {
                String::new()
            } else {
                node.value.clone().unwrap_or_else(|| node.name.clone())
            },
        )?;
        projection.append(item)?;
    }
    value.set_item("textualProjection", projection)?;
    Ok(value)
}

fn input_to_py<'py>(py: Python<'py>, input: &InputSnapshot) -> PyResult<Bound<'py, PyDict>> {
    let value = PyDict::new(py);
    value.set_item("commandId", &input.command_id)?;
    value.set_item("key", &input.key)?;
    value.set_item("modifiers", &input.modifiers)?;
    value.set_item("outcome", input.outcome)?;
    value.set_item("route", &input.route)?;
    Ok(value)
}

fn target_id_to_py<'py>(py: Python<'py>, value: Option<u64>) -> PyResult<Bound<'py, PyAny>> {
    Ok(match value {
        Some(value) => value.to_string().into_pyobject(py)?.into_any(),
        None => String::from("0").into_pyobject(py)?.into_any(),
    })
}

fn events_to_py<'py>(py: Python<'py>, events: &[EventSnapshot]) -> PyResult<Bound<'py, PyList>> {
    let values = PyList::empty(py);
    for event in events {
        let value = PyDict::new(py);
        match event {
            EventSnapshot::Keyboard { key, modifiers, sequence, target_id } => {
                value.set_item("kind", "keyboard")?;
                value.set_item("key", key)?;
                value.set_item("modifiers", modifiers)?;
                value.set_item("sequence", sequence.to_string())?;
                value.set_item("targetId", target_id_to_py(py, *target_id)?)?;
            }
            EventSnapshot::Action {
                action_id,
                command_id,
                input_route,
                outcome,
                sequence,
                target_id,
            } => {
                value.set_item("actionId", action_id)?;
                value.set_item("commandId", command_id)?;
                value.set_item("inputRoute", input_route)?;
                value.set_item("kind", "action")?;
                value.set_item("outcome", outcome)?;
                value.set_item("sequence", sequence.to_string())?;
                value.set_item("targetId", target_id_to_py(py, *target_id)?)?;
            }
        }
        values.append(value)?;
    }
    Ok(values)
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_protocol::{
        BoundedText, HostHandle, KeyPhase, Mutation, MutationBatch, NodeGeneration, NodeId,
        TransactionId,
    };

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
    }

    #[test]
    fn semantic_snapshot_uses_rust_utf16_ranges_and_normalized_modifiers() {
        let root = HostHandle::new(
            sytui_protocol::SessionId::new(1).expect("session"),
            NodeId::new(1).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        let child = HostHandle::new(
            sytui_protocol::SessionId::new(1).expect("session"),
            NodeId::new(2).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        );
        let mut engine = Engine::new();
        let batch = MutationBatch::new(
            sytui_protocol::CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: child, parent: root, text: text("😀") },
                Mutation::SetProperty {
                    handle: child,
                    name: text("semanticRole"),
                    value: PropertyValue::Text(text("button")),
                },
                Mutation::SetProperty {
                    handle: child,
                    name: text("semanticValue"),
                    value: PropertyValue::Text(text("😀")),
                },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch");
        engine.apply_batch(&batch).expect("apply");
        let snapshot = from_engine(
            &engine,
            1,
            &[SemanticEvent::Key {
                sequence: sytui_protocol::EventSequence::new(1).expect("sequence"),
                target: Some(child),
                token: None,
                key: text("Enter"),
                text: None,
                modifiers: Modifiers::new(Modifiers::CONTROL).expect("modifiers"),
                phase: KeyPhase::Press,
            }],
            false,
            None,
        );
        assert_eq!(snapshot.semantic_snapshot.nodes[0].text_end, Some(2));
        assert!(snapshot.focus.focused_node_id.is_none());
        assert!(snapshot.semantic_snapshot.focused_node_id.is_none());
        assert_eq!(snapshot.events[0].modifiers(), &[String::from("ctrl")]);
    }
}

impl EventSnapshot {
    #[cfg(test)]
    fn modifiers(&self) -> &[String] {
        match self {
            Self::Keyboard { modifiers, .. } => modifiers,
            Self::Action { .. } => &[],
        }
    }
}
