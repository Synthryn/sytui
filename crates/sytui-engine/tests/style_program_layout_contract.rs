#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

//! Attached Tailwind programs through the retained layout: `w-full`, `aspect-ratio`,
//! `position: fixed` and `position: sticky`. Rectangles are computed by hand from the authored
//! geometry, never from the engine's own conversions.

use sytui_engine::{Engine, LayoutRect, LayoutViewport};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

fn handle(id: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(id).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

fn style(id: u64, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetStyle { handle: handle(id), name: text(name), value }
}

fn size(id: u64, columns: i64, rows: i64) -> [Mutation; 2] {
    [
        style(id, "width", PropertyValue::Integer(columns)),
        style(id, "height", PropertyValue::Integer(rows)),
    ]
}

fn word(value: &str) -> PropertyValue {
    PropertyValue::Text(text(value))
}

fn push_text(out: &mut Vec<u8>, value: &str) {
    out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
    out.extend(value.as_bytes());
}

/// An unconditional class record with the same declaration metadata as official utilities.
fn record(program_id: u32, candidate: &str, declarations: &[(&str, &str)]) -> Vec<u8> {
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    out.extend(program_id.to_le_bytes());
    push_text(&mut out, "class");
    push_text(&mut out, candidate);
    out.extend(u32::try_from(declarations.len()).expect("count").to_le_bytes());
    for (rule_order, (property, value)) in (1_u32..).zip(declarations) {
        push_text(&mut out, property);
        push_text(&mut out, value);
        out.push(0);
        push_text(&mut out, "utilities");
        for part in [0_u32, 1, 0, rule_order] {
            out.extend(part.to_le_bytes());
        }
    }
    out.push(0);
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "self");
    out.push(0);
    out.extend(0_u32.to_le_bytes());
    out.extend(0_u32.to_le_bytes());
    push_text(&mut out, "tailwindcss@4.3.5");
    push_text(&mut out, "");
    push_text(&mut out, "");
    out
}

/// Views `(id, parent)` in order below root 1, plus programs `(node, program ids)`.
fn engine_for(
    packets: Vec<Vec<u8>>,
    views: &[(u64, u64)],
    mut scene: Vec<Mutation>,
    attachments: &[(u64, &[u32])],
    viewport: LayoutViewport,
) -> Engine {
    let mut mutations = vec![];
    if !packets.is_empty() {
        mutations.push(Mutation::RegisterPrograms { packets });
    }
    mutations.push(Mutation::CreateRoot { handle: handle(1) });
    for (id, parent) in views {
        mutations.push(Mutation::CreateView { handle: handle(*id), parent: handle(*parent) });
        mutations.push(Mutation::Append { parent: handle(*parent), child: handle(*id) });
    }
    mutations.append(&mut scene);
    for (node, programs) in attachments {
        mutations.push(Mutation::AttachPrograms {
            handle: handle(*node),
            program_ids: programs.to_vec(),
            theme_scope_id: 0,
        });
    }
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("apply batch");
    let _ = viewport;
    engine
}

fn rect_of(engine: &mut Engine, viewport: LayoutViewport, id: u64) -> LayoutRect {
    engine
        .layout(viewport)
        .expect("layout")
        .placements
        .iter()
        .find(|placement| placement.id == id)
        .expect("placement")
        .rect
}

fn rect(x: i32, y: i32, width: u32, height: u32) -> LayoutRect {
    LayoutRect { x, y, width, height }
}

const VIEWPORT: LayoutViewport = LayoutViewport { columns: 40, rows: 20 };

#[test]
fn w_full_fills_an_unsized_root_and_not_its_content() {
    // Unsized root 1 > `w-full h-128px` box 2 > child 3 (4x1): the root fills the 40 columns.
    let mut scene = size(3, 4, 1).to_vec();
    scene.push(style(2, "height", PropertyValue::Integer(6)));
    let mut engine = engine_for(
        vec![record(100, "w-full", &[("width", "100%")])],
        &[(2, 1), (3, 2)],
        scene,
        &[(2, &[100])],
        VIEWPORT,
    );
    assert_eq!(rect_of(&mut engine, VIEWPORT, 1).width, 40);
    assert_eq!(rect_of(&mut engine, VIEWPORT, 2), rect(0, 0, 40, 6));
}

#[test]
fn aspect_ratio_converts_pixel_ratios_with_the_cell_metrics() {
    // 8x16 fallback cells: 32 columns = 256px; 16/9 -> 144px = 9 rows; 1/1 on 16 columns -> 8
    // rows; 4/3 on 24 columns = 192px -> 144px = 9 rows.
    for (ratio, columns, rows) in [("16 / 9", 32, 9), ("1 / 1", 16, 8), ("4 / 3", 24, 9)] {
        let mut scene = vec![style(2, "width", PropertyValue::Integer(columns))];
        scene.push(style(2, "box-sizing", word("border-box")));
        let mut engine = engine_for(
            vec![record(100, "aspect", &[("aspect-ratio", ratio)])],
            &[(2, 1)],
            std::mem::take(&mut scene),
            &[(2, &[100])],
            VIEWPORT,
        );
        let got = rect_of(&mut engine, VIEWPORT, 2);
        assert_eq!((got.width, got.height), (u32::try_from(columns).expect("w"), rows), "{ratio}");
    }
}

#[test]
fn fixed_stays_at_viewport_coordinates_inside_a_scrolled_parent() {
    // Scroller 2 (20x5, offsetRow 3) holds a 30-row spacer 4 and a fixed box 3 (4x2) at
    // top 1 / left 2 of the viewport, not of the scroller.
    let mut scene = vec![];
    scene.extend(size(2, 20, 5));
    scene.push(style(2, "overflow", word("scroll")));
    scene.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("offsetRow"),
        value: PropertyValue::Integer(3),
    });
    scene.extend(size(4, 20, 30));
    scene.extend(size(3, 4, 2));
    scene.push(style(3, "position", word("fixed")));
    scene.push(style(3, "top", PropertyValue::Integer(1)));
    scene.push(style(3, "left", PropertyValue::Integer(2)));
    let mut engine = engine_for(vec![], &[(2, 1), (4, 2), (3, 2)], scene, &[], VIEWPORT);
    assert_eq!(rect_of(&mut engine, VIEWPORT, 3), rect(2, 1, 4, 2));
    assert_eq!(rect_of(&mut engine, VIEWPORT, 4).y, -3);
}

#[test]
fn sticky_header_pins_to_the_top_of_a_scrolled_container() {
    // Scroller 2 (20x4, offsetRow 3) holds a sticky 1-row header 3 (top 0) above a 20-row body 4.
    let mut scene = vec![];
    scene.extend(size(2, 20, 4));
    scene.push(style(2, "overflow", word("scroll")));
    scene.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("offsetRow"),
        value: PropertyValue::Integer(3),
    });
    scene.extend(size(3, 20, 1));
    scene.extend(size(4, 20, 20));
    let mut engine = engine_for(
        vec![
            record(100, "sticky", &[("position", "sticky")]),
            record(101, "top-0", &[("top", "0px")]),
        ],
        &[(2, 1), (3, 2), (4, 2)],
        scene,
        &[(3, &[100, 101])],
        VIEWPORT,
    );
    assert_eq!(rect_of(&mut engine, VIEWPORT, 3), rect(0, 0, 20, 1));
    assert_eq!(rect_of(&mut engine, VIEWPORT, 4).y, -2);
}
