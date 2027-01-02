use super::*;

pub(super) fn styled_output(color_depth: Option<&str>, no_color: Option<bool>) -> Vec<u8> {
    let session = NativeSession::with_event_limit(2);
    let mut context = context(1);
    context.color_depth = color_depth.map(String::from);
    context.no_color = no_color;
    session
        .commit_with_context_handle(&styled_root_batch(1), context)
        .assert_value("styled commit accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).assert_value("styled output")
}

pub(super) fn arbitrary_rgb_output(color_depth: &str) -> String {
    let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
    let mut context = context(1);
    context.color_depth = Some(String::from(color_depth));
    session
        .commit_with_context_handle(
            &styled_root_batch_with_colors(1, "truecolor:12abef", Some("truecolor:345678")),
            context,
        )
        .assert_value("arbitrary RGB commit accepted");
    drain_ready_events(&session, 1);
    String::from_utf8(session.drain_output_handle(u32::MAX).assert_value("arbitrary RGB output"))
        .assert_value("arbitrary RGB output UTF-8")
}

pub(super) fn headless_output(context: NativeCommitContext) -> Vec<u8> {
    let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
    session
        .commit_with_context_handle(&styled_root_batch(1), context)
        .assert_value("headless styled commit accepted");
    drain_ready_events(&session, 1);
    session.drain_output_handle(u32::MAX).assert_value("headless styled output")
}

pub(super) fn class_output(source: &str, mut context: NativeCommitContext) -> String {
    context.columns = context.columns.max(20);
    let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
    session
        .commit_with_context_handle(&class_root_batch(1, source), context)
        .assert_value("headless class commit accepted");
    drain_ready_events(&session, 1);
    String::from_utf8(session.drain_output_handle(u32::MAX).assert_value("class output"))
        .assert_value("class output UTF-8")
}

pub(super) fn evidence(feature: &str) -> NativeCapabilityEvidence {
    NativeCapabilityEvidence {
        feature: feature.to_owned(),
        state: String::from("observed"),
        source: String::from("probe"),
        route_generation: String::from("1"),
        recognition: String::from("confirmed"),
        conflict: false,
    }
}

#[test]
pub(super) fn host_route_binding_is_validated_separate_from_native_probe_generation() {
    let session = NativeSession::new_headless_handle();
    assert!(session.native_vector_graphics_evidence_handle().expect("unknown evidence").is_none());
    let malformed = crate::NativeHostRouteWitness {
        route: String::new(),
        route_generation: String::from("4"),
        epoch: String::from("9"),
    };
    session.bind_host_route_witness_handle(Some(malformed)).unwrap_err();
    {
        let state = session.state.lock().expect("session state");
        assert!(state.host_route_witness.is_none());
        assert!(state.native_graphics_evidence.is_none());
    };

    let witness = crate::NativeHostRouteWitness {
        route: String::from("host-route"),
        route_generation: String::from("host-generation-a"),
        epoch: String::from("host-epoch-a"),
    };
    assert!(session.bind_host_route_witness_handle(Some(witness.clone())).expect("bind route"));
    assert!(
        !session
            .bind_host_route_witness_handle(Some(witness.clone()))
            .expect("same binding is a no-op")
    );
    {
        let state = session.state.lock().expect("session state");
        assert_eq!(state.host_route_witness, Some(witness));
        assert_eq!(state.input_parser.session_generation(), 0);
        assert_eq!(state.input_parser.route_generation(), "native-graphics-1");
        assert!(state.native_graphics_evidence.is_none());
    };
    assert!(session.native_vector_graphics_evidence_handle().expect("headless unknown").is_none());

    session.resize_handle(40, 10).expect("resize admission");
    assert!(session.native_vector_graphics_evidence_handle().expect("resized unknown").is_none());
    session.dispose_handle().expect("dispose");
    assert!(session.native_vector_graphics_evidence_handle().expect("closed unknown").is_none());
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
#[test]
pub(super) fn terminal_observation_stays_on_completed_stamp_while_route_and_resize_are_queued() {
    let (session, hook) = session_with_worker_panic(
        WorkerOperationKind::HostRouteBinding,
        WorkerPanicPoint::DuringWake,
    );
    let initial = session
        .terminal_observation_handle()
        .expect("initial observation")
        .expect("worker observation");
    assert!(initial.headless);
    assert_eq!(initial.color_depth, None);
    assert!(!initial.input_is_terminal);
    assert!(!initial.output_is_terminal);
    assert_eq!(initial.host_route, None);
    assert_eq!(initial.host_route_generation, None);
    assert_eq!(initial.host_route_epoch, None);

    let witness = NativeHostRouteWitness {
        route: String::from("ssh"),
        route_generation: String::from("host-generation-a"),
        epoch: String::from("host-epoch-a"),
    };
    assert!(
        session
            .bind_host_route_witness_handle(Some(witness.clone()))
            .expect("route binding admitted")
    );
    hook.entered.wait();
    session.resize_handle(40, 10).expect("resize admitted behind route binding");

    let queued = session
        .terminal_observation_handle()
        .expect("queued observation")
        .expect("last completed observation");
    assert_eq!(queued.columns, initial.columns);
    assert_eq!(queued.rows, initial.rows);
    assert_eq!(queued.host_route, initial.host_route);
    assert_eq!(queued.host_route_generation, initial.host_route_generation);
    assert_eq!(queued.host_route_epoch, initial.host_route_epoch);
    assert_eq!(queued.native_session_generation, initial.native_session_generation);
    assert_eq!(queued.native_route_generation, initial.native_route_generation);
    assert_eq!(queued.resize_generation, initial.resize_generation);
    {
        let state = session.state.lock().expect("session state");
        assert_eq!(state.host_route_witness, Some(witness.clone()));
        assert_eq!((state.frame_columns, state.frame_rows), (40, 10));
    };

    hook.release.wait();
    wait_for_ready_input(&session);
    let current = session
        .terminal_observation_handle()
        .expect("current observation")
        .expect("current worker observation");
    let state = session.state.lock().expect("session state");
    assert_eq!((current.columns, current.rows), (40, 10));
    assert_eq!(current.host_route.as_deref(), Some(witness.route.as_str()));
    assert_eq!(current.host_route_generation.as_deref(), Some(witness.route_generation.as_str()));
    assert_eq!(current.host_route_epoch.as_deref(), Some(witness.epoch.as_str()));
    assert_eq!(
        current.native_session_generation,
        state.input_parser.session_generation().to_string()
    );
    assert_eq!(current.native_route_generation, state.input_parser.route_generation());
    assert_eq!(current.resize_generation, "1");
    assert!(current.headless);
    assert_eq!(current.color_depth, None);
    assert!(!current.input_is_terminal);
    assert!(!current.output_is_terminal);
    drop(state);

    let replacement = NativeSession::new_headless_handle();
    let replacement_observation = replacement
        .terminal_observation_handle()
        .expect("replacement observation")
        .expect("replacement worker observation");
    assert_eq!(replacement_observation.host_route, None);
    assert_eq!(replacement_observation.resize_generation, "0");
    assert!(replacement_observation.headless);
    session.dispose_handle().expect("dispose original session");
    replacement.dispose_handle().expect("dispose replacement session");
}

#[test]
pub(super) fn repeated_host_witness_rebind_does_not_republish_the_first_native_generation() {
    let hook = RenderDelayHook::new();
    let session =
        NativeSession::with_event_limit_and_trusted_graphics_and_render_hook(4, Arc::clone(&hook));
    session.commit_handle(&root_batch(1)).expect("blocking commit accepted");
    hook.entered.wait();

    let route_a = crate::NativeHostRouteWitness {
        route: String::from("route-a"),
        route_generation: String::from("generation-a"),
        epoch: String::from("epoch-a"),
    };
    let route_b = crate::NativeHostRouteWitness {
        route: String::from("route-b"),
        route_generation: String::from("generation-b"),
        epoch: String::from("epoch-b"),
    };
    {
        let mut state = session.state.lock().expect("session state");
        state.input_parser =
            sytui_terminal::InputParser::with_generation(7, "kitty").expect("parser");
        state.terminal_observation.as_mut().expect("observation").headless = false;
    };
    assert!(session.bind_host_route_witness_handle(Some(route_a.clone())).expect("bind route A"));
    assert!(session.bind_host_route_witness_handle(Some(route_b)).expect("bind route B"));
    assert!(
        session.bind_host_route_witness_handle(Some(route_a.clone())).expect("bind route A again")
    );
    {
        let mut state = session.state.lock().expect("session state");
        state.native_graphics_evidence = Some(crate::NativeVectorGraphicsEvidence {
            route: route_a.route.clone(),
            route_generation: route_a.route_generation.clone(),
            epoch: route_a.epoch.clone(),
            native_session_generation: String::from("7"),
            native_route_generation: String::from("native-graphics-1"),
            resize_generation: String::from("0"),
        });
    };
    assert!(session.native_vector_graphics_evidence_handle().expect("stale proof").is_none());

    hook.release.wait();
    let _ = drain_ready_events(&session, 1);
    let bindings_settled = crate::test_wait::wait_until(|| {
        let state = session.state.lock().expect("session state");
        state.work.is_empty() && state.in_flight == 0
    });
    assert!(bindings_settled, "host route bindings did not settle");
    let final_generation = mark_test_terminal_physical(&session);
    assert_eq!(final_generation.route(), "native-graphics-3");

    let evidence = session
        .native_vector_graphics_evidence_handle()
        .expect("current proof")
        .expect("final route A proof");
    assert_eq!(evidence.route, route_a.route);
    assert_eq!(evidence.route_generation, route_a.route_generation);
    assert_eq!(evidence.epoch, route_a.epoch);
    assert_eq!(evidence.native_route_generation, "native-graphics-3");
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn only_a_reply_the_worker_has_not_read_opens_the_graphics_answer_again() {
    let hook = RenderDelayHook::new();
    let session =
        NativeSession::with_event_limit_and_trusted_graphics_and_render_hook(8, Arc::clone(&hook));
    session.commit_handle(&root_batch(1)).expect("blocking commit accepted");
    hook.entered.wait();

    let route = crate::NativeHostRouteWitness {
        route: String::from("route-a"),
        route_generation: String::from("generation-a"),
        epoch: String::from("epoch-a"),
    };
    assert!(session.bind_host_route_witness_handle(Some(route.clone())).expect("bind route"));
    let generation = mark_test_terminal_physical(&session);
    session.state.lock().expect("session state").native_graphics_evidence =
        Some(crate::NativeVectorGraphicsEvidence {
            route: route.route,
            route_generation: route.route_generation,
            epoch: route.epoch,
            native_session_generation: generation.session().to_string(),
            native_route_generation: generation.route().to_owned(),
            resize_generation: String::from("0"),
        });
    let proven = || session.native_vector_graphics_evidence_handle().expect("evidence").is_some();
    assert!(proven());

    // A key, a wheel step, a focus report and a paste.
    for typed in ["j", "\x1b[<65;3;3M", "\x1b[I", "\x1b[200~text\x1b[201~"] {
        assert!(session.feed_input_handle(typed.as_bytes()).expect("input accepted") > 0);
        assert!(proven(), "{typed:?} took the answer back");
    }
    assert!(session.feed_input_handle(b"\x1b_Gi=17;ERR\x1b\\").expect("reply accepted") > 0);
    assert!(!proven(), "an unread reply may be a refusal");

    hook.release.wait();
    session.dispose_handle().expect("dispose");
}

#[test]
pub(super) fn contextual_color_profile_is_applied_by_the_native_encoder() {
    let ansi16 = String::from_utf8(styled_output(Some("ansi16"), Some(false)))
        .expect("native ANSI16 output");
    assert!(ansi16.contains("\x1b[0;31;49m"));

    let monochrome = String::from_utf8(styled_output(Some("ansi16"), Some(true)))
        .expect("native monochrome output");
    assert!(monochrome.contains("\x1b[0m"));
    assert!(!monochrome.contains(";31;"));
}

#[test]
pub(super) fn arbitrary_rgb_style_values_preserve_truecolor_and_lower_to_ansi256() {
    let truecolor = arbitrary_rgb_output("truecolor");
    assert!(truecolor.contains("38;2;18;171;239"));
    assert!(truecolor.contains("48;2;52;86;120"));

    let ansi256 = arbitrary_rgb_output("ansi256");
    assert!(ansi256.contains("38;5;"));
    assert!(ansi256.contains("48;5;"));
    assert!(!ansi256.contains("38;2;"));
    assert!(!ansi256.contains("48;2;"));
}

#[test]
pub(super) fn contextual_color_profile_rejects_unknown_depth_before_admission() {
    let session = NativeSession::with_event_limit(2);
    let mut context = context(1);
    context.color_depth = Some(String::from("indexed"));
    let error = session
        .commit_with_context_handle(&root_batch(1), context)
        .expect_err("unknown color depth must be rejected");
    assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
}

#[test]
pub(super) fn committed_capability_evidence_activates_native_classes() {
    let mut context = context(1);
    context.columns = 800;
    context.color_depth = Some(String::from("truecolor"));
    context.capability_snapshot = Some(NativeCapabilitySnapshot {
        route: Some(String::from("local")),
        route_generation: String::from("1"),
        evidence: vec![evidence("media")],
    });
    let output = class_output("media:bg-red", context);
    assert!(
        output.contains("48;2;128;0;0"),
        "media variant did not publish background: {output:?}"
    );
}

#[test]
pub(super) fn native_responsive_classes_use_the_committed_viewport_and_fail_closed_without_state() {
    let output = class_output("sm:text-red", context(1));
    assert!(
        !output.contains("38;2;128;0;0"),
        "responsive class activated without viewport: {output:?}"
    );

    let mut wide = context(1);
    wide.columns = 800;
    wide.color_depth = Some(String::from("truecolor"));
    let output = class_output("sm:text-red", wide);
    assert!(
        output.contains("38;2;128;0;0"),
        "responsive class ignored committed viewport: {output:?}"
    );

    let output = class_output("hover:text-red", context(1));
    assert!(
        !output.contains("38;2;128;0;0"),
        "local hover activated without state evidence: {output:?}"
    );

    let mut global_feature = context(1);
    global_feature.color_depth = Some(String::from("truecolor"));
    global_feature.capability_snapshot = Some(NativeCapabilitySnapshot {
        route: Some(String::from("local")),
        route_generation: String::from("1"),
        evidence: vec![evidence("focus")],
    });
    let output = class_output("focus:text-red", global_feature);
    assert!(
        !output.contains("38;2;128;0;0"),
        "session-wide capability evidence activated node-local focus: {output:?}"
    );
}

#[test]
pub(super) fn node_local_style_state_re_evaluates_unchanged_classes_on_false_transition() {
    let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
    let mut focused = context(1);
    focused.color_depth = Some(String::from("truecolor"));
    let mut focused_state = style_state(2, 1, Some(true));
    focused_state.data_states = Some(vec![NativeStyleDataState {
        key: String::from("state"),
        value: String::from("open"),
    }]);
    focused.style_states = Some(vec![focused_state]);
    session
        .commit_with_context_handle(
            &class_root_batch(1, r"focus:text-red data-\[state\=open\]:bg-red"),
            focused,
        )
        .expect("focused class commit accepted");
    drain_ready_events(&session, 1);
    let focused_output =
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("focused output"))
            .expect("focused output UTF-8");
    assert!(focused_output.contains("38;2;128;0;0"));
    assert!(focused_output.contains("48;2;128;0;0"));

    let mut unfocused = context(2);
    unfocused.color_depth = Some(String::from("truecolor"));
    let mut unfocused_state = style_state(2, 1, Some(false));
    unfocused_state.data_states = Some(vec![NativeStyleDataState {
        key: String::from("state"),
        value: String::from("closed"),
    }]);
    unfocused.style_states = Some(vec![unfocused_state]);
    session
        .commit_with_context_handle(&empty_commit_batch(2), unfocused)
        .expect("unfocused class commit accepted");
    drain_ready_events(&session, 1);
    let unfocused_output =
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("unfocused output"))
            .expect("unfocused output UTF-8");
    assert!(!unfocused_output.contains("38;2;128;0;0"));
    assert!(!unfocused_output.contains("48;2;128;0;0"));
}

pub(super) fn program_fixture(index: u32) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join(format!("../../packages/sytui/test/fixtures/tailwind-records/{index:02}.json"));
    let text = std::fs::read_to_string(path).assert_value("fixture");
    let hex = text
        .split("\"wireHex\"")
        .nth(1)
        .and_then(|rest| rest.split('"').nth(1))
        .assert_value("wire hex");
    (0..hex.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&hex[at..at + 2], 16).assert_value("hex digit"))
        .collect()
}

#[test]
pub(super) fn official_programs_follow_commit_evidence_and_report_diagnostics_once() {
    let session = NativeSession::with_event_limit_and_mode(4, NativeTerminalMode::Headless);
    let batch = |transaction: u64, operations: Vec<Mutation>| {
        let mut operations = operations;
        operations.push(Mutation::Commit {
            transaction: TransactionId::new(transaction).expect("transaction"),
        });
        MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations)
            .assert_value("batch")
            .encode()
            .assert_value("batch bytes")
    };
    let hover_context = |transaction: u64, hover: bool| {
        let mut context = context(transaction);
        context.color_depth = Some(String::from("truecolor"));
        context.hover_capable = Some(true);
        context.dark = Some(false);
        context.reduced_motion = Some(true);
        let mut state = style_state(2, 1, None);
        state.hover = Some(hover);
        state.aria = Some(vec![NativeStyleDataState {
            key: String::from("selected"),
            value: String::from("true"),
        }]);
        state.groups = Some(vec![String::new()]);
        state.container = Some(crate::NativeStyleContainer { name: String::from("card") });
        context.style_states = Some(vec![state]);
        context
    };
    session
        .commit_with_context_handle(
            &batch(
                1,
                vec![
                    Mutation::CreateRoot { handle: handle(1) },
                    Mutation::CreateView { handle: handle(2), parent: handle(1) },
                    Mutation::CreateText { handle: handle(3), parent: handle(2), text: text("hi") },
                    Mutation::RegisterPrograms {
                        packets: vec![program_fixture(25), program_fixture(16)],
                    },
                    Mutation::AttachPrograms {
                        handle: handle(2),
                        program_ids: vec![27, 18],
                        theme_scope_id: 0,
                    },
                ],
            ),
            hover_context(1, true),
        )
        .expect("program commit accepted");
    let events = drain_ready_events(&session, 1);
    // The motion evaluator owns `transition-none`, so nothing is left unretained.
    assert!(events[0].style_diagnostics.is_none(), "{:?}", events[0].style_diagnostics);
    let hovered = String::from_utf8(session.drain_output_handle(u32::MAX).expect("hover output"))
        .expect("UTF-8");
    assert!(hovered.contains("48;2;251;44;54"), "hover:bg-red-500 paints: {hovered:?}");

    session
        .commit_with_context_handle(&empty_commit_batch(2), hover_context(2, false))
        .expect("unhover commit accepted");
    let events = drain_ready_events(&session, 1);
    assert!(events[0].style_diagnostics.is_none(), "each diagnostic is reported once");
    let plain =
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("output")).expect("UTF-8");
    assert!(!plain.contains("48;2;251;44;54"), "background leaves with hover: {plain:?}");
}

#[test]
pub(super) fn node_local_data_state_admission_is_bounded_and_unique() {
    let oversized = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
    let mut oversized_context = context(1);
    let mut oversized_state = style_state(2, 1, None);
    oversized_state.data_states = Some(
        (0..=sytui_engine::MAX_STYLE_DATA_STATE_ENTRIES)
            .map(|index| NativeStyleDataState {
                key: format!("k{index}"),
                value: String::from("v"),
            })
            .collect(),
    );
    oversized_context.style_states = Some(vec![oversized_state]);
    let error = oversized
        .commit_with_context_handle(&class_root_batch(1, "bg-red"), oversized_context)
        .expect_err("33 data-state entries must be rejected");
    assert_eq!(error.kind(), BindingErrorKind::InvalidInput);

    let duplicate = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
    let mut duplicate_context = context(1);
    let mut duplicate_state = style_state(2, 1, None);
    let mut data_states = (0..(sytui_engine::MAX_STYLE_DATA_STATE_ENTRIES - 1))
        .map(|index| NativeStyleDataState { key: format!("k{index}"), value: String::from("v") })
        .collect::<Vec<_>>();
    data_states
        .push(NativeStyleDataState { key: String::from("k0"), value: String::from("replacement") });
    duplicate_state.data_states = Some(data_states);
    duplicate_context.style_states = Some(vec![duplicate_state]);
    let error = duplicate
        .commit_with_context_handle(&class_root_batch(1, "bg-red"), duplicate_context)
        .expect_err("duplicate data-state keys must be rejected");
    assert_eq!(error.kind(), BindingErrorKind::InvalidInput);
}

fn relationship_context(transaction: u64, hover: bool, state: &str) -> crate::NativeCommitContext {
    let mut context = context(transaction);
    context.color_depth = Some(String::from("truecolor"));
    context.modes = Some(NativeTerminalModes {
        alternate_screen: false,
        bracketed_paste: false,
        cursor: false,
        mouse: true,
    });
    let mut target = style_state(2, 1, None);
    target.hover = Some(hover);
    target.data_states =
        Some(vec![NativeStyleDataState { key: String::from("state"), value: String::from(state) }]);
    context.style_states = Some(vec![target, style_state(3, 1, Some(hover))]);
    context
}

#[test]
pub(super) fn node_local_relationship_state_is_evaluated_for_multiple_nodes() {
    let session = NativeSession::with_event_limit_and_mode(2, NativeTerminalMode::Headless);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            Mutation::CreateView { handle: handle(3), parent: handle(2) },
            Mutation::CreateText { handle: handle(4), parent: handle(2), text: text("target") },
            Mutation::SetStyleClasses {
                handle: handle(4),
                source: text(
                    r"group-hover:bg-red group-data-\[state\=open\]:bg-blue peer-focus:text-blue",
                ),
            },
            Mutation::Append { parent: handle(1), child: handle(2) },
            Mutation::Append { parent: handle(2), child: handle(3) },
            Mutation::Append { parent: handle(2), child: handle(4) },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("relationship batch")
    .encode()
    .expect("encoded relationship batch");
    let initial_context = relationship_context(1, true, "open");
    session
        .commit_with_context_handle(&batch, initial_context)
        .expect("relationship commit accepted");
    drain_ready_events(&session, 1);
    let output =
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("relationship output"))
            .expect("relationship output UTF-8");
    assert!(output.contains("48;2;0;0;128"));
    assert!(output.contains("38;2;0;0;128"));

    let cleared = relationship_context(2, false, "closed");
    session
        .commit_with_context_handle(&empty_commit_batch(2), cleared)
        .expect("relationship false commit accepted");
    drain_ready_events(&session, 1);
    let cleared_output =
        String::from_utf8(session.drain_output_handle(u32::MAX).expect("cleared output"))
            .expect("cleared output UTF-8");
    assert!(!cleared_output.contains("48;2;0;0;128"));
    assert!(!cleared_output.contains("38;2;0;0;128"));
}

#[test]
pub(super) fn contextual_unicode_profile_is_applied_by_the_native_frame_pipeline() {
    let decoded = MutationBatch::decode(&ambiguous_root_batch(1)).expect("decode ambiguous batch");
    let Mutation::CreateText { text, .. } = &decoded.operations()[1] else {
        panic!("expected ambiguous text mutation");
    };
    assert_eq!(text.as_str(), "·");
    let narrow = NativeSession::with_event_limit(2);
    narrow
        .commit_with_context_handle(&ambiguous_root_batch(1), context(1))
        .expect("narrow Unicode commit accepted");
    let narrow_event = drain_ready_events(&narrow, 1);
    let narrow_span = narrow_event[0]
        .applied
        .as_ref()
        .expect("narrow applied frame")
        .native_frame
        .spans
        .first()
        .expect("narrow text span");

    let wide = NativeSession::with_event_limit(2);
    let mut wide_context = context(1);
    wide_context.unicode_profile = Some(String::from("sytui-unicode-17-cjk-wide-v1"));
    wide.commit_with_context_handle(&ambiguous_root_batch(1), wide_context)
        .expect("wide Unicode commit accepted");
    let wide_event = drain_ready_events(&wide, 1);
    let wide_span = wide_event[0]
        .applied
        .as_ref()
        .expect("wide applied frame")
        .native_frame
        .spans
        .first()
        .expect("wide text span");

    assert_eq!(
        narrow_event[0]
            .applied
            .as_ref()
            .expect("narrow applied frame")
            .native_frame
            .unicode_profile,
        "sytui-unicode-17-narrow-v1"
    );
    assert_eq!(
        wide_event[0].applied.as_ref().expect("wide applied frame").native_frame.unicode_profile,
        "sytui-unicode-17-cjk-wide-v1"
    );
    assert_eq!(narrow_span.width, 1);
    assert_eq!(wide_span.width, 2);
}

#[test]
pub(super) fn contextual_unicode_profile_rejects_unknown_profile_before_admission() {
    let session = NativeSession::with_event_limit(2);
    let mut context = context(1);
    context.unicode_profile = Some(String::from("sytui-unicode-18-narrow-v1"));
    let error = session
        .commit_with_context_handle(&root_batch(1), context)
        .expect_err("unknown Unicode profile must be rejected");

    assert_eq!(error.kind(), crate::BindingErrorKind::InvalidInput);
    assert_eq!(session.pending_events_handle().expect("pending event query"), 0);
}
