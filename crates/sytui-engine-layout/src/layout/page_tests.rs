//! Pages changed at random: the layout of every incremental solve equals that of a fresh solve of
//! the same request, and so does every box of the retained solver tree.
//!
//! `SYTUI_LAYOUT_SEEDS=from-to`, set while this is compiled, runs other pages than the few of every
//! test run. A page that differs is made smaller first, so that the message shows what the fault needs.

use std::collections::BTreeMap;
use std::fmt::Write;

use super::solver::LayoutTree;
use super::{
    LayoutAdapter, LayoutCache, LayoutDisplay, LayoutError, LayoutNode, LayoutOverflow,
    LayoutOverlay, LayoutOverlayAlign, LayoutOverlayRule, LayoutOverlaySide, LayoutRequest,
    LayoutResult, LayoutScroll, LayoutScrollIntent, LayoutUnits, LayoutViewport,
};
use crate::ScrollAxis;

mod cases;
mod page;
mod smaller;

/// One state of a page under change.
#[derive(Clone)]
struct Step {
    root: LayoutNode,
    columns: u32,
    /// Whether the host names the nodes that changed.
    told: bool,
    /// The changes that led here.
    done: String,
}

/// What an incremental solve got wrong.
struct Fault {
    step: usize,
    /// Where it is, as the head line of its report.
    kind: &'static str,
    what: String,
}

/// A cell of a few units, so that the small lengths of a page are fractions of it.
const FINE: LayoutUnits = LayoutUnits { columns: 3, rows: 5 };

fn every<'a>(node: &'a LayoutNode, out: &mut Vec<&'a LayoutNode>) {
    out.push(node);
    node.children.iter().for_each(|child| every(child, out));
}

fn nodes_of(root: &LayoutNode) -> Vec<&LayoutNode> {
    let mut nodes = Vec::new();
    every(root, &mut nodes);
    nodes
}

/// `node` without its children.
fn bare(node: &LayoutNode) -> LayoutNode {
    LayoutNode { children: Vec::new(), ..node.clone() }
}

/// Whether `node` itself is not what it was in `before`; what is in its children does not count.
fn differs(before: &LayoutNode, node: &LayoutNode) -> bool {
    let children =
        |node: &LayoutNode| node.children.iter().map(|child| child.id).collect::<Vec<_>>();
    children(before) != children(node) || bare(before) != bare(node)
}

/// The nodes of `root` that are not what they were in `before`.
fn changed(before: &LayoutNode, root: &LayoutNode) -> Vec<u64> {
    let held: BTreeMap<u64, &LayoutNode> =
        nodes_of(before).into_iter().map(|node| (node.id, node)).collect();
    nodes_of(root)
        .into_iter()
        .filter(|node| held.get(&node.id).is_some_and(|old| differs(old, node)))
        .map(|node| node.id)
        .collect()
}

/// The host's word that each of `nodes` is to scroll to where the node says.
fn intents<'a>(nodes: impl Iterator<Item = &'a LayoutNode>) -> Vec<LayoutScrollIntent> {
    nodes
        .flat_map(|node| {
            [ScrollAxis::Rows, ScrollAxis::Columns]
                .map(|axis| LayoutScrollIntent::new(node.id, node.generation, axis))
        })
        .collect()
}

/// The nodes of `root` that were in `before` and say another offset now.
fn scrolled(before: &LayoutNode, root: &LayoutNode) -> Vec<LayoutScrollIntent> {
    let held: BTreeMap<u64, &LayoutNode> =
        nodes_of(before).into_iter().map(|node| (node.id, node)).collect();
    let moved =
        |node: &&LayoutNode| held.get(&node.id).is_some_and(|old| old.scroll != node.scroll);
    intents(nodes_of(root).into_iter().filter(moved))
}

/// Lay out the page of `request` from nothing, its scroll boxes told to stand where `kept` has them:
/// a fresh solve knows no earlier offset.
fn from_nothing(
    request: &LayoutRequest,
    kept: &LayoutResult,
    cache: &mut LayoutCache,
) -> Result<LayoutResult, LayoutError> {
    fn tell(node: &mut LayoutNode, offsets: &BTreeMap<u64, LayoutScroll>) {
        node.scroll = offsets.get(&node.id).copied().unwrap_or(node.scroll);
        for index in 0..node.children.len() {
            tell(node.child_mut(index), offsets);
        }
    }
    let exact = kept.placements.exact().map_or(&kept.placements, |(_, exact)| exact);
    let places = exact.iter().filter(|place| !place.is_overlay);
    let offsets = places.map(|place| (place.id, place.scroll_offset)).collect();
    let mut request = request.clone();
    tell(&mut request.root, &offsets);
    let told = intents(nodes_of(&request.root).into_iter());
    LayoutAdapter::new().solve_incremental_with_scroll_intents(&request, cache, &[], &told)
}

impl Step {
    fn request(&self, units: LayoutUnits) -> LayoutRequest {
        let viewport = LayoutViewport { columns: self.columns, rows: 12 };
        let mut request =
            LayoutRequest { units, ..LayoutRequest::new(viewport, self.root.clone()) };
        let nodes = nodes_of(&self.root);
        request.overlays.extend(nodes.iter().filter(|node| node.overlay).map(|node| {
            let at = usize::try_from(node.id).expect("small id") * 7 % nodes.len();
            let rule = LayoutOverlayRule::Anchored {
                anchor: nodes[at].id,
                side: LayoutOverlaySide::Bottom,
                align: LayoutOverlayAlign::Start,
                offset: 0,
                cross_offset: 0,
                flip: true,
                padding: 0,
            };
            LayoutOverlay::placed(1_000_000 + node.id, node.id, node.id, rule, 1)
        }));
        request
    }
}

/// How many solves were compared, for the message of a long run.
type Solves = std::sync::atomic::AtomicUsize;

/// Lay out `steps` one after the other in one cache; the first solve that differs from a fresh one.
fn first_fault(steps: &[Step], units: LayoutUnits, solves: &Solves) -> Option<Fault> {
    let adapter = LayoutAdapter::new();
    let mut cache = LayoutCache::new();
    let mut before: Option<&LayoutNode> = None;
    for (index, step) in steps.iter().enumerate() {
        let fault = |kind, what| Some(Fault { step: index, kind, what });
        let request = step.request(units);
        let told = before.map_or_else(Vec::new, |old| scrolled(old, &step.root));
        let dirty =
            before.filter(|_| step.told).map_or_else(Vec::new, |old| changed(old, &step.root));
        let solve = std::panic::AssertUnwindSafe(|| {
            adapter.solve_incremental_with_scroll_intents(&request, &mut cache, &dirty, &told)
        });
        // The seed has to be told whatever goes wrong.
        let Ok(kept) = std::panic::catch_unwind(solve) else {
            return fault("panic", String::new());
        };
        solves.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let mut fresh_cache = LayoutCache::new();
        let (kept, fresh) = match kept {
            Ok(kept) => match from_nothing(&request, &kept, &mut fresh_cache) {
                Ok(fresh) => (kept, fresh),
                Err(error) => return fault("only one failed", format!("{error:?}")),
            },
            // No layout fits the limits.
            Err(_) if LayoutAdapter::new().solve(&request).is_err() => return None,
            Err(error) => return fault("only one failed", format!("{error:?}")),
        };
        let (Some(tree), Some(other)) = (&cache.tree, &fresh_cache.tree) else {
            return fault("no tree", String::new());
        };
        let apart = solver_differences(tree, other, &step.root);
        let placed = differences(&kept, &fresh);
        if !placed.is_empty() {
            let kind = if apart.is_empty() { "copied box" } else { "solved box" };
            return fault(kind, format!("{placed}{apart}"));
        }
        if !apart.is_empty() {
            return fault("unseen box", apart);
        }
        if kept != fresh {
            return fault("result", String::new());
        }
        if tree.mirrored().0 != other.mirrored().0 {
            return fault("mirrored nodes", String::new());
        }
        if cache.visible_scroll_anchors_for_result(&kept)
            != fresh_cache.visible_scroll_anchors_for_result(&fresh)
        {
            return fault("scroll anchors", String::new());
        }
        before = Some(&step.root);
    }
    None
}

/// The boxes of `root` that are not exactly those of a fresh solve. What is not displayed has none.
fn solver_differences(kept: &LayoutTree, fresh: &LayoutTree, root: &LayoutNode) -> String {
    let mut out = String::new();
    let mut rest = vec![root];
    while let Some(node) = rest.pop() {
        let (old, now) = (kept.exact_box(node.id), fresh.exact_box(node.id));
        if old != now {
            writeln!(out, "solved {}: updated {old:?}\n  fresh {now:?}", node.id).expect("write");
        }
        rest.extend(
            node.children
                .iter()
                .filter(|child| child.display != LayoutDisplay::None)
                .map(|child| &**child),
        );
    }
    out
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

/// The tree as text, with what differs from a plain node.
fn outline(node: &LayoutNode, depth: usize, out: &mut String) {
    let mut plain = LayoutNode::new(node.id);
    plain.display = node.display;
    plain.content_revision = node.content_revision;
    let (own, usual) = (format!("{:#?}", bare(node)), format!("{plain:#?}"));
    let style: Vec<&str> =
        own.lines().filter(|line| !usual.contains(line.trim())).map(str::trim).collect();
    writeln!(out, "{}{} {:?} {}", "  ".repeat(depth), node.id, node.display, style.join(" "))
        .expect("write");
    node.children.iter().for_each(|child| outline(child, depth + 1, out));
}

/// What is wrong with the page of `seed`, in as few boxes as still show it.
fn report(seed: u64, units: LayoutUnits, solves: &Solves) -> Option<String> {
    let steps = page::Page::steps(seed);
    let found = first_fault(&steps, units, solves)?;
    let (steps, fault) = smaller::smallest(steps, found, units);
    let mut out = format!("{}: seed {seed}, {units:?}\n", fault.kind);
    for step in &steps[..=fault.step] {
        let told = if step.told { "" } else { ", changes not named" };
        writeln!(out, "- {} columns{told}, {}", step.columns, step.done).expect("write");
        outline(&step.root, 1, &mut out);
    }
    out.push_str(&fault.what);
    Some(out)
}

/// The pages of every test run, or those of `SYTUI_LAYOUT_SEEDS`.
fn seeds() -> std::ops::Range<u64> {
    let asked = option_env!("SYTUI_LAYOUT_SEEDS").and_then(|range| {
        let (from, to) = range.split_once('-')?;
        Some(from.parse().ok()?..to.parse().ok()?)
    });
    asked.unwrap_or(0..240)
}

#[test]
fn an_updated_page_equals_a_fresh_one() {
    let (seeds, solves) = (seeds(), Solves::new(0));
    let next = std::sync::atomic::AtomicU64::new(seeds.start);
    let failed = std::sync::Mutex::new(Vec::new());
    let workers = std::thread::available_parallelism().map_or(1, std::num::NonZero::get);
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                loop {
                    let seed = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    if seed >= seeds.end {
                        break;
                    }
                    for units in [LayoutUnits::CELL, FINE] {
                        if let Some(wrong) = report(seed, units, &solves) {
                            failed.lock().expect("no panic while held").push(wrong);
                        }
                    }
                }
            });
        }
    });
    let mut failed = failed.into_inner().expect("no panic while held");
    failed.sort_by_key(String::len);
    let solves = solves.into_inner();
    println!("{solves} solves compared");
    let list = failed.iter().filter_map(|page| page.lines().next()).collect::<Vec<_>>().join("\n");
    assert!(
        failed.is_empty(),
        "{} of {solves} solves differ:\n{list}\n\n{}",
        failed.len(),
        failed[..failed.len().min(12)].join("\n")
    );
}
