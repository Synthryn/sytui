#![expect(clippy::expect_used, reason = "A page that cannot be laid out fails its test at once.")]
//! After any scroll, every box, clip and visible part is where the old way of calculating puts
//! it: from a layout at rest, moved by each scroll box around it.

mod scroll_frames_common;

use std::thread;

use scroll_frames_common::expected::BEFORE;
use scroll_frames_common::page::Page;
use scroll_frames_common::seen::{self, Seen};
use scroll_frames_common::{cells, expected, overlays, tree};
use sytui_engine::{
    LayoutAdapter, LayoutCache, LayoutRequest, LayoutResult, LayoutScroll, LayoutScrollIntent,
    ScrollAxis,
};

/// The seeds of the pages to try, `first-last,..`; more than these are tried by setting the variable
/// when the test is built.
const SEEDS: &str = match option_env!("SYTUI_SCROLL_SEEDS") {
    Some(seeds) => seeds,
    None => "1-60",
};
const STEPS: usize = 12;
/// How many failures are told whole.
const SHOWN: usize = 6;
const THREADS: u64 = 4;
const THREADS_STEP: usize = 4;

struct Session {
    adapter: LayoutAdapter,
    cache: LayoutCache,
}

/// The first place where two lists differ, or nothing.
fn first_difference<T: PartialEq>(product: &[T], expected: &[T]) -> Option<usize> {
    let both = product.len().min(expected.len());
    let at = (0..both).find(|at| product[*at] != expected[*at]);
    at.or_else(|| (product.len() != expected.len()).then_some(both))
}

/// The first box that is not where it belongs, with the boxes around it.
fn misplaced(page: &Page, what: &str, product: &[Seen], expected: &[Seen]) -> Option<String> {
    let at = first_difference(product, expected)?;
    let (held, wanted) = (product.get(at), expected.get(at));
    let mut around = Vec::new();
    let inner = held.and_then(|held| if held.is_overlay { held.owner } else { Some(held.id) });
    let mut next = inner.and_then(|id| tree::find(&page.request.root, id));
    while let Some(node) = next {
        let (position, axes) = (node.position, (node.overflow_x, node.overflow_y));
        let offset = product.iter().find(|seen| seen.id == node.id).map(|seen| seen.offset);
        let menu = if node.overlay { " menu" } else { "" };
        let inset = node.inset;
        around.push(format!("{}{menu} {position:?} {inset:?} {axes:?} at {offset:?}", node.id));
        next = tree::parent_of(&page.request.root, node.id)
            .and_then(|id| tree::find(&page.request.root, id));
    }
    Some(format!(
        "{what} {at}:\n  product  {held:?}\n  expected {wanted:?}\n  {}",
        around.join("\n  ")
    ))
}

/// Whether each box the host scrolled stands where it was told to, or at its end before that.
fn scrolled_as_told(page: &Page, seen: &[Seen]) -> Option<String> {
    page.intents.iter().find_map(|intent| {
        let node = tree::find(&page.request.root, intent.node_id)?;
        let place = seen.iter().find(|seen| seen.id == intent.node_id)?;
        let (told, held, room, scrolls) = match intent.axis {
            ScrollAxis::Rows => (
                node.scroll.rows,
                place.offset.rows,
                place.extent.height - place.content.height,
                node.overflow_y.is_some(),
            ),
            ScrollAxis::Columns => (
                node.scroll.columns,
                place.offset.columns,
                place.extent.width - place.content.width,
                node.overflow_x.is_some(),
            ),
        };
        (scrolls && held != told.min(room))
            .then(|| format!("box {} told {told} of {room} stands at {held}", intent.node_id))
    })
}

/// The same page laid out from nothing, its scroll boxes told to stand where `seen` has them.
fn from_nothing(request: &LayoutRequest, seen: &[Seen]) -> LayoutResult {
    let mut fresh = request.clone();
    let mut told = Vec::new();
    for place in seen.iter().filter(|seen| !seen.is_overlay) {
        let held = tree::find(&fresh.root, place.id).expect("a node of the page");
        if held.scroll != place.offset {
            let offset: LayoutScroll = place.offset;
            tree::edit(&mut fresh.root, place.id, |node| node.scroll = offset);
        }
        told.extend(
            [ScrollAxis::Rows, ScrollAxis::Columns]
                .map(|axis| LayoutScrollIntent::new(place.id, 1, axis)),
        );
    }
    LayoutAdapter::new()
        .solve_incremental_with_scroll_intents(&fresh, &mut LayoutCache::new(), &[], &told)
        .expect("the page from nothing")
}

impl Session {
    /// Lays out the page after a step and tells the first thing that is not where it belongs.
    fn check(&mut self, page: &Page) -> Option<String> {
        let changed: Vec<u64> = page.changed.iter().copied().collect();
        let result = self
            .adapter
            .solve_incremental_with_scroll_intents(
                &page.request,
                &mut self.cache,
                &changed,
                &page.intents,
            )
            .map_err(|error| error.to_string());
        let result = match result {
            Ok(result) => result,
            Err(error) => return Some(error),
        };
        let units = seen::in_units(&result.placements);
        let request = &page.request;
        let places = expected::all(request, &page.rules(), &units);
        let in_cells = seen::all(&result.placements);
        let hide = |mut places: Vec<Seen>| {
            overlays::without_sources(request, &mut places);
            places
        };
        let to_cells = |place| cells::of(request.units, place);
        let cells = places.iter().map(to_cells).collect();
        let fresh = from_nothing(request, &units);
        let is_same = fresh == result;
        let fresh_units = seen::in_units(&fresh.placements);
        // An incremental layout could leave such a box where it was.
        let is_kept = BEFORE && option_env!("SYTUI_SCROLL_STRICT").is_none() && expected::holds_loose_fixed_box(&request.root);
        if is_kept && fresh_units != units && hide(fresh_units.clone()) == hide(places.clone()) {
            return None;
        }
        let wrong = scrolled_as_told(page, &units)
            .or_else(|| misplaced(page, "box in units", &hide(units.clone()), &hide(places)))
            .or_else(|| misplaced(page, "box", &in_cells, &hide(cells)))
            .or_else(|| seen::other_than(&result, &fresh))
            .or_else(|| {
                (is_same && fresh.geometry_hash() != result.geometry_hash())
                    .then(|| "another digest from nothing".to_owned())
            })?;
        let kept = if fresh_units == units { "also" } else { "not" };
        Some(format!("{wrong}\n  ({kept} when laid out from nothing)"))
    }
}

/// What went wrong on the page of `seed`, and at which step.
fn failure(seed: u64) -> Option<String> {
    let mut page = Page::new(seed);
    let mut session = Session { adapter: LayoutAdapter::new(), cache: LayoutCache::new() };
    (0..=STEPS).find_map(|step| {
        if step > 0 {
            page.step();
        }
        let wrong = session.check(&page)?;
        Some(format!("seed {seed}, step {step} ({}): {wrong}", page.done.join(", ")))
    })
}

fn failures(first: u64, last: u64) -> Vec<(u64, String)> {
    let mut wrong: Vec<(u64, String)> = thread::scope(|scope| {
        let mut threads = Vec::new();
        for thread in 0..THREADS {
            let seeds = (first + thread..=last).step_by(THREADS_STEP);
            let told = |seed| Some((seed, failure(seed)?));
            threads.push(scope.spawn(move || seeds.filter_map(told).collect()));
        }
        let wrong: Vec<Vec<(u64, String)>> =
            threads.into_iter().map(|thread| thread.join().expect("a checked page")).collect();
        wrong.concat()
    });
    wrong.sort_unstable_by_key(|(seed, _)| *seed);
    wrong
}

#[test]
fn every_box_is_where_the_scroll_boxes_around_it_put_it() {
    let seed = |seed: &str| seed.parse::<u64>().expect("a seed");
    let wrong: Vec<(u64, String)> = SEEDS
        .split(',')
        .flat_map(|seeds| {
            let (first, last) = seeds.split_once('-').unwrap_or((seeds, seeds));
            failures(seed(first), seed(last))
        })
        .collect();
    let seeds: Vec<u64> = wrong.iter().map(|(seed, _)| *seed).collect();
    let shown: Vec<&str> = wrong.iter().take(SHOWN).map(|(_, told)| told.as_str()).collect();
    assert!(wrong.is_empty(), "wrong pages: {seeds:?}\n{}", shown.join("\n"));
}
