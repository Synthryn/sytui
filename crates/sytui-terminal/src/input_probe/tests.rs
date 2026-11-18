use super::*;
use crate::{
    InputEvent, InputParser, InputReplyKind, MouseAction, MouseEncoding, ProbeCoordinationError,
    ProbeDispatcher, ProbeEvent, ProbeEventSink, ProbeGeneration, ProbeLimits, ProbeStart,
    TerminalInputEvent,
};

fn record(event: InputEvent) -> TerminalInputEvent {
    TerminalInputEvent { session_generation: 0, route_generation: String::from("0"), event }
}

fn acknowledge(dispatcher: &mut ProbeDispatcher, probe: &mut InputProbe, starts: &[ProbeStart]) {
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [probe];
    for start in starts {
        dispatcher
            .acknowledge_write(start.token, start.query.len(), &mut sinks)
            .expect("write acknowledgement");
    }
}

#[test]
fn selected_subsets_have_independent_activation_and_fallback() {
    let probe =
        InputProbe::new([InputProbeKind::Focus, InputProbeKind::MousePixel], ProbeLimits::DEFAULT)
            .expect("probe");
    assert_eq!(probe.kinds(), &[InputProbeKind::Focus, InputProbeKind::MousePixel]);
    assert!(!probe.capabilities().supports_focus());
    assert!(probe.capabilities().mouse.supports_classic());
    assert!(!probe.capabilities().mouse.supports_pixel());
    assert!(probe.has_pending_queries());
    assert!(InputProbeKind::MousePixel.query().ends_with(b"\x1b[?1016h"));
}

#[test]
fn unknown_prior_mode_ignores_observations_without_restoring() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT).expect("probe");
    assert_eq!(probe.prior_state(InputProbeKind::Focus), InputModePriorState::Unknown);
    assert!(
        probe.start(&mut dispatcher, 0).expect("no start").is_empty(),
        "an unowned probe sends no query"
    );

    let events =
        probe.poll(&mut dispatcher, [record(InputEvent::Focus(true))], 1).expect("observation");
    assert!(events.is_empty(), "{events:?}");
    assert!(!probe.supports(InputProbeKind::Focus));
    assert!(!probe.has_restoration_queries());
}

#[test]
fn unknown_prior_mode_ignores_failures_without_restoring() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT).expect("probe");
    let events = probe.poll(&mut dispatcher, [record(InputEvent::Eof)], 1).expect("failure");
    assert!(events.is_empty(), "{events:?}");
    assert_eq!(dispatcher.outstanding(), 0);
    assert!(!probe.has_restoration_queries());
}

#[test]
fn observation_completion_does_not_retain_paste_text() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::BracketedPaste], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::BracketedPaste, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    assert_eq!(starts.len(), 1);
    assert_eq!(starts[0].query, BRACKETED_PASTE_MODE_ENABLE);
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let events = probe
        .poll(&mut dispatcher, [record(InputEvent::Paste(String::from("secret")))], 1)
        .expect("observation");
    assert!(events.iter().any(|event| matches!(
        event,
        InputProbeEvent::Observed { kind: InputProbeKind::BracketedPaste }
    )));
    assert!(events.iter().all(|event| !matches!(
        event,
        InputProbeEvent::Probe(ProbeEvent::Completed { payload, .. }) if payload == "secret"
    )));
    assert!(probe.capabilities().supports_bracketed_paste());
    assert_eq!(probe.drain_restoration_queries(), vec![BRACKETED_PASTE_MODE_DISABLE.to_vec()]);
    assert_eq!(dispatcher.outstanding(), 0);
}

#[test]
fn observation_waits_for_write_acknowledgement() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    let records = [record(InputEvent::Focus(true))];
    assert!(
        probe.poll(&mut dispatcher, records, 1).expect("before ack").is_empty(),
        "no event precedes the acknowledgement"
    );
    assert!(!probe.supports(InputProbeKind::Focus));
    assert_eq!(dispatcher.outstanding(), 1);
    acknowledge(&mut dispatcher, &mut probe, &starts);
    probe.poll(&mut dispatcher, [record(InputEvent::Focus(true))], 2).expect("after ack");
    assert!(probe.supports(InputProbeKind::Focus));
    assert_eq!(dispatcher.outstanding(), 0);
}

#[test]
fn prior_owned_modes_are_not_activated_or_reset() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Enabled);
    assert!(
        probe.start(&mut dispatcher, 0).expect("no owned start").is_empty(),
        "an unowned probe sends no query"
    );
    dispatcher.close(&mut [&mut probe]);
    assert!(!probe.has_restoration_queries());
    assert!(probe.supports(InputProbeKind::Focus));
}

#[test]
fn short_activation_write_cancels_and_restores_only_accepted_mode() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe =
        InputProbe::new([InputProbeKind::Focus, InputProbeKind::BracketedPaste], limits)
            .expect("probe")
            .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled)
            .with_prior_state(InputProbeKind::BracketedPaste, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    let _ = dispatcher
        .acknowledge_write(starts[0].token, 1, &mut sinks)
        .expect("partial write cancellation");
    assert_eq!(dispatcher.outstanding(), 1);
    let restores = probe.drain_restoration_queries();
    assert_eq!(restores, vec![FOCUS_MODE_DISABLE.to_vec()]);
    assert!(probe.acknowledge_restoration(&restores[0], restores[0].len()));
    assert!(!probe.supports(InputProbeKind::Focus));
}

#[test]
fn zero_byte_activation_failure_releases_token_without_reset() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    let events = dispatcher
        .acknowledge_write(starts[0].token, 0, &mut sinks)
        .expect("failed write cancellation");
    assert!(events.iter().any(|event| matches!(event, ProbeEvent::Cancelled { .. })));
    assert_eq!(dispatcher.outstanding(), 0);
    assert!(!probe.has_restoration_queries());
}

#[test]
fn over_limit_write_acknowledgement_cancels_before_returning_error() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    let mut sinks: [&mut dyn ProbeEventSink; 1] = [&mut probe];
    assert_eq!(
        dispatcher.acknowledge_write(starts[0].token, starts[0].query.len() + 1, &mut sinks),
        Err(ProbeCoordinationError::InvalidWriteAcknowledgement)
    );
    assert_eq!(dispatcher.outstanding(), 0);
    assert!(!probe.has_restoration_queries());
}

#[test]
fn dispatcher_timestamp_error_cleans_owned_mode_tokens() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 1).expect("start");
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let result = probe.poll(&mut dispatcher, [], 0);
    assert!(matches!(
        result,
        Err(InputProbeError::Coordination(ProbeCoordinationError::InvalidTimestamp))
    ));
    assert_eq!(dispatcher.outstanding(), 0);
    assert!(
        !probe.drain_restoration_queries().is_empty(),
        "the owner still owes restoration queries"
    );
}

#[test]
fn cancel_active_releases_dispatcher_slot_before_probe_drop() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let events = probe.cancel_active(&mut dispatcher).expect("cancel active");
    assert!(events.iter().any(|event| matches!(event, ProbeEvent::Cancelled { .. })));
    assert_eq!(dispatcher.outstanding(), 0);
    let restores = probe.drain_restoration_queries();
    assert_eq!(restores, vec![FOCUS_MODE_DISABLE.to_vec()]);
}

#[test]
fn mouse_observations_enable_each_selected_feature() {
    let mut dispatcher =
        ProbeDispatcher::new(ProbeLimits { max_outstanding_probes: 3, ..ProbeLimits::DEFAULT })
            .expect("dispatcher");
    let mut probe = InputProbe::new(
        [InputProbeKind::MouseCell, InputProbeKind::MouseMotion, InputProbeKind::MousePixel],
        ProbeLimits { max_outstanding_probes: 3, ..ProbeLimits::DEFAULT },
    )
    .expect("probe")
    .with_prior_state(InputProbeKind::MouseCell, InputModePriorState::Disabled)
    .with_prior_state(InputProbeKind::MouseMotion, InputModePriorState::Disabled)
    .with_prior_state(InputProbeKind::MousePixel, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    assert_eq!(starts.len(), 1);
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let mouse = crate::MouseEvent {
        button: crate::MouseButton::Primary,
        action: MouseAction::Press,
        column: 2,
        row: 3,
        motion: false,
        modifiers: sytui_protocol::Modifiers::empty(),
        encoding: MouseEncoding::Sgr,
        coordinate_unit: crate::MouseCoordinateUnit::Cell,
    };
    probe.poll(&mut dispatcher, [record(InputEvent::Mouse(mouse))], 1).expect("cell/pixel");
    assert!(probe.capabilities().mouse.supports_cell());
    assert!(!probe.capabilities().mouse.supports_motion());
    assert!(
        probe.start(&mut dispatcher, 1).expect("blocked motion").is_empty(),
        "blocked motion sends no query"
    );

    let mut restores = probe.drain_restoration_queries();
    for query in &restores {
        assert!(probe.acknowledge_restoration(query, query.len()));
    }
    restores.clear();
    let starts = probe.start(&mut dispatcher, 2).expect("motion start");
    assert_eq!(starts.len(), 1);
    assert_eq!(starts[0].name, InputProbeKind::MouseMotion.name());
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let motion = crate::MouseEvent { action: MouseAction::Motion, motion: true, ..mouse };
    probe.poll(&mut dispatcher, [record(InputEvent::Mouse(motion))], 2).expect("motion");
    assert!(probe.capabilities().mouse.supports_motion());
    for query in probe.drain_restoration_queries() {
        assert!(probe.acknowledge_restoration(&query, query.len()));
    }
    let starts = probe.start(&mut dispatcher, 3).expect("pixel start");
    assert_eq!(starts.len(), 1);
    assert_eq!(starts[0].name, InputProbeKind::MousePixel.name());
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let pixel = crate::MouseEvent {
        encoding: MouseEncoding::SgrPixels,
        coordinate_unit: crate::MouseCoordinateUnit::Pixel,
        ..mouse
    };
    probe.poll(&mut dispatcher, [record(InputEvent::Mouse(pixel))], 3).expect("pixel");
    assert!(probe.capabilities().mouse.supports_pixel());
    assert_eq!(dispatcher.outstanding(), 0);
}

#[test]
fn timeout_and_close_queue_mode_resets_without_leaks() {
    let limits =
        ProbeLimits { max_outstanding_probes: 2, max_deadline_ms: 10, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe = InputProbe::new([InputProbeKind::Focus, InputProbeKind::MouseCell], limits)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MouseCell, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MouseMotion, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MousePixel, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    assert_eq!(starts.len(), 2);
    acknowledge(&mut dispatcher, &mut probe, &starts);
    probe.poll(&mut dispatcher, [], 11).expect("timeout");
    assert_eq!(dispatcher.outstanding(), 0);
    let first_restore = probe.drain_restoration_queries();
    assert!(first_restore.iter().any(|query| query == FOCUS_MODE_DISABLE));
    assert!(first_restore.iter().any(|query| query == MOUSE_CELL_MODE_DISABLE));
    for query in &first_restore {
        assert!(probe.acknowledge_restoration(query, query.len()));
    }

    let starts = probe.start(&mut dispatcher, 12).expect("retry");
    acknowledge(&mut dispatcher, &mut probe, &starts);
    assert_eq!(dispatcher.outstanding(), 2);
    dispatcher.close(&mut [&mut probe]);
    assert_eq!(dispatcher.outstanding(), 0);
    assert!(
        !probe.drain_restoration_queries().is_empty(),
        "the owner still owes restoration queries"
    );
}

#[test]
fn parser_error_cancels_active_modes_and_restores_controls() {
    let limits = ProbeLimits { max_outstanding_probes: 2, ..ProbeLimits::DEFAULT };
    let mut dispatcher = ProbeDispatcher::new(limits).expect("dispatcher");
    let mut probe =
        InputProbe::new([InputProbeKind::Focus, InputProbeKind::BracketedPaste], limits)
            .expect("probe")
            .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled)
            .with_prior_state(InputProbeKind::BracketedPaste, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("starts");
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let events = probe
        .poll(
            &mut dispatcher,
            [record(InputEvent::Error(crate::InputParserError {
                code: crate::InputErrorCode::MalformedUtf8,
                class: crate::InputErrorClass::InvalidInput,
                expected: String::from("UTF-8"),
                received: String::from("invalid"),
                remedy: String::from("retry"),
            }))],
            1,
        )
        .expect("error cancellation");
    assert_eq!(dispatcher.outstanding(), 0);
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event, InputProbeEvent::Probe(ProbeEvent::Cancelled { .. })))
            .count(),
        2
    );
    let restores = probe.drain_restoration_queries();
    assert!(restores.iter().any(|query| query == FOCUS_MODE_DISABLE));
    assert!(restores.iter().any(|query| query == BRACKETED_PASTE_MODE_DISABLE));
}

#[test]
fn generation_change_fences_old_records_and_resets_subset() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::Focus], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::Focus, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    assert_eq!(starts.len(), 1);
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let next = ProbeGeneration::new(1, "route-2").expect("generation");
    dispatcher.reconnect(next.clone(), 1, &mut [&mut probe]).expect("reconnect");
    assert_eq!(probe.generation(), &next);
    assert_eq!(probe.capabilities().session_generation(), 1);
    assert!(!probe.capabilities().supports_focus());
    assert!(probe.drain_restoration_queries().is_empty(), "old-route reset reached the new route");
    let stale = probe.drain_stale_restorations();
    assert_eq!(
        stale,
        vec![InputModeRestoration {
            generation: ProbeGeneration::default(),
            kind: InputProbeKind::Focus,
            query: FOCUS_MODE_DISABLE.to_vec(),
        }]
    );
    assert!(!probe.has_restoration_queries());
    assert_eq!(dispatcher.outstanding(), 0);
    let starts = probe.start(&mut dispatcher, 2).expect("new start");
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let stale = TerminalInputEvent {
        session_generation: 0,
        route_generation: String::from("0"),
        event: InputEvent::Focus(true),
    };
    probe.poll(&mut dispatcher, [stale], 3).expect("stale record");
    assert!(!probe.capabilities().supports_focus());
}

#[test]
fn parser_replay_produces_focus_paste_and_mouse_observations() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[I\x1b[200~draft\x1b[201~\x1b[<0;2;3M\x1b[<32;2;3M", 1);
    assert!(result.events.iter().any(|record| matches!(record.event, InputEvent::Focus(true))));
    assert!(result.events.iter().any(|record| matches!(record.event, InputEvent::Paste(_))));
    assert!(result.events.iter().any(|record| matches!(record.event, InputEvent::Mouse(_))));
    assert!(
        result.events.iter().any(|record| matches!(
            record.event,
            InputEvent::Reply { kind: InputReplyKind::Csi, .. }
        )) || result.events.iter().any(|record| matches!(record.event, InputEvent::Mouse(_)))
    );
}

#[test]
fn pixel_probe_stays_unknown_without_parser_pixel_provenance() {
    let limits = ProbeLimits::DEFAULT;
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::MousePixel], limits).expect("probe");
    probe.set_prior_state(InputProbeKind::MousePixel, InputModePriorState::Disabled);
    probe.set_prior_state(InputProbeKind::MouseCell, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let mut parser = InputParser::new();
    let records = parser.feed(b"\x1b[<0;240;120M", 1).events;
    probe.poll(&mut dispatcher, records, 1).expect("cell report");
    assert!(!probe.supports(InputProbeKind::MousePixel));
    assert_eq!(dispatcher.outstanding(), 1);

    parser.set_mouse_encoding(MouseEncoding::SgrPixels);
    let records = parser.feed(b"\x1b[<0;240;120M", 2).events;
    probe.poll(&mut dispatcher, records, 2).expect("pixel report");
    assert!(probe.supports(InputProbeKind::MousePixel));
}

#[test]
fn pixel_probe_refuses_to_share_dec_1000_with_an_unproven_cell_owner() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::MousePixel], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::MousePixel, InputModePriorState::Disabled);
    assert!(
        probe.start(&mut dispatcher, 0).expect("unproven cell owner").is_empty(),
        "an unproven cell owner sends no query"
    );
    assert_eq!(dispatcher.outstanding(), 0);

    probe.set_prior_state(InputProbeKind::MouseCell, InputModePriorState::Enabled);
    assert!(
        probe.start(&mut dispatcher, 1).expect("enabled cell owner").is_empty(),
        "an enabled cell owner sends no query"
    );
    assert!(!probe.has_restoration_queries());

    probe.set_prior_state(InputProbeKind::MouseCell, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 2).expect("proven reset");
    assert_eq!(starts.len(), 1);
    assert_eq!(starts[0].name, InputProbeKind::MousePixel.name());
}

#[test]
fn stale_restoration_blocks_new_mouse_probe_until_handed_off() {
    let mut dispatcher = ProbeDispatcher::default();
    let mut probe = InputProbe::new([InputProbeKind::MouseCell], ProbeLimits::DEFAULT)
        .expect("probe")
        .with_prior_state(InputProbeKind::MouseCell, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MouseMotion, InputModePriorState::Disabled)
        .with_prior_state(InputProbeKind::MousePixel, InputModePriorState::Disabled);
    let starts = probe.start(&mut dispatcher, 0).expect("start");
    assert_eq!(starts.len(), 1);
    acknowledge(&mut dispatcher, &mut probe, &starts);
    let next = ProbeGeneration::new(1, "route-2").expect("generation");
    dispatcher.reconnect(next, 1, &mut [&mut probe]).expect("reconnect");

    assert!(probe.drain_restoration_queries().is_empty(), "no restoration is owed");
    assert!(
        probe.start(&mut dispatcher, 2).expect("blocked").is_empty(),
        "a blocked probe sends no query"
    );
    let stale = probe.drain_stale_restorations();
    assert_eq!(stale.len(), 1);
    assert_eq!(stale[0].generation, ProbeGeneration::default());
    assert_eq!(stale[0].query, MOUSE_CELL_MODE_DISABLE);
    assert_eq!(probe.start(&mut dispatcher, 3).expect("released").len(), 1);
}
