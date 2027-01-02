//! Boxes in scroll containers, laid out in pixels: each stands as far from its container as it does
//! unscrolled, less what that is scrolled, and is hit on the pixels it is drawn on.

use std::{collections::BTreeMap, sync::Arc};

use sytui_engine::{CrossPlaneClipMask, Engine, PaintRect};
use sytui_protocol::{Mutation, PropertyValue};

use super::patched_hits_tests::Random;
use super::pixel_box_tests::{CELL, COLUMNS, ROWS, node_at, px, terminal};
use super::scale_tests::{Unlimited, handle, pending, property, style, text};
use super::{PreviousReceipt, apply_pending_commit};
use crate::session::{AuthoritySnapshot, CommitContext, NativeInputDispatcher, NativeTerminal};
use crate::types::{Host, KeptGeometry};

const PAGES: u64 = 8;
const STEPS: usize = 10;
const ROOT: u64 = 1;

/// Pixels on the screen: left, top, right and bottom.
type Drawn = [i64; 4];

struct Part {
    node: u64,
    parent: u64,
    scrolls: bool,
}

struct Page {
    random: Random,
    parts: Vec<Part>,
    /// What makes the page as it is, with every container at its start.
    scene: Vec<Mutation>,
}

impl Page {
    fn new(seed: u64) -> Self {
        let mut page = Self {
            random: Random::new(seed),
            parts: Vec::new(),
            scene: vec![
                Mutation::CreateRoot { handle: handle(ROOT) },
                style(ROOT, "direction", PropertyValue::Text(text("column"))),
            ],
        };
        page.fill(ROOT, 0);
        page
    }

    /// Lengths of whole steps of 8 CSS pixels, which are 11 on this terminal: half a row.
    fn length(&mut self, least: usize, most: usize) -> PropertyValue {
        let steps = least + self.random.below(most - least + 1);
        px(8 * u32::try_from(steps).expect("small number"))
    }

    fn fill(&mut self, parent: u64, depth: usize) {
        for _ in 0..3 + self.random.below(3) {
            let node = ROOT + 1 + self.parts.len() as u64;
            let scrolls = depth < 3 && self.random.below(3) > 0;
            let (width, height) = if scrolls {
                (self.length(8, 24), self.length(5, 14))
            } else {
                (self.length(2, 20), self.length(1, 6))
            };
            self.parts.push(Part { node, parent, scrolls });
            self.scene.extend([
                Mutation::CreateView { handle: handle(node), parent: handle(parent) },
                style(node, "width", width),
                style(node, "height", height),
                style(node, "flex-shrink", PropertyValue::Integer(0)),
            ]);
            if scrolls {
                let direction = ["column", "row"][self.random.below(2)];
                self.scene.extend([
                    style(node, "direction", PropertyValue::Text(text(direction))),
                    style(node, "overflow", PropertyValue::Text(text("scroll"))),
                ]);
                self.fill(node, depth + 1);
            }
        }
    }

    /// Scrolls one or two containers, and now and then gives a box another height.
    fn step(&mut self) -> Vec<Mutation> {
        let containers: Vec<u64> =
            self.parts.iter().filter(|part| part.scrolls).map(|part| part.node).collect();
        let mut operations = Vec::new();
        for _ in 0..=self.random.below(2) {
            let Some(container) = self.random.pick(&containers) else { break };
            let axis = ["offsetRow", "offsetRow", "offsetColumn"][self.random.below(3)];
            let offset = i64::try_from(self.random.below(8)).expect("small number");
            operations.push(property(container, axis, PropertyValue::Integer(offset)));
        }
        if self.random.below(4) == 0 {
            let nodes: Vec<u64> = self.parts.iter().map(|part| part.node).collect();
            let node = self.random.pick(&nodes).expect("a box");
            let taller = style(node, "height", self.length(1, 14));
            self.scene.push(taller.clone());
            operations.push(taller);
        }
        operations
    }

    fn context(&self) -> CommitContext {
        let binding = |part: &Part| crate::TargetBinding {
            public_node: part.node,
            native_node: part.node,
            generation: 1,
        };
        CommitContext {
            columns: COLUMNS,
            rows: ROWS,
            target_bindings: Arc::new(self.parts.iter().map(binding).collect()),
            ..CommitContext::default()
        }
    }
}

/// What a commit is told of the one before.
struct Kept {
    authority: AuthoritySnapshot,
    dispatcher: Option<NativeInputDispatcher>,
    geometry: Arc<KeptGeometry>,
}

struct Session<'terminal> {
    terminal: &'terminal NativeTerminal,
    context: CommitContext,
    engine: Engine,
    transaction: u64,
    kept: Option<Kept>,
    host: Host,
}

impl<'terminal> Session<'terminal> {
    fn open(terminal: &'terminal NativeTerminal, page: &Page) -> Self {
        let context = page.context();
        let engine = Engine::new();
        let mut session =
            Self { terminal, context, engine, transaction: 0, kept: None, host: Host::default() };
        session.commit(page.scene.clone());
        session
    }

    fn commit(&mut self, operations: Vec<Mutation>) {
        let previous = PreviousReceipt {
            authority: self.kept.as_ref().map(|kept| &kept.authority),
            dispatcher: self.kept.as_ref().and_then(|kept| kept.dispatcher.as_ref()),
            geometry: self.kept.as_ref().map(|kept| (&self.context, &kept.geometry)),
        };
        self.transaction += 1;
        let mut commit = pending(self.transaction, self.context.clone(), operations);
        let mut engine = self.engine.fork_for_commit();
        let applied = apply_pending_commit(
            &mut engine,
            &mut commit,
            self.terminal,
            None,
            previous,
            &mut Unlimited,
            &mut None,
        );
        let (_, _, authority, dispatcher, _, _, _, geometry) = applied.expect("commit");
        if let Some(before) = &self.kept {
            self.host.follow(&geometry, &before.geometry);
        } else {
            self.host = Host::of(&geometry);
        }
        self.engine = engine;
        self.kept = Some(Kept { authority, dispatcher, geometry });
    }

    /// The pixels of every box, and the cells it is scrolled by.
    fn drawn(&self) -> BTreeMap<u64, (Drawn, [i64; 2])> {
        let (across, down) = (i64::from(CELL.0), i64::from(CELL.1));
        let geometry = self.kept.as_ref().expect("a commit").geometry.told();
        let drawn = geometry.placements.iter().map(|held| {
            let (left, top) = (i64::from(held.rect.column), i64::from(held.rect.row));
            let (left, top) = (left * across, top * down);
            let cells = (i64::from(held.rect.width), i64::from(held.rect.height));
            let (left, top, width, height) =
                held.pixel_box.map_or((left, top, cells.0 * across, cells.1 * down), |pixels| {
                    let (x, y) = (i64::from(pixels.left), i64::from(pixels.top));
                    (left + x, top + y, i64::from(pixels.width), i64::from(pixels.height))
                });
            let offset = [held.scroll_offset.columns, held.scroll_offset.rows].map(i64::from);
            (held.native_node.get(), ([left, top, left + width, top + height], offset))
        });
        drawn.collect()
    }
}

type Boxes = BTreeMap<u64, (Drawn, [i64; 2])>;

/// How much nearer to the start of its parent `part` stands than in the page at rest.
fn scrolled_away(part: &Part, rest: &Boxes, now: &Boxes) -> [i64; 2] {
    let within = |boxes: &Boxes| {
        let (at, parent) = (boxes[&part.node].0, boxes.get(&part.parent).map_or([0; 4], |at| at.0));
        [at[0] - parent[0], at[1] - parent[1]]
    };
    let (rest, now) = (within(rest), within(now));
    [rest[0] - now[0], rest[1] - now[1]]
}

/// Checks that all boxes of a container moved by what it says it is scrolled, and no other box.
/// Returns how many of them moved.
fn assert_scrolled_alike(page: &Page, rest: &Boxes, now: &Boxes, told: &str) -> usize {
    let mut by_parent = BTreeMap::new();
    let mut moved = 0;
    for part in &page.parts {
        let (before, after) = (rest[&part.node].0, now[&part.node].0);
        let size = |at: Drawn| (at[2] - at[0], at[3] - at[1]);
        assert_eq!(size(after), size(before), "size of {} {told}", part.node);
        let away = scrolled_away(part, rest, now);
        assert_eq!(away, *by_parent.entry(part.parent).or_insert(away), "{} {told}", part.node);
        let offset = now.get(&part.parent).map_or([0, 0], |parent| parent.1);
        for (axis, cell) in [i64::from(CELL.0), i64::from(CELL.1)].into_iter().enumerate() {
            // At its end a container can stand between two cells; it tells the next one then.
            let short = offset[axis] * cell - away[axis];
            assert!((0..cell).contains(&short), "{} is {short} off {told}", part.node);
        }
        moved += usize::from(away != [0, 0]);
    }
    moved
}

/// The box drawn on top at a pixel: the last one there that no container around it cuts off.
fn on_top(page: &Page, boxes: &Boxes, x: i64, y: i64) -> Option<u64> {
    let holds = |at: Drawn| (at[0]..at[2]).contains(&x) && (at[1]..at[3]).contains(&y);
    let mut shown = BTreeMap::from([(ROOT, true)]);
    let mut top = None;
    for part in &page.parts {
        let is_here = shown[&part.parent] && holds(boxes[&part.node].0);
        shown.insert(part.node, is_here);
        if is_here {
            top = Some(part.node);
        }
    }
    top
}

fn assert_hit_where_drawn(page: &Page, session: &Session<'_>, now: &Boxes, told: &str) {
    for y in (3..u32::from(ROWS) * CELL.1).step_by(7) {
        for x in (3..u32::from(COLUMNS) * CELL.0).step_by(13) {
            let hit = node_at(&session.engine, x, y).map(|hit| hit.node().get());
            assert_eq!(hit, on_top(page, now, x.into(), y.into()), "pixel {x}, {y} {told}");
        }
    }
}

#[test]
fn a_box_in_scrolled_containers_is_drawn_and_hit_at_its_pixels() {
    let terminal = terminal();
    let mut moved = 0;
    for seed in 1..=PAGES {
        let mut page = Page::new(seed);
        let mut session = Session::open(&terminal, &page);
        for step in 1..=STEPS {
            let operations = page.step();
            session.commit(operations);
            let told = format!("on page {seed} after step {step}");
            let (rest, now) = (Session::open(&terminal, &page).drawn(), session.drawn());
            moved += assert_scrolled_alike(&page, &rest, &now, &told);
            assert_hit_where_drawn(&page, &session, &now, &told);
        }
    }
    assert!(moved > STEPS, "only {moved} boxes were scrolled");
}

/// A mask that leaves every other column of a box to what is behind it.
fn every_other_column(rect: sytui_engine::InteractionRect) -> CrossPlaneClipMask {
    let at = |cells: i64| i32::try_from(cells).expect("a cell near the screen");
    let bounds = PaintRect::new(at(rect.column), at(rect.row), rect.width, rect.height);
    let columns = (0..rect.height).flat_map(|_| 0..rect.width);
    let data: Vec<u8> = columns.map(|column| if column % 2 == 0 { u8::MAX } else { 0 }).collect();
    CrossPlaneClipMask::from_binary_data(bounds, 1, 1, &data).expect("mask")
}

#[test]
fn a_mask_on_a_scrolled_box_cuts_what_is_hit_at_the_cells_it_is_scrolled_to() {
    let terminal = terminal();
    let mut cut = 0;
    for seed in 1..=PAGES {
        let mut page = Page::new(seed);
        let mut session = Session::open(&terminal, &page);
        for _ in 0..STEPS {
            let operations = page.step();
            session.commit(operations);
            let plain = session.engine.hit_test_snapshot();
            for index in 0..plain.region_count() {
                let region = plain.region(index).expect("region");
                let mut masked = plain.clone();
                let mask = every_other_column(region.rect);
                assert!(masked.replace_rounded_masks(&[(index, mask)]).expect("masks"));
                for row in 0..i64::from(ROWS) {
                    for column in 0..i64::from(COLUMNS) {
                        let hit = plain.hit_test(column, row).expect("hit").map(|hit| hit.target());
                        let left = masked.hit_test(column, row).expect("hit");
                        let left = left.map(|hit| hit.target());
                        let is_cut = (column - region.rect.column) % 2 != 0;
                        if hit == Some(region.target) && is_cut {
                            assert_ne!(left, hit, "column {column}, row {row} of page {seed}");
                            cut += 1;
                        } else {
                            assert_eq!(left, hit, "column {column}, row {row} of page {seed}");
                        }
                    }
                }
            }
        }
    }
    assert!(cut > STEPS, "only {cut} cells were cut");
}
