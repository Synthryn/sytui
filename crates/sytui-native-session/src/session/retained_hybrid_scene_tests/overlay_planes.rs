use super::*;

const COLS: u32 = 14;
const ROWS: u32 = 8;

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

fn overlay_scene() -> Vec<u8> {
    let root = handle(1);
    let page_card = handle(2);
    let page_text = handle(3);
    let popover = handle(4);
    let modal_backdrop = handle(7);
    let modal = handle(5);
    let toast = handle(6);
    MutationBatch::new(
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
    .expect("overlay scene encoding")
}

fn overlay_list() -> Vec<NativeOverlay> {
    vec![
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
    ]
}

fn plane_bindings() -> Vec<NativeTargetBinding> {
    (1..=7)
        .map(|node| NativeTargetBinding {
            public_node: node.to_string(),
            native_node: node.to_string(),
            generation: String::from("1"),
        })
        .collect()
}

fn plane_context(tx: u64, with_overlays: bool) -> NativeCommitContext {
    NativeCommitContext {
        session_generation: String::from("8"),
        scene_revision: tx.to_string(),
        root_epoch: String::from("1"),
        columns: COLS,
        rows: ROWS,
        frame: Some(format!("zplane-{tx}")),
        style_states: None,
        target_bindings: Some(plane_bindings()),
        overlays: with_overlays.then(overlay_list),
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
    }
}

/// The open overlay scene, committed; returns the session and its applied commit event.
fn open_overlays() -> (NativeSession, Vec<crate::NativeEvent>) {
    let session = NativeSession::with_event_limit_and_trusted_graphics(32);
    session.resize_handle(COLS, ROWS).expect("resize");
    wait_for_ready_input(&session);

    session
        .commit_with_context_handle(&overlay_scene(), plane_context(1, true))
        .expect("open overlays commit");
    let open_event = wait_for_ready_commit(&session);
    (session, open_event)
}

/// Strict z-planes for the placements of the open scene.
fn assert_ordered_planes(session: &NativeSession) {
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
        placed.iter().find(|(r, c, _)| *r == row && *c == col).map_or_else(
            || panic!("missing placement at ({row},{col}) in {placed:?}"),
            |(_, _, z)| *z,
        )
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
}

#[test]
fn floating_overlays_emit_ordered_kitty_z_planes_over_page_surfaces_and_clean_up_on_close() {
    let (session, open_event) = open_overlays();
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
    assert_ordered_planes(&session);

    let root = handle(1);
    let popover = handle(4);
    let modal_backdrop = handle(7);
    let modal = handle(5);
    let toast = handle(6);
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
        .commit_with_context_handle(&close_batch, plane_context(2, false))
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
