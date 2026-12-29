//! Dispatch of admitted keys through the input routes, and the observations they leave.

use std::sync::{Arc, Mutex};

use sytui_frontend::DispatchOutcome;
use sytui_protocol::EventSequence;

use crate::session::input::{key_name, modifier_names};
use crate::session::types::{PendingInput, SessionState, lock_state};
use crate::session::worker::{EmittedCommand, NativeInputDispatch, NativeInputDispatcher};
use crate::{BindingError, BindingResult, NativeEventObservation, NativeInputObservation};

pub(in crate::session) fn native_input_dispatch(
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
    let mut state = lock_state(state)?;
    let mut assembler = state.assembler()?.clone();
    let sequence = assembler.reserve_owner_sequence().map_err(|error| {
        BindingError::invalid_state(format!("native owner event sequence failed: {error}"))
    })?;
    state.assembler = Some(assembler);
    Ok(sequence)
}

pub(in crate::session) fn native_input_observation(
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
        .map_or_default(|(command, _)| command.command.as_str().to_owned());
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
    outcome: &Result<DispatchOutcome, sytui_frontend::CallbackRegistryError>,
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
        Err(sytui_frontend::CallbackRegistryError::StaleToken(_)
            | sytui_frontend::CallbackRegistryError::ForeignTarget { .. })
    ) || matches!(
        dispatch.command.as_ref().map(|(_, receipt)| receipt),
        Some(Err(sytui_frontend::CallbackRegistryError::StaleToken(_)
            | sytui_frontend::CallbackRegistryError::ForeignTarget { .. }))
    )
}

fn dispatch_outcome_name(
    outcome: &Result<DispatchOutcome, sytui_frontend::CallbackRegistryError>,
) -> &'static str {
    match outcome {
        Ok(DispatchOutcome::Ignored { .. }) => "ignored",
        Ok(DispatchOutcome::Queued { .. }) => "queued",
        Ok(DispatchOutcome::Dispatched { .. }) => "dispatched",
        Err(
            sytui_frontend::CallbackRegistryError::StaleToken(_)
            | sytui_frontend::CallbackRegistryError::ForeignTarget { .. },
        ) => "stale",
        // Other errors and future outcome kinds.
        _ => "rejected",
    }
}
