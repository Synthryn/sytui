use super::super::types::{CommitContext, PendingInput, PendingWork, SessionState};
use super::{native_vector_graphics_evidence_is_current, native_vector_graphics_evidence_snapshot};
use crate::{NativeHostRouteWitness, NativeTerminalObservation, NativeVectorGraphicsEvidence};
use sytui_terminal::{InputEvent, InputParser, InputReplyKind, TerminalInputEvent};

fn witness() -> NativeHostRouteWitness {
    NativeHostRouteWitness {
        route: String::from("host-route"),
        route_generation: String::from("2"),
        epoch: String::from("9"),
    }
}

fn evidence(witness: &NativeHostRouteWitness) -> NativeVectorGraphicsEvidence {
    NativeVectorGraphicsEvidence {
        route: witness.route.clone(),
        route_generation: witness.route_generation.clone(),
        epoch: witness.epoch.clone(),
        native_session_generation: String::from("4"),
        native_route_generation: String::from("native-graphics-1"),
        resize_generation: String::from("3"),
    }
}

fn state(headless: bool) -> SessionState {
    let mut state = SessionState::with_event_limit(2);
    state.input_parser =
        InputParser::with_generation(4, "native-graphics-1").expect("parser generation");
    state.terminal_observation = Some(NativeTerminalObservation {
        route: String::from("physical"),
        columns: 80,
        rows: 24,
        color_depth: None,
        input_is_terminal: true,
        output_is_terminal: true,
        headless,
        host_route: None,
        host_route_generation: None,
        host_route_epoch: None,
        native_session_generation: String::from("4"),
        native_route_generation: String::from("native-graphics-1"),
        resize_generation: String::from("3"),
        graphics_reupload_generation: String::from("0"),
        graphics_loss_reason: None,
        graphics_proof: "open".to_owned(),
        render_backend: String::from("cell"),
        painted_backend: None,
        painted_reupload_generation: None,
        pictures_pending: false,
        terminal_version: None,
        keyboard_protocol: false,
        device_attributes: None,
        secondary_attributes: None,
        graphics_attributes: None,
        color_scheme: None,
    });
    state
}

#[test]
fn publishes_only_positive_evidence_matching_the_current_witness() {
    let witness_a = witness();
    let mut state = state(false);
    state.host_route_witness = Some(witness_a.clone());
    state.native_graphics_evidence = Some(evidence(&witness_a));
    assert_eq!(native_vector_graphics_evidence_snapshot(&state), Some(evidence(&witness_a)));

    state.host_route_witness =
        Some(NativeHostRouteWitness { route_generation: String::from("3"), ..witness_a });
    assert!(native_vector_graphics_evidence_snapshot(&state).is_none());

    let witness_b = witness();
    state.host_route_witness = Some(witness_b.clone());
    let outdated_proof = NativeVectorGraphicsEvidence {
        native_route_generation: String::from("native-graphics-0"),
        ..evidence(&witness_b)
    };
    assert!(!native_vector_graphics_evidence_is_current(&state, &outdated_proof));
}

#[test]
fn headless_closed_or_desynchronized_state_has_no_evidence() {
    let witness = witness();
    let mut state = state(false);
    state.host_route_witness = Some(witness.clone());
    state.native_graphics_evidence = Some(evidence(&witness));

    state.terminal_observation.as_mut().expect("observation").headless = true;
    assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
    state.terminal_observation.as_mut().expect("observation").headless = false;

    state.disposed = true;
    assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
    state.disposed = false;
    state.output_desynchronized = true;
    assert!(native_vector_graphics_evidence_snapshot(&state).is_none());
}

#[test]
fn pending_input_hides_published_evidence() {
    let witness = witness();
    let mut state = state(false);
    state.host_route_witness = Some(witness.clone());
    state.native_graphics_evidence = Some(evidence(&witness));
    assert_eq!(native_vector_graphics_evidence_snapshot(&state), Some(evidence(&witness)));

    // A queued reply may retract the capability the evidence rests on.
    state.work.push_back(PendingWork::Input(PendingInput {
        protocol_event: None,
        record: TerminalInputEvent {
            session_generation: 4,
            route_generation: String::from("native-graphics-1"),
            event: InputEvent::Reply {
                kind: InputReplyKind::Apc,
                command: String::from("i=17"),
                payload: String::from("ERR"),
            },
        },
        arrived_at_ms: None,
        input_offset: None,
        sequence: 1,
        target: None,
        hit_test: None,
        off_view: false,
        handed_on: false,
        admission_id: 1,
        transaction: 0,
        context: std::sync::Arc::new(CommitContext::default()),
        context_bytes: 0,
        resident_bytes: 0,
    }));
    assert!(native_vector_graphics_evidence_snapshot(&state).is_none());

    let _ = state.work.pop_front();
    assert_eq!(native_vector_graphics_evidence_snapshot(&state), Some(evidence(&witness)));
}
