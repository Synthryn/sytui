//! Random pages of every kind of box, changed step by step as a program changes them.

use std::rc::Rc;

use super::super::inline::LayoutTextAlign;
use super::super::model::{
    LayoutAlign, LayoutAxis, LayoutInset, LayoutInsets, LayoutJustify, LayoutLength, LayoutNode,
    LayoutOverflow, LayoutPosition,
};
use super::super::style::{
    LayoutCalc, LayoutCalcLength, LayoutCalcProperty, LayoutContentSize, LayoutDisplay,
    LayoutGridTrack, LayoutOverflowWrap, LayoutText, LayoutTextPolicy, LayoutWhiteSpace,
    LayoutWordBreak,
};
use super::Step;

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
fn set_class(rng: &mut Rng, node: &mut LayoutNode, wide: bool) {
    let policy = match &mut node.text {
        Some(text) if rng.chance(60) => Some(&mut text.policy),
        None if rng.chance(30) => Some(&mut node.inline_flow.policy),
        _ => None,
    };
    if let Some(policy) = policy {
        set_policy(rng, policy);
        return;
    }
    match rng.below(if wide { 36 } else { 21 }) {
        0 => node.padding = edge(rng),
        1 => {
            node.border = edge(rng);
            node.border.top = rng.below(2);
        }
        2 => (node.margin.left, node.margin.right) = (rng.one(&[-1, 0, 1, 2]), rng.one(&[0, 1])),
        3 => set_position(rng, node),
        4 => {
            node.width = rng.one(&[
                LayoutLength::Auto,
                LayoutLength::Fixed(4),
                LayoutLength::Percent(3_300),
                LayoutLength::Percent(5_000),
            ]);
        }
        5 => {
            node.height = rng.one(&[
                LayoutLength::Auto,
                LayoutLength::Fixed(1),
                LayoutLength::Fixed(2),
                LayoutLength::Fixed(6),
                LayoutLength::Percent(3_300),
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
        11 => set_calc(rng, node),
        12 => {
            node.position = LayoutPosition::Sticky;
            node.inset.top = LayoutInset::Fixed(rng.below(2));
        }
        13 => {
            node.position = LayoutPosition::Fixed;
            node.inset.top = rng.one(&[LayoutInset::Unset, LayoutInset::Fixed(1)]);
        }
        14 | 15 => {
            let of = [LayoutOverflow::Scroll, LayoutOverflow::Hidden, LayoutOverflow::Visible];
            node.overflow_y = Some(rng.one(&of));
            node.height = LayoutLength::Fixed(1 + rng.below(6));
        }
        16 => (node.scroll.rows, node.scroll.columns) = (rng.below(8), rng.below(3)),
        17 => node.order = rng.one(&[-1, 0, 1]),
        18 => node.wrap = !node.wrap,
        19 if node.text.is_none() => node.overlay = !node.overlay,
        19 | 20 => (node.margin.top, node.margin.bottom) = (rng.one(&[-1, 0, 1]), rng.one(&[0, 1])),
        _ => set_rare_class(rng, node),
    }
}

/// What fewer pages use.
fn set_rare_class(rng: &mut Rng, node: &mut LayoutNode) {
    let size = [None, None, Some(1), Some(3), Some(7)];
    let content = [
        None,
        Some(LayoutContentSize::Min),
        Some(LayoutContentSize::Max),
        Some(LayoutContentSize::Fit),
    ];
    match rng.below(20) {
        0 => node.rtl = !node.rtl,
        1 => (node.flex_grow, node.flex_shrink) = (rng.below(3), rng.below(2)),
        2 => {
            let of = [
                LayoutLength::Auto,
                LayoutLength::Fixed(0),
                LayoutLength::Fixed(3),
                LayoutLength::Percent(5_000),
            ];
            node.flex_basis = rng.one(&of);
        }
        3 => (node.gap, node.row_gap) = (rng.below(3), rng.below(2)),
        4 => (node.content_sizes.width, node.width) = (rng.one(&content), LayoutLength::Auto),
        5 => node.content_sizes.min_width = rng.one(&content),
        6 => node.content_sizes.max_width = rng.one(&content),
        7 => node.content_sizes.min_height = rng.one(&content),
        8 => {
            let of =
                [LayoutGridTrack::fixed(3), LayoutGridTrack::fr(1_000), LayoutGridTrack::fr(2_000)];
            node.grid.columns.tracks = (0..rng.below(4)).map(|_| rng.one(&of)).collect();
            (node.display, node.shrink_to_fit) = (LayoutDisplay::Grid, false);
        }
        9 => (node.min_width, node.max_width) = (rng.one(&size[..3]), rng.one(&size[1..])),
        10 => (node.min_height, node.max_height) = (rng.one(&size[..3]), rng.one(&size[1..])),
        11 => node.reverse = !node.reverse,
        12 => node.content_box = !node.content_box,
        13 => {
            let of = [
                LayoutJustify::Stretch,
                LayoutJustify::Center,
                LayoutJustify::End,
                LayoutJustify::SpaceBetween,
            ];
            node.justify = rng.one(&of);
        }
        14 => {
            let of = [LayoutAlign::Start, LayoutAlign::End, LayoutAlign::Baseline];
            (node.align, node.align_self) = (rng.one(&of), rng.chance(40).then(|| rng.one(&of)));
        }
        15 => (node.margin_auto.left, node.margin_auto.right) = (rng.chance(50), rng.chance(50)),
        16 => node.scrollbar_width = rng.below(2),
        17 => {
            let of = [LayoutOverflow::Scroll, LayoutOverflow::Clip, LayoutOverflow::Visible];
            let (columns, rows) = (rng.one(&of), rng.one(&of));
            (node.overflow_x, node.overflow_y) = (Some(columns), Some(rows));
        }
        18 => node.cell_fallback = !node.cell_fallback && node.text.is_none(),
        _ => {
            if let Some(text) = &mut node.text {
                text.size = 1 + rng.below(2);
            }
        }
    }
}

fn set_position(rng: &mut Rng, node: &mut LayoutNode) {
    node.position =
        rng.one(&[LayoutPosition::Static, LayoutPosition::Relative, LayoutPosition::Absolute]);
    let of = [
        LayoutInset::Unset,
        LayoutInset::Unset,
        LayoutInset::Fixed(1),
        LayoutInset::Signed(-1),
        LayoutInset::Percent(5_000),
        LayoutInset::Percent(1_500),
    ];
    node.inset.left = rng.one(&of);
    node.inset.top = rng.one(&of);
    if rng.chance(30) {
        node.inset.right = rng.one(&of);
        node.inset.bottom = rng.one(&of);
    }
}

fn set_calc(rng: &mut Rng, node: &mut LayoutNode) {
    use LayoutCalcProperty as P;
    let property = rng.one(&[P::Width, P::Height, P::MinHeight, P::MaxHeight]);
    node.calc.retain(|calc| calc.property != property);
    if rng.chance(70) {
        let offset = -LayoutCalcLength::OFFSET_SCALE;
        let length = LayoutCalcLength::Sum { basis_points: 10_000, offset };
        node.calc.push(LayoutCalc { property, length });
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

/// What one seed makes: how many children a new element gets at most, how many blocks the page
/// begins with and how often it changes.
#[derive(Clone, Copy)]
pub(super) struct Shape {
    breadth: u32,
    blocks: usize,
    steps: usize,
    /// A column of flex boxes, which the solver keeps the children of.
    column: bool,
}

impl Shape {
    /// Mostly small pages, which show a fault in the fewest nodes. A few have blocks enough for
    /// the root to recognise its children in one pass.
    const fn of(seed: u64) -> Self {
        match seed % 8 {
            0 => Self { breadth: 1, blocks: 18, steps: 20, column: true },
            1 => Self { breadth: 2, blocks: 20, steps: 16, column: false },
            2 | 3 => Self { breadth: 3, blocks: 2, steps: 12, column: false },
            _ => Self { breadth: 1, blocks: 1, steps: 8, column: false },
        }
    }
}

/// A tree under change.
pub(super) struct Page {
    rng: Rng,
    root: LayoutNode,
    ids: u64,
    shape: Shape,
    /// Whether a change may use any class instead of the common ones.
    wide: bool,
}

impl Page {
    fn new(seed: u64) -> Self {
        let shape = Shape::of(seed);
        let mut root = LayoutNode::new(1);
        root.display = LayoutDisplay::Block;
        // The first numbers of the generator are as alike as their seeds.
        let mut rng = Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
        rng.below(1);
        let wide = rng.chance(50);
        let mut page = Self { rng, root, ids: 1, shape, wide };
        for _ in 0..shape.blocks {
            let mut block = page.element(0);
            (block.display, block.shrink_to_fit) = (LayoutDisplay::Block, false);
            page.root.push_child(block);
        }
        if shape.column {
            page.stack();
        }
        page
    }

    /// Make the root a column of boxes that keep their height, which may scroll.
    fn stack(&mut self) {
        self.root.display = LayoutDisplay::Flex;
        self.root.overflow_y = self.rng.chance(50).then_some(LayoutOverflow::Scroll);
        for index in 0..self.root.children.len() {
            if index % 3 != 0 {
                let child = self.root.child_mut(index);
                (child.display, child.flex_shrink) = (LayoutDisplay::Flex, 0);
            }
        }
    }

    /// Every step of the page `seed` makes.
    pub(super) fn steps(seed: u64) -> Vec<Step> {
        let mut page = Self::new(seed);
        let mut columns = 6 + page.rng.below(14);
        let mut steps = Vec::with_capacity(page.shape.steps);
        let mut done = String::new();
        for _ in 0..page.shape.steps {
            // Sometimes the host names nothing.
            let told = !page.rng.chance(20);
            steps.push(Step {
                root: page.root.clone(),
                columns,
                told,
                done: std::mem::take(&mut done),
            });
            for _ in 0..=page.rng.below(3) {
                done.push_str(&page.edit());
                done.push_str("; ");
            }
            if page.rng.chance(6) {
                columns = 6 + page.rng.below(14);
                done.push_str("resize");
            }
        }
        steps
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
        for _ in 0..=self.rng.below(self.shape.breadth) {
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
    }

    /// One random edit, described.
    fn edit(&mut self) -> String {
        let kind = self.rng.one(&[0, 0, 0, 1, 1, 1, 2, 3, 3, 3, 4, 5, 6, 7, 8]);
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
                let wide = self.wide;
                self.change(&path, |rng, node| set_class(rng, node, wide));
                "class"
            }
            4 => {
                self.change(&path, set_display);
                "display"
            }
            6 => {
                let fresh: Vec<_> =
                    (0..self.rng.below(4)).map(|_| Rc::new(self.content(depth))).collect();
                self.change(&path, |_, node| node.children = fresh);
                "replace"
            }
            7 => {
                self.reparent(&path);
                "reparent"
            }
            8 => {
                // Another box may take the place of the one that leaves.
                let (last, up) = path.split_last().expect("below the root");
                let fresh = self.rng.chance(50).then(|| Rc::new(self.content(depth)));
                self.change(up, |_, node| {
                    node.children.splice(*last..=*last, fresh);
                });
                "leave"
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
        format!("{name} at {path:?}")
    }

    /// Move a child of the box at `path` into any box.
    fn reparent(&mut self, path: &[usize]) {
        let mut held = None;
        self.change(path, |rng, node| {
            if !node.children.is_empty() {
                held = Some(node.children.remove(rng.index(node.children.len())));
            }
        });
        if let (Some(child), Some(to)) = (held, self.pick(false)) {
            self.change(&to, |rng, node| {
                node.children.insert(rng.index(node.children.len() + 1), child);
            });
        }
    }
}
