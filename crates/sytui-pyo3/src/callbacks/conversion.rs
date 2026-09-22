use super::{CallbackEvent, EventTarget};
use pyo3::{
    exceptions::PyKeyError,
    prelude::*,
    types::{PyDict, PyDictMethods},
};
use sytui_protocol::{
    CommandOutcome, DiagnosticSeverity, EventSequence, HostHandle, KeyPhase, LifecycleOutcome,
    Modifiers, PointerButton, PointerPhase, SemanticEvent,
};

impl CallbackEvent {
    pub(super) fn base(kind: &str, sequence: EventSequence, target: Option<HostHandle>) -> Self {
        Self {
            kind: String::from(kind),
            sequence: sequence.get(),
            target: target.map(EventTarget::from).map(EventTarget::tuple),
            token: None,
            key: None,
            text: None,
            modifiers: Vec::new(),
            modifier_bits: 0,
            phase: None,
            pointer: None,
            button: None,
            column: None,
            row: None,
            columns: None,
            rows: None,
            delta_column: None,
            delta_row: None,
            focused: None,
            command: None,
            outcome: None,
            severity: None,
            code: None,
            detail: None,
            session: None,
        }
    }

    pub(super) fn from_semantic(event: SemanticEvent) -> Self {
        match event {
            SemanticEvent::Key { sequence, target, token, key, text, modifiers, phase } => {
                let mut view = Self::base("key", sequence, target);
                view.token = token.map(sytui_protocol::CallbackToken::get);
                view.key = Some(key.into_string());
                view.text = text.map(sytui_protocol::BoundedText::into_string);
                view.modifiers = modifier_names(modifiers);
                view.modifier_bits = modifiers.bits();
                view.phase = Some(key_phase(phase));
                view
            }
            SemanticEvent::Pointer {
                sequence,
                target,
                pointer,
                phase,
                button,
                column,
                row,
                delta_column,
                delta_row,
                modifiers,
            } => {
                let mut view = Self::base("pointer", sequence, target);
                view.pointer = Some(pointer.get());
                view.phase = Some(pointer_phase(phase));
                view.button = Some(pointer_button(button));
                view.column = Some(column);
                view.row = Some(row);
                view.delta_column = Some(delta_column);
                view.delta_row = Some(delta_row);
                view.modifiers = modifier_names(modifiers);
                view.modifier_bits = modifiers.bits();
                view
            }
            SemanticEvent::Resize { sequence, columns, rows } => {
                let mut view = Self::base("resize", sequence, None);
                view.columns = Some(columns);
                view.rows = Some(rows);
                view
            }
            SemanticEvent::Focus { sequence, target, focused } => {
                let mut view = Self::base("focus", sequence, target);
                view.focused = Some(focused);
                view
            }
            SemanticEvent::Command { sequence, target, token, command, outcome } => {
                let mut view = Self::base("command", sequence, target);
                view.token = Some(token.get());
                view.command = Some(command.into_string());
                view.outcome = Some(command_outcome(outcome));
                view
            }
            SemanticEvent::Diagnostic { sequence, target, severity, code, detail } => {
                let mut view = Self::base("diagnostic", sequence, target);
                view.severity = Some(diagnostic_severity(severity));
                view.code = Some(code.into_string());
                view.detail = Some(detail.into_string());
                view
            }
            SemanticEvent::Lifecycle { sequence, session, outcome, detail } => {
                let mut view = Self::base("lifecycle", sequence, None);
                view.session = Some(session.get());
                view.outcome = Some(lifecycle_outcome(outcome));
                view.detail = detail.map(sytui_protocol::BoundedText::into_string);
                view
            }
        }
    }

    fn to_dict<'py>(&self, py: Python<'py>) -> PyResult<Bound<'py, PyDict>> {
        let dict = PyDict::new(py);
        dict.set_item("kind", &self.kind)?;
        dict.set_item("sequence", self.sequence)?;
        dict.set_item("target", self.target)?;
        dict.set_item("token", self.token)?;
        dict.set_item("key", &self.key)?;
        dict.set_item("text", &self.text)?;
        dict.set_item("modifiers", &self.modifiers)?;
        dict.set_item("modifier_bits", self.modifier_bits)?;
        dict.set_item("modifierBits", self.modifier_bits)?;
        dict.set_item("phase", &self.phase)?;
        dict.set_item("pointer", self.pointer)?;
        dict.set_item("button", &self.button)?;
        dict.set_item("column", self.column)?;
        dict.set_item("row", self.row)?;
        dict.set_item("columns", self.columns)?;
        dict.set_item("rows", self.rows)?;
        dict.set_item("delta_column", self.delta_column)?;
        dict.set_item("delta_row", self.delta_row)?;
        dict.set_item("deltaColumn", self.delta_column)?;
        dict.set_item("deltaRow", self.delta_row)?;
        dict.set_item("focused", self.focused)?;
        dict.set_item("command", &self.command)?;
        dict.set_item("outcome", &self.outcome)?;
        dict.set_item("severity", &self.severity)?;
        dict.set_item("code", &self.code)?;
        dict.set_item("detail", &self.detail)?;
        dict.set_item("session", self.session)?;
        Ok(dict)
    }
}

#[pymethods]
impl CallbackEvent {
    /// Return a plain dictionary snapshot of this event.
    fn as_dict(&self, py: Python<'_>) -> PyResult<Py<PyDict>> {
        Ok(self.to_dict(py)?.unbind())
    }

    fn __getitem__(&self, key: &str, py: Python<'_>) -> PyResult<Py<PyAny>> {
        self.to_dict(py)?
            .get_item(key)?
            .map(Bound::unbind)
            .ok_or_else(|| PyKeyError::new_err(key.to_owned()))
    }

    fn get(&self, key: &str, default: Option<Py<PyAny>>, py: Python<'_>) -> PyResult<Py<PyAny>> {
        match self.to_dict(py)?.get_item(key)? {
            Some(value) => Ok(value.unbind()),
            None => Ok(default.unwrap_or_else(|| py.None())),
        }
    }

    #[expect(
        clippy::unused_self,
        reason = "The Python mapping protocol requires a bound event receiver."
    )]
    fn keys(&self) -> Vec<&'static str> {
        vec![
            "kind",
            "sequence",
            "target",
            "token",
            "key",
            "text",
            "modifiers",
            "modifier_bits",
            "phase",
            "pointer",
            "button",
            "column",
            "row",
            "columns",
            "rows",
            "delta_column",
            "delta_row",
            "focused",
            "command",
            "outcome",
            "severity",
            "code",
            "detail",
            "session",
        ]
    }
}
fn modifier_names(modifiers: Modifiers) -> Vec<String> {
    let mut names = Vec::new();
    for (bit, name) in [
        (Modifiers::SHIFT, "shift"),
        (Modifiers::ALT, "alt"),
        (Modifiers::CONTROL, "control"),
        (Modifiers::META, "meta"),
        (Modifiers::SUPER, "super"),
        (Modifiers::HYPER, "hyper"),
    ] {
        if modifiers.contains(bit) {
            names.push(String::from(name));
        }
    }
    names
}

fn key_phase(phase: KeyPhase) -> String {
    String::from(match phase {
        KeyPhase::Press => "press",
        KeyPhase::Repeat => "repeat",
        KeyPhase::Release => "release",
    })
}

fn pointer_phase(phase: PointerPhase) -> String {
    String::from(match phase {
        PointerPhase::Cancel => "cancel",
        PointerPhase::Move => "move",
        PointerPhase::Press => "press",
        PointerPhase::Release => "release",
        PointerPhase::Wheel => "wheel",
    })
}

fn pointer_button(button: PointerButton) -> String {
    String::from(match button {
        PointerButton::None => "none",
        PointerButton::Primary => "primary",
        PointerButton::Middle => "middle",
        PointerButton::Secondary => "secondary",
    })
}

fn command_outcome(outcome: CommandOutcome) -> String {
    String::from(match outcome {
        CommandOutcome::Accepted => "accepted",
        CommandOutcome::Rejected => "rejected",
        CommandOutcome::Cancelled => "cancelled",
    })
}

fn diagnostic_severity(severity: DiagnosticSeverity) -> String {
    String::from(match severity {
        DiagnosticSeverity::Info => "info",
        DiagnosticSeverity::Warning => "warning",
        DiagnosticSeverity::Error => "error",
    })
}

fn lifecycle_outcome(outcome: LifecycleOutcome) -> String {
    String::from(match outcome {
        LifecycleOutcome::OpenStarted => "open-started",
        LifecycleOutcome::OpenCompleted => "open-completed",
        LifecycleOutcome::CloseStarted => "close-started",
        LifecycleOutcome::CloseCompleted => "close-completed",
        LifecycleOutcome::Desynchronized => "desynchronized",
        LifecycleOutcome::Disposed => "disposed",
    })
}

pub(super) fn resequence_event(event: &SemanticEvent, sequence: EventSequence) -> SemanticEvent {
    match event {
        SemanticEvent::Key { target, token, key, text, modifiers, phase, .. } => {
            SemanticEvent::Key {
                sequence,
                target: *target,
                token: *token,
                key: key.clone(),
                text: text.clone(),
                modifiers: *modifiers,
                phase: *phase,
            }
        }
        SemanticEvent::Pointer {
            target,
            pointer,
            phase,
            button,
            column,
            row,
            delta_column,
            delta_row,
            modifiers,
            ..
        } => SemanticEvent::Pointer {
            sequence,
            target: *target,
            pointer: *pointer,
            phase: *phase,
            button: *button,
            column: *column,
            row: *row,
            delta_column: *delta_column,
            delta_row: *delta_row,
            modifiers: *modifiers,
        },
        SemanticEvent::Resize { columns, rows, .. } => {
            SemanticEvent::Resize { sequence, columns: *columns, rows: *rows }
        }
        SemanticEvent::Focus { target, focused, .. } => {
            SemanticEvent::Focus { sequence, target: *target, focused: *focused }
        }
        SemanticEvent::Command { target, token, command, outcome, .. } => SemanticEvent::Command {
            sequence,
            target: *target,
            token: *token,
            command: command.clone(),
            outcome: *outcome,
        },
        SemanticEvent::Diagnostic { target, severity, code, detail, .. } => {
            SemanticEvent::Diagnostic {
                sequence,
                target: *target,
                severity: *severity,
                code: code.clone(),
                detail: detail.clone(),
            }
        }
        SemanticEvent::Lifecycle { session, outcome, detail, .. } => SemanticEvent::Lifecycle {
            sequence,
            session: *session,
            outcome: *outcome,
            detail: detail.clone(),
        },
    }
}

#[cfg(test)]
#[path = "conversion/tests.rs"]
mod tests;
