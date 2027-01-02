//! Boxes and hits of a scene laid out in pixels, assembled and patched from the commit before.

use std::sync::Arc;

use sytui_engine::{
    Engine, LayoutOverlay, LayoutOverlayAlign, LayoutOverlayRule, LayoutOverlaySide,
};
use sytui_protocol::{HostHandle, Mutation, PropertyValue};

use super::scale_tests::{Unlimited, handle, pending, property, style, text};
use super::{PreviousReceipt, apply_pending_commit};
use crate::NativeGeometryPixelBox;
use crate::config::PixelSettings;
use crate::session::worker::shape_at;
use crate::session::{CommitContext, NativeTerminal};

pub(super) const COLUMNS: u16 = 40;
pub(super) const ROWS: u16 = 10;
/// The cell of a 16 px font at a scale where no class of the spacing scale is whole cells.
pub(super) const CELL: (u32, u32) = (10, 22);

/// A length as the class compiler lowers `pixels` CSS pixels.
pub(super) fn px(pixels: u32) -> PropertyValue {
    PropertyValue::Text(text(&format!("sum({pixels},0,0,0,0,0)")))
}

/// Four `size-4` squares with `gap-0.5` in a `p-4` row.
fn squares() -> Vec<Mutation> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "direction", PropertyValue::Text(text("row"))),
        style(1, "padding-left", px(16)),
        style(1, "padding-top", px(16)),
        style(1, "column-gap", px(2)),
    ];
    for square in 2..6 {
        operations.extend([
            Mutation::CreateView { handle: handle(square), parent: handle(1) },
            style(square, "width", px(16)),
            style(square, "height", px(16)),
        ]);
    }
    operations
}

pub(super) fn terminal() -> NativeTerminal {
    terminal_with(true)
}

fn terminal_with(pixel_layout: bool) -> NativeTerminal {
    let mut terminal =
        NativeTerminal::new_injected(COLUMNS, ROWS, 4 * 1024 * 1024).expect("terminal");
    terminal
        .install_trusted_graphics_for_test(
            7,
            "kitty",
            COLUMNS,
            ROWS,
            CELL.0,
            CELL.1,
            u32::from(COLUMNS) * CELL.0,
            u32::from(ROWS) * CELL.1,
        )
        .expect("trusted evidence");
    terminal.set_pixels_for_test(PixelSettings { pixel_layout, terminal_text: false });
    terminal
}

fn context() -> CommitContext {
    let binding =
        |node| crate::TargetBinding { public_node: node, native_node: node, generation: 1 };
    CommitContext {
        columns: COLUMNS,
        rows: ROWS,
        target_bindings: Arc::new((2..7).map(binding).collect()),
        ..CommitContext::default()
    }
}

/// The node drawn at a pixel, as a mouse report in pixels asks for it.
pub(super) fn node_at(engine: &Engine, x: u32, y: u32) -> Option<HostHandle> {
    let part = |at: u32, cell: u32| {
        let offset = u8::try_from((at % cell * 2 + 1) * 128 / cell).expect("offset in a cell");
        (i64::from(at / cell), offset)
    };
    let ((column, across), (row, down)) = (part(x, CELL.0), part(y, CELL.1));
    let hit = engine.hit_test_snapshot().hit_test_within(column, row, (across, down));
    hit.expect("hit test").map(|hit| hit.target())
}

#[test]
fn a_pointer_hits_a_square_on_every_pixel_it_is_drawn_on() {
    let terminal = terminal();
    let mut engine = Engine::new();
    let none = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
    let mut first = pending(1, context(), squares());
    let applied = apply_pending_commit(
        &mut engine,
        &mut first,
        &terminal,
        None,
        none,
        &mut Unlimited,
        &mut None,
    )
    .expect("scene");
    let (event, _, authority, dispatcher, ..) = applied;
    let geometry = Arc::new(event.applied.expect("applied").geometry);
    for (x, node) in
        [(71, None), (72, Some(4)), (93, Some(4)), (94, None), (95, None), (96, Some(5))]
    {
        assert_eq!(node_at(&engine, x, 30), node.map(handle), "at pixel {x}");
    }
    let third = geometry.placements.iter().find(|placement| placement.native_node.0 == 4);
    let third = third.expect("third square");
    let expected = NativeGeometryPixelBox {
        left: 72 - third.rect.column * 10,
        top: 22 - third.rect.row * 22,
        width: 22,
        height: 22,
        cell_width: 10,
        cell_height: 22,
    };
    assert_eq!(third.pixel_box, Some(expected));

    // One CSS pixel further right: less than a cell, so most squares keep their cells.
    let previous = PreviousReceipt {
        authority: Some(&authority),
        dispatcher: dispatcher.as_ref(),
        geometry: Some((&first.context, &geometry)),
    };
    let mut moved = engine.fork_for_commit();
    let mut second = pending(2, context(), vec![style(1, "padding-left", px(17))]);
    apply_pending_commit(
        &mut moved,
        &mut second,
        &terminal,
        None,
        previous,
        &mut Unlimited,
        &mut None,
    )
    .expect("move");
    for (x, node) in [(72, None), (73, Some(4)), (94, Some(4)), (96, None), (98, Some(5))] {
        assert_eq!(node_at(&moved, x, 30), node.map(handle), "at pixel {x} after the move");
    }
}

#[test]
fn a_menu_is_hit_where_it_is_drawn_beside_its_trigger() {
    let mut operations = squares();
    operations.extend([
        Mutation::CreateView { handle: handle(6), parent: handle(1) },
        property(6, "overlay", PropertyValue::Bool(true)),
        style(6, "width", px(16)),
        style(6, "height", px(16)),
    ]);
    let below_the_third = LayoutOverlayRule::Anchored {
        anchor: 4,
        side: LayoutOverlaySide::Bottom,
        align: LayoutOverlayAlign::Start,
        offset: 0,
        cross_offset: 0,
        flip: true,
        padding: 0,
    };
    let overlays = vec![LayoutOverlay::placed(90, 6, 6, below_the_third, 1)];
    let mut commit = pending(1, CommitContext { overlays, ..context() }, operations);
    let none = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
    let mut engine = Engine::new();
    let applied = apply_pending_commit(
        &mut engine,
        &mut commit,
        &terminal(),
        None,
        none,
        &mut Unlimited,
        &mut None,
    )
    .expect("scene");
    for (x, node) in [(71, None), (72, Some(6)), (93, Some(6)), (94, None)] {
        assert_eq!(node_at(&engine, x, 60), node.map(handle), "at pixel {x}");
    }
    let geometry = applied.0.applied.expect("applied").geometry;
    let menu = geometry.placements.iter().find(|placement| placement.native_node.0 == 6);
    let menu = menu.expect("menu");
    let pixels = menu.pixel_box.expect("pixel box");
    assert_eq!((menu.rect.column * 10 + pixels.left, menu.rect.row * 22 + pixels.top), (72, 44));
}

/// Applies `operations` as the first commit of an engine.
fn first_commit(engine: &mut Engine, terminal: &NativeTerminal, operations: Vec<Mutation>) {
    let mut commit = pending(1, context(), operations);
    let none = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
    apply_pending_commit(engine, &mut commit, terminal, None, none, &mut Unlimited, &mut None)
        .expect("scene");
}

#[test]
fn a_pointer_goes_by_cells_again_once_the_pictures_are_gone() {
    let mut terminal = terminal();
    let mut engine = Engine::new();
    let none = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
    let mut first = pending(1, context(), squares());
    let applied = apply_pending_commit(
        &mut engine,
        &mut first,
        &terminal,
        None,
        none,
        &mut Unlimited,
        &mut None,
    )
    .expect("scene");
    let (event, _, authority, dispatcher, ..) = applied;
    let geometry = Arc::new(event.applied.expect("applied").geometry);

    terminal.drop_static_proof_for_test();
    let previous = PreviousReceipt {
        authority: Some(&authority),
        dispatcher: dispatcher.as_ref(),
        geometry: Some((&first.context, &geometry)),
    };
    let mut lost = engine.fork_for_commit();
    let mut second = pending(2, context(), Vec::new());
    apply_pending_commit(
        &mut lost,
        &mut second,
        &terminal,
        None,
        previous,
        &mut Unlimited,
        &mut None,
    )
    .expect("commit without pictures");

    let mut cells = Engine::new();
    first_commit(&mut cells, &terminal, squares());
    for x in 0..160 {
        assert_eq!(node_at(&lost, x, 30), node_at(&cells, x, 30), "at pixel {x}");
    }
    assert_ne!(node_at(&lost, 75, 30), node_at(&engine, 75, 30));
}

#[test]
fn the_last_pixels_of_a_row_scrolled_out_of_view_are_hit() {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(2, "height", px(48)),
        style(2, "padding-top", px(4)),
        style(2, "overflow-y", PropertyValue::Text(text("scroll"))),
        property(2, "offsetRow", PropertyValue::Integer(1)),
    ];
    for row in 3..7 {
        operations.extend([
            Mutation::CreateView { handle: handle(row), parent: handle(2) },
            style(row, "height", px(16)),
            style(row, "flex-shrink", PropertyValue::Integer(0)),
        ]);
    }
    let mut engine = Engine::new();
    first_commit(&mut engine, &terminal(), operations);
    // 4 CSS pixels of padding are 5.5 and a row is 22; one cell of 22 pixels is scrolled away.
    for (y, node) in [(0, 3), (4, 3), (6, 4), (26, 4)] {
        assert_eq!(node_at(&engine, 35, y), Some(handle(node)), "at pixel {y}");
    }
}

#[test]
fn the_pointer_has_the_shape_of_the_box_drawn_under_it() {
    let mut operations = squares();
    operations.push(style(4, "cursor", PropertyValue::Text(text("pointer"))));
    let mut engine = Engine::new();
    first_commit(&mut engine, &terminal(), operations);
    let shape = |column, offset| shape_at(&engine, (column, 1, (offset, 128)));
    // The square covers pixels 72 to 93: from the third of column 7 to the fourth of column 9.
    assert_eq!([shape(7, 40), shape(7, 60)], [Some("auto"), Some("pointer")]);
    assert_eq!([shape(9, 90), shape(9, 110)], [Some("pointer"), Some("auto")]);
}

/// A row three cells high from the top, centring a box of three rows and one of two rows that
/// holds a box of one row.
fn centred_on_half_a_row() -> Vec<Mutation> {
    let mut operations = vec![
        Mutation::CreateRoot { handle: handle(1) },
        style(1, "direction", PropertyValue::Text(text("row"))),
        style(1, "height", PropertyValue::Integer(3)),
        style(1, "align-items", PropertyValue::Text(text("center"))),
    ];
    for (node, parent, rows) in [(2, 1, 3), (3, 1, 2), (4, 3, 1)] {
        operations.extend([
            Mutation::CreateView { handle: handle(node), parent: handle(parent) },
            style(node, "width", PropertyValue::Integer(4)),
            style(node, "height", PropertyValue::Integer(rows)),
        ]);
    }
    operations
}

#[test]
fn a_box_centred_on_half_a_row_is_hit_where_it_is_drawn() {
    let terminal = terminal_with(false);
    let mut engine = Engine::new();
    let mut first = pending(1, context(), centred_on_half_a_row());
    let none = PreviousReceipt { authority: None, dispatcher: None, geometry: None };
    let applied = apply_pending_commit(
        &mut engine,
        &mut first,
        &terminal,
        None,
        none,
        &mut Unlimited,
        &mut None,
    )
    .expect("scene");
    // Rows are 22 pixels: the box is drawn from 11 to 54, and the one in it to 32.
    let hits = |engine: &Engine| [10, 11, 32, 33, 54, 55].map(|y| node_at(engine, 45, y));
    let drawn = [None, Some(4), Some(4), Some(3), Some(3), None].map(|node| node.map(handle));
    assert_eq!(hits(&engine), drawn);
    // The box beside it stands on its cells.
    assert_eq!([0, 65].map(|y| node_at(&engine, 5, y)), [Some(handle(2)); 2]);

    let (event, _, authority, dispatcher, ..) = applied;
    let geometry = Arc::new(event.applied.expect("applied").geometry);
    // By these the host tells whether a held button is still under the pointer.
    let top = |node: u64| {
        let held = geometry.placements.iter().find(|held| held.native_node.get() == node);
        held.expect("box").pixel_box.map(|pixels| pixels.top)
    };
    assert_eq!([2, 3, 4].map(top), [None, Some(11), Some(11)]);
    let previous = PreviousReceipt {
        authority: Some(&authority),
        dispatcher: dispatcher.as_ref(),
        geometry: Some((&first.context, &geometry)),
    };
    let mut grown = engine.fork_for_commit();
    let taller = vec![style(3, "height", PropertyValue::Integer(3))];
    apply_pending_commit(
        &mut grown,
        &mut pending(2, context(), taller),
        &terminal,
        None,
        previous,
        &mut Unlimited,
        &mut None,
    )
    .expect("a box that fills the row");
    let on_cells = [4, 4, 3, 3, 3, 3].map(|node| Some(handle(node)));
    assert_eq!([0, 21, 22, 33, 54, 65].map(|y| node_at(&grown, 45, y)), on_cells);
}

/// A pressable bar two rows high with a hairline `below` pixels under its top.
fn hairline(below: u32, thickness: (&str, PropertyValue)) -> Vec<Mutation> {
    vec![
        Mutation::CreateRoot { handle: handle(1) },
        Mutation::CreateView { handle: handle(2), parent: handle(1) },
        style(2, "height", px(44)),
        style(2, "width", px(100)),
        property(2, "actionable", PropertyValue::Bool(true)),
        Mutation::CreateView { handle: handle(3), parent: handle(1) },
        style(3, "position", PropertyValue::Text(text("absolute"))),
        style(3, "left", px(0)),
        style(3, "top", px(below)),
        style(3, "width", px(100)),
        style(3, thickness.0, thickness.1),
        style(3, "border-style", PropertyValue::Text(text("solid"))),
    ]
}

fn cell_hit(engine: &Engine, row: i64) -> Option<HostHandle> {
    let hit = engine.hit_test_snapshot().hit_test(2, row).expect("hit test");
    hit.map(|hit| hit.target())
}

#[test]
fn a_hairline_leaves_its_cells_to_the_bar_and_is_hit_on_its_own_pixels() {
    for thickness in [("height", px(1)), ("border-top-width", px(1))] {
        let mut engine = Engine::new();
        first_commit(&mut engine, &terminal(), hairline(43, thickness));
        // 43 CSS pixels are device pixel 59, the last but one pixel of the bar in its third row.
        assert_eq!(cell_hit(&engine, 2), Some(handle(2)));
        assert_eq!(node_at(&engine, 20, 58), Some(handle(2)));
        assert_eq!(node_at(&engine, 20, 59), Some(handle(3)));
    }
}

#[test]
fn a_hairline_is_a_whole_row_of_a_cell_layout_and_a_layer_without_height_is_nothing() {
    let mut engine = Engine::new();
    first_commit(&mut engine, &terminal_with(false), hairline(22, ("height", px(1))));
    assert_eq!(
        (cell_hit(&engine, 1), node_at(&engine, 20, 25)),
        (Some(handle(3)), Some(handle(3)))
    );

    for pixel_layout in [false, true] {
        let mut engine = Engine::new();
        first_commit(&mut engine, &terminal_with(pixel_layout), hairline(22, ("height", px(0))));
        assert_eq!(
            (cell_hit(&engine, 1), node_at(&engine, 20, 22)),
            (Some(handle(2)), Some(handle(2)))
        );
    }
}
