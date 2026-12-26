//! The pointer shape for what lies under the pointer.

use sytui_engine::Engine;
use sytui_protocol::{HostHandle, PropertyValue, SemanticEvent as ProtocolSemanticEvent};

use super::runtime::WorkerRuntime;

/// Takes the position of a pointer event and shows the shape of what lies there.
pub(super) fn follow_pointer(runtime: &mut WorkerRuntime, event: Option<&ProtocolSemanticEvent>) {
    if let Some(ProtocolSemanticEvent::Pointer { column, row, .. }) = event {
        runtime.pointer = Some((i64::from(*column), i64::from(*row)));
        refresh_pointer_shape(runtime);
    }
}

/// Sends the shape of what now lies under the last pointer position; the terminal is written
/// only when the shape changes.
pub(super) fn refresh_pointer_shape(runtime: &mut WorkerRuntime) {
    let Some((column, row)) = runtime.pointer else { return };
    if runtime.terminal_released {
        return;
    }
    let Ok(hit) = runtime.engine.resolve_pointer_hit(0, column, row) else { return };
    let cursor = hit.map_or("auto", |hit| cursor_at(&runtime.engine, hit.target()));
    runtime.terminal.set_pointer_shape(cursor);
}

/// The CSS `cursor` keyword at `target`: the nearest node that declares one or is a control
/// with a default of its own.
fn cursor_at(engine: &Engine, target: HostHandle) -> &str {
    let mut current = Some(target);
    while let Some(Ok(node)) = current.map(|handle| engine.node_ref(handle)) {
        if let Some(PropertyValue::Text(cursor)) = node.styles().get("cursor") {
            return cursor.as_str();
        }
        let properties = node.properties();
        let flag = |name: &str| match properties.get(name) {
            Some(PropertyValue::Bool(value)) => *value,
            Some(PropertyValue::Text(value)) => matches!(value.as_str(), "" | "true"),
            _ => false,
        };
        if ["disabled", "isDisabled", "data-disabled", "aria-disabled", "semanticDisabled"]
            .into_iter()
            .any(flag)
        {
            return "not-allowed";
        }
        let role = ["semanticRole", "role"].iter().find_map(|name| match properties.get(*name) {
            Some(PropertyValue::Text(value)) => Some(value.as_str()),
            _ => None,
        });
        match role {
            Some("link" | "button") => return "pointer",
            Some("textbox" | "searchbox") => return "text",
            _ => current = node.parent(),
        }
    }
    "auto"
}
