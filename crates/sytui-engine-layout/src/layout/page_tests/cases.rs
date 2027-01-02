//! One small page for each fault found in what a solve keeps of the one before.

use super::super::model::{LayoutAxis, LayoutInset, LayoutPosition};
use super::super::style::{LayoutDisplay, LayoutText, LayoutTextPolicy};
use super::{FINE, LayoutNode, LayoutUnits, Solves, Step, first_fault};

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
