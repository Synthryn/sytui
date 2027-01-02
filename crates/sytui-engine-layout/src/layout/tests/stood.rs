//! What a solve takes over from a result that may not be reused: where scroll containers stood.

use crate::{
    LayoutAdapter, LayoutAxis, LayoutCache, LayoutLength, LayoutNode, LayoutOverflow,
    LayoutRequest, LayoutSize, LayoutUnits, LayoutViewport,
};

const PIXELS: LayoutUnits = LayoutUnits { columns: 10 * 64, rows: 22 * 64 };
const ZOOMED: LayoutUnits = LayoutUnits { columns: 15 * 64, rows: 31 * 64 };

/// A reversed column four rows high that is asked to stand at `scroll`, with children of `heights`.
fn reversed(units: LayoutUnits, scroll: u32, heights: [u32; 6]) -> LayoutRequest {
    let mut root = LayoutNode::new(1);
    root.direction = LayoutAxis::Column;
    root.reverse = true;
    root.height = LayoutLength::fixed(4 * units.rows);
    root.overflow_y = Some(LayoutOverflow::Scroll);
    root.scroll.rows = scroll * units.rows;
    for (id, height) in (2..).zip(heights) {
        let mut child = LayoutNode::new(id);
        child.intrinsic = Some(LayoutSize { width: units.columns, height: height * units.rows });
        root.push_child(child);
    }
    LayoutRequest { units, ..LayoutRequest::new(LayoutViewport { columns: 20, rows: 4 }, root) }
}

fn offset(cache: &mut LayoutCache, request: &LayoutRequest) -> u32 {
    let result = LayoutAdapter::new().solve_incremental(request, cache, &[]).expect("solve");
    result.placements.all()[0].scroll_offset.rows
}

const EVEN: [u32; 6] = [2; 6];
const GROWN: [u32; 6] = [2, 2, 2, 2, 2, 5];

#[test]
fn a_reversed_container_stays_at_its_start_when_the_units_change() {
    for (from, to) in [
        (LayoutUnits::CELL, LayoutUnits::CELL),
        (LayoutUnits::CELL, PIXELS),
        (PIXELS, ZOOMED),
        (ZOOMED, LayoutUnits::CELL),
    ] {
        let mut cache = LayoutCache::new();
        // Scrolled away and back to its start, which is the end of its rows.
        assert_eq!(offset(&mut cache, &reversed(from, 3, EVEN)), 3);
        assert_eq!(offset(&mut cache, &reversed(from, 8, EVEN)), 8);
        assert_eq!(offset(&mut cache, &reversed(from, 8, GROWN)), 11);
        cache.clear_snapshot();
        assert_eq!(offset(&mut cache, &reversed(to, 8, GROWN)), 11, "{from:?} {to:?}");
        assert_eq!(offset(&mut cache, &reversed(to, 3, GROWN)), 3, "{from:?} {to:?}");
        cache.clear_snapshot();
        assert_eq!(offset(&mut cache, &reversed(from, 3, GROWN)), 3, "{from:?} {to:?}");
    }
}

#[test]
fn an_outdated_result_is_kept_for_one_solve_and_nothing_of_it_is_reused() {
    let mut cache = LayoutCache::new();
    let request = reversed(LayoutUnits::CELL, 0, EVEN);
    offset(&mut cache, &request);
    cache.clear_snapshot();
    cache.clear_snapshot();
    assert!(cache.outdated.is_some() && !cache.has_result());
    let before = cache.stats();
    assert_eq!(offset(&mut cache, &request), 8);
    let after = cache.stats();
    assert_eq!(after.full_solves, before.full_solves + 1);
    assert_eq!(after.reused_nodes, before.reused_nodes);
    assert!(cache.outdated.is_none());
}
