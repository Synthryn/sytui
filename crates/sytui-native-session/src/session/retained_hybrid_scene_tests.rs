use std::sync::atomic::AtomicBool;

use super::{NativeSession, OutputFailureHook};
use crate::{BindingError, NativeCommitContext, NativeOverlay, NativeTargetBinding};
use sytui_engine::GraphicsFramePlan;
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, Mutation, MutationBatch, NodeGeneration,
    NodeId, PropertyValue, SessionId, TransactionId,
};
use sytui_terminal::{
    KittyQueryId, KittyTransferFrame, KittyTransferPayload, TransferLimits, TransferMedia,
};

const INITIAL_COLUMNS: u32 = 10;
const INITIAL_ROWS: u32 = 5;
const REFLOW_COLUMNS: u32 = 12;
const REFLOW_ROWS: u32 = 6;

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, sytui_protocol::MAX_TEXT_BYTES).expect("bounded text")
}

fn style(node: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: node, name: text(name), value }
}

fn property(node: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle: node, name: text(name), value }
}

fn initial_scene(transaction: u64) -> Vec<u8> {
    let root = handle(1);
    let panel = handle(2);
    let content = handle(3);
    let label = handle(4);
    let modal = handle(5);
    let modal_content = handle(6);
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: panel, parent: root },
            Mutation::CreateView { handle: content, parent: panel },
            Mutation::CreateText { handle: label, parent: content, text: text("SCROLLABLE") },
            Mutation::CreateView { handle: modal, parent: root },
            Mutation::CreateView { handle: modal_content, parent: modal },
            property(modal_content, "text", PropertyValue::Text(text("MODAL"))),
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(root, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
            style(root, "height", PropertyValue::Integer(i64::from(INITIAL_ROWS))),
            style(root, "overflow", PropertyValue::Text(text("clip"))),
            style(root, "background", PropertyValue::Text(text("black"))),
            style(panel, "direction", PropertyValue::Text(text("row"))),
            style(panel, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
            style(panel, "height", PropertyValue::Integer(3)),
            style(panel, "overflow", PropertyValue::Text(text("scroll"))),
            style(content, "direction", PropertyValue::Text(text("row"))),
            style(content, "width", PropertyValue::Integer(14)),
            style(content, "height", PropertyValue::Integer(3)),
            style(content, "background", PropertyValue::Text(text("blue"))),
            style(content, "radius", PropertyValue::Integer(2)),
            style(content, "opacity", PropertyValue::Integer(128)),
            style(
                content,
                "shadow",
                PropertyValue::Shadow(Some(
                    sytui_protocol::StyleShadowValue::new(
                        0,
                        0,
                        1,
                        0,
                        sytui_protocol::StylePaintColor::Ansi16(0),
                    )
                    .expect("shadow"),
                )),
            ),
            style(content, "textPolicy", PropertyValue::Text(text("preferred"))),
            style(label, "width", PropertyValue::Integer(14)),
            style(label, "foreground", PropertyValue::Text(text("white"))),
            style(label, "fontFamily", PropertyValue::Text(text("mono"))),
            property(panel, "offsetColumn", PropertyValue::Integer(0)),
            property(label, "inputFocused", PropertyValue::Bool(false)),
            property(label, "hovered", PropertyValue::Bool(false)),
            style(modal, "width", PropertyValue::Integer(i64::from(INITIAL_COLUMNS))),
            style(modal, "height", PropertyValue::Integer(2)),
            style(modal, "background", PropertyValue::Text(text("red"))),
            style(modal, "radius", PropertyValue::Integer(2)),
            style(modal, "opacity", PropertyValue::Integer(128)),
            style(
                modal,
                "shadow",
                PropertyValue::Shadow(Some(
                    sytui_protocol::StyleShadowValue::new(
                        0,
                        0,
                        1,
                        0,
                        sytui_protocol::StylePaintColor::Ansi16(0),
                    )
                    .expect("shadow"),
                )),
            ),
            style(modal_content, "width", PropertyValue::Integer(6)),
            style(modal_content, "height", PropertyValue::Integer(2)),
            style(modal_content, "background", PropertyValue::Text(text("red"))),
            style(modal_content, "radius", PropertyValue::Integer(2)),
            style(modal_content, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: content, child: label },
            Mutation::Append { parent: panel, child: content },
            Mutation::Append { parent: root, child: panel },
            Mutation::Append { parent: modal, child: modal_content },
            Mutation::Append { parent: root, child: modal },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("initial scene batch")
    .encode()
    .expect("initial scene encoding")
}

fn update_scene(transaction: u64, offset_column: u32, focused: bool) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            property(handle(2), "offsetColumn", PropertyValue::Integer(i64::from(offset_column))),
            property(handle(4), "inputFocused", PropertyValue::Bool(focused)),
            property(handle(4), "hovered", PropertyValue::Bool(focused)),
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("scene update batch")
    .encode()
    .expect("scene update encoding")
}

fn forced_cell_scene(transaction: u64, focused: bool) -> Vec<u8> {
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            property(handle(2), "offsetColumn", PropertyValue::Integer(0)),
            property(handle(4), "inputFocused", PropertyValue::Bool(focused)),
            property(handle(4), "hovered", PropertyValue::Bool(focused)),
            Mutation::RemoveStyle { handle: handle(3), name: text("background") },
            Mutation::RemoveStyle { handle: handle(3), name: text("radius") },
            Mutation::RemoveStyle { handle: handle(3), name: text("opacity") },
            Mutation::RemoveStyle { handle: handle(3), name: text("shadow") },
            Mutation::RemoveStyle { handle: handle(5), name: text("background") },
            Mutation::RemoveStyle { handle: handle(5), name: text("radius") },
            Mutation::RemoveStyle { handle: handle(5), name: text("opacity") },
            Mutation::RemoveStyle { handle: handle(5), name: text("shadow") },
            Mutation::RemoveStyle { handle: handle(6), name: text("background") },
            Mutation::RemoveStyle { handle: handle(6), name: text("radius") },
            Mutation::RemoveStyle { handle: handle(6), name: text("opacity") },
            Mutation::Commit { transaction: TransactionId::new(transaction).expect("transaction") },
        ],
    )
    .expect("forced cell batch")
    .encode()
    .expect("forced cell encoding")
}

fn target_bindings() -> Vec<NativeTargetBinding> {
    (1..=6)
        .map(|node| NativeTargetBinding {
            public_node: node.to_string(),
            native_node: node.to_string(),
            generation: String::from("1"),
        })
        .collect()
}

fn overlays(dismissed: bool, modal_x: i32) -> Option<Vec<NativeOverlay>> {
    (!dismissed).then(|| {
        vec![
            NativeOverlay {
                kind: String::from("rectangle"),
                id: String::from("90"),
                owner: String::from("5"),
                x: 0,
                y: 0,
                width: Some(INITIAL_COLUMNS),
                height: Some(INITIAL_ROWS),
                z_index: 2,
                clip_to_owner: Some(false),
                retained_root: None,
                backdrop: Some(true),
            },
            NativeOverlay {
                kind: String::from("rectangle"),
                id: String::from("91"),
                owner: String::from("6"),
                x: modal_x,
                y: 3,
                width: Some(6),
                height: Some(2),
                z_index: 2,
                clip_to_owner: Some(true),
                retained_root: None,
                backdrop: Some(false),
            },
        ]
    })
}

fn context(
    transaction: u64,
    session_generation: u64,
    viewport: (u32, u32),
    modal: (bool, i32),
    full_frame: bool,
    recovery_of_transaction: Option<u64>,
) -> NativeCommitContext {
    let (columns, rows) = viewport;
    let (dismissed, modal_x) = modal;
    NativeCommitContext {
        session_generation: session_generation.to_string(),
        scene_revision: transaction.to_string(),
        root_epoch: String::from("1"),
        columns,
        rows,
        frame: Some(format!("hybrid-{transaction}")),
        style_states: None,
        target_bindings: Some(target_bindings()),
        overlays: overlays(dismissed, modal_x),
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        reduced_motion: None,
        modes: None,
        full_frame: Some(full_frame),
        recovery_of_transaction: recovery_of_transaction.map(|value| value.to_string()),
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: None,
    }
}

fn wait_for_ready_commit(session: &NativeSession) -> Vec<crate::NativeEvent> {
    assert!(
        crate::test_wait::wait_until(|| session
            .pending_ready_events_handle()
            .expect("ready event query")
            > 0),
        "native worker did not publish commit completion"
    );
    session.drain_events_handle(1).expect("ready event drain")
}

fn wait_for_commit_failure(session: &NativeSession) -> BindingError {
    assert!(
        crate::test_wait::wait_until(|| session
            .pending_ready_events_handle()
            .expect("ready event query")
            > 0),
        "native worker did not publish commit failure"
    );
    session.drain_events_handle(1).expect_err("failed commit must publish an error")
}

fn wait_for_ready_input(session: &NativeSession) {
    assert!(
        crate::test_wait::wait_until(|| {
            session.pending_ready_input_events_handle().expect("ready input query") > 0
        }),
        "native worker did not publish resize completion"
    );
    let _ =
        session.drain_input_events_with_provenance_handle(u32::MAX).expect("resize input drain");
}

fn pointer_target(session: &NativeSession, column: u32, row: u32) -> String {
    let input = format!("\x1b[<0;{};{}M", column.saturating_add(1), row.saturating_add(1));
    assert_eq!(session.feed_input_handle(input.as_bytes()).expect("pointer admission"), 1);
    assert!(
        crate::test_wait::wait_until(|| {
            session.pending_ready_input_events_handle().expect("pointer ready query") > 0
        }),
        "native worker did not publish pointer completion"
    );
    let drain = session.drain_input_events_with_provenance_handle(1).expect("pointer drain");
    let event = drain.events.first().expect("pointer event");
    event
        .target
        .as_ref()
        .map_or_else(|| panic!("pointer target missing: {event:?}"), |target| target.node.clone())
}

fn apc_frames(bytes: &[u8]) -> Vec<Vec<u8>> {
    let mut frames = Vec::new();
    let mut start = 0;
    while start < bytes.len() {
        if bytes[start..].starts_with(b"\x1b7") || bytes[start..].starts_with(b"\x1b8") {
            start += 2;
            continue;
        }
        let offset = bytes[start..]
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
            .expect("APC terminator");
        let end = start + offset + sytui_terminal::KITTY_APC_TERMINATOR.len();
        frames.push(bytes[start..end].to_vec());
        start = end;
    }
    frames
}

fn split_output(output: &[u8]) -> (Vec<Vec<u8>>, &[u8]) {
    let split = output
        .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
        .rposition(|window| window == b"\x1b\\")
        .map_or(output.len(), |offset| offset + 2);
    let (graphics, cells) = output.split_at(split);
    let cells = cells.strip_prefix(b"\x1b8").unwrap_or(cells);
    (apc_frames(graphics), cells)
}

fn expected_transfer_chunks(plan: &GraphicsFramePlan, image_ids: &[u32]) -> Vec<Vec<u8>> {
    let mut frames = Vec::new();
    for (index, resource) in plan.resources().iter().enumerate() {
        let payload =
            KittyTransferPayload::rgba(resource.width(), resource.height(), resource.rgba())
                .and_then(|payload| payload.compress())
                .expect("transfer payload");
        let transfer =
            KittyTransferFrame::new(&payload, TransferLimits::default_for(TransferMedia::Chunked))
                .expect("transfer frame")
                .with_image_id(
                    KittyQueryId::new(*image_ids.get(index).expect("image id")).expect("image id"),
                )
                .expect("image transfer");
        frames.extend(transfer.chunks().map(ToOwned::to_owned));
    }
    frames
}

fn expected_initial_graphics(plan: &GraphicsFramePlan) -> Vec<Vec<u8>> {
    let mut frames = expected_transfer_chunks(plan, &[1]);
    frames.push(b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-1\x1b\\".to_vec());
    frames
}

fn expected_replacement_graphics(plan: &GraphicsFramePlan) -> Vec<Vec<u8>> {
    let mut frames =
        vec![b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(), b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec()];
    frames.extend(expected_transfer_chunks(plan, &[2]));
    frames.push(b"\x1b[1;1H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=80,h=80,c=10,r=5,C=1,z=-1\x1b\\".to_vec());
    frames
}

fn graphics_resource_ids(session: &NativeSession) -> Vec<u64> {
    session
        .last_graphics_plan_for_test()
        .expect("graphics plan")
        .expect("applied graphics plan")
        .resources()
        .iter()
        .map(|resource| resource.resource().get())
        .collect()
}

/// Input admitted under a committed context must release exactly the bytes
/// it was charged, or the queue never drains and later commits back-pressure forever.
#[test]
fn drained_pointer_input_releases_every_admitted_pending_work_byte() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(32);
    session.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("initial resize");
    wait_for_ready_input(&session);
    session
        .commit_with_context_handle(
            &initial_scene(1),
            context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
        )
        .expect("initial commit admission");
    let _ = wait_for_ready_commit(&session);
    for _ in 0..4 {
        pointer_target(&session, 3, 4);
    }
    assert!(
        crate::test_wait::wait_until(|| {
            let state = session.state.lock().expect("session state");
            state.work.is_empty() && state.in_flight == 0
        }),
        "native worker did not go idle"
    );
    let state = session.state.lock().expect("session state");
    assert!(state.completed_input.is_empty());
    assert_eq!(state.pending_work_bytes, 0, "an idle queue holds no admitted bytes");
}

/// `advance_input`, `signal` and `eof` admit through `admit_parser_operation`, which
/// charges its own pending-work bytes; each must drain back to zero as well.
#[test]
fn drained_parser_operations_release_every_admitted_pending_work_byte() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(32);
    session.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("initial resize");
    wait_for_ready_input(&session);
    session
        .commit_with_context_handle(
            &initial_scene(1),
            context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
        )
        .expect("initial commit admission");
    let _ = wait_for_ready_commit(&session);
    let assert_drained = |session: &NativeSession, operation: &str| {
        assert!(
            crate::test_wait::wait_until(|| {
                session.pending_ready_input_events_handle().expect("ready input query") > 0
            }),
            "{operation} did not publish a completion"
        );
        let _ = session.drain_input_events_with_provenance_handle(u32::MAX).expect("input drain");
        assert!(
            crate::test_wait::wait_until(|| {
                let state = session.state.lock().expect("session state");
                state.work.is_empty() && state.in_flight == 0
            }),
            "{operation}: native worker did not go idle"
        );
        let state = session.state.lock().expect("session state");
        assert_eq!(state.pending_work_bytes, 0, "{operation} left admitted bytes behind");
    };

    assert_eq!(session.feed_input_handle(b"\x1b").expect("pending escape"), 0);
    let generation = session.pending_input_deadline_handle().expect("deadline").generation;
    let ack = session.advance_input_handle(&generation.to_string()).expect("advance admission");
    assert!(ack.count > 0, "the elapsed escape deadline must admit an input");
    assert_drained(&session, "advance_input");

    let ack = session.signal_handle("interrupt").expect("signal admission");
    assert!(ack.count > 0);
    assert_drained(&session, "signal");

    let ack = session.eof_handle().expect("eof admission");
    assert!(ack.count > 0);
    assert_drained(&session, "eof");
}

#[test]
fn production_native_session_derives_one_hybrid_scene_end_to_end() {
    let session = NativeSession::with_event_limit_and_trusted_graphics(32);
    let initial_resource_ids = assert_hybrid_scene_initial_frame(&session);
    assert_hybrid_scene_movement_and_idle(&session, &initial_resource_ids);
    let panel = assert_hybrid_scene_modal_dismissal(&session);
    assert_hybrid_scene_reflow_and_forced_cells(&session, panel);
    assert_hybrid_scene_output_failure_recovery();
}

fn assert_hybrid_scene_initial_frame(session: &NativeSession) -> Vec<u64> {
    session.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("initial resize");
    wait_for_ready_input(session);

    let initial_batch = initial_scene(1);
    session
        .commit_with_context_handle(
            &initial_batch,
            context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
        )
        .expect("initial commit admission");
    let initial_event = wait_for_ready_commit(session);
    let initial_applied = initial_event[0].applied.as_ref().expect("initial applied commit");
    assert_eq!(initial_applied.transaction, "1");
    assert_eq!((initial_applied.columns, initial_applied.rows), (INITIAL_COLUMNS, INITIAL_ROWS));
    assert!(initial_applied.native_frame.spans.iter().any(|span| span.text == "S"));
    assert_eq!(initial_applied.geometry.hit_regions.len(), 8);
    let initial_modal = initial_applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.native_node == "91")
        .expect("modal placement");
    assert_eq!(initial_modal.modal_scope.as_ref().map(|scope| scope.node.get()), Some(1));
    let initial_backdrop = initial_applied
        .geometry
        .hit_regions
        .iter()
        .find(|region| region.backdrop)
        .expect("modal backdrop hit region");
    assert_eq!(initial_backdrop.modal_scope.as_ref().map(|scope| scope.node.get()), Some(1));
    assert_eq!(
        (
            initial_backdrop.rect.column,
            initial_backdrop.rect.row,
            initial_backdrop.rect.width,
            initial_backdrop.rect.height,
        ),
        (0, 0, INITIAL_COLUMNS, INITIAL_ROWS)
    );
    let background_hit = initial_applied
        .geometry
        .hit_regions
        .iter()
        .find(|region| region.target.native_node == "2")
        .expect("background hit region");
    assert!(background_hit.modal_scope.is_none());
    assert!(!background_hit.backdrop);

    let initial_output = session.drain_output_handle(u32::MAX).expect("initial output");
    assert!(initial_output.windows(3).any(|window| window == b"\x1b_G"));
    let (initial_graphics, initial_cells) = split_output(&initial_output);
    let initial_plan = session
        .last_graphics_plan_for_test()
        .expect("graphics plan")
        .expect("applied graphics plan");
    assert_eq!(initial_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
    let expected_initial = expected_initial_graphics(&initial_plan);
    assert_eq!(initial_graphics.len(), expected_initial.len());
    for (index, (actual, expected)) in
        initial_graphics.iter().zip(expected_initial.iter()).enumerate()
    {
        assert_eq!(
            actual,
            expected,
            "initial graphics frame {index}: actual len {}, expected len {}, actual prefix {:?}, expected prefix {:?}",
            actual.len(),
            expected.len(),
            &actual[..actual.len().min(96)],
            &expected[..expected.len().min(96)]
        );
    }
    assert_eq!(initial_graphics[0].get(0..3), Some(b"\x1b_G".as_slice()));
    assert!(initial_graphics.iter().all(|frame| frame.ends_with(b"\x1b\\")));
    assert_eq!(initial_cells, b"SCROLLABLE\n          \n          \nMOMODA    \n          ");
    let initial_resource_ids = graphics_resource_ids(session);
    assert_eq!(initial_resource_ids.len(), 1);
    assert_eq!(pointer_target(session, 3, 4), "6");
    assert_eq!(pointer_target(session, 1, 4), "5");
    initial_resource_ids
}

fn assert_hybrid_scene_movement_and_idle(session: &NativeSession, initial_resource_ids: &[u64]) {
    session
        .commit_with_context_handle(
            &update_scene(2, 2, true),
            context(2, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 3), false, None),
        )
        .expect("movement commit admission");
    let movement_event = wait_for_ready_commit(session);
    let movement_applied = movement_event[0].applied.as_ref().expect("movement applied commit");
    let movement_label = movement_applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.native_node == "4")
        .expect("movement label geometry");
    assert_eq!(movement_label.scroll_offset.columns, 0);
    assert_eq!(movement_label.rect.column, -2);
    let movement_output = session.drain_output_handle(u32::MAX).expect("movement output");
    let (movement_graphics, movement_cells) = split_output(&movement_output);
    let movement_plan = session
        .last_graphics_plan_for_test()
        .expect("movement graphics plan")
        .expect("movement plan");
    assert_eq!(movement_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
    let expected_movement = expected_replacement_graphics(&movement_plan);
    assert_eq!(movement_graphics.len(), expected_movement.len());
    for (index, (actual, expected)) in
        movement_graphics.iter().zip(expected_movement.iter()).enumerate()
    {
        assert_eq!(
            actual,
            expected,
            "movement graphics frame {index}: actual len {}, expected len {}, actual prefix {:?}, expected prefix {:?}",
            actual.len(),
            expected.len(),
            &actual[..actual.len().min(96)],
            &expected[..expected.len().min(96)]
        );
    }
    assert!(movement_graphics.iter().all(|frame| frame.ends_with(b"\x1b\\")));
    assert!(!movement_cells.is_empty(), "movement repaints the cells");
    // Resources are content-addressed: scrolled content is a new resource.
    let movement_resource_ids = graphics_resource_ids(session);
    assert_eq!(movement_resource_ids.len(), initial_resource_ids.len());

    session
        .commit_with_context_handle(
            &update_scene(3, 2, true),
            context(3, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 3), false, None),
        )
        .expect("cached idle admission");
    let idle_event = wait_for_ready_commit(session);
    assert!(idle_event[0].applied.is_some());
    assert_eq!(session.drain_output_handle(u32::MAX).expect("idle output"), [] as [u8; 0]);
    assert_eq!(graphics_resource_ids(session), movement_resource_ids);
}

/// Returns the image id that shows the panel placement.
fn assert_hybrid_scene_modal_dismissal(session: &NativeSession) -> u32 {
    session
        .commit_with_context_handle(
            &update_scene(4, 2, true),
            context(4, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (true, 3), false, None),
        )
        .expect("modal dismissal admission");
    let dismissed_event = wait_for_ready_commit(session);
    let dismissed_applied = dismissed_event[0].applied.as_ref().expect("dismissed applied commit");
    assert!(
        dismissed_applied
            .geometry
            .placements
            .iter()
            .all(|placement| placement.modal_scope.is_none())
    );
    assert!(
        dismissed_applied.geometry.hit_regions.iter().all(|region| region.modal_scope.is_none())
    );
    let dismissed_output = session.drain_output_handle(u32::MAX).expect("dismissed output");
    let dismissed_graphics = split_output(&dismissed_output).0;
    let dismissed_plan = session
        .last_graphics_plan_for_test()
        .expect("dismissed graphics plan")
        .expect("dismissed plan");
    // The panel and the modal are separate translucent groups. The edge of the modal's
    // shadow only grazes the panel's text, so the two are not merged into one screen surface.
    assert_eq!(dismissed_plan.resources().len(), 2);
    assert_eq!(dismissed_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 80, 80)]);
    let deletes = [b"\x1b_Ga=d,i=2,p=2,d=i\x1b\\".to_vec(), b"\x1b_Ga=d,i=2,d=I\x1b\\".to_vec()];
    // Placement ids follow screen order (panel 3 at the top, modal 4 two rows lower). Image ids
    // 3 and 4 go to the two resources in an order the uploads decide; each placement must name
    // the image that holds its own resource.
    let mut placed: Vec<_> =
        dismissed_plan.placements().iter().filter(|p| p.is_visible()).collect();
    placed.sort_by_key(|placement| placement.destination().y);
    let resource_index = |placement: &sytui_engine::GraphicsFramePlacement| {
        dismissed_plan
            .resources()
            .iter()
            .position(|resource| resource.resource() == placement.resource())
            .expect("placed resource")
    };
    let delete_count = deletes.len();
    let upload_end = dismissed_graphics.len() - 2;
    assert_eq!(dismissed_graphics[..delete_count], deletes);
    let mut sent = dismissed_graphics[delete_count..upload_end].to_vec();
    sent.sort();
    let image_ids = [[3, 4], [4, 3]]
        .into_iter()
        .find(|ids| {
            let mut expected = expected_transfer_chunks(&dismissed_plan, ids);
            expected.sort();
            expected == sent
        })
        .expect("uploads carry the plan's two resources as images 3 and 4");
    let [panel, modal] =
        [placed[0], placed[1]].map(|placement| image_ids[resource_index(placement)]);
    let placements = [
        format!("\x1b[1;1H\x1b_Ga=p,i={panel},p=3,x=0,y=0,w=80,h=48,c=10,r=3,C=1,z=-2\x1b\\")
            .into_bytes(),
        format!("\x1b[3;1H\x1b_Ga=p,i={modal},p=4,x=0,y=0,w=80,h=48,c=10,r=3,C=1,z=-1\x1b\\")
            .into_bytes(),
    ];
    // Old image out first, both uploads next, placements last.
    assert_eq!(dismissed_graphics[upload_end..], placements);
    assert_eq!(pointer_target(session, 1, 1), "4");
    panel
}

fn assert_hybrid_scene_reflow_and_forced_cells(session: &NativeSession, panel: u32) {
    session.resize_handle(REFLOW_COLUMNS, REFLOW_ROWS).expect("reflow resize");
    wait_for_ready_input(session);
    session
        .commit_with_context_handle(
            &update_scene(5, 0, false),
            context(5, 9, (REFLOW_COLUMNS, REFLOW_ROWS), (false, 2), false, None),
        )
        .expect("reflow commit admission");
    let reflow_event = wait_for_ready_commit(session);
    let reflow_applied = reflow_event[0].applied.as_ref().expect("reflow applied commit");
    assert_eq!((reflow_applied.columns, reflow_applied.rows), (REFLOW_COLUMNS, REFLOW_ROWS));
    let reflow_output = session.drain_output_handle(u32::MAX).expect("reflow output");
    let (reflow_graphics, reflow_cells) = split_output(&reflow_output);
    assert!(!reflow_cells.is_empty(), "reflow repaints the cells");
    let reflow_plan =
        session.last_graphics_plan_for_test().expect("reflow graphics plan").expect("reflow plan");
    // The root canvas paints the whole 12x6-cell viewport, so the surface is the viewport
    // size (96x96 px) rather than the root box plus the modal's shadow.
    assert_eq!(reflow_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 96, 96)]);
    // Each image is deleted with the placement that showed it, in image-id order.
    let placement_of = |image: u32| if image == panel { 3 } else { 4 };
    let mut expected_reflow = vec![
        format!("\x1b_Ga=d,i=3,p={},d=i\x1b\\", placement_of(3)).into_bytes(),
        format!("\x1b_Ga=d,i=4,p={},d=i\x1b\\", placement_of(4)).into_bytes(),
        b"\x1b_Ga=d,i=3,d=I\x1b\\".to_vec(),
        b"\x1b_Ga=d,i=4,d=I\x1b\\".to_vec(),
    ];
    expected_reflow.extend(expected_transfer_chunks(&reflow_plan, &[1]));
    expected_reflow
        .push(b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=96,h=96,c=12,r=6,C=1,z=-1\x1b\\".to_vec());
    assert_eq!(reflow_graphics, expected_reflow);

    session
        .commit_with_context_handle(
            &forced_cell_scene(6, false),
            context(6, 9, (REFLOW_COLUMNS, REFLOW_ROWS), (true, 2), false, None),
        )
        .expect("forced cell commit admission");
    let forced_event = wait_for_ready_commit(session);
    assert!(forced_event[0].applied.is_some());
    let forced_output = session.drain_output_handle(u32::MAX).expect("forced cell output");
    let (forced_graphics, forced_cells) = split_output(&forced_output);
    let forced_plan =
        session.last_graphics_plan_for_test().expect("forced graphics plan").expect("forced plan");
    assert_eq!(
        forced_graphics,
        vec![b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".to_vec(), b"\x1b_Ga=d,i=1,d=I\x1b\\".to_vec(),]
    );
    assert_eq!(
        forced_cells,
        b"SCROLLABLE  \n            \n            \nMODAL       \n            \n            "
    );
    assert_eq!(forced_plan.resources(), []);
    assert_eq!(forced_plan.placements(), []);
    // Clearing the previous viewport-sized root surface damages its full extent.
    assert_eq!(forced_plan.damage(), &[sytui_engine::PaintRect::new(0, 0, 96, 96)]);
}

fn assert_hybrid_scene_output_failure_recovery() {
    let failure_hook = std::sync::Arc::new(OutputFailureHook { armed: AtomicBool::new(true) });
    let failed = NativeSession::with_event_limit_and_trusted_graphics_and_output_failure_hook(
        32,
        std::sync::Arc::clone(&failure_hook),
    );
    failed.resize_handle(INITIAL_COLUMNS, INITIAL_ROWS).expect("failure resize");
    wait_for_ready_input(&failed);
    failed
        .commit_with_context_handle(
            &initial_scene(1),
            context(1, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), false, None),
        )
        .expect("failure setup admission");
    let failure = wait_for_commit_failure(&failed);
    assert_eq!(failure.kind(), crate::BindingErrorKind::InvalidState);
    assert!(failed.output_desynchronized_for_test());
    assert_eq!(
        failed.output_recovery_transaction_handle().expect("recovery witness"),
        Some(String::from("1"))
    );
    assert!(failed.last_applied_commit_handle().expect("failed applied witness").is_none());
    assert!(failed.last_graphics_plan_for_test().expect("failed graphics witness").is_none());
    assert_eq!(failed.last_frame_revision_handle().expect("failed frame revision"), None);
    failed.drain_output_handle(u32::MAX).unwrap_err();

    failed
        .commit_with_context_handle(
            &initial_scene(2),
            context(2, 8, (INITIAL_COLUMNS, INITIAL_ROWS), (false, 2), true, Some(1)),
        )
        .expect("recovery admission");
    let recovery_event = wait_for_ready_commit(&failed);
    assert!(recovery_event[0].applied.is_some());
    assert!(!failed.output_desynchronized_for_test());
    let recovery_output = failed.drain_output_handle(u32::MAX).expect("recovery output");
    let (recovery_graphics, recovery_cells) = split_output(&recovery_output);
    let recovery_plan = failed
        .last_graphics_plan_for_test()
        .expect("recovery graphics plan")
        .expect("recovery plan");
    assert_eq!(recovery_graphics, expected_initial_graphics(&recovery_plan));
    assert_eq!(recovery_cells, b"SCROLLABLE\n          \n          \nMOMODA    \n          ");
}

fn parse_kitty_placement_z(frame: &[u8]) -> Option<(u32, u32, i32)> {
    let text = std::str::from_utf8(frame).ok()?;
    let body = text.split("\x1b_G").nth(1)?.strip_suffix("\x1b\\")?;
    let mut is_place = false;
    let mut z = 0_i32;
    for field in body.split(',') {
        if field == "a=p" {
            is_place = true;
        } else if let Some(value) = field.strip_prefix("z=") {
            z = value.parse::<i32>().ok()?;
        }
    }
    if !is_place {
        return None;
    }
    let cursor = text.strip_prefix("\x1b[")?.split('H').next()?;
    let (row, col) = cursor.split_once(';')?;
    Some((row.parse::<u32>().ok()?, col.parse::<u32>().ok()?, z))
}

#[test]
fn floating_overlays_emit_ordered_kitty_z_planes_over_page_surfaces_and_clean_up_on_close() {
    const COLS: u32 = 14;
    const ROWS: u32 = 8;
    let root = handle(1);
    let page_card = handle(2);
    let page_text = handle(3);
    let popover = handle(4);
    let modal_backdrop = handle(7);
    let modal = handle(5);
    let toast = handle(6);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: page_card, parent: root },
            Mutation::CreateText { handle: page_text, parent: root, text: text("PAGEUNDERLAY!!") },
            Mutation::CreateView { handle: popover, parent: root },
            Mutation::CreateView { handle: modal_backdrop, parent: root },
            Mutation::CreateView { handle: modal, parent: modal_backdrop },
            Mutation::CreateView { handle: toast, parent: root },
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(root, "width", PropertyValue::Integer(i64::from(COLS))),
            style(root, "height", PropertyValue::Integer(i64::from(ROWS))),
            style(root, "background", PropertyValue::Text(text("truecolor:101018"))),
            // High CSS z-index on page content; floating overlays must still outrank it.
            style(page_card, "position", PropertyValue::Text(text("relative"))),
            style(page_card, "z-index", PropertyValue::Integer(50)),
            style(page_card, "width", PropertyValue::Integer(6)),
            style(page_card, "height", PropertyValue::Integer(2)),
            style(page_card, "background", PropertyValue::Text(text("truecolor:204080"))),
            style(page_card, "radius", PropertyValue::Integer(4)),
            style(page_card, "opacity", PropertyValue::Integer(200)),
            // Native cell text directly below the overlays.
            style(page_text, "width", PropertyValue::Integer(i64::from(COLS))),
            style(page_text, "height", PropertyValue::Integer(1)),
            style(page_text, "foreground", PropertyValue::Text(text("truecolor:ffffff"))),
            style(page_text, "fontFamily", PropertyValue::Text(text("mono"))),
            // Popover (z=1), Modal scrim + Modal (z=2) with its own cell text, Toast (z=3).
            style(popover, "width", PropertyValue::Integer(1)),
            style(popover, "height", PropertyValue::Integer(1)),
            style(popover, "background", PropertyValue::Text(text("truecolor:303050"))),
            style(popover, "radius", PropertyValue::Integer(4)),
            style(popover, "opacity", PropertyValue::Integer(250)),
            style(modal_backdrop, "width", PropertyValue::Integer(1)),
            style(modal_backdrop, "height", PropertyValue::Integer(1)),
            style(modal_backdrop, "background", PropertyValue::Text(text("#00000080"))),
            style(modal, "width", PropertyValue::Integer(1)),
            style(modal, "height", PropertyValue::Integer(1)),
            style(modal, "background", PropertyValue::Text(text("truecolor:502030"))),
            style(modal, "radius", PropertyValue::Integer(4)),
            style(modal, "opacity", PropertyValue::Integer(255)),
            style(modal, "foreground", PropertyValue::Text(text("truecolor:ffffff"))),
            style(modal, "fontFamily", PropertyValue::Text(text("mono"))),
            property(modal, "text", PropertyValue::Text(text("MOD!"))),
            style(toast, "width", PropertyValue::Integer(1)),
            style(toast, "height", PropertyValue::Integer(1)),
            style(toast, "background", PropertyValue::Text(text("truecolor:205030"))),
            style(toast, "radius", PropertyValue::Integer(4)),
            style(toast, "opacity", PropertyValue::Integer(250)),
            Mutation::Append { parent: root, child: page_card },
            Mutation::Append { parent: root, child: page_text },
            Mutation::Append { parent: root, child: popover },
            Mutation::Append { parent: modal_backdrop, child: modal },
            Mutation::Append { parent: root, child: modal_backdrop },
            Mutation::Append { parent: root, child: toast },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("overlay scene batch")
    .encode()
    .expect("overlay scene encoding");

    let session = NativeSession::with_event_limit_and_trusted_graphics(32);
    session.resize_handle(COLS, ROWS).expect("resize");
    wait_for_ready_input(&session);

    let bindings: Vec<NativeTargetBinding> = (1..=7)
        .map(|node| NativeTargetBinding {
            public_node: node.to_string(),
            native_node: node.to_string(),
            generation: String::from("1"),
        })
        .collect();
    let overlay_list = vec![
        NativeOverlay {
            kind: String::from("rectangle"),
            id: String::from("90"),
            owner: String::from("4"),
            x: 1,
            y: 1,
            width: Some(6),
            height: Some(2),
            z_index: 1,
            clip_to_owner: Some(false),
            retained_root: None,
            backdrop: Some(false),
        },
        NativeOverlay {
            kind: String::from("rectangle"),
            id: String::from("93"),
            owner: String::from("7"),
            x: 0,
            y: 0,
            width: Some(COLS),
            height: Some(ROWS),
            z_index: 2,
            clip_to_owner: Some(false),
            retained_root: None,
            backdrop: Some(true),
        },
        NativeOverlay {
            kind: String::from("rectangle"),
            id: String::from("91"),
            owner: String::from("5"),
            x: 2,
            y: 2,
            width: Some(6),
            height: Some(2),
            z_index: 2,
            clip_to_owner: Some(false),
            retained_root: None,
            backdrop: Some(false),
        },
        NativeOverlay {
            kind: String::from("rectangle"),
            id: String::from("92"),
            owner: String::from("6"),
            x: 4,
            y: 3,
            width: Some(6),
            height: Some(2),
            z_index: 3,
            clip_to_owner: Some(false),
            retained_root: None,
            backdrop: Some(false),
        },
    ];
    let make_context = |tx: u64, with_overlays: bool| NativeCommitContext {
        session_generation: String::from("8"),
        scene_revision: tx.to_string(),
        root_epoch: String::from("1"),
        columns: COLS,
        rows: ROWS,
        frame: Some(format!("zplane-{tx}")),
        style_states: None,
        target_bindings: Some(bindings.clone()),
        overlays: with_overlays.then(|| overlay_list.clone()),
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        reduced_motion: None,
        modes: None,
        full_frame: Some(false),
        recovery_of_transaction: None,
        reveal_focus: None,
        scroll: None,
        dark: None,
        hover_capable: None,
        selection: None,
        delta: None,
    };

    session
        .commit_with_context_handle(&batch, make_context(1, true))
        .expect("open overlays commit");
    let open_event = wait_for_ready_commit(&session);
    let open_applied = open_event[0].applied.as_ref().expect("applied open");
    // Underlying page cell text at row 2 col 0..2 stays visible, modal's own text ("M","O","D","!")
    // sits at row 2 col 2..6 above the modal background, and the covered underlay at col 6..8 is cleared.
    let cell_at = |row: u32, col: u32| {
        open_applied
            .native_frame
            .spans
            .iter()
            .find(|span| span.row == row && span.column == col)
            .map(|span| span.text.as_str())
    };
    assert_eq!(cell_at(2, 0), Some("P"));
    assert_eq!(cell_at(2, 2), Some("M"));
    assert_eq!(cell_at(2, 3), Some("O"));
    assert_eq!(cell_at(2, 4), Some("D"));
    assert_eq!(cell_at(2, 5), Some("!"));
    assert_eq!(cell_at(2, 6), None, "underlying page text under opaque modal must be cleared");
    assert_eq!(cell_at(2, 8), Some("R"), "page text outside modal stays intact");

    let open_output = session.drain_output_handle(u32::MAX).expect("open output");
    let (open_graphics, _) = split_output(&open_output);
    let placed: Vec<(u32, u32, i32)> =
        open_graphics.iter().filter_map(|frame| parse_kitty_placement_z(frame)).collect();
    // 1-based cursor origins: page_card (1,1) [smaller], popover (2,2), modal_scrim (1,1) [full],
    // modal (3,3), toast (4,5). Collect both (1,1) entries in z-order: page_card < modal_scrim.
    let mut origin_1_1: Vec<i32> =
        placed.iter().filter(|(r, c, _)| *r == 1 && *c == 1).map(|(_, _, z)| *z).collect();
    origin_1_1.sort_unstable();
    assert_eq!(origin_1_1.len(), 2, "expected page card and modal scrim at (1,1): {placed:?}");
    let (page_z, scrim_z) = (origin_1_1[0], origin_1_1[1]);
    let z_at = |row: u32, col: u32| {
        placed
            .iter()
            .find(|(r, c, _)| *r == row && *c == col)
            .map(|(_, _, z)| *z)
            .unwrap_or_else(|| panic!("missing placement at ({row},{col}) in {placed:?}"))
    };
    let popover_z = z_at(2, 2);
    let modal_z = z_at(3, 3);
    let toast_z = z_at(4, 5);
    assert!(
        page_z < popover_z
            && popover_z < scrim_z
            && scrim_z < modal_z
            && modal_z < toast_z
            && toast_z < 0,
        "expected strict z-planes page({page_z}) < popover({popover_z}) < scrim({scrim_z}) < modal({modal_z}) < toast({toast_z}) < 0"
    );

    // Close and unmount all overlays: placements and images for overlays must be deleted with zero ghosts.
    let close_batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::Remove { parent: root, child: popover },
            Mutation::Remove { parent: modal_backdrop, child: modal },
            Mutation::Remove { parent: root, child: modal_backdrop },
            Mutation::Remove { parent: root, child: toast },
            Mutation::Delete { handle: popover },
            Mutation::Delete { handle: modal },
            Mutation::Delete { handle: modal_backdrop },
            Mutation::Delete { handle: toast },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("close batch")
    .encode()
    .expect("close encode");
    session
        .commit_with_context_handle(&close_batch, make_context(2, false))
        .expect("close overlays commit");
    let _ = wait_for_ready_commit(&session);
    let close_output = session.drain_output_handle(u32::MAX).expect("close output");
    let (close_graphics, _) = split_output(&close_output);
    let placement_deletes =
        close_graphics.iter().filter(|frame| frame.windows(3).any(|w| w == b"d=i")).count();
    let image_deletes =
        close_graphics.iter().filter(|frame| frame.windows(3).any(|w| w == b"d=I")).count();
    assert!(
        placement_deletes >= 3,
        "every closed overlay placement must be deleted: {close_graphics:?}"
    );
    assert!(image_deletes >= 3, "every closed overlay image must be freed: {close_graphics:?}");
    let closed_plan =
        session.last_graphics_plan_for_test().expect("closed plan query").expect("closed plan");
    assert_eq!(
        closed_plan.placements().iter().filter(|p| p.is_visible()).count(),
        1,
        "only the page card placement remains after overlays close"
    );
}
