use super::*;

/// Drive one static stage through the real coordinator with a scripted reply payload.
fn static_stage(
    probe: &mut KittyStaticProbe,
    coordinator: &mut ProbeReplyCoordinator,
    at_ms: u64,
    reply: Option<&str>,
) -> String {
    let request = probe.next_request().expect("encode stage").expect("stage due");
    let start = coordinator.start(request.spec, &request.query, at_ms).expect("admit stage");
    probe.bind(&start).expect("bind stage");
    let query = String::from_utf8(request.query).expect("ascii query");
    // A frame edit is answered under its frame number, every other stage under its placement.
    let reply_to = if query.contains("\x1b_Ga=f,") {
        String::from("r=1")
    } else {
        let placement = query
            .rsplit("\x1b_G")
            .next()
            .and_then(|command| {
                command.split([',', ';', '\x1b']).find_map(|field| field.strip_prefix("p="))
            })
            .expect("stage placement id");
        format!("p={placement}")
    };
    let events = match reply {
        Some(payload) => coordinator
            .receive(
                record(
                    0,
                    "0",
                    InputEvent::Reply {
                        kind: InputReplyKind::Apc,
                        command: format!("Gi={},{reply_to}", probe.image_id().get()),
                        payload: payload.to_owned(),
                    },
                ),
                at_ms + 1,
            )
            .expect("dispatch reply"),
        None => coordinator.poll(at_ms + 1_501).expect("timeout"),
    };
    for event in &events {
        probe.apply_event(event);
    }
    query
}

fn static_coordinator() -> ProbeReplyCoordinator {
    ProbeReplyCoordinator::new(ProbeLimits::DEFAULT).expect("coordinator")
}

fn state(probe: &KittyStaticProbe, feature: KittyStaticFeature) -> CapabilityEvidence {
    probe.profile().evidence(feature).state
}

#[test]
fn static_probe_proves_every_feature_only_from_observed_replies() {
    let mut coordinator = static_coordinator();
    let generation = ProbeGeneration::default();
    let mut probe = KittyStaticProbe::new(generation.clone()).expect("static probe");
    let id = probe.image_id().get();
    assert!(!probe.image_resident(), "nothing is transmitted yet");
    let display = static_stage(&mut probe, &mut coordinator, 0, Some("OK"));
    assert!(probe.image_resident(), "the image stays on the terminal until cleanup");
    assert!(display.starts_with("\x1b_Ga=T,q=1,f=32,t=d,s=1,v=1,i="), "{display}");
    for field in [
        format!("i={id}"),
        String::from("p=1"),
        String::from("x=0"),
        String::from("y=0"),
        String::from("w=1"),
        String::from("h=1"),
        String::from("X=1"),
        String::from("Y=1"),
        String::from("c=1"),
        String::from("r=1"),
        String::from("z=-1"),
        String::from("C=1"),
    ] {
        assert!(display.contains(&field), "{field} missing from {display}");
    }
    assert!(display.contains(";AAAAAA==\x1b\\\x1b_Ga=p,"), "{display}");
    assert!(display.contains("p=2") && display.contains("z=1"), "{display}");
    assert!(probe.profile().supports_base(&generation));
    assert!(!probe.is_complete(), "cleanup remains unproven");
    assert_eq!(probe.frame_edit().state, CapabilityEvidence::Unknown);
    let edit = static_stage(&mut probe, &mut coordinator, 10, Some("OK"));
    assert!(edit.starts_with("\x1b_Ga=f,f=32,t=d,s=1,v=1,i="), "{edit}");
    for field in [format!("i={id}"), "x=0".into(), "y=0".into(), "r=1".into(), "X=1".into()] {
        assert!(edit.contains(&field), "{field} missing from {edit}");
    }
    assert!(edit.contains(";AAAAAA==\x1b\\"), "{edit}");
    assert_eq!(probe.frame_edit().state, CapabilityEvidence::Supported);
    assert!(!probe.is_complete(), "cleanup remains unproven");
    let cleanup = static_stage(&mut probe, &mut coordinator, 20, Some("ENOENT:image not found"));
    assert!(cleanup.starts_with(&format!("\x1b_Ga=d,q=2,i={id},d=I\x1b\\")), "{cleanup}");
    assert!(cleanup.contains("p=3"), "{cleanup}");
    assert!(probe.is_finished());
    assert!(probe.is_complete());
    assert_eq!(probe.cleanup_bytes(), None, "the verified delete released the image");
    assert!(!probe.image_resident());
}

#[test]
fn static_probe_failures_stay_unknown_or_unsupported_and_keep_cleanup_owed() {
    let generation = ProbeGeneration::default();

    // A refused display is unsupported and still owes the silent delete.
    let mut coordinator = static_coordinator();
    let mut refused = KittyStaticProbe::new(generation.clone()).expect("probe");
    static_stage(&mut refused, &mut coordinator, 0, Some("EINVAL:bad placement"));
    assert!(refused.is_finished() && !refused.is_complete());
    assert_eq!(state(&refused, KittyStaticFeature::Placement), CapabilityEvidence::Unsupported);
    assert!(refused.cleanup_bytes().is_some());

    // Quiet terminal: every feature stays unknown and the image is still owed a delete.
    let mut coordinator = static_coordinator();
    let mut quiet = KittyStaticProbe::new(generation.clone()).expect("probe");
    static_stage(&mut quiet, &mut coordinator, 0, None);
    assert!(quiet.is_finished() && !quiet.is_complete());
    assert_eq!(state(&quiet, KittyStaticFeature::Placement), CapabilityEvidence::Unknown);
    assert_eq!(state(&quiet, KittyStaticFeature::Cleanup), CapabilityEvidence::Unknown);
    assert!(quiet.cleanup_bytes().is_some());

    // A placement that still succeeds after the delete proves cleanup did not work.
    let mut coordinator = static_coordinator();
    let mut sticky = KittyStaticProbe::new(generation).expect("probe");
    for (at, reply) in [(0, "OK"), (5, "OK"), (10, "OK")] {
        static_stage(&mut sticky, &mut coordinator, at, Some(reply));
    }
    assert!(sticky.is_finished() && !sticky.is_complete());
    assert_eq!(state(&sticky, KittyStaticFeature::Cleanup), CapabilityEvidence::Unsupported);
    assert!(sticky.cleanup_bytes().is_some(), "a surviving image must still be deleted");
}

#[test]
fn static_probe_ignores_foreign_and_stale_events() {
    let mut coordinator = static_coordinator();
    let generation = ProbeGeneration::default();
    let mut probe = KittyStaticProbe::new(generation.clone()).expect("probe");
    let request = probe.next_request().expect("encode").expect("due");
    let start = coordinator.start(request.spec, &request.query, 0).expect("admit");
    probe.bind(&start).expect("bind");
    assert!(probe.next_request().expect("encode").is_none(), "one stage at a time");
    probe.apply_event(&ProbeEvent::Completed {
        token: start.token,
        name: String::from("graphics.kitty"),
        generation,
        payload: String::from("OK"),
    });
    probe.apply_event(&ProbeEvent::Completed {
        token: start.token,
        name: String::from("graphics.kitty.static"),
        generation: ProbeGeneration::new(4, "route-b").expect("generation"),
        payload: String::from("OK"),
    });
    assert!(probe.is_pending());
    assert_eq!(state(&probe, KittyStaticFeature::RgbaFormat), CapabilityEvidence::Unknown);
}

/// Settle the display, frame-edit and cleanup stages the way a healthy local terminal does.
fn settle_static_stages(probe: &mut KittyStaticProbe, coordinator: &mut ProbeReplyCoordinator) {
    static_stage(probe, coordinator, 0, Some("OK"));
    static_stage(probe, coordinator, 10, Some("OK"));
    static_stage(probe, coordinator, 20, Some("ENOENT:image not found"));
}

#[test]
fn a_terminal_that_refuses_or_ignores_frame_edits_still_completes_the_static_proof() {
    for (reply, expected) in [
        (Some("EINVAL:animation is not supported"), CapabilityEvidence::Unsupported),
        (None, CapabilityEvidence::Unknown),
    ] {
        let mut coordinator = static_coordinator();
        let mut probe = KittyStaticProbe::new(ProbeGeneration::default()).expect("probe");
        static_stage(&mut probe, &mut coordinator, 0, Some("OK"));
        static_stage(&mut probe, &mut coordinator, 10, reply);
        assert_eq!(probe.frame_edit().state, expected, "{reply:?}");
        static_stage(&mut probe, &mut coordinator, 1_600, Some("ENOENT:image not found"));
        assert!(probe.is_finished() && probe.is_complete(), "{reply:?}");
    }
}

/// Issue the temporary-file stage and answer it; returns the query and the file path.
fn temp_file_stage(
    probe: &mut KittyStaticProbe,
    coordinator: &mut ProbeReplyCoordinator,
    reply: Option<&str>,
    terminal_consumes: bool,
) -> (String, std::path::PathBuf) {
    let request = probe.next_request().expect("encode stage").expect("temp-file stage due");
    let start = coordinator.start(request.spec, &request.query, 40).expect("admit stage");
    probe.bind(&start).expect("bind stage");
    let path = probe.temp_file_object.as_ref().expect("file created").path().to_owned();
    if terminal_consumes {
        // A real terminal reads the file and then deletes it.
        assert_eq!(std::fs::read(&path).expect("terminal reads"), [0; 4]);
        std::fs::remove_file(&path).expect("terminal delete");
    }
    let events = match reply {
        Some(payload) => coordinator
            .receive(
                record(
                    0,
                    "0",
                    InputEvent::Reply {
                        kind: InputReplyKind::Apc,
                        command: format!("Gi={}", probe.image_id().get()),
                        payload: payload.to_owned(),
                    },
                ),
                41,
            )
            .expect("dispatch reply"),
        None => coordinator.poll(40 + 1_501).expect("timeout"),
    };
    for event in &events {
        probe.apply_event(event);
    }
    (String::from_utf8(request.query).expect("ascii query"), path)
}

#[test]
fn temp_file_stage_queries_t_t_and_proves_only_from_an_ok_reply() {
    let mut coordinator = static_coordinator();
    let mut probe =
        KittyStaticProbe::new(ProbeGeneration::default()).expect("probe").with_temp_file();
    settle_static_stages(&mut probe, &mut coordinator);
    assert!(!probe.is_finished(), "the temp-file stage follows cleanup");
    assert_eq!(probe.temp_file().state, CapabilityEvidence::Unknown);

    let (query, path) = temp_file_stage(&mut probe, &mut coordinator, Some("OK"), true);
    let id = probe.image_id().get();
    assert!(query.starts_with(&format!("\x1b_Ga=q,f=32,t=t,s=1,v=1,i={id};")), "{query}");
    assert!(path.to_string_lossy().contains("tty-graphics-protocol"));
    let mut encoded = Vec::new();
    crate::kitty_framing::encode_base64(path.to_string_lossy().as_bytes(), &mut encoded);
    assert!(query.contains(&String::from_utf8(encoded).expect("base64")), "{query}");
    assert!(query.ends_with("\x1b\\\x1b[c"), "{query:?}");
    assert!(probe.is_finished());
    assert_eq!(probe.temp_file().state, CapabilityEvidence::Supported);
    assert!(probe.is_complete(), "the static proof is unaffected");
    assert!(!path.exists());
}

#[test]
fn temp_file_failures_never_enable_and_always_remove_the_file() {
    for (reply, expected) in [
        (Some("EINVAL:bad transmission"), CapabilityEvidence::Unsupported),
        (Some("EBADF:not a temporary directory"), CapabilityEvidence::Unsupported),
        (None, CapabilityEvidence::Unknown),
    ] {
        let mut coordinator = static_coordinator();
        let mut probe =
            KittyStaticProbe::new(ProbeGeneration::default()).expect("probe").with_temp_file();
        settle_static_stages(&mut probe, &mut coordinator);
        let (_, path) = temp_file_stage(&mut probe, &mut coordinator, reply, false);
        assert!(probe.is_finished());
        assert_eq!(probe.temp_file().state, expected, "{reply:?}");
        assert!(!path.exists(), "an unread file must not outlive the probe: {reply:?}");
        assert!(probe.is_complete(), "temp files never gate the static proof");
    }
}

#[test]
fn temp_file_is_not_probed_unless_requested_and_abandon_removes_it() {
    let mut coordinator = static_coordinator();
    let mut plain = KittyStaticProbe::new(ProbeGeneration::default()).expect("probe");
    settle_static_stages(&mut plain, &mut coordinator);
    assert!(plain.is_finished() && plain.temp_file_object.is_none());
    assert_eq!(plain.temp_file().state, CapabilityEvidence::Unknown);

    let mut coordinator = static_coordinator();
    let mut probe =
        KittyStaticProbe::new(ProbeGeneration::default()).expect("probe").with_temp_file();
    settle_static_stages(&mut probe, &mut coordinator);
    probe.next_request().expect("encode").expect("stage due");
    let path = probe.temp_file_object.as_ref().expect("file").path().to_owned();
    assert!(path.exists());
    probe.abandon();
    assert!(!path.exists());
}

#[test]
fn a_static_stage_waits_longer_only_over_a_slow_measured_link() {
    assert_eq!(kitty_static_probe_deadline_ms(0), 1_500);
    assert_eq!(kitty_static_probe_deadline_ms(200), 1_500);
    assert_eq!(kitty_static_probe_deadline_ms(1_000), 2_000);
    assert_eq!(kitty_static_probe_deadline_ms(3_000), 5_000);
    assert_eq!(kitty_static_probe_deadline_ms(u64::MAX), 5_000);
}

/// Ask the display stage and end it the way `end` says, then return the next request, if any.
fn after_display_stage(
    probe: &mut KittyStaticProbe,
    coordinator: &mut ProbeReplyCoordinator,
    end: impl FnOnce(&mut ProbeReplyCoordinator, ProbeToken) -> Vec<ProbeEvent>,
) -> Option<KittyStaticProbeRequest> {
    let request = probe.next_request().expect("encode").expect("stage due");
    let start = coordinator.start(request.spec, &request.query, 0).expect("admit");
    probe.bind(&start).expect("bind");
    for event in &end(coordinator, start.token) {
        probe.apply_event(event);
    }
    probe.next_request().expect("encode")
}

fn silence(coordinator: &mut ProbeReplyCoordinator, token: ProbeToken) -> Vec<ProbeEvent> {
    vec![coordinator.cancel(token).expect("cancel")]
}

fn wezterm_probe(columns: u16, rows: u16, version: &str) -> KittyStaticProbe {
    KittyStaticProbe::new(ProbeGeneration::default())
        .expect("probe")
        .with_cursor_proof(Some(version), TerminalSize { columns, rows })
}

#[test]
fn only_true_silence_from_a_named_terminal_in_a_large_window_starts_the_cursor_proof() {
    let asks_cursor = |request: Option<KittyStaticProbeRequest>| {
        request
            .is_some_and(|request| String::from_utf8_lossy(&request.query).contains("\x1b[6n\x1b8"))
    };
    let ask = |mut probe: KittyStaticProbe| {
        asks_cursor(after_display_stage(&mut probe, &mut static_coordinator(), silence))
    };
    assert!(ask(wezterm_probe(20, 10, "WezTerm 20240203")));
    assert!(!ask(wezterm_probe(19, 10, "WezTerm 20240203")));
    assert!(!ask(wezterm_probe(80, 5, "WezTerm 20240203")));
    assert!(!ask(wezterm_probe(80, 24, "Konsole 24.12")));
    assert!(!ask(KittyStaticProbe::new(ProbeGeneration::default()).expect("probe")));
    // A deadline passing may be a slow terminal, whose refusals must still be heard.
    let mut late = wezterm_probe(80, 24, "WezTerm 20240203");
    let query = after_display_stage(&mut late, &mut static_coordinator(), |coordinator, _| {
        coordinator.poll(1_501).expect("timeout")
    });
    assert!(query.is_none());
    assert!(!late.replies_silent());
}

#[test]
fn the_cursor_proof_passes_only_on_the_exact_positions() {
    // The row and column each stage starts from are in its query.
    let start_of = |query: &str| {
        let (row, column) = query
            .strip_prefix("\x1b7\x1b[")
            .and_then(|rest| rest.split_once('H'))
            .and_then(|(position, _)| position.split_once(';'))
            .expect("known cell");
        (row.parse::<u16>().expect("row"), column.parse::<u16>().expect("column"))
    };
    let report = |coordinator: &mut ProbeReplyCoordinator, position: (u16, u16), at_ms: u64| {
        let reply = InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: CURSOR_POSITION_REPLY_COMMAND.to_owned(),
            payload: format!("{};{}", position.0, position.1),
        };
        coordinator.receive(record(0, "0", reply), at_ms).expect("report")
    };
    let proof = |moved: (u16, u16)| {
        let mut coordinator = static_coordinator();
        let mut probe = wezterm_probe(80, 24, "WezTerm 20240203");
        let request =
            after_display_stage(&mut probe, &mut coordinator, silence).expect("cursor stage");
        let (row, column) = start_of(std::str::from_utf8(&request.query).expect("ascii"));
        let start = coordinator.start(request.spec, &request.query, 0).expect("admit");
        probe.bind(&start).expect("bind");
        for event in &report(&mut coordinator, (row + moved.0, column + moved.1), 1) {
            probe.apply_event(event);
        }
        let Some(request) = probe.next_request().expect("encode") else { return probe };
        let cleanup = String::from_utf8(request.query.clone()).expect("ascii");
        let start = coordinator.start(request.spec, &request.query, 20).expect("admit");
        probe.bind(&start).expect("bind");
        for event in &report(&mut coordinator, start_of(&cleanup), 21) {
            probe.apply_event(event);
        }
        probe
    };
    let proven = proof((2, 8));
    assert!(proven.is_complete() && proven.replies_silent());
    assert!(!proven.image_resident());
    // A terminal that moved the cursor for one placement only, or not at all.
    for moved in [(1, 4), (0, 0)] {
        let refused = proof(moved);
        assert!(!refused.is_complete() && !refused.replies_silent(), "{moved:?}");
    }
}
