//! Random pages of nested scroll containers and boxes that leave the flow: a layout whose
//! containers were only scrolled, or that was solved again in part, is the one a fresh solve
//! finds, and what it says of the boxes in view is what a look at every box says.

use std::rc::Rc;
use std::sync::Arc;

use super::*;

mod drawn;
mod local;

struct Rng(u64);

impl Rng {
    fn below(&mut self, bound: u32) -> u32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        u32::try_from(self.0 % u64::from(bound)).expect("below a u32 bound")
    }

    fn chance(&mut self, percent: u32) -> bool {
        self.below(100) < percent
    }

    fn index(&mut self, bound: usize) -> usize {
        usize::try_from(self.below(u32::try_from(bound).expect("bound"))).expect("index")
    }
}

const OVERLAY_ID: u64 = 1_000_000;

struct Page {
    rng: Rng,
    next: u64,
    /// Roots of overlays among the nodes, by id.
    roots: Vec<u64>,
}

fn text(content: &str, inline: bool) -> LayoutText {
    let policy = LayoutTextPolicy { inline, ..LayoutTextPolicy::default() };
    LayoutText { content: Arc::from(content), policy, size: 1, measure: None }
}

impl Page {
    fn node(&mut self) -> LayoutNode {
        self.next += 1;
        LayoutNode::new(self.next)
    }

    fn leaf(&mut self) -> LayoutNode {
        let mut leaf = self.node();
        if self.rng.chance(50) {
            let words = 1 + self.rng.index(6);
            leaf.text = Some(text(&vec!["word"; words].join(" "), false));
        } else {
            leaf.width = LayoutLength::fixed(1 + self.rng.below(9));
            leaf.height = LayoutLength::fixed(self.rng.below(4));
        }
        leaf
    }

    /// A paragraph with an inline box in it, and sometimes a node no line has a place for.
    fn paragraph(&mut self) -> LayoutNode {
        let mut block = self.node();
        block.display = LayoutDisplay::Block;
        let mut span = self.node();
        span.display = LayoutDisplay::Inline;
        for _ in 0..=self.rng.below(2) {
            let mut run = self.node();
            run.display = LayoutDisplay::Inline;
            run.text = Some(text("some words on lines ", true));
            span.push_child(run);
        }
        if self.rng.chance(20) {
            let mut gone = self.leaf();
            gone.display = LayoutDisplay::None;
            span.push_child(gone);
        }
        block.push_child(span);
        block
    }

    fn scrolls(&mut self, node: &mut LayoutNode) {
        node.overflow_y = Some(LayoutOverflow::Scroll);
        if self.rng.chance(30) {
            node.overflow_x = Some(LayoutOverflow::Scroll);
        }
        node.height = LayoutLength::fixed(2 + self.rng.below(6));
        if self.rng.chance(30) {
            node.padding = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
        }
        node.scrollbar_width = self.rng.below(2);
        node.reverse = self.rng.chance(10);
        node.rtl = self.rng.chance(10);
    }

    fn inset(&mut self) -> LayoutInset {
        match self.rng.below(3) {
            0 => LayoutInset::Fixed(self.rng.below(3)),
            _ => LayoutInset::Unset,
        }
    }

    fn insets(&mut self) -> LayoutPositionInsets {
        LayoutPositionInsets {
            top: self.inset(),
            right: LayoutInset::Unset,
            bottom: LayoutInset::Unset,
            left: self.inset(),
        }
    }

    fn box_of(&mut self, depth: u32) -> LayoutNode {
        if depth == 0 || self.rng.chance(25) {
            return self.leaf();
        }
        if self.rng.chance(15) {
            return self.paragraph();
        }
        let mut node = self.node();
        for _ in 0..=self.rng.below(5) {
            let child = self.box_of(depth - 1);
            node.push_child(child);
        }
        node.translated = self.rng.chance(10);
        match self.rng.below(12) {
            0..=3 => self.scrolls(&mut node),
            4 => node.overflow_y = Some(LayoutOverflow::Hidden),
            5 | 6 => {
                node.position = LayoutPosition::Sticky;
                node.inset.top = LayoutInset::Fixed(self.rng.below(2));
                if self.rng.chance(20) {
                    node.inset.left = LayoutInset::Fixed(1);
                }
            }
            7 => {
                node.position = LayoutPosition::Absolute;
                node.inset = self.insets();
            }
            8 if self.rng.chance(40) => {
                node.position = LayoutPosition::Fixed;
                node.inset = self.insets();
            }
            9 => {
                node.position = LayoutPosition::Relative;
                node.inset.top = LayoutInset::Signed(-1);
            }
            10 if self.rng.chance(40) => {
                node.overlay = true;
                self.roots.push(node.id);
            }
            _ => {}
        }
        node
    }

    fn overlays(&mut self, root: &LayoutNode) -> Vec<LayoutOverlay> {
        let mut nodes = Vec::new();
        every(root, &mut |node| nodes.push(node.clone()));
        let mut made = Vec::new();
        for id in self.roots.clone() {
            let Some(held) = nodes.iter().find(|node| node.id == id) else { continue };
            let anchor = nodes[self.rng.index(nodes.len())].id;
            let rule = LayoutOverlayRule::Anchored {
                anchor,
                side: LayoutOverlaySide::Bottom,
                align: LayoutOverlayAlign::Start,
                offset: 0,
                cross_offset: 1,
                flip: true,
                padding: 0,
            };
            let placed = self.rng.chance(60);
            every(held, &mut |node| {
                let copy = OVERLAY_ID + node.id;
                made.push(if placed {
                    LayoutOverlay::placed(copy, node.id, id, rule, 1)
                } else {
                    LayoutOverlay::retained(copy, node.id, id, 3, 2, 1)
                });
            });
        }
        if self.rng.chance(20) {
            let rect = LayoutRect { x: 1, y: 1, width: 4, height: 2 };
            let owner = nodes[self.rng.index(nodes.len())].id;
            let clips = self.rng.chance(50);
            made.push(LayoutOverlay::rectangle(OVERLAY_ID, owner, rect, 2, clips));
        }
        made
    }
}

fn every(node: &LayoutNode, visit: &mut impl FnMut(&LayoutNode)) {
    visit(node);
    node.children.iter().for_each(|child| every(child, visit));
}

fn page(seed: u64) -> (Page, LayoutRequest) {
    let rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut page = Page { rng, next: 0, roots: Vec::new() };
    let viewport =
        LayoutViewport { columns: 12 + page.rng.below(20), rows: 5 + page.rng.below(12) };
    let mut root = page.node();
    root.height = LayoutLength::fixed(viewport.rows);
    root.width = LayoutLength::fixed(viewport.columns);
    root.overflow_y = Some(LayoutOverflow::Scroll);
    for _ in 0..3 + page.rng.below(8) {
        let child = page.box_of(3);
        root.push_child(child);
    }
    root.fit_height = page.rng.chance(10);
    let mut request = LayoutRequest::new(viewport, root);
    if page.rng.chance(50) {
        request.units = LayoutUnits { columns: 3, rows: 5 };
    }
    request.overlays = page.overlays(&request.root.clone());
    (page, request)
}

/// Some containers of `root`, or all of them, and where each is to stand.
fn asks(rng: &mut Rng, root: &LayoutNode, all: bool) -> Vec<LayoutScrollAsk> {
    let mut containers = Vec::new();
    every(root, &mut |node| {
        if node.overflow_y == Some(LayoutOverflow::Scroll) {
            containers.push((node.id, node.generation, node.scroll));
        }
    });
    let mut asks = Vec::new();
    for (node_id, generation, held) in containers {
        if all || asks.is_empty() || rng.chance(30) {
            let rows = if rng.chance(85) { rng.below(40) } else { held.rows };
            let columns = if rng.chance(20) { rng.below(6) } else { held.columns };
            asks.push(LayoutScrollAsk {
                node_id,
                generation,
                scroll: LayoutScroll { columns, rows },
                named: LayoutScrollAxes { columns: true, rows: true },
            });
        }
    }
    asks
}

/// The nodes of `root` with what makes them differ, one on each line.
fn outline(node: &LayoutNode, depth: usize, out: &mut String) {
    use std::fmt::Write;
    let (top, left) = (node.inset.top, node.inset.left);
    let content = node.text.as_ref().map_or("", |text| &*text.content);
    writeln!(
        out,
        "{:depth$}{} {:?} {:?} {:?} {top:?} {left:?} overflow {:?} {:?} scroll {:?} height {:?} \
         overlay {} translated {} {content}",
        "",
        node.id,
        node.display,
        node.position,
        node.margin.top,
        node.overflow_x,
        node.overflow_y,
        node.scroll,
        node.height,
        node.overlay,
        node.translated,
        depth = depth * 2
    )
    .expect("write");
    node.children.iter().for_each(|child| outline(child, depth + 1, out));
}

fn change(node: &mut LayoutNode, id: u64, edit: &mut impl FnMut(&mut LayoutNode)) -> bool {
    if node.id == id {
        edit(node);
        return true;
    }
    let holder = node.children.iter().position(|child| {
        let mut holds = false;
        every(child, &mut |node| holds |= node.id == id);
        holds
    });
    holder.is_some_and(|at| change(Rc::make_mut(&mut node.children[at]), id, edit))
}

fn intents(asks: &[LayoutScrollAsk]) -> Vec<LayoutScrollIntent> {
    let axes = [crate::ScrollAxis::Columns, crate::ScrollAxis::Rows];
    let of = |ask: &LayoutScrollAsk| {
        let (id, generation) = (ask.node_id, ask.generation);
        axes.map(|axis| LayoutScrollIntent::new(id, generation, axis))
    };
    asks.iter().flat_map(of).collect()
}

/// The child each container begins with, by a look at every node of `root`.
fn anchors_by_hand(root: &LayoutNode, told: &LayoutPlacements) -> Vec<LayoutVisibleChildAnchor> {
    let at = |id: u64| told.at(told.presented(id).expect("a placement")).expect("a placement");
    let mut anchors = Vec::new();
    every(root, &mut |owner| {
        let held = at(owner.id);
        if !held.visible || !held.scroll_axes.rows {
            return;
        }
        let tops = owner.children.iter().filter_map(|child| {
            let anchored = child.is_in_flow()
                && child.position != LayoutPosition::Sticky
                && !child.scroll_style.unanchored;
            let placed = at(child.id);
            let top = i64::from(placed.rect.y) - i64::from(held.content_rect.y);
            let shows = anchored
                && placed.visible
                && placed.rect.height > 0
                && top + i64::from(placed.rect.height) > 0
                && top.max(0) < i64::from(held.content_rect.height);
            shows.then_some((top > 0, top.abs(), top, child))
        });
        // Children that stand alike are told apart by their order.
        let Some((_, _, top, child)) = tops.min_by_key(|(below, far, ..)| (*below, *far)) else {
            return;
        };
        anchors.push(LayoutVisibleChildAnchor {
            owner_id: owner.id,
            owner_generation: owner.generation,
            child_id: child.id,
            child_generation: child.generation,
            intra_child_row: u32::try_from((-top).max(0)).expect("row"),
            viewport_row: u32::try_from(top.max(0)).expect("row"),
        });
    });
    anchors.sort_by_key(|anchor| anchor.owner_id);
    anchors
}

fn assert_like_fresh(label: &str, kept: &LayoutResult, fresh: &LayoutResult, root: &LayoutNode) {
    assert_eq!(kept.viewport, fresh.viewport, "{label}");
    let (held, anew) = (&kept.placements, &fresh.placements);
    assert_eq!(held.len(), anew.len(), "{label}");
    for index in 0..anew.len() {
        let same = held.at(index) == anew.at(index)
            && held.exact_at(index) == anew.exact_at(index)
            && held.parts_at(index) == anew.parts_at(index);
        if !same {
            let mut tree = String::new();
            outline(root, 0, &mut tree);
            let (held, anew) = (held.at(index), anew.at(index));
            panic!("{label}, box {index} is\n{held:?}, not\n{anew:?}, in\n{tree}");
        }
    }
    assert_eq!(kept.geometry_hash(), fresh.geometry_hash(), "{label}");
    let shown: Vec<usize> =
        (0..held.len()).filter(|at| held.at(*at).is_some_and(|told| told.visible)).collect();
    assert_eq!(held.in_view(), shown, "{label}");
    assert_eq!(held.scroll_anchors(), anchors_by_hand(root, held), "{label}");
    local::assert_told_as_kept(label, held);
    assert!(held.frame_count() <= FRAMES_PER_BOX * held.len() + 1, "{label}");
}

/// The most frames a box opens, or its copy in an overlay. The host refuses a layout with more.
const FRAMES_PER_BOX: usize = 3;

#[test]
fn a_box_opens_three_frames_at_most() {
    let mut moved = LayoutNode::new(2);
    moved.translated = true;
    for position in [LayoutPosition::Absolute, LayoutPosition::Fixed, LayoutPosition::Sticky] {
        let mut port = LayoutNode::new(3);
        port.position = position;
        port.translated = true;
        port.overflow_y = Some(LayoutOverflow::Scroll);
        let mut around = moved.clone();
        around.push_child(port);
        let mut root = LayoutNode::new(1);
        root.push_child(around);
        let request = LayoutRequest::new(LayoutViewport { columns: 9, rows: 9 }, root);
        let solved = LayoutAdapter::new().solve(&request).expect("layout");
        // Beside them those of the viewport and of the box around it.
        assert_eq!(solved.placements.frame_count(), 2 + FRAMES_PER_BOX, "{position:?}");
    }
}

#[test]
fn a_scrolled_page_is_the_page_a_fresh_solve_finds() {
    let (mut moved, mut declined, mut edited, mut alike) = (0, 0, 0, 0);
    let mut brought = 0;
    let mut compared = 0;
    for seed in 1..=150_u64 {
        let (mut page, mut request) = page(seed);
        let adapter = LayoutAdapter::new();
        let mut cache = LayoutCache::new();
        let Ok(mut before) = adapter.solve_incremental(&request, &mut cache, &[]) else { continue };
        // One that is reversed opens at its end until it is told where to stand.
        let mut told = std::collections::BTreeMap::new();
        for step in 0..12 {
            let label = format!("seed {seed} step {step}");
            let edits = page.rng.chance(30);
            // A container nobody scrolls keeps its first child in place when what is above that
            // changes, which a fresh solve knows nothing of.
            let asks = asks(&mut page.rng, &request.root, edits);
            let mut dirty = Vec::new();
            if edits {
                let id = 1 + u64::from(page.rng.below(u32::try_from(page.next).expect("nodes")));
                let margin = i32::try_from(page.rng.below(3)).expect("margin");
                change(&mut request.root, id, &mut |node| node.margin.top = margin);
                dirty.push(id);
            }
            for ask in &asks {
                told.insert(ask.node_id, *ask);
                let scroll = ask.scroll;
                change(&mut request.root, ask.node_id, &mut |node| node.scroll = scroll);
            }
            let at = (request.viewport, request.units, &*request.overlays);
            let scrolled =
                if dirty.is_empty() { cache.scroll(at, &asks).expect("scroll") } else { None };
            let items = Arc::clone(before.placements.items());
            let kept = if let Some(kept) = scrolled {
                moved += 1;
                assert!(Arc::ptr_eq(&items, kept.placements.items()), "{label} copied boxes");
                kept
            } else {
                *(if dirty.is_empty() { &mut declined } else { &mut edited }) += 1;
                adapter
                    .solve_incremental_with_scroll_intents(
                        &request,
                        &mut cache,
                        &dirty,
                        &intents(&asks),
                    )
                    .expect("update")
            };
            let told: Vec<LayoutScrollAsk> = told.values().copied().collect();
            let fresh = adapter
                .solve_incremental_with_scroll_intents(
                    &request,
                    &mut LayoutCache::new(),
                    &[],
                    &intents(&told),
                )
                .expect("fresh solve");
            assert_like_fresh(&label, &kept, &fresh, &request.root);
            let units = kept.placements.units();
            let steps: Vec<_> =
                kept.placements.translated().map(|at| (at, units.point((2, -1)))).collect();
            let drawn = |result: &LayoutResult| LayoutResult {
                placements: result.placements.moved(&steps).expect("moved boxes"),
                ..result.clone()
            };
            assert_like_fresh(&label, &drawn(&kept), &drawn(&fresh), &request.root);
            let moved_for_real = drawn(&kept).placements;
            brought +=
                drawn::assert_drawn_like_moved(&label, &kept.placements, &moved_for_real, (2, -1));
            compared += drawn::assert_drawn_box_by_box(&label, &kept.placements);
            let same = local::assert_changes_told(&label, &kept.placements, &before.placements);
            alike += usize::from(same);
            local::assert_changes_told(&label, &drawn(&kept).placements, &kept.placements);
            before = kept;
        }
    }
    assert!(compared > 1_000, "{compared} transformed boxes compared");
    assert!(brought > 500, "{brought} brought into view");
    assert!(alike > 500, "{alike} kept their nodes");
    assert!(moved > 500, "{moved} scrolled, {declined} declined, {edited} edited");
}
