#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! The terminal draws letters above pictures, so the cells under a box that is a picture have
//! none. Every other letter stays: those beside the box, and those where layout put a box that is
//! drawn elsewhere or smaller.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{
    AnsiColor, AnsiStyleTable, CommittedFrame, Engine, GraphicsFrameResource, NoGraphicsDeferral,
    PixelDimensions,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    StyleGradientStop, StyleGradientValue, StylePaintColor, TransactionId,
};

const WIDTH: usize = COLUMNS as usize;
const HEIGHT: usize = ROWS as usize;
/// The sizes of a cell that terminals have: the usual one, a large one and one with odd sides.
const CELLS: [(u32, u32); 3] = [(8, 16), (10, 20), (9, 21)];

fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

fn apply(engine: &mut Engine, transaction: u64, mut mutations: Vec<Mutation>) {
    let transaction = TransactionId::new(transaction).expect("transaction");
    mutations.push(Mutation::Commit { transaction });
    let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
    engine.apply_batch(&batch).expect("batch applies");
}

/// A screen full of letters that the terminal draws.
fn page(cell: (u32, u32), rest: Vec<Mutation>) -> Engine {
    let (root, letters) = (handle(1), handle(2));
    let rows: Vec<String> = (0..HEIGHT)
        .map(|row| ('a'..='z').cycle().skip(row * WIDTH).take(WIDTH).collect())
        .collect();
    let text_of = BoundedText::try_from_str(&rows.join("\n"), MAX_TEXT_BYTES).expect("text");
    let mut mutations = vec![
        Mutation::CreateRoot { handle: root },
        style(root, "width", int(i64::from(COLUMNS))),
        style(root, "height", int(i64::from(ROWS))),
        Mutation::CreateText { handle: letters, parent: root, text: text_of },
        style(letters, "width", int(i64::from(COLUMNS))),
        style(letters, "height", int(i64::from(ROWS))),
        Mutation::Append { parent: root, child: letters },
    ];
    mutations.extend(rest);
    let mut engine = Engine::new();
    engine.set_pixel_text(false);
    engine.set_cell_pixel_metrics(PixelDimensions::try_new(cell.0, cell.1).ok());
    apply(&mut engine, 1, mutations);
    engine
}

/// A box of `[left, top, width, height]` cells in `parent`.
fn place(node: u64, parent: u64, rect: [i64; 4], styles: &[(&str, &str)]) -> Vec<Mutation> {
    let (node, parent) = (handle(node), handle(parent));
    let mut mutations = vec![
        Mutation::CreateView { handle: node, parent },
        style(node, "position", text("absolute")),
    ];
    let sides = ["left", "top", "width", "height"];
    mutations.extend(sides.iter().zip(rect).map(|(side, cells)| style(node, side, int(cells))));
    mutations.extend(styles.iter().map(|(name, value)| style(node, name, text(value))));
    mutations.push(Mutation::Append { parent, child: node });
    mutations
}

/// The letters of the screen, a dot where there is none.
fn letters(frame: &CommittedFrame) -> Vec<String> {
    let glyph = |row, column| {
        let text = frame.screen().text_at(row, column).unwrap_or_default();
        text.chars().next().filter(|glyph| *glyph != ' ').unwrap_or('.')
    };
    (0..HEIGHT).map(|row| (0..WIDTH).map(|column| glyph(row, column)).collect()).collect()
}

/// How much of each cell of `cell` pixels is painted: how many of its pixels pictures change, and
/// how many one picture alone hides. A letter stays on a cell a box takes half of, so it stays
/// between two halves as well. A cell with a colour of its own is painted whole.
fn painted(frame: &CommittedFrame, cell: (u32, u32)) -> Vec<(usize, usize)> {
    let (width, height) = (WIDTH * size(cell.0), HEIGHT * size(cell.1));
    let cell_of = |x: usize, y: usize| y / size(cell.1) * WIDTH + x / size(cell.0);
    let mut changed = vec![false; width * height];
    let mut cells = vec![(0, 0); WIDTH * HEIGHT];
    let graphics = frame.graphics();
    for placement in graphics.placements() {
        let to = placement.destination();
        let Some(from) = placement.visible_destination() else { continue };
        let picture: &GraphicsFrameResource = graphics
            .resources()
            .iter()
            .find(|resource| resource.resource() == placement.resource())
            .expect("the picture of the placement");
        let mut opaque = vec![0; cells.len()];
        for y in from.y.max(0)..from.y.saturating_add_unsigned(from.height) {
            for x in from.x.max(0)..from.x.saturating_add_unsigned(from.width) {
                let at = |place: i32, start: i32, of: u32, length: u32| {
                    size(place.abs_diff(start)) * size(of) / size(length)
                };
                let column = at(x, to.x, picture.width(), to.width);
                let row = at(y, to.y, picture.height(), to.height);
                let (x, y) = (size(x.unsigned_abs()), size(y.unsigned_abs()));
                if x < width && y < height {
                    let alpha = picture.rgba()[(row * size(picture.width()) + column) * 4 + 3];
                    changed[y * width + x] |= alpha != 0;
                    opaque[cell_of(x, y)] += usize::from(alpha == u8::MAX);
                }
            }
        }
        for (cell, opaque) in cells.iter_mut().zip(opaque) {
            cell.1 = cell.1.max(opaque);
        }
    }
    for (at, _) in changed.iter().enumerate().filter(|(_, changed)| **changed) {
        cells[cell_of(at % width, at / width)].0 += 1;
    }
    let table = AnsiStyleTable::new();
    for (at, painted) in cells.iter_mut().enumerate() {
        let style = frame.screen().cell(at / WIDTH, at % WIDTH).expect("cell").style();
        if table.get(style).background != AnsiColor::Default {
            *painted = (size(cell.0) * size(cell.1), size(cell.0) * size(cell.1));
        }
    }
    cells
}

fn size(value: u32) -> usize {
    usize::try_from(value).expect("size")
}

/// What is wrong with the letters around the boxes of `frame`, if anything.
fn fault(frame: &CommittedFrame, whole: &[String], cell: (u32, u32)) -> Option<String> {
    let left = letters(frame);
    let painted = painted(frame, cell);
    for row in 0..HEIGHT {
        for column in 0..WIDTH {
            let (now, was) = (left[row].chars().nth(column), whole[row].chars().nth(column));
            let (changed, hidden) = painted[row * WIDTH + column];
            let what = match now {
                Some('.') if changed == 0 => "is missing where nothing is drawn",
                _ if now == was && hidden == size(cell.0) * size(cell.1) => "shows through a box",
                _ => continue,
            };
            return Some(format!(
                "row {row}, column {column}: a letter {what}\n{}",
                left.join("\n")
            ));
        }
    }
    None
}

/// A thin track of five cells with a fill at 18 percent, as a progress bar draws it: layout gives
/// both the whole row, and the fill is scaled and moved back to its start.
fn bar(at: (i64, i64), percent: f64) -> Vec<Mutation> {
    bar_in(1, at, percent)
}

fn bar_in(parent: u64, at: (i64, i64), percent: f64) -> Vec<Mutation> {
    let scale = format!("{} 1", percent / 100.0);
    let translate = format!("0 {} 0 0 0 0", (percent - 100.0) / 2.0);
    let fill =
        [("background", "blue"), ("scale", scale.as_str()), ("translate", translate.as_str())];
    let mut mutations = place(3, parent, [at.0, at.1, 5, 1], &[("scale", "1 0.25")]);
    mutations.extend(place(4, 3, [0, 0, 5, 1], &[("background", "red")]));
    mutations.extend(place(5, 3, [0, 0, 5, 1], &fill));
    for node in [4, 5] {
        mutations.push(style(handle(node), "radius", int(999)));
    }
    mutations
}

#[test]
fn the_letters_before_a_progress_bar_stay() {
    for cell in CELLS {
        let whole =
            letters(&kitty_frame_on(&mut page(cell, Vec::new()), cell, &NoGraphicsDeferral));
        let mut engine = page(cell, bar((12, 2), 18.0));
        for (transaction, percent) in [18.0, 1.0, 50.0, 99.0].into_iter().enumerate() {
            if transaction > 0 {
                let scale = format!("{} 1", percent / 100.0);
                let translate = format!("0 {} 0 0 0 0", (percent - 100.0) / 2.0);
                let fill = handle(5);
                let moved = vec![
                    style(fill, "scale", text(&scale)),
                    style(fill, "translate", text(&translate)),
                ];
                apply(&mut engine, u64::try_from(transaction).expect("number") + 1, moved);
            }
            let frame = kitty_frame_on(&mut engine, cell, &NoGraphicsDeferral);
            let mut expected = whole.clone();
            expected[2].replace_range(12..17, ".....");
            assert_eq!(letters(&frame), expected, "{percent}% of {cell:?}");
        }
    }
}

/// The same bar in a box that scrolls, one row further down.
#[test]
fn the_letters_before_a_progress_bar_stay_where_it_scrolls() {
    for cell in CELLS {
        let whole =
            letters(&kitty_frame_on(&mut page(cell, Vec::new()), cell, &NoGraphicsDeferral));
        let mut scene = place(6, 1, [8, 1, 16, 3], &[("overflow", "scroll")]);
        scene.extend(place(7, 6, [0, 0, 16, 9], &[]));
        scene.extend(bar_in(6, (4, 2), 18.0));
        let mut engine = page(cell, scene);
        for offset in 0..3_u8 {
            if offset > 0 {
                let name = BoundedText::try_from_str("offsetRow", MAX_TEXT_BYTES).expect("name");
                let value = int(i64::from(offset));
                let scrolled = Mutation::SetProperty { handle: handle(6), name, value };
                apply(&mut engine, u64::from(offset) + 1, vec![scrolled]);
            }
            let mut expected = whole.clone();
            expected[3 - usize::from(offset)].replace_range(12..17, ".....");
            let frame = kitty_frame_on(&mut engine, cell, &NoGraphicsDeferral);
            assert_eq!(letters(&frame), expected, "scrolled {offset} rows in {cell:?}");
        }
    }
}

#[test]
fn a_box_takes_the_letters_from_under_the_size_it_is_drawn_in() {
    let missing = |styles: &[(&str, &str)], cell: (u32, u32)| {
        let mut engine =
            page(cell, place(3, 1, [10, 1, 8, 4], &[&[("background", "blue")], styles].concat()));
        let frame = kitty_frame_on(&mut engine, cell, &NoGraphicsDeferral);
        let lines = letters(&frame);
        let gone = |(at, line): (usize, &String)| {
            line.find('.').map(|first| (at, first, line.rfind('.').expect("last") + 1))
        };
        lines.iter().enumerate().filter_map(gone).collect::<Vec<_>>()
    };
    let rows = |rows: std::ops::Range<usize>, from: usize, to: usize| {
        rows.map(|row| (row, from, to)).collect::<Vec<_>>()
    };
    for cell in CELLS {
        assert_eq!(missing(&[], cell), rows(1..5, 10, 18));
        assert_eq!(missing(&[("scale", "0.5 0.5")], cell), rows(2..4, 12, 16));
        assert_eq!(missing(&[("scale", "2 1")], cell), rows(1..5, 6, 22));
        assert_eq!(missing(&[("scale", "0 0")], cell), []);
        let half = [("scale", "0.5 1"), ("translate", "0 -25 0 0 0 0")];
        assert_eq!(missing(&half, cell), rows(1..5, 10, 14));
    }
    // 80 CSS pixels are 100 of a cell of 10 by 20, and as many of its columns as in one of 8 by 16,
    // but 105 of a cell of 9 by 21.
    let moved = [("translate", "80 0 0 0 0 0")];
    assert_eq!(missing(&moved, CELLS[0]), rows(1..5, 20, 28));
    assert_eq!(missing(&moved, CELLS[1]), rows(1..5, 20, 28));
    assert_eq!(missing(&moved, CELLS[2]), rows(1..5, 22, 30));
}

/// The pixel layer and the letters under it agree on where a box is, whatever is around it.
#[test]
fn what_is_around_a_moved_box_moves_the_picture_and_the_letters_alike() {
    let blue = ("background", "blue");
    let scenes = [
        // A box without a height is not drawn, and moves what is in it.
        [
            place(3, 1, [12, 1, 4, 0], &[("translate", "0 0 5 0 0 1")]),
            place(4, 3, [0, 0, 4, 2], &[blue]),
        ],
        // Nor is a box the one around it hides where layout put it.
        [
            place(3, 1, [4, 1, 8, 3], &[("overflow", "hidden")]),
            [
                place(4, 3, [9, 0, 6, 2], &[("translate", "0 0 -3 0 0 0")]),
                place(5, 4, [-4, 0, 4, 2], &[blue]),
            ]
            .concat(),
        ],
        // A box that was whole where layout put it is cut where it is drawn.
        [
            place(3, 1, [14, 1, 10, 3], &[("overflow", "hidden")]),
            place(4, 3, [0, 0, 6, 2], &[blue, ("scale", "2 1")]),
        ],
        // A box scaled to almost nothing leaves no pixel of what it cuts.
        [
            place(3, 1, [6, 1, 4, 3], &[("overflow", "hidden"), ("scale", "0.01 1")]),
            place(4, 3, [-4, 0, 12, 2], &[blue]),
        ],
        // A box partly out of view where layout put it shows all it holds where it is drawn.
        [
            place(3, 1, [6, -1, 7, 3], &[("overflow", "hidden"), ("translate", "0 0 7 0 0 4")]),
            place(4, 3, [5, 0, 12, 3], &[blue]),
        ],
        // The clip of a box that moves also goes with what a hidden box holds.
        [
            place(3, 1, [6, 1, 8, 2], &[("overflow", "hidden"), ("translate", "0 0 9 0 0 0")]),
            [
                place(4, 3, [3, 2, 6, 1], &[("translate", "0 0 -3 0 0 0")]),
                place(5, 4, [0, -1, 12, 1], &[blue]),
            ]
            .concat(),
        ],
        // Both are thinner than a cell, in the same one, and the inner box is outside the other.
        [
            place(3, 1, [10, 1, 7, 1], &[("overflow", "hidden"), ("scale", "2 0.18")]),
            place(4, 3, [-1, 0, 2, 1], &[blue, ("translate", "2 0 0 16 0 0")]),
        ],
    ];
    for cell in CELLS {
        let whole =
            letters(&kitty_frame_on(&mut page(cell, Vec::new()), cell, &NoGraphicsDeferral));
        for (number, scene) in scenes.iter().enumerate() {
            // Round corners make a picture of the last box.
            let drawn = if matches!(number, 1 | 5) { 5 } else { 4 };
            let mut scene = scene.concat();
            scene.push(style(handle(drawn), "radius", int(4)));
            let frame = kitty_frame_on(&mut page(cell, scene), cell, &NoGraphicsDeferral);
            assert_eq!(fault(&frame, &whole, cell), None, "scene {number} in {cell:?}");
        }
    }
}

/// Deterministic xorshift so a failing seed reproduces.
struct Random(u64);

impl Random {
    fn below(&mut self, bound: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0 % bound
    }

    fn index(&mut self, length: usize) -> usize {
        usize::try_from(self.below(u64::try_from(length).expect("length"))).expect("index")
    }

    fn between(&mut self, first: i64, last: i64) -> i64 {
        first + i64::try_from(self.below((last - first + 1).unsigned_abs())).expect("number")
    }
}

/// A `translate` or a `scale`, or what ends one.
fn motion(random: &mut Random) -> (&'static str, String) {
    let scale = |random: &mut Random| [0, 1, 18, 25, 50, 82, 95, 100, 130, 200][random.index(10)];
    if random.below(2) == 0 {
        let (x, y) = (scale(random), scale(random));
        return ("scale", format!("{} {}", f64::from(x) / 100.0, f64::from(y) / 100.0));
    }
    let numbers = [
        random.between(-20, 20),
        random.between(-3, 3) * 25,
        random.between(-3, 3),
        random.between(-20, 20),
        random.between(-3, 3) * 25,
        random.between(-3, 3),
    ];
    let used = random.below(64);
    let kept = numbers.iter().enumerate().map(|(at, number)| {
        if used >> at & 1 == 1 { number.to_string() } else { String::from("0") }
    });
    ("translate", kept.collect::<Vec<_>>().join(" "))
}

/// Boxes 3 to 7 over the letters, in one another or not. A rounded box cuts what is in it to its
/// shape, so it holds none, and no corner is as large as a cell.
const BOXES: std::ops::RangeInclusive<u64> = 3..=7;

fn boxes(random: &mut Random) -> Vec<Mutation> {
    let mut mutations = Vec::new();
    let mut parents = vec![1];
    for node in BOXES {
        let parent = parents[if random.below(2) == 0 { 0 } else { random.index(parents.len()) }];
        let rect = [
            random.between(-2, 20),
            random.between(-1, 4),
            random.between(1, 12),
            random.between(1, 4),
        ];
        let radius = if random.below(2) == 0 { 0 } else { 4 };
        if radius == 0 {
            parents.push(node);
        }
        mutations.extend(place(node, parent, rect, &[]));
        let node = handle(node);
        match random.below(4) {
            0 => {}
            1 => {
                let stop = |position, red| {
                    let color = StylePaintColor::Rgba { red, green: 90, blue: 40, alpha: 255 };
                    StyleGradientStop::new(position, color).expect("stop")
                };
                let value = StyleGradientValue::new(vec![stop(0, 20), stop(10_000, 220)]);
                let value = PropertyValue::Gradient(Some(value.expect("gradient")));
                mutations.push(style(node, "gradient", value));
            }
            _ => mutations.push(style(node, "background", text("blue"))),
        }
        mutations.push(style(node, "radius", int(radius)));
        match random.below(6) {
            0 | 1 => mutations.push(style(node, "overflow", text("hidden"))),
            2 => {
                let name = BoundedText::try_from_str("offsetRow", MAX_TEXT_BYTES).expect("name");
                let value = int(random.between(0, 2));
                mutations.push(style(node, "overflow", text("scroll")));
                mutations.push(Mutation::SetProperty { handle: node, name, value });
            }
            _ => {}
        }
        // What is in the middle of an even number of rows lifts its box by half a row.
        if random.below(2) == 0 {
            let inside = handle(node.node().get() + 10);
            mutations.extend([
                style(node, "direction", text("row")),
                style(node, "align-items", text("center")),
                Mutation::CreateView { handle: inside, parent: node },
                style(inside, "width", int(1)),
                style(inside, "height", int(1)),
                Mutation::Append { parent: node, child: inside },
            ]);
        }
        if random.below(3) != 0 {
            let (name, value) = motion(random);
            mutations.push(style(node, name, text(&value)));
        }
        if random.below(3) == 0 {
            let (name, value) = motion(random);
            mutations.push(style(node, name, text(&value)));
        }
    }
    mutations
}

/// A box drawn half a row above its cells, as around something in its middle.
fn lifted_box(motion: (&str, &str)) -> Vec<Mutation> {
    let around = [("background", "blue"), ("direction", "row"), ("align-items", "center"), motion];
    let mut mutations = place(3, 1, [4, 3, 3, 2], &around);
    mutations.extend(place(4, 3, [0, 0, 1, 1], &[("position", "relative")]));
    mutations
}

#[test]
fn a_box_half_a_row_off_takes_the_letters_it_is_drawn_over() {
    let gone = |motion| {
        let frame = kitty_frame_on(&mut page(CELL, lifted_box(motion)), CELL, &NoGraphicsDeferral);
        let taken = |line: &String| line.contains("...");
        let left = letters(&frame);
        (0..left.len()).filter(|row| taken(&left[*row])).collect::<Vec<_>>()
    };
    // A small move leaves it on part of the line above, which keeps its letters.
    assert_eq!(gone(("translate", "0 0 0 -2 0 0")), [3, 4]);
    // Half a row more, and it is drawn on the rows 2 and 3 alone.
    assert_eq!(gone(("translate", "0 0 0 -8 0 0")), [2, 3]);
}

/// Any boxes, at rest, moved and scaled, scrolled, half a row off, in one another, and after one of
/// them has moved on.
#[test]
fn a_letter_is_gone_where_a_box_is_drawn_and_nowhere_else() {
    let whole = letters(&kitty_frame(&mut page(CELL, Vec::new())));
    for seed in (1..=150_u64).chain([4050]) {
        let mut random = Random(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15));
        let cell = CELLS[random.index(3)];
        let scene = boxes(&mut random);
        let mut engine = page(cell, scene);
        for step in 0..3 {
            if step > 0 {
                let (name, value) = motion(&mut random);
                let node = handle(random.below(5) + BOXES.start());
                apply(&mut engine, step + 1, vec![style(node, name, text(&value))]);
            }
            let frame = kitty_frame_on(&mut engine, cell, &NoGraphicsDeferral);
            let fault = fault(&frame, &whole, cell);
            assert!(
                fault.is_none(),
                "seed {seed}, step {step}, {cell:?}: {}",
                fault.expect("fault")
            );
        }
    }
}
