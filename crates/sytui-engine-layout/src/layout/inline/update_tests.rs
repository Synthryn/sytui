//! Randomized edits of blocks with inline content: the layout and the line fragments of every
//! incremental solve equal those of a fresh solve of the same request.

use std::fmt::Write;
use std::rc::Rc;

use super::super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutInsets, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutPosition,
};
use super::super::style::{
    LayoutCalc, LayoutCalcLength, LayoutCalcProperty, LayoutDisplay, LayoutOverflowWrap,
    LayoutText, LayoutWhiteSpace, LayoutWordBreak,
};
use super::super::{
    LayoutAdapter, LayoutCache, LayoutRequest, LayoutResult, LayoutUnits, LayoutViewport,
};
use super::{LayoutTextAlign, LayoutTextPolicy};

/// A small deterministic generator, so a failing case reproduces from its seed.
struct Rng(u64);

impl Rng {
    fn below(&mut self, bound: u32) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        u32::try_from(self.0 % u64::from(bound)).expect("below a u32 bound")
    }

    fn index(&mut self, bound: usize) -> usize {
        usize::try_from(self.below(u32::try_from(bound).expect("bound"))).expect("index")
    }

    fn chance(&mut self, percent: u32) -> bool {
        self.below(100) < percent
    }

    fn one<T: Copy>(&mut self, of: &[T]) -> T {
        of[self.index(of.len())]
    }
}

const WORDS: [&str; 10] =
    ["a", "bb ", " ccc", "d e", "\u{6f22}\u{5b57}", " ", "long-word ", ", ", "x\ny", "\tz"];

fn words(rng: &mut Rng) -> String {
    (0..rng.below(5)).map(|_| rng.one(&WORDS)).collect()
}

/// The displays of CSS: `true` for the inline-level kind of a box.
const DISPLAYS: [(LayoutDisplay, bool); 8] = [
    (LayoutDisplay::Inline, false),
    (LayoutDisplay::Inline, false),
    (LayoutDisplay::Block, false),
    (LayoutDisplay::Block, true),
    (LayoutDisplay::Flex, false),
    (LayoutDisplay::Flex, true),
    (LayoutDisplay::Grid, true),
    (LayoutDisplay::None, false),
];

fn set_display(rng: &mut Rng, node: &mut LayoutNode) {
    (node.display, node.shrink_to_fit) = rng.one(&DISPLAYS);
}

fn edge(rng: &mut Rng) -> LayoutInsets {
    LayoutInsets { top: 0, right: rng.below(3), bottom: 0, left: rng.below(3) }
}

/// Change one thing a class can set.
fn set_class(rng: &mut Rng, node: &mut LayoutNode) {
    let policy = match &mut node.text {
        Some(text) if rng.chance(60) => Some(&mut text.policy),
        None if rng.chance(30) => Some(&mut node.inline_flow.policy),
        _ => None,
    };
    if let Some(policy) = policy {
        set_policy(rng, policy);
        return;
    }
    match rng.below(12) {
        0 => node.padding = edge(rng),
        1 => {
            node.border = edge(rng);
            node.border.top = rng.below(2);
        }
        2 => (node.margin.left, node.margin.right) = (rng.one(&[-1, 0, 1, 2]), rng.one(&[0, 1])),
        3 => {
            node.position = rng.one(&[
                LayoutPosition::Static,
                LayoutPosition::Relative,
                LayoutPosition::Absolute,
            ]);
            node.inset.left =
                rng.one(&[LayoutInset::Unset, LayoutInset::Fixed(1), LayoutInset::Percent(5_000)]);
            node.inset.top =
                rng.one(&[LayoutInset::Unset, LayoutInset::Fixed(1), LayoutInset::Percent(5_000)]);
        }
        4 => {
            let of = [LayoutLength::Auto, LayoutLength::Fixed(4), LayoutLength::Percent(5_000)];
            node.width = rng.one(&of);
        }
        5 => {
            node.height = rng.one(&[
                LayoutLength::Auto,
                LayoutLength::Fixed(2),
                LayoutLength::Fixed(6),
                LayoutLength::Percent(5_000),
                LayoutLength::Percent(10_000),
            ]);
        }
        6 => {
            let of = [LayoutTextAlign::Start, LayoutTextAlign::Center, LayoutTextAlign::End];
            node.inline_flow.align = rng.one(&of);
        }
        7 => node.overflow = rng.one(&[LayoutOverflow::Visible, LayoutOverflow::Clip]),
        8 => node.direction = rng.one(&[LayoutAxis::Row, LayoutAxis::Column]),
        9 => node.align = rng.one(&[LayoutAlign::Stretch, LayoutAlign::Center]),
        10 => set_bound(rng, node),
        _ => {
            use LayoutCalcProperty as P;
            let property = rng.one(&[P::Width, P::Height, P::MinHeight, P::MaxHeight]);
            node.calc.retain(|calc| calc.property != property);
            if rng.chance(70) {
                let offset = -LayoutCalcLength::OFFSET_SCALE;
                let length = LayoutCalcLength::Sum { basis_points: 10_000, offset };
                node.calc.push(LayoutCalc { property, length });
            }
        }
    }
}

fn set_bound(rng: &mut Rng, node: &mut LayoutNode) {
    let share = rng.one(&[None, Some(5_000), Some(10_000)]);
    let bounds = &mut node.percent_bounds;
    match rng.below(4) {
        0 => bounds.min_width = share,
        1 => bounds.max_width = share,
        2 => bounds.min_height = share,
        _ => bounds.max_height = share,
    }
}

fn set_policy(rng: &mut Rng, policy: &mut LayoutTextPolicy) {
    match rng.below(5) {
        0 => {
            policy.white_space = rng.one(&[
                LayoutWhiteSpace::Unauthored,
                LayoutWhiteSpace::Normal,
                LayoutWhiteSpace::NoWrap,
                LayoutWhiteSpace::Pre,
                LayoutWhiteSpace::PreWrap,
                LayoutWhiteSpace::PreLine,
            ]);
        }
        1 => {
            policy.overflow_wrap =
                rng.one(&[LayoutOverflowWrap::Normal, LayoutOverflowWrap::BreakWord]);
        }
        2 => {
            policy.word_break = rng.one(&[LayoutWordBreak::Normal, LayoutWordBreak::BreakAll]);
        }
        3 => policy.truncate = !policy.truncate,
        _ => policy.line_clamp = rng.one(&[None, Some(1), Some(2)]),
    }
}

/// A retained tree under edit, and the nodes changed since its last solve.
struct Page {
    rng: Rng,
    root: LayoutNode,
    ids: u64,
    /// Children a new element gets at most.
    breadth: u32,
    dirty: Vec<u64>,
}

impl Page {
    fn new(seed: u64, breadth: u32, blocks: usize) -> Self {
        let mut root = LayoutNode::new(1);
        root.display = LayoutDisplay::Block;
        // The first numbers of the generator are as alike as their seeds.
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
        rng.below(1);
        let mut page = Self { rng, root, ids: 1, breadth, dirty: Vec::new() };
        for _ in 0..blocks {
            let mut block = page.element(0);
            (block.display, block.shrink_to_fit) = (LayoutDisplay::Block, false);
            page.root.push_child(block);
        }
        page
    }

    fn text(&mut self) -> LayoutNode {
        self.ids += 1;
        let mut node = LayoutNode::new(self.ids);
        node.display = LayoutDisplay::Inline;
        node.text = Some(LayoutText {
            content: words(&mut self.rng).as_str().into(),
            policy: LayoutTextPolicy { inline: self.rng.chance(70), ..Default::default() },
            size: 1,
            measure: None,
        });
        node
    }

    fn element(&mut self, depth: u32) -> LayoutNode {
        self.ids += 1;
        let mut node = LayoutNode::new(self.ids);
        set_display(&mut self.rng, &mut node);
        for _ in 0..=self.rng.below(self.breadth) {
            let child = self.content(depth + 1);
            node.push_child(child);
        }
        node
    }

    fn content(&mut self, depth: u32) -> LayoutNode {
        if depth > 3 || self.rng.chance(50) { self.text() } else { self.element(depth) }
    }

    /// The path to some node below the root, a text or not.
    fn pick(&mut self, text: bool) -> Option<Vec<usize>> {
        fn walk(node: &LayoutNode, path: &mut Vec<usize>, text: bool, out: &mut Vec<Vec<usize>>) {
            for (index, child) in node.children.iter().enumerate() {
                path.push(index);
                if child.text.is_some() == text {
                    out.push(path.clone());
                }
                walk(child, path, text, out);
                path.pop();
            }
        }
        let mut found = Vec::new();
        walk(&self.root, &mut Vec::new(), text, &mut found);
        if found.is_empty() {
            return None;
        }
        let index = self.rng.index(found.len());
        Some(found.swap_remove(index))
    }

    /// Change the node at `path`, which copies it and what is above it as the engine does.
    fn change(&mut self, path: &[usize], edit: impl FnOnce(&mut Rng, &mut LayoutNode)) {
        let mut node = &mut self.root;
        for index in path {
            node = node.child_mut(*index);
        }
        edit(&mut self.rng, node);
        node.content_revision += 1;
        if !self.dirty.contains(&node.id) {
            self.dirty.push(node.id);
        }
    }

    /// One random edit, described.
    fn edit(&mut self) -> String {
        let kind = self.rng.below(6);
        let on_text = match kind {
            2 => true,
            3 => self.rng.chance(50),
            _ => false,
        };
        let Some(path) = self.pick(on_text) else { return "nothing".into() };
        let depth = u32::try_from(path.len()).expect("depth");
        let name = match kind {
            0 => {
                let child = Rc::new(self.content(depth));
                self.change(&path, |rng, node| {
                    node.children.insert(rng.index(node.children.len() + 1), child);
                });
                "insert"
            }
            1 => {
                self.change(&path, |rng, node| {
                    if !node.children.is_empty() {
                        node.children.remove(rng.index(node.children.len()));
                    }
                });
                "remove"
            }
            2 => {
                self.change(&path, |rng, node| {
                    if let Some(text) = &mut node.text {
                        text.content = words(rng).as_str().into();
                    }
                });
                "text"
            }
            3 => {
                self.change(&path, set_class);
                "class"
            }
            4 => {
                self.change(&path, set_display);
                "display"
            }
            _ => {
                self.change(&path, |rng, node| {
                    if !node.children.is_empty() {
                        let child = node.children.remove(rng.index(node.children.len()));
                        node.children.insert(rng.index(node.children.len() + 1), child);
                    }
                });
                "move"
            }
        };
        // A node taken out is no longer there to be told about.
        let mut left = Vec::new();
        ids(&self.root, &mut left);
        self.dirty.retain(|id| left.contains(id));
        format!("{name} at {path:?}")
    }
}

fn ids(node: &LayoutNode, out: &mut Vec<u64>) {
    out.push(node.id);
    node.children.iter().for_each(|child| ids(child, out));
}

/// The tree as text, with what differs from a plain node.
fn outline(node: &LayoutNode, depth: usize, out: &mut String) {
    let mut plain = LayoutNode::new(node.id);
    plain.display = node.display;
    let (own, usual) = (format!("{:#?}", bare(node)), format!("{plain:#?}"));
    let style: Vec<&str> =
        own.lines().filter(|line| !usual.contains(line.trim())).map(str::trim).collect();
    writeln!(out, "{}{} {:?} {}", "  ".repeat(depth), node.id, node.display, style.join(" "))
        .expect("write");
    node.children.iter().for_each(|child| outline(child, depth + 1, out));
}

fn bare(node: &LayoutNode) -> LayoutNode {
    LayoutNode { children: Vec::new(), content_revision: 0, ..node.clone() }
}

fn differences(kept: &LayoutResult, fresh: &LayoutResult) -> String {
    let mut out = String::new();
    if kept.placements.len() != fresh.placements.len() {
        out.push_str("another number of placements\n");
    }
    for (old, new) in kept.placements.iter().zip(&fresh.placements) {
        let parts = |result: &LayoutResult| result.placements.fragments(new.id).cloned();
        if (old.id, old.rect) != (new.id, new.rect) {
            writeln!(out, "updated {} {:?}\n  fresh {} {:?}", old.id, old.rect, new.id, new.rect)
                .expect("write");
        } else if old != new {
            writeln!(out, "updated {old:?}\n  fresh {new:?}").expect("write");
        }
        if parts(kept) != parts(fresh) {
            writeln!(out, "{}: updated {:?}\n  fresh {:?}", new.id, parts(kept), parts(fresh))
                .expect("write");
        }
    }
    out
}

/// A cell of a few units, so that the small lengths of a page are fractions of it.
const FINE: LayoutUnits = LayoutUnits { columns: 3, rows: 5 };

/// Edit one page `steps` times; the first update that differs from a fresh solve, described.
fn first_difference(
    (seed, units): (u64, LayoutUnits),
    breadth: u32,
    blocks: usize,
    steps: u32,
) -> Option<String> {
    let mut page = Page::new(seed, breadth, blocks);
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let mut columns = 6 + page.rng.below(14);
    let mut done = String::new();
    let mut before = page.root.clone();
    for _ in 0..steps {
        let viewport = LayoutViewport { columns, rows: 40 };
        let request = LayoutRequest { units, ..LayoutRequest::new(viewport, page.root.clone()) };
        let kept = adapter.solve_incremental(&request, &mut cache, &page.dirty).expect("update");
        let fresh = LayoutAdapter::new().solve(&request).expect("fresh");
        if kept != fresh {
            let (mut old, mut now) = (String::new(), String::new());
            outline(&before, 0, &mut old);
            outline(&page.root, 0, &mut now);
            let what = differences(&kept, &fresh);
            return Some(format!(
                "seed {seed}, {units:?}, {columns} columns, {done}\nbefore\n{old}after\n{now}{what}"
            ));
        }
        before.clone_from(&page.root);
        page.dirty.clear();
        done.clear();
        for _ in 0..=page.rng.below(2) {
            done.push_str(&page.edit());
            done.push_str("; ");
        }
        if page.rng.chance(12) {
            columns = 6 + page.rng.below(14);
            done.push_str("resize");
        }
    }
    None
}

#[test]
fn an_updated_page_equals_a_fresh_one() {
    let mut failed = Vec::new();
    // Small pages first: they show a fault in the fewest nodes. The last ones have blocks enough
    // for the root to recognise its children in one pass.
    for (seeds, breadth, blocks, steps) in
        [(0..200, 1, 1, 6), (400..700, 3, 2, 10), (1000..1010, 2, 24, 12)]
    {
        for units in [LayoutUnits::CELL, FINE] {
            failed.extend(
                seeds
                    .clone()
                    .filter_map(|seed| first_difference((seed, units), breadth, blocks, steps)),
            );
        }
    }
    failed.sort_by_key(String::len);
    assert!(
        failed.is_empty(),
        "{} pages differ, such as\n{}",
        failed.len(),
        failed[..failed.len().min(3)].join("\n")
    );
}
