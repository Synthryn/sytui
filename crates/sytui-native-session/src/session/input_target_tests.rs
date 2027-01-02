use std::collections::BTreeSet;

use super::types::PendingInput;
use super::worker::{bound_target_handle, resolve_input_target};
use super::{
    CommitContext, NativeInputDispatcher, TargetBinding, TargetBindings, authority_snapshot,
    committed_focus, native_input_observation,
};
use sytui_engine::{Engine, StyleCacheNodeIdentity, StyleLocalVariantContext, StyleStates};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, CallbackToken, EventSequence, HostHandle, KeyPhase,
    Modifiers, Mutation, MutationBatch, NodeGeneration, NodeId, PropertyValue, SemanticEvent,
    SessionId, TransactionId,
};
use sytui_terminal::{
    InputEvent, Key as TerminalKey, KeyEvent, KeyboardProtocol, TerminalEventAssembler,
    TerminalInputEvent,
};

#[test]
fn maps_native_pointer_handles_to_public_target_witnesses() {
    let target = HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(45).expect("native node"),
        NodeGeneration::new(7).expect("generation"),
    );
    let binding = TargetBinding { public_node: 9001, native_node: 45, generation: 7 };

    let witness =
        bound_target_handle(target, &[binding].into_iter().collect()).expect("mapped target");

    assert_eq!(witness.session().get(), 1);
    assert_eq!(witness.node().get(), 9001);
    assert_eq!(witness.generation().get(), 7);
}

#[test]
fn rejects_an_unbound_native_pointer_handle() {
    let target = HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(45).expect("native node"),
        NodeGeneration::new(7).expect("generation"),
    );

    let error = bound_target_handle(target, &TargetBindings::default())
        .expect_err("missing binding must reject");

    assert_eq!(error.message(), "pointer target native node 45 has no public target binding");
}

#[test]
fn rejects_a_stale_native_pointer_generation() {
    let target = HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(45).expect("native node"),
        NodeGeneration::new(7).expect("generation"),
    );
    let binding = TargetBinding { public_node: 9001, native_node: 45, generation: 8 };

    let error = bound_target_handle(target, &[binding].into_iter().collect())
        .expect_err("stale binding must reject");

    assert_eq!(error.message(), "pointer target generation mismatch for native node 45");
}

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("text")
}

fn key(sequence: u64) -> SemanticEvent {
    SemanticEvent::Key {
        sequence: EventSequence::new(sequence).expect("sequence"),
        target: None,
        token: None,
        key: text("Enter"),
        text: None,
        modifiers: Modifiers::empty(),
        phase: KeyPhase::Press,
    }
}

fn focus(sequence: u64, target: Option<HostHandle>, focused: bool) -> SemanticEvent {
    SemanticEvent::Focus {
        sequence: EventSequence::new(sequence).expect("sequence"),
        target,
        focused,
    }
}

fn routed_engine(with_callback: bool) -> Engine {
    let root = handle(1);
    let child = handle(2);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateText { handle: child, parent: root, text: text("ready") },
        Mutation::SetStyle {
            handle: child,
            name: text("focusable"),
            value: PropertyValue::Bool(true),
        },
        Mutation::SetProperty {
            handle: child,
            name: text("semanticRole"),
            value: PropertyValue::Text(text("button")),
        },
        Mutation::SetProperty {
            handle: child,
            name: text("commandId"),
            value: PropertyValue::Text(text("shell.activate")),
        },
        Mutation::SetProperty {
            handle: child,
            name: text("actionId"),
            value: PropertyValue::Text(text("1")),
        },
        Mutation::SetProperty {
            handle: child,
            name: text("inputKey"),
            value: PropertyValue::Text(text("Enter")),
        },
        Mutation::SetProperty {
            handle: child,
            name: text("inputRoute"),
            value: PropertyValue::Text(text("keyboard")),
        },
    ];
    if with_callback {
        mutations.push(Mutation::CallbackToken {
            handle: child,
            token: CallbackToken::new(7).expect("callback token"),
        });
    }
    mutations.extend([
        Mutation::Append { parent: root, child },
        Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
    ]);
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("scene"))
        .expect("scene applies");
    engine
}

fn pending_key(engine: &Engine, sequence: u64) -> PendingInput {
    pending_event(engine, key(sequence))
}

fn pending_event(engine: &Engine, mut event: SemanticEvent) -> PendingInput {
    let sequence = event.sequence().get();
    let target = resolve_input_target(
        engine,
        &mut event,
        (0, 0),
        &TargetBindings::default(),
        Some(handle(2)),
    )
    .expect("route");
    PendingInput {
        protocol_event: Some(event),
        record: TerminalInputEvent {
            session_generation: 1,
            route_generation: String::from("1"),
            event: InputEvent::Key(KeyEvent {
                key: TerminalKey::Enter,
                modifiers: Modifiers::empty(),
                protocol: KeyboardProtocol::Classic,
                phase: KeyPhase::Press,
                shifted_key: None,
                base_layout_key: None,
                keypad: false,
                text: None,
            }),
        },
        arrived_at_ms: None,
        input_offset: None,
        sequence,
        target,
        hit_test: None,
        off_view: false,
        handed_on: false,
        admission_id: sequence,
        transaction: 1,
        context: std::sync::Arc::new(CommitContext::default()),
        context_bytes: 0,
        resident_bytes: 0,
    }
}

fn observe(
    dispatcher: &NativeInputDispatcher,
    pending: &PendingInput,
    command_sequence: u64,
) -> (super::NativeInputObservation, Vec<super::NativeEventObservation>) {
    let event = pending.protocol_event.clone().expect("protocol event");
    let mut dispatch = dispatcher.dispatch(event);
    if dispatch.emitted.is_some() {
        dispatcher.dispatch_command(
            &mut dispatch,
            EventSequence::new(command_sequence).expect("command sequence"),
        );
    }
    native_input_observation(dispatcher, pending, &dispatch).expect("key observation")
}

#[test]
fn registered_dispatch_receipts_publish_real_route_witnesses() {
    let engine = routed_engine(true);
    let dispatcher = NativeInputDispatcher::from_engine(&engine, &std::sync::Arc::default())
        .expect("dispatcher");
    let pending = pending_key(&engine, 1);

    let (input, events) = observe(&dispatcher, &pending, 2);

    assert_eq!(input.outcome, "completed");
    assert_eq!(input.callback_token.as_deref(), Some("7"));
    assert_eq!(input.target_id.as_deref(), Some("2"));
    assert_eq!(input.target_generation.as_deref(), Some("1"));
    assert!(input.registration.is_some());
    assert_eq!(events.len(), 2);
    assert_eq!(events[0].outcome.as_deref(), Some("dispatched"));
    assert_eq!(events[1].sequence, "2");
    assert_eq!(events[1].registration, input.registration);
}

#[test]
fn explicit_focus_is_shared_by_native_and_semantic_snapshots() {
    let engine = routed_engine(false);
    let focused = authority_snapshot(&engine, 1, &CommitContext::default(), Some(handle(2)))
        .expect("focused snapshot")
        .to_native();
    assert_eq!(focused.focus.focused_node_id.as_deref(), Some("2"));
    assert_eq!(focused.semantic_snapshot.focused_node_id.as_deref(), Some("2"));

    let blurred = authority_snapshot(&engine, 2, &CommitContext::default(), None)
        .expect("blurred snapshot")
        .to_native();
    assert_eq!(blurred.focus.focused_node_id, None);
    assert_eq!(blurred.semantic_snapshot.focused_node_id, None);
}

#[test]
fn stale_focus_event_is_rejected_without_retargeting_input() {
    let engine = routed_engine(false);
    let mut event = focus(1, Some(handle(3)), true);
    let error = resolve_input_target(
        &engine,
        &mut event,
        (0, 0),
        &TargetBindings::default(),
        Some(handle(2)),
    )
    .expect_err("removed focus target must be rejected");
    assert_eq!(error.message(), "focus target is stale");
}

fn focus_on(node: u64) -> StyleStates {
    let state = StyleLocalVariantContext::new().with_focus(true);
    StyleStates::from_evidence(&[(StyleCacheNodeIdentity::new(node, 1), state)]).expect("focus")
}

#[test]
fn focus_style_evidence_for_a_removed_node_leaves_focus_where_it_was() {
    let engine = routed_engine(false);
    let focused = focus_on(2);
    assert_eq!(
        committed_focus(&engine, &focused, None)
            .expect("focus evidence")
            .map(|handle| handle.node().get()),
        Some(2)
    );

    let stale = focus_on(3);
    let previous = committed_focus(&engine, &focused, None).expect("focus evidence");
    assert_eq!(
        committed_focus(&engine, &stale, previous)
            .expect("a removed node is not a failure")
            .map(|handle| handle.node().get()),
        Some(2)
    );
    assert_eq!(committed_focus(&engine, &stale, None).expect("no focus to keep"), None);
}

#[test]
fn consecutive_keys_and_commands_use_one_collision_free_sequence_domain() {
    let engine = routed_engine(true);
    let dispatcher = NativeInputDispatcher::from_engine(&engine, &std::sync::Arc::default())
        .expect("dispatcher");
    let mut assembler =
        TerminalEventAssembler::new(SessionId::new(1).expect("session")).expect("assembler");
    let first =
        pending_event(&engine, assembler.key(TerminalKey::Enter).expect("first key sequence"));
    let second =
        pending_event(&engine, assembler.key(TerminalKey::Enter).expect("second key sequence"));
    let first_command = assembler.reserve_owner_sequence().expect("first command sequence").get();
    let second_command = assembler.reserve_owner_sequence().expect("second command sequence").get();

    let (_, first_events) = observe(&dispatcher, &first, first_command);
    let (_, second_events) = observe(&dispatcher, &second, second_command);
    let sequences = first_events
        .iter()
        .chain(&second_events)
        .map(|event| event.sequence.parse::<u64>().expect("numeric event sequence"))
        .collect::<BTreeSet<_>>();

    assert_eq!(
        first_events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
        ["1", "3"]
    );
    assert_eq!(
        second_events.iter().map(|event| event.sequence.as_str()).collect::<Vec<_>>(),
        ["2", "4"]
    );
    assert_eq!(sequences.len(), 4);
}

#[test]
fn retained_route_properties_cannot_fabricate_dispatch_success() {
    let engine = routed_engine(false);
    let dispatcher = NativeInputDispatcher::from_engine(&engine, &std::sync::Arc::default())
        .expect("dispatcher");
    let pending = pending_key(&engine, 1);

    let (input, events) = observe(&dispatcher, &pending, 2);

    assert_eq!(input.outcome, "rejected");
    assert!(input.registration.is_none());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].outcome.as_deref(), Some("ignored"));
}

#[test]
fn removed_dispatch_registration_is_reported_stale() {
    let engine = routed_engine(true);
    let dispatcher = NativeInputDispatcher::from_engine(&engine, &std::sync::Arc::default())
        .expect("dispatcher");
    let registration = dispatcher.routes.values().next().expect("registration");
    assert!(registration.handle.remove());
    let pending = pending_key(&engine, 1);

    let (input, events) = observe(&dispatcher, &pending, 2);

    assert_eq!(input.outcome, "stale");
    assert!(input.registration.is_none());
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].outcome.as_deref(), Some("stale"));
}

#[test]
fn deleted_focus_target_is_not_reused_by_a_later_key_route() {
    let root = handle(1);
    let child = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::CreateText { handle: child, parent: root, text: text("ready") },
                    Mutation::SetStyle {
                        handle: child,
                        name: text("focusable"),
                        value: PropertyValue::Bool(true),
                    },
                    Mutation::Append { parent: root, child },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
                ],
            )
            .expect("mount"),
        )
        .expect("mount applies");

    let mut first = key(1);
    let routed =
        resolve_input_target(&engine, &mut first, (0, 0), &TargetBindings::default(), Some(child))
            .expect("route")
            .expect("current focus target");
    assert_eq!(routed.node, 2);

    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::Delete { handle: child },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("tx") },
                ],
            )
            .expect("delete"),
        )
        .expect("delete applies");
    let mut second = key(2);
    assert!(
        resolve_input_target(&engine, &mut second, (0, 0), &TargetBindings::default(), Some(child))
            .expect("route deleted target")
            .is_none()
    );
    assert!(matches!(second, SemanticEvent::Key { target: None, .. }));

    let dispatcher = NativeInputDispatcher::from_engine(&engine, &std::sync::Arc::default())
        .expect("dispatcher");
    let pending = pending_key(&engine, 2);
    let (input, events) = observe(&dispatcher, &pending, 3);
    assert_eq!(input.outcome, "rejected");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0].outcome.as_deref(), Some("ignored"));
}

#[test]
fn sensitive_semantics_redact_value_text_range_and_projection() {
    let root = handle(1);
    let child = handle(2);
    let mut engine = Engine::new();
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: root },
                    Mutation::CreateText { handle: child, parent: root, text: text("secret") },
                    Mutation::SetProperty {
                        handle: child,
                        name: text("semanticRole"),
                        value: PropertyValue::Text(text("textbox")),
                    },
                    Mutation::SetProperty {
                        handle: child,
                        name: text("semanticValue"),
                        value: PropertyValue::Text(text("secret")),
                    },
                    Mutation::SetProperty {
                        handle: child,
                        name: text("semanticSensitive"),
                        value: PropertyValue::Bool(true),
                    },
                    Mutation::Append { parent: root, child },
                    Mutation::Commit { transaction: TransactionId::new(1).expect("tx") },
                ],
            )
            .expect("sensitive scene"),
        )
        .expect("sensitive scene applies");

    let snapshot = authority_snapshot(&engine, 1, &CommitContext::default(), None)
        .expect("snapshot")
        .to_native();
    let node = snapshot.semantic_snapshot.nodes.first().expect("semantic node");
    assert!(node.redacted);
    assert_eq!(node.name, "textbox");
    assert!(node.value.is_none());
    assert!(node.text_range.is_none());
    assert_eq!(snapshot.semantic_snapshot.textual_projection[0].text, "");
    assert!(snapshot.semantic_snapshot.live_updates.is_empty());
    assert!(!format!("{:?}", snapshot.semantic_snapshot).contains("secret"));
}
