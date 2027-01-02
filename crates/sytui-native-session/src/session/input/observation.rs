//! Conversion of terminal input records into native input events and hit-test receipts.

use sytui_terminal::MouseEvent;

use super::{
    BindingError, BindingResult, HitTestResult, HostHandle, InputErrorClass, InputErrorCode,
    InputEvent, Key, MouseAction, MouseButton, NativeHitTestReceipt, NativeHitTestWitness,
    NativeInputEvent, NativeInputTarget, PendingInput, ProtocolSemanticEvent, TargetBinding,
    VisualLayer, bound_target_handle, composition_phase_name, control_kind_name, error_class_name,
    error_code_name, key_name, key_phase_name, modifier_names, reply_kind_name, signal_name,
};

pub(crate) fn native_input_event(pending: &PendingInput) -> BindingResult<NativeInputEvent> {
    let mut native = empty_native_input_event(pending)?;
    populate_native_input_event(&mut native, &pending.record.event)?;
    Ok(native)
}

pub(crate) fn native_hit_test_witness(pending: &PendingInput) -> NativeHitTestWitness {
    NativeHitTestWitness {
        sequence: pending.sequence,
        admission_id: Some(pending.admission_id),
        transaction: pending.transaction,
        session_generation: pending.context.session_generation,
        scene_revision: pending.context.scene_revision,
        root_epoch: pending.context.root_epoch,
        pointer_id: match pending.protocol_event.as_ref() {
            Some(ProtocolSemanticEvent::Pointer { pointer, .. }) => pointer.get(),
            _ => 0,
        },
    }
}

pub(crate) fn native_hit_test_receipt(
    result: &HitTestResult,
    target_bindings: &[TargetBinding],
    witness: NativeHitTestWitness,
) -> BindingResult<NativeHitTestReceipt> {
    let target = public_hit_test_handle(result.target(), target_bindings, "hit target")?;
    let owner = public_hit_test_handle(result.owner(), target_bindings, "hit owner")?;
    let visible_rect = result.visible_rect();
    Ok(NativeHitTestReceipt {
        sequence: witness.sequence.to_string(),
        admission_id: witness.admission_id.map(|value| value.to_string()),
        transaction: witness.transaction.to_string(),
        session_generation: witness.session_generation.to_string(),
        scene_revision: witness.scene_revision.to_string(),
        root_epoch: witness.root_epoch.to_string(),
        pointer_id: witness.pointer_id.to_string(),
        target: native_input_target(target),
        owner: native_input_target(owner),
        column: u32::try_from(result.column())
            .map_err(|_| BindingError::internal("native hit-test column exceeds Node-API range"))?,
        row: u32::try_from(result.row())
            .map_err(|_| BindingError::internal("native hit-test row exceeds Node-API range"))?,
        visible_rect: crate::NativeGeometryRect {
            column: i32::try_from(visible_rect.column).map_err(|_| {
                BindingError::internal("native hit-test visible column exceeds Node-API range")
            })?,
            row: i32::try_from(visible_rect.row).map_err(|_| {
                BindingError::internal("native hit-test visible row exceeds Node-API range")
            })?,
            width: visible_rect.width,
            height: visible_rect.height,
        },
        layer: native_visual_layer(result.layer()),
        paint_order: u32::try_from(result.paint_order()).map_err(|_| {
            BindingError::internal("native hit-test paint order exceeds Node-API range")
        })?,
        captured: result.captured(),
        selection_start_allowed: result.selection_start_allowed(),
    })
}

pub(crate) fn public_hit_test_handle(
    handle: HostHandle,
    target_bindings: &[TargetBinding],
    label: &str,
) -> BindingResult<HostHandle> {
    if target_bindings.is_empty() {
        return Ok(handle);
    }
    bound_target_handle(handle, target_bindings).map_err(|error| {
        BindingError::invalid_input(format!("native {label} binding failed: {}", error.message()))
    })
}

pub(crate) fn native_input_target(target: HostHandle) -> NativeInputTarget {
    NativeInputTarget {
        session: target.session().get().to_string(),
        node: target.node().get().to_string(),
        generation: target.generation().get().to_string(),
    }
}

pub(crate) fn native_visual_layer(layer: VisualLayer) -> String {
    match layer {
        VisualLayer::Content => String::from("content"),
        VisualLayer::Chrome => String::from("chrome"),
        VisualLayer::Popover => String::from("popover"),
        VisualLayer::Modal => String::from("modal"),
        VisualLayer::System => String::from("system"),
    }
}

pub(crate) fn native_input_unavailable_event(
    pending: &PendingInput,
) -> BindingResult<NativeInputEvent> {
    let mut native = empty_native_input_event(pending)?;
    native.target = None;
    native.hit_test_present = false;
    native.kind = String::from("error");
    native.error_code = Some(error_code_name(InputErrorCode::Truncated));
    native.error_class = Some(error_class_name(InputErrorClass::InvalidInput));
    native.terminal_outcome = Some(String::from("unavailable"));
    native.retryability = Some(String::from("never"));
    native.expected = Some(vec![String::from("native input admission to complete")]);
    native.received = Some(vec![String::from("native output recovery failed")]);
    native.remedy = Some(String::from("restart the native session before retrying input"));
    Ok(native)
}

pub(crate) fn empty_native_input_event(pending: &PendingInput) -> BindingResult<NativeInputEvent> {
    let hit_test = pending
        .hit_test
        .as_ref()
        .map(|result| {
            native_hit_test_receipt(
                result,
                &pending.context.target_bindings,
                native_hit_test_witness(pending),
            )
        })
        .transpose()?;
    Ok(NativeInputEvent {
        target: pending.target.as_ref().map(|target| NativeInputTarget {
            session: target.session.to_string(),
            node: target.node.to_string(),
            generation: target.generation.to_string(),
        }),
        hit_test_present: matches!(
            pending.protocol_event.as_ref(),
            Some(ProtocolSemanticEvent::Pointer { .. })
        ),
        hit_test,
        pointer_id: match pending.protocol_event.as_ref() {
            Some(ProtocolSemanticEvent::Pointer { pointer, .. }) => Some(pointer.get().to_string()),
            _ => None,
        },
        text_column: pending
            .hit_test
            .as_ref()
            .filter(|hit| hit.text_column() != hit.column())
            .and_then(|hit| u32::try_from(hit.text_column()).ok()),
        ..blank_native_input_event(
            pending.sequence,
            &pending.record.route_generation,
            pending.input_offset,
        )
    })
}

/// An event carrying only its ordering and provenance; kind fields are filled by the caller.
pub(crate) fn blank_native_input_event(
    sequence: u64,
    route_generation: &str,
    input_offset: Option<u64>,
) -> NativeInputEvent {
    NativeInputEvent {
        sequence: sequence.to_string(),
        route_generation: route_generation.to_owned(),
        input_offset: input_offset.map(|offset| offset.to_string()),
        kind: String::new(),
        target: None,
        hit_test_present: false,
        hit_test: None,
        pointer_id: None,
        key: None,
        modifiers: None,
        event_type: None,
        shifted_key: None,
        base_layout_key: None,
        location: None,
        text: None,
        action: None,
        button: None,
        column: None,
        text_column: None,
        row: None,
        offset_column: None,
        offset_row: None,
        delta: None,
        delta_column: None,
        focused: None,
        reply_kind: None,
        command: None,
        payload: None,
        control_kind: None,
        recognized: None,
        columns: None,
        rows: None,
        signal: None,
        composition: None,
        preedit: None,
        composition_cursor: None,
        error_code: None,
        error_class: None,
        terminal_outcome: None,
        retryability: None,
        expected: None,
        received: None,
        remedy: None,
    }
}

pub(crate) fn populate_native_input_event(
    native: &mut NativeInputEvent,
    event: &InputEvent,
) -> BindingResult<()> {
    match event {
        InputEvent::Text(text) => {
            native.kind = String::from("text");
            native.text = Some(text.clone());
        }
        InputEvent::Key(key) => {
            native.kind = String::from("key");
            let modifier_bits = match &key.key {
                Key::Control(_) => key.modifiers.bits() | sytui_protocol::Modifiers::CONTROL,
                _ => key.modifiers.bits(),
            };
            native.key = Some(match &key.key {
                Key::Control(value) => value.to_string(),
                key => key_name(key),
            });
            native.modifiers = Some(modifier_names(modifier_bits));
            native.event_type = Some(key_phase_name(key.phase));
            native.shifted_key = key.shifted_key.map(|value| value.to_string());
            native.base_layout_key = key.base_layout_key.map(|value| value.to_string());
            native.location = key.keypad.then(|| String::from("numpad"));
            native.text.clone_from(&key.text);
        }
        InputEvent::Paste(text) => {
            native.kind = String::from("paste");
            native.text = Some(text.clone());
        }
        InputEvent::Mouse(mouse) => populate_native_mouse_event(native, mouse),
        InputEvent::Focus(focused) => {
            native.kind = String::from("focus");
            native.focused = Some(*focused);
        }
        InputEvent::Reply { kind, command, payload } => {
            native.kind = String::from("reply");
            native.reply_kind = Some(reply_kind_name(*kind));
            native.command = Some(command.clone());
            native.payload = Some(payload.clone());
        }
        InputEvent::Control { kind, command, recognized } => {
            native.kind = String::from("control");
            native.control_kind = Some(control_kind_name(*kind));
            native.command = Some(command.clone());
            native.recognized = Some(*recognized);
        }
        InputEvent::Resize(size) => {
            native.kind = String::from("resize");
            native.columns = Some(u32::from(size.columns));
            native.rows = Some(u32::from(size.rows));
        }
        InputEvent::Signal(signal) => {
            native.kind = String::from("signal");
            native.signal = Some(signal_name(*signal));
        }
        InputEvent::Composition { phase, preedit, cursor } => {
            native.kind = String::from("composition");
            native.composition = Some(composition_phase_name(*phase));
            native.preedit = Some(preedit.clone());
            native.composition_cursor = Some(u32::try_from(*cursor).map_err(|_| {
                BindingError::internal("native composition cursor exceeds Node-API range")
            })?);
        }
        InputEvent::Eof => native.kind = String::from("eof"),
        InputEvent::Error(error) => {
            native.kind = String::from("error");
            native.error_code = Some(error_code_name(error.code));
            native.error_class = Some(error_class_name(error.class));
            native.terminal_outcome = Some(String::from("rejected"));
            native.retryability = Some(String::from("after-correction"));
            native.expected = Some(vec![error.expected.clone()]);
            native.received = Some(vec![error.received.clone()]);
            native.remedy = Some(error.remedy.clone());
        }
    }
    Ok(())
}

fn populate_native_mouse_event(native: &mut NativeInputEvent, mouse: &MouseEvent) {
    native.kind = String::from("mouse");
    native.action = Some(match mouse.action {
        MouseAction::Press => String::from("press"),
        MouseAction::Release => String::from("release"),
        MouseAction::Motion => String::from("move"),
        MouseAction::Wheel { .. } => String::from("wheel"),
        MouseAction::Leave => String::from("cancel"),
    });
    native.button = Some(match mouse.button {
        MouseButton::None => String::from("none"),
        MouseButton::Primary => String::from("primary"),
        MouseButton::Middle => String::from("middle"),
        MouseButton::Secondary => String::from("secondary"),
    });
    native.column = Some(u32::from(mouse.column));
    native.row = Some(u32::from(mouse.row));
    native.offset_column = Some(u32::from(mouse.offset_column));
    native.offset_row = Some(u32::from(mouse.offset_row));
    let (delta, delta_column) = match mouse.action {
        MouseAction::Wheel { delta, delta_column } => (i32::from(delta), i32::from(delta_column)),
        MouseAction::Press | MouseAction::Release | MouseAction::Motion | MouseAction::Leave => {
            (0, 0)
        }
    };
    native.delta = Some(delta);
    native.delta_column = Some(delta_column);
    native.modifiers = Some(modifier_names(mouse.modifiers.bits()));
}
