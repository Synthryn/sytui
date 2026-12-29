use super::{prelude::*, support::*};
use sytui_protocol::{StyleGradientStop, StyleGradientValue, StylePaintColor};

fn gradient(stops: usize) -> PropertyValue {
    PropertyValue::Gradient(Some(
        StyleGradientValue::new(vec![
            StyleGradientStop::new(0, StylePaintColor::TerminalDefault)
                .assert_value("stop");
            stops
        ])
        .assert_value("gradient"),
    ))
}

fn style(node: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle {
        handle: node,
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).assert_value("name"),
        value,
    }
}

fn root_gradient() -> Vec<u8> {
    wire(
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(handle(1), "width", PropertyValue::Integer(4)),
            style(handle(1), "height", PropertyValue::Integer(2)),
            style(handle(1), "gradient", gradient(2)),
        ],
    )
}

fn map_charge(stops: usize) -> usize {
    2 * (1024
        + core::mem::size_of::<(String, PropertyValue)>()
        + 8
        + stops * core::mem::size_of::<StyleGradientStop>())
}

pub(super) fn settled(session: &NativeSession) {
    let completed = crate::test_wait::wait_until(|| {
        let state = session.state.lock().assert_value("state");
        state.rich_execution_bytes == 0 && state.rich_queued_bytes == 0
    });
    assert!(completed, "rich execution ownership did not retire");
}

#[test]
fn rendered_rich_owners_retire_on_none_removal_and_disposal() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    session.commit_handle(&root_gradient()).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    settled(&session);
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, map_charge(2));
    session
        .commit_handle(&wire(2, vec![style(handle(1), "gradient", PropertyValue::Gradient(None))]))
        .assert_value("none");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    settled(&session);
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, map_charge(0));
    session
        .commit_handle(&wire(
            3,
            vec![Mutation::RemoveStyle {
                handle: handle(1),
                name: BoundedText::try_from_str("gradient", MAX_TEXT_BYTES).assert_value("name"),
            }],
        ))
        .assert_value("remove");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "3");
    settled(&session);
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, 0);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn live_presented_and_internal_clone_overlap_refuses_then_fits_under_the_default_limit() {
    let session = NativeSession::with_event_limit(4);
    let mut operations = vec![Mutation::CreateRoot { handle: handle(1) }];
    for node in 2..=301 {
        operations.push(Mutation::CreateView { handle: handle(node), parent: handle(1) });
        operations.push(style(handle(node), "gradient", gradient(256)));
    }
    session.commit_handle(&wire(1, operations)).assert_value("initial admission");
    assert_eq!(drain_ready_events(&session, 1)[0].node_count, 301);
    settled(&session);
    let expected = 300 * map_charge(256);
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, expected);
    // Room for the presented state plus half again, so the candidate clone cannot coexist.
    session.state.lock().assert_value("state").maximum_resident_work_bytes =
        expected + expected / 2;
    session.commit_handle(&batch(2)).assert_value("queue admission fits");
    wait_for_ready_events(&session);
    let error = session
        .drain_events_handle(1)
        .expect_err("simultaneous internal clone exceeds shared limit");
    assert!(error.message().contains("shared resident limit"));
    settled(&session);
    assert_eq!(session.last_frame_revision_handle().assert_value("revision"), Some(1));
    let state = session.state.lock().assert_value("state");
    assert_eq!(state.rich_presented_bytes, expected);
    assert_eq!(state.rich_discarded_bytes, 0);
    assert_eq!(state.rich_execution_bytes, 0);
    assert_eq!(state.rich_queued_bytes, 0);
    drop(state);
    session.state.lock().assert_value("state").maximum_resident_work_bytes =
        crate::session::DEFAULT_RESIDENT_WORK_BYTES;
    session.commit_handle(&batch(3)).assert_value("default limit admits the overlap");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "3");
    settled(&session);
    session.dispose_handle().assert_value("dispose");
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, 0);
}

#[test]
fn many_rounded_gradient_nodes_commit_across_the_queue_bound_without_failure() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let mut transaction = 0;
    let mut nodes = 1;
    for batch_index in 0..7_u32 {
        let mut operations = Vec::new();
        if batch_index == 0 {
            operations.push(Mutation::CreateRoot { handle: handle(1) });
        }
        for _ in 0..100 {
            nodes += 1;
            let node = handle(nodes);
            operations.push(Mutation::CreateView { handle: node, parent: handle(1) });
            operations.push(style(node, "width", PropertyValue::Integer(6)));
            operations.push(style(node, "height", PropertyValue::Integer(3)));
            operations.push(style(node, "radius", PropertyValue::Integer(1)));
            operations.push(style(node, "gradient", gradient(2)));
        }
        transaction += 1;
        session.commit_handle(&wire(transaction, operations)).assert_value("commit admitted");
        let events = drain_ready_events(&session, 1);
        assert_eq!(events[0].transaction, transaction.to_string());
        settled(&session);
    }
    let state = session.state.lock().assert_value("state");
    assert!(state.worker_failure.is_none());
    assert!(
        state.rich_presented_bytes > state.maximum_pending_work_bytes / 4,
        "the scene must be large enough to pressure the shared limit"
    );
    drop(state);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn rich_conversion_quota_refusal_is_not_a_successful_cell_fallback() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let bytes = root_gradient();
    // Five operations; the rich property uses kind/presence/count plus two default stops.
    let queued = core::mem::size_of::<crate::session::PendingCommit>()
        + 5 * core::mem::size_of::<Mutation>()
        + bytes.len()
        - 10
        + 2 * core::mem::size_of::<StyleGradientStop>();
    let conversion = 2 * core::mem::size_of::<sytui_engine::GradientStop>();
    session.state.lock().assert_value("state").maximum_resident_work_bytes =
        queued + map_charge(2) + conversion - 1;
    session.commit_handle(&bytes).assert_value("wire and retained maps fit");
    wait_for_ready_events(&session);
    let error = session.drain_events_handle(1).expect_err("conversion refuses before allocation");
    assert!(error.message().contains("native frame assembly failed"));
    assert!(error.message().contains("shared resident limit"));
    settled(&session);
    assert_eq!(session.last_frame_revision_handle().assert_value("revision"), None);
    assert_eq!(session.pending_output_handle().assert_value("output"), 0);
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, 0);
    session.dispose_handle().assert_value("dispose");
}

/// Rounded RGB gradient card that uploads and places Kitty graphics.
fn rounded_gradient_card() -> Vec<u8> {
    let rgb = |red, green, blue| StylePaintColor::Rgba { red, green, blue, alpha: 255 };
    wire(
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            style(handle(2), "width", PropertyValue::Integer(6)),
            style(handle(2), "height", PropertyValue::Integer(3)),
            style(handle(2), "radius", PropertyValue::Integer(1)),
            style(
                handle(2),
                "gradient",
                PropertyValue::Gradient(Some(
                    StyleGradientValue::new(vec![
                        StyleGradientStop::new(0, rgb(30, 60, 200)).assert_value("start"),
                        StyleGradientStop::new(10_000, rgb(200, 40, 120)).assert_value("end"),
                    ])
                    .assert_value("gradient"),
                )),
            ),
        ],
    )
}

/// Commits the card, refusing rich reservation number `refused` (if any) once, and returns
/// the number of reservations requested with the terminal output.
fn card_output_refusing(refused: Option<usize>) -> (usize, String) {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    session.state.lock().assert_value("state").refuse_rich_reserve_call = refused;
    session.commit_handle(&rounded_gradient_card()).assert_value("admit");
    wait_for_ready_events(&session);
    session.drain_events_handle(1).assert_value("a refused graphics frame is shed, not failed");
    let output = session.drain_output_handle(u32::MAX).assert_value("output");
    settled(&session);
    let observed =
        session.terminal_observation_handle().assert_value("observation").assert_value("terminal");
    let told = (observed.render_backend.as_str(), observed.graphics_loss_reason.as_deref());
    match refused {
        None => assert_eq!(told, ("kitty", None)),
        Some(_) => assert_eq!(
            told,
            ("cell", Some("native picture planning exceeded the resident limit")),
            "the host lays the page out again for cells"
        ),
    }
    let state = session.state.lock().assert_value("state");
    assert!(state.worker_failure.is_none());
    let calls = state.rich_reserve_calls;
    drop(state);
    session.dispose_handle().assert_value("dispose");
    (calls, String::from_utf8_lossy(&output).into_owned())
}

#[test]
fn resident_limit_refusal_sheds_graphics_to_cells_instead_of_failing_the_frame() {
    let (calls, graphics) = card_output_refusing(None);
    assert!(graphics.contains("\x1b_G"), "the unrefused frame must keep graphics");
    // The last reservation belongs to the frame's graphics assembly; refusing it makes the
    // graphics attempt hit the resident limit while the cell retry fits.
    let (shed_calls, shed) = card_output_refusing(Some(calls - 1));
    assert!(shed_calls > calls, "the cell retry must have run after the refusal");
    assert!(!shed.contains("\x1b_G"), "the shed frame still uploaded graphics: {shed:?}");
    assert!(!shed.is_empty(), "the shed frame must still paint its cells");
}

/// The card fills a window of more pixels than one frame's images may have, and the page has no
/// other picture.
#[test]
fn a_frame_whose_only_picture_is_over_the_limits_tells_the_host() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    session.resize_handle(500, 300).assert_value("resize");
    session.commit_handle(&rounded_gradient_card()).assert_value("admit");
    wait_for_ready_events(&session);
    session.drain_events_handle(1).assert_value("first frame");
    let observed =
        session.terminal_observation_handle().assert_value("observation").assert_value("terminal");
    assert_eq!(observed.render_backend, "kitty");
    let fill = [("width", 500), ("height", 300)]
        .map(|(name, cells)| style(handle(2), name, PropertyValue::Integer(cells)));
    session.commit_handle(&wire(2, fill.to_vec())).assert_value("fill the window");
    wait_for_ready_events(&session);
    session.drain_events_handle(1).assert_value("the frame is drawn with cells");
    settled(&session);
    let observed =
        session.terminal_observation_handle().assert_value("observation").assert_value("terminal");
    assert_eq!(observed.render_backend, "cell");
    assert_eq!(
        observed.graphics_loss_reason.as_deref(),
        Some("native pictures exceeded the graphics limits")
    );
    session.dispose_handle().assert_value("dispose");
}

/// Commits the card, then widens it (a fresh graphics frame), refusing rich reservation
/// number `refused` (if any) once. Returns the reservation count and the second frame's output.
fn widened_card_output_refusing(refused: Option<usize>) -> (usize, String) {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    session.state.lock().assert_value("state").refuse_rich_reserve_call = refused;
    session.commit_handle(&rounded_gradient_card()).assert_value("admit");
    wait_for_ready_events(&session);
    session.drain_events_handle(1).assert_value("first frame");
    let first =
        String::from_utf8_lossy(&session.drain_output_handle(u32::MAX).assert_value("first"))
            .into_owned();
    assert!(first.contains("\x1b_G"), "the card must be placed before it is shed: {first:?}");
    settled(&session);
    session
        .commit_handle(&wire(2, vec![style(handle(2), "width", PropertyValue::Integer(8))]))
        .assert_value("widen");
    wait_for_ready_events(&session);
    session.drain_events_handle(1).assert_value("a refused graphics frame is shed, not failed");
    let output = session.drain_output_handle(u32::MAX).assert_value("output");
    settled(&session);
    let state = session.state.lock().assert_value("state");
    assert!(state.worker_failure.is_none());
    let calls = state.rich_reserve_calls;
    drop(state);
    session.dispose_handle().assert_value("dispose");
    (calls, String::from_utf8_lossy(&output).into_owned())
}

#[test]
fn shedding_graphics_after_a_graphics_frame_deletes_the_previous_placements() {
    let (calls, graphics) = widened_card_output_refusing(None);
    assert!(
        graphics.contains("a=t") && graphics.contains("a=p"),
        "positive control: the unrefused second frame uploads and places graphics: {graphics:?}"
    );
    let (shed_calls, shed) = widened_card_output_refusing(Some(calls - 1));
    assert!(shed_calls > calls, "the cell retry must have run after the refusal");
    assert!(shed.contains("a=d"), "the shed frame must delete the earlier placements: {shed:?}");
    assert!(
        !shed.contains("a=t") && !shed.contains("a=p"),
        "nothing is uploaded or placed: {shed:?}"
    );
}

/// Commit `bytes` on a session that defers presentation, check nothing was written while the
/// decision was open, then decide and return what reached the terminal.
fn decided_output(
    session: &NativeSession,
    bytes: &[u8],
    transaction: u64,
    discard: bool,
) -> String {
    session.commit_handle(bytes).assert_value("admit");
    assert_eq!(drain_ready_events(session, 1)[0].transaction, transaction.to_string());
    assert_eq!(
        session.pending_output_handle().assert_value("pending output"),
        0,
        "nothing is written before the decision"
    );
    session
        .present_commit_handle(&transaction.to_string(), discard)
        .assert_value("decide")
        .wait_handle()
        .assert_value("decided");
    settled(session);
    String::from_utf8_lossy(&session.drain_output_handle(u32::MAX).assert_value("output"))
        .into_owned()
}

#[test]
fn a_card_presented_after_its_decision_is_the_bytes_of_an_immediate_write() {
    let (_, immediate) = card_output_refusing(None);
    assert!(immediate.contains("a=t") && immediate.contains("a=p"), "the card uploads");

    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    session.defer_presentation_handle().assert_value("defer");
    assert_eq!(decided_output(&session, &rounded_gradient_card(), 1, false), immediate);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_discarded_card_writes_nothing_and_its_successor_uploads_it_whole() {
    let (_, immediate) = card_output_refusing(None);

    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    session.defer_presentation_handle().assert_value("defer");
    let discarded = decided_output(&session, &rounded_gradient_card(), 1, true);
    assert!(discarded.is_empty(), "a discarded frame writes nothing: {discarded:?}");
    assert_eq!(
        decided_output(&session, &wire(2, Vec::new()), 2, false),
        immediate,
        "the discarded frame left no image resident and no upload half done"
    );
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn discarded_rich_candidates_coexist_with_presented_ownership_until_replaced() {
    let session = NativeSession::with_event_limit(4);
    session.defer_presentation_handle().assert_value("defer");
    session.commit_handle(&root_gradient()).assert_value("initial");
    drain_ready_events(&session, 1);
    session
        .present_commit_handle("1", false)
        .assert_value("present")
        .wait_handle()
        .assert_value("presented");
    settled(&session);
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, map_charge(2));
    for (transaction, value, expected) in
        [(2, gradient(1), map_charge(1)), (3, PropertyValue::Gradient(None), map_charge(0))]
    {
        session
            .commit_handle(&wire(transaction, vec![style(handle(1), "gradient", value)]))
            .assert_value("update");
        drain_ready_events(&session, 1);
        session
            .present_commit_handle(&transaction.to_string(), true)
            .assert_value("discard")
            .wait_handle()
            .assert_value("discarded");
        settled(&session);
        let state = session.state.lock().assert_value("state");
        assert_eq!(state.rich_presented_bytes, map_charge(2));
        assert_eq!(state.rich_discarded_bytes, expected);
    }
    session
        .commit_handle(&wire(
            4,
            vec![Mutation::RemoveStyle {
                handle: handle(1),
                name: BoundedText::try_from_str("gradient", MAX_TEXT_BYTES).assert_value("name"),
            }],
        ))
        .assert_value("clear");
    drain_ready_events(&session, 1);
    session
        .present_commit_handle("4", false)
        .assert_value("present clear")
        .wait_handle()
        .assert_value("cleared");
    settled(&session);
    let state = session.state.lock().assert_value("state");
    assert_eq!((state.rich_presented_bytes, state.rich_discarded_bytes), (0, 0));
    drop(state);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn rounded_shadow_and_gradient_residency_charges_only_the_style_maps() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let bytes = wire(
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            style(handle(1), "width", PropertyValue::Integer(4)),
            style(handle(1), "height", PropertyValue::Integer(2)),
            style(handle(1), "radius", PropertyValue::Integer(2)),
            style(handle(1), "gradient", gradient(2)),
            style(
                handle(1),
                "shadow",
                PropertyValue::Shadow(Some(
                    sytui_protocol::StyleShadowValue::new(-1, 2, 3, 4, StylePaintColor::Ansi16(12))
                        .assert_value("shadow"),
                )),
            ),
        ],
    );
    session.commit_handle(&bytes).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    settled(&session);
    let shadow_maps = 2 * (1024 + core::mem::size_of::<(String, PropertyValue)>() + 6);
    // Frame paint is not retained, so only the style maps are resident.
    assert_eq!(
        session.state.lock().assert_value("state").rich_presented_bytes,
        map_charge(2) + shadow_maps
    );
    session.dispose_handle().assert_value("dispose");
    let state = session.state.lock().assert_value("state");
    assert_eq!(
        (
            state.rich_presented_bytes,
            state.rich_discarded_bytes,
            state.rich_execution_bytes,
            state.rich_queued_bytes
        ),
        (0, 0, 0, 0)
    );
}

#[test]
fn disposal_keeps_live_worker_owners_charged_until_the_worker_drops() {
    let hook = crate::RenderDelayHook::new();
    hook.armed.store(false, Ordering::Release);
    let session = Arc::new(NativeSession::with_event_limit_and_render_hook(4, Arc::clone(&hook)));
    session.commit_handle(&root_gradient()).assert_value("initial");
    drain_ready_events(&session, 1);
    settled(&session);
    hook.armed.store(true, Ordering::Release);
    session
        .commit_handle(&wire(2, vec![style(handle(1), "gradient", gradient(1))]))
        .assert_value("active update");
    hook.entered.wait();
    session
        .commit_handle(&wire(3, vec![style(handle(1), "gradient", gradient(256))]))
        .assert_value("queued update");
    let owner = Arc::clone(&session);
    let disposer = std::thread::spawn(move || owner.dispose_handle());
    let mut during = None;
    crate::test_wait::wait_until(|| {
        let state = session.state.lock().assert_value("state");
        if state.disposed {
            during = Some((
                state.rich_presented_bytes,
                state.rich_queued_bytes,
                state.rich_execution_bytes,
            ));
        }
        state.disposed
    });
    hook.release.wait();
    let result = disposer.join().assert_value("disposer");
    assert_eq!(during, Some((map_charge(2), core::mem::size_of::<StyleGradientStop>(), 0)));
    result.assert_value("disposed after worker quiescence");
    let state = session.state.lock().assert_value("state");
    assert_eq!(
        (
            state.rich_presented_bytes,
            state.rich_discarded_bytes,
            state.rich_execution_bytes,
            state.rich_queued_bytes
        ),
        (0, 0, 0, 0)
    );
}

#[test]
fn rich_owners_retire_across_worker_panics_before_and_after_publication() {
    for point in
        [crate::WorkerPanicPoint::BeforePublication, crate::WorkerPanicPoint::AfterPublication]
    {
        let hook = crate::WorkerPanicHook::new(crate::WorkerOperationKind::Commit, point);
        let wake = Arc::new(crate::WakeDispatchHook {
            armed: AtomicBool::new(false),
            entered: Arc::new(Barrier::new(2)),
            release: Arc::new(Barrier::new(2)),
            worker_panic: Some(Arc::clone(&hook)),
        });
        let session = NativeSession::with_event_limit_and_wake_hook(4, wake);
        session.commit_handle(&root_gradient()).assert_value("active");
        hook.entered.wait();
        session
            .commit_handle(&wire(2, vec![style(handle(1), "gradient", gradient(256))]))
            .assert_value("queued");
        hook.release.wait();
        let failed = crate::test_wait::wait_until(|| {
            let state = session.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
            state.worker_failure.is_some()
        });
        assert!(failed, "worker panic was not published");
        session.dispose_handle().assert_value("dispose panicked worker");
        let state = session.state.lock().assert_value("recovered state");
        assert_eq!(
            (
                state.rich_presented_bytes,
                state.rich_discarded_bytes,
                state.rich_execution_bytes,
                state.rich_queued_bytes
            ),
            (0, 0, 0, 0)
        );
    }
}

#[test]
fn failed_output_preserves_presented_rich_ownership_until_recovery() {
    let failure = Arc::new(crate::OutputFailureHook { armed: AtomicBool::new(false) });
    let session = NativeSession::with_event_limit_and_output_failure_hook(4, Arc::clone(&failure));
    session.commit_handle(&root_gradient()).assert_value("initial");
    drain_ready_events(&session, 1);
    settled(&session);
    failure.armed.store(true, Ordering::Release);
    session
        .commit_handle(&wire(
            2,
            vec![
                style(handle(1), "gradient", gradient(1)),
                Mutation::SetText {
                    handle: handle(1),
                    text: BoundedText::try_from_str("two", MAX_TEXT_BYTES).assert_value("text"),
                },
            ],
        ))
        .assert_value("update");
    wait_for_ready_events(&session);
    session.drain_events_handle(1).expect_err("output failure");
    settled(&session);
    assert!(session.failed_commit_requires_recovery_handle().assert_value("recovery fence"));
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, map_charge(2));
    let context = full_frame_context("3", "0", 80, 24);
    session
        .commit_with_context_handle(
            &wire(
                3,
                vec![
                    style(handle(1), "gradient", gradient(1)),
                    Mutation::SetText {
                        handle: handle(1),
                        text: BoundedText::try_from_str("ok", MAX_TEXT_BYTES).assert_value("text"),
                    },
                ],
            ),
            context,
        )
        .assert_value("recovery admission");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "3");
    settled(&session);
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, map_charge(1));
    session.dispose_handle().assert_value("dispose");
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, 0);
}

#[test]
fn canonical_class_cache_stays_charged_after_class_removal_and_refuses_clone_overlap() {
    let session = NativeSession::with_event_limit(4);
    session
        .commit_handle(&wire(
            1,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                Mutation::CreateText {
                    handle: handle(2),
                    parent: handle(1),
                    text: BoundedText::try_from_str("canonical", MAX_TEXT_BYTES)
                        .assert_value("text"),
                },
                Mutation::Append { parent: handle(1), child: handle(2) },
                Mutation::SetStyleClasses {
                    handle: handle(1),
                    source: BoundedText::try_from_str("[background-gradient:none]", MAX_TEXT_BYTES)
                        .assert_value("classes"),
                },
            ],
        ))
        .assert_value("class admission");
    assert_eq!(drain_ready_events(&session, 1)[0].node_count, 2);
    settled(&session);
    let before = session.state.lock().assert_value("state").rich_presented_bytes;
    session
        .commit_handle(&wire(
            2,
            vec![Mutation::SetStyleClasses {
                handle: handle(1),
                source: BoundedText::try_from_str("", MAX_TEXT_BYTES).assert_value("clear"),
            }],
        ))
        .assert_value("clear classes");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "2");
    settled(&session);
    let cached = session.state.lock().assert_value("state").rich_presented_bytes;
    let removed = 2 * (1024 + core::mem::size_of::<(String, PropertyValue)>() + 8);
    assert_eq!(before - cached, removed);
    let computed = 2
        * (3 * 1024
            + 12 * (core::mem::size_of::<(sytui_engine::StylePropertyId, sytui_engine::StyleValue)>(
            ) + core::mem::size_of::<(
                sytui_engine::StylePropertyId,
                sytui_engine::StyleValueProvenance,
            )>() + core::mem::size_of::<(
                sytui_engine::StylePropertyId,
                sytui_engine::StyleDependencySet,
            )>()));
    assert!(
        cached >= computed,
        "both canonical rich defaults and their metadata remain resident in the cache"
    );
    let successor = batch(3);
    let queued = core::mem::size_of::<crate::session::PendingCommit>()
        + core::mem::size_of::<Mutation>()
        + successor.len();
    {
        let mut state = session.state.lock().assert_value("state");
        state.maximum_resident_work_bytes = state.pending_work_bytes + cached + queued;
    };
    session.commit_handle(&successor).assert_value("ordinary queue fits exactly");
    wait_for_ready_events(&session);
    let error =
        session.drain_events_handle(1).assert_error("canonical cache clone must be admitted");
    assert!(error.message().contains("shared resident limit"));
    settled(&session);
    assert_eq!(session.last_frame_revision_handle().assert_value("revision"), Some(2));
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, cached);
    session.dispose_handle().assert_value("dispose");
    assert_eq!(session.state.lock().assert_value("state").rich_presented_bytes, 0);
}

#[test]
fn public_rich_styles_upload_and_place_kitty_graphics() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let rgb = |red, green, blue| StylePaintColor::Rgba { red, green, blue, alpha: 255 };
    let bytes = wire(
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            style(handle(2), "width", PropertyValue::Integer(6)),
            style(handle(2), "height", PropertyValue::Integer(3)),
            style(handle(2), "radius", PropertyValue::Integer(1)),
            style(
                handle(2),
                "gradient",
                PropertyValue::Gradient(Some(
                    StyleGradientValue::new(vec![
                        StyleGradientStop::new(0, rgb(30, 60, 200)).assert_value("start"),
                        StyleGradientStop::new(10_000, rgb(200, 40, 120)).assert_value("end"),
                    ])
                    .assert_value("gradient"),
                )),
            ),
        ],
    );
    session.commit_handle(&bytes).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    let output = session.drain_output_handle(u32::MAX).assert_value("output");
    let text = String::from_utf8_lossy(&output);
    assert!(text.contains("\x1b_G") && text.contains("a=t"), "no Kitty upload: {text:?}");
    assert!(text.contains("a=p"), "no Kitty placement: {text:?}");
    session.dispose_handle().assert_value("dispose");
}

/// A 2x1 PNG: opaque red on the left, opaque blue on the right.
const PNG_RED_BLUE: [u8; 71] = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x02, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0xf4, 0x22, 0x7f,
    0x8a, 0x00, 0x00, 0x00, 0x0e, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
    0x42, 0xff, 0x01, 0x0f, 0xf9, 0x03, 0xfd, 0x85, 0x11, 0x99, 0x76, 0x00, 0x00, 0x00, 0x00, 0x49,
    0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

#[test]
fn public_image_commit_uploads_decoded_pixels_and_places_kitty_graphics() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(4);
    let property = |name: &str, value: PropertyValue| Mutation::SetProperty {
        handle: handle(2),
        name: BoundedText::try_from_str(name, MAX_TEXT_BYTES).assert_value("name"),
        value,
    };
    let source = sytui_protocol::BoundedBytes::try_from_slice(&PNG_RED_BLUE, MAX_TEXT_BYTES)
        .assert_value("png");
    let bytes = wire(
        1,
        vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::CreateView { handle: handle(2), parent: handle(1) },
            style(handle(2), "width", PropertyValue::Integer(6)),
            style(handle(2), "height", PropertyValue::Integer(3)),
            property("image.source", PropertyValue::Bytes(source)),
            property(
                "image.fit",
                PropertyValue::Text(
                    BoundedText::try_from_str("fill", MAX_TEXT_BYTES).assert_value("fit"),
                ),
            ),
            property(
                "image.alt",
                PropertyValue::Text(
                    BoundedText::try_from_str("ALTTEXT", MAX_TEXT_BYTES).assert_value("alt"),
                ),
            ),
        ],
    );
    session.commit_handle(&bytes).assert_value("admit");
    assert_eq!(drain_ready_events(&session, 1)[0].transaction, "1");
    let output = session.drain_output_handle(u32::MAX).assert_value("output");
    let text = String::from_utf8_lossy(&output);
    assert!(text.contains("\x1b_G") && text.contains("a=t"), "no Kitty upload: {text:?}");
    assert!(text.contains("a=p"), "no Kitty placement: {text:?}");
    assert!(!text.contains("ALTTEXT"), "raster-owned image leaked its cell summary: {text:?}");
    let plan = session.last_graphics_plan_for_test().assert_value("plan").assert_value("graphics");
    let resource = plan.resources().first().assert_value("image resource");
    // Fill fit stretches the 2x1 source: the left edge is red, the right edge blue.
    let (width, row) = (resource.width() as usize, 0);
    assert_eq!(resource.rgba()[row * width * 4..][..4], [255, 0, 0, 255]);
    assert_eq!(resource.rgba()[(row * width + width - 1) * 4..][..4], [0, 0, 255, 255]);
    session.dispose_handle().assert_value("dispose");
}
