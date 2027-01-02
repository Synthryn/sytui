//! One small page for each fault found in what a solve keeps of the one before.

use super::super::model::{LayoutAlign, LayoutAxis, LayoutInset, LayoutLength, LayoutPosition};
use super::super::style::{
    LayoutContentSize, LayoutDisplay, LayoutText, LayoutTextPolicy, LayoutWhiteSpace,
};
use super::{FINE, LayoutNode, LayoutOverflow, LayoutUnits, Solves, Step, first_fault};

fn element(id: u64, display: LayoutDisplay, children: Vec<LayoutNode>) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.display = display;
    node.set_children(children);
    node
}

fn text(id: u64, content: &str) -> LayoutNode {
    let mut node = element(id, LayoutDisplay::Inline, Vec::new());
    let policy = LayoutTextPolicy { inline: true, ..Default::default() };
    node.text = Some(LayoutText { content: content.into(), policy, size: 1, measure: None });
    node
}

/// Lay out `pages` one after the other, each as a fresh solve has it.
fn assert_fresh(pages: Vec<LayoutNode>) {
    let step = |root| Step { root, columns: 20, told: true, done: String::new() };
    let steps: Vec<Step> = super::smaller::handed_on(pages.into_iter().map(step).collect());
    for units in [LayoutUnits::CELL, FINE] {
        if let Some(fault) = first_fault(&steps, units, &Solves::new(0)) {
            panic!("{} at step {}, {units:?}\n{}", fault.kind, fault.step, fault.what);
        }
    }
}

#[test]
fn a_box_placed_against_what_is_around_a_long_column_follows_its_rows() {
    for bottom in [LayoutInset::Unset, LayoutInset::Fixed(0)] {
        let page = |second: &str| {
            let rows = (0..20).map(|row| {
                let id = 10 + row * 10;
                let mut children = vec![text(id + 1, if row == 2 { second } else { "row" })];
                if row == 5 {
                    let mut mark = element(id + 2, LayoutDisplay::Block, vec![text(id + 3, "!")]);
                    mark.position = LayoutPosition::Absolute;
                    mark.inset.bottom = bottom;
                    children.push(mark);
                }
                element(id, LayoutDisplay::Block, children)
            });
            let mut column = element(2, LayoutDisplay::Flex, rows.collect());
            column.direction = LayoutAxis::Column;
            element(1, LayoutDisplay::Block, vec![column])
        };
        assert_fresh(vec![page("one"), page("one\ntwo"), page("one\ntwo\nthree"), page("one")]);
    }
}

#[test]
fn boxes_below_a_part_of_a_row_are_rounded_where_they_come_to_stand() {
    let share = |id, points| {
        let mut node = element(id, LayoutDisplay::Block, vec![]);
        node.height = LayoutLength::Percent(points);
        node
    };
    let page = |first| {
        let mut moved = element(4, LayoutDisplay::Block, vec![share(5, 3_300), share(6, 3_300)]);
        moved.height = LayoutLength::Fixed(4);
        let mut around = element(2, LayoutDisplay::Block, vec![share(3, first), moved]);
        around.height = LayoutLength::Fixed(5);
        element(1, LayoutDisplay::Block, vec![around])
    };
    assert_fresh(vec![page(3_300), page(5_000), page(2_500), page(4_700)]);
}

#[test]
fn a_box_placed_against_what_is_around_a_kept_part_follows_it() {
    let page = |second: &str| {
        let mut mark = element(4, LayoutDisplay::Block, vec![text(5, "!")]);
        mark.position = LayoutPosition::Absolute;
        mark.inset.bottom = LayoutInset::Fixed(0);
        let kept = element(3, LayoutDisplay::Block, vec![mark, text(6, "kept")]);
        let changed = element(7, LayoutDisplay::Block, vec![text(8, second)]);
        let mut around = element(2, LayoutDisplay::Block, vec![kept, changed]);
        around.shrink_to_fit = true;
        element(1, LayoutDisplay::Block, vec![around])
    };
    assert_fresh(vec![page("one"), page("one\ntwo"), page("one")]);
}

#[test]
fn a_hidden_part_of_a_line_is_where_no_line_has_it() {
    let page = |above: &str| {
        let hidden = element(5, LayoutDisplay::None, vec![]);
        let line = element(4, LayoutDisplay::Inline, vec![hidden]);
        let held = element(6, LayoutDisplay::Block, vec![line]);
        let mut moved = element(3, LayoutDisplay::Block, vec![held]);
        moved.position = LayoutPosition::Relative;
        let above = element(2, LayoutDisplay::Block, vec![text(7, above)]);
        element(1, LayoutDisplay::Block, vec![above, moved])
    };
    assert_fresh(vec![page("one"), page("one\ntwo"), page("one")]);
}

#[test]
fn a_text_follows_what_scrolls_sideways_around_it() {
    let page = |overflow| {
        let mut long = element(5, LayoutDisplay::Block, vec![]);
        let policy =
            LayoutTextPolicy { white_space: LayoutWhiteSpace::NoWrap, ..Default::default() };
        let content = "a line longer than the page is wide".into();
        long.text = Some(LayoutText { content, policy, size: 1, measure: None });
        let kept = element(4, LayoutDisplay::Block, vec![long]);
        let held = element(3, LayoutDisplay::Block, vec![kept]);
        let mut port = element(2, LayoutDisplay::Block, vec![held]);
        (port.overflow_x, port.overflow_y) = (Some(overflow), Some(overflow));
        element(1, LayoutDisplay::Block, vec![port])
    };
    let (clip, scroll) = (LayoutOverflow::Clip, LayoutOverflow::Scroll);
    assert_fresh(vec![page(clip), page(scroll), page(clip)]);
}

/// A flex box with `content`, if any.
fn flexed(content: Option<&str>) -> LayoutNode {
    element(4, LayoutDisplay::Flex, content.map(|content| text(5, content)).into_iter().collect())
}

/// A page with an inline box around `inside` and `beside` after it.
fn wrapping(inside: Vec<LayoutNode>, beside: Vec<LayoutNode>) -> LayoutNode {
    let mut children = vec![element(3, LayoutDisplay::Inline, inside)];
    children.extend(beside);
    element(1, LayoutDisplay::Block, children)
}

#[test]
fn a_box_that_is_wrapped_keeps_up_with_what_is_in_it() {
    let apart = wrapping(vec![], vec![flexed(Some("a"))]);
    let wrapped = wrapping(vec![flexed(Some("a"))], vec![]);
    assert_fresh(vec![apart, wrapped, wrapping(vec![flexed(None)], vec![])]);
}

#[test]
fn a_box_that_was_wrapped_can_go() {
    let apart = wrapping(vec![], vec![flexed(None)]);
    let wrapped = wrapping(vec![flexed(None)], vec![]);
    assert_fresh(vec![apart, wrapped, wrapping(vec![], vec![])]);
}

#[test]
fn a_box_drawn_from_cells_takes_its_own_size_again_afterwards() {
    let page = |cell_fallback| {
        let mut drawn = element(2, LayoutDisplay::Block, vec![text(3, "a")]);
        drawn.cell_fallback = cell_fallback;
        element(1, LayoutDisplay::Block, vec![drawn])
    };
    assert_fresh(vec![page(false), page(true), page(false)]);
}

#[test]
fn a_box_offset_by_a_share_of_a_height_moves_when_that_height_is_told() {
    let page = |height| {
        let mut offset = element(4, LayoutDisplay::Block, vec![]);
        offset.position = LayoutPosition::Relative;
        offset.inset.top = LayoutInset::Percent(5_000);
        offset.height = LayoutLength::Fixed(4);
        let kept = element(3, LayoutDisplay::Block, vec![offset]);
        let mut around = element(2, LayoutDisplay::Flex, vec![kept]);
        (around.direction, around.height) = (LayoutAxis::Column, height);
        element(1, LayoutDisplay::Block, vec![around])
    };
    let (own, told) = (LayoutLength::Auto, LayoutLength::Fixed(4));
    assert_fresh(vec![page(own), page(told), page(own)]);
}

#[test]
fn a_box_offset_by_a_share_of_a_height_moves_when_its_part_gets_another_parent() {
    let page = |told: bool| {
        let mut offset = element(4, LayoutDisplay::Block, vec![]);
        offset.position = LayoutPosition::Relative;
        offset.inset.top = LayoutInset::Percent(5_000);
        offset.height = LayoutLength::Fixed(4);
        let mut whole = element(6, LayoutDisplay::Block, vec![offset]);
        whole.height = LayoutLength::Percent(10_000);
        let kept = element(3, LayoutDisplay::Block, vec![whole]);
        let column = |id, height, children| {
            let mut column = element(id, LayoutDisplay::Flex, children);
            (column.direction, column.height) = (LayoutAxis::Column, height);
            column
        };
        let told_column = |children| column(2, LayoutLength::Fixed(4), children);
        let own_column = |children| column(5, LayoutLength::Auto, children);
        let columns = if told {
            vec![told_column(vec![kept]), own_column(vec![])]
        } else {
            vec![own_column(vec![kept]), told_column(vec![])]
        };
        element(1, LayoutDisplay::Block, columns)
    };
    assert_fresh(vec![page(false), page(true), page(false)]);
}

#[test]
fn a_fixed_box_without_insets_follows_the_scrolling_around_the_part_it_is_in() {
    let page = |rows| {
        let mut fixed = element(6, LayoutDisplay::Block, vec![text(7, "fixed")]);
        fixed.position = LayoutPosition::Fixed;
        let mut kept = element(5, LayoutDisplay::Block, vec![fixed]);
        kept.position = LayoutPosition::Relative;
        let mut apart = element(4, LayoutDisplay::Block, vec![kept]);
        apart.position = LayoutPosition::Absolute;
        let mut long = element(3, LayoutDisplay::Block, vec![]);
        long.height = LayoutLength::Fixed(9);
        let mut port = element(2, LayoutDisplay::Block, vec![long, apart]);
        (port.overflow, port.height) = (LayoutOverflow::Scroll, LayoutLength::Fixed(4));
        port.scroll.rows = rows;
        element(1, LayoutDisplay::Block, vec![port])
    };
    assert_fresh(vec![page(0), page(3), page(1)]);
}

#[test]
fn a_share_of_a_box_without_room_follows_what_the_box_was_given() {
    let page = |columns| {
        let mut offset = element(5, LayoutDisplay::Block, vec![text(6, "a")]);
        offset.position = LayoutPosition::Relative;
        offset.inset.left = LayoutInset::Percent(5_000);
        let mut narrow = element(4, LayoutDisplay::Flex, vec![offset]);
        (narrow.width, narrow.flex_shrink) = (LayoutLength::Fixed(8), 1);
        narrow.min_width = Some(0);
        (narrow.padding.left, narrow.padding.right) = (3, 3);
        let mut wide = element(3, LayoutDisplay::Block, vec![]);
        (wide.width, wide.flex_shrink) = (LayoutLength::Fixed(12), 0);
        let mut row = element(2, LayoutDisplay::Flex, vec![wide, narrow]);
        (row.direction, row.width) = (LayoutAxis::Row, LayoutLength::Fixed(columns));
        element(1, LayoutDisplay::Block, vec![row])
    };
    assert_fresh(vec![page(12), page(16), page(12)]);
}

#[test]
fn the_ellipsis_of_a_closed_popup_goes_with_it() {
    let page = |open: bool| {
        let boxes = [4, 6].map(|id| {
            let mut held = element(id, LayoutDisplay::Block, vec![text(id + 1, "twelve cells")]);
            held.shrink_to_fit = true;
            held
        });
        let mut popup = element(3, LayoutDisplay::Block, boxes.into());
        popup.overlay = true;
        popup.inline_flow.policy.truncate = true;
        let rest = element(2, LayoutDisplay::Block, if open { vec![popup] } else { vec![] });
        element(1, LayoutDisplay::Block, vec![rest])
    };
    assert_fresh(vec![page(true), page(false)]);
}

#[test]
fn a_box_has_the_same_rows_however_far_down_it_is() {
    let page = |rows| {
        let share = |id, flex_grow| {
            let mut part = element(id, LayoutDisplay::Block, vec![]);
            (part.flex_basis, part.flex_grow) = (LayoutLength::Fixed(0), flex_grow);
            part
        };
        // Thirds of a row that end on a half row.
        let mut shared = element(4, LayoutDisplay::Flex, vec![share(5, 8), share(6, 1)]);
        (shared.direction, shared.height) = (LayoutAxis::Column, LayoutLength::Fixed(3));
        (shared.width, shared.flex_shrink) = (LayoutLength::Fixed(4), 0);
        let mut centred = element(3, LayoutDisplay::Flex, vec![shared]);
        (centred.direction, centred.align) = (LayoutAxis::Row, LayoutAlign::Center);
        (centred.position, centred.height) = (LayoutPosition::Relative, LayoutLength::Fixed(4));
        let mut above = element(2, LayoutDisplay::Block, vec![]);
        above.height = LayoutLength::Fixed(rows);
        element(1, LayoutDisplay::Block, vec![above, centred])
    };
    assert_fresh([0, 1, 3, 5].map(page).into());
}

#[test]
fn a_fixed_box_drawn_from_cells_takes_no_room_in_the_viewport() {
    let page = |overlay| {
        let mut drawn = element(2, LayoutDisplay::Block, vec![]);
        (drawn.position, drawn.cell_fallback) = (LayoutPosition::Fixed, true);
        let mut popup = element(3, LayoutDisplay::Block, vec![]);
        popup.overlay = overlay;
        element(1, LayoutDisplay::Block, vec![drawn, popup])
    };
    assert_fresh(vec![page(false), page(true)]);
}

#[test]
fn a_box_in_a_scroll_box_has_the_same_rows_wherever_that_stands() {
    let page = |rows| {
        let share = |id, flex_grow| {
            let mut part = element(id, LayoutDisplay::Block, vec![]);
            (part.flex_basis, part.flex_grow) = (LayoutLength::Fixed(0), flex_grow);
            part
        };
        let mut shared = element(4, LayoutDisplay::Flex, vec![share(5, 8), share(6, 1)]);
        (shared.direction, shared.height) = (LayoutAxis::Column, LayoutLength::Fixed(3));
        (shared.width, shared.flex_shrink) = (LayoutLength::Fixed(4), 0);
        let mut centred = element(3, LayoutDisplay::Flex, vec![shared]);
        (centred.direction, centred.align) = (LayoutAxis::Row, LayoutAlign::Center);
        centred.height = LayoutLength::Fixed(4);
        // What changes in it has the scroll box placed anew and the centred box kept.
        let told = element(8, LayoutDisplay::Block, vec![text(9, &format!("below row {rows}"))]);
        let mut scrolls = element(7, LayoutDisplay::Block, vec![centred, told]);
        (scrolls.height, scrolls.overflow) = (LayoutLength::Fixed(4), LayoutOverflow::Scroll);
        let mut above = element(2, LayoutDisplay::Block, vec![]);
        above.height = LayoutLength::Fixed(rows);
        element(1, LayoutDisplay::Block, vec![above, scrolls])
    };
    assert_fresh([0, 1, 3, 5].map(page).into());
}

#[test]
fn lines_in_a_box_as_wide_as_its_content_follow_the_room_around_it() {
    let page = |columns| {
        let mut wide = element(4, LayoutDisplay::Block, vec![]);
        wide.width = LayoutLength::Fixed(7);
        let mut fitting = element(3, LayoutDisplay::Flex, vec![text(5, "abc def"), wide]);
        (fitting.direction, fitting.shrink_to_fit) = (LayoutAxis::Column, true);
        fitting.height = LayoutLength::Fixed(1);
        let mut room = element(2, LayoutDisplay::Block, vec![fitting]);
        room.width = LayoutLength::Fixed(columns);
        element(1, LayoutDisplay::Block, vec![room])
    };
    assert_fresh(vec![page(6), page(8), page(6)]);
}

#[test]
fn a_cut_line_with_a_box_on_it_stays_as_it_is_until_it_changes() {
    let page = |overflow| {
        let mut first = text(3, "dd e ccc, ");
        first.overflow = overflow;
        let mut held = element(4, LayoutDisplay::Block, vec![text(5, " ccc cccbb ")]);
        held.shrink_to_fit = true;
        let mut cut = element(2, LayoutDisplay::Block, vec![first, held]);
        cut.position = LayoutPosition::Fixed;
        cut.inline_flow.policy.line_clamp = Some(1);
        element(1, LayoutDisplay::Block, vec![cut])
    };
    assert_fresh(vec![page(LayoutOverflow::Visible), page(LayoutOverflow::Hidden)]);
}

#[test]
fn a_box_on_a_line_that_takes_its_width_from_its_content_has_no_share_of_the_line() {
    let page = |width| {
        let mut narrow = element(2, LayoutDisplay::Block, vec![text(3, "a b")]);
        (narrow.width, narrow.shrink_to_fit) = (width, true);
        narrow.content_sizes.width = Some(LayoutContentSize::Min);
        element(1, LayoutDisplay::Block, vec![narrow])
    };
    assert_fresh(vec![page(LayoutLength::Auto), page(LayoutLength::Percent(5_000))]);
}

#[test]
fn a_box_wider_than_its_line_stays_as_it_is_when_a_box_drawn_from_cells_is_laid_out() {
    let page = |content| {
        let fitting = |id, display, held| {
            let mut fitting = element(id, display, vec![held]);
            fitting.shrink_to_fit = true;
            fitting
        };
        let held = fitting(6, LayoutDisplay::Flex, text(7, content));
        let held =
            [5, 4, 3].into_iter().fold(held, |held, id| fitting(id, LayoutDisplay::Block, held));
        let mut drawn = element(9, LayoutDisplay::Block, vec![]);
        drawn.cell_fallback = true;
        let rest = element(8, LayoutDisplay::Block, vec![drawn]);
        let mut narrow = element(2, LayoutDisplay::Block, vec![held, rest]);
        narrow.width = LayoutLength::Fixed(7);
        element(1, LayoutDisplay::Block, vec![narrow])
    };
    assert_fresh(vec![page(""), page("\tzabb "), page("zabb dd ee")]);
}
