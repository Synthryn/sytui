//! Lines worked out by hand from the CSS rules for inline formatting.

use std::cell::Cell;
use std::rc::Rc;

use super::super::model::{
    LayoutAlign, LayoutAxis, LayoutInsets, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutPosition, LayoutRect, LayoutSize,
};
use super::super::style::{
    LayoutCalc, LayoutCalcLength, LayoutCalcProperty, LayoutDisplay, LayoutOverflowWrap,
    LayoutText, LayoutTextWrap, LayoutWhiteSpace, LayoutWordBreak, LineMeasure, TextMeasure,
};
use super::super::{LayoutAdapter, LayoutCache, LayoutRequest, LayoutResult, LayoutViewport};
use super::LayoutTextAlign;

fn text(id: u64, content: &str) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.display = LayoutDisplay::Inline;
    node.text = Some(LayoutText {
        content: content.into(),
        policy: super::LayoutTextPolicy { inline: true, ..Default::default() },
        size: 1,
        measure: None,
    });
    node
}

fn with_policy(mut node: LayoutNode, edit: impl Fn(&mut super::LayoutTextPolicy)) -> LayoutNode {
    if let Some(text) = node.text.as_mut() {
        edit(&mut text.policy);
    }
    node
}

fn span(id: u64, children: Vec<LayoutNode>) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.display = LayoutDisplay::Inline;
    for child in children {
        node.push_child(child);
    }
    node
}

/// An inline-block of a fixed size that holds no text.
fn picture(id: u64, columns: u32, rows: u32) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.display = LayoutDisplay::Block;
    node.shrink_to_fit = true;
    node.width = LayoutLength::fixed(columns);
    node.height = LayoutLength::fixed(rows);
    node
}

fn block(children: Vec<LayoutNode>) -> LayoutNode {
    let mut node = LayoutNode::new(1);
    node.display = LayoutDisplay::Block;
    for child in children {
        node.push_child(child);
    }
    node
}

const VIEWPORT_ROWS: u32 = 12;

fn page(block: LayoutNode, columns: u32) -> LayoutRequest {
    let mut root = LayoutNode::new(100);
    root.push_child(block);
    LayoutRequest::new(LayoutViewport { columns, rows: VIEWPORT_ROWS }, root)
}

fn solve(block: LayoutNode, columns: u32) -> LayoutResult {
    LayoutAdapter::new().solve(&page(block, columns)).expect("layout")
}

fn rect(result: &LayoutResult, id: u64) -> LayoutRect {
    result.placements.iter().find(|placement| placement.id == id).expect("placement").rect
}

/// The text of every leaf on its cells, `#` where an atomic box is, without trailing blanks.
fn rows(result: &LayoutResult, atoms: &[u64]) -> Vec<String> {
    let mut grid: Vec<Vec<char>> = Vec::new();
    let mut put = |x: i64, y: i64, character: char| {
        let (x, y) = (usize::try_from(x).expect("column"), usize::try_from(y).expect("row"));
        if grid.len() <= y {
            grid.resize(y + 1, Vec::new());
        }
        if grid[y].len() <= x {
            grid[y].resize(x + 1, ' ');
        }
        grid[y][x] = character;
    };
    for placement in &result.placements {
        let origin = (i64::from(placement.rect.x), i64::from(placement.rect.y));
        for part in result.placements.fragments(placement.id).into_iter().flat_map(|all| &**all) {
            let left = origin.0 + i64::from(part.x + part.inset);
            for (at, character) in (0_i64..).zip(part.text.chars()) {
                put(left + at, origin.1 + i64::from(part.y), character);
            }
        }
        if atoms.contains(&placement.id) {
            for y in 0..i64::from(placement.rect.height) {
                for x in 0..i64::from(placement.rect.width) {
                    put(origin.0 + x, origin.1 + y, '#');
                }
            }
        }
    }
    grid.into_iter().map(|row| String::from_iter(row).trim_end().to_owned()).collect()
}

fn flow(columns: u32, children: Vec<LayoutNode>) -> Vec<String> {
    rows(&solve(block(children), columns), &[])
}

#[test]
fn words_of_a_run_break_as_one_text_with_its_neighbours() {
    // 14 columns hold "Read the long " but not "guide", though the emphasis starts mid-line.
    let result = solve(
        block(vec![text(2, "Read the "), span(3, vec![text(4, "long guide")]), text(5, " today.")]),
        14,
    );
    assert_eq!(rows(&result, &[]), ["Read the long", "guide today."]);
    // The emphasis is on both rows, with a part on each.
    assert_eq!(rect(&result, 3), LayoutRect { x: 0, y: 0, width: 13, height: 2 });
    let parts = result.placements.fragments(3).expect("parts");
    let boxes: Vec<_> = parts.iter().map(|part| (part.x, part.y, part.width)).collect();
    assert_eq!(boxes, [(9, 0, 4), (0, 1, 5)]);
    assert_eq!(rect(&result, 1).height, 2);
}

#[test]
fn a_word_across_a_run_border_does_not_break() {
    // "bold," is one word though its comma is outside the emphasis.
    let line = vec![text(2, "very "), span(3, vec![text(4, "bold")]), text(5, ", then")];
    assert_eq!(flow(9, line), ["very", "bold,", "then"]);
}

#[test]
fn white_space_collapses_across_run_borders() {
    // Of the spaces on both sides of a border only the first is kept, a line starts with none,
    // and a newline is a space.
    let line = vec![text(2, "  one "), span(3, vec![text(4, " two\n ")]), text(5, "  three  ")];
    assert_eq!(flow(20, line), ["one two three"]);
}

#[test]
fn preserved_white_space_keeps_newlines_and_indentation() {
    let pre = |node| with_policy(node, |policy| policy.white_space = LayoutWhiteSpace::PreWrap);
    let line = vec![pre(text(2, "  a  ")), pre(text(3, "b\n")), pre(text(4, "\n c"))];
    assert_eq!(flow(20, line), ["  a  b", "", " c"]);
}

#[test]
fn a_line_break_ends_the_line_and_one_at_the_end_adds_none() {
    let line_break =
        |id| with_policy(text(id, "\n"), |policy| policy.white_space = LayoutWhiteSpace::Pre);
    let result = solve(block(vec![text(2, "a"), line_break(3), text(4, " b"), line_break(5)]), 9);
    assert_eq!(rows(&result, &[]), ["a", "b"]);
    assert_eq!(rect(&result, 1).height, 2);
}

#[test]
fn text_that_does_not_wrap_keeps_its_words_together() {
    let nowrap = with_policy(text(3, "stay with me"), |policy| {
        policy.white_space = LayoutWhiteSpace::NoWrap;
    });
    assert_eq!(flow(14, vec![text(2, "Please "), nowrap]), ["Please", "stay with me"]);
}

#[test]
fn a_word_longer_than_the_line_breaks_after_a_separator_only_when_it_may() {
    let long = "some/long/path";
    let keeps = with_policy(text(3, long), |policy| {
        policy.overflow_wrap = LayoutOverflowWrap::Normal;
    });
    assert_eq!(flow(8, vec![text(2, "a "), keeps]), ["a", long]);
    let breaks = |policy: &mut super::LayoutTextPolicy| {
        policy.overflow_wrap = LayoutOverflowWrap::BreakWord;
    };
    // The word starts on a line of its own, then breaks after the last slash that fits.
    assert_eq!(
        flow(11, vec![text(2, "a "), with_policy(text(3, long), breaks)]),
        ["a", "some/long/", "path"]
    );
    // `break-all` fills the line it is on.
    let all = with_policy(text(3, long), |policy| policy.word_break = LayoutWordBreak::BreakAll);
    assert_eq!(flow(8, vec![text(2, "a "), all]), ["a some/l", "ong/path"]);
}

#[test]
fn a_changed_character_stays_with_the_word_it_follows() {
    // `argumentThree);` ends at column 43 of a line of 46 and the added `2` follows it.
    let code =
        "const veryLongIdentifierName = someFunction(argumentOne, argumentTwo, argumentThree);";
    let pre = |node| {
        with_policy(node, |policy| {
            policy.white_space = LayoutWhiteSpace::PreWrap;
            policy.overflow_wrap = LayoutOverflowWrap::BreakWord;
        })
    };
    let lines = flow(46, vec![pre(text(2, code)), pre(text(3, "2"))]);
    assert_eq!(
        lines.last().map(String::as_str).map(|line| line.ends_with("argumentThree);2")),
        Some(true)
    );
}

#[test]
fn text_align_places_every_line() {
    let aligned = |align| {
        let mut node = block(vec![text(2, "aaa "), span(3, vec![text(4, "bb ccccc")])]);
        node.inline_flow.align = align;
        rows(&solve(node, 10), &[])
    };
    // Lines of 6 and 5 columns leave 4 and 5; half a column goes to the right.
    assert_eq!(aligned(LayoutTextAlign::Center), ["  aaa bb", "  ccccc"]);
    assert_eq!(aligned(LayoutTextAlign::End), ["    aaa bb", "     ccccc"]);
}

#[test]
fn truncate_and_line_clamp_cut_the_line_with_an_ellipsis() {
    let line = || vec![text(2, "alpha "), span(3, vec![text(4, "beta gamma")]), text(5, " delta")];
    let cut = |edit: &dyn Fn(&mut super::LayoutInlineFlow), columns| {
        let mut node = block(line());
        edit(&mut node.inline_flow);
        rows(&solve(node, columns), &[])
    };
    assert_eq!(cut(&|flow| flow.policy.truncate = true, 9), ["alpha be\u{2026}"]);
    assert_eq!(cut(&|flow| flow.policy.truncate = true, 40), ["alpha beta gamma delta"]);
    assert_eq!(cut(&|flow| flow.policy.line_clamp = Some(2), 7), ["alpha", "beta\u{2026}"]);
    let ascii = |flow: &mut super::LayoutInlineFlow| {
        flow.policy.truncate = true;
        flow.ascii = true;
    };
    assert_eq!(cut(&ascii, 9), ["alpha..."]);
}

#[test]
fn balanced_lines_are_about_as_long() {
    let mut node = block(vec![text(2, "one two "), text(3, "three four five")]);
    // 20 columns would hold "one two three four" and leave "five" alone.
    node.inline_flow.policy.wrap = LayoutTextWrap::Balance;
    assert_eq!(rows(&solve(node, 20), &[]), ["one two three", "four five"]);
}

#[test]
fn an_atomic_box_is_one_unbreakable_piece() {
    // "ab " and a box of 4 columns fill 7 of 8; "cd" opens the next line. A box without text
    // stands on the line, so the text is beside its last row.
    let children = vec![text(2, "ab "), picture(3, 4, 2), text(4, " cd")];
    let result = solve(block(children), 8);
    assert_eq!(rows(&result, &[3]), ["   ####", "ab ####", "cd"]);
}

#[test]
fn an_atomic_box_wider_than_the_line_gets_its_width() {
    let mut inner = picture(3, 0, 0);
    inner.width = LayoutLength::Auto;
    inner.height = LayoutLength::Auto;
    inner.push_child(text(4, "one two three"));
    let result = solve(block(vec![text(2, "x "), inner]), 8);
    // It wraps inside itself: "one two" and "three".
    assert_eq!(rect(&result, 3), LayoutRect { x: 0, y: 1, width: 8, height: 2 });
}

#[test]
fn edges_open_on_the_first_line_and_close_on_the_last() {
    let mut code = span(3, vec![text(4, "x y")]);
    code.padding = LayoutInsets { top: 0, right: 1, bottom: 0, left: 1 };
    let result = solve(block(vec![text(2, "a "), code, text(5, "b")]), 5);
    // "a", a cell of padding, "x" / "y", a cell of padding, "b".
    assert_eq!(rows(&result, &[]), ["a  x", "y b"]);
    let parts = result.placements.fragments(3).expect("parts");
    let boxes: Vec<_> = parts.iter().map(|part| (part.x, part.y, part.width)).collect();
    assert_eq!(boxes, [(2, 0, 2), (0, 1, 2)]);
}

#[test]
fn wide_combining_and_right_to_left_text_keep_their_cells() {
    // Each ideograph takes two columns and may end a line; the accent takes none.
    let result =
        solve(block(vec![text(2, "e\u{301} "), text(3, "\u{6f22}\u{5b57}"), text(4, "z")]), 5);
    let parts = |id| {
        let parts = result.placements.fragments(id).expect("parts");
        parts.iter().map(|part| (part.width, &*part.text)).collect::<Vec<_>>()
    };
    assert_eq!(parts(2), [(2, "e\u{301} ")]);
    assert_eq!(parts(3), [(2, "\u{6f22}"), (2, "\u{5b57}")]);
    assert_eq!(rect(&result, 4), LayoutRect { x: 2, y: 1, width: 1, height: 1 });
    let hebrew = "\u{5e9}\u{5dc}\u{5d5}\u{5dd}";
    assert_eq!(flow(5, vec![text(2, hebrew), text(3, " a")]), [hebrew, "a"]);
}

#[test]
fn a_tab_stops_at_the_columns_of_the_line() {
    let pre = |node| with_policy(node, |policy| policy.white_space = LayoutWhiteSpace::Pre);
    let result = solve(block(vec![pre(text(2, "abc")), pre(text(3, "\t")), pre(text(4, "x"))]), 20);
    let stop = i32::try_from(crate::default_unicode_profile().tab_size).expect("tab size");
    assert_eq!(rect(&result, 4).x, 3 / stop * stop + stop);
}

#[test]
fn tall_text_makes_its_line_taller_and_shares_the_last_row() {
    let mut tall = text(3, "BIG");
    if let Some(text) = tall.text.as_mut() {
        text.size = 2;
    }
    let result = solve(block(vec![text(2, "a "), tall, text(4, " b")]), 12);
    assert_eq!(rect(&result, 1).height, 2);
    assert_eq!(rect(&result, 3), LayoutRect { x: 2, y: 0, width: 6, height: 2 });
    assert_eq!((rect(&result, 2).y, rect(&result, 4).y), (1, 1));
}

/// Shaped text whose every character is `0.6` cells wide.
#[derive(Debug)]
struct Narrow;

impl LineMeasure for Narrow {
    fn advance(&self, text: &str) -> f32 {
        text.chars().map(|_| 0.6).sum()
    }

    fn key(&self) -> u64 {
        7
    }
}

#[test]
fn shaped_runs_follow_each_other_without_gaps() {
    let shaped = |id, content| {
        let mut node = text(id, content);
        if let Some(text) = node.text.as_mut() {
            text.measure = Some(TextMeasure(Rc::new(Narrow)));
        }
        node
    };
    let result = solve(block(vec![shaped(2, "abc"), shaped(3, "d"), shaped(4, "ef")]), 20);
    // Exact starts 0, 1.8 and 2.4: the boxes start on the nearest free cell, the text exactly.
    let exact = |id| {
        let part = &result.placements.fragments(id).expect("parts")[0];
        f64::from(rect(&result, id).x) + f64::from(part.lead) / 64.0
    };
    assert!((exact(3) - 1.8).abs() < 0.01 && (exact(4) - 2.4).abs() < 0.01);
}

#[test]
fn items_of_a_flex_container_do_not_flow() {
    let mut node = block(vec![text(2, "one two"), text(3, "three")]);
    node.display = LayoutDisplay::Flex;
    node.direction = super::super::LayoutAxis::Row;
    let result = solve(node, 9);
    assert!(result.placements.fragments(2).is_none());
    assert_eq!(rect(&result, 3).y, 0, "an item stays beside the one before it");
}

#[test]
fn a_block_between_inline_content_splits_it() {
    let mut child = LayoutNode::new(3);
    child.display = LayoutDisplay::Block;
    child.height = LayoutLength::fixed(1);
    let mut badge = LayoutNode::new(6);
    badge.position = LayoutPosition::Absolute;
    let result = solve(block(vec![text(2, "a "), badge, text(4, "b"), child, text(5, "c")]), 9);
    assert_eq!(rows(&result, &[3]), ["a b", "#########"]);
    // Text alone in what is left has the block's width to itself.
    assert_eq!(rect(&result, 5), LayoutRect { x: 0, y: 2, width: 9, height: 1 });
}

#[test]
fn a_moved_or_kept_line_keeps_its_parts() {
    let page = |words: &str, height: u32| {
        let mut root = LayoutNode::new(100);
        root.width = LayoutLength::fixed(14);
        let mut head = LayoutNode::new(50);
        head.height = LayoutLength::fixed(height);
        root.push_child(head);
        root.push_child(block(vec![text(2, "Read the "), span(3, vec![text(4, words)])]));
        LayoutRequest::new(LayoutViewport { columns: 14, rows: VIEWPORT_ROWS }, root)
    };
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    adapter.solve_incremental(&page("long guide", 1), &mut cache, &[100]).expect("first");
    for (words, height, dirty) in [("long guide", 3, 50), ("long guide today", 3, 4)] {
        let request = page(words, height);
        let kept = adapter.solve_incremental(&request, &mut cache, &[dirty]).expect("next");
        assert_eq!(kept, LayoutAdapter::new().solve(&request).expect("fresh"));
    }
}

/// A box three rows tall with `lines` of text in it, on the line with "a".
fn beside(lines: &str, edit: impl Fn(&mut LayoutNode)) -> (LayoutRect, LayoutRect) {
    let mut button = LayoutNode::new(3);
    button.display = LayoutDisplay::Flex;
    button.shrink_to_fit = true;
    button.direction = LayoutAxis::Row;
    button.align = LayoutAlign::Center;
    button.height = LayoutLength::fixed(3);
    button.push_child(with_policy(text(4, lines), |policy| {
        policy.white_space = LayoutWhiteSpace::Pre;
    }));
    edit(&mut button);
    let result = solve(block(vec![text(2, "a"), button]), 20);
    (rect(&result, 2), rect(&result, 3))
}

#[test]
fn text_stands_on_the_line_of_the_text_in_the_box_beside_it() {
    // A row of padding above and below the label: "a" is on the label's row.
    let (letter, button) = beside("ok", |_| {});
    assert_eq!((letter.y, button.y), (1, 0));
    // An inline block's text starts at its top, and its last line has the baseline.
    let inline_block = |node: &mut LayoutNode| node.display = LayoutDisplay::Block;
    assert_eq!(beside("ok", inline_block).0.y, 0);
    assert_eq!(beside("ok\nok", inline_block).0.y, 1);
    // One that clips stands on its bottom edge.
    let clips = |node: &mut LayoutNode| {
        node.display = LayoutDisplay::Block;
        node.overflow = LayoutOverflow::Hidden;
    };
    assert_eq!(beside("ok", clips).0.y, 2);
}

#[test]
fn a_line_that_does_not_wrap_is_as_wide_as_its_text_in_a_box_that_scrolls_sideways() {
    let mut line = block(vec![
        with_policy(text(2, "aaaa bbbb "), |policy| policy.white_space = LayoutWhiteSpace::NoWrap),
        span(
            3,
            vec![with_policy(text(4, "cccc dddd"), |policy| {
                policy.white_space = LayoutWhiteSpace::NoWrap;
            })],
        ),
    ]);
    line.inline_flow.policy.white_space = LayoutWhiteSpace::NoWrap;
    let mut scroller = LayoutNode::new(50);
    scroller.display = LayoutDisplay::Block;
    scroller.width = LayoutLength::fixed(12);
    scroller.overflow = LayoutOverflow::Scroll;
    scroller.push_child(line);
    let result = solve(scroller, 40);
    // 10 columns, then 9: the last starts inside the 12 columns of the box and ends past them.
    let last = rect(&result, 4);
    assert_eq!((last.x, last.width, last.height), (10, 9, 1));
    let scroller = result.placements.iter().find(|placement| placement.id == 50).expect("scroller");
    assert_eq!(scroller.scroll_extent.width, 19);
}

#[test]
fn a_word_no_line_holds_shows_past_the_block_it_is_in() {
    let content = |wrap: LayoutOverflowWrap, truncate: bool| {
        let only = with_policy(text(2, "abcdefgh ok"), |policy| {
            policy.overflow_wrap = wrap;
            policy.truncate = truncate;
        });
        let result = solve(block(vec![only]), 5);
        let placed = result.placements.iter().find(|placement| placement.id == 2).expect("text");
        assert_eq!(placed.rect.width, 5);
        placed.content_rect.width
    };
    // `overflow-wrap: normal` leaves the word whole, 8 columns in a block of 5.
    assert_eq!(content(LayoutOverflowWrap::Normal, false), 8);
    assert_eq!(content(LayoutOverflowWrap::BreakWord, false), 5);
    // `truncate` cuts the line inside the block.
    assert_eq!(content(LayoutOverflowWrap::Normal, true), 5);
}

#[test]
fn text_left_alone_in_its_block_loses_the_lines_it_shared() {
    let kept = Rc::new(text(4, "tails one two"));
    let request = |bold: bool| {
        let mut only = block(if bold { vec![span(2, vec![text(3, "bold ")])] } else { Vec::new() });
        only.children.push(Rc::clone(&kept));
        page(only, 10)
    };
    let (adapter, mut cache) = (LayoutAdapter::new(), LayoutCache::new());
    let shared = adapter.solve_incremental(&request(true), &mut cache, &[]).expect("first");
    assert!(shared.placements.fragments(4).is_some());
    // "tails" stood behind "bold": the same box, on other cells than alone.
    let alone = adapter.solve_incremental(&request(false), &mut cache, &[1]).expect("removed");
    assert_eq!(rect(&alone, 4), rect(&shared, 4));
    assert!(alone.placements.fragments(4).is_none());
}

/// Counts the letters it is asked to measure.
#[derive(Debug, Default)]
struct Counting(Cell<usize>);

impl LineMeasure for Counting {
    fn advance(&self, text: &str) -> f32 {
        self.0.set(self.0.get() + text.len());
        text.chars().map(|_| 1.0).sum()
    }

    fn key(&self) -> u64 {
        8
    }
}

#[test]
fn a_long_line_is_measured_in_proportion_to_its_words() {
    let measured = |words: usize| {
        let counting = Rc::new(Counting::default());
        let mut long = text(2, &"word ".repeat(words));
        if let Some(text) = long.text.as_mut() {
            text.measure = Some(TextMeasure(Rc::<Counting>::clone(&counting)));
        }
        // Wide enough for all of it, as a flex row asks for its widest line.
        let columns = u32::try_from(6 * words).expect("columns");
        solve(block(vec![long, span(3, vec![text(4, "end")])]), columns);
        counting.0.get()
    };
    let (short, long) = (measured(100), measured(1000));
    assert!(long <= 11 * short, "{short} letters for 100 words, {long} for 1000");
}

#[test]
fn words_added_to_one_paragraph_solve_that_paragraph_alone() {
    let paragraph = |id: u64, words: usize| {
        let mut node = LayoutNode::new(id);
        node.display = LayoutDisplay::Block;
        node.push_child(text(id + 1, "Some "));
        node.push_child(span(id + 2, vec![text(id + 3, "styled")]));
        node.push_child(text(id + 4, &" word".repeat(words)));
        Rc::new(node)
    };
    let adapter = LayoutAdapter::new();
    let solved = |paragraphs: u64| {
        let mut root = LayoutNode::new(1);
        for at in 0..paragraphs {
            root.children.push(paragraph(10 * (at + 1), 40));
        }
        let viewport = LayoutViewport { columns: 40, rows: VIEWPORT_ROWS };
        let mut request = LayoutRequest::new(viewport, root);
        let mut cache = LayoutCache::new();
        adapter.solve_incremental(&request, &mut cache, &[]).expect("first");
        let before = cache.stats().solved_nodes;
        let last = request.root.children.last_mut().expect("paragraph");
        *last = paragraph(10 * paragraphs, 41);
        adapter.solve_incremental(&request, &mut cache, &[10 * paragraphs + 4]).expect("appended");
        cache.stats().solved_nodes - before
    };
    // The page, the paragraph and the four nodes in it, whatever else the page holds.
    assert_eq!((solved(20), solved(200)), (6, 6));
}

/// `next` after `before`, which must be what a fresh solve gives.
fn updated(before: &LayoutRequest, next: &LayoutRequest, dirty: u64) -> LayoutResult {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    adapter.solve_incremental(before, &mut cache, &[]).expect("before");
    let result = adapter.solve_incremental(next, &mut cache, &[dirty]).expect("next");
    assert_eq!(result, LayoutAdapter::new().solve(next).expect("fresh"));
    result
}

fn inline_flex(id: u64, children: Vec<LayoutNode>) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.display = LayoutDisplay::Flex;
    node.shrink_to_fit = true;
    node.set_children(children);
    node
}

#[test]
fn a_percentage_in_a_box_follows_the_box_becoming_a_flex_item() {
    let share = || {
        let mut half = text(5, "");
        half.width = LayoutLength::Percent(5_000);
        let mut row = inline_flex(4, vec![half, text(6, "seven c")]);
        row.direction = LayoutAxis::Row;
        row
    };
    let on_line = page(block(vec![span(3, vec![share()])]), 13);
    let item = page(block(vec![inline_flex(3, vec![share()])]), 13);
    // The box has seven columns both times, but only the item's are known to what is in it.
    let result = updated(&on_line, &item, 3);
    assert_eq!((rect(&result, 4).width, rect(&result, 5).width), (7, 2));
}

#[test]
fn text_breaks_again_in_a_box_that_loses_half_a_column() {
    let bounded = |max_width: Option<u32>| {
        let mut outer = inline_flex(2, vec![inline_flex(3, vec![text(4, "word three")])]);
        outer.percent_bounds.max_width = max_width;
        page(block(vec![outer]), 19)
    };
    // 9.5 columns also round to 10, and hold one word less.
    let result = updated(&bounded(None), &bounded(Some(5_000)), 2);
    assert_eq!((rect(&result, 3).width, rect(&result, 4).height), (10, 2));
}

#[test]
fn a_box_a_cut_line_drops_shows_nothing_of_what_is_in_it() {
    let mut line = block(vec![text(2, "aaaa bbbb "), inline_flex(3, vec![text(4, "cccc")])]);
    line.inline_flow.policy.truncate = true;
    line.width = LayoutLength::fixed(8);
    let result = solve(line, 20);
    assert_eq!(rows(&result, &[]), ["aaaa bb\u{2026}"]);
    let shown = result.placements.iter().filter(|placement| [3, 4].contains(&placement.id));
    assert_eq!(shown.filter(|placement| placement.visible).count(), 0);
}

fn nowrap(mut node: LayoutNode) -> LayoutNode {
    node.inline_flow.policy.white_space = LayoutWhiteSpace::NoWrap;
    let children = std::mem::take(&mut node.children);
    node.set_children(children.iter().map(|child| {
        with_policy(nowrap((**child).clone()), |policy| {
            policy.white_space = LayoutWhiteSpace::NoWrap;
        })
    }));
    node
}

#[test]
fn text_that_does_not_wrap_holds_the_children_of_its_element_together() {
    let label = || nowrap(span(3, vec![span(4, vec![text(5, "foo-")]), text(6, "bar")]));
    assert_eq!(flow(10, vec![text(2, "aaaa "), label()]), ["aaaa", "foo-bar"]);
    let icon = nowrap(span(3, vec![picture(4, 3, 1), text(5, "lab")]));
    let result = solve(block(vec![text(2, "aaaa "), icon]), 10);
    assert_eq!(rows(&result, &[4]), ["aaaa", "###lab"]);
    // The element ends before "baz", so the block decides there.
    assert_eq!(flow(9, vec![label(), text(7, "-"), text(8, "baz")]), ["foo-bar-", "baz"]);
    // Inside text that does not wrap an element can wrap again.
    let mut inner = span(4, vec![text(5, "foo-"), text(6, "bar")]);
    inner.inline_flow.policy.white_space = LayoutWhiteSpace::Normal;
    let mut outer = span(3, vec![inner]);
    outer.inline_flow.policy.white_space = LayoutWhiteSpace::NoWrap;
    assert_eq!(flow(9, vec![text(2, "aaaa "), outer]), ["aaaa foo-", "bar"]);
}

#[test]
fn break_all_breaks_only_its_own_text() {
    let all = |id, content| {
        with_policy(text(id, content), |policy| policy.word_break = LayoutWordBreak::BreakAll)
    };
    let around =
        |columns| flow(columns, vec![text(2, "hello world"), all(3, "xyz"), text(4, "end now")]);
    // No line ends between "world" and "x", or between "z" and "end".
    assert_eq!(around(10), ["hello", "worldxy", "zend now"]);
    assert_eq!(around(13), ["hello worldxy", "zend now"]);
    // The space after a letter stays on its line, past the edge.
    assert_eq!(flow(3, vec![all(2, "abcd efg"), text(3, "")]), ["abc", "d e", "fg"]);
    assert_eq!(flow(3, vec![all(2, "abc def"), text(3, "")]), ["abc", "def"]);
}

#[test]
fn a_cut_line_keeps_the_boxes_that_fit_and_ends_after_them() {
    let clamped = |children: Vec<LayoutNode>, columns| {
        let mut line = block(children);
        line.inline_flow.policy.line_clamp = Some(1);
        rows(&solve(line, columns), &[3, 5])
    };
    let line = || vec![text(2, "aaaa "), picture(3, 3, 1), text(4, " bbbbbbbb cc")];
    assert_eq!(clamped(line(), 10), ["aaaa ###\u{2026}"]);
    // No room for the mark after the box.
    assert_eq!(clamped(line(), 8), ["aaaa\u{2026}"]);
    // No text comes after the box, so the one before it shows the mark.
    let line = vec![text(2, "aa "), picture(3, 3, 1), picture(5, 3, 1)];
    assert_eq!(clamped(line, 8), ["aa ###\u{2026}"]);
}

#[test]
fn a_cut_line_of_boxes_ends_with_a_mark_of_the_block() {
    let cut = |columns: u32, align| {
        let mut line = block(vec![picture(2, 4, 1), picture(3, 4, 2), picture(4, 4, 1)]);
        line.inline_flow.policy.truncate = true;
        line.inline_flow.align = align;
        line.padding = LayoutInsets { left: 1, ..LayoutInsets::default() };
        rows(&solve(line, columns), &[2, 3, 4])
    };
    assert_eq!(cut(11, LayoutTextAlign::Start), ["     ####", " ########\u{2026}"]);
    assert_eq!(cut(12, LayoutTextAlign::End), ["       ####", "   ########\u{2026}"]);
    assert_eq!(cut(13, LayoutTextAlign::Start), ["     ####", " ############"]);
}

/// The rectangle of `child`, node 3, after a word in a block of `height` rows and 20 columns.
fn beside_a_word(height: LayoutLength, child: LayoutNode) -> LayoutRect {
    let mut holder = block(vec![text(2, "ab "), child]);
    holder.height = height;
    holder.width = LayoutLength::fixed(20);
    rect(&solve(holder, 30), 3)
}

fn calc(property: LayoutCalcProperty, basis_points: i32, cells: i64) -> LayoutCalc {
    let offset = cells * LayoutCalcLength::OFFSET_SCALE;
    LayoutCalc { property, length: LayoutCalcLength::Sum { basis_points, offset } }
}

/// Boxes of four columns and two rows of content that stand on a line.
fn sized_boxes() -> [LayoutNode; 4] {
    let rows = || {
        vec![
            with_policy(text(7, "abcd\nef"), |policy| policy.white_space = LayoutWhiteSpace::Pre),
            text(8, ""),
        ]
    };
    let inline_block = with_display(3, LayoutDisplay::Block, rows());
    let flex = inline_flex(3, vec![picture(4, 4, 2)]);
    let grid = with_display(3, LayoutDisplay::Grid, vec![picture(4, 4, 2)]);
    // A field or an image: a leaf with a size of its own.
    let mut leaf = with_display(3, LayoutDisplay::Block, Vec::new());
    leaf.intrinsic = Some(LayoutSize { width: 4, height: 2 });
    [inline_block, flex, grid, leaf]
}

fn with_display(id: u64, display: LayoutDisplay, children: Vec<LayoutNode>) -> LayoutNode {
    LayoutNode { display, ..inline_flex(id, children) }
}

#[test]
fn a_share_of_a_known_height_sizes_every_box_on_a_line() {
    use LayoutCalcProperty as P;
    type Edit = fn(&mut LayoutNode);
    // Of eight rows, for a box with two rows of content; then of a block as high as its content.
    let cases: [(Edit, u32, u32); 7] = [
        (|node| node.height = LayoutLength::Percent(10_000), 8, 2),
        (|node| node.height = LayoutLength::Percent(5_000), 4, 2),
        (|node| node.percent_bounds.min_height = Some(7_500), 6, 2),
        (|node| node.percent_bounds.max_height = Some(1_250), 1, 2),
        (|node| node.calc = vec![calc(P::Height, 10_000, -3)], 5, 2),
        (|node| node.calc = vec![calc(P::MinHeight, 5_000, 1)], 5, 2),
        (|node| node.calc = vec![calc(P::MaxHeight, 5_000, -3)], 1, 2),
    ];
    for (case, (edit, known, unknown)) in cases.into_iter().enumerate() {
        for (kind, mut boxed) in sized_boxes().into_iter().enumerate() {
            edit(&mut boxed);
            let rows = |height| beside_a_word(height, boxed.clone()).height;
            let found = (rows(LayoutLength::fixed(8)), rows(LayoutLength::Auto));
            assert_eq!(found, (known, unknown), "case {case}, box {kind}");
        }
    }
}

#[test]
fn a_share_of_the_line_sizes_every_box_on_it() {
    use LayoutCalcProperty as P;
    type Edit = fn(&mut LayoutNode);
    let cases: [(Edit, u32); 4] = [
        (|node| node.percent_bounds.min_width = Some(5_000), 10),
        (|node| node.percent_bounds.min_width = Some(1_000), 4),
        (|node| node.calc = vec![calc(P::Width, 10_000, -6)], 14),
        (|node| node.calc = vec![calc(P::MinWidth, 5_000, 2)], 12),
    ];
    for (case, (edit, columns)) in cases.into_iter().enumerate() {
        for (kind, mut boxed) in sized_boxes().into_iter().enumerate() {
            edit(&mut boxed);
            let found = beside_a_word(LayoutLength::Auto, boxed).width;
            assert_eq!(found, columns, "case {case}, box {kind}");
        }
    }
}

#[test]
fn a_share_of_a_height_goes_through_the_boxes_around_it() {
    // A block in a column takes a share of three rows; the box in it takes all of that.
    let whole = |id, children| {
        let mut node = with_display(id, LayoutDisplay::Block, children);
        node.height = LayoutLength::Percent(10_000);
        node
    };
    let inner = whole(4, vec![picture(5, 2, 9)]);
    let outer = whole(3, vec![text(2, "a"), inner]);
    let mut holder = block(vec![outer]);
    holder.height = LayoutLength::fixed(3);
    let result = solve(holder.clone(), 20);
    assert_eq!((rect(&result, 3).height, rect(&result, 4).height), (3, 3));
    // Between them a box as high as its content: the share below it is of nothing known.
    holder.child_mut(0).height = LayoutLength::Auto;
    let result = solve(holder, 20);
    assert_eq!(rect(&result, 4).height, 9);
}

#[test]
fn a_box_that_leaves_its_line_loses_the_share_it_had_there() {
    let mut boxed = inline_flex(3, vec![picture(4, 4, 1)]);
    boxed.calc = vec![calc(LayoutCalcProperty::Height, 10_000, -1)];
    let mut on_line = block(vec![boxed]);
    on_line.height = LayoutLength::fixed(6);
    let mut item = on_line.clone();
    (item.display, item.height) = (LayoutDisplay::Flex, LayoutLength::Auto);
    assert_eq!(rect(&solve(on_line.clone(), 20), 3).height, 5);
    let result = updated(&page(on_line, 20), &page(item, 20), 1);
    assert_eq!(rect(&result, 3).height, 1);
}
