#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions."
)]

//! A root that fits its content reports the rows it used, and a detached subtree paints to
//! terminal rows without joining the live frame.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod frame_pipeline_common;

use frame_pipeline_common::{handle, property, style, text};
use sytui_engine::{
    AnsiCapabilities, AnsiColor, AnsiColorDepth, AnsiStyle, AnsiStyleTable, Engine,
    FramePipelineOptions, LayoutViewport, TextStyle,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

fn engine(mutations: Vec<Mutation>) -> Engine {
    let mut all = mutations;
    all.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, all).expect("batch"))
        .expect("apply");
    engine
}

fn lines(root: u64, first: u64, count: u64) -> Vec<Mutation> {
    let mut out = vec![Mutation::CreateRoot { handle: handle(root) }];
    for index in 0..count {
        let id = first + index;
        out.push(Mutation::CreateText {
            handle: handle(id),
            parent: handle(root),
            text: text(&format!("line {index}")),
        });
        out.push(Mutation::Append { parent: handle(root), child: handle(id) });
    }
    out
}

fn fit(root: u64) -> Mutation {
    property(handle(root), "fitHeight", PropertyValue::Bool(true))
}

#[test]
fn a_fitting_root_reports_its_content_rows_under_the_cap() {
    let mut mutations = lines(1, 2, 3);
    mutations.push(fit(1));
    let mut engine = engine(mutations);
    let result = engine.layout(LayoutViewport { columns: 20, rows: 40 }).expect("layout");
    assert_eq!(result.viewport.rows, 3);
    assert_eq!(result.viewport.columns, 20);
}

#[test]
fn a_fitting_root_never_exceeds_the_cap() {
    let mut mutations = lines(1, 2, 9);
    mutations.push(fit(1));
    let mut engine = engine(mutations);
    let result = engine.layout(LayoutViewport { columns: 20, rows: 4 }).expect("layout");
    assert_eq!(result.viewport.rows, 4);
}

#[test]
fn a_root_without_fit_keeps_the_viewport_rows() {
    let mut engine = engine(lines(1, 2, 3));
    let result = engine.layout(LayoutViewport { columns: 20, rows: 40 }).expect("layout");
    assert_eq!(result.viewport.rows, 40);
}

#[test]
fn a_fitting_root_is_painted_at_its_content_height() {
    let mut mutations = lines(1, 2, 3);
    mutations.push(fit(1));
    let mut engine = engine(mutations);
    engine.layout(LayoutViewport { columns: 20, rows: 40 }).expect("layout");
    let frame = engine.commit_frame(20).expect("frame");
    assert_eq!(frame.screen().rows(), 3);
}

#[test]
fn a_fitting_root_keeps_the_rows_an_open_overlay_reaches() {
    let mut mutations = lines(1, 2, 2);
    mutations.extend([
        fit(1),
        Mutation::CreateView { handle: handle(10), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(10) },
        property(handle(10), "overlay", PropertyValue::Bool(true)),
        style(handle(10), "height", PropertyValue::Integer(9)),
    ]);
    let mut engine = engine(mutations);
    let result = engine.layout(LayoutViewport { columns: 20, rows: 40 }).expect("layout");
    // Placed at its static position under the two lines.
    assert_eq!(result.viewport.rows, 11);
    let capped = engine.layout(LayoutViewport { columns: 20, rows: 6 }).expect("layout");
    assert_eq!(capped.viewport.rows, 6);
}

fn styled_options() -> FramePipelineOptions {
    let mut options = FramePipelineOptions::new(10);
    options.ansi.capabilities = AnsiCapabilities {
        color_depth: AnsiColorDepth::TrueColor,
        ..AnsiCapabilities::supported()
    };
    let mut styles = AnsiStyleTable::new();
    for id in 0..64 {
        styles.insert(
            TextStyle::new(id),
            AnsiStyle {
                bold: true,
                foreground: AnsiColor::TrueColor { red: 255, green: 0, blue: 0 },
                ..AnsiStyle::plain()
            },
        );
    }
    options.ansi.styles = styles;
    options
}

fn detached_scene() -> Engine {
    let mut mutations = lines(1, 2, 1);
    mutations.extend([
        Mutation::CreateView { handle: handle(10), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(10) },
        property(handle(10), "detached", PropertyValue::Bool(true)),
        style(handle(10), "foreground", PropertyValue::Text(text("#ff0000"))),
        Mutation::CreateText { handle: handle(11), parent: handle(10), text: text("red one") },
        Mutation::Append { parent: handle(10), child: handle(11) },
        Mutation::CreateText { handle: handle(12), parent: handle(10), text: text("two") },
        Mutation::Append { parent: handle(10), child: handle(12) },
    ]);
    engine(mutations)
}

#[test]
fn a_detached_subtree_paints_to_styled_rows() {
    let engine = detached_scene();
    let rows = engine.paint_detached(handle(10), &styled_options()).expect("paint");
    assert_eq!(rows.len(), 2);
    for (row, expected) in rows.iter().zip(["red one", "two"]) {
        assert!(row.contains(expected), "{row:?}");
        assert!(row.contains("38;2;255;0;0"), "{row:?}");
        assert!(row.ends_with("\x1b[0m"), "{row:?}");
        assert!(!row.contains("\x1b[H") && !row.contains('\n'), "{row:?}");
    }
}

#[test]
fn a_detached_node_takes_no_part_in_the_live_frame() {
    let mut engine = detached_scene();
    let result = engine.layout(LayoutViewport { columns: 10, rows: 10 }).expect("layout");
    let detached = result.placements.iter().find(|placement| placement.id == 10);
    assert!(
        detached.is_none_or(|placement| placement.rect.width == 0 && placement.rect.height == 0)
    );
    let frame = engine.commit_frame(10).expect("frame");
    let rows = engine.paint_detached(handle(10), &styled_options()).expect("paint");
    assert_eq!(rows.len(), 2);
    let again = engine.commit_frame(10).expect("frame");
    assert!(!frame.ansi().as_str().contains("red one"));
    assert!(again.ansi().as_str().is_empty(), "painting disturbed the live baseline");
}

#[test]
fn a_detached_row_keeps_text_wider_than_its_proportional_measure() {
    let message = "x {\"a\":1} y";
    let mut mutations = lines(1, 2, 1);
    mutations.extend([
        Mutation::CreateView { handle: handle(10), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(10) },
        property(handle(10), "detached", PropertyValue::Bool(true)),
        Mutation::CreateView { handle: handle(12), parent: handle(10) },
        Mutation::Append { parent: handle(10), child: handle(12) },
        style(handle(12), "flexDirection", PropertyValue::Text(text("row"))),
        Mutation::CreateView { handle: handle(13), parent: handle(12) },
        Mutation::Append { parent: handle(12), child: handle(13) },
        style(handle(13), "minWidth", PropertyValue::Integer(0)),
        Mutation::CreateText { handle: handle(11), parent: handle(13), text: text(message) },
        Mutation::Append { parent: handle(13), child: handle(11) },
        style(handle(11), "fontFamily", PropertyValue::Text(text("sans"))),
        style(handle(11), "foreground", PropertyValue::Text(text("truecolor:ececf0"))),
    ]);
    let mut engine = engine(mutations);
    engine
        .set_cell_pixel_metrics(Some(sytui_engine::PixelDimensions::try_new(14, 28).expect("px")));
    let mut options = styled_options();
    options.columns = 40;
    let rows = engine.paint_detached(handle(10), &options).expect("paint");
    assert!(rows.concat().contains(message), "{rows:?}");
}
