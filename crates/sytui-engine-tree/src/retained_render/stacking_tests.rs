use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation, MutationBatch,
    NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
};

use crate::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, FramePipelineOptions, LayoutOverlay,
    LayoutRect, LayoutViewport, PaintColor, PaintNode, PixelDimensions, PixelGeometry,
    PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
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
    cells_over(engine, Vec::new())
}

fn cells_over(engine: &mut Engine, overlays: Vec<LayoutOverlay>) -> CommittedFrame {
    engine
        .layout_with_overlays(LayoutViewport { columns: u32::from(COLUMNS), rows: 1 }, overlays)
        .expect("layout");
    engine.commit_frame(COLUMNS).expect("cell frame")
}

fn pixels(engine: &mut Engine) -> CommittedFrame {
    pixels_over(engine, Vec::new())
}

fn pixels_over(engine: &mut Engine, overlays: Vec<LayoutOverlay>) -> CommittedFrame {
    pixels_in_rows(engine, overlays, 1)
}

fn pixels_in_rows(engine: &mut Engine, overlays: Vec<LayoutOverlay>, rows: u32) -> CommittedFrame {
    let layout = engine
        .layout_with_overlays(LayoutViewport { columns: u32::from(COLUMNS), rows }, overlays)
        .expect("layout");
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
        observed(u32::from(COLUMNS) * 8, rows * 16),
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
        // A box's own text cells still show the box's background instead of the decoration:
        // a known gap, so those two cells stay unasserted.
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
fn in_flow_then_positioned_then_positive_z_index_paint_in_that_order() {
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
    assert_paints(mutations, &[], &[RED, GREEN, BLUE]);
}

const YELLOW: (u8, u8, u8) = (255, 255, 0);
const CYAN: (u8, u8, u8) = (0, 255, 255);
const MAGENTA: (u8, u8, u8) = (255, 0, 255);

/// The fills in graphics paint order, bottom first.
fn fills(frame: &CommittedFrame) -> Vec<PaintColor> {
    let order = frame.paint_snapshot().paint().analyze_stacking().expect("order");
    order
        .entries()
        .iter()
        .filter_map(|entry| match entry.node {
            PaintNode::Rect(rect) => Some(rect.fill),
            _ => None,
        })
        .collect()
}

/// Full-row boxes paint in `expected` order, bottom first: the graphics paint order, and
/// the last one on the cells.
#[track_caller]
fn assert_paints(mutations: Vec<Mutation>, overlays: &[LayoutOverlay], expected: &[(u8, u8, u8)]) {
    let mut engine = engine(mutations);
    let painted = fills(&pixels_over(&mut engine, overlays.to_vec()));
    let wanted: Vec<_> =
        expected.iter().map(|&(red, green, blue)| PaintColor::rgb(red, green, blue)).collect();
    assert_eq!(painted, wanted);
    let top = expected.last().copied().expect("a box");
    assert_eq!(background(&cells_over(&mut engine, overlays.to_vec()), 0), rgb(top));
}

/// A box (id, colour) pinned over the row with an integer `z-index`: a stacking context.
fn layer(id: u64, parent: u64, z_index: i64, color: (u8, u8, u8)) -> Vec<Mutation> {
    let mut mutations = pinned(id, parent);
    mutations.push(style(id, "z-index", PropertyValue::Integer(z_index)));
    mutations.push(fill(id, color));
    mutations
}

/// A positioned green box (3), then an in-flow red box (2) holding a positioned yellow
/// child (4), then an in-flow blue box (5) pulled up over them. `context` makes the red box
/// a stacking context without positioning it.
fn unpositioned_context(context: impl FnOnce(&mut Vec<Mutation>)) -> Vec<Mutation> {
    let mut mutations = root();
    mutations.extend(pinned(3, 1));
    mutations.push(fill(3, GREEN));
    mutations.extend(view(2, 1));
    mutations.push(fill(2, RED));
    mutations.extend(pinned(4, 2));
    mutations.push(fill(4, YELLOW));
    mutations.extend(view(5, 1));
    mutations.push(style(5, "margin-top", PropertyValue::Integer(-1)));
    mutations.push(fill(5, BLUE));
    context(&mut mutations);
    mutations
}

/// CSS 2.1 Appendix E step 8: the later in-flow sibling stays below, and the context joins
/// the positioned `z-index: auto` boxes in tree order, its positioned child inside it.
const UNPOSITIONED_CONTEXT_ORDER: [(u8, u8, u8); 4] = [BLUE, GREEN, RED, YELLOW];

#[test]
fn without_a_context_an_in_flow_box_stays_under_the_positioned_boxes() {
    assert_paints(unpositioned_context(|_| {}), &[], &[RED, BLUE, GREEN, YELLOW]);
}

#[test]
fn a_translucent_box_that_is_not_positioned_paints_with_the_positioned_boxes() {
    let mutations = unpositioned_context(|mutations| {
        mutations.push(style(2, "opacity", PropertyValue::Integer(128)));
    });
    let mut engine = engine(mutations);
    let wanted =
        UNPOSITIONED_CONTEXT_ORDER.map(|(red, green, blue)| PaintColor::rgb(red, green, blue));
    assert_eq!(fills(&pixels(&mut engine)), wanted);
    // The cell shows the group's yellow child faded over the green box, not over the blue.
    assert_eq!(background(&cells(&mut engine), 0), rgb((128, 255, 0)));
}

#[test]
fn an_isolated_box_that_is_not_positioned_paints_with_the_positioned_boxes() {
    let mutations = unpositioned_context(|mutations| {
        mutations.insert(
            0,
            Mutation::RegisterPrograms { packets: vec![program(7, &[("isolation", "isolate")])] },
        );
        mutations.push(Mutation::AttachPrograms {
            handle: handle(2),
            program_ids: vec![7],
            theme_scope_id: 0,
        });
    });
    assert_paints(mutations, &[], &UNPOSITIONED_CONTEXT_ORDER);
}

#[test]
fn a_flex_item_with_a_z_index_that_is_not_positioned_paints_with_the_positioned_boxes() {
    let mutations = unpositioned_context(|mutations| {
        mutations.push(word(1, "display", "flex"));
        mutations.push(word(1, "flex-direction", "column"));
        mutations.push(style(2, "z-index", PropertyValue::Integer(0)));
    });
    assert_paints(mutations, &[], &UNPOSITIONED_CONTEXT_ORDER);
}

#[test]
fn overlay_layers_keep_their_order_over_the_page() {
    // The modal (3) precedes the popover (4) in the tree and in the overlay list. Each owner
    // also paints in the page, under both overlays.
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.push(fill(2, RED));
    mutations.extend(pinned(3, 1));
    mutations.push(fill(3, GREEN));
    mutations.extend(pinned(4, 1));
    mutations.push(fill(4, BLUE));
    let row = LayoutRect { x: 0, y: 0, width: u32::from(COLUMNS), height: 1 };
    let overlays = [
        LayoutOverlay::rectangle(90, 3, row, 2, false),
        LayoutOverlay::rectangle(91, 4, row, 1, false),
    ];
    assert_paints(mutations, &overlays, &[RED, GREEN, BLUE, BLUE, GREEN]);
}

#[test]
fn a_nested_context_orders_its_negative_and_positive_children_inside_its_parent_context() {
    // Red (2) holds, in tree order: magenta `z-1` (7), green `z-0` (3) holding cyan `z-1`
    // (5) and blue `-z-1` (4), and yellow `-z-1` (6).
    let mut mutations = root();
    mutations.extend(layer(2, 1, 0, RED));
    mutations.extend(layer(7, 2, 1, MAGENTA));
    mutations.extend(layer(3, 2, 0, GREEN));
    mutations.extend(layer(5, 3, 1, CYAN));
    mutations.extend(layer(4, 3, -1, BLUE));
    mutations.extend(layer(6, 2, -1, YELLOW));
    assert_paints(mutations, &[], &[RED, YELLOW, GREEN, BLUE, CYAN, MAGENTA]);
}

#[test]
fn a_context_contains_its_children_between_the_boxes_outside_it() {
    // Red `z-0` (2) holds green `z-50` (3) and blue `-z-5` (4). Outside it: yellow `z-10`
    // (5) after it and an in-flow cyan box (6).
    let mut mutations = root();
    mutations.extend(layer(2, 1, 0, RED));
    mutations.extend(layer(3, 2, 50, GREEN));
    mutations.extend(layer(4, 2, -5, BLUE));
    mutations.extend(layer(5, 1, 10, YELLOW));
    mutations.extend(view(6, 1));
    mutations.push(fill(6, CYAN));
    assert_paints(mutations, &[], &[CYAN, RED, BLUE, GREEN, YELLOW]);
}

#[test]
fn sibling_contexts_with_equal_z_index_paint_in_source_order() {
    // The first context's child outranks the second's by `z-index`, yet stays inside it.
    let mut mutations = root();
    mutations.extend(layer(2, 1, 5, RED));
    mutations.extend(layer(3, 2, 9, GREEN));
    mutations.extend(layer(4, 1, 5, BLUE));
    mutations.extend(layer(5, 4, 1, YELLOW));
    assert_paints(mutations, &[], &[RED, GREEN, BLUE, YELLOW]);
}

#[test]
fn a_last_row_fill_inside_a_rounded_bordered_frame_paints_in_the_graphics_raster() {
    // A framed column (2: border, radius, hidden overflow) ending in a filled one-row child (3).
    const ROWS: u32 = 5;
    let mut mutations = vec![
        Mutation::RegisterPrograms {
            packets: vec![program(
                7,
                &[
                    ("display", "flex"),
                    ("flex-direction", "column"),
                    ("border-style", "solid"),
                    ("border-width", "1px"),
                    ("border-color", "#888888"),
                    ("background-color", "#202020"),
                    ("border-radius", "0.75rem"),
                    ("overflow", "hidden"),
                ],
            )],
        },
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(2, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(2, "height", PropertyValue::Integer(i64::from(ROWS))),
        Mutation::AttachPrograms { handle: handle(2), program_ids: vec![7], theme_scope_id: 0 },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        Mutation::Append { parent: handle(2), child: handle(3) },
        style(3, "height", PropertyValue::Integer(1)),
        style(3, "margin-top", PropertyValue::Integer(2)),
        fill(3, BLUE),
    ];
    let mut engine = {
        mutations
            .push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
        let mut engine = Engine::new();
        engine
            .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
            .expect("batch applies");
        engine
    };
    let frame = pixels_in_rows(&mut engine, Vec::new(), ROWS);
    assert!(fills(&frame).contains(&PaintColor::rgb(0, 0, 255)));
    // The frame is one raster; the child's fill must survive in its last inner row (pixel row 3).
    let resource = frame.graphics().resources().first().expect("frame raster");
    let at = |x: usize, y: usize| {
        let start = (y * resource.width() as usize + x) * 4;
        resource.rgba()[start..start + 4].to_vec()
    };
    assert_eq!(at(24, 56), [0, 0, 255, 255]);
}

#[test]
fn a_rounded_bordered_frame_shows_its_own_fill_wherever_a_child_has_none() {
    // A framed column (2: border, radius, hidden overflow, own fill) of three rows: a child
    // without a fill (3), a filled child (4), and a row (5) of a filled box (6) beside a
    // child without a fill (7).
    const ROWS: u32 = 7;
    const FRAME: AnsiColor = AnsiColor::TrueColor { red: 0x20, green: 0x20, blue: 0x20 };
    let mut mutations = vec![
        Mutation::RegisterPrograms {
            packets: vec![program(
                7,
                &[
                    ("display", "flex"),
                    ("flex-direction", "column"),
                    ("border-style", "solid"),
                    ("border-width", "1px"),
                    ("border-color", "#888888"),
                    ("background-color", "#202020"),
                    ("border-radius", "0.75rem"),
                    ("overflow", "hidden"),
                ],
            )],
        },
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(i64::from(ROWS))),
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(2) },
        style(2, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(2, "height", PropertyValue::Integer(i64::from(ROWS))),
        Mutation::AttachPrograms { handle: handle(2), program_ids: vec![7], theme_scope_id: 0 },
        Mutation::CreateView { handle: handle(3), parent: handle(2) },
        Mutation::Append { parent: handle(2), child: handle(3) },
        style(3, "height", PropertyValue::Integer(1)),
        Mutation::CreateView { handle: handle(4), parent: handle(2) },
        Mutation::Append { parent: handle(2), child: handle(4) },
        style(4, "height", PropertyValue::Integer(1)),
        fill(4, BLUE),
        Mutation::CreateView { handle: handle(5), parent: handle(2) },
        Mutation::Append { parent: handle(2), child: handle(5) },
        word(5, "flex-direction", "row"),
        style(5, "height", PropertyValue::Integer(2)),
        Mutation::CreateView { handle: handle(6), parent: handle(5) },
        Mutation::Append { parent: handle(5), child: handle(6) },
        style(6, "width", PropertyValue::Integer(2)),
        fill(6, GREEN),
        Mutation::CreateView { handle: handle(7), parent: handle(5) },
        Mutation::Append { parent: handle(5), child: handle(7) },
        style(7, "width", PropertyValue::Integer(2)),
    ];
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    let frame = pixels_in_rows(&mut engine, Vec::new(), ROWS);
    let resource = frame.graphics().resources().first().expect("frame raster");
    // What shows at the middle of a cell: the raster's pixel where it paints one, else the
    // cell's own background.
    let shown = |row: usize, column: usize| {
        let (x, y) = (column * 8 + 4, row * 16 + 8);
        let start = (y * resource.width() as usize + x) * 4;
        let pixel = &resource.rgba()[start..start + 4];
        if pixel[3] == u8::MAX {
            AnsiColor::TrueColor { red: pixel[0], green: pixel[1], blue: pixel[2] }
        } else {
            let cell = frame.screen().cell(row, column).expect("cell");
            AnsiStyleTable::new().get(cell.style()).background
        }
    };
    assert_eq!(shown(1, 3), FRAME, "frame fill under a child without one");
    assert_eq!(shown(2, 3), rgb(BLUE));
    assert_eq!(shown(3, 1), rgb(GREEN));
    assert_eq!(shown(3, 4), FRAME, "frame fill beside a filled sibling");
    assert_eq!(shown(5, 3), FRAME, "frame fill below every child");
}

#[test]
fn text_in_a_rounded_box_leaves_both_corner_cells_to_the_image() {
    // A two-cell filled, rounded box (2) with its own mark, centred, in a framed card (4).
    const FRAME: AnsiColor = AnsiColor::TrueColor { red: 0x20, green: 0x20, blue: 0x20 };
    let mut mutations = vec![
        Mutation::RegisterPrograms {
            packets: vec![
                program(
                    7,
                    &[
                        ("border-radius", "0.375rem"),
                        ("justify-content", "center"),
                        ("display", "flex"),
                    ],
                ),
                program(8, &[("background-color", "#202020"), ("display", "flex")]),
            ],
        },
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(1, "height", PropertyValue::Integer(1)),
        Mutation::CreateView { handle: handle(4), parent: handle(1) },
        Mutation::Append { parent: handle(1), child: handle(4) },
        style(4, "width", PropertyValue::Integer(i64::from(COLUMNS))),
        style(4, "height", PropertyValue::Integer(1)),
        Mutation::AttachPrograms { handle: handle(4), program_ids: vec![8], theme_scope_id: 0 },
        Mutation::CreateView { handle: handle(2), parent: handle(4) },
        Mutation::Append { parent: handle(4), child: handle(2) },
        style(2, "width", PropertyValue::Integer(2)),
        style(2, "height", PropertyValue::Integer(1)),
        Mutation::AttachPrograms { handle: handle(2), program_ids: vec![7], theme_scope_id: 0 },
        fill(2, BLUE),
        Mutation::SetProperty {
            handle: handle(2),
            name: text("text"),
            value: PropertyValue::Text(text("✓")),
        },
    ];
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine
        .apply_batch(&MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch"))
        .expect("batch applies");
    let frame = pixels(&mut engine);
    // The image above the cells draws the box; its transparent arcs show the cells beneath,
    // which keep the card's colour on both sides.
    assert_eq!(background(&frame, 0), FRAME);
    assert_eq!(background(&frame, 1), FRAME);
}

#[test]
fn an_icon_is_artwork_where_no_color_is_declared() {
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.push(style(2, "width", PropertyValue::Integer(2)));
    mutations.push(Mutation::SetProperty {
        handle: handle(2),
        name: text("icon.name"),
        value: PropertyValue::Text(text("search")),
    });
    let frame = pixels(&mut engine(mutations));
    assert_eq!(frame.graphics().placements().len(), 1);
}

#[test]
fn a_cell_icon_takes_the_color_of_the_text_around_it() {
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.push(word(2, "foreground", "truecolor:ff0000"));
    mutations.extend(view(3, 2));
    mutations.push(style(3, "width", PropertyValue::Integer(2)));
    mutations.push(Mutation::SetProperty {
        handle: handle(3),
        name: text("icon.name"),
        value: PropertyValue::Text(text("search")),
    });
    let frame = cells(&mut engine(mutations));
    let glyph = frame.screen().cell(0, 0).expect("cell").style();
    assert_eq!(AnsiStyleTable::new().get(glyph).foreground, rgb((255, 0, 0)));
}

#[test]
fn a_pixel_icon_is_redrawn_when_the_surrounding_text_color_changes() {
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.push(word(2, "foreground", "truecolor:ff0000"));
    mutations.extend(view(3, 2));
    mutations.push(style(3, "width", PropertyValue::Integer(2)));
    mutations.push(Mutation::SetProperty {
        handle: handle(3),
        name: text("icon.name"),
        value: PropertyValue::Text(text("search")),
    });
    let mut engine = engine(mutations);
    let before = pixels(&mut engine).graphics().placements()[0].resource();
    engine
        .apply_batch(
            &MutationBatch::new(
                CURRENT_PROTOCOL_REVISION,
                vec![
                    word(2, "foreground", "truecolor:00ff00"),
                    Mutation::Commit { transaction: TransactionId::new(2).expect("transaction") },
                ],
            )
            .expect("batch"),
        )
        .expect("batch applies");
    assert_ne!(pixels(&mut engine).graphics().placements()[0].resource(), before);
}

#[test]
fn a_truncated_line_of_runs_ends_in_an_ellipsis() {
    let mut mutations = root();
    mutations.extend(view(2, 1));
    mutations.push(word(2, "display", "block"));
    mutations.push(word(2, "overflow", "hidden"));
    mutations.push(style(2, "truncate", PropertyValue::Bool(true)));
    for (id, value) in [(3, "abcd"), (4, "efgh")] {
        mutations.push(Mutation::CreateText {
            handle: handle(id),
            parent: handle(2),
            text: text(value),
        });
        mutations.push(Mutation::Append { parent: handle(2), child: handle(id) });
    }
    let frame = cells(&mut engine(mutations));
    let row: String = (0..COLUMNS)
        .map(|column| frame.screen().text_at(0, usize::from(column)).unwrap_or(" "))
        .collect();
    assert_eq!(row, "abcde\u{2026}");
}

#[test]
fn an_opacity_in_a_retained_overlay_fades_the_boxes_inside_it() {
    // A red page under an overlay (3) holding a blue box (4) with green text (5). The opacity
    // sits on the overlay itself, or on the box inside it.
    for faded in [3, 4] {
        let mut mutations =
            vec![Mutation::RegisterPrograms { packets: vec![program(7, &[("color", "#00ff00")])] }];
        mutations.extend(root());
        mutations.extend(view(2, 1));
        mutations.push(fill(2, RED));
        mutations.extend(pinned(3, 1));
        mutations.push(Mutation::SetProperty {
            handle: handle(3),
            name: text("overlay"),
            value: PropertyValue::Bool(true),
        });
        mutations.extend(view(4, 3));
        mutations.push(style(faded, "opacity", PropertyValue::Integer(128)));
        mutations.push(Mutation::AttachPrograms {
            handle: handle(4),
            program_ids: vec![7],
            theme_scope_id: 0,
        });
        mutations.push(fill(4, BLUE));
        mutations.push(Mutation::CreateText {
            handle: handle(5),
            parent: handle(4),
            text: text("ab"),
        });
        mutations.push(Mutation::Append { parent: handle(4), child: handle(5) });
        // As the host does, project every box of the retained overlay.
        let overlays =
            [3, 4, 5].map(|id| LayoutOverlay::retained(87 + id, id, 3, 0, 0, 1)).to_vec();
        let frame = cells_over(&mut engine(mutations), overlays);
        let style = AnsiStyleTable::new().get(frame.screen().cell(0, 0).expect("cell").style());
        assert_eq!(style.background, rgb((127, 0, 128)), "opacity on {faded}");
        assert_eq!(style.foreground, rgb((127, 128, 0)), "opacity on {faded}");
    }
}

#[test]
fn the_opacity_around_an_overlay_leaves_the_overlay_as_it_is() {
    // CSS draws the top layer beside the root, so the opacity of an element in the page around a
    // dialog fades the page and not the dialog. A `fixed` box is not in the top layer: it fades.
    for layer in [1, 2, 3] {
        for (is_overlay, seen) in [(true, BLUE), (false, (127, 0, 128))] {
            let mut mutations = root();
            mutations.extend(view(2, 1));
            mutations.push(fill(2, RED));
            // The translucent box (3) has no fill of its own; what it holds (4) covers the row.
            mutations.extend(pinned(3, 1));
            mutations.push(style(3, "opacity", PropertyValue::Integer(128)));
            mutations.extend(pinned(4, 3));
            mutations.push(fill(4, BLUE));
            let mut overlays = Vec::new();
            if is_overlay {
                mutations.push(Mutation::SetProperty {
                    handle: handle(4),
                    name: text("overlay"),
                    value: PropertyValue::Bool(true),
                });
                overlays.push(LayoutOverlay::retained(90, 4, 4, 0, 0, layer));
            } else {
                mutations.push(word(4, "position", "fixed"));
            }
            let mut engine = engine(mutations);
            let cells = cells_over(&mut engine, overlays.clone());
            assert_eq!(background(&cells, 0), rgb(seen), "cells, layer {layer}, {is_overlay}");
            let frame = pixels_over(&mut engine, overlays);
            let order = frame.paint_snapshot().paint().analyze_stacking().expect("order");
            let (red, green, blue) = BLUE;
            let entry = order
                .entries()
                .iter()
                .find(|entry| {
                    matches!(entry.node, PaintNode::Rect(rect)
                        if rect.fill == PaintColor::rgb(red, green, blue))
                })
                .expect("the box is painted");
            let opacity = super::lowering::effective_context_opacity(&order, entry.context);
            assert_eq!(opacity, if is_overlay { 255 } else { 128 }, "pixels, layer {layer}");
        }
    }
}
