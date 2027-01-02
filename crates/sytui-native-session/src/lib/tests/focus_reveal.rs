use super::{prelude::*, support::*};

pub(super) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).assert_value("text")
}

pub(super) fn style(node: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(node), name: text(name), value }
}

pub(super) fn size(node: u64, width: i64, height: i64) -> [Mutation; 2] {
    [
        style(node, "width", PropertyValue::Integer(width)),
        style(node, "height", PropertyValue::Integer(height)),
    ]
}

/// An empty box that keeps its size in a scroll area with too little room for it.
pub(super) fn rigid(node: u64, width: i64, height: i64) -> [Mutation; 3] {
    let [width, height] = size(node, width, height);
    [width, height, style(node, "flex-shrink", PropertyValue::Integer(0))]
}

pub(super) fn column(node: u64) -> Mutation {
    style(node, "direction", PropertyValue::Text(text("column")))
}

pub(super) fn scroll(node: u64) -> Mutation {
    style(node, "overflow", PropertyValue::Text(text("scroll")))
}

/// Root 10x6 holding one 10x3 scroll area of ten one-row children (nodes 3..=12).
fn single_owner_scene() -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        column(1),
        column(2),
        scroll(2),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 3));
    for row in 3..=12 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(2) });
        operations.extend(rigid(row, 10, 1));
    }
    wire(1, operations)
}

/// Outer 10x3 scroll area: three spacer rows (3..=5), then a 10x2 inner scroll
/// area (6) of six one-row children (7..=12).
fn nested_owner_scene() -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        column(1),
        column(2),
        scroll(2),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 3));
    for row in 3..=5 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(2) });
        operations.extend(rigid(row, 10, 1));
    }
    operations.push(Mutation::CreateView { handle: handle(6), parent: handle(2) });
    operations.extend([column(6), scroll(6)]);
    operations.extend(rigid(6, 10, 2));
    for row in 7..=12 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(6) });
        operations.extend(rigid(row, 10, 1));
    }
    wire(1, operations)
}

pub(super) fn touch(transaction: u64) -> Vec<u8> {
    wire(
        transaction,
        vec![Mutation::SetProperty {
            handle: handle(1),
            name: text("hovered"),
            value: PropertyValue::Bool(transaction.is_multiple_of(2)),
        }],
    )
}

pub(super) fn context(
    focused: Option<u64>,
    reveal_focus: Option<bool>,
) -> crate::NativeCommitContext {
    let style_states = focused.map(|node| {
        vec![crate::NativeStyleStateEvidence {
            node: node.to_string(),
            generation: String::from("1"),
            hover: None,
            focus: Some(true),
            focus_visible: None,
            focus_within: None,
            active: None,
            selected: None,
            disabled: None,
            checked: None,
            expanded: None,
            data_states: None,
            aria: None,
            groups: None,
            peers: None,
            container: None,
            dir: None,
        }]
    });
    crate::NativeCommitContext {
        session_generation: String::from("1"),
        scene_revision: String::from("1"),
        root_epoch: String::from("1"),
        columns: 10,
        rows: 6,
        frame: None,
        target_bindings: None,
        overlays: None,
        color_depth: None,
        no_color: None,
        profile: None,
        unicode_profile: None,
        capability_snapshot: None,
        style_states,
        selection: None,
        reduced_motion: None,
        contrast: None,
        modes: None,
        full_frame: None,
        recovery_of_transaction: None,
        reveal_focus,
        scroll: None,
        dark: None,
        hover_capable: None,
        delta: None,
    }
}

pub(super) fn commit(
    session: &NativeSession,
    bytes: &[u8],
    context: crate::NativeCommitContext,
) -> crate::NativeAppliedCommit {
    session.commit_with_context_handle(bytes, context).assert_value("commit accepted");
    let mut events = drain_ready_events(session, 1);
    events.remove(0).applied.assert_value("applied frame")
}

pub(super) fn offset_rows(applied: &crate::NativeAppliedCommit, node: u64) -> u32 {
    let node = node.to_string();
    applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == node)
        .assert_value("placement")
        .scroll_offset
        .rows
}

pub(super) fn on_screen(applied: &crate::NativeAppliedCommit, node: u64) -> bool {
    let node = node.to_string();
    applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == node)
        .assert_value("placement")
        .clipped_rect
        .is_some()
}

/// The reveal lands in the commit, as a host that turned animation off asks.
pub(super) fn immediate(mut context: crate::NativeCommitContext) -> crate::NativeCommitContext {
    context.scroll = Some(crate::NativeScrollInput {
        feel: Some(crate::NativeScrollFeel { notch_rows: None, animate: Some(false) }),
        commands: Vec::new(),
    });
    context
}

#[test]
fn focus_without_a_reveal_request_leaves_the_scroll_owner_alone() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let applied = commit(&session, &touch(2), context(Some(12), None));
    assert_eq!(offset_rows(&applied, 2), 0);
    assert!(!on_screen(&applied, 12));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn revealed_focus_scrolls_its_owner_just_enough_and_the_offset_persists() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let revealed = commit(&session, &touch(2), immediate(context(Some(12), Some(true))));
    // Ten rows in a three-row viewport: the last row is visible at offset 7.
    assert_eq!(offset_rows(&revealed, 2), 7);
    assert!(on_screen(&revealed, 12));
    assert!(!on_screen(&revealed, 3));
    assert_eq!(revealed.revealed, ["2"]);
    let later = commit(&session, &touch(3), context(Some(12), None));
    assert_eq!(offset_rows(&later, 2), 7);
    assert_eq!(later.revealed, [] as [std::string::String; 0]);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn revealed_focus_moves_every_nested_owner() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &nested_owner_scene(), context(None, None));
    let revealed = commit(&session, &touch(2), immediate(context(Some(12), Some(true))));
    // The inner area shows its last two of six rows; the outer area then
    // scrolls the inner area's bottom edge into its three-row viewport.
    assert_eq!(offset_rows(&revealed, 6), 4);
    assert_eq!(offset_rows(&revealed, 2), 2);
    assert!(on_screen(&revealed, 12));
    assert_eq!(revealed.revealed, ["2", "6"]);
    session.dispose_handle().assert_value("dispose");
}

/// A 10x6 page of six rows, then a 10x6 overlay root (3) that lies past the screen in flow and is
/// drawn at its top, holding a 10x3 scroll area (4) of ten one-row children (5..=14).
fn overlay_owner_scene() -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::CreateView { handle: handle(3), parent: handle(1) },
        Mutation::CreateView { handle: handle(4), parent: handle(3) },
        column(1),
        column(3),
        column(4),
        scroll(4),
        Mutation::SetProperty {
            handle: handle(3),
            name: text("overlay"),
            value: PropertyValue::Bool(true),
        },
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 6));
    operations.extend(size(3, 10, 6));
    operations.extend(size(4, 10, 3));
    for row in 5..=14 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(4) });
        operations.extend(rigid(row, 10, 1));
    }
    wire(1, operations)
}

fn with_overlay(mut context: crate::NativeCommitContext) -> crate::NativeCommitContext {
    context.overlays = Some(vec![crate::NativeOverlay {
        kind: String::from("retained"),
        id: String::from("90"),
        owner: String::from("3"),
        x: 0,
        y: 0,
        width: None,
        height: None,
        z_index: 1,
        clip_to_owner: None,
        retained_root: Some(String::from("3")),
        backdrop: None,
        placement: None,
    }]);
    context
}

#[test]
fn revealed_focus_scrolls_an_owner_inside_an_overlay() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &overlay_owner_scene(), with_overlay(context(None, None)));
    let focused = with_overlay(immediate(context(Some(14), Some(true))));
    let revealed = commit(&session, &touch(2), focused);
    assert_eq!(offset_rows(&revealed, 4), 7);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn revealing_an_already_visible_target_does_not_move_the_owner() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let applied = commit(&session, &touch(2), context(Some(4), Some(true)));
    assert_eq!(offset_rows(&applied, 2), 0);
    assert!(on_screen(&applied, 4));
    session.dispose_handle().assert_value("dispose");
}

fn scrolling(
    mut context: crate::NativeCommitContext,
    commands: Vec<crate::NativeScrollCommand>,
) -> crate::NativeCommitContext {
    let feel = context.scroll.take().and_then(|input| input.feel);
    context.scroll = Some(crate::NativeScrollInput { feel, commands });
    context
}

fn wheel(node: u64, delta: i32, at_millis: f64) -> crate::NativeScrollCommand {
    crate::NativeScrollCommand {
        kind: String::from("wheel"),
        node: node.to_string(),
        amount: Some(delta),
        axis: None,
        smooth: None,
        at_millis,
        scope: None,
    }
}

#[test]
fn a_wheel_burst_moves_a_notch_then_one_row_a_report_and_stops_at_the_end() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    session.test_advance_motion_clock_handle(0).assert_value("freeze");
    let burst = vec![wheel(5, 1, 0.0), wheel(5, 1, 10.0), wheel(5, 1, 20.0)];
    let applied = commit(&session, &touch(2), scrolling(context(None, None), burst));
    // A notch of three rows, then the dense reports a row each.
    assert_eq!(offset_rows(&applied, 2), 5);
    let far = vec![wheel(5, 1, 500.0), wheel(5, 1, 510.0), wheel(5, 1, 520.0)];
    let applied = commit(&session, &touch(3), scrolling(context(None, None), far));
    assert_eq!(offset_rows(&applied, 2), 7);
    assert!(applied.motion_wake_delay_micros.is_none());
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_revealed_focus_glides_to_its_target_on_the_motion_clock() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    session.test_advance_motion_clock_handle(0).assert_value("freeze");
    let first = commit(&session, &touch(2), context(Some(12), Some(true)));
    let started = offset_rows(&first, 2);
    assert!((1..7).contains(&started), "the first frame is a step, not the end: {started}");
    assert!(first.motion_wake_delay_micros.is_some());
    session.test_advance_motion_clock_handle(300).assert_value("advance");
    let settled = commit(&session, &touch(3), context(Some(12), None));
    assert_eq!(offset_rows(&settled, 2), 7);
    assert!(settled.motion_wake_delay_micros.is_none());
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn reduced_motion_reveals_at_once() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    session.test_advance_motion_clock_handle(0).assert_value("freeze");
    let mut reduced = context(Some(12), Some(true));
    reduced.reduced_motion = Some(true);
    let applied = commit(&session, &touch(2), reduced);
    assert_eq!(offset_rows(&applied, 2), 7);
    assert!(applied.motion_wake_delay_micros.is_none());
    session.dispose_handle().assert_value("dispose");
}

/// A 8x3 scroll area (2) of ten one-row children and a 2x3 track (13) whose thumb (14) the engine
/// places from the area's scroll state. The thumb names the area; with `track_first` the track is
/// created before the area, so no sibling order links them.
fn thumb_scene(track_first: bool, thumb_for: &str) -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "direction", PropertyValue::Text(text("row"))),
    ];
    operations.extend(size(1, 10, 6));
    let mut track =
        vec![Mutation::CreateView { handle: handle(13), parent: handle(1) }, column(13)];
    track.extend(size(13, 2, 3));
    track.push(Mutation::CreateView { handle: handle(14), parent: handle(13) });
    track.push(style(14, "width", PropertyValue::Integer(1)));
    track.push(Mutation::SetProperty {
        handle: handle(14),
        name: text("scrollThumbFor"),
        value: PropertyValue::Text(text(thumb_for)),
    });
    let mut area = vec![
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        column(2),
        scroll(2),
        Mutation::SetProperty {
            handle: handle(2),
            name: text("scrollId"),
            value: PropertyValue::Text(text("panel")),
        },
    ];
    area.extend(size(2, 8, 3));
    for row in 3..=12 {
        area.push(Mutation::CreateView { handle: handle(row), parent: handle(2) });
        area.extend(rigid(row, 8, 1));
    }
    if track_first {
        operations.extend(track);
        operations.extend(area);
    } else {
        operations.extend(area);
        operations.extend(track);
    }
    wire(1, operations)
}

fn thumb(applied: &crate::NativeAppliedCommit) -> (i32, u32) {
    let rect = applied
        .geometry
        .placements
        .iter()
        .find(|placement| placement.node == "14")
        .assert_value("thumb placement")
        .rect;
    (rect.row, rect.height)
}

fn thumb_follows_scroll(track_first: bool) {
    let session = NativeSession::with_event_limit(4);
    let first = commit(&session, &thumb_scene(track_first, "panel"), context(None, None));
    // Ten rows in a three-row view: a one-row thumb at the top of its three-row track.
    assert_eq!(thumb(&first), (0, 1));
    session.test_advance_motion_clock_handle(0).assert_value("freeze");
    let notch = vec![wheel(5, 1, 0.0)];
    let moved = commit(&session, &touch(2), scrolling(immediate(context(None, None)), notch));
    // The notch is three rows: round(3 * 2 / 7) = 1.
    assert_eq!(offset_rows(&moved, 2), 3);
    assert_eq!(thumb(&moved), (1, 1));
    let end = vec![wheel(5, 100, 500.0)];
    let ended = commit(&session, &touch(3), scrolling(immediate(context(None, None)), end));
    assert_eq!(offset_rows(&ended, 2), 7);
    assert_eq!(thumb(&ended), (2, 1));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn the_thumb_moves_in_the_commit_that_scrolls_its_container() {
    thumb_follows_scroll(false);
}

#[test]
fn the_thumb_finds_its_container_by_name_not_by_sibling_order() {
    thumb_follows_scroll(true);
}

#[test]
fn a_thumb_naming_no_container_is_not_placed() {
    let session = NativeSession::with_event_limit(4);
    let first = commit(&session, &thumb_scene(false, "missing"), context(None, None));
    // Unlinked, the thumb is never given rows (linked, the same scene gives it `(0, 1)`).
    assert_eq!(thumb(&first), (0, 0));
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_thumb_goes_with_its_container_and_comes_back() {
    let named = |name: &str| Mutation::SetProperty {
        handle: handle(2),
        name: text("scrollId"),
        value: PropertyValue::Text(text(name)),
    };
    let session = NativeSession::with_event_limit(4);
    let first = commit(&session, &thumb_scene(false, "panel"), context(None, None));
    assert_eq!(thumb(&first), (0, 1));
    let renamed = commit(&session, &wire(2, vec![named("other")]), context(None, None));
    assert_eq!(thumb(&renamed), (0, 0));
    let back = commit(&session, &wire(3, vec![named("panel")]), context(None, None));
    assert_eq!(thumb(&back), (0, 1));
    session.dispose_handle().assert_value("dispose");
}

fn placed(applied: &crate::NativeAppliedCommit, node: u64) -> &crate::NativeGeometryPlacement {
    let node = node.to_string();
    let mut placements = applied.geometry.placements.iter();
    placements.find(|placement| placement.node == node).assert_value("placement")
}

fn command(kind: &str, amount: i32) -> crate::NativeScrollCommand {
    let kind = String::from(kind);
    crate::NativeScrollCommand { kind, axis: Some(String::from("x")), ..wheel(2, amount, 0.0) }
}

/// A 10x1 row (2) of ten 4-column boxes with `overflow-x` as given.
fn row_scene(overflow: &str) -> Vec<u8> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        column(1),
        style(2, "direction", PropertyValue::Text(text("row"))),
        style(2, "overflow-x", PropertyValue::Text(text(overflow))),
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 1));
    for item in 3..=12 {
        operations.push(Mutation::CreateView { handle: handle(item), parent: handle(2) });
        operations.extend(size(item, 4, 1));
        operations.push(style(item, "flex-shrink", PropertyValue::Integer(0)));
    }
    wire(1, operations)
}

#[test]
fn commands_with_the_x_axis_move_columns_within_the_content() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &row_scene("scroll"), context(None, None));
    let still = || immediate(context(None, None));
    let mut transaction = 1;
    for (kind, amount, columns) in
        [("line", 3, 3), ("page", 1, 12), ("end", 0, 30), ("to", -5, 0), ("to", 99, 30)]
    {
        transaction += 1;
        let commands = vec![command(kind, amount)];
        let applied = commit(&session, &touch(transaction), scrolling(still(), commands));
        let offset = placed(&applied, 2).scroll_offset;
        assert_eq!((offset.columns, offset.rows), (columns, 0), "{kind} {amount}");
    }
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn geometry_names_the_axes_only_a_script_can_scroll() {
    for (overflow, locked) in [("hidden", true), ("scroll", false)] {
        let session = NativeSession::with_event_limit(4);
        let applied = commit(&session, &row_scene(overflow), context(None, None));
        let axes = placed(&applied, 2).scroll_locked.unwrap_or_default();
        assert_eq!((axes.columns, axes.rows), (locked, false), "{overflow}");
        session.dispose_handle().assert_value("dispose");
    }
}

#[test]
fn an_offset_the_host_sets_comes_to_rest_at_a_snapping_row() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let snap = |node, name, value| style(node, name, PropertyValue::Text(text(value)));
    let applied = commit(
        &session,
        &wire(
            2,
            vec![
                snap(2, "scroll-snap-type", "y mandatory"),
                snap(3, "scroll-snap-align", "start none"),
                snap(8, "scroll-snap-align", "start none"),
                Mutation::SetProperty {
                    handle: handle(2),
                    name: text("offsetRow"),
                    value: PropertyValue::Integer(4),
                },
            ],
        ),
        context(None, None),
    );
    assert_eq!(offset_rows(&applied, 2), 5);
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_revealed_focus_comes_to_rest_at_a_snapping_row() {
    let session = NativeSession::with_event_limit(4);
    commit(&session, &single_owner_scene(), context(None, None));
    let snap = |node, name, value| style(node, name, PropertyValue::Text(text(value)));
    let snapping = vec![
        snap(2, "scroll-snap-type", "y mandatory"),
        snap(3, "scroll-snap-align", "start none"),
        snap(9, "scroll-snap-align", "start none"),
    ];
    commit(&session, &wire(2, snapping), context(None, None));
    // The eighth row needs an offset of 5; the nearest box starts at 6 and shows it too.
    let revealed = commit(&session, &touch(3), immediate(context(Some(10), Some(true))));
    assert_eq!(offset_rows(&revealed, 2), 6);
    assert!(on_screen(&revealed, 10));
    session.dispose_handle().assert_value("dispose");
}

/// A 10x6 root whose second box is a 10x3 scroll area of ten one-row children, moved by
/// `translate` (`x_px x_percent x_ch y_px y_percent y_ch`).
fn translate_scroll_area(transaction: u64, translate: &str) -> Vec<u8> {
    let moved = style(2, "translate", PropertyValue::Text(text(translate)));
    if transaction > 1 {
        return wire(transaction, vec![moved]);
    }
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        column(1),
        column(2),
        scroll(2),
        moved,
    ];
    operations.extend(size(1, 10, 6));
    operations.extend(size(2, 10, 3));
    for row in 3..=12 {
        operations.push(Mutation::CreateView { handle: handle(row), parent: handle(2) });
        operations.extend(rigid(row, 10, 1));
    }
    wire(transaction, operations)
}

/// Checks the anchor of the scroll area against the boxes of the same frame, as the host does,
/// and returns the child row it names.
fn anchored_row(applied: &crate::NativeAppliedCommit) -> Option<u64> {
    let find = |node: u64| {
        applied
            .geometry
            .placements
            .iter()
            .find(|placement| placement.node.0 == node)
            .assert_value("placement")
    };
    let owner = find(2);
    let anchor = owner.visible_child_anchor.as_ref()?;
    let child = find(anchor.child.node.0);
    assert!(child.visible);
    assert_eq!(
        i64::from(child.rect.row) + i64::from(anchor.intra_child_row),
        i64::from(owner.content_rect.row) + i64::from(anchor.viewport_row),
    );
    Some(anchor.child.node.0)
}

#[test]
fn a_translated_scroll_area_anchors_to_the_boxes_it_shows() {
    let session = NativeSession::with_event_limit(16);
    // In place, then moving down until only its first row, then nothing, is on screen; then
    // partly and wholly above and left of the screen.
    let steps = [
        ("0 0 0 0 0 0", Some(3)),
        ("0 0 0 16 0 0", Some(3)),
        ("0 0 0 80 0 0", Some(3)),
        ("0 0 0 200 0 0", None),
        ("0 0 0 -16 0 0", Some(4)),
        ("0 0 0 -200 0 0", None),
        ("0 -100 0 0 0 0", None),
        ("0 -50 0 0 0 0", Some(3)),
    ];
    for (transaction, (translate, row)) in (1..).zip(steps) {
        let bytes = translate_scroll_area(transaction, translate);
        let applied = commit(&session, &bytes, context(None, None));
        assert_eq!(anchored_row(&applied), row, "{translate}");
    }
    session.dispose_handle().assert_value("dispose");
}

#[test]
fn a_scroll_area_translated_off_screen_still_reveals_and_keeps_its_offset() {
    // Wholly below the screen, and with only its first two rows on it.
    for translate in ["0 0 0 200 0 0", "0 0 0 64 0 0"] {
        let bytes = translate_scroll_area(1, translate);
        let session = NativeSession::with_event_limit(16);
        commit(&session, &bytes, context(None, None));
        let revealed = commit(&session, &touch(2), immediate(context(Some(12), Some(true))));
        assert_eq!(offset_rows(&revealed, 2), 7, "{translate}");
        let row = (translate == "0 0 0 64 0 0").then_some(10);
        assert_eq!(anchored_row(&revealed), row, "{translate}");
        let back = translate_scroll_area(3, "0 0 0 0 0 0");
        let shown = commit(&session, &back, context(Some(12), None));
        assert_eq!(offset_rows(&shown, 2), 7, "{translate}");
        assert_eq!(anchored_row(&shown), Some(10), "{translate}");
        session.dispose_handle().assert_value("dispose");
    }
}

#[test]
fn sticky_and_fixed_boxes_move_with_a_translated_scroll_area() {
    // Where each box of a scrolled area with a sticky and a fixed child is drawn.
    let boxes = |translate: &str| {
        let session = NativeSession::with_event_limit(16);
        commit(&session, &translate_scroll_area(1, translate), context(None, None));
        let position = |node, value| {
            [
                style(node, "position", PropertyValue::Text(text(value))),
                style(node, "top", PropertyValue::Integer(0)),
            ]
        };
        let mut operations = position(3, "sticky").to_vec();
        operations.extend(position(4, "fixed"));
        commit(&session, &wire(2, operations), context(None, None));
        let applied = commit(&session, &touch(3), immediate(context(Some(9), Some(true))));
        assert!(offset_rows(&applied, 2) > 0);
        let rects = applied
            .geometry
            .placements
            .iter()
            .filter(|placement| (2..=12).contains(&placement.node.0))
            .map(|placement| (placement.node.0, placement.rect.column, placement.rect.row))
            .collect::<Vec<_>>();
        session.dispose_handle().assert_value("dispose");
        rects
    };
    let placed = boxes("0 0 0 0 0 0");
    let moved = boxes("0 0 2 32 0 0");
    assert_eq!(
        moved,
        placed.iter().map(|(node, column, row)| (*node, column + 2, row + 2)).collect::<Vec<_>>(),
    );
}
