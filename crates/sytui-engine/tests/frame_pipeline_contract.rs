#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;
mod handle_fixture;
use frame_pipeline_common::*;

use sytui_engine::{
    AnsiCapabilities, AnsiColorDepth, AnsiEncodeOptions, CellRole, DiffOperation, Engine,
    FramePipelineError, FramePipelineOptions, LayoutViewport, ScreenPoint, ScreenSelection,
    StyleCacheContext, StyleCacheNodeIdentity, StyleLocalVariantContext, TextRunError,
    UnicodeProfile, default_unicode_profile,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

fn without_csi_sequences(value: &str) -> String {
    let mut visible = String::with_capacity(value.len());
    let mut characters = value.chars();
    while let Some(character) = characters.next() {
        if character == '\x1b' && characters.next() == Some('[') {
            for sequence_character in characters.by_ref() {
                if ('@'..='~').contains(&sequence_character) {
                    break;
                }
            }
        } else {
            visible.push(character);
        }
    }
    visible
}

fn first_frame(value: &str) -> MutationBatch {
    let root = handle(1);
    let view = handle(2);
    let text_node = handle(3);
    MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: view, parent: root },
            Mutation::CreateText { handle: text_node, parent: view, text: text(value) },
            Mutation::Append { parent: view, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch")
}

#[test]
fn one_revision_publishes_cells_diff_and_ansi_together() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");

    lay_out(&mut engine, 8, 1);
    let frame = engine.commit_frame(8).expect("frame");
    assert_eq!(frame.revision(), engine.revision());
    assert_eq!(frame.screen().columns(), 8);
    assert_eq!(frame.screen().rows(), 1);
    assert_eq!(frame.screen().text_at(0, 0), Some("r"));
    assert_eq!(frame.screen().text_at(0, 4), Some("y"));
    assert_eq!(frame.screen().cell(0, 5).expect("empty cell").role(), CellRole::Empty);
    assert!(!frame.diff().is_noop());
    assert_eq!(frame.diff().operation_count(), 5);
    assert!(matches!(
        frame.diff().operations().first(),
        Some(DiffOperation::ReplaceSpan(replacement))
            if replacement.row == 0
                && replacement.column == 0
                && replacement.old_width == 0
                && replacement.new.as_ref().is_some_and(|patch| patch.text.as_ref() == "r")
    ));
    assert_eq!(frame.ansi().spans().len(), 5);
    assert!(frame.ansi().as_str().starts_with("\x1b[?2026h\x1b[2J\x1b[H"));
}

#[test]
fn ansi_frame_warns_only_for_active_nonopaque_style_opacity() {
    let root = handle(1);
    let text_node = handle(2);
    let mut engine =
        Engine::new().with_style_cache_context(StyleCacheContext::new().with_local_mouse(true));
    engine
        .set_style_state_evidence(&[(
            StyleCacheNodeIdentity::new(2, 1),
            StyleLocalVariantContext::new().with_hover(false).with_mouse(true),
        )])
        .expect("inactive hover state");
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("opacity") },
            Mutation::SetStyleClasses { handle: text_node, source: text("hover:opacity-40") },
            Mutation::Append { parent: root, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("inactive opacity batch");
    engine.apply_batch(&batch).expect("inactive opacity class applies");

    lay_out(&mut engine, 20, 1);
    let frame = engine.commit_frame(20).expect("inactive opacity leaves cells valid");
    assert_eq!(frame.screen().text_at(0, 0), Some("o"));
    assert_eq!(frame.warnings(), []);

    engine
        .set_style_state_evidence(&[(
            StyleCacheNodeIdentity::new(2, 1),
            StyleLocalVariantContext::new().with_hover(true).with_mouse(true),
        )])
        .expect("active hover state");
    let transition = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") }],
    )
    .expect("hover transition");
    engine.apply_batch(&transition).expect("hover transition commits");

    lay_out(&mut engine, 20, 1);
    let frame = engine.commit_frame(20).expect("grouped alpha over an unknown backdrop commits");
    assert_eq!(frame.screen().text_at(0, 0), Some("o"));
    let [warning] = frame.warnings() else { panic!("{:?}", frame.warnings()) };
    assert_eq!(warning.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
    assert!(warning.message().contains("ANSI cells"));
    assert!(warning.message().contains("without fading"));
}

#[test]
fn opaque_style_opacity_remains_valid_for_ansi_frames() {
    let root = handle(1);
    let text_node = handle(2);
    let mut engine = Engine::new();
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("opaque") },
            Mutation::SetStyleClasses { handle: text_node, source: text("opacity-100") },
            Mutation::Append { parent: root, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("opaque opacity batch");
    engine.apply_batch(&batch).expect("opaque opacity class applies");

    lay_out(&mut engine, 20, 1);
    let frame = engine.commit_frame(20).expect("opaque opacity is represented exactly");
    assert_eq!(frame.screen().text_at(0, 0), Some("o"));
}

#[test]
fn detached_and_empty_opacity_nodes_do_not_reject_cell_frames() {
    let root = handle(1);
    let detached = handle(2);
    let empty = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: detached, parent: root },
            Mutation::CreateView { handle: empty, parent: root },
            style(detached, "opacity", PropertyValue::Integer(128)),
            style(empty, "opacity", PropertyValue::Integer(128)),
            style(empty, "width", PropertyValue::Integer(4)),
            style(empty, "height", PropertyValue::Integer(1)),
            Mutation::Append { parent: root, child: detached },
            Mutation::Append { parent: root, child: empty },
            Mutation::Remove { parent: root, child: detached },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("detached opacity batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("detached opacity batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");

    engine.commit_frame(4).expect("detached and non-rendering opacity do not affect cells");
}

#[test]
fn clipped_opacity_text_does_not_reject_cell_frames() {
    let root = handle(1);
    let hidden_text = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: hidden_text, parent: root, text: text("hidden") },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(text("hidden"))),
            style(hidden_text, "position", PropertyValue::Text(text("absolute"))),
            style(hidden_text, "top", PropertyValue::Integer(1)),
            style(hidden_text, "width", PropertyValue::Integer(4)),
            style(hidden_text, "height", PropertyValue::Integer(1)),
            style(hidden_text, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: hidden_text },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("clipped opacity batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("clipped opacity batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    assert!(
        layout
            .placements
            .all()
            .iter()
            .any(|placement| { placement.id == hidden_text.node().get() && !placement.visible })
    );

    engine.commit_frame(4).expect("clipped opacity does not affect cells");
}

#[test]
fn terminal_typography_aligns_text_at_bounded_viewports_and_honors_inline_override() {
    for (columns, centered, right) in [(120_u16, 58_usize, 117_usize), (40, 18, 37), (20, 8, 17)] {
        let root = handle(1);
        let view = handle(2);
        let text_node = handle(3);
        let mut engine = Engine::new();
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: view, parent: root },
                Mutation::CreateText { handle: text_node, parent: view, text: text("abc") },
                Mutation::Append { parent: view, child: text_node },
                style(root, "width", PropertyValue::Text(text("percent:10000"))),
                style(root, "height", PropertyValue::Integer(1)),
                style(view, "width", PropertyValue::Text(text("percent:10000"))),
                style(view, "height", PropertyValue::Integer(1)),
                Mutation::SetStyleClasses {
                    handle: text_node,
                    source: text("text-center font-bold"),
                },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("typography batch");
        engine.apply_batch(&batch).expect("typography batch applies");
        engine
            .layout(LayoutViewport { columns: u32::from(columns), rows: 1 })
            .expect("typography layout");

        let centered_frame = engine.commit_frame(columns).expect("centered frame");
        assert_eq!(centered_frame.screen().text_at(0, centered), Some("a"));
        assert_ne!(centered_frame.screen().cell(0, centered).expect("bold cell").style().id(), 0);

        let override_batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                style(text_node, "text-align", PropertyValue::Text(text("end"))),
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ],
        )
        .expect("inline typography override");
        engine.apply_batch(&override_batch).expect("inline typography override applies");
        engine
            .layout(LayoutViewport { columns: u32::from(columns), rows: 1 })
            .expect("right typography layout");
        let right_frame = engine.commit_frame(columns).expect("right aligned frame");
        assert_eq!(right_frame.screen().text_at(0, right), Some("a"));
    }
}

#[test]
fn repeated_commit_without_new_revision_is_a_noop() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    lay_out(&mut engine, 8, 1);
    let first = engine.commit_frame(8).expect("first frame");
    lay_out(&mut engine, 8, 1);
    let second = engine.commit_frame(8).expect("second frame");

    assert_eq!(first.revision(), second.revision());
    assert!(second.is_noop());
    assert_eq!(second.ansi().bytes(), []);
    let stats = engine.render_cache_stats();
    assert_eq!(stats.misses, 1);
    assert_eq!(stats.hits, 1);
}

#[test]
fn commit_frame_rejects_noncanonical_profile_on_cold_cache() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    let canonical = default_unicode_profile();
    let altered = UnicodeProfile { tab_size: canonical.tab_size + 1, ..canonical };

    lay_out(&mut engine, 8, 1);
    let result =
        engine.commit_frame_with_options(FramePipelineOptions::new(8).with_profile(altered));

    assert!(matches!(result, Err(FramePipelineError::Text(TextRunError::InvalidProfile))));
    let stats = engine.render_cache_stats();
    assert_eq!(stats.misses, 0);
    assert_eq!(stats.hits, 0);
}

#[test]
fn commit_frame_rejects_noncanonical_profile_on_warm_cache() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    lay_out(&mut engine, 8, 1);
    engine.commit_frame(8).expect("canonical default frame");
    let canonical = default_unicode_profile();
    let altered = UnicodeProfile { tab_size: canonical.tab_size + 1, ..canonical };

    lay_out(&mut engine, 8, 1);
    let result =
        engine.commit_frame_with_options(FramePipelineOptions::new(8).with_profile(altered));

    assert!(matches!(result, Err(FramePipelineError::Text(TextRunError::InvalidProfile))));
    let stats = engine.render_cache_stats();
    assert_eq!(stats.misses, 1);
    assert_eq!(stats.hits, 0);

    lay_out(&mut engine, 8, 1);
    assert!(engine.commit_frame(8).expect("valid cache hit").is_noop());
    let cjk = sytui_engine::CJK_WIDE_UNICODE_PROFILE;
    lay_out(&mut engine, 8, 1);
    let _frame = engine
        .commit_frame_with_options(FramePipelineOptions::new(8).with_profile(cjk))
        .expect("canonical CJK frame");
    lay_out(&mut engine, 8, 1);
    let repeated = engine
        .commit_frame_with_options(FramePipelineOptions::new(8).with_profile(cjk))
        .expect("repeated canonical CJK frame");
    assert!(repeated.is_noop());
    let stats = engine.render_cache_stats();
    assert_eq!(stats.misses, 2);
    assert_eq!(stats.hits, 2);
}

#[test]
fn renderer_selection_does_not_mutate_the_cached_composite() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    let selectable = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            property(handle(3), "selectable", PropertyValue::Bool(true)),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("selectable batch");
    engine.apply_batch(&selectable).expect("selectable applies");
    let selection = ScreenSelection::new(ScreenPoint::new(0, 1), ScreenPoint::new(0, 1));

    lay_out(&mut engine, 8, 1);
    let selected = engine
        .commit_frame_with_options(FramePipelineOptions::new(8).with_selection(Some(selection)))
        .expect("selected frame");
    assert!(selected.screen().cell(0, 1).expect("selected cell").selected());

    lay_out(&mut engine, 8, 1);
    let unselected = engine.commit_frame(8).expect("unselected frame");
    assert!(!unselected.screen().cell(0, 1).expect("unselected cell").selected());
    assert!(!unselected.is_noop());
    lay_out(&mut engine, 8, 1);
    assert!(engine.commit_frame(8).expect("cached frame").is_noop());
}

#[test]
fn control_free_commits_keep_rebuilding_complete_diffs() {
    for ansi in [
        AnsiEncodeOptions { plain_output: true, ..AnsiEncodeOptions::default() },
        AnsiEncodeOptions {
            capabilities: AnsiCapabilities::monochrome(),
            ..AnsiEncodeOptions::default()
        },
    ] {
        let mut engine = Engine::new();
        engine.apply_batch(&first_frame("ready")).expect("batch");
        let options = FramePipelineOptions { ansi, ..FramePipelineOptions::new(8) };
        lay_out(&mut engine, 8, 1);
        let first =
            engine.commit_frame_with_options(options.clone()).expect("first control-free frame");
        lay_out(&mut engine, 8, 1);
        let second =
            engine.commit_frame_with_options(options).expect("repeated control-free frame");

        assert!(!second.is_noop());
        assert_eq!(second.diff(), first.diff());
    }
}

#[test]
fn resetting_the_frame_baseline_forces_a_complete_repaint() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    lay_out(&mut engine, 8, 1);
    engine.commit_frame(8).expect("first frame");

    engine.reset_frame_baseline();
    lay_out(&mut engine, 8, 1);
    let repaint = engine.commit_frame(8).expect("complete repaint");

    assert!(!repaint.is_noop());
    assert!(repaint.ansi().as_str().starts_with("\x1b[?2026h\x1b[2J\x1b[H"));
}

#[test]
fn complete_repaint_clears_an_empty_screen() {
    let mut engine = Engine::new();
    lay_out(&mut engine, 8, 1);
    engine.commit_frame(8).expect("initial empty frame");
    engine.reset_frame_baseline();
    let mut options = FramePipelineOptions::new(8);
    options.ansi.full_frame = true;

    lay_out(&mut engine, 8, 1);
    let repaint = engine.commit_frame_with_options(options).expect("empty repaint");

    assert!(repaint.is_noop());
    assert!(repaint.ansi().as_str().starts_with("\x1b[?2026h\x1b[2J\x1b[H"));
}

#[test]
fn a_blank_frame_after_a_baseline_reset_clears_what_the_terminal_kept() {
    let mut engine = Engine::new();
    lay_out(&mut engine, 8, 1);
    engine.commit_frame(8).expect("initial empty frame");
    engine.reset_frame_baseline();

    lay_out(&mut engine, 6, 1);
    let resized = engine.commit_frame(6).expect("frame after the reset");
    assert!(resized.ansi().as_str().contains("\x1b[2J\x1b[H"));

    lay_out(&mut engine, 6, 1);
    let unchanged = engine.commit_frame(6).expect("unchanged frame");
    assert_eq!(unchanged.ansi().bytes(), []);
}

#[test]
fn full_frame_option_still_clears_an_unchanged_cached_screen() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    lay_out(&mut engine, 8, 1);
    engine.commit_frame(8).expect("initial frame");
    let options = FramePipelineOptions {
        ansi: AnsiEncodeOptions { full_frame: true, ..AnsiEncodeOptions::default() },
        ..FramePipelineOptions::new(8)
    };

    lay_out(&mut engine, 8, 1);
    let repaint = engine.commit_frame_with_options(options).expect("full frame");

    assert!(!repaint.is_noop());
    assert_eq!(repaint.screen().text_at(0, 0), Some("r"));
    assert!(repaint.ansi().as_str().starts_with("\x1b[?2026h\x1b[2J\x1b[H"));
    assert!(without_csi_sequences(repaint.ansi().as_str()).contains("ready"));
}

#[test]
fn accepted_update_is_ordered_after_the_previous_committed_screen() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    lay_out(&mut engine, 8, 1);
    let first = engine.commit_frame(8).expect("first frame");
    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("updated") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    lay_out(&mut engine, 8, 1);
    let second = engine.commit_frame(8).expect("second frame");

    assert!(second.revision() > first.revision());
    assert!(!second.is_noop());
    assert!(second.diff().operation_count() < second.screen().cell_count());
}

#[test]
fn failed_output_build_does_not_replace_the_last_committed_screen() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    lay_out(&mut engine, 8, 1);
    let first = engine.commit_frame(8).expect("first frame");
    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("changed") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    let options = FramePipelineOptions::new(8)
        .with_ansi(AnsiEncodeOptions { maximum_bytes: 1, ..AnsiEncodeOptions::default() });
    lay_out(&mut engine, 8, 1);
    engine.commit_frame_with_options(options).unwrap_err();

    lay_out(&mut engine, 8, 1);
    let recovered = engine.commit_frame(8).expect("rebuild");
    assert!(!recovered.is_noop());
    assert_eq!(first.screen().text_at(0, 0), Some("r"));
    assert_eq!(recovered.screen().text_at(0, 0), Some("c"));
}

#[test]
fn root_text_and_named_emphasis_are_rendered_by_the_native_pipeline() {
    let root = handle(1);
    let emphasis = text("bold");
    let mut engine = Engine::new();
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetText { handle: root, text: text("styled") },
            Mutation::SetStyle {
                handle: root,
                name: text("emphasis"),
                value: PropertyValue::Text(emphasis),
            },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    engine.apply_batch(&batch).expect("batch applies");

    let options = FramePipelineOptions::new(12).with_ansi(AnsiEncodeOptions {
        capabilities: AnsiCapabilities::monochrome(),
        ..AnsiEncodeOptions::default()
    });
    lay_out(&mut engine, 12, 1);
    let frame = engine.commit_frame_with_options(options).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("s"));
    assert!(frame.ansi().as_str().contains("\x1b[0;1m"));
    assert!(frame.ansi().as_str().contains('s'));
}

#[test]
fn native_pipeline_paints_retained_text_at_solved_flex_geometry() {
    let root = handle(1);
    let first_view = handle(2);
    let second_view = handle(3);
    let first_text = handle(4);
    let second_text = handle(5);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: first_view, parent: root },
            Mutation::CreateView { handle: second_view, parent: root },
            Mutation::CreateText { handle: first_text, parent: first_view, text: text("A") },
            Mutation::CreateText { handle: second_text, parent: second_view, text: text("B") },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(12)),
            style(root, "height", PropertyValue::Integer(2)),
            style(root, "gap", PropertyValue::Integer(1)),
            style(first_view, "width", PropertyValue::Integer(4)),
            style(first_view, "height", PropertyValue::Integer(1)),
            style(second_view, "width", PropertyValue::Integer(4)),
            style(second_view, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");

    let layout = engine.layout(LayoutViewport { columns: 12, rows: 2 }).expect("layout solves");
    let second = layout
        .placements
        .all()
        .iter()
        .find(|placement| placement.id == second_text.node().get())
        .copied()
        .expect("second text placement");
    assert_eq!(second.rect.x, 5);
    assert_eq!(second.rect.y, 0);

    let frame = engine.commit_frame(12).expect("frame");
    assert_eq!(frame.screen().columns(), 12);
    assert_eq!(frame.screen().rows(), 2);
    assert_eq!(frame.screen().text_at(0, 0), Some("A"));
    assert_eq!(frame.screen().text_at(0, 5), Some("B"));
    assert_eq!(frame.screen().text_at(1, 0), None);
}

#[test]
fn layout_viewport_resize_invalidates_the_composed_frame_cache() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch applies");

    engine.layout(LayoutViewport { columns: 8, rows: 2 }).expect("initial layout");
    let first = engine.commit_frame(8).expect("first frame");
    assert_eq!(first.screen().rows(), 2);

    engine.layout(LayoutViewport { columns: 8, rows: 3 }).expect("resized layout");
    let resized = engine.commit_frame(8).expect("resized frame");
    assert_eq!(resized.screen().rows(), 3);
    assert!(matches!(
        resized.diff().operations().first(),
        Some(DiffOperation::Resize { columns: 8, rows: 3 })
    ));
}

#[test]
fn native_pipeline_paints_root_text_after_layout() {
    let root = handle(1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetText { handle: root, text: text("==") },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("layout");
    let placement = layout.placements.all().iter().find(|placement| placement.id == 1).copied();
    assert_eq!(placement.map(|placement| placement.rect.width), Some(2));
    assert_eq!(placement.map(|placement| placement.visible), Some(true));
    let frame = engine.commit_frame(20).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("="));
    assert_eq!(frame.screen().text_at(0, 1), Some("="));
    assert_eq!(frame.ansi().as_str().matches('=').count(), 2);
}

#[test]
fn native_pipeline_updates_nested_text_after_layout() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("before")).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("layout");
    let text_placement =
        layout.placements.all().iter().find(|placement| placement.id == 3).copied();
    assert_eq!(text_placement.map(|placement| placement.rect.width), Some(20));
    let first = engine.commit_frame(20).expect("first frame");
    assert_eq!(first.screen().text_at(0, 0), Some("b"));

    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: handle(3), text: text("after") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("updated layout");
    let second = engine.commit_frame(20).expect("second frame");
    assert_eq!(second.screen().text_at(0, 0), Some("a"));
    assert_eq!(second.screen().text_at(0, 4), Some("r"));
}

#[test]
fn native_pipeline_materializes_view_text_in_its_solved_content_rect() {
    let root = handle(1);
    let view = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: view, parent: root },
            property(view, "text", PropertyValue::Text(text("ready"))),
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(3)),
            style(view, "width", PropertyValue::Integer(8)),
            style(view, "height", PropertyValue::Integer(3)),
            style(view, "padding", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");

    let layout = engine.layout(LayoutViewport { columns: 8, rows: 3 }).expect("layout");
    let placement = layout
        .placements
        .all()
        .iter()
        .find(|placement| placement.id == view.node().get())
        .copied()
        .expect("view placement");
    assert_eq!(
        placement.content_rect,
        sytui_engine::LayoutRect { x: 1, y: 1, width: 6, height: 1 }
    );

    let frame = engine.commit_frame(8).expect("frame");
    assert_eq!(frame.screen().text_at(1, 1), Some("r"));
    assert_eq!(frame.screen().text_at(1, 0), None);
    let glyph_id = frame
        .screen()
        .cell(1, 1)
        .and_then(sytui_engine::ScreenCell::glyph_id)
        .expect("view text glyph");
    assert_eq!(
        frame.screen().glyph(glyph_id).map(sytui_engine::ScreenGlyph::source_owner),
        Some(Some(view.node().get()))
    );
}

#[test]
fn selected_cells_take_the_selection_pair_and_reverse_only_without_color() {
    for (depth, expected) in [
        (AnsiColorDepth::TrueColor, "38;2;255;255;255m\u{1b}[48;2;59;79;156"),
        (AnsiColorDepth::Ansi256, "38;5;231;48;5;61"),
        (AnsiColorDepth::Monochrome, "\u{1b}[0;7m"),
    ] {
        let mut engine = Engine::new();
        engine.apply_batch(&first_frame("ready")).expect("batch");
        let selectable = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                property(handle(3), "selectable", PropertyValue::Bool(true)),
                Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
            ],
        )
        .expect("selectable batch");
        engine.apply_batch(&selectable).expect("selectable applies");
        let selection = ScreenSelection::new(ScreenPoint::new(0, 0), ScreenPoint::new(0, 3));
        let mut options = FramePipelineOptions::new(8).with_selection(Some(selection));
        options.ansi.capabilities.color_depth = depth;

        lay_out(&mut engine, 8, 1);
        let frame = engine.commit_frame_with_options(options).expect("frame");
        let ansi = String::from_utf8_lossy(frame.ansi().bytes()).into_owned();
        assert!(ansi.contains(expected), "{depth:?}: {ansi:?}");
        let inverse = ansi.contains("\u{1b}[0;7m") || ansi.contains(";7;");
        assert_eq!(inverse, depth == AnsiColorDepth::Monochrome, "{depth:?}: {ansi:?}");
    }
}
