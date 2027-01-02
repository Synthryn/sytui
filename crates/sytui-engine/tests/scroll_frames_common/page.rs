//! A random page and its random changes.

use std::collections::BTreeSet;
use std::rc::Rc;

use sytui_engine::{
    LayoutAlign, LayoutAxis, LayoutDisplay, LayoutInset, LayoutInsets, LayoutJustify, LayoutLength,
    LayoutNode, LayoutOverflow, LayoutOverlay, LayoutOverlayAlign, LayoutOverlayInset,
    LayoutOverlayRule, LayoutOverlaySide, LayoutPosition, LayoutPositionInsets, LayoutRequest,
    LayoutScrollIntent, LayoutText, LayoutTextPolicy, LayoutUnits, LayoutViewport,
    LayoutWhiteSpace, PixelDimensions, ScrollAxis,
};

use super::overlays::Rules;
use super::random::Random;
use super::tree;

const ROOT: u64 = 1;
/// What an overlay entry adds to the id of the node it shows.
const OVERLAY_IDS: u64 = 1_000_000;
/// A request past every end.
const PAST_THE_END: u32 = 500;
const MAX_DEPTH: u32 = 5;
/// Pages from this seed on also centre what they hold, which leaves boxes on half rows and columns.
pub(crate) const CENTRED: u64 = 100_000;
const WORDS: [&str; 10] =
    ["row", "日本", "a", "漢字かな", "offset", "é", "🙂", "long-word-in-a-line", "of", "스크롤"];

/// A box drawn above the page beside another one.
#[derive(Clone, Copy)]
struct Menu {
    root: u64,
    rule: LayoutOverlayRule,
}

pub(crate) struct Page {
    pub(crate) request: LayoutRequest,
    /// What the host scrolled in the last step.
    pub(crate) intents: Vec<LayoutScrollIntent>,
    /// The nodes the last step changed.
    pub(crate) changed: BTreeSet<u64>,
    /// What the last step did, to be told when it fails.
    pub(crate) done: Vec<&'static str>,
    random: Random,
    centres: bool,
    next_id: u64,
    menus: Vec<Menu>,
}

const fn holds_boxes(node: &LayoutNode) -> bool {
    node.text.is_none() && !matches!(node.display, LayoutDisplay::Inline)
}

fn scrolls(node: &LayoutNode) -> bool {
    [node.overflow_x, node.overflow_y]
        .iter()
        .any(|overflow| overflow.is_some_and(LayoutOverflow::contains))
}

impl Page {
    pub(crate) fn new(seed: u64) -> Self {
        let mut random = Random::new(seed);
        let units = match random.below(4) {
            0 => pixels(10, 20),
            1 => pixels(9, 19),
            _ => LayoutUnits::CELL,
        };
        let viewport =
            LayoutViewport { columns: random.within(12, 40), rows: random.within(5, 16) };
        let mut root = LayoutNode::new(ROOT);
        root.width = LayoutLength::percent(10_000);
        root.height = LayoutLength::percent(10_000);
        let mut page = Self {
            request: LayoutRequest { units, ..LayoutRequest::new(viewport, LayoutNode::new(ROOT)) },
            intents: Vec::new(),
            changed: BTreeSet::new(),
            done: Vec::new(),
            random,
            centres: seed >= CENTRED,
            next_id: ROOT + 1,
            menus: Vec::new(),
        };
        if page.random.chance(30) {
            page.scroll_box(&mut root);
        }
        for _ in 0..page.random.within(2, 4) {
            let child = page.any(1);
            root.push_child(child);
        }
        page.request.root = root;
        for _ in 0..page.random.below(3) {
            page.add_menu();
        }
        page.settle();
        page
    }

    const fn take_id(&mut self) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        id
    }

    /// `cells` rows in units; where units are finer, sometimes with a part of a row.
    fn rows(&mut self, cells: u32) -> u32 {
        let unit = self.request.units.rows;
        cells * unit + self.part(unit)
    }

    fn columns(&mut self, cells: u32) -> u32 {
        let unit = self.request.units.columns;
        cells * unit + self.part(unit)
    }

    fn part(&mut self, unit: u32) -> u32 {
        if self.request.units.is_cell() {
            return 0;
        }
        let parts = [0, 0, unit / 2, unit / 3, unit / 2 - 1, unit / 2 + 1, LayoutUnits::PER_PIXEL];
        self.random.pick(&parts).unwrap_or(0)
    }

    /// Any part of a page, `depth` boxes down.
    fn any(&mut self, depth: u32) -> LayoutNode {
        match self.random.below(10) {
            0..=2 => self.text(false),
            3 => self.solid(),
            _ if depth >= MAX_DEPTH => self.solid(),
            4 => self.paragraph(),
            _ => self.boxed(depth),
        }
    }

    fn words(&mut self) -> String {
        let count = self.random.within(1, 7);
        let words = (0..count).filter_map(|_| self.random.pick(&WORDS)).collect::<Vec<_>>();
        words.join(" ")
    }

    fn text(&mut self, inline: bool) -> LayoutNode {
        let mut node = LayoutNode::new(self.take_id());
        let white_space = if self.random.chance(20) {
            LayoutWhiteSpace::NoWrap
        } else {
            LayoutWhiteSpace::default()
        };
        let truncate = !inline && self.random.chance(10);
        node.text = Some(LayoutText {
            content: self.words().into(),
            policy: LayoutTextPolicy { inline, truncate, white_space, ..Default::default() },
            size: 1,
            measure: None,
        });
        if inline {
            node.display = LayoutDisplay::Inline;
        } else {
            node.flex_shrink = self.random.below(2);
            self.place(&mut node);
        }
        node
    }

    /// A box of a given size with nothing in it.
    fn solid(&mut self) -> LayoutNode {
        let mut node = LayoutNode::new(self.take_id());
        let (width, height) = (self.random.within(1, 12), self.random.within(1, 5));
        node.width = LayoutLength::fixed(self.columns(width));
        node.height = LayoutLength::fixed(self.rows(height));
        node.flex_shrink = self.random.below(2);
        self.place(&mut node);
        node
    }

    /// A block whose children share lines: text, elements around text and boxes among the words.
    fn paragraph(&mut self) -> LayoutNode {
        let mut node = LayoutNode::new(self.take_id());
        node.display = LayoutDisplay::Block;
        self.edges(&mut node);
        for _ in 0..self.random.within(1, 4) {
            let child = match self.random.below(6) {
                0 => {
                    let mut atom = self.solid();
                    atom.position = LayoutPosition::Static;
                    atom.inset = LayoutPositionInsets::default();
                    atom.display = LayoutDisplay::Block;
                    atom.shrink_to_fit = true;
                    atom
                }
                1 | 2 => {
                    let mut span = LayoutNode::new(self.take_id());
                    span.display = LayoutDisplay::Inline;
                    if self.random.chance(30) {
                        span.position = LayoutPosition::Relative;
                        span.inset = self.insets();
                    }
                    let inside = self.text(true);
                    span.push_child(inside);
                    span
                }
                _ => self.text(true),
            };
            node.push_child(child);
        }
        self.place(&mut node);
        node
    }

    fn edges(&mut self, node: &mut LayoutNode) {
        let one = (self.request.units.columns, self.request.units.rows);
        if self.random.chance(20) {
            node.border = LayoutInsets { top: one.1, right: one.0, bottom: one.1, left: one.0 };
        }
        if self.random.chance(20) {
            let (rows, columns) = (self.random.below(2), self.random.below(3));
            let (rows, columns) = (self.rows(rows), self.columns(columns));
            node.padding = LayoutInsets { top: rows, right: columns, bottom: rows, left: columns };
        }
    }

    fn boxed(&mut self, depth: u32) -> LayoutNode {
        let mut node = LayoutNode::new(self.take_id());
        if self.random.chance(30) {
            node.display = LayoutDisplay::Block;
        } else {
            node.direction =
                if self.random.chance(30) { LayoutAxis::Row } else { LayoutAxis::Column };
            node.wrap = self.random.chance(10);
            node.gap = self.random.below(2) * self.request.units.rows;
        }
        node.flex_shrink = self.random.below(2);
        node.flex_grow = self.random.below(2);
        if self.centres && self.random.chance(60) {
            node.align = LayoutAlign::Center;
            node.justify =
                if self.random.chance(50) { LayoutJustify::Center } else { LayoutJustify::Start };
        }
        self.edges(&mut node);
        match self.random.below(10) {
            0..=4 => self.scroll_box(&mut node),
            5 => self.clip_box(&mut node),
            _ => {}
        }
        for _ in 0..self.random.within(1, 6 - depth.min(4)) {
            let child = self.any(depth + 1);
            node.push_child(child);
        }
        self.place(&mut node);
        node
    }

    fn small(&mut self, node: &mut LayoutNode) {
        let (width, height) = (self.random.within(5, 24), self.random.within(2, 7));
        if self.random.chance(60) {
            node.width = LayoutLength::fixed(self.columns(width));
        }
        node.height = LayoutLength::fixed(self.rows(height));
    }

    fn scroll_box(&mut self, node: &mut LayoutNode) {
        self.small(node);
        let way = self.random.pick(&[LayoutOverflow::Scroll, LayoutOverflow::Hidden]);
        match self.random.below(5) {
            0 => node.overflow_x = way,
            1 => (node.overflow_x, node.overflow_y) = (way, way),
            _ => node.overflow_y = way,
        }
        node.follow_end = self.random.chance(25);
        node.reverse = self.random.chance(8);
        node.rtl = self.random.chance(5);
        node.scrollbar_width = self.random.below(2) * self.request.units.columns;
    }

    fn clip_box(&mut self, node: &mut LayoutNode) {
        self.small(node);
        match self.random.below(3) {
            0 => node.overflow_x = Some(LayoutOverflow::Clip),
            1 => node.overflow_y = Some(LayoutOverflow::Clip),
            _ => {
                node.overflow_x = Some(LayoutOverflow::Clip);
                node.overflow_y = Some(LayoutOverflow::Clip);
            }
        }
    }

    fn inset(&mut self, unit: u32) -> LayoutInset {
        let cells = i32::try_from(self.random.below(5)).unwrap_or(0) - 1;
        match self.random.below(6) {
            0 | 1 => LayoutInset::Unset,
            2 => LayoutInset::Percent(cells * 1_500),
            _ => LayoutInset::Signed(cells * i32::try_from(unit).unwrap_or(1)),
        }
    }

    fn insets(&mut self) -> LayoutPositionInsets {
        let LayoutUnits { columns, rows } = self.request.units;
        LayoutPositionInsets {
            top: self.inset(rows),
            right: self.inset(columns),
            bottom: self.inset(rows),
            left: self.inset(columns),
        }
    }

    /// How a box is positioned: mostly in flow.
    fn place(&mut self, node: &mut LayoutNode) {
        node.position = match self.random.below(20) {
            0 | 1 => LayoutPosition::Relative,
            2 | 3 => LayoutPosition::Sticky,
            4 => LayoutPosition::Absolute,
            5 => LayoutPosition::Fixed,
            _ => LayoutPosition::Static,
        };
        node.inset = if node.position == LayoutPosition::Static || self.random.chance(15) {
            LayoutPositionInsets::default()
        } else {
            self.insets()
        };
    }

    fn rule(&mut self) -> Option<LayoutOverlayRule> {
        let beside = tree::ids(&self.request.root, |node| node.id != ROOT);
        let anchor = self.random.pick(&beside)?;
        if self.random.chance(20) {
            let side = |random: &mut Random| {
                let by = random.below(3);
                if random.chance(50) {
                    LayoutOverlayInset::Leading(by)
                } else {
                    LayoutOverlayInset::Trailing(by)
                }
            };
            let owner = self.random.chance(80).then_some(anchor);
            let (column, row) = (side(&mut self.random), side(&mut self.random));
            return Some(LayoutOverlayRule::Within { owner, column, row });
        }
        Some(LayoutOverlayRule::Anchored {
            anchor,
            side: self.random.pick(&[
                LayoutOverlaySide::Bottom,
                LayoutOverlaySide::Top,
                LayoutOverlaySide::Left,
                LayoutOverlaySide::Right,
            ])?,
            align: self.random.pick(&[
                LayoutOverlayAlign::Start,
                LayoutOverlayAlign::Center,
                LayoutOverlayAlign::End,
            ])?,
            offset: i32::try_from(self.random.below(2)).unwrap_or(0),
            cross_offset: i32::try_from(self.random.below(3)).unwrap_or(0) - 1,
            flip: self.random.chance(70),
            padding: i32::try_from(self.random.below(2)).unwrap_or(0),
        })
    }

    /// Opens a menu beside a box of the page. It is mounted in any box, often one that scrolls.
    fn add_menu(&mut self) {
        let Some(rule) = self.rule() else { return };
        let holders = tree::ids(&self.request.root, holds_boxes);
        let Some(holder) = self.random.pick(&holders) else { return };
        let mut menu = self.boxed(MAX_DEPTH - 1);
        menu.overlay = true;
        menu.position = LayoutPosition::Static;
        menu.inset = LayoutPositionInsets::default();
        self.menus.push(Menu { root: menu.id, rule });
        self.changed.extend([holder, menu.id]);
        tree::edit(&mut self.request.root, holder, |holder| holder.push_child(menu));
    }

    pub(crate) fn rules(&self) -> Rules {
        self.menus.iter().map(|menu| (menu.root, menu.rule)).collect()
    }

    /// One step of a page in use: a few changes that reach the screen together.
    pub(crate) fn step(&mut self) {
        self.intents.clear();
        self.changed.clear();
        self.done.clear();
        let changes = if self.random.chance(60) { 1 } else { self.random.within(2, 4) };
        for _ in 0..changes {
            self.change();
        }
        self.settle();
    }

    fn change(&mut self) {
        let (name, change): (_, fn(&mut Self)) = match self.random.below(100) {
            0..50 => ("scroll", Self::scroll),
            50..58 => ("text", Self::retype),
            58..64 => ("size", Self::resize),
            64..72 => ("insert", Self::insert),
            72..78 => ("remove", Self::remove),
            78..83 => ("move", Self::move_to_another_box),
            83..88 => ("scroll box or not", Self::toggle_scroll_box),
            88..91 => ("position", Self::reposition),
            91..94 => ("terminal size", Self::resize_screen),
            94..97 => ("menu", Self::add_menu),
            _ => ("menu gone", Self::close_menu),
        };
        self.done.push(name);
        change(self);
    }

    fn scroll(&mut self) {
        let boxes = tree::ids(&self.request.root, scrolls);
        let Some(id) = self.random.pick(&boxes) else { return };
        let units = self.request.units;
        let generation = 1;
        let told = |random: &mut Random, held: u32, unit: u32| match random.below(10) {
            0 => 0,
            1 => PAST_THE_END * unit,
            2..=5 => held.saturating_add(random.within(1, 3) * unit),
            6 | 7 => held.saturating_sub(random.within(1, 3) * unit),
            _ => random.below(20) * unit,
        };
        let named = self.random.chance(85);
        let (rows, columns) = match self.random.below(4) {
            0 => (false, true),
            1 => (true, true),
            _ => (true, false),
        };
        let random = &mut self.random;
        tree::edit(&mut self.request.root, id, |node| {
            if rows {
                node.scroll.rows = told(random, node.scroll.rows, units.rows);
            }
            if columns {
                node.scroll.columns = told(random, node.scroll.columns, units.columns);
            }
        });
        self.changed.insert(id);
        for (axis, scrolled) in [(ScrollAxis::Rows, rows), (ScrollAxis::Columns, columns)] {
            let intent = LayoutScrollIntent::new(id, generation, axis);
            if scrolled && named && !self.intents.contains(&intent) {
                self.intents.push(intent);
            }
        }
    }

    fn retype(&mut self) {
        let texts = tree::ids(&self.request.root, |node| node.text.is_some());
        let Some(id) = self.random.pick(&texts) else { return };
        let (words, more) = (self.words(), self.random.chance(50));
        tree::edit(&mut self.request.root, id, |node| {
            node.content_revision += 1;
            if let Some(text) = node.text.as_mut() {
                let content =
                    if more { format!("{} {words}", text.content) } else { words.clone() };
                text.content = content.into();
            }
        });
        self.changed.insert(id);
    }

    fn resize(&mut self) {
        let boxes = tree::ids(&self.request.root, |node| {
            node.id != ROOT && matches!(node.height, LayoutLength::Fixed(_))
        });
        let Some(id) = self.random.pick(&boxes) else { return };
        let (width, height) = (self.random.within(1, 20), self.random.within(1, 7));
        let (width, height) = (self.columns(width), self.rows(height));
        tree::edit(&mut self.request.root, id, |node| {
            node.width = LayoutLength::fixed(width);
            node.height = LayoutLength::fixed(height);
        });
        self.changed.insert(id);
    }

    fn insert(&mut self) {
        let holders = tree::ids(&self.request.root, holds_boxes);
        let Some(holder) = self.random.pick(&holders) else { return };
        let child = self.any(MAX_DEPTH - 2);
        self.changed.insert(child.id);
        self.put(holder, Rc::new(child));
    }

    /// Puts `child` in `holder`, more often behind everything in it than anywhere else.
    fn put(&mut self, holder: u64, child: Rc<LayoutNode>) {
        let (at_end, anywhere) = (self.random.chance(50), self.random.below(100) as usize);
        tree::edit(&mut self.request.root, holder, |holder| {
            let count = holder.children.len();
            let index = if at_end { count } else { anywhere % (count + 1) };
            holder.children.insert(index, child);
        });
        self.changed.insert(holder);
    }

    fn remove(&mut self) {
        let Some(id) = self.any_but_the_root() else { return };
        if let Some(parent) = tree::parent_of(&self.request.root, id) {
            tree::take(&mut self.request.root, id);
            self.changed.insert(parent);
        }
    }

    fn any_but_the_root(&mut self) -> Option<u64> {
        let all = tree::ids(&self.request.root, |node| node.id != ROOT && !node.overlay);
        self.random.pick(&all)
    }

    fn move_to_another_box(&mut self) {
        let Some(id) = self.any_but_the_root() else { return };
        let Some(moved) = tree::find(&self.request.root, id) else { return };
        // A piece of a line stays in its paragraph.
        if moved.display == LayoutDisplay::Inline || moved.shrink_to_fit {
            return;
        }
        let inside = tree::ids(moved, |_| true);
        let mut holders = tree::ids(&self.request.root, holds_boxes);
        holders.retain(|holder| !inside.contains(holder));
        let Some(holder) = self.random.pick(&holders) else { return };
        let Some(parent) = tree::parent_of(&self.request.root, id) else { return };
        if let Some(moved) = tree::take(&mut self.request.root, id) {
            self.changed.extend([parent, id]);
            self.put(holder, moved);
        }
    }

    fn toggle_scroll_box(&mut self) {
        let boxes =
            tree::ids(&self.request.root, |node| node.id != ROOT && node.children.len() > 1);
        let Some(id) = self.random.pick(&boxes) else { return };
        let mut changed = LayoutNode::new(id);
        self.scroll_box(&mut changed);
        tree::edit(&mut self.request.root, id, |node| {
            let scrolled = scrolls(node);
            node.overflow_x = changed.overflow_x.filter(|_| !scrolled);
            node.overflow_y = changed.overflow_y.filter(|_| !scrolled);
            if !scrolled {
                node.height = changed.height;
            }
        });
        self.changed.insert(id);
    }

    fn reposition(&mut self) {
        let boxes = tree::ids(&self.request.root, |node| {
            node.id != ROOT && !node.overlay && holds_boxes(node) && !node.shrink_to_fit
        });
        let Some(id) = self.random.pick(&boxes) else { return };
        let mut changed = LayoutNode::new(id);
        self.place(&mut changed);
        tree::edit(&mut self.request.root, id, |node| {
            (node.position, node.inset) = (changed.position, changed.inset);
        });
        self.changed.insert(id);
    }

    fn resize_screen(&mut self) {
        self.request.viewport =
            LayoutViewport { columns: self.random.within(10, 44), rows: self.random.within(4, 18) };
    }

    fn close_menu(&mut self) {
        let roots = self.menus.iter().map(|menu| menu.root).collect::<Vec<_>>();
        let Some(root) = self.random.pick(&roots) else { return };
        if let Some(parent) = tree::parent_of(&self.request.root, root) {
            tree::take(&mut self.request.root, root);
            self.changed.insert(parent);
        }
    }

    /// Lists an entry for every node of the menus whose box and anchor are still there, and
    /// forgets the changes to nodes that are gone.
    fn settle(&mut self) {
        let root = &self.request.root;
        let here: BTreeSet<u64> = tree::ids(root, |_| true).into_iter().collect();
        self.changed.retain(|id| here.contains(id));
        self.intents.retain(|intent| here.contains(&intent.node_id));
        // A menu can be beside a box in one that was opened before it, and in no other.
        let mut open = here.clone();
        for menu in &self.menus {
            if let Some(node) = tree::find(root, menu.root) {
                for id in tree::ids_in_menu(node) {
                    open.remove(&id);
                }
            }
        }
        self.request.overlays.clear();
        let mut kept = Vec::new();
        for menu in std::mem::take(&mut self.menus) {
            let anchor = match menu.rule {
                LayoutOverlayRule::Anchored { anchor, .. }
                | LayoutOverlayRule::Arrow { anchor, .. } => Some(anchor),
                LayoutOverlayRule::Within { owner, .. } => owner,
            };
            let Some(node) = tree::find(root, menu.root) else { continue };
            if anchor.is_some_and(|anchor| !open.contains(&anchor)) {
                continue;
            }
            let z_index = i32::try_from(kept.len()).unwrap_or(0) + 1;
            let owners = tree::ids_in_menu(node);
            self.request.overlays.extend(owners.iter().map(|owner| {
                LayoutOverlay::placed(OVERLAY_IDS + owner, *owner, menu.root, menu.rule, z_index)
            }));
            open.extend(owners);
            kept.push(menu);
        }
        self.menus = kept;
    }
}

fn pixels(width: u32, height: u32) -> LayoutUnits {
    PixelDimensions::try_new(width, height).map_or(LayoutUnits::CELL, LayoutUnits::pixels)
}
