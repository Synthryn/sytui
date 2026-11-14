//! Nested stacking contexts on the cell route and in the graphics paint order.

use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use crate::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, LayoutViewport,
    PaintColor, PaintNode, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness,
};

const RED: (u8, u8, u8) = (255, 0, 0);
const GREEN: (u8, u8, u8) = (0, 255, 0);
const BLUE: (u8, u8, u8) = (0, 0, 255);
const COLUMNS: u16 = 6;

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

fn word(id: u64, name: &str, value: &str) -> Mutation {
    style(id, name, PropertyValue::Text(text(value)))
}

fn view(id: u64, parent: u64) -> [Mutation; 4] {
    [
        Mutation::CreateView { handle: handle(id), parent: handle(parent) },
        Mutation::Append { parent: handle(parent), child: handle(id) },
        style(id, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(id, "height", PropertyValue::Integer(1)),
    ]
}

fn fill(id: u64, (red, green, blue): (u8, u8, u8)) -> Mutation {
    word(id, "background", &format!("truecolor:{red:02x}{green:02x}{blue:02x}"))
}

/// An absolutely positioned box over its containing block's first row.
fn pinned(id: u64, parent: u64) -> Vec<Mutation> {
    let mut mutations = view(id, parent).to_vec();
    mutations.push(word(id, "position", "absolute"));
    mutations.push(style(id, "top", PropertyValue::Integer(0)));
    mutations.push(style(id, "left", PropertyValue::Integer(0)));
    mutations
}

fn root() -> Vec<Mutation> {
    vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(1)),
    ]
}

fn engine(mut mutations: Vec<Mutation>) -> Engine {
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    engine
}

fn cells(engine: &mut Engine) -> CommittedFrame {
    engine.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: 1 }).expect("layout");
    engine.commit_frame(COLUMNS).expect("cell frame")
}

fn pixels(engine: &mut Engine) -> CommittedFrame {
    let layout =
        engine.layout(LayoutViewport { columns: u32::from(COLUMNS), rows: 1 }).expect("layout");
    let generation = PixelGeometryGeneration::new(1, "kitty", 1).expect("generation");
    let observed = |width, height| {
        PixelGeometryEvidence::observed(
            PixelDimensions::try_new(width, height).expect("dimensions"),
            generation.clone(),
        )
    };
    let witness = PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        observed(8, 16),
        observed(u32::from(COLUMNS) * 8, 16),
    )
    .expect("witness");
    let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("geometry")
        .expect("observed geometry");
    engine
        .commit_frame_with_pixel_geometry(FramePipelineOptions::new(COLUMNS), geometry)
        .expect("graphics frame")
}

fn background(frame: &CommittedFrame, column: usize) -> AnsiColor {
    AnsiStyleTable::new().get(frame.screen().cell(0, column).expect("cell").style()).background
}

const fn rgb((red, green, blue): (u8, u8, u8)) -> AnsiColor {
    AnsiColor::TrueColor { red, green, blue }
}

/// A red `relative z-0` card (2) with the caption "ab", then a green `-z-1` decoration (4)
/// covering it. The caption is the card's own text or its text child (3).
fn captioned_card(own_caption: bool) -> Engine {
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.push(word(2, "position", "relative"));
    mutations.push(style(2, "z-index", PropertyValue::Integer(0)));
    mutations.push(fill(2, RED));
    if own_caption {
        mutations.push(Mutation::SetProperty {
            handle: handle(2),
            name: text("text"),
            value: PropertyValue::Text(text("ab")),
        });
    } else {
        mutations.push(Mutation::CreateText {
            handle: handle(3),
            parent: handle(2),
            text: text("ab"),
        });
        mutations.push(Mutation::Append { parent: handle(2), child: handle(3) });
    }
    mutations.extend(pinned(4, 2));
    mutations.push(style(4, "z-index", PropertyValue::Integer(-1)));
    mutations.push(fill(4, GREEN));
    engine(mutations)
}

#[test]
fn a_negative_child_paints_over_its_context_background_and_under_its_text_on_cells() {
    for own_caption in [false, true] {
        let frame = cells(&mut captioned_card(own_caption));
        // A box's own text cells carry the box's background, so those two stay red.
        for column in if own_caption { 2 } else { 0 }..usize::from(COLUMNS) {
            assert_eq!(background(&frame, column), rgb(GREEN), "{own_caption} column {column}");
        }
        assert_eq!(frame.screen().text_at(0, 0), Some("a"), "{own_caption}");
        assert_eq!(frame.screen().text_at(0, 1), Some("b"), "{own_caption}");
    }
}

#[test]
fn a_negative_child_sits_between_its_context_background_and_text_in_graphics_paint_order() {
    for own_caption in [false, true] {
        let frame = pixels(&mut captioned_card(own_caption));
        let order = frame.paint_snapshot().paint().analyze_stacking().expect("order");
        let position = |wanted: &dyn Fn(&PaintNode) -> bool| {
            order.entries().iter().position(|entry| wanted(entry.node)).expect("painted")
        };
        let filled = |(red, green, blue): (u8, u8, u8)| move |node: &PaintNode| matches!(node, PaintNode::Rect(rect) if rect.fill == PaintColor::rgb(red, green, blue));
        let card = position(&filled(RED));
        let decoration = position(&filled(GREEN));
        let caption = position(&|node| matches!(node, PaintNode::NativeTextAnchor(_)));
        assert!(card < decoration && decoration < caption, "{own_caption}: {:?}", order.entries());
    }
}

/// An unconditional class program of CSS declarations.
fn program(id: u32, declarations: &[(&str, &str)]) -> Vec<u8> {
    fn push_text(out: &mut Vec<u8>, value: &str) {
        out.extend(u32::try_from(value.len()).expect("length").to_le_bytes());
        out.extend(value.as_bytes());
    }
    let mut out = b"SYTP\0\0\x04\0".to_vec();
    out.extend(id.to_le_bytes());
    push_text(&mut out, "class");
    push_text(&mut out, "candidate");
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

/// A blue box (2), then a positioned card (3) over it holding a green `-z-1` decoration (4).
/// The card carries the CSS `isolation` value.
fn isolated_card(isolation: &str, decoration: bool) -> Engine {
    let mut mutations =
        vec![Mutation::RegisterPrograms { packets: vec![program(7, &[("isolation", isolation)])] }];
    mutations.extend(root());
    mutations.extend(view(2, 1));
    mutations.push(fill(2, BLUE));
    mutations.extend(pinned(3, 1));
    mutations.push(Mutation::CreateText { handle: handle(5), parent: handle(3), text: text("ab") });
    mutations.push(Mutation::Append { parent: handle(3), child: handle(5) });
    if decoration {
        mutations.extend(pinned(4, 3));
        mutations.push(style(4, "z-index", PropertyValue::Integer(-1)));
        mutations.push(fill(4, GREEN));
    }
    mutations.push(Mutation::AttachPrograms {
        handle: handle(3),
        program_ids: vec![7],
        theme_scope_id: 0,
    });
    engine(mutations)
}

#[test]
fn a_negative_child_of_an_isolated_box_stays_above_a_preceding_sibling() {
    let frame = cells(&mut isolated_card("isolate", true));
    assert_eq!(background(&frame, 3), rgb(GREEN));
    assert_eq!(frame.screen().text_at(0, 0), Some("a"));

    // Without a context the decoration stacks in the root, under the sibling.
    let frame = cells(&mut isolated_card("auto", true));
    assert_eq!(background(&frame, 3), rgb(BLUE));
}

#[test]
fn isolation_without_stacked_children_leaves_the_cells_unchanged() {
    let isolated = cells(&mut isolated_card("isolate", false));
    let plain = cells(&mut isolated_card("auto", false));
    assert_eq!(isolated.ansi().as_str(), plain.ansi().as_str());
    assert_eq!(background(&isolated, 3), rgb(BLUE));
}

#[test]
fn a_negative_child_composites_over_its_translucent_context_background() {
    // The group is one surface: its red background under the blue decoration, faded once.
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.push(word(2, "position", "relative"));
    mutations.push(style(2, "opacity", PropertyValue::Integer(128)));
    mutations.push(fill(2, RED));
    mutations.extend(pinned(3, 2));
    mutations.push(style(3, "z-index", PropertyValue::Integer(-1)));
    mutations.push(fill(3, BLUE));
    let frame = pixels(&mut engine(mutations));
    let resource = frame.graphics().resources().first().expect("group surface");
    assert_eq!(&resource.rgba()[..4], [0, 0, 255, 128]);
}

#[test]
fn root_levels_and_positive_z_index_keep_their_order() {
    // In-flow red (2), positioned green at `z-index: auto` (3), blue lifted by `z-index: 1`
    // (4) although it comes first among the positioned boxes in the tree.
    let mut mutations = root();
    mutations.extend(pinned(4, 1));
    mutations.push(style(4, "z-index", PropertyValue::Integer(1)));
    mutations.push(fill(4, BLUE));
    mutations.extend(pinned(3, 1));
    mutations.push(fill(3, GREEN));
    mutations.extend(view(2, 1));
    mutations.push(fill(2, RED));
    let frame = pixels(&mut engine(mutations));
    let levels: Vec<_> = frame
        .paint_snapshot()
        .paint()
        .iter()
        .filter_map(|node| match node {
            PaintNode::Rect(rect) => Some((rect.fill, rect.stacking.z_index)),
            _ => None,
        })
        .collect();
    let rgb = |(red, green, blue): (u8, u8, u8)| PaintColor::rgb(red, green, blue);
    assert_eq!(levels, [(rgb(BLUE), 2), (rgb(GREEN), 1), (rgb(RED), 0)]);
}
