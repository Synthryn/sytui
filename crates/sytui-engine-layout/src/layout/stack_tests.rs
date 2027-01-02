//! Randomized edits of long columns: every incremental solve equals a full solve of the same
//! request, whether the column keeps a stack or falls back to the full runtime solve.

use std::rc::Rc;
use std::sync::Arc;

use super::paths::NodePlaces;
use super::reuse::RUNS_REUSED;
use super::solver::STACKS_OFF;
use super::*;

/// A small deterministic generator, so a failing case reproduces from its seed.
struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }

    fn below(&mut self, bound: u32) -> u32 {
        u32::try_from(self.next() % u64::from(bound)).expect("below a u32 bound")
    }

    fn index(&mut self, bound: usize) -> usize {
        usize::try_from(self.next() % u64::try_from(bound).expect("bound")).expect("index")
    }

    fn chance(&mut self, percent: u32) -> bool {
        self.below(100) < percent
    }
}

fn words(rng: &mut Rng) -> Arc<str> {
    let count = 1 + rng.below(14);
    (0..count).map(|_| "x".repeat(1 + rng.index(7))).collect::<Vec<_>>().join(" ").into()
}

fn text_leaf(rng: &mut Rng, id: u64) -> LayoutNode {
    let mut node = LayoutNode::new(id);
    node.text = Some(LayoutText {
        content: words(rng),
        policy: LayoutTextPolicy::default(),
        size: 1,
        measure: None,
    });
    node
}

fn cells(rng: &mut Rng, bound: u32) -> i32 {
    i32::try_from(rng.below(bound)).expect("cells")
}

/// One child of a column: a text leaf, a row of runs, or a sized box, with a random style.
/// `hostile` is the percent chance of a style no stack can hold.
fn child(rng: &mut Rng, ids: &mut u64, hostile: u32) -> LayoutNode {
    *ids += 1;
    let id = *ids;
    let mut node = match rng.below(3) {
        0 => text_leaf(rng, id),
        1 => {
            let mut row = LayoutNode::new(id);
            row.direction = LayoutAxis::Row;
            for _ in 0..=rng.below(3) {
                *ids += 1;
                row.push_child(text_leaf(rng, *ids));
            }
            row
        }
        _ => {
            let mut sized = LayoutNode::new(id);
            sized.intrinsic = Some(LayoutSize { width: 1 + rng.below(12), height: rng.below(4) });
            sized
        }
    };
    if rng.chance(20) {
        node.margin.top = cells(rng, 3);
        node.margin.bottom = cells(rng, 3);
    }
    if rng.chance(hostile) {
        node.margin.top = -1;
    }
    if rng.chance(8) {
        node.padding = LayoutInsets {
            top: rng.below(2),
            right: rng.below(2),
            bottom: rng.below(2),
            left: rng.below(2),
        };
        node.border = LayoutInsets {
            top: rng.below(2),
            right: rng.below(2),
            bottom: rng.below(2),
            left: rng.below(2),
        };
    }
    if rng.chance(8) {
        node.content_box = true;
    }
    if rng.chance(hostile) {
        node.overflow_y =
            Some(if rng.chance(50) { LayoutOverflow::Hidden } else { LayoutOverflow::Scroll });
    }
    if rng.chance(8) {
        node.flex_basis = LayoutLength::fixed(rng.below(6));
    }
    if rng.chance(hostile) {
        node.max_height = Some(1 + rng.below(6));
    }
    if rng.chance(8) {
        node.display = LayoutDisplay::Block;
    }
    if rng.chance(8) {
        node.min_width = Some(rng.below(10));
        node.max_width = Some(10 + rng.below(10));
    }
    if rng.chance(8) {
        node.width = LayoutLength::fixed(1 + rng.below(20));
    }
    if rng.chance(8) {
        node.height = LayoutLength::fixed(rng.below(5));
    }
    if rng.chance(hostile) {
        node.min_height = Some(rng.below(4));
    }
    if rng.chance(15) {
        node.flex_shrink = 0;
    }
    if rng.chance(hostile) {
        node.flex_grow = 1;
    }
    if rng.chance(hostile) {
        node.margin_auto.bottom = true;
    }
    if rng.chance(8) {
        node.align_self = Some(match rng.below(3) {
            0 => LayoutAlign::Start,
            1 => LayoutAlign::Center,
            _ => LayoutAlign::End,
        });
    }
    node
}

/// A root holding the long column, directly or through a plain wrapper.
struct Scene {
    request: LayoutRequest,
    wrapped: bool,
    next_id: u64,
    hostile: u32,
}

const COLUMN: u64 = 2;

impl Scene {
    fn column(&mut self) -> &mut LayoutNode {
        let mut node = Rc::make_mut(&mut self.request.root.children[0]);
        if self.wrapped {
            node = Rc::make_mut(&mut node.children[0]);
        }
        node
    }
}

fn styled_column(rng: &mut Rng, size: (u32, u32), ids: &mut u64, hostile: u32) -> LayoutNode {
    let (columns, rows) = size;
    let mut column = LayoutNode::new(COLUMN);
    column.gap = rng.below(3);
    if rng.chance(30) {
        column.padding =
            LayoutInsets { top: rng.below(2), right: 1, bottom: rng.below(2), left: 0 };
    }
    if rng.chance(20) {
        column.border = LayoutInsets { top: 1, right: 1, bottom: 1, left: 1 };
    }
    if rng.chance(25) {
        column.width = LayoutLength::fixed(columns.saturating_sub(rng.below(4)).max(2));
    }
    if rng.chance(20) {
        column.height = LayoutLength::fixed(rows + rng.below(40));
    }
    column.align = match rng.below(12) {
        0 => LayoutAlign::Start,
        1 => LayoutAlign::Center,
        2 => LayoutAlign::Baseline,
        _ => LayoutAlign::Stretch,
    };
    column.reverse = rng.chance(hostile);
    column.wrap = rng.chance(hostile);
    if rng.chance(hostile) {
        column.justify = LayoutJustify::End;
    }
    if rng.chance(hostile) {
        column.display = LayoutDisplay::Block;
    }
    if rng.chance(15) {
        column.overflow_y = Some(LayoutOverflow::Scroll);
        column.height = LayoutLength::fixed(rows);
        column.scrollbar_width = rng.below(2);
    }
    for _ in 0..16 + rng.below(40) {
        column.push_child(child(rng, ids, hostile));
    }
    column
}

fn build(rng: &mut Rng) -> Scene {
    let columns = 6 + rng.below(30);
    let rows = 3 + rng.below(12);
    let mut root = LayoutNode::new(1);
    root.width = LayoutLength::fixed(columns);
    root.height = LayoutLength::fixed(rows);
    root.overflow_y = Some(LayoutOverflow::Scroll);
    let mut ids = 1_000;
    let hostile = if rng.chance(70) { 0 } else { 1 + rng.below(3) };
    let column = styled_column(rng, (columns, rows), &mut ids, hostile);
    let wrapped = rng.chance(50);
    if wrapped {
        ids += 1;
        let mut holder = LayoutNode::new(ids);
        holder.push_child(column);
        root.push_child(holder);
    } else {
        root.push_child(column);
    }
    Scene {
        request: LayoutRequest::new(LayoutViewport { columns, rows }, root),
        wrapped,
        next_id: ids,
        hostile,
    }
}

/// The text run or box deepest in the last slot of `target`.
fn leaf_of(target: &mut LayoutNode) -> &mut LayoutNode {
    let mut node = target;
    while !node.children.is_empty() {
        let last = node.children.len() - 1;
        node = Rc::make_mut(&mut node.children[last]);
    }
    node
}

/// Apply one random edit; returns the ids to hint as dirty.
fn edit(scene: &mut Scene, rng: &mut Rng) -> Vec<u64> {
    let count = scene.column().children.len();
    let index = rng.index(count);
    let mut dirty = vec![1, COLUMN];
    match rng.below(14) {
        0..=7 => {
            let target = Rc::make_mut(&mut scene.column().children[index]);
            let leaf = leaf_of(target);
            leaf.content_revision += 1;
            if let Some(text) = leaf.text.as_mut() {
                text.content = words(rng);
            } else {
                leaf.intrinsic =
                    Some(LayoutSize { width: 1 + rng.below(12), height: rng.below(4) });
            }
            dirty.push(leaf.id);
        }
        8 => {
            let target = Rc::make_mut(&mut scene.column().children[index]);
            target.margin.top = cells(rng, 3);
            dirty.push(target.id);
        }
        9 => scene.column().gap = rng.below(3),
        10 => {
            let mut ids = scene.next_id;
            let node = child(rng, &mut ids, scene.hostile);
            scene.next_id = ids;
            let removing = rng.chance(50);
            let column = scene.column();
            if removing && column.children.len() > 17 {
                column.children.remove(index);
            } else {
                dirty.push(node.id);
                column.children.insert(index, Rc::new(node));
            }
        }
        11 => {
            let LayoutViewport { columns, rows } = scene.request.viewport;
            let width = (columns + rng.below(9)).saturating_sub(4).max(4);
            let height = (rows + rng.below(5)).saturating_sub(2).max(2);
            scene.request.viewport = LayoutViewport { columns: width, rows: height };
            scene.request.root.width = LayoutLength::fixed(width);
            scene.request.root.height = LayoutLength::fixed(height);
        }
        12 => scene.request.root.scroll.rows = rng.below(30),
        _ => {
            for _ in 0..=rng.below(4) {
                let target = Rc::make_mut(&mut scene.column().children[rng.index(count)]);
                target.content_revision += 1;
                target.intrinsic = Some(LayoutSize { width: 3, height: rng.below(5) });
                dirty.push(target.id);
            }
        }
    }
    if rng.chance(30) {
        dirty.clear();
    }
    dirty.sort_unstable();
    dirty.dedup();
    dirty
}

/// Panics naming the first placement where the incremental result departs from the full one.
fn assert_same(incremental: &LayoutResult, full: &LayoutResult, label: &str) {
    assert_eq!(incremental.placements.len(), full.placements.len(), "{label} count");
    for (index, (left, right)) in
        incremental.placements.iter().zip(full.placements.iter()).enumerate()
    {
        assert_eq!(left, right, "{label} placement {index}");
    }
}

/// Solve `scene` incrementally without stacks: what a column with a stack must still equal.
fn solve_without_stacks(
    adapter: &LayoutAdapter,
    scene: &Scene,
    cache: &mut LayoutCache,
    dirty: &[u64],
) -> Result<LayoutResult, LayoutError> {
    STACKS_OFF.with(|off| off.set(true));
    let solved = adapter.solve_incremental(&scene.request, cache, dirty);
    STACKS_OFF.with(|off| off.set(false));
    solved
}

#[test]
fn stacked_columns_solve_like_columns_without_stacks() {
    let adapter = LayoutAdapter::new();
    let mut stacked_steps = 0_usize;
    let mut steps = 0_usize;
    for seed in 1..=500_u64 {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut scene = build(&mut rng);
        if seed > 400 {
            // The small lengths of a scene are fractions of such a cell.
            scene.request.units = LayoutUnits { columns: 2, rows: 3 };
        }
        let mut cache = LayoutCache::new();
        let mut plain = LayoutCache::new();
        let mut dirty = Vec::new();
        for step in 0..16 {
            if step > 0 {
                dirty = edit(&mut scene, &mut rng);
            }
            let stacked = adapter.solve_incremental(&scene.request, &mut cache, &dirty);
            let unstacked = solve_without_stacks(&adapter, &scene, &mut plain, &dirty);
            let label = format!("seed {seed} step {step}");
            assert_eq!(stacked.is_ok(), unstacked.is_ok(), "{label}");
            let (Ok(stacked), Ok(unstacked)) = (stacked, unstacked) else { break };
            assert_same(&stacked, &unstacked, &label);
            assert_eq!(stacked.geometry_hash(), unstacked.geometry_hash(), "{label}");
            steps += 1;
            stacked_steps += usize::from(cache.stacked_columns() > 0);
        }
    }
    assert!(stacked_steps * 4 > steps, "stacks served {stacked_steps} of {steps} steps");
    let runs = RUNS_REUSED.with(std::cell::Cell::get);
    assert!(runs > steps / 4, "{runs} runs copied whole in {steps} steps");
}

/// A box that clips what is in it, as a code block does: boxes past its edge, a positioned box, a
/// clip in the clip and a part that is not shown.
fn clipping_box(rng: &mut Rng, ids: &mut u64, depth: u32) -> LayoutNode {
    *ids += 1;
    let mut clipping = LayoutNode::new(*ids);
    clipping.overflow_x = Some(LayoutOverflow::Hidden);
    clipping.overflow_y = Some(LayoutOverflow::Hidden);
    clipping.height = LayoutLength::fixed(1 + rng.below(16));
    clipping.padding.top = rng.below(2);
    if rng.chance(40) {
        clipping.position = LayoutPosition::Relative;
    }
    for _ in 0..=rng.below(4) {
        let mut inside = child(rng, ids, 20);
        match rng.below(8) {
            0 => inside.display = LayoutDisplay::None,
            1 => inside.position = LayoutPosition::Absolute,
            2 if depth > 0 => inside = clipping_box(rng, ids, depth - 1),
            _ => {}
        }
        inside.flex_shrink = 0;
        clipping.push_child(inside);
    }
    clipping
}

/// Scrolls the root and the column of `scene` to random rows.
fn scroll(scene: &mut Scene, rng: &mut Rng) -> [LayoutScrollIntent; 2] {
    scene.request.root.scroll.rows = rng.below(30);
    scene.column().scroll.rows = rng.below(30);
    [1, COLUMN].map(|id| LayoutScrollIntent::new(id, 1, crate::ScrollAxis::Rows))
}

#[test]
fn scrolled_columns_solve_like_fresh_ones() {
    let adapter = LayoutAdapter::new();
    let mut steps = 0_usize;
    let mut reused = 0_usize;
    for seed in 1..=300_u64 {
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut scene = build(&mut rng);
        // A reversed column begins at its end, which only a column nobody scrolled does.
        scene.column().reverse = false;
        for _ in 0..rng.below(5) {
            let mut ids = scene.next_id;
            let clipping = clipping_box(&mut rng, &mut ids, 2);
            scene.next_id = ids;
            let column = scene.column();
            let at = rng.index(column.children.len());
            column.children.insert(at, Rc::new(clipping));
        }
        let mut cache = LayoutCache::new();
        for step in 0..16 {
            let mut dirty = Vec::new();
            if step > 0 && rng.chance(50) {
                dirty = edit(&mut scene, &mut rng);
            }
            let scrolled = scroll(&mut scene, &mut rng);
            let solved = adapter.solve_incremental_with_scroll_intents(
                &scene.request,
                &mut cache,
                &dirty,
                &scrolled,
            );
            let fresh = adapter.solve(&scene.request);
            let label = format!("seed {seed} step {step}");
            assert_eq!(solved.is_ok(), fresh.is_ok(), "{label}");
            let (Ok(solved), Ok(fresh)) = (solved, fresh) else { break };
            assert_same(&solved, &fresh, &label);
            assert_eq!(solved.geometry_hash(), fresh.geometry_hash(), "{label}");
            steps += 1;
        }
        reused += cache.stats().reused_nodes;
    }
    assert!(reused > steps * 10, "{reused} nodes reused in {steps} steps");
}

/// Brings a child into a random box of `scene`, takes one out, moves one or gives one another
/// generation. Returns the changed parents and whether nodes only came or went.
fn restructure(scene: &mut Scene, rng: &mut Rng) -> (Vec<u64>, bool) {
    let mut ids = scene.next_id;
    let added = Rc::new(child(rng, &mut ids, scene.hostile));
    scene.next_id = ids;
    let mut target = scene.column();
    let mut dirty = vec![1, COLUMN];
    while rng.chance(30) {
        let held = target.children.iter().position(|child| child.children.len() > 1);
        let Some(inner) = held else { break };
        target = Rc::make_mut(&mut target.children[inner]);
        dirty.push(target.id);
    }
    let (from, to) = (rng.index(target.children.len()), rng.index(target.children.len()));
    let mut follows = true;
    match rng.below(5) {
        0 if target.children.len() > 1 => {
            target.children.remove(from);
        }
        1 => {
            let moved = target.children.remove(from);
            target.children.insert(to, moved);
            follows = from == to;
        }
        2 => {
            Rc::make_mut(&mut target.children[from]).generation += 1;
            follows = false;
        }
        3 => target.children.push(added),
        _ => target.children.insert(to, added),
    }
    dirty.sort_unstable();
    (dirty, follows)
}

#[test]
fn nodes_that_come_and_go_leave_what_a_fresh_solve_finds() {
    let (mut steps, mut skipped) = (0_usize, 0_usize);
    for seed in 1..=300_u64 {
        // The scenes name other texts by the same ids, which measurements are kept by.
        let adapter = LayoutAdapter::new();
        let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        let mut scene = build(&mut rng);
        scene.column().reverse = false;
        let mut cache = LayoutCache::new();
        for step in 0..16 {
            let (dirty, follows) =
                if step == 0 { (Vec::new(), false) } else { restructure(&mut scene, &mut rng) };
            let scrolled = scroll(&mut scene, &mut rng);
            let solve = |cache: &mut LayoutCache, dirty: &[u64]| {
                adapter.solve_incremental_with_scroll_intents(
                    &scene.request,
                    cache,
                    dirty,
                    &scrolled,
                )
            };
            let mut fresh_cache = LayoutCache::new();
            let (solved, fresh) = (solve(&mut cache, &dirty), solve(&mut fresh_cache, &[]));
            let label = format!("seed {seed} step {step}");
            assert_eq!(solved.is_ok(), fresh.is_ok(), "{label}");
            let (Ok(solved), Ok(fresh)) = (solved, fresh) else { break };
            assert_same(&solved, &fresh, &label);
            let held = cache.snapshot.as_ref().expect("snapshot");
            let anew = fresh_cache.snapshot.as_ref().expect("snapshot");
            let places = NodePlaces::of(&scene.request.root, &held.result.placements);
            assert_eq!(*held.places, places.expect("places"), "{label}");
            assert_eq!(held.fingerprints, anew.fingerprints, "{label}");
            assert_eq!(held.counts, anew.counts, "{label}");
            assert_eq!(held.inherited_clips, anew.inherited_clips, "{label}");
            assert_eq!(held.containing_blocks, anew.containing_blocks, "{label}");
            assert_eq!(held.visible_scroll_anchors, anew.visible_scroll_anchors, "{label}");
            let mirrored = |cache: &LayoutCache| cache.tree.as_ref().expect("tree").mirrored();
            let (entries, whole) = mirrored(&cache);
            assert_eq!(entries, mirrored(&fresh_cache).0, "{label}");
            assert!(!(follows && whole), "{label} walked every node");
            steps += 1;
            skipped += usize::from(follows);
        }
    }
    assert!(skipped * 2 > steps, "{skipped} of {steps} steps only brought or took nodes");
}

#[test]
fn a_scrolled_list_moves_its_rows_in_one_run_past_those_that_clip() {
    let mut list = LayoutNode::new(COLUMN);
    list.height = LayoutLength::fixed(10);
    list.overflow_y = Some(LayoutOverflow::Scroll);
    for id in 10..50 {
        let mut row = LayoutNode::new(id);
        row.height = LayoutLength::fixed(2);
        if id % 5 == 0 {
            let mut clipping = LayoutNode::new(100 + id);
            clipping.height = LayoutLength::fixed(2);
            clipping.flex_shrink = 0;
            clipping.overflow_y = Some(LayoutOverflow::Hidden);
            let mut inside = LayoutNode::new(200 + id);
            inside.intrinsic = Some(LayoutSize { width: 4, height: 9 });
            inside.flex_shrink = 0;
            clipping.push_child(inside);
            row.push_child(clipping);
        } else {
            row.intrinsic = Some(LayoutSize { width: 4, height: 2 });
        }
        list.push_child(row);
    }
    let mut root = LayoutNode::new(1);
    root.push_child(list);
    let mut request = LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root);
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    adapter.solve_incremental(&request, &mut cache, &[]).expect("first layout");

    Rc::make_mut(&mut request.root.children[0]).scroll.rows = 7;
    let scrolled = [LayoutScrollIntent::new(COLUMN, 1, crate::ScrollAxis::Rows)];
    let before = RUNS_REUSED.with(std::cell::Cell::get);
    let solved = adapter
        .solve_incremental_with_scroll_intents(&request, &mut cache, &[COLUMN], &scrolled)
        .expect("scrolled layout");

    assert_eq!(solved, adapter.solve(&request).expect("fresh layout"));
    assert_eq!(RUNS_REUSED.with(std::cell::Cell::get) - before, 1);
}

#[test]
fn a_long_scrolling_list_stays_a_stack_until_a_row_of_it_can_shrink() {
    // `content` rows of content in rows of a fixed height of two, in a box too short for them.
    let list = |content: u32, changed: u32| {
        let mut column = LayoutNode::new(COLUMN);
        column.height = LayoutLength::fixed(10);
        column.overflow_y = Some(LayoutOverflow::Scroll);
        for id in 10..50 {
            let mut row = LayoutNode::new(id);
            row.height = LayoutLength::fixed(2);
            row.intrinsic = Some(LayoutSize { width: 4, height: content });
            if id == 20 {
                row.content_revision = u64::from(changed);
                row.intrinsic = Some(LayoutSize { width: 4 + changed, height: content });
            }
            column.push_child(row);
        }
        let mut root = LayoutNode::new(1);
        root.push_child(column);
        LayoutRequest::new(LayoutViewport { columns: 20, rows: 10 }, root)
    };
    let adapter = LayoutAdapter::new();
    for (content, stacked) in [(2, 1), (1, 0)] {
        let mut cache = LayoutCache::new();
        for changed in 0..3 {
            let request = list(content, changed);
            let solved = adapter.solve_incremental(&request, &mut cache, &[20]).expect("layout");
            assert_eq!(solved, adapter.solve(&request).expect("fresh"));
            assert_eq!(cache.stacked_columns(), stacked, "{content} rows of content");
        }
    }
}
