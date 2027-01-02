//! Boxes whose direction is right to left, with the positions Chrome gives them.
#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

mod handle_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod promoted_text_common;
mod style_fixture;
#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod style_program_paint_common;
use style_program_paint_common::{engine_for, handle, record, text};

use sytui_engine::{
    Engine, LayoutPlacement, LayoutResult, LayoutViewport, StyleCacheNodeIdentity,
    StyleLocalVariantContext,
};
use sytui_protocol::{
    CURRENT_PROTOCOL_REVISION, Mutation, MutationBatch, PropertyValue, TransactionId,
};

type Css<'a> = &'a [(&'a str, &'a str)];
type Cells = (i32, i32, u32, u32);
/// The left edge and the width of a box.
type Span = (i32, u32);

const VIEWPORT: LayoutViewport = LayoutViewport { columns: 80, rows: 30 };
/// 40 by 4 cells.
const BOX: Css<'_> = &[("width", "320px"), ("height", "64px")];
const ROW: Css<'_> = &[("display", "flex"), ("width", "320px"), ("height", "64px")];
/// 5 by 1 cells.
const ITEM: Css<'_> = &[("width", "40px"), ("height", "16px"), ("flex-shrink", "0")];

/// Boxes with ids from 2 up, in document order. The root is a column that starts at the left.
#[derive(Default)]
struct Scene {
    operations: Vec<Mutation>,
    packets: Vec<Vec<u8>>,
    attached: Vec<(u64, [u32; 1])>,
    directions: Vec<(u64, bool)>,
}

impl Scene {
    fn add(&mut self, parent: u64, css: &[Css<'_>]) -> u64 {
        let id = u64::try_from(self.attached.len()).expect("id") + 2;
        self.operations.push(Mutation::CreateView { handle: handle(id), parent: handle(parent) });
        self.style(id, parent, css);
        id
    }

    fn text(&mut self, parent: u64, value: &str, css: &[Css<'_>]) -> u64 {
        let id = u64::try_from(self.attached.len()).expect("id") + 2;
        self.operations.push(Mutation::CreateText {
            handle: handle(id),
            parent: handle(parent),
            text: text(value),
        });
        self.style(id, parent, css);
        id
    }

    fn style(&mut self, id: u64, parent: u64, css: &[Css<'_>]) {
        let program = u32::try_from(id).expect("program") + 1000;
        self.operations.push(Mutation::Append { parent: handle(parent), child: handle(id) });
        self.packets.push(record(program, &format!("node-{id}"), &css.concat()));
        self.attached.push((id, [program]));
    }

    /// The `dir` attribute of a box.
    fn dir(&mut self, id: u64, rtl: bool) {
        self.directions.push((id, rtl));
    }

    fn build(self) -> Page {
        let mut operations = vec![
            Mutation::CreateRoot { handle: handle(1) },
            Mutation::SetStyle {
                handle: handle(1),
                name: text("flex-direction"),
                value: PropertyValue::Text(text("column")),
            },
        ];
        operations.extend(self.operations);
        let attached: Vec<(u64, &[u32])> =
            self.attached.iter().map(|(id, program)| (*id, program.as_slice())).collect();
        let mut engine =
            engine_for(self.packets, operations, &attached, VIEWPORT.columns, VIEWPORT.rows);
        let layout = engine.layout(VIEWPORT).expect("layout");
        let mut page = Page { engine, layout, transaction: 1 };
        if !self.directions.is_empty() {
            page.direct(&self.directions);
        }
        page
    }
}

struct Page {
    engine: Engine,
    layout: LayoutResult,
    transaction: u64,
}

impl Page {
    /// Replace the `dir` attributes of the page.
    fn direct(&mut self, directions: &[(u64, bool)]) {
        let evidence: Vec<_> = directions
            .iter()
            .map(|(id, rtl)| {
                let mut context = StyleLocalVariantContext::new();
                context.set_rtl(Some(*rtl));
                (StyleCacheNodeIdentity::new(*id, handle(*id).generation().get()), context)
            })
            .collect();
        self.engine.set_style_state_evidence(&evidence).expect("evidence");
        self.apply(Vec::new());
    }

    fn apply(&mut self, mut operations: Vec<Mutation>) {
        self.transaction += 1;
        let transaction = TransactionId::new(self.transaction).expect("transaction");
        operations.push(Mutation::Commit { transaction });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("batch");
        self.engine.apply_batch(&batch).expect("batch applies");
        self.layout = self.engine.layout(VIEWPORT).expect("layout");
    }

    fn placement(&self, id: u64) -> &LayoutPlacement {
        self.layout.placements.all().iter().find(|entry| entry.id == id).expect("box")
    }

    fn rect(&self, id: u64) -> Cells {
        let rect = self.placement(id).rect;
        (rect.x, rect.y, rect.width, rect.height)
    }

    fn lefts(&self, ids: &[u64]) -> Vec<i32> {
        ids.iter().map(|id| self.rect(*id).0).collect()
    }

    fn row(&mut self, row: usize) -> String {
        let columns = u16::try_from(VIEWPORT.columns).expect("columns");
        let frame = self.engine.commit_frame(columns).expect("frame");
        let cells: String = (0..usize::from(columns))
            .map(|at| frame.screen().text_at(row, at).unwrap_or(" "))
            .collect();
        cells.trim_end().to_owned()
    }
}

/// The left edges of three items in a container with `css`, in a page with `dir` `rtl` or none.
fn three(rtl: bool, css: &[Css<'_>]) -> Vec<i32> {
    let mut scene = Scene::default();
    let parent = scene.add(1, css);
    let items: Vec<u64> = (0..3).map(|_| scene.add(parent, &[ITEM])).collect();
    if rtl {
        scene.dir(parent, true);
    }
    scene.build().lefts(&items)
}

#[test]
fn a_row_starts_at_the_right_and_a_reversed_row_at_the_left() {
    let reverse: Css<'_> = &[("flex-direction", "row-reverse")];
    assert_eq!(three(false, &[ROW]), [0, 5, 10]);
    assert_eq!(three(true, &[ROW]), [35, 30, 25]);
    assert_eq!(three(false, &[ROW, reverse]), [35, 30, 25]);
    assert_eq!(three(true, &[ROW, reverse]), [0, 5, 10]);
}

#[test]
fn alignment_follows_the_direction_and_left_and_right_do_not() {
    for (justify, ltr, rtl) in [
        ("flex-start", [0, 5, 10], [35, 30, 25]),
        ("flex-end", [25, 30, 35], [10, 5, 0]),
        ("end", [25, 30, 35], [10, 5, 0]),
        ("left", [0, 5, 10], [10, 5, 0]),
        ("right", [25, 30, 35], [35, 30, 25]),
    ] {
        let css: Css<'_> = &[("justify-content", justify)];
        assert_eq!(three(false, &[ROW, css]), ltr, "{justify}");
        assert_eq!(three(true, &[ROW, css]), rtl, "{justify} right to left");
    }
    // The cross axis of a column is the inline axis.
    let column: Css<'_> = &[("flex-direction", "column")];
    assert_eq!(three(true, &[ROW, column]), [35, 35, 35]);
    assert_eq!(three(true, &[ROW, column, &[("align-items", "flex-end")]]), [0, 0, 0]);
}

#[test]
fn grid_columns_run_from_the_right() {
    let grid: Css<'_> = &[("display", "grid"), ("grid-template-columns", "80px 160px 80px")];
    assert_eq!(three(false, &[BOX, grid]), [0, 10, 30]);
    assert_eq!(three(true, &[BOX, grid]), [35, 25, 5]);
}

#[test]
fn css_direction_works_like_the_attribute_and_wins_over_it() {
    assert_eq!(three(false, &[ROW, &[("direction", "rtl")]]), [35, 30, 25]);
    assert_eq!(three(true, &[ROW, &[("direction", "ltr")]]), [0, 5, 10]);
}

#[test]
fn logical_sides_follow_the_direction_and_physical_ones_stay() {
    // Property, then the left edge and width of a child in a 40-cell block, and in a mirrored one.
    let inner: [(Css<'_>, Span, Span); 9] = [
        (&[("margin-inline-start", "16px")], (2, 38), (0, 38)),
        (&[("margin-left", "16px")], (2, 38), (2, 38)),
        (&[("margin-inline", "16px 32px")], (2, 34), (4, 34)),
        (&[("margin-inline-end", "auto"), ("width", "80px")], (0, 10), (30, 10)),
        (&[("width", "80px")], (0, 10), (30, 10)),
        (
            &[("position", "absolute"), ("inset-inline-start", "16px"), ("width", "80px")],
            (2, 10),
            (28, 10),
        ),
        (&[("position", "absolute"), ("left", "16px"), ("width", "80px")], (2, 10), (2, 10)),
        (&[("position", "absolute"), ("width", "80px")], (0, 10), (30, 10)),
        // The later one wins, whichever words it uses.
        (
            &[("margin-inline-start", "16px"), ("margin-right", "24px"), ("margin-left", "0")],
            (0, 37),
            (0, 37),
        ),
    ];
    for (css, ltr, rtl) in inner {
        for (mirrored, expected) in [(false, ltr), (true, rtl)] {
            let mut scene = Scene::default();
            let parent = scene.add(1, &[BOX, &[("display", "block"), ("position", "relative")]]);
            let child = scene.add(parent, &[&[("height", "16px")], css]);
            if mirrored {
                scene.dir(1, true);
            }
            let page = scene.build();
            // The block itself sits at the start of the root, a column.
            let left = page.rect(parent).0;
            let rect = page.rect(child);
            assert_eq!((rect.0 - left, rect.2), expected, "{css:?} mirrored: {mirrored}");
        }
    }
}

#[test]
fn padding_and_borders_move_the_content() {
    for (property, value, ltr, rtl) in [
        ("padding-inline-start", "16px", 2, 0),
        ("padding-left", "16px", 2, 2),
        ("padding-inline", "16px 32px", 2, 4),
        ("border-inline-start-width", "8px", 1, 0),
    ] {
        for (mirrored, expected) in [(false, ltr), (true, rtl)] {
            let mut scene = Scene::default();
            let parent = scene.add(
                1,
                &[
                    BOX,
                    &[
                        ("display", "block"),
                        ("border-style", "solid"),
                        ("border-width", "0"),
                        (property, value),
                    ],
                ],
            );
            let child = scene.add(parent, &[&[("height", "16px")]]);
            if mirrored {
                scene.dir(parent, true);
            }
            assert_eq!(scene.build().rect(child).0, expected, "{property} mirrored: {mirrored}");
        }
    }
}

#[test]
fn a_box_with_its_own_direction_keeps_it_inside_the_other_one() {
    let mut scene = Scene::default();
    let outer = scene.add(1, &[ROW]);
    let inner = scene.add(outer, &[&[("display", "flex"), ("width", "160px")]]);
    let items = [scene.add(inner, &[ITEM]), scene.add(inner, &[ITEM])];
    let deepest = scene.add(items[0], &[&[("margin-inline-start", "8px"), ("height", "16px")]]);
    let last = scene.add(outer, &[ITEM]);
    scene.dir(outer, true);
    scene.dir(inner, false);
    let page = scene.build();
    assert_eq!(page.lefts(&[inner, items[0], items[1], last]), [20, 20, 25, 15]);
    assert_eq!(page.rect(deepest).0, 21);
}

#[test]
fn text_starts_at_the_right_unless_it_names_a_side() {
    for (align, ltr, rtl) in [
        (None, 0, 37),
        (Some("start"), 0, 37),
        (Some("end"), 37, 0),
        (Some("left"), 0, 0),
        (Some("right"), 37, 37),
    ] {
        for (mirrored, expected) in [(false, ltr), (true, rtl)] {
            let mut scene = Scene::default();
            let align = align.map(|align| [("text-align", align)]);
            let align: Css<'_> = align.as_ref().map_or(&[], |align| align);
            let parent = scene.add(1, &[BOX, &[("display", "block")], align]);
            scene.text(parent, "abc", &[]);
            if mirrored {
                scene.dir(parent, true);
            }
            let row = scene.build().row(0);
            assert_eq!(row.find("abc"), Some(expected), "{align:?} mirrored: {mirrored}");
        }
    }
}

#[test]
fn a_row_that_scrolls_opens_at_its_right_end() {
    let mut scene = Scene::default();
    let port = scene.add(1, &[ROW, &[("overflow-x", "auto")]]);
    let items: Vec<u64> = (0..12).map(|_| scene.add(port, &[ITEM])).collect();
    scene.dir(port, true);
    let page = scene.build();
    assert_eq!(page.placement(port).scroll_offset.columns, 20, "scrollLeft 0 is the right end");
    assert_eq!(page.lefts(&items[..3]), [35, 30, 25]);
    assert_eq!(page.placement(items[8]).clipped_rect, None, "past the left edge");
}

#[test]
fn a_line_too_long_for_its_scroller_runs_out_at_the_left() {
    let mut scene = Scene::default();
    let view: Css<'_> = &[("display", "block"), ("width", "80px"), ("overflow", "auto")];
    let port = scene.add(1, &[view, &[("white-space", "nowrap")]]);
    scene.text(port, "0123456789abcdefghij", &[]);
    scene.dir(port, true);
    let mut page = scene.build();
    assert_eq!(page.placement(port).scroll_offset.columns, 10);
    assert_eq!(page.row(0), "abcdefghij", "the end of the line is at the right edge");
}

#[test]
fn the_room_for_a_scrollbar_is_at_the_end_of_the_line() {
    for (mirrored, expected) in [(false, (0, 38)), (true, (2, 38))] {
        let mut scene = Scene::default();
        let view: Css<'_> =
            &[("display", "block"), ("overflow-y", "scroll"), ("scrollbar-gutter", "stable")];
        let port = scene.add(1, &[BOX, view]);
        scene.operations.push(Mutation::SetStyle {
            handle: handle(port),
            name: text("scrollbarWidth"),
            value: PropertyValue::Integer(2),
        });
        let child = scene.add(port, &[&[("height", "16px")]]);
        if mirrored {
            scene.dir(port, true);
        }
        let rect = scene.build().rect(child);
        assert_eq!((rect.0, rect.2), expected, "mirrored: {mirrored}");
    }
}

#[test]
fn a_changed_direction_moves_every_box_below_it_and_back() {
    let mut scene = Scene::default();
    let outer = scene.add(1, &[ROW]);
    let item = scene.add(outer, &[ITEM]);
    let deep = scene.add(item, &[&[("margin-inline-start", "8px"), ("height", "16px")]]);
    let other = scene.add(outer, &[ITEM]);
    let mut page = scene.build();
    let ltr = [(0, 0, 5, 1), (1, 0, 4, 1), (5, 0, 5, 1)];
    let boxes = |page: &Page| [item, deep, other].map(|id| page.rect(id));
    assert_eq!(boxes(&page), ltr);
    page.direct(&[(outer, true)]);
    assert_eq!(boxes(&page), [(35, 0, 5, 1), (35, 0, 4, 1), (30, 0, 5, 1)]);
    page.direct(&[]);
    assert_eq!(boxes(&page), ltr);
}

#[test]
fn a_class_that_sets_the_direction_moves_the_boxes_below_when_it_arrives_and_leaves() {
    let mut scene = Scene::default();
    let outer = scene.add(1, &[ROW]);
    let item = scene.add(outer, &[ITEM]);
    let deep = scene.add(item, &[&[("margin-inline-start", "8px"), ("height", "16px")]]);
    scene.packets.push(record(2000, "direction", &[("direction", "rtl")]));
    let program = scene.attached[0].1[0];
    let mut page = scene.build();
    for (programs, expected) in [(vec![program, 2000], [35, 35]), (vec![program], [0, 1])] {
        page.apply(vec![Mutation::AttachPrograms {
            handle: handle(outer),
            program_ids: programs,
            theme_scope_id: 0,
        }]);
        assert_eq!(page.lefts(&[item, deep]), expected);
    }
}

#[test]
fn a_line_of_both_directions_is_drawn_and_hit_from_the_right() {
    let mut scene = Scene::default();
    let line = scene.add(1, &[&[("display", "block"), ("width", "96px"), ("direction", "rtl")]]);
    scene.text(line, "שלום ", &[&[("display", "inline")]]);
    let word = scene.text(line, "abc.", &[&[("display", "inline")]]);
    let mut page = scene.build();
    assert_eq!(page.row(0), "   .abc שלום");
    assert_eq!(page.rect(word), (3, 0, 4, 1));
}

#[test]
fn a_wrapped_box_opens_with_its_right_border_and_closes_with_its_left_one() {
    let mut scene = Scene::default();
    let block: Css<'_> = &[("display", "block"), ("width", "40px"), ("direction", "rtl")];
    let parent = scene.add(1, &[block]);
    let border: Css<'_> = &[
        ("display", "inline"),
        ("border-left-width", "1px"),
        ("border-right-width", "1px"),
        ("border-style", "solid"),
    ];
    let boxed = scene.add(parent, &[border]);
    scene.text(boxed, "אב גד", &[&[("display", "inline")]]);
    let mut page = scene.build();
    let rows = [page.row(0), page.row(1)];
    assert_eq!(rows.map(|row| row.replace(['│', '▕', '▏', '┃'], "|")), ["  אב|", "  |גד"]);
}

#[test]
fn text_of_its_own_box_orders_its_words_too() {
    let mut scene = Scene::default();
    let parent = scene.add(1, &[&[("display", "flex"), ("width", "96px"), ("direction", "rtl")]]);
    let label = scene.text(parent, "שלום abc.", &[]);
    let long = scene.text(1, "one two! אבג", &[&[("width", "64px"), ("direction", "rtl")]]);
    let mut page = scene.build();
    assert_eq!(page.row(0), "   .abc שלום");
    assert_eq!(page.rect(label), (3, 0, 9, 1));
    // Broken in the order of the text.
    assert_eq!([page.row(1), page.row(2)], ["!one two", "     אבג"]);
    assert_eq!(page.rect(long).3, 2);
}

#[test]
fn each_word_and_mark_of_a_right_to_left_line_keeps_its_place_in_the_source() {
    let source = "(אב) cd  !";
    let mut scene = Scene::default();
    let own = scene.text(1, source, &[&[("width", "96px"), ("direction", "rtl")]]);
    let block = scene.add(1, &[&[("display", "block"), ("width", "96px"), ("direction", "rtl")]]);
    let shared = scene.text(block, source, &[&[("display", "inline"), ("white-space", "pre")]]);
    let mut page = scene.build();
    let columns = u16::try_from(VIEWPORT.columns).expect("columns");
    let frame = page.engine.commit_frame(columns).expect("frame");
    for (row, id) in [own, shared].into_iter().enumerate() {
        let mut spans: Vec<_> = (0..12)
            .filter_map(|column| frame.screen().glyph_at(row, column))
            .filter(|glyph| glyph.source_owner() == Some(handle(id).node().get()))
            .map(sytui_engine::ScreenGlyph::source_utf16_range)
            .collect();
        spans.sort_unstable();
        // Every character is one UTF-16 unit.
        let expected: Vec<_> = (0..source.chars().count()).map(|at| (at, at + 1)).collect();
        assert_eq!(spans, expected);
    }
}

#[test]
fn a_terminal_that_turns_no_text_is_sent_the_line_a_browser_shows() {
    for (source, shown) in
        [("(אב) cd  !", "!  cd (בא)"), ("שלום abc.", ".abc םולש"), ("אב 12 גד", "דג 12 בא")]
    {
        let mut scene = Scene::default();
        scene.text(1, source, &[&[("width", "96px"), ("direction", "rtl")]]);
        let mut page = scene.build();
        let columns = u16::try_from(VIEWPORT.columns).expect("columns");
        let options = sytui_engine::FramePipelineOptions {
            sent_text: sytui_engine::SentText::AsSeen,
            ..sytui_engine::FramePipelineOptions::new(columns)
        };
        let sent = page.engine.commit_frame_with_options(options).expect("frame");
        // A control sequence ends with its first letter.
        let text: String = sent
            .ansi()
            .as_str()
            .split("\x1b[")
            .filter_map(|part| part.split_once(|end: char| end.is_ascii_alphabetic()))
            .map(|(_, text)| text)
            .collect();
        assert_eq!(text, shown, "{source}");
    }
}

/// The characters of `id` by the cell they are on, as pixels draw them on `row`.
fn drawn(page: &mut Page, id: u64, row: usize) -> Vec<(usize, String)> {
    let frame = promoted_text_common::frame(&mut page.engine);
    let mut glyphs: Vec<(usize, String)> = Vec::new();
    for column in 0..usize::from(promoted_text_common::COLUMNS) {
        let Some(glyph) = frame.screen().glyph_at(row, column) else { continue };
        let (start, end) = glyph.source_utf16_range();
        if glyph.source_owner() == Some(handle(id).node().get()) {
            glyphs.push((column, format!("{start}..{end}")));
        }
    }
    glyphs
}

#[test]
fn pixels_keep_each_letter_of_a_right_to_left_line_on_the_cells_it_is_drawn_on() {
    let mut scene = Scene::default();
    let css: Css<'_> =
        &[("width", "96px"), ("direction", "rtl"), ("font-family", "sans"), ("color", "#ffffff")];
    let own = scene.text(1, "שלום abc", &[css]);
    let mut page = scene.build();
    let starts: Vec<usize> = drawn(&mut page, own, 0)
        .iter()
        .map(|(_, range)| range.split("..").next().expect("start").parse().expect("number"))
        .collect();
    // The Latin word from the left, then the Hebrew one from its last letter to its first.
    let split = starts.iter().position(|start| *start < 5).expect("a Hebrew letter");
    assert!(split > 1 && starts[..split].is_sorted(), "{starts:?}");
    assert!(starts.len() - split > 1 && starts[split..].is_sorted_by(|a, b| a >= b), "{starts:?}");
    assert_eq!(starts.last(), Some(&0));
}
