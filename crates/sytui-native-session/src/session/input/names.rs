use super::{
    BindingError, BindingResult, CompositionPhase, InputControlKind, InputErrorClass,
    InputErrorCode, InputReplyKind, Key, TerminalSignal,
};

pub(crate) fn key_name(key: &Key) -> String {
    match key {
        Key::Character(value) => value.to_string(),
        Key::Enter => String::from("Enter"),
        Key::Escape => String::from("Escape"),
        Key::Backspace => String::from("Backspace"),
        Key::Tab => String::from("Tab"),
        Key::Up => String::from("ArrowUp"),
        Key::Down => String::from("ArrowDown"),
        Key::Left => String::from("ArrowLeft"),
        Key::Right => String::from("ArrowRight"),
        Key::Home => String::from("Home"),
        Key::End => String::from("End"),
        Key::Insert => String::from("Insert"),
        Key::Delete => String::from("Delete"),
        Key::PageUp => String::from("PageUp"),
        Key::PageDown => String::from("PageDown"),
        Key::Previous => String::from("Previous"),
        Key::Function(number) => format!("F{number}"),
        Key::Control(value) => format!("Control-{value}"),
        Key::Named(value) => value.clone(),
    }
}

pub(crate) fn modifier_names(bits: u16) -> Vec<String> {
    let mut modifiers = Vec::new();
    if bits & sytui_protocol::Modifiers::SHIFT != 0 {
        modifiers.push(String::from("shift"));
    }
    if bits & sytui_protocol::Modifiers::ALT != 0 {
        modifiers.push(String::from("alt"));
    }
    if bits & sytui_protocol::Modifiers::CONTROL != 0 {
        modifiers.push(String::from("ctrl"));
    }
    if bits & sytui_protocol::Modifiers::META != 0 {
        modifiers.push(String::from("meta"));
    }
    if bits & sytui_protocol::Modifiers::SUPER != 0 {
        modifiers.push(String::from("super"));
    }
    if bits & sytui_protocol::Modifiers::HYPER != 0 {
        modifiers.push(String::from("hyper"));
    }
    modifiers
}

pub(crate) fn key_phase_name(phase: sytui_protocol::KeyPhase) -> String {
    match phase {
        sytui_protocol::KeyPhase::Press => String::from("press"),
        sytui_protocol::KeyPhase::Repeat => String::from("repeat"),
        sytui_protocol::KeyPhase::Release => String::from("release"),
    }
}

pub(crate) fn reply_kind_name(kind: InputReplyKind) -> String {
    match kind {
        InputReplyKind::Csi => String::from("csi"),
        InputReplyKind::Ss3 => String::from("ss3"),
        InputReplyKind::Osc => String::from("osc"),
        InputReplyKind::Dcs => String::from("dcs"),
        InputReplyKind::Apc => String::from("apc"),
    }
}

pub(crate) fn control_kind_name(kind: InputControlKind) -> String {
    match kind {
        InputControlKind::C0 => String::from("c0"),
        InputControlKind::Csi => String::from("csi"),
        InputControlKind::Ss3 => String::from("ss3"),
        InputControlKind::Osc => String::from("osc"),
        InputControlKind::Dcs => String::from("dcs"),
        InputControlKind::Apc => String::from("apc"),
    }
}

pub(crate) fn composition_phase_name(phase: CompositionPhase) -> String {
    match phase {
        CompositionPhase::Start => String::from("start"),
        CompositionPhase::Update => String::from("update"),
        CompositionPhase::End => String::from("end"),
        CompositionPhase::Cancel => String::from("cancel"),
    }
}

pub(crate) fn signal_name(signal: TerminalSignal) -> String {
    match signal {
        TerminalSignal::Interrupt => String::from("interrupt"),
        TerminalSignal::Terminate => String::from("terminate"),
        TerminalSignal::Quit => String::from("quit"),
        TerminalSignal::Hangup => String::from("hangup"),
        TerminalSignal::Suspend => String::from("suspend"),
        TerminalSignal::Continue => String::from("continue"),
        TerminalSignal::WindowChange => String::from("window-change"),
    }
}

pub(crate) fn error_code_name(code: InputErrorCode) -> String {
    match code {
        InputErrorCode::InvalidTimestamp => String::from("SYTUI_INPUT_INVALID_TIMESTAMP"),
        InputErrorCode::MalformedUtf8 => String::from("SYTUI_INPUT_MALFORMED_UTF8"),
        InputErrorCode::MalformedControl => String::from("SYTUI_INPUT_MALFORMED_CONTROL"),
        InputErrorCode::SequenceTimeout => String::from("SYTUI_INPUT_SEQUENCE_TIMEOUT"),
        InputErrorCode::LimitExceeded => String::from("SYTUI_INPUT_LIMIT_EXCEEDED"),
        InputErrorCode::RouteTailQuarantined => String::from("SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"),
        InputErrorCode::Truncated => String::from("SYTUI_INPUT_TRUNCATED"),
    }
}

pub(crate) fn error_class_name(class: InputErrorClass) -> String {
    match class {
        InputErrorClass::InvalidInput => String::from("invalid-input"),
        InputErrorClass::ResourceLimit => String::from("resource-limit"),
        InputErrorClass::StaleGeneration => String::from("stale-generation"),
    }
}

pub(crate) fn parse_signal(signal: &str) -> BindingResult<TerminalSignal> {
    match signal {
        "interrupt" => Ok(TerminalSignal::Interrupt),
        "terminate" => Ok(TerminalSignal::Terminate),
        "quit" => Ok(TerminalSignal::Quit),
        "hangup" => Ok(TerminalSignal::Hangup),
        "suspend" => Ok(TerminalSignal::Suspend),
        "window-change" => Ok(TerminalSignal::WindowChange),
        _ => Err(BindingError::invalid_input(
            "native input signal is not a supported normalized signal",
        )),
    }
}

pub(crate) fn parse_composition_phase(phase: &str) -> BindingResult<CompositionPhase> {
    match phase {
        "start" => Ok(CompositionPhase::Start),
        "update" => Ok(CompositionPhase::Update),
        "end" => Ok(CompositionPhase::End),
        "cancel" => Ok(CompositionPhase::Cancel),
        _ => Err(BindingError::invalid_input("native composition phase is not supported")),
    }
}

#[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
pub(crate) fn parse_composition_cursor(cursor: u32) -> BindingResult<usize> {
    usize::try_from(cursor)
        .map_err(|_| BindingError::invalid_input("native composition cursor is out of range"))
}
