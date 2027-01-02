//! Lines of right-to-left blocks, in the order a browser shows them.

use std::rc::Rc;

use super::super::model::{LayoutInsets, LayoutNode};
use super::super::style::{LayoutOverflowWrap, LineMeasure, TextMeasure};
use super::super::units::LayoutUnits;
use super::super::{LayoutAdapter, LayoutRequest, LayoutResult};
use super::LayoutTextAlign;
use super::tests::{block, picture, rect, rows, solve, span, text, with_policy};

/// `node` and what is in it, right to left, with its lines at the right.
fn rtl(mut node: LayoutNode) -> LayoutNode {
    fn turn(node: &mut LayoutNode) {
        node.rtl = true;
        for child in &mut node.children {
            turn(Rc::make_mut(child));
        }
    }
    turn(&mut node);
    node.inline_flow.align = LayoutTextAlign::End;
    node
}

/// The column in the block, the row and the width of each part of a node.
fn parts_of(result: &LayoutResult, id: u64) -> Vec<(i64, u32, u32)> {
    let left = i64::from(rect(result, id).x);
    let parts = result.placements.fragments(id).expect("parts");
    parts.iter().map(|part| (left + i64::from(part.x), part.y, part.width)).collect()
}

fn lines(columns: u32, children: Vec<LayoutNode>) -> Vec<String> {
    rows(&solve(rtl(block(children)), columns), &[])
}

#[test]
fn words_of_both_directions_run_from_the_right() {
    // The letters of a right-to-left word stay in their order: a terminal turns them itself.
    assert_eq!(lines(12, vec![text(2, "שלום abc")]), ["    abc שלום"]);
    assert_eq!(lines(12, vec![text(2, "one two")]), ["     one two"]);
    assert_eq!(lines(12, vec![text(2, "one שלום two")]), ["two שלום one"]);
    // So does a number after them, which it puts on their left.
    assert_eq!(lines(12, vec![text(2, "שלום 12")]), ["     שלום 12"]);
}

#[test]
fn marks_beside_the_words_go_to_the_side_they_are_on() {
    assert_eq!(lines(12, vec![text(2, "hello.")]), ["      .hello"]);
    assert_eq!(lines(12, vec![text(2, "שלום!")]), ["       !שלום"]);
    // A bracket at the right shows the side that opens to the left.
    assert_eq!(lines(12, vec![text(2, "(שלום) ab")]), ["   ab (שלום)"]);
    assert_eq!(lines(12, vec![text(2, "(ab) שלום")]), ["   שלום (ab)"]);
}

#[test]
fn elements_follow_the_words_around_them() {
    let result = solve(
        rtl(block(vec![text(2, "שלום "), span(3, vec![text(4, "abc")]), text(5, " דג")])),
        12,
    );
    assert_eq!(rows(&result, &[]), [" דג abc שלום"]);
}

#[test]
fn a_left_to_right_sentence_keeps_its_elements_in_order() {
    let mut boxed = span(3, vec![text(4, "big")]);
    boxed.padding = LayoutInsets { left: 1, right: 2, ..LayoutInsets::default() };
    let result = solve(rtl(block(vec![text(2, "one "), boxed, text(5, " two")])), 16);
    // Its own edges stay on their sides.
    assert_eq!(rows(&result, &[]), ["  one  big   two"]);
    assert_eq!((rect(&result, 3).x, rect(&result, 3).width), (6, 6));
}

#[test]
fn a_wrapped_element_begins_at_its_right_edge() {
    let mut boxed = span(3, vec![text(4, "אב גד")]);
    boxed.padding = LayoutInsets { left: 2, right: 1, ..LayoutInsets::default() };
    let result = solve(rtl(block(vec![boxed])), 5);
    assert_eq!(rows(&result, &[]), ["  אב", "   גד"]);
    // Three columns with the right padding, then four with the left one.
    assert_eq!(parts_of(&result, 3), [(2, 0, 3), (1, 1, 4)]);
}

#[test]
fn an_element_with_other_text_between_its_words_has_a_part_for_each() {
    let children = vec![text(2, "one "), span(3, vec![text(4, "two שלום")])];
    let result = solve(rtl(block(children)), 12);
    assert_eq!(rows(&result, &[]), ["שלום one two"]);
    assert_eq!(parts_of(&result, 3), [(9, 0, 3), (0, 0, 5)]);
}

#[test]
fn a_box_between_words_and_a_line_that_does_not_fit() {
    let children = vec![text(2, "אב "), picture(3, 2, 1), text(4, " גד")];
    let result = solve(rtl(block(children)), 10);
    assert_eq!(rows(&result, &[3]), ["  גד ## אב"]);

    // It runs out of the block on the left.
    let word = with_policy(text(2, "abcdefgh"), |policy| {
        policy.overflow_wrap = LayoutOverflowWrap::Normal;
    });
    let mut outer = rtl(block(vec![word]));
    outer.margin.left = 4;
    assert_eq!(rect(&solve(outer, 10), 2).x, 2);
}

#[test]
fn lines_break_in_the_order_of_the_text() {
    assert_eq!(
        lines(9, vec![text(2, "one two "), span(3, vec![text(4, "אבג דה")])]),
        ["  one two", "   אבג דה"]
    );
}

#[test]
fn a_cut_line_ends_at_the_left() {
    let mut cut = rtl(block(vec![text(2, "אבג "), span(3, vec![text(4, "abcdefg")])]));
    cut.inline_flow.policy.truncate = true;
    assert_eq!(rows(&solve(cut.clone(), 9), &[]), ["…abcd אבג"]);
    // A blank before the ellipsis stays between it and the words.
    cut.children = vec![Rc::new(text(2, "אבג ab cdefg"))];
    assert_eq!(rows(&solve(rtl(cut), 8), &[]), ["… ab אבג"]);
}

#[test]
fn a_left_to_right_element_keeps_its_own_order() {
    let mut paragraph =
        rtl(block(vec![text(2, "אב "), span(3, vec![text(4, "12:30."), text(5, " !")])]));
    let isolated = Rc::make_mut(&mut paragraph.children[1]);
    isolated.rtl = false;
    for child in &mut isolated.children {
        Rc::make_mut(child).rtl = false;
    }
    assert_eq!(rows(&solve(paragraph, 12), &[]), [" 12:30. ! אב"]);
}

/// Letters all this wide.
#[derive(Debug)]
struct Letters(f32);

impl LineMeasure for Letters {
    fn advance(&self, text: &str) -> f32 {
        f32::from(u16::try_from(text.chars().count()).expect("a short line")) * self.0
    }

    fn key(&self) -> u64 {
        9
    }
}

/// Text with letters half a cell wide.
fn shaped(id: u64, content: &str) -> LayoutNode {
    with_letters(text(id, content), 0.5)
}

fn with_letters(mut node: LayoutNode, wide: f32) -> LayoutNode {
    node.text.as_mut().expect("text").measure = Some(TextMeasure(Rc::new(Letters(wide))));
    node
}

/// The shaped texts of a line from left to right, each with whether it runs against its element.
fn shown(block: LayoutNode, ids: std::ops::RangeInclusive<u64>) -> Vec<(String, bool)> {
    let result = solve(block, 40);
    let held: Vec<_> = ids
        .filter_map(|id| Some((rect(&result, id).x, result.placements.fragments(id)?)))
        .collect();
    let mut parts: Vec<_> = held
        .iter()
        .flat_map(|(left, parts)| parts.iter().map(move |part| (left, part)))
        .filter(|(_, part)| !part.text.is_empty())
        .map(|(left, part)| {
            let start = (left + (part.x + part.inset).cast_signed()) * 64 + part.lead;
            (start, (part.text.to_string(), part.turned))
        })
        .collect();
    parts.sort_by_key(|(start, _)| *start);
    parts.into_iter().map(|(_, part)| part).collect()
}

#[test]
fn a_left_to_right_line_turns_shaped_words_across_its_elements() {
    let bold = |id, content| span(id, vec![shaped(id + 1, content)]);
    let of = |text: &str, turned| (text.to_owned(), turned);
    // Both Hebrew words are one phrase, whatever element each is in.
    let line = block(vec![shaped(2, "a אב "), bold(3, "גד"), shaped(5, " z")]);
    assert_eq!(
        shown(line, 2..=5),
        [of("a ", false), of("גד", true), of("אב ", true), of(" z", false)]
    );
    // Numbers inside the phrase keep their own order.
    let line = block(vec![shaped(2, "אב "), bold(3, "12"), bold(5, " 34"), shaped(7, " גד")]);
    assert_eq!(
        shown(line, 2..=7),
        [of(" גד", true), of("34", false), of(" ", true), of("12", false), of("אב ", true)]
    );
    // A right-to-left element is a phrase of its own, with its marks.
    let mut turned = span(3, vec![shaped(4, "אב "), bold(5, "abc"), shaped(7, "!")]);
    turned.rtl = true;
    for child in &mut turned.children {
        Rc::make_mut(child).rtl = true;
    }
    Rc::make_mut(&mut Rc::make_mut(&mut turned.children[1]).children[0]).rtl = true;
    let line = block(vec![shaped(2, "a "), turned, shaped(8, " z")]);
    assert_eq!(
        shown(line, 2..=8),
        [of("a ", false), of("!", false), of("abc", true), of("אב ", false), of(" z", false)]
    );
}

#[test]
fn parts_narrower_than_a_cell_have_a_column_each() {
    // The number is half a cell wide and starts at 1.5, the words right of it at 2.
    let units = LayoutUnits { columns: 64, rows: 64 };
    let words = with_letters(text(2, "אב 1 גד"), 32.0);
    // A word before them keeps the line left to right.
    let line = block(vec![with_letters(text(3, "ab"), 32.0), words]);
    let request = LayoutRequest { units, ..super::tests::page(line, 12) };
    let result = LayoutAdapter::new().solve(&request).expect("layout");
    let parts = result.placements.fragments(2).expect("parts");
    let mut columns: Vec<_> = parts
        .iter()
        .map(|part| (part.x + part.inset, f64::from(part.lead) / 64.0, &*part.text))
        .collect();
    columns.sort_by_key(|(column, ..)| *column);
    let starts: Vec<_> =
        columns.iter().map(|(column, lead, text)| (f64::from(*column) + lead, *text)).collect();
    assert_eq!(starts, [(0.0, " גד"), (1.5, "1"), (2.0, "אב ")]);
    assert!(columns.windows(2).all(|pair| pair[0].0 < pair[1].0), "{columns:?}");
}

#[test]
fn a_left_to_right_line_leaves_words_in_cells_to_the_terminal() {
    let line = block(vec![text(2, "a אב "), span(3, vec![text(4, "גד")]), shaped(5, " z")]);
    assert_eq!(rows(&solve(line, 12), &[]), ["a אב גד z"]);
}

#[test]
fn shaped_words_start_where_the_ones_at_their_left_end() {
    let result = solve(rtl(block(vec![shaped(2, "אבג"), shaped(3, " abc")])), 10);
    // From the right: 1.5 cells of letters, half a cell for the blank, 1.5 cells of letters.
    let starts = |id: u64| -> Vec<(f64, String)> {
        let left = f64::from(rect(&result, id).x);
        let parts = result.placements.fragments(id).expect("parts");
        let start = |part: &super::InlineFragment| {
            left + f64::from(part.x + part.inset) + f64::from(part.lead) / 64.0
        };
        parts.iter().map(|part| (start(part), part.text.to_string())).collect()
    };
    assert_eq!(starts(2), [(8.5, "אבג".to_owned())]);
    assert_eq!(starts(3), [(8.0, " ".to_owned()), (6.5, "abc".to_owned())]);
    // Only the letters are shaped from the left.
    let shaped_from_left: Vec<bool> =
        result.placements.fragments(3).expect("parts").iter().map(|part| part.turned).collect();
    assert_eq!(shaped_from_left, [false, true]);
}
