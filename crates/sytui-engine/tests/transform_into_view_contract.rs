#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]
//! Where graphics draw the frame, a box shows where its transform puts it: one laid out off screen
//! and moved into view is drawn, whole or in part, with all that is in it, and one moved out of
//! view is not.

#[expect(dead_code, reason = "each test binary uses a subset of the helpers")]
mod graphics_transform_common;
mod handle_fixture;
mod style_fixture;
use graphics_transform_common::*;

use sytui_engine::{
    CommittedFrame, Engine, LayoutViewport, NoGraphicsDeferral, PixelDimensions, SHARED_BLOCK,
    take_visits,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, MAX_TEXT_BYTES, Mutation, MutationBatch, PropertyValue,
    TransactionId,
};

const ROOT: u64 = 1;
const SPACER: u64 = 2;
const PANEL: u64 = 3;
const LABEL: u64 = 4;

type Styles<'a> = &'a [(&'a str, PropertyValue)];
/// Where a picture is, as `(x, y, width, height)`, and its pixels.
type Picture = ((i32, i32, u32, u32), Vec<u8>);

fn int(value: i64) -> PropertyValue {
    PropertyValue::Integer(value)
}

fn view(node: u64, parent: u64, styles: Styles<'_>) -> Vec<Mutation> {
    let (node, parent) = (handle(node), handle(parent));
    let mut made = vec![
        Mutation::CreateView { handle: node, parent },
        style(node, "flex-shrink", int(0)),
        Mutation::Append { parent, child: node },
    ];
    made.extend(styles.iter().map(|(name, value)| style(node, name, value.clone())));
    made
}

fn label(node: u64, parent: u64, value: &str) -> Vec<Mutation> {
    let (node, parent) = (handle(node), handle(parent));
    let text = BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("label");
    vec![
        Mutation::CreateText { handle: node, parent, text },
        style(node, "flex-shrink", int(0)),
        Mutation::Append { parent, child: node },
    ]
}

struct Page {
    engine: Engine,
    transaction: u64,
}

impl Page {
    fn new(pixel_layout: bool, content: Vec<Mutation>) -> Self {
        let mut engine = Engine::new();
        engine.set_cell_pixel_metrics(PixelDimensions::try_new(CELL.0, CELL.1).ok());
        engine.set_pixel_text(true);
        engine.set_pixel_layout(pixel_layout);
        let mut page = Self { engine, transaction: 0 };
        let root = handle(ROOT);
        let mut mutations = vec![
            Mutation::CreateRoot { handle: root },
            style(root, "width", int(COLUMNS.into())),
            style(root, "height", int(ROWS.into())),
            style(root, "direction", text("column")),
        ];
        mutations.extend(content);
        page.apply(mutations);
        page
    }

    fn apply(&mut self, mut mutations: Vec<Mutation>) {
        self.transaction += 1;
        mutations.push(Mutation::Commit {
            transaction: TransactionId::new(self.transaction).expect("transaction"),
        });
        let batch = MutationBatch::new(CURRENT_PROTOCOL_REVISION, mutations).expect("batch");
        self.engine.apply_batch(&batch).expect("batch applies");
    }

    fn set(&mut self, node: u64, name: &str, value: &str) {
        self.apply(vec![style(handle(node), name, text(value))]);
    }

    fn frame(&mut self) -> CommittedFrame {
        let viewport = LayoutViewport { columns: COLUMNS.into(), rows: ROWS.into() };
        let layout = self.engine.layout(viewport).expect("layout");
        kitty_frame_of(&mut self.engine, &layout, CELL, &NoGraphicsDeferral)
    }
}

/// What the terminal shows of each picture, as `(x, y, width, height)`, from the top left.
fn shown(frame: &CommittedFrame) -> Vec<(i32, i32, u32, u32)> {
    let mut shown: Vec<_> = frame
        .graphics()
        .placements()
        .iter()
        .filter_map(|placement| placement.visible_destination())
        .map(|rect| (rect.x, rect.y, rect.width, rect.height))
        .collect();
    shown.sort_unstable_by_key(|rect| (rect.1, rect.0, std::cmp::Reverse(rect.2)));
    shown
}

/// Each picture that shows: its place, its size and its pixels.
fn pictures(frame: &CommittedFrame) -> Vec<Picture> {
    let plan = frame.graphics();
    let mut pictures: Vec<_> = plan
        .placements()
        .iter()
        .filter(|placement| placement.visible_destination().is_some())
        .map(|placement| {
            let held = plan.resources().iter().find(|held| held.resource() == placement.resource());
            let to = placement.destination();
            ((to.x, to.y, to.width, to.height), held.expect("resource").rgba().to_vec())
        })
        .collect();
    pictures.sort_unstable();
    pictures
}

/// A panel of eight columns and two rows with a word in it, `above` rows below the top of `parent`.
fn panel(parent: u64, above: i64, transform: &[(&str, &str)]) -> Vec<Mutation> {
    let mut made = view(SPACER, parent, &[("height", int(above)), ("width", int(1))]);
    made.extend(view(
        PANEL,
        parent,
        &[
            ("width", int(8)),
            ("height", int(2)),
            ("radius", int(8)),
            ("background", text("blue")),
            ("foreground", text("white")),
        ],
    ));
    made.extend(transform.iter().map(|(name, value)| style(handle(PANEL), name, text(value))));
    made.extend(label(LABEL, PANEL, "word"));
    made
}

#[test]
fn a_panel_laid_out_off_screen_is_drawn_where_its_transform_puts_it() {
    for pixel_layout in [false, true] {
        let mut page = Page::new(pixel_layout, panel(ROOT, 20, &[("translate", "0 0 0 0 0 0")]));
        assert_eq!(shown(&page.frame()), [], "at rest it is off screen, {pixel_layout}");
        // On its way in: its first row shows, and then all of it.
        page.set(PANEL, "translate", "0 0 0 -240 0 0");
        let (half, height) = (shown(&page.frame()), 16);
        assert_eq!(half.first(), Some(&(0, 80, 64, height)), "{half:?}, {pixel_layout}");
        page.set(PANEL, "translate", "0 0 0 -304 0 0");
        let arrived = page.frame();
        // The same panel one row down the page and moved by nothing it is not in view without:
        // what it looks like when layout has it on screen already.
        let mut near = Page::new(pixel_layout, panel(ROOT, 2, &[("translate", "0 0 0 -16 0 0")]));
        assert_eq!(pictures(&arrived), pictures(&near.frame()), "{pixel_layout}");
        assert_ne!(pictures(&arrived), []);
        // And as a page that never showed it before draws it.
        let moved = [("translate", "0 0 0 -304 0 0")];
        let fresh = Page::new(pixel_layout, panel(ROOT, 20, &moved)).frame();
        assert_eq!(pictures(&arrived), pictures(&fresh), "{pixel_layout}");
        assert_eq!(arrived.screen(), fresh.screen(), "{pixel_layout}");
        page.set(PANEL, "translate", "0 0 0 0 0 0");
        assert_eq!(shown(&page.frame()), [], "and it leaves nothing behind, {pixel_layout}");
    }
}

#[test]
fn a_panel_moved_out_of_view_shows_no_picture() {
    for pixel_layout in [false, true] {
        for out in ["0 0 0 -32 0 0", "0 -100 0 0 0 0", "0 0 0 96 0 0"] {
            let mut page = Page::new(pixel_layout, panel(ROOT, 0, &[("translate", "0 0 0 8 0 0")]));
            assert_ne!(shown(&page.frame()), []);
            page.set(PANEL, "translate", out);
            assert_eq!(shown(&page.frame()), [], "{out}, {pixel_layout}");
        }
    }
}

#[test]
fn a_box_that_grows_into_view_shows_what_has_reached_it() {
    // One row below the screen, twice as high about its centre: a row of it is above its old top.
    for pixel_layout in [false, true] {
        let grown = panel(ROOT, 6, &[("scale", "2 2")]);
        let frame = Page::new(pixel_layout, grown).frame();
        let card = shown(&frame);
        assert_eq!(card.first(), Some(&(0, 80, 96, 16)), "{card:?}, {pixel_layout}");
    }
}

#[test]
fn a_scroll_box_clips_what_moves_into_it() {
    const SCROLLER: u64 = 9;
    for pixel_layout in [false, true] {
        let size = [("width", int(20)), ("height", int(3)), ("direction", text("column"))];
        let mut content = view(SCROLLER, ROOT, &size);
        content.push(style(handle(SCROLLER), "overflow", text("scroll")));
        content.extend(panel(SCROLLER, 20, &[("translate", "0 0 0 -288 0 0")]));
        let mut page = Page::new(pixel_layout, content);
        // Two rows down in a box of three: one row of it is past the edge.
        let first = shown(&page.frame());
        assert_eq!(first.first(), Some(&(0, 32, 64, 16)), "{first:?}, {pixel_layout}");
        page.apply(vec![Mutation::SetProperty {
            handle: handle(SCROLLER),
            name: BoundedText::try_from_str("offsetRow", MAX_TEXT_BYTES).expect("name"),
            value: int(1),
        }]);
        let scrolled = shown(&page.frame());
        assert_eq!(scrolled.first(), Some(&(0, 16, 64, 32)), "it scrolls, {pixel_layout}");
    }
}

#[test]
fn a_box_follows_a_moved_parent_that_shows_nothing_itself() {
    // The parent has no height, so nothing of it is in view; its child overflows it.
    for pixel_layout in [false, true] {
        let moved = [("height", int(0)), ("translate", text("0 0 2 32 0 0"))];
        let mut content = view(5, ROOT, &moved);
        content.extend(panel(5, 0, &[]));
        content.extend([
            style(handle(5), "direction", text("column")),
            style(handle(5), "width", int(8)),
        ]);
        let frame = Page::new(pixel_layout, content).frame();
        let card = shown(&frame);
        assert_eq!(card.first(), Some(&(16, 32, 64, 32)), "{card:?}, {pixel_layout}");
    }
}

#[test]
fn a_panel_that_clips_what_it_holds_brings_it_along() {
    for pixel_layout in [false, true] {
        for overflow in ["hidden", "scroll"] {
            let clipping = |above, up: &str| {
                let mut made = panel(ROOT, above, &[("translate", up), ("overflow", overflow)]);
                made.extend(view(6, PANEL, &[("height", int(1)), ("background", text("red"))]));
                made
            };
            let far = Page::new(pixel_layout, clipping(20, "0 0 0 -304 0 0")).frame();
            let near = Page::new(pixel_layout, clipping(2, "0 0 0 -16 0 0")).frame();
            assert_eq!(pictures(&far), pictures(&near), "{overflow}, {pixel_layout}");
            assert_eq!(far.screen(), near.screen(), "{overflow}, {pixel_layout}");
            assert!(pictures(&far).len() > 1, "{overflow}, {pixel_layout}");
        }
    }
}

#[test]
fn a_panel_half_out_of_sight_at_rest_arrives_whole() {
    for pixel_layout in [false, true] {
        let clipping = |above, up: &str| {
            let mut made = panel(ROOT, above, &[("translate", up), ("overflow", "hidden")]);
            made.extend(view(6, PANEL, &[("height", int(1)), ("background", text("red"))]));
            made
        };
        // Its second row, with the red bar in it, is past the last row of the screen.
        let whole = Page::new(pixel_layout, clipping(5, "0 0 0 -64 0 0")).frame();
        let near = Page::new(pixel_layout, clipping(2, "0 0 0 -16 0 0")).frame();
        assert_eq!(pictures(&whole), pictures(&near), "{pixel_layout}");
    }
}

#[test]
fn a_panel_that_leaves_its_scroll_box_is_cut_at_the_edge_of_it() {
    const SCROLLER: u64 = 9;
    for pixel_layout in [false, true] {
        let size = [("width", int(20)), ("height", int(3)), ("direction", text("column"))];
        let mut content = view(SCROLLER, ROOT, &size);
        content.push(style(handle(SCROLLER), "overflow", text("scroll")));
        content.extend(panel(SCROLLER, 0, &[("translate", "0 0 0 0 0 0")]));
        let mut page = Page::new(pixel_layout, content);
        page.frame();
        page.set(PANEL, "translate", "0 0 0 32 0 0");
        let cut = shown(&page.frame());
        assert_eq!(cut.first(), Some(&(0, 32, 64, 16)), "{cut:?}, {pixel_layout}");
        page.set(PANEL, "translate", "0 0 0 48 0 0");
        assert_eq!(shown(&page.frame()), [], "past the edge, {pixel_layout}");
    }
}

#[test]
fn boxes_that_leave_the_flow_come_along() {
    for pixel_layout in [false, true] {
        for position in ["absolute", "fixed"] {
            let held = |above, up: &str| {
                let mut made = panel(ROOT, above, &[("translate", up)]);
                let size =
                    [("width", int(3)), ("height", int(1)), ("radius", int(8)), ("top", int(1))];
                made.extend(view(6, PANEL, &size));
                made.push(style(handle(6), "position", text(position)));
                made.push(style(handle(6), "background", text("red")));
                made
            };
            let far = Page::new(pixel_layout, held(20, "0 0 0 -304 0 0")).frame();
            let near = Page::new(pixel_layout, held(2, "0 0 0 -16 0 0")).frame();
            if position == "absolute" {
                assert_eq!(pictures(&far), pictures(&near), "{position}, {pixel_layout}");
            }
            assert!(pictures(&near).len() > 1, "{position}, {pixel_layout}");
        }
    }
}

#[test]
fn an_overlay_slides_in_from_off_screen() {
    for pixel_layout in [false, true] {
        let drawer = |top: i64, up: &str| {
            let place = [("top", int(top)), ("left", int(4)), ("width", int(8))];
            let mut made = view(5, ROOT, &place);
            made.push(Mutation::SetProperty {
                handle: handle(5),
                name: BoundedText::try_from_str("overlay", MAX_TEXT_BYTES).expect("name"),
                value: PropertyValue::Bool(true),
            });
            made.push(style(handle(5), "position", text("absolute")));
            made.push(style(handle(5), "translate", text(up)));
            made.push(style(handle(5), "overflow", text("hidden")));
            made.extend(panel(5, 0, &[]));
            made
        };
        let far = Page::new(pixel_layout, drawer(20, "0 0 0 -304 0 0")).frame();
        let near = Page::new(pixel_layout, drawer(2, "0 0 0 -16 0 0")).frame();
        assert_eq!(pictures(&far), pictures(&near), "{pixel_layout}");
        assert_eq!(far.screen(), near.screen(), "{pixel_layout}");
        assert_ne!(pictures(&far), []);
        // Partly in, and on its way out again.
        let part = Page::new(pixel_layout, drawer(20, "0 0 0 -240 0 0")).frame();
        let part = shown(&part);
        assert_eq!(part.first(), Some(&(32, 80, 64, 16)), "{part:?}, {pixel_layout}");
    }
}

#[test]
fn text_half_out_of_sight_at_rest_arrives_with_all_its_lines() {
    for pixel_layout in [false, true] {
        for overlay in [false, true] {
            let note = |top: i64, up: &str| {
                let place = [("top", int(top)), ("left", int(4)), ("width", int(8))];
                let mut made = view(5, ROOT, &place);
                made.push(Mutation::SetProperty {
                    handle: handle(5),
                    name: BoundedText::try_from_str("overlay", MAX_TEXT_BYTES).expect("name"),
                    value: PropertyValue::Bool(overlay),
                });
                made.push(style(handle(5), "position", text("absolute")));
                made.push(style(handle(5), "translate", text(up)));
                made.extend(label(6, 5, "one\ntwo\nthree\nfour"));
                made
            };
            let far = Page::new(pixel_layout, note(4, "0 0 0 -48 0 0")).frame();
            let near = Page::new(pixel_layout, note(2, "0 0 0 -16 0 0")).frame();
            assert_eq!(pictures(&far), pictures(&near), "overlay {overlay}, {pixel_layout}");
            assert_ne!(pictures(&far), [], "overlay {overlay}, {pixel_layout}");
        }
    }
}

#[test]
fn a_panel_keeps_its_picture_while_it_slides_past_the_edge() {
    for pixel_layout in [false, true] {
        let mut content = panel(ROOT, 20, &[("translate", "0 0 0 0 0 0"), ("overflow", "hidden")]);
        content.extend(view(6, PANEL, &[("height", int(1)), ("background", text("red"))]));
        let mut page = Page::new(pixel_layout, content);
        page.frame();
        // Whole cells at a time, so that text stands on the same pixels in each step.
        let held: Vec<_> = (15..=20)
            .map(|rows| {
                page.set(PANEL, "translate", &format!("0 0 0 -{} 0 0", rows * 16));
                let pictures = pictures(&page.frame());
                assert!(!pictures.is_empty(), "{rows} rows, {pixel_layout}");
                pictures.into_iter().map(|(_, pixels)| pixels).collect::<Vec<_>>()
            })
            .collect();
        for (step, pixels) in held.iter().enumerate().skip(1) {
            assert!(pixels.iter().all(|one| held[5].contains(one)), "{step}, {pixel_layout}");
        }
    }
}

/// A page of `lines` lines with the panel after them, which is at rest in a transition.
fn long_page(lines: u64, pixel_layout: bool) -> Page {
    let mut page = Page::new(pixel_layout, Vec::new());
    for first in (0..lines).step_by(500) {
        let lines = first..lines.min(first + 500);
        page.apply(lines.flat_map(|line| label(100 + line, ROOT, "line")).collect());
    }
    page.apply(panel(ROOT, 1, &[("translate", "0 0 0 0 0 0")]));
    page
}

#[test]
fn bringing_a_panel_in_costs_the_same_however_long_the_page_is() {
    for pixel_layout in [false, true] {
        let visits = [200_u32, 5_000, 20_000].map(|lines| {
            let mut page = long_page(lines.into(), pixel_layout);
            page.frame();
            let up = lines * CELL.1;
            page.set(PANEL, "translate", &format!("0 0 0 -{up} 0 0"));
            let _earlier = take_visits();
            assert!(!shown(&page.frame()).is_empty(), "{lines} lines, {pixel_layout}");
            take_visits().paint
        });
        // What it holds is looked for in the blocks of boxes it is in, which are two at most.
        for paint in visits {
            assert!(paint <= visits[0] + 2 * SHARED_BLOCK, "{visits:?}, {pixel_layout}");
        }
    }
}

#[test]
fn what_is_in_a_moved_box_is_cut_where_it_is_at_rest_beside_a_border() {
    let shown = |move_by: (&'static str, PropertyValue)| {
        let border = [
            ("border", text("truecolor:ff0000")),
            ("borderWidth", int(1)),
            ("direction", text("column")),
        ];
        let middle = [
            ("height", int(3)),
            ("overflow", text("clip")),
            ("direction", text("row")),
            ("align-items", text("center")),
        ];
        let mut made = view(10, ROOT, &border);
        made.extend(view(11, 10, &middle));
        made.extend(label(12, 11, "before"));
        let tall =
            [("position", text("relative")), ("height", int(4)), ("direction", text("column"))];
        made.extend(view(13, 11, &[&tall[..], &[move_by]].concat()));
        made.extend(label(14, 13, "one"));
        made.extend(view(15, 13, &border));
        made.extend(label(16, 15, "two"));
        made.extend(label(17, 15, "three"));
        let frame = Page::new(false, made).frame();
        let placements = frame.graphics().placements().iter();
        placements.filter_map(|placement| placement.visible_destination()).collect::<Vec<_>>()
    };
    let at_rest = shown(("left", int(-2)));
    // The box and its last line end at the clip, 15 pixels above the line of the border.
    assert_eq!(at_rest.iter().filter(|rect| rect.y + rect.height.cast_signed() == 64).count(), 2);
    assert_eq!(shown(("translate", text("-16 0 0 0 0 0"))), at_rest);
}
