#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! A box painted half a row off its cells is still the box layout placed: a scroll box that shows
//! all of it cuts nothing of its picture, at either edge, at rest and inside a transform.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{
    CommittedFrame, Engine, LayoutResult, LayoutViewport, NoGraphicsDeferral, PaintRect,
    PixelDimensions,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

const CELLS: [(u32, u32); 3] = [(8, 16), (10, 20), (9, 21)];
const ROOT: u64 = 1;
/// Around the scroll box.
const OUTER: u64 = 2;
const SCROLLER: u64 = 3;
/// The first line in the scroll box, and the first field.
const LINES: u64 = 10;
const FIELDS: u64 = 30;
const SCROLLER_LEFT: i64 = 2;
const SCROLLER_ROWS: i64 = 4;

fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

fn bounded(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

/// A box of `columns` by `rows` cells at the end of `parent`.
fn view(node: u64, parent: u64, (columns, rows): (i64, i64), direction: &str) -> Vec<Mutation> {
    let (node, parent) = (handle(node), handle(parent));
    vec![
        Mutation::CreateView { handle: node, parent },
        style(node, "width", int(columns)),
        style(node, "height", int(rows)),
        style(node, "flex-shrink", int(0)),
        style(node, "direction", text(direction)),
        Mutation::Append { parent, child: node },
    ]
}

/// A rounded box with a word in its middle: with two or four rows that is half a row off.
fn field(node: u64, parent: u64, size: (i64, i64)) -> Vec<Mutation> {
    let mut mutations = view(node, parent, size, "row");
    let (field, label) = (handle(node), handle(node + 1));
    mutations.extend([
        style(field, "align-items", text("center")),
        style(field, "background", text("blue")),
        style(field, "radius", int(4)),
        Mutation::CreateText { handle: label, parent: field, text: bounded("M") },
        style(label, "foreground", text("white")),
        Mutation::Append { parent: field, child: label },
    ]);
    mutations
}

/// The rows of a line in the scroll box, and those of its fields, which are in its middle.
type Line = (i64, Vec<i64>);

struct Scene {
    cell: (u32, u32),
    /// Whether words are pictures: then they, and the fields in a line, stand on half rows
    /// themselves; else a field is drawn half a row higher, around its word.
    pixel_text: bool,
    top: i64,
    lines: Vec<Line>,
    offset: i64,
    /// How far the box around the scroll box moves, and each line in it: `ch` to the right and down.
    outer: (i64, i64),
    inner: (i64, i64),
}

/// The fields as `(node, line, (columns, rows))`. Three of them fit in a line.
fn fields(lines: &[Line]) -> Vec<(u64, u64, (i64, i64))> {
    let rows = (LINES..)
        .zip(lines)
        .flat_map(|(line, (_, fields))| fields.iter().map(move |rows| (line, *rows)));
    let sized = (FIELDS..).step_by(2).zip((3..=7).cycle()).zip(rows);
    sized.map(|((node, columns), (line, rows))| (node, line, (columns, rows))).collect()
}

fn engine_of(scene: &Scene) -> Engine {
    let root = handle(ROOT);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "width", int(i64::from(COLUMNS))),
        style(root, "height", int(i64::from(ROWS))),
    ];
    let wide = i64::from(COLUMNS) - SCROLLER_LEFT;
    mutations.extend(view(OUTER, ROOT, (wide, SCROLLER_ROWS), "column"));
    mutations.extend([
        style(handle(OUTER), "position", text("absolute")),
        style(handle(OUTER), "left", int(SCROLLER_LEFT)),
        style(handle(OUTER), "top", int(scene.top)),
    ]);
    mutations.extend(view(SCROLLER, OUTER, (wide, SCROLLER_ROWS), "column"));
    mutations.push(style(handle(SCROLLER), "overflow", text("scroll")));
    for (line, (rows, _)) in (LINES..).zip(&scene.lines) {
        mutations.extend(view(line, SCROLLER, (wide, *rows), "row"));
        mutations.push(style(handle(line), "align-items", text("center")));
    }
    for (node, line, size) in fields(&scene.lines) {
        mutations.extend(field(node, line, size));
    }
    let moved = (LINES..).zip(&scene.lines).map(|(line, _)| (line, scene.inner));
    for (node, (right, down)) in moved.chain([(OUTER, scene.outer)]) {
        if (right, down) != (0, 0) {
            let value = format!("0 0 {right} 0 0 {down}");
            mutations.push(style(handle(node), "translate", text(&value)));
        }
    }
    let name = bounded("offsetRow");
    mutations.push(Mutation::SetProperty {
        handle: handle(SCROLLER),
        name,
        value: int(scene.offset),
    });
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine.set_pixel_text(scene.pixel_text);
    let metrics = PixelDimensions::try_new(scene.cell.0, scene.cell.1);
    engine.set_cell_pixel_metrics(metrics.ok());
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    engine
}

fn drawn(scene: &Scene) -> (LayoutResult, CommittedFrame) {
    let mut engine = engine_of(scene);
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
    let frame = kitty_frame_of(&mut engine, &layout, scene.cell, &NoGraphicsDeferral);
    (layout, frame)
}

fn meet(a: PaintRect, b: PaintRect) -> Option<PaintRect> {
    let along = |a: i32, width: u32, b: i32, other: u32| {
        let end = a.saturating_add_unsigned(width).min(b.saturating_add_unsigned(other));
        let start = a.max(b);
        (end > start).then(|| (start, end.abs_diff(start)))
    };
    let (x, width) = along(a.x, a.width, b.x, b.width)?;
    let (y, height) = along(a.y, a.height, b.y, b.height)?;
    Some(PaintRect::new(x, y, width, height))
}

fn by(rect: PaintRect, (x, y): (i32, i32)) -> PaintRect {
    PaintRect::new(rect.x + x, rect.y + y, rect.width, rect.height)
}

/// What `window` leaves of a box at `rect` that layout put at `at_rest`. It cuts nothing of a box it
/// shows whole, so that the half row such a box is painted off by stays. Nor does it at the sides a
/// box that layout showed whole has not moved past.
fn clip_of(rect: PaintRect, at_rest: PaintRect, window: PaintRect, screen: PaintRect) -> PaintRect {
    let edges = |rect: PaintRect| {
        let end = |start: i32, length: u32| start.saturating_add_unsigned(length);
        [rect.x, rect.y, end(rect.x, rect.width), end(rect.y, rect.height)]
    };
    let window = edges(window);
    let past = |rect: PaintRect| {
        let rect = edges(rect);
        [rect[0] < window[0], rect[1] < window[1], rect[2] > window[2], rect[3] > window[3]]
    };
    let (now, before) = (past(rect), past(at_rest).contains(&true));
    let [left, top, right, bottom] = std::array::from_fn(|side| {
        let cut = now[side] || before && now.contains(&true);
        if cut { window[side] } else { edges(screen)[side] }
    });
    PaintRect::new(left, top, right.abs_diff(left), bottom.abs_diff(top))
}

/// What is wrong with the pictures of the fields, if anything: each shows what the scroll box leaves
/// of its line and of the field.
fn fault(scene: &Scene) -> Option<String> {
    let (layout, frame) = drawn(scene);
    let (width, height) = scene.cell;
    let pixels = |rect: sytui_engine::LayoutRect| {
        let at = |cells: i32, size: u32| cells * i32::try_from(size).expect("size");
        PaintRect::new(
            at(rect.x, width),
            at(rect.y, height),
            rect.width * width,
            rect.height * height,
        )
    };
    let rect_of = |node| {
        layout
            .placements
            .all()
            .iter()
            .find(|placement| placement.id == node)
            .expect("placement")
            .rect
    };
    let moves = |(x, y): (i64, i64)| {
        let of = |by: i64| i32::try_from(by).expect("move") * i32::try_from(width).expect("size");
        (of(x), of(y))
    };
    let (outer, inner) = (moves(scene.outer), moves(scene.inner));
    let screen = PaintRect::new(0, 0, u32::from(COLUMNS) * width, u32::from(ROWS) * height);
    let window = by(pixels(rect_of(SCROLLER)), outer);
    for (node, line, _) in fields(&scene.lines) {
        // Where layout and the transforms have them; half rows paint the field off this place.
        let place = |node| by(pixels(rect_of(node)), (outer.0 + inner.0, outer.1 + inner.1));
        let (field, line) = (place(node), place(line));
        let picture = frame.graphics().placements().iter().find(|placement| {
            let to = placement.destination();
            (to.x, to.width, to.height) == (field.x, field.width, field.height)
                && to.y.abs_diff(field.y) < height
        });
        // A box on its cells is drawn by them.
        let Some(picture) = picture else { continue };
        let to = picture.destination();
        let wanted = [line, field].iter().try_fold(to, |shown, rect| {
            meet(shown, clip_of(*rect, by(*rect, (-inner.0, -inner.1)), window, screen))
        });
        let wanted = wanted.and_then(|wanted| meet(wanted, screen));
        let seen = picture.visible_destination().and_then(|seen| meet(seen, screen));
        // Only the half row it is painted off by brings it into view.
        let hidden = seen.is_none() && meet(field, window).is_none();
        if seen != wanted && !hidden {
            return Some(format!("the field {node} at {to:?} shows {seen:?}, not {wanted:?}"));
        }
    }
    None
}

/// The rows of pixels of each field's picture: the first, and the first and the number that show.
fn rows_of(scene: &Scene) -> Vec<(i32, Option<(i32, u32)>)> {
    let frame = drawn(scene).1;
    let fields = frame
        .graphics()
        .placements()
        .iter()
        .filter(|placement| placement.destination().width >= 3 * scene.cell.0);
    let rows = |placement: &sytui_engine::GraphicsFramePlacement| {
        let seen = placement.visible_destination().map(|seen| (seen.y, seen.height));
        (placement.destination().y, seen)
    };
    fields.map(rows).collect()
}

#[test]
fn a_field_lifted_half_a_row_is_whole_at_the_edges_of_a_scroll_box() {
    let rows = |offset, outer, inner| {
        let lines = vec![(2, vec![2]); 4];
        rows_of(&Scene { cell: CELL, pixel_text: false, top: 1, lines, offset, outer, inner })
    };
    // The scroll box is 16..80. Each field is painted half a row above its two rows.
    let whole = [(8, Some((8, 32))), (40, Some((40, 32)))];
    let cut = [(-8, Some((16, 8))), (24, Some((24, 32))), (56, Some((56, 24)))];
    // At rest, moved with the scroll box, and moved in it, past its right side too.
    for (outer, inner) in [((0, 0), (0, 0)), ((3, 0), (0, 0)), ((0, 0), (3, 0)), ((1, 0), (2, 0))] {
        assert_eq!(rows(0, outer, inner), whole, "{outer:?} {inner:?}");
        assert_eq!(rows(2, outer, inner), whole, "{outer:?} {inner:?}");
        assert_eq!(rows(1, outer, inner), cut, "{outer:?} {inner:?}");
    }
    // Down by a row: the scroll box with all it shows, or the lines under its edge.
    assert_eq!(rows(0, (0, 2), (0, 0)), [(24, Some((24, 32))), (56, Some((56, 32)))]);
    assert_eq!(rows(0, (0, 0), (0, 2)), [(24, Some((24, 32))), (56, Some((56, 24)))]);
    // The scroll box down by a row and its lines back up: they are where they were, under its edge, and
    // the line below is in it now.
    let back = [(8, Some((32, 8))), (40, Some((40, 32))), (72, Some((72, 24)))];
    assert_eq!(rows(0, (0, 2), (0, -2)), back);
}

#[test]
fn a_field_dropped_half_a_row_is_whole_at_the_edges_of_a_scroll_box() {
    let rows = |offset, outer, inner| {
        let lines = vec![(2, vec![2, 1]); 4];
        let scene = Scene { cell: CELL, pixel_text: true, top: 1, lines, offset, outer, inner };
        let of_one_row =
            |(_, seen): &(i32, Option<(i32, u32)>)| seen.is_none_or(|seen| seen.1 < 32);
        rows_of(&scene).into_iter().filter(of_one_row).collect::<Vec<_>>()
    };
    // The field of one row is in the middle of the two rows of its line.
    let whole = [(24, Some((24, 16))), (56, Some((56, 16)))];
    for (outer, inner) in [((0, 0), (0, 0)), ((3, 0), (0, 0)), ((0, 0), (3, 0))] {
        assert_eq!(rows(0, outer, inner), whole, "{outer:?} {inner:?}");
        assert_eq!(rows(2, outer, inner), whole, "{outer:?} {inner:?}");
    }
}

/// The pictures of a field in two boxes without a size, which move `down` by `ch`.
fn pictures_in_empty_boxes(down: [i64; 2]) -> Vec<PaintRect> {
    let root = handle(ROOT);
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "width", int(i64::from(COLUMNS))),
        style(root, "height", int(i64::from(ROWS))),
    ];
    for ((node, parent), down) in [(OUTER, ROOT), (SCROLLER, OUTER)].into_iter().zip(down) {
        mutations.extend(view(node, parent, (0, 0), "column"));
        mutations.push(style(handle(node), "translate", text(&format!("0 0 0 0 0 {down}"))));
    }
    mutations.extend(field(FIELDS, SCROLLER, (3, 3)));
    mutations.push(Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") });
    let mut engine = Engine::new();
    engine.set_pixel_text(false);
    engine.set_cell_pixel_metrics(PixelDimensions::try_new(CELL.0, CELL.1).ok());
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
    let viewport = LayoutViewport { columns: u32::from(COLUMNS), rows: u32::from(ROWS) };
    let layout = engine.layout(viewport).expect("layout");
    let frame = kitty_frame_of(&mut engine, &layout, CELL, &NoGraphicsDeferral);
    frame.graphics().placements().iter().map(|picture| picture.destination()).collect()
}

#[test]
fn a_field_in_boxes_that_move_there_and_back_is_where_layout_put_it() {
    let at_rest = pictures_in_empty_boxes([0, 0]);
    assert_ne!(at_rest, []);
    assert_eq!(pictures_in_empty_boxes([2, -2]), at_rest);
}

/// Deterministic xorshift so a failing seed reproduces.
struct Random(u64);

impl Random {
    fn between(&mut self, first: i64, last: i64) -> i64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        let count = (last - first + 1).unsigned_abs();
        first + i64::try_from(self.0 % count).expect("number")
    }

    fn scene(&mut self) -> Scene {
        let cell = CELLS[usize::try_from(self.between(0, 2)).expect("index")];
        let mut line = || {
            let rows = self.between(1, 4);
            (rows, (0..self.between(1, 3)).map(|_| self.between(1, rows)).collect())
        };
        let lines = (0..6).map(|_| line()).collect();
        let mut motion = |right: i64, down: i64| match self.between(0, 2) {
            0 => (0, 0),
            _ => (self.between(-1, right), self.between(-down, down)),
        };
        let (outer, inner) = (motion(4, 2), motion(8, 6));
        Scene {
            cell,
            pixel_text: self.between(0, 1) == 0,
            top: self.between(0, 2),
            lines,
            offset: self.between(0, 5),
            outer,
            inner,
        }
    }
}

/// Lines and fields of any rows, scrolled, at rest and moved.
#[test]
fn a_field_is_cut_by_the_edges_of_a_scroll_box_and_nothing_else() {
    for seed in 1..=150_u64 {
        let scene = Random(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15)).scene();
        let fault = fault(&scene);
        let Scene { cell, pixel_text, top, lines, offset, outer, inner } = scene;
        assert_eq!(
            fault, None,
            "seed {seed}: {cell:?}, pixels {pixel_text}, top {top}, {lines:?}, scrolled {offset}, \
             moved {outer:?} {inner:?}"
        );
    }
}
