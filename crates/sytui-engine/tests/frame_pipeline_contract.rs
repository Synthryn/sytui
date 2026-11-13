#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_engine::{
    AnsiCapabilities, AnsiEncodeOptions, CellRole, CommittedFrame, CompositeFrame, DiffOperation,
    Engine, EngineErrorKind, FramePipelineError, FramePipelineOptions, GraphicsBudget,
    GraphicsBudgetLimit, LayoutErrorKind, LayoutOverlay, LayoutRect, LayoutViewport,
    MAX_GRAPHICS_HEIGHT, MAX_GRAPHICS_PIXELS, MAX_GRAPHICS_PLACEMENTS, MAX_GRAPHICS_RESOURCES,
    MAX_GRAPHICS_SURFACES, MAX_GRAPHICS_WIDTH, PaintNode, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness, RasterPromotionProfile,
    ScreenBuffer, ScreenPoint, ScreenSelection, StyleCacheContext, StyleCacheNodeIdentity,
    StyleLocalVariantContext, TextRunError, UnicodeProfile, default_unicode_profile,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

const fn composite_screen(frame: &CompositeFrame) -> &ScreenBuffer {
    frame.screen()
}

const fn committed_screen(frame: &CommittedFrame) -> &ScreenBuffer {
    frame.screen()
}

fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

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

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn style(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle, name: text(name), value }
}

fn property(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle, name: text(name), value }
}

/// Lay the retained tree out for a viewport; every committed frame needs a current layout.
fn lay_out(engine: &mut Engine, columns: u16, rows: u32) {
    engine.layout(LayoutViewport { columns: u32::from(columns), rows }).expect("layout");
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
fn public_screen_accessors_remain_const_callable() {
    let mut engine = Engine::new();
    engine.apply_batch(&first_frame("ready")).expect("batch");
    lay_out(&mut engine, 8, 1);
    let frame = engine.commit_frame(8).expect("frame");

    assert_eq!(composite_screen(frame.composite()).text_at(0, 0), Some("r"));
    assert_eq!(committed_screen(&frame).text_at(0, 4), Some("y"));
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
    assert!(frame.ansi().as_str().starts_with("\x1b[2J\x1b[H"));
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
    assert!(frame.warnings().is_empty());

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
    assert!(second.ansi().bytes().is_empty());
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
    assert!(repaint.ansi().as_str().starts_with("\x1b[2J\x1b[H"));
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
    assert!(repaint.ansi().as_str().starts_with("\x1b[2J\x1b[H"));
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
    assert!(repaint.ansi().as_str().starts_with("\x1b[2J\x1b[H"));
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
    let options = FramePipelineOptions {
        columns: 8,
        profile: sytui_engine::default_unicode_profile(),
        ansi: AnsiEncodeOptions { maximum_bytes: 1, ..AnsiEncodeOptions::default() },
        selection: None,
    };
    lay_out(&mut engine, 8, 1);
    assert!(engine.commit_frame_with_options(options).is_err());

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

    let options = FramePipelineOptions {
        columns: 12,
        profile: sytui_engine::default_unicode_profile(),
        ansi: AnsiEncodeOptions {
            capabilities: sytui_engine::AnsiCapabilities::monochrome(),
            ..AnsiEncodeOptions::default()
        },
        selection: None,
    };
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
    let placement = layout.placements.iter().find(|placement| placement.id == 1).copied();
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
    let text_placement = layout.placements.iter().find(|placement| placement.id == 3).copied();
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
fn native_pipeline_fills_styled_container_padding_without_losing_text_color() {
    let root = handle(1);
    let card = handle(2);
    let text_node = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            Mutation::CreateText { handle: text_node, parent: card, text: text("card") },
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(4)),
            style(card, "width", PropertyValue::Integer(8)),
            style(card, "height", PropertyValue::Integer(4)),
            style(card, "padding", PropertyValue::Integer(1)),
            style(card, "background", PropertyValue::Text(text("truecolor:eeeeee"))),
            style(text_node, "foreground", PropertyValue::Text(text("ansi256:7"))),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 8, rows: 4 }).expect("layout");

    let frame = engine.commit_frame(8).expect("frame");
    let background_mask = 0x1ff_ffff_u64 << 33;
    let background = ((1_u64 << 24) | 0x00ee_eeee) << 33;
    let wrong_background = ((1_u64 << 24) | 0x00ff_ffff) << 33;
    let foreground = 24_u64 << 8;
    for (index, cell) in frame.screen().cells().iter().enumerate() {
        assert_eq!(cell.style().id() & background_mask, background, "cell {index}");
    }
    let text_cell = frame.screen().cell(1, 1).expect("card text cell");
    assert_eq!(text_cell.style().id() & foreground, foreground);
    let top_padding = frame.screen().cell(0, 0).expect("top padding");
    assert_eq!(top_padding.role(), CellRole::Empty);
    assert_ne!(top_padding.style().id() & background_mask, wrong_background);
    assert_eq!(frame.screen().cell(3, 7).expect("bottom padding").role(), CellRole::Empty);
}

#[test]
fn cell_opacity_composites_against_the_authored_root_backdrop() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "background", PropertyValue::Text(text("truecolor:2472c8"))),
            style(child, "width", PropertyValue::Integer(2)),
            style(child, "height", PropertyValue::Integer(1)),
            style(child, "background", PropertyValue::Text(text("truecolor:cd3131"))),
            style(child, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let frame = engine.commit_frame(4).expect("opacity over a known backdrop is composited");
    let ansi = String::from_utf8_lossy(frame.ansi().bytes()).into_owned();
    // 0x2472c8 = (36, 114, 200) behind 0xcd3131 = (205, 49, 49) at 128/255:
    // channel = (over * 128 + under * 127 + 127) / 255 = (121, 81, 124).
    assert!(ansi.contains("48;2;121;81;124m"), "{ansi:?}");
    assert!(ansi.contains("48;2;36;114;200m"), "uncovered root cells keep the backdrop: {ansi:?}");
    assert!(!ansi.contains("48;2;205;49;49m"), "the translucent fill is never shown opaque");
}

#[test]
fn unrelated_raster_resource_does_not_cover_an_opacity_text_group() {
    let root = handle(1);
    let text_node = handle(2);
    let graphic = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("cell") },
            Mutation::CreateView { handle: graphic, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(2)),
            style(text_node, "width", PropertyValue::Integer(4)),
            style(text_node, "height", PropertyValue::Integer(2)),
            style(graphic, "width", PropertyValue::Integer(4)),
            style(graphic, "height", PropertyValue::Integer(2)),
            style(graphic, "background", PropertyValue::Text(text("blue"))),
            style(graphic, "radius", PropertyValue::Integer(1)),
            style(graphic, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: text_node },
            Mutation::Append { parent: root, child: graphic },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("unrelated raster batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("unrelated raster batch applies");
    let make_geometry = |engine: &mut Engine| {
        let layout = engine.layout(LayoutViewport { columns: 8, rows: 2 }).expect("layout");
        let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
        let witness = PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            PixelGeometryEvidence::observed(
                PixelDimensions::try_new(8, 16).expect("cell"),
                generation.clone(),
            ),
            PixelGeometryEvidence::observed(
                PixelDimensions::try_new(64, 32).expect("window"),
                generation.clone(),
            ),
        )
        .expect("geometry witness");
        PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("pixel geometry")
            .expect("observed geometry")
    };
    let baseline_geometry = make_geometry(&mut engine);
    let baseline = engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(8),
            baseline_geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("unrelated shape rasterizes");
    assert!(!baseline.graphics().resources().is_empty());

    let opacity = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            style(text_node, "opacity", PropertyValue::Integer(128)),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("opacity update");
    engine.apply_batch(&opacity).expect("opacity update applies");
    let opacity_geometry = make_geometry(&mut engine);
    let frame = engine
        .commit_frame_with_pixel_geometry_profile(
            FramePipelineOptions::new(8),
            opacity_geometry,
            RasterPromotionProfile::conservative(),
        )
        .expect("an uncovered cell text opacity group commits unfaded");
    // The unrelated raster surface does not cover the text group, so the
    // cells draw it as authored and report that they could not fade it.
    assert_eq!(frame.screen().text_at(0, 0), Some("c"));
    let [warning] = frame.warnings() else { panic!("{:?}", frame.warnings()) };
    assert_eq!(warning.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
}

#[test]
fn native_pipeline_intersects_text_with_an_ancestor_clip() {
    let root = handle(1);
    let child = handle(2);
    let text_node = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            Mutation::CreateText { handle: text_node, parent: child, text: text("abcdefgh") },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(text("clip"))),
            style(child, "width", PropertyValue::Integer(8)),
            style(child, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let text_placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == text_node.node().get())
        .copied()
        .expect("text placement");
    assert_eq!(
        text_placement.clipped_rect,
        Some(sytui_engine::LayoutRect { x: 0, y: 0, width: 4, height: 1 })
    );

    let frame = engine.commit_frame(4).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("a"));
    assert_eq!(frame.screen().text_at(0, 3), Some("d"));
    assert_eq!(frame.screen().text_at(0, 4), None);
}

#[test]
fn native_pipeline_applies_app_scroll_to_text_and_clears_the_previous_position() {
    let root = handle(1);
    let text_node = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("abcdef") },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(text("scroll"))),
            style(text_node, "width", PropertyValue::Integer(6)),
            property(root, "offsetColumn", PropertyValue::Integer(2)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");

    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("scroll layout");
    let text_placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == text_node.node().get())
        .copied()
        .expect("scrolled text placement");
    assert_eq!(text_placement.rect.x, -2);
    assert_eq!(text_placement.clipped_rect, Some(LayoutRect { x: 0, y: 0, width: 4, height: 1 }));

    let scrolled = engine.commit_frame(4).expect("scrolled frame");
    assert_eq!(scrolled.screen().text_at(0, 0), Some("c"));
    assert_eq!(scrolled.screen().text_at(0, 3), Some("f"));

    let reset = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            property(root, "offsetColumn", PropertyValue::Integer(0)),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("reset batch");
    engine.apply_batch(&reset).expect("reset applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("reset layout");
    let reset_frame = engine.commit_frame(4).expect("reset frame");
    assert_eq!(reset_frame.screen().text_at(0, 0), Some("a"));
    assert_eq!(reset_frame.screen().text_at(0, 3), Some("d"));
}

#[test]
fn native_pipeline_composes_nested_scroll_offsets_once() {
    let root = handle(1);
    let inner = handle(2);
    let text_node = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: inner, parent: root },
            Mutation::CreateText { handle: text_node, parent: inner, text: text("abcdefgh") },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "overflow", PropertyValue::Text(text("scroll"))),
            style(inner, "direction", PropertyValue::Text(text("row"))),
            style(inner, "width", PropertyValue::Integer(6)),
            style(inner, "height", PropertyValue::Integer(1)),
            style(inner, "overflow", PropertyValue::Text(text("scroll"))),
            style(text_node, "width", PropertyValue::Integer(8)),
            property(root, "offsetColumn", PropertyValue::Integer(2)),
            property(inner, "offsetColumn", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("nested layout");

    assert_eq!(
        layout
            .placements
            .iter()
            .find(|placement| placement.id == inner.node().get())
            .map(|placement| placement.rect.x),
        Some(-2),
    );
    assert_eq!(
        layout
            .placements
            .iter()
            .find(|placement| placement.id == text_node.node().get())
            .map(|placement| placement.rect.x),
        Some(-3),
    );

    let frame = engine.commit_frame(4).expect("nested frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("d"));
    assert_eq!(frame.screen().text_at(0, 3), Some("g"));
}

#[test]
fn native_pipeline_clips_scrolled_nested_backgrounds_to_the_viewport() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(root, "overflow", PropertyValue::Text(text("scroll"))),
            style(root, "background", PropertyValue::Text(text("blue"))),
            style(child, "width", PropertyValue::Integer(6)),
            style(child, "height", PropertyValue::Integer(1)),
            style(child, "background", PropertyValue::Text(text("red"))),
            property(root, "offsetColumn", PropertyValue::Integer(2)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 2 }).expect("layout");

    let frame = engine.commit_frame(4).expect("frame");
    let blue = 5_u64 << 33;
    let red = 2_u64 << 33;
    for column in 0..4 {
        assert_eq!(frame.screen().cell(0, column).expect("child").style().id() & red, red);
        assert_eq!(frame.screen().cell(1, column).expect("root").style().id() & blue, blue);
    }
}

#[test]
fn native_pipeline_does_not_materialize_invisible_layout_placements() {
    let root = handle(1);
    let view = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: view, parent: root },
            property(view, "text", PropertyValue::Text(text("hidden"))),
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(view, "width", PropertyValue::Integer(0)),
            style(view, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let placement = layout
        .placements
        .iter()
        .find(|placement| placement.id == view.node().get())
        .copied()
        .expect("invisible view placement");
    assert!(!placement.visible);

    let frame = engine.commit_frame(4).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), None);
}

#[test]
fn native_pipeline_paints_explicit_overlay_source_with_solved_clip_and_order() {
    let root = handle(1);
    let owner = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: owner, parent: root },
            property(owner, "text", PropertyValue::Text(text("OVER"))),
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(4)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");

    let layout = engine
        .layout_with_overlays(
            LayoutViewport { columns: 8, rows: 1 },
            vec![
                LayoutOverlay::rectangle(
                    90,
                    owner.node().get(),
                    sytui_engine::LayoutRect { x: 2, y: 0, width: 4, height: 1 },
                    1,
                    false,
                ),
                LayoutOverlay::rectangle(
                    91,
                    owner.node().get(),
                    sytui_engine::LayoutRect { x: 3, y: 0, width: 4, height: 1 },
                    2,
                    true,
                ),
            ],
        )
        .expect("overlay layout");
    let first = layout
        .placements
        .iter()
        .find(|placement| placement.id == 90)
        .copied()
        .expect("first overlay placement");
    let second = layout
        .placements
        .iter()
        .find(|placement| placement.id == 91)
        .copied()
        .expect("second overlay placement");
    assert_eq!(first.paint_source_id(), Some(owner.node().get()));
    assert_eq!(first.clipped_rect, Some(LayoutRect { x: 2, y: 0, width: 4, height: 1 }));
    assert_eq!(second.clipped_rect, Some(LayoutRect { x: 3, y: 0, width: 1, height: 1 }));
    assert!(second.source_order > first.source_order);
    assert_eq!(second.z_index, 2);

    let frame = engine.commit_frame(8).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("O"));
    assert_eq!(frame.screen().text_at(0, 1), Some("V"));
    assert_eq!(frame.screen().text_at(0, 2), Some("O"));
    assert_eq!(frame.screen().text_at(0, 3), Some("O"));
    assert_eq!(frame.screen().text_at(0, 4), Some("E"));
    assert_eq!(frame.screen().text_at(0, 5), Some("R"));
    assert_eq!(frame.screen().text_at(0, 6), None);
}

#[test]
fn layout_with_overlays_rejects_nonretained_owner_before_cache_mutation() {
    let root = handle(1);
    let owner = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: owner, parent: root },
            style(root, "width", PropertyValue::Integer(8)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(8)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    engine.layout(LayoutViewport { columns: 8, rows: 1 }).expect("initial layout");
    let before = engine.layout_work_stats();

    for owner_id in [99, u64::MAX] {
        let error = engine
            .layout_with_overlays(
                LayoutViewport { columns: 8, rows: 1 },
                vec![LayoutOverlay::rectangle(
                    90,
                    owner_id,
                    sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                    0,
                    true,
                )],
            )
            .expect_err("an overlay owner must be a current retained node");
        assert_eq!(error.kind(), LayoutErrorKind::InvalidInput);
        assert_eq!(engine.layout_work_stats(), before);
    }

    let frame = engine.commit_frame(8).expect("cached layout remains usable");
    assert_eq!(frame.screen().columns(), 8);
}

#[test]
fn repeated_overlay_sources_are_cached_and_row_bounded() {
    let root = handle(1);
    let owner = handle(2);
    let mut source = "x\n".repeat(usize::try_from(MAX_TEXT_BYTES).expect("text limit") / 2 - 1);
    source.push_str("xx");
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: owner, parent: root, text: text(&source) },
            style(root, "width", PropertyValue::Integer(20)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(1)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..sytui_engine::MAX_LAYOUT_NODES - 1)
        .map(|index| {
            LayoutOverlay::rectangle(
                100 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 20, rows: 1 }, overlays)
        .expect("bounded repeated overlays should solve");
    let frame = engine.commit_frame(20).expect("bounded repeated overlays should paint");
    assert_eq!(frame.screen().text_at(0, 0), Some("x"));
}

#[test]
fn repeated_overlay_max_text_grapheme_does_not_amplify_payload() {
    let root = handle(1);
    let owner = handle(2);
    let mut source = String::with_capacity(usize::try_from(MAX_TEXT_BYTES).expect("text limit"));
    source.push('a');
    source.extend(std::iter::repeat_n(
        '\u{301}',
        (usize::try_from(MAX_TEXT_BYTES).expect("text limit") - 1) / 2,
    ));
    assert_eq!(source.len(), usize::try_from(MAX_TEXT_BYTES).expect("text limit") - 1);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: owner, parent: root, text: text(&source) },
            style(root, "width", PropertyValue::Integer(20)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(1)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..sytui_engine::MAX_LAYOUT_NODES - 1)
        .map(|index| {
            LayoutOverlay::rectangle(
                20_000 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect { x: 0, y: 0, width: 1, height: 1 },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 20, rows: 1 }, overlays)
        .expect("bounded repeated overlays should solve");

    let frame = engine
        .commit_frame_with_options(FramePipelineOptions {
            columns: 20,
            profile: sytui_engine::default_unicode_profile(),
            ansi: AnsiEncodeOptions {
                maximum_bytes: usize::try_from(MAX_TEXT_BYTES)
                    .expect("text limit")
                    .saturating_add(1_024),
                ..AnsiEncodeOptions::default()
            },
            selection: None,
        })
        .expect("bounded repeated overlays should paint");
    assert_eq!(frame.screen().text_at(0, 0).map(str::len), Some(source.len()));
}

#[test]
fn unique_overlay_frames_are_bounded_by_resident_bytes() {
    let root = handle(1);
    let owner = handle(2);
    let mut source = "x\n".repeat(usize::try_from(MAX_TEXT_BYTES).expect("text limit") / 2 - 1);
    source.push_str("xx");
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: owner, parent: root, text: text(&source) },
            style(root, "width", PropertyValue::Integer(1_400)),
            style(root, "height", PropertyValue::Integer(1)),
            style(owner, "width", PropertyValue::Integer(1_400)),
            style(owner, "height", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..1_400_usize)
        .map(|index| {
            LayoutOverlay::rectangle(
                10_000 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect {
                    x: 0,
                    y: 0,
                    width: u32::try_from(index + 1).expect("overlay width"),
                    height: 1,
                },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 1_400, rows: 1 }, overlays)
        .expect("overlay geometry should be admitted before painting");

    let error =
        engine.commit_frame(1_400).expect_err("unique overlay frame residency must be bounded");
    assert!(matches!(error, FramePipelineError::Engine(ref engine_error)
        if engine_error.kind() == EngineErrorKind::InvalidInput
            && engine_error.message().contains("overlay paint resident bytes")));
}

#[test]
fn overlay_surface_cell_budget_is_checked_before_materialization() {
    let root = handle(1);
    let owner = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: owner, parent: root },
            property(owner, "text", PropertyValue::Text(text("paint"))),
            style(root, "width", PropertyValue::Integer(20)),
            style(root, "height", PropertyValue::Integer(20)),
            style(owner, "width", PropertyValue::Integer(20)),
            style(owner, "height", PropertyValue::Integer(20)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let overlays = (0..sytui_engine::MAX_LAYOUT_NODES)
        .map(|index| {
            LayoutOverlay::rectangle(
                1_000 + u64::try_from(index).expect("overlay ID"),
                owner.node().get(),
                sytui_engine::LayoutRect { x: 0, y: 0, width: 20, height: 20 },
                i32::try_from(index).expect("overlay z-index"),
                false,
            )
        })
        .collect();
    engine
        .layout_with_overlays(LayoutViewport { columns: 20, rows: 20 }, overlays)
        .expect("overlay geometry should be admitted before painting");

    let error = engine.commit_frame(20).expect_err("aggregate overlay paint cells must be bounded");
    assert!(matches!(error, FramePipelineError::Engine(ref engine_error)
        if engine_error.kind() == EngineErrorKind::InvalidInput
            && engine_error.message().contains("overlay paint cells")));
}

#[test]
fn native_pipeline_handles_text_root_with_child_text() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::SetText { handle: root, text: text("") },
            Mutation::CreateText { handle: child, parent: root, text: text("before") },
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("layout");
    let placement = layout.placements.iter().find(|placement| placement.id == 2).copied();
    assert_eq!(placement.map(|placement| placement.rect.width), Some(6));
    assert_eq!(placement.map(|placement| placement.visible), Some(true));
    let frame = engine.commit_frame(20).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("b"));

    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetText { handle: child, text: text("after") },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("update");
    engine.apply_batch(&update).expect("update applies");
    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("updated layout");
    let updated = engine.commit_frame(20).expect("updated frame");
    assert_eq!(updated.screen().text_at(0, 0), Some("a"));
    assert_eq!(updated.screen().text_at(0, 4), Some("r"));
}

#[test]
fn focused_empty_input_materializes_a_caret_at_content_origin() {
    let root = handle(1);
    let input = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("") },
            property(input, "value", PropertyValue::Text(text(""))),
            property(input, "inputFocused", PropertyValue::Bool(true)),
            property(input, "inputCursor", PropertyValue::Integer(0)),
            style(input, "width", PropertyValue::Integer(8)),
            style(input, "padding", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("focused empty input batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("focused empty input applies");

    engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("focused layout");
    let frame = engine.commit_frame(20).expect("focused empty input frame");
    let cursor = frame.composite().cursor().expect("focused empty input caret");
    assert_eq!(cursor.row(), 1);
    assert_eq!(cursor.column(), 1);
    assert!(cursor.visible());
}

#[test]
fn blurred_empty_input_has_no_caret_and_nonempty_input_keeps_one_row() {
    let root = handle(1);
    let input = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: input, parent: root, text: text("") },
            property(input, "value", PropertyValue::Text(text(""))),
            property(input, "inputFocused", PropertyValue::Bool(false)),
            style(input, "width", PropertyValue::Integer(8)),
            style(input, "padding", PropertyValue::Integer(1)),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("blurred empty input batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("blurred empty input applies");
    let empty_layout =
        engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("blurred empty input layout");
    let empty_height = empty_layout
        .placements
        .iter()
        .find(|placement| placement.id == input.node().get())
        .expect("blurred empty input placement")
        .rect
        .height;
    let empty_frame = engine.commit_frame(20).expect("blurred empty input frame");
    assert_eq!(empty_frame.composite().cursor(), None);

    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::SetText { handle: input, text: text("a") },
                    Mutation::SetProperty {
                        handle: input,
                        name: text("value"),
                        value: PropertyValue::Text(text("a")),
                    },
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("nonempty input update"),
        )
        .expect("nonempty input applies");
    let nonempty_layout =
        engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("nonempty input layout");
    let nonempty_height = nonempty_layout
        .placements
        .iter()
        .find(|placement| placement.id == input.node().get())
        .expect("nonempty input placement")
        .rect
        .height;
    assert_eq!(empty_height, nonempty_height);
}

#[test]
fn fixed_height_padded_border_clips_text_and_matches_retained_paint() {
    let root = handle(1);
    let card = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            property(card, "text", PropertyValue::Text(text("abcdefghijkl"))),
            style(root, "width", PropertyValue::Integer(6)),
            style(root, "height", PropertyValue::Integer(4)),
            style(card, "width", PropertyValue::Integer(6)),
            style(card, "height", PropertyValue::Integer(4)),
            style(card, "padding", PropertyValue::Integer(1)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "border", PropertyValue::Text(text("white"))),
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 6, rows: 4 }).expect("layout");
    let cells = engine.commit_frame(6).expect("cell frame");
    assert_eq!(cells.screen().text_at(0, 0), None);
    assert_eq!(cells.screen().text_at(1, 1), Some("a"));
    assert_eq!(cells.screen().text_at(2, 1), Some("e"));
    assert_eq!(cells.screen().text_at(2, 4), Some("h"));
    assert_eq!(cells.screen().text_at(3, 1), None);
    assert_eq!(cells.screen().cell(3, 1).expect("bottom padding").role(), CellRole::Empty);
    assert_eq!(
        cells.screen().cell(3, 1).expect("bottom padding").style().id() & (5 << 33),
        5 << 33
    );
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(48, 64).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry");

    let canonical = default_unicode_profile();
    let altered = UnicodeProfile { tab_size: canonical.tab_size + 1, ..canonical };
    let result = engine.commit_frame_with_pixel_geometry(
        FramePipelineOptions::new(6).with_profile(altered),
        geometry.clone(),
    );
    assert!(matches!(result, Err(FramePipelineError::Text(TextRunError::InvalidProfile))));
    assert_eq!(engine.render_cache_stats().hits, 0);

    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(6), geometry)
        .expect("frame");
    let nodes = frame.graphics().paint().expect("paint").iter().collect::<Vec<_>>();

    assert!(matches!(nodes.first(), Some(PaintNode::Rect(rect))
        if rect.bounds == sytui_engine::PaintRect::new(0, 0, 48, 64)));
    assert!(matches!(nodes.get(1), Some(PaintNode::Rect(edge))
        if edge.bounds == sytui_engine::PaintRect::new(0, 0, 48, 1)));
    assert!(matches!(nodes.last(), Some(PaintNode::NativeTextAnchor(text))
        if text.bounds == sytui_engine::PaintRect::new(8, 16, 32, 32)));
}

#[test]
fn retained_commit_derives_graphics_from_the_current_layout() {
    let root = handle(1);
    let text_node = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("paint") },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "background", PropertyValue::Text(text("blue"))),
            style(
                root,
                "shadow",
                typed_shadow(0, 0, 1, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            style(root, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 16).expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("observed geometry");

    let first = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry.clone())
        .expect("graphics frame");
    assert_eq!(first.graphics().revision(), first.revision());
    assert!(first.graphics().paint().is_some());
    assert!(!first.graphics().resources().is_empty());
    assert!(first.graphics().paint().is_some_and(|paint| {
        paint.native_text_sources().any(|(_, source)| source.copy() == "paint")
    }));
    assert!(!first.graphics().damage().is_empty());

    let second = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
        .expect("unchanged graphics frame");
    assert_eq!(second.graphics().revision(), second.revision());
    assert!(second.graphics().damage().is_empty());

    let update = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            style(root, "background", PropertyValue::Text(text("red"))),
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("style update");
    engine.apply_batch(&update).expect("style update applies");
    let updated_layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 16).expect("window");
    let witness = PixelGeometryWitness::try_new(
        updated_layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let updated_geometry =
        PixelGeometry::from_observed(&updated_layout, Some(&witness), &generation)
            .expect("projection")
            .expect("geometry");
    let updated = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), updated_geometry)
        .expect("updated graphics frame");
    assert!(!updated.graphics().damage().is_empty());
}

#[test]
fn retained_rich_paint_without_text_reaches_bounded_raster_and_stable_cells() {
    let root = handle(1);
    let panel = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: panel, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(panel, "width", PropertyValue::Integer(4)),
            style(panel, "height", PropertyValue::Integer(2)),
            style(panel, "background", PropertyValue::Text(text("blue"))),
            style(panel, "radius", PropertyValue::Integer(4)),
            style(
                panel,
                "gradient",
                typed_gradient(&[
                    (
                        0,
                        sytui_protocol::StylePaintColor::Rgba {
                            red: 255,
                            green: 0,
                            blue: 0,
                            alpha: 128,
                        },
                    ),
                    (
                        10000,
                        sytui_protocol::StylePaintColor::Rgba {
                            red: 0,
                            green: 0,
                            blue: 255,
                            alpha: 128,
                        },
                    ),
                ]),
            ),
            style(
                panel,
                "shadow",
                typed_shadow(1, 1, 1, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            style(panel, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: panel },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("rich paint batch");

    let mut graphics_engine = Engine::new();
    graphics_engine.apply_batch(&batch).expect("rich paint batch applies");
    let layout =
        graphics_engine.layout(LayoutViewport { columns: 4, rows: 2 }).expect("rich paint layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(32, 32).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    let frame = graphics_engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
        .expect("rich graphics frame");
    let paint = frame.graphics().paint().expect("retained paint");
    assert!(paint.iter().any(|node| matches!(node, PaintNode::ClipChain(_))));
    assert!(paint.iter().any(|node| matches!(node, PaintNode::Gradient(_))));
    assert!(paint.iter().any(|node| matches!(node, PaintNode::Shadow(_))));
    assert!(paint.iter().any(|node| matches!(node, PaintNode::OpacityGroup(_))));
    assert_eq!(frame.graphics().resources().len(), 1);
    let resource = frame.graphics().resources().first().expect("rich resource");
    // The 34-pixel shadow extent is padded to whole 8x16 cells so Kitty shows
    // the surface without scaling it.
    assert_eq!((resource.width(), resource.height()), (40, 48));
    let sample = |x: usize, y: usize| {
        let index = (y * usize::try_from(resource.width()).expect("width") + x) * 4;
        &resource.rgba()[index..index + 4]
    };
    assert_eq!(sample(0, 0), [0, 0, 0, 0]);
    // The antialiased rounded corner keeps partial, red-leaning coverage.
    let corner = sample(1, 1);
    assert!(corner[3] > 0 && corner[3] < 128 && corner[0] > corner[2], "{corner:?}");
    assert_eq!(sample(16, 16), [60, 0, 68, 128]);
    // The (1, 1) shadow shows past the rounded corner it is not clipped by.
    let shadow_corner = sample(31, 31);
    assert!(shadow_corner[..3] == [0, 0, 0] && shadow_corner[3] > 0, "{shadow_corner:?}");
    assert!(
        frame
            .graphics()
            .resources()
            .iter()
            .flat_map(|resource| resource.rgba().chunks_exact(4))
            .any(|pixel| pixel[3] != 0)
    );
    assert!(!frame.graphics().damage().is_empty());

    let mut cell_engine = Engine::new();
    cell_engine.apply_batch(&batch).expect("cell batch applies");
    lay_out(&mut cell_engine, 4, 1);
    let cell_frame = cell_engine.commit_frame(4).expect("cell output shows the group unfaded");
    assert_eq!(cell_frame.warnings().len(), 1, "{:?}", cell_frame.warnings());
    assert!(frame.warnings().is_empty(), "the raster layer composites its own group");
}

#[test]
fn retained_rich_raster_budget_rejects_combined_thin_groups_before_allocation() {
    let root = handle(1);
    let left = handle(2);
    let right = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: left, parent: root },
            Mutation::CreateView { handle: right, parent: root },
            style(root, "direction", PropertyValue::Text(text("row"))),
            style(root, "width", PropertyValue::Integer(16)),
            style(root, "height", PropertyValue::Integer(1)),
            style(left, "width", PropertyValue::Integer(8)),
            style(left, "height", PropertyValue::Integer(1)),
            style(left, "background", PropertyValue::Text(text("red"))),
            style(left, "radius", PropertyValue::Integer(4)),
            style(
                left,
                "shadow",
                typed_shadow(0, 0, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            style(right, "width", PropertyValue::Integer(8)),
            style(right, "height", PropertyValue::Integer(1)),
            style(right, "background", PropertyValue::Text(text("blue"))),
            style(right, "radius", PropertyValue::Integer(4)),
            style(
                right,
                "shadow",
                typed_shadow(0, 0, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            Mutation::Append { parent: root, child: left },
            Mutation::Append { parent: root, child: right },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("thin rich paint batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("thin rich paint batch applies");
    let layout =
        engine.layout(LayoutViewport { columns: 16, rows: 1 }).expect("thin rich paint layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(1, 4).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(16, 4).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    let budget =
        // Each node rasterizes its shadow and its rounded body as separate
        // resources padded to whole 1x4 cells (16x12, 768 bytes each). One fits the
        // 1,000-byte decoded budget; together they must be rejected before allocation.
        GraphicsBudget::with_bounds(1_000, 4_096, 16, 12, 192, 4, 4, 4, 1).expect("thin group budget");
    let frame = engine
        .commit_frame_with_pixel_geometry_profile_and_budget(
            FramePipelineOptions::new(16),
            geometry,
            RasterPromotionProfile::conservative(),
            budget,
        )
        .expect("cell-safe budget fallback");
    assert!(frame.graphics().is_cell_only_fallback());
    assert!(frame.graphics().resources().is_empty());
    assert_eq!(frame.graphics().surface_count(), 0);
    assert_eq!(
        frame.graphics().fallback_error().expect("budget diagnostic").budget_limit(),
        Some(GraphicsBudgetLimit::DecodedBytes)
    );
}

#[test]
fn retained_nested_opacity_composites_children_before_outer_group_alpha() {
    let root = handle(1);
    let child = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: child, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "background", PropertyValue::Text(text("red"))),
            style(root, "opacity", PropertyValue::Integer(128)),
            style(child, "width", PropertyValue::Integer(4)),
            style(child, "height", PropertyValue::Integer(4)),
            style(child, "background", PropertyValue::Text(text("blue"))),
            style(child, "radius", PropertyValue::Integer(8)),
            style(child, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("nested opacity batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("nested opacity batch applies");
    let layout =
        engine.layout(LayoutViewport { columns: 4, rows: 4 }).expect("nested opacity layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 8).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(32, 32).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
        .expect("nested opacity frame");
    assert_eq!(frame.graphics().resources().len(), 1);
    let resource = frame.graphics().resources().first().expect("nested opacity resource");
    let index = (16 * usize::try_from(resource.width()).expect("width") + 16) * 4;
    assert_eq!(&resource.rgba()[index..index + 4], [120, 82, 126, 128]);
    assert_eq!(&resource.rgba()[0..4], [205, 50, 50, 128]);
}

#[test]
fn cell_frame_samples_a_gradient_per_cell() {
    let root = handle(1);
    let banner = handle(2);
    let rgba =
        |red, green, blue| sytui_protocol::StylePaintColor::Rgba { red, green, blue, alpha: 255 };
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: banner, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(banner, "width", PropertyValue::Integer(4)),
            style(banner, "height", PropertyValue::Integer(1)),
            // Hosts always send a background; the default one defers to the gradient.
            style(banner, "background", PropertyValue::Text(text("default"))),
            style(
                banner,
                "gradient",
                typed_gradient(&[
                    (0, rgba(67, 56, 202)),
                    (5_000, rgba(124, 58, 237)),
                    (10_000, rgba(14, 165, 233)),
                ]),
            ),
            Mutation::Append { parent: root, child: banner },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("gradient batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("gradient batch applies");
    engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let frame = engine.commit_frame_with_options(FramePipelineOptions::new(4)).expect("cell frame");
    let ansi = String::from_utf8_lossy(frame.ansi().bytes()).into_owned();
    // Each cell takes the gradient color at its center, with the line running
    // from the first cell to the last: t = 1/6, 1/2, 5/6 and (past the end) 1.
    for color in ["86;57;214", "124;58;237", "51;129;234", "14;165;233"] {
        assert!(ansi.contains(&format!("48;2;{color}m")), "{color} in {ansi:?}");
    }
}

#[test]
fn kitty_cell_layer_leaves_rounded_corners_to_graphics() {
    // A rounded surface keeps its color in graphics so ANSI does not square
    // off the corners, but clears underlying glyphs with a default-style blank.
    // The same scene keeps its color when cells are the only output.
    let root = handle(1);
    let card = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "radius", PropertyValue::Integer(8)),
            Mutation::Append { parent: root, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("card batch");
    let mut cells = Engine::new();
    cells.apply_batch(&batch).expect("card batch applies");
    cells.layout(LayoutViewport { columns: 4, rows: 2 }).expect("cell layout");
    let cell_frame =
        cells.commit_frame_with_options(FramePipelineOptions::new(4)).expect("cell frame");
    assert_ne!(cell_frame.screen().cell(0, 0).expect("corner cell").style().id(), 0);

    let frame = commit_kitty_frame(&batch, 4, 2);
    assert_eq!(frame.graphics().resources().len(), 4, "one surface per corner cell");
    assert_eq!(frame.screen().cell(0, 0).expect("corner cell").style().id(), 1 << 63);
    assert_ne!(
        frame.screen().cell(0, 1).expect("edge cell").style().id(),
        1 << 63,
        "cells fill the card between its corners"
    );
}

/// Commit `batch` on an observed 8x16-pixel-cell Kitty geometry.
fn commit_kitty_frame(
    batch: &MutationBatch,
    columns: u16,
    rows: u16,
) -> sytui_engine::CommittedFrame {
    let mut graphics = Engine::new();
    graphics.apply_batch(batch).expect("batch applies");
    let layout = graphics
        .layout(LayoutViewport { columns: u32::from(columns), rows: u32::from(rows) })
        .expect("graphics layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(u32::from(columns) * 8, u32::from(rows) * 16).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    graphics
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(columns), geometry)
        .expect("graphics frame")
}

#[test]
fn shadow_paints_past_a_parent_that_does_not_clip_overflow() {
    // The card fills its row exactly; the row has visible overflow, so the
    // card's offset shadow must extend below both, as in CSS.
    let root = handle(1);
    let row = handle(2);
    let card = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: row, parent: root },
            Mutation::CreateView { handle: card, parent: row },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(row, "width", PropertyValue::Integer(4)),
            style(row, "height", PropertyValue::Integer(1)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(1)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(
                card,
                "shadow",
                typed_shadow(0, 8, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            // Rounded nodes clip their content; the shadow must stay outside
            // that clip. The radius also exceeds half the 16-pixel height and
            // is clamped as in CSS.
            style(card, "radius", PropertyValue::Integer(12)),
            Mutation::Append { parent: root, child: row },
            Mutation::Append { parent: row, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("shadow batch");
    let frame = commit_kitty_frame(&batch, 4, 4);
    let resource = frame.graphics().resources().first().expect("shadow resource");
    let placement = frame.graphics().placements().first().expect("shadow placement");
    let origin = placement.destination();
    let width = usize::try_from(resource.width()).expect("width");
    let alpha = |x: i32, y: i32| {
        let column = usize::try_from(x - origin.x).expect("column inside resource");
        let row = usize::try_from(y - origin.y).expect("row inside resource");
        resource.rgba()[(row * width + column) * 4 + 3]
    };
    // The card covers pixel rows 0..16; its shadow is offset to 8..24 with a
    // 4-pixel blur, so it shows below the card and below the one-row parent.
    assert!(alpha(16, 20) > 100, "shadow below the card is visible");
    // The blur ends at pixel 28; the surface is padded to the cell grid so
    // Kitty displays it unscaled.
    assert_eq!(origin.y + i32::try_from(origin.height).expect("height"), 32, "cell-aligned extent");
    assert_eq!((origin.x % 8, origin.y % 16, origin.width % 8, origin.height % 16), (0, 0, 0, 0));
}

#[test]
fn shadow_stays_inside_an_ancestor_that_clips_overflow() {
    let root = handle(1);
    let row = handle(2);
    let card = handle(3);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: row, parent: root },
            Mutation::CreateView { handle: card, parent: row },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(row, "width", PropertyValue::Integer(4)),
            style(row, "height", PropertyValue::Integer(2)),
            style(row, "overflow", PropertyValue::Text(text("clip"))),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "radius", PropertyValue::Integer(4)),
            style(card, "opacity", PropertyValue::Integer(128)),
            style(
                card,
                "shadow",
                typed_shadow(0, 8, 4, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            Mutation::Append { parent: root, child: row },
            Mutation::Append { parent: row, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("clipped shadow batch");
    let frame = commit_kitty_frame(&batch, 4, 4);
    for placement in frame.graphics().placements() {
        let visible = placement.visible_destination().expect("visible placement");
        assert!(
            visible.y + i32::try_from(visible.height).expect("height") <= 32,
            "{visible:?} escapes the clipping row"
        );
    }
}

#[test]
fn inward_shadow_does_not_lift_the_ancestor_clip_from_its_body() {
    // The shadow is offset up into the clipping parent and fits it, but the
    // card body still overflows the parent's bottom edge and must be clipped.
    let root = handle(1);
    let parent = handle(2);
    let spacer = handle(3);
    let card = handle(4);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: parent, parent: root },
            Mutation::CreateView { handle: spacer, parent },
            Mutation::CreateView { handle: card, parent },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(4)),
            style(root, "direction", PropertyValue::Text(text("column"))),
            style(parent, "width", PropertyValue::Integer(4)),
            style(parent, "height", PropertyValue::Integer(2)),
            style(parent, "direction", PropertyValue::Text(text("column"))),
            style(parent, "overflow", PropertyValue::Text(text("clip"))),
            style(spacer, "height", PropertyValue::Integer(1)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "background", PropertyValue::Text(text("blue"))),
            style(card, "radius", PropertyValue::Integer(4)),
            style(
                card,
                "shadow",
                typed_shadow(0, -16, 0, 0, sytui_protocol::StylePaintColor::Ansi16(0)),
            ),
            Mutation::Append { parent: root, child: parent },
            Mutation::Append { parent, child: spacer },
            Mutation::Append { parent, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("inward shadow batch");
    let frame = commit_kitty_frame(&batch, 4, 4);
    assert!(!frame.graphics().placements().is_empty());
    for placement in frame.graphics().placements() {
        let visible = placement.visible_destination().expect("visible placement");
        assert!(
            visible.y + i32::try_from(visible.height).expect("height") <= 32,
            "{visible:?} paints below the clipping parent"
        );
    }
}

#[test]
fn rounded_border_is_one_ring_that_follows_the_corner() {
    // Straight border edges under a rounded clip used to leave the corners
    // empty. A uniform rounded border is a ring: covered on the arc, empty
    // inside, with the transparent background showing through.
    let root = handle(1);
    let card = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: card, parent: root },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(2)),
            style(card, "width", PropertyValue::Integer(4)),
            style(card, "height", PropertyValue::Integer(2)),
            style(card, "border", PropertyValue::Text(text("truecolor:0000ff"))),
            style(card, "borderWidth", PropertyValue::Integer(1)),
            style(card, "borderTopWidth", PropertyValue::Integer(1)),
            style(card, "borderRightWidth", PropertyValue::Integer(1)),
            style(card, "borderBottomWidth", PropertyValue::Integer(1)),
            style(card, "borderLeftWidth", PropertyValue::Integer(1)),
            style(card, "radius", PropertyValue::Integer(8)),
            Mutation::Append { parent: root, child: card },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("ring batch");
    let frame = commit_kitty_frame(&batch, 4, 2);
    let resource = frame.graphics().resources().first().expect("ring resource");
    let width = usize::try_from(resource.width()).expect("width");
    let alpha = |x: usize, y: usize| resource.rgba()[(y * width + x) * 4 + 3];
    // One logical pixel is one device pixel at a 16-pixel cell height; the
    // radius-8 arc passes near (2, 2).
    assert!(alpha(2, 2) > 0, "corner arc is covered");
    assert_eq!(alpha(0, 0), 0, "outside the arc stays clear");
    assert_eq!(alpha(16, 16), 0, "the ring interior is not filled");
    assert_eq!(alpha(16, 0), 255, "the straight top edge is opaque");
}

#[test]
fn nested_opacity_group_composites_overlapping_children_once() {
    // An opaque blue child fully covers an opaque red sibling inside a
    // half-opacity group. Group opacity applies after the children composite,
    // so the overlap is pure blue at half alpha, not blue blended over red.
    let root = handle(1);
    let group = handle(2);
    let under = handle(3);
    let over = handle(4);
    let rgb =
        |red, green, blue| PropertyValue::Text(text(&format!("#{red:02x}{green:02x}{blue:02x}")));
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateView { handle: group, parent: root },
            Mutation::CreateView { handle: under, parent: group },
            Mutation::CreateView { handle: over, parent: group },
            style(root, "width", PropertyValue::Integer(2)),
            style(root, "height", PropertyValue::Integer(2)),
            style(group, "width", PropertyValue::Integer(2)),
            style(group, "height", PropertyValue::Integer(2)),
            style(group, "opacity", PropertyValue::Integer(128)),
            style(group, "position", PropertyValue::Text(text("relative"))),
            style(under, "position", PropertyValue::Text(text("absolute"))),
            style(under, "width", PropertyValue::Integer(2)),
            style(under, "height", PropertyValue::Integer(2)),
            style(under, "background", rgb(255, 0, 0)),
            style(over, "position", PropertyValue::Text(text("absolute"))),
            style(over, "width", PropertyValue::Integer(2)),
            style(over, "height", PropertyValue::Integer(2)),
            style(over, "background", rgb(0, 0, 255)),
            Mutation::Append { parent: root, child: group },
            Mutation::Append { parent: group, child: under },
            Mutation::Append { parent: group, child: over },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("overlap batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("overlap batch applies");
    let layout = engine.layout(LayoutViewport { columns: 2, rows: 2 }).expect("overlap layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 8).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(16, 16).expect("window"),
            generation.clone(),
        ),
    )
    .expect("geometry witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");
    let frame = engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(2), geometry)
        .expect("overlap frame");
    let resource = frame.graphics().resources().first().expect("overlap resource");
    // The group is one uniform colour, so it is retained as a 1x1 resource the
    // terminal scales over the group; the colour is the overlap composited once.
    assert_eq!((resource.width(), resource.height()), (1, 1));
    assert_eq!(resource.rgba(), [0, 0, 255, 128]);
}

#[test]
fn graphics_budget_rejection_falls_back_to_unfaded_cells_for_opacity() {
    let root = handle(1);
    let text_node = handle(2);
    let batch = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: text_node, parent: root, text: text("paint") },
            style(root, "width", PropertyValue::Integer(4)),
            style(root, "height", PropertyValue::Integer(1)),
            style(root, "background", PropertyValue::Text(text("blue"))),
            style(root, "opacity", PropertyValue::Integer(128)),
            Mutation::Append { parent: root, child: text_node },
            Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
        ],
    )
    .expect("batch");
    let mut engine = Engine::new();
    engine.apply_batch(&batch).expect("batch applies");
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "test", 1).expect("generation");
    let cell = PixelDimensions::try_new(8, 16).expect("cell");
    let window = PixelDimensions::try_new(32, 16).expect("window");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(cell, generation.clone()),
        PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("observed geometry");
    let budget = GraphicsBudget::with_bounds(
        4,
        8,
        MAX_GRAPHICS_WIDTH,
        MAX_GRAPHICS_HEIGHT,
        MAX_GRAPHICS_PIXELS,
        MAX_GRAPHICS_RESOURCES,
        MAX_GRAPHICS_PLACEMENTS,
        MAX_GRAPHICS_SURFACES,
        1,
    )
    .expect("budget");

    let frame = engine
        .commit_frame_with_pixel_geometry_profile_and_budget(
            FramePipelineOptions::new(4),
            geometry,
            RasterPromotionProfile::conservative(),
            budget,
        )
        .expect("a raster budget rejection falls back to unfaded cells");
    assert!(frame.graphics().resources().is_empty());
    assert_eq!(frame.screen().text_at(0, 0), Some("p"));
    let [warning] = frame.warnings() else { panic!("{:?}", frame.warnings()) };
    assert_eq!(warning.code(), "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
}

fn typed_rich_frame(engine: &mut Engine) -> Result<CommittedFrame, FramePipelineError> {
    let geometry = typed_rich_geometry(engine);
    engine.commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
}

fn typed_rich_geometry(engine: &mut Engine) -> PixelGeometry {
    let layout = engine.layout(LayoutViewport { columns: 4, rows: 3 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "typed-rich", 1).expect("generation");
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(8, 16).expect("cell"),
            generation.clone(),
        ),
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(32, 48).expect("window"),
            generation.clone(),
        ),
    )
    .expect("witness");
    PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("projection")
        .expect("geometry")
}

#[test]
fn typed_rich_values_preserve_palette_geometry_and_removal_damage() {
    use sytui_engine::{PaintColor, PaintPoint, PaintRect, PaletteColor};
    use sytui_protocol::StylePaintColor;
    let root = handle(1);
    let gradient = typed_gradient(&[
        (0, StylePaintColor::Ansi16(12)),
        (0, StylePaintColor::Rgba { red: 1, green: 2, blue: 3, alpha: 128 }),
        (10000, StylePaintColor::Ansi256(200)),
    ]);
    let operations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "width", PropertyValue::Integer(4)),
        style(root, "height", PropertyValue::Integer(3)),
        style(root, "padding", PropertyValue::Integer(1)),
        style(root, "background", PropertyValue::Text(text("black"))),
        style(root, "gradient", gradient.clone()),
        style(root, "shadow", typed_shadow(-1, 2, 3, 4, StylePaintColor::Ansi16(12))),
        Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
    ];
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch"))
        .expect("apply");
    assert_eq!(engine.node(root).expect("root").styles().get("gradient"), Some(&gradient));
    let first = typed_rich_frame(&mut engine).expect("rich frame");
    let paint = first.graphics().paint().expect("rich paint");
    let gradient_node = paint
        .iter()
        .find_map(|node| if let PaintNode::Gradient(value) = node { Some(value) } else { None })
        .expect("gradient node");
    assert_eq!(gradient_node.bounds, PaintRect::new(0, 0, 32, 48));
    assert_eq!(gradient_node.start, PaintPoint::new(0, 0));
    assert_eq!(gradient_node.end, PaintPoint::new(31, 47));
    assert_eq!(
        gradient_node.stops.iter().map(|stop| stop.position).collect::<Vec<_>>(),
        vec![0, 0, 10000]
    );
    assert_eq!(
        gradient_node.stops[0].color,
        PaintColor::rgb(59, 142, 234).with_palette(PaletteColor::Ansi16(12))
    );
    assert_eq!(gradient_node.stops[1].color, PaintColor::rgba(1, 2, 3, 128));
    assert_eq!(
        gradient_node.stops[2].color,
        PaintColor::rgb(255, 0, 215).with_palette(PaletteColor::Ansi256(200))
    );
    let shadow_node = paint
        .iter()
        .find_map(|node| if let PaintNode::Shadow(value) = node { Some(value) } else { None })
        .expect("shadow node");
    assert_eq!(shadow_node.offset, PaintPoint::new(-1, 2));
    assert_eq!((shadow_node.blur_radius, shadow_node.spread), (3, 4));
    assert_eq!(
        shadow_node.color,
        PaintColor::rgb(59, 142, 234).with_palette(PaletteColor::Ansi16(12))
    );
    for (transaction, update, has_gradient) in [
        (2, style(root, "gradient", PropertyValue::Gradient(None)), false),
        (3, style(root, "gradient", gradient), true),
        (4, Mutation::RemoveStyle { handle: root, name: text("gradient") }, false),
    ] {
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        update,
                        Mutation::Commit {
                            transaction: TransactionId::new(transaction).expect("transaction"),
                        },
                    ],
                )
                .expect("update"),
            )
            .expect("apply update");
        let frame = typed_rich_frame(&mut engine).expect("updated frame");
        assert_eq!(
            frame
                .graphics()
                .paint()
                .expect("shadow paint retained")
                .iter()
                .any(|node| matches!(node, PaintNode::Gradient(_))),
            has_gradient
        );
        assert!(!frame.graphics().damage().is_empty());
    }
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    style(root, "gradient", PropertyValue::Text(text("0:red;10000:blue"))),
                    Mutation::Commit { transaction: TransactionId::new(5).expect("transaction") },
                ],
            )
            .expect("legacy value batch"),
        )
        .expect_err("legacy rich text refuses before retained mutation");
    assert!(engine.node(root).expect("root").styles().get("gradient").is_none());
}

#[test]
fn explicit_absent_rich_values_do_not_create_opacity_output() {
    let root = handle(1);
    let mut engine = Engine::new();
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    Mutation::CreateRoot { handle: root },
                    style(root, "gradient", PropertyValue::Gradient(None)),
                    style(root, "shadow", PropertyValue::Shadow(None)),
                    style(root, "opacity", PropertyValue::Integer(128)),
                    Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("apply");
    lay_out(&mut engine, 4, 1);
    let frame = engine.commit_frame(4).expect("empty opacity remains cell safe");
    assert!(frame.graphics().paint().is_none());
}

fn typed_gradient(stops: &[(u16, sytui_protocol::StylePaintColor)]) -> PropertyValue {
    let stops = stops
        .iter()
        .map(|(position, color)| {
            sytui_protocol::StyleGradientStop::new(*position, *color).expect("stop")
        })
        .collect();
    PropertyValue::Gradient(Some(sytui_protocol::StyleGradientValue::new(stops).expect("gradient")))
}

fn typed_shadow(
    x: i32,
    y: i32,
    blur: u32,
    spread: u32,
    color: sytui_protocol::StylePaintColor,
) -> PropertyValue {
    PropertyValue::Shadow(Some(
        sytui_protocol::StyleShadowValue::new(x, y, blur, spread, color).expect("shadow"),
    ))
}

struct TightRichBudget {
    used: usize,
    limit: usize,
}
impl sytui_engine::RichStyleBudget for TightRichBudget {
    fn reserve(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        if bytes > self.limit - self.used {
            return Err(sytui_engine::EngineError::invalid_input("rich scratch limit"));
        }
        self.used += bytes;
        Ok(())
    }
    fn release_after_drop(&mut self, bytes: usize) -> sytui_engine::EngineResult<()> {
        self.used = self.used.checked_sub(bytes).expect("charged owner");
        Ok(())
    }
}

#[test]
fn removing_rounded_rich_paint_reserves_previous_clip_validation_scratch() {
    for replacement in [
        Mutation::RemoveStyle { handle: handle(1), name: text("gradient") },
        style(handle(1), "gradient", PropertyValue::Gradient(None)),
    ] {
        let mut engine = Engine::new();
        let initial = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: handle(1) },
                style(handle(1), "width", PropertyValue::Integer(4)),
                style(handle(1), "height", PropertyValue::Integer(3)),
                style(handle(1), "radius", PropertyValue::Integer(1)),
                style(
                    handle(1),
                    "gradient",
                    typed_gradient(&[
                        (0, sytui_protocol::StylePaintColor::TerminalDefault),
                        (10_000, sytui_protocol::StylePaintColor::Ansi16(12)),
                    ]),
                ),
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("initial");
        engine.apply_batch(&initial).expect("initial");
        let first = typed_rich_frame(&mut engine).expect("rounded frame");
        assert!(
            first
                .graphics()
                .paint()
                .expect("paint")
                .nodes()
                .iter()
                .any(|node| matches!(node, PaintNode::ClipChain(_)))
        );
        drop(first);
        engine
            .apply_batch(
                &MutationBatch::new(
                    CURRENT_PROTOCOL_REVISION,
                    vec![
                        replacement,
                        Mutation::Commit {
                            transaction: TransactionId::new(2).expect("transaction"),
                        },
                    ],
                )
                .expect("replacement"),
            )
            .expect("replacement");
        let geometry = typed_rich_geometry(&mut engine);
        let baseline = engine.rich_style_resident_bytes().expect("resident");
        let scratch =
            core::mem::size_of::<Option<sytui_engine::PaintRect>>() + core::mem::size_of::<usize>();
        let mut budget = TightRichBudget { used: baseline, limit: baseline + scratch - 1 };
        let error = engine
            .commit_frame_with_rich_budget(
                FramePipelineOptions::new(4),
                Some(&geometry),
                &mut budget,
                &sytui_engine::NoGraphicsDeferral,
            )
            .expect_err("previous rounded paint requires scratch before damage validation");
        assert!(matches!(error, FramePipelineError::Engine(_)));
        assert_eq!(budget.used, baseline);
        assert_eq!(engine.rich_style_resident_bytes(), Ok(baseline));
        budget.limit += 1;
        let frame = engine
            .commit_frame_with_rich_budget(
                FramePipelineOptions::new(4),
                Some(&geometry),
                &mut budget,
                &sytui_engine::NoGraphicsDeferral,
            )
            .expect("exact scratch headroom");
        assert_eq!(frame.revision(), 2);
        assert_eq!(budget.used, engine.rich_style_resident_bytes().expect("resident"));
        // Frame paint is not retained by the engine, so nothing beyond the baseline stays charged.
        assert_eq!(budget.used, baseline, "replacement leaves no retained paint charge");
    }
}

#[test]
fn evidence_for_a_node_removed_since_the_last_frame_is_dropped_not_fatal() {
    // The host builds hover, press and focus evidence from the last frame it
    // saw. A press that removes the pressed node sends that node's evidence
    // with the batch that deletes it, or with the commit after.
    let (root, kept, gone) = (handle(1), handle(2), handle(3));
    let mut engine =
        Engine::new().with_style_cache_context(StyleCacheContext::new().with_local_mouse(true));
    let batch =
        |operations| MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
    let commit =
        |id| Mutation::Commit { transaction: TransactionId::new(id).expect("transaction") };
    engine
        .apply_batch(&batch(vec![
            Mutation::CreateRoot { handle: root },
            Mutation::CreateText { handle: kept, parent: root, text: text("kept") },
            Mutation::SetStyleClasses { handle: kept, source: text("hover:opacity-40") },
            Mutation::Append { parent: root, child: kept },
            Mutation::CreateText { handle: gone, parent: root, text: text("gone") },
            Mutation::SetStyleClasses { handle: gone, source: text("hover:opacity-40") },
            Mutation::Append { parent: root, child: gone },
            commit(1),
        ]))
        .expect("two hoverable texts");
    let hovered = |node| {
        (
            StyleCacheNodeIdentity::new(node, 1),
            StyleLocalVariantContext::new().with_hover(true).with_mouse(true),
        )
    };

    engine
        .apply_batch(&batch(vec![
            Mutation::Remove { parent: root, child: gone },
            Mutation::Delete { handle: gone },
            commit(2),
        ]))
        .expect("the hovered text is removed");
    engine.set_style_state_evidence(&[hovered(2), hovered(3)]).expect("stale evidence is accepted");
    engine.apply_batch(&batch(vec![commit(3)])).expect("the next commit survives it");

    // The node that is still there keeps its state.
    lay_out(&mut engine, 20, 1);
    let frame = engine.commit_frame(20).expect("frame");
    assert_eq!(frame.screen().text_at(0, 0), Some("k"));
    // `hover:opacity-40` is resolved on it: 40% of 255.
    let styles = engine.node(kept).expect("kept node").styles().clone();
    assert_eq!(styles.get("opacity"), Some(&PropertyValue::Integer(102)), "{styles:?}");
    assert!(engine.node(gone).is_err(), "the removed node stays removed");
}
