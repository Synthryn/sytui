//! The pointer shape for what lies under the pointer.

use sytui_engine::Engine;
use sytui_protocol::{HostHandle, PropertyValue, SemanticEvent as ProtocolSemanticEvent};

use super::input::{OFF_SCREEN_ROW, hit_shown_at};
use super::runtime::WorkerRuntime;
use crate::session::types::PendingInput;

/// Where the pointer was last reported: its column and row, and the 256ths into that cell, zero
/// where the terminal does not tell.
pub(crate) type PointerPosition = (i64, i64, (u8, u8));

/// Takes the position of a pointer event and shows the shape of what lies there.
pub(super) fn follow_pointer(runtime: &mut WorkerRuntime, pending: &PendingInput) {
    if let Some(ProtocolSemanticEvent::Pointer { column, row, .. }) = &pending.protocol_event {
        let row = if pending.off_view { OFF_SCREEN_ROW.into() } else { i64::from(*row) };
        runtime.pointer = Some((i64::from(*column), row, pending.cell_offset()));
        refresh_pointer_shape(runtime);
    }
}

/// Sends the shape of what now lies under the last pointer position; the terminal is written
/// only when the shape changes.
pub(super) fn refresh_pointer_shape(runtime: &mut WorkerRuntime) {
    let Some(pointer) = runtime.pointer else { return };
    if runtime.terminal_released {
        return;
    }
    let Some(cursor) = shape_at(&runtime.engine, pointer) else { return };
    runtime.terminal.set_pointer_shape(cursor);
}

/// The CSS `cursor` keyword of what lies at `pointer`; `None` for a position no hit test takes.
pub(crate) fn shape_at(engine: &Engine, (column, row, offset): PointerPosition) -> Option<&str> {
    let hit = hit_shown_at(engine, 0, (column, row), offset).ok()?;
    Some(hit.map_or("auto", |hit| cursor_at(engine, hit.target())))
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
