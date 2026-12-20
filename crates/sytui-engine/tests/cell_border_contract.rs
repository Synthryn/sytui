#![expect(clippy::expect_used, reason = "Contract fixtures fail immediately on invalid setup.")]

use sytui_engine::{Engine, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn handle(value: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(value).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

#[test]
fn explicit_border_color_is_visible_on_cells_without_graphics() {
    for columns in [20_u32, 80, 120] {
        for border_color in [None, Some("white")] {
            let root = handle(1);
            let card = handle(2);
            let mut mutations = vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateView { handle: card, parent: root },
                Mutation::SetProperty {
                    handle: card,
                    name: text("text"),
                    value: PropertyValue::Text(text("content")),
                },
            ];
            for (target, name, value) in [
                (root, "width", i64::from(columns)),
                (root, "height", 5),
                (card, "width", i64::from(columns)),
                (card, "height", 5),
                (card, "borderWidth", 1),
            ] {
                mutations.push(Mutation::SetStyle {
                    handle: target,
                    name: text(name),
                    value: PropertyValue::Integer(value),
                });
            }
            mutations.push(Mutation::SetStyle {
                handle: card,
                name: text("background"),
                value: PropertyValue::Text(text("blue")),
            });
            if let Some(color) = border_color {
                mutations.push(Mutation::SetStyle {
                    handle: card,
                    name: text("border"),
                    value: PropertyValue::Text(text(color)),
                });
            }
            mutations.push(Mutation::Commit {
                transaction: TransactionId::new(1).expect("transaction"),
            });
            let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
            let mut engine = Engine::new();
            engine.apply_batch(&batch).expect("apply");
            engine.layout(LayoutViewport { columns, rows: 5 }).expect("layout");
            let frame =
                engine.commit_frame(u16::try_from(columns).expect("columns")).expect("cells");
            let screen = frame.screen();
            assert_eq!(screen.text_at(1, 1), Some("c"), "border insets keep content intact");
            let inner = screen.cell(2, 2).expect("inner cell").style();
            for (row, column) in [(0, 0), (0, 2), (2, 0), (4, 2), (2, columns as usize - 1)] {
                let edge = screen.cell(row, column).expect("edge cell").style();
                if border_color.is_some() {
                    assert_ne!(
                        edge, inner,
                        "explicit border must paint at {columns} columns, cell {row},{column}"
                    );
                } else {
                    assert_eq!(edge, inner, "width alone must not invent a border color");
                }
            }
        }
    }
}

#[test]
fn border_only_overlay_is_clipped_and_width_removal_erases_its_cells() {
    let root = handle(1);
    let card = handle(2);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: card, parent: root },
    ];
    for (name, value) in [
        ("width", PropertyValue::Integer(6)),
        ("height", PropertyValue::Integer(4)),
        ("borderWidth", PropertyValue::Integer(1)),
        ("border", PropertyValue::Text(text("white"))),
    ] {
        mutations.push(Mutation::SetStyle { handle: card, name: text(name), value });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("apply");
    let viewport = LayoutViewport { columns: 8, rows: 6 };
    let overlay = sytui_engine::LayoutOverlay::rectangle(
        100,
        card.node().get(),
        sytui_engine::LayoutRect { x: -2, y: 1, width: 6, height: 4 },
        1,
        false,
    );
    engine.layout_with_overlays(viewport, vec![overlay.clone()]).expect("layout");
    let frame = engine.commit_frame(8).expect("frame");
    let screen = frame.screen();
    let border = screen.cell(1, 0).expect("clipped top edge").style();
    assert_ne!(border, sytui_engine::TextStyle::default());
    assert_eq!(screen.cell(2, 3).expect("right edge").style(), border);
    assert_eq!(screen.cell(4, 0).expect("bottom edge").style(), border);
    assert_eq!(
        screen.cell(2, 4).expect("outside overlay").style(),
        sytui_engine::TextStyle::default()
    );

    let removal = MutationBatch::new(
        CURRENT_PROTOCOL_REVISION,
        vec![
            Mutation::SetStyle {
                handle: card,
                name: text("borderWidth"),
                value: PropertyValue::Integer(0),
            },
            Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
        ],
    )
    .expect("removal");
    engine.apply_batch(&removal).expect("remove border");
    engine.layout_with_overlays(viewport, vec![overlay]).expect("updated layout");
    let cleared = engine.commit_frame(8).expect("cleared frame");
    assert_ne!(frame.ansi().as_str(), cleared.ansi().as_str());
    for (row, column) in [(1, 0), (2, 3), (4, 0)] {
        assert_eq!(
            cleared.screen().cell(row, column).expect("cleared edge").style(),
            sytui_engine::TextStyle::default()
        );
    }
}

fn bordered_card(radius: Option<i64>) -> sytui_engine::CommittedFrame {
    bordered_card_with(radius.map(|radius| ("radius", radius)).into_iter().collect())
}

fn bordered_card_with(radii: Vec<(&str, i64)>) -> sytui_engine::CommittedFrame {
    let root = handle(1);
    let card = handle(2);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: card, parent: root },
    ];
    let mut styles = vec![
        ("width", PropertyValue::Integer(6)),
        ("height", PropertyValue::Integer(4)),
        ("borderWidth", PropertyValue::Integer(1)),
        ("border", PropertyValue::Text(text("white"))),
        ("background", PropertyValue::Text(text("blue"))),
    ];
    for (key, radius) in radii {
        styles.push((key, PropertyValue::Integer(radius)));
    }
    for (name, value) in styles {
        mutations.push(Mutation::SetStyle { handle: card, name: text(name), value });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("apply");
    engine.layout(LayoutViewport { columns: 8, rows: 5 }).expect("layout");
    engine.commit_frame(8).expect("frame")
}

#[test]
fn one_cell_borders_draw_line_glyphs_with_rounded_corners_for_a_radius() {
    for (radius, corners) in [(None, ["┌", "┐", "└", "┘"]), (Some(1), ["╭", "╮", "╰", "╯"])]
    {
        let frame = bordered_card(radius);
        let screen = frame.screen();
        let expected = [
            ((0, 0), corners[0]),
            ((0, 5), corners[1]),
            ((3, 0), corners[2]),
            ((3, 5), corners[3]),
            ((0, 2), "─"),
            ((3, 3), "─"),
            ((1, 0), "│"),
            ((2, 5), "│"),
        ];
        for ((row, column), glyph) in expected {
            assert_eq!(screen.text_at(row, column), Some(glyph), "{radius:?} at {row},{column}");
        }
        let inner = screen.cell(1, 2).expect("inner").style();
        assert_ne!(screen.cell(0, 0).expect("corner").style(), inner, "lines use the border color");
        assert_eq!(screen.text_at(0, 6), None, "the top line stays inside the card");
    }
}

#[test]
fn a_corner_radius_overrides_the_shared_radius_for_its_own_glyph() {
    // `rounded-lg rounded-tl-none` and `rounded-br-md` alone.
    for (radii, corners) in [
        (vec![("radius", 1), ("radiusTopLeft", 0)], ["┌", "╮", "╰", "╯"]),
        (vec![("radiusBottomRight", 1)], ["┌", "┐", "└", "╯"]),
    ] {
        let frame = bordered_card_with(radii.clone());
        let screen = frame.screen();
        for ((row, column), glyph) in [(0, 0), (0, 5), (3, 0), (3, 5)].into_iter().zip(corners) {
            assert_eq!(screen.text_at(row, column), Some(glyph), "{radii:?} at {row},{column}");
        }
    }
}

/// A 10x3 bordered box at the top left of a parent, with the given backgrounds.
fn box_in_parent(
    parent: Option<&str>,
    fill: Option<&str>,
    radius: Option<i64>,
) -> sytui_engine::CommittedFrame {
    let (root, card) = (handle(1), handle(2));
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        Mutation::CreateView { handle: card, parent: root },
    ];
    let mut styles = vec![
        (root, "width", PropertyValue::Integer(14)),
        (root, "height", PropertyValue::Integer(5)),
        (card, "width", PropertyValue::Integer(10)),
        (card, "height", PropertyValue::Integer(3)),
        (card, "borderWidth", PropertyValue::Integer(1)),
        (card, "border", PropertyValue::Text(text("white"))),
    ];
    for (target, name, color) in [(root, "background", parent), (card, "background", fill)] {
        if let Some(color) = color {
            styles.push((target, name, PropertyValue::Text(text(color))));
        }
    }
    if let Some(radius) = radius {
        styles.push((card, "radius", PropertyValue::Integer(radius)));
    }
    for (handle, name, value) in styles {
        mutations.push(Mutation::SetStyle { handle, name: text(name), value });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("apply");
    engine.layout(LayoutViewport { columns: 14, rows: 5 }).expect("layout");
    engine.commit_frame(14).expect("frame")
}

#[test]
fn line_glyph_cells_show_what_lay_behind_the_box_not_its_fill() {
    // A reference box without a fill has the same lines over the parent alone: its border cells
    // are exactly what the filled box's border cells must be.
    for (parent, radius) in
        [(Some("#aa2020"), None), (Some("#aa2020"), Some(1)), (None, None), (None, Some(1))]
    {
        let filled = box_in_parent(parent, Some("#2020aa"), radius);
        let bare = box_in_parent(parent, None, radius);
        let (screen, reference) = (filled.screen(), bare.screen());
        let border = (0..3).flat_map(|row| (0..10).map(move |column| (row, column)));
        for (row, column) in
            border.filter(|(row, column)| *row == 0 || *row == 2 || *column == 0 || *column == 9)
        {
            assert_eq!(
                screen.text_at(row, column),
                reference.text_at(row, column),
                "glyph at {row},{column} ({parent:?}, {radius:?})"
            );
            assert_eq!(
                screen.cell(row, column).expect("border").style(),
                reference.cell(row, column).expect("border").style(),
                "border cell {row},{column} keeps the parent background ({parent:?}, {radius:?})"
            );
        }
        let inner = screen.cell(1, 4).expect("inner").style();
        assert_ne!(inner, reference.cell(1, 4).expect("inner").style(), "interior keeps its fill");
        assert_ne!(inner, screen.cell(0, 4).expect("top").style());
    }
}
