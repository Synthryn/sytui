//! What transforms bring into view and what clips it there, held against placements that were
//! moved as far for real.

use std::collections::BTreeMap;

use super::*;

type Edges = [i64; 4];

const EVERYWHERE: Edges = [i64::MIN, i64::MIN, i64::MAX, i64::MAX];

fn meet(one: Edges, other: Edges) -> Edges {
    [one[0].max(other[0]), one[1].max(other[1]), one[2].min(other[2]), one[3].min(other[3])]
}

fn edges_of(part: &MovedClip, (x, y): (i64, i64)) -> Edges {
    let along = |edges: Option<(i32, i32)>, by: i64| {
        edges.map_or((i64::MIN, i64::MAX), |(start, end)| {
            (i64::from(start) + by, i64::from(end) + by)
        })
    };
    let ((left, right), (top, bottom)) = (along(part.across, x), along(part.down, y));
    [left, top, right, bottom]
}

/// `moved` are `kept` with every box that can be drawn elsewhere `by` cells further.
pub(super) fn assert_drawn_like_moved(
    label: &str,
    kept: &LayoutPlacements,
    moved: &LayoutPlacements,
    by: (i32, i32),
) -> usize {
    let units = kept.units();
    let solved = |of: &LayoutPlacements, at| of.exact_at(at).or_else(|| of.at(at)).expect("a box");
    let shift =
        (f64::from(by.0) * f64::from(units.columns), f64::from(by.1) * f64::from(units.rows));
    let Some(drawn) = kept.transformed(|_, _| Some(LayoutTransform { scale: (1.0, 1.0), shift }))
    else {
        assert_eq!(kept.in_view(), moved.in_view(), "{label} moves nothing");
        return 0;
    };
    let shown = drawn.in_view();
    let brought: Vec<usize> =
        moved.in_view().iter().copied().filter(|at| !kept.in_view().contains(at)).collect();
    assert!(kept.in_view().iter().all(|at| shown.contains(at)), "{label} lost a box");
    for at in &brought {
        assert!(shown.contains(at), "{label} did not find {:?}", moved.at(*at));
    }
    // By the frame of each transformed box: how far it went, and all that clips it.
    let mut movers: BTreeMap<usize, ((i64, i64), Edges)> = BTreeMap::new();
    for at in shown {
        let Some(clips) = drawn.moved_clips(*at) else {
            assert_eq!(kept.at(*at), moved.at(*at), "{label} says this box stays");
            continue;
        };
        let (was, is) = (solved(kept, *at), solved(moved, *at));
        let went = (
            i64::from(is.rect.x) - i64::from(was.rect.x),
            i64::from(is.rect.y) - i64::from(was.rect.y),
        );
        let mut clip = EVERYWHERE;
        for part in &clips.parts {
            let by = match part.moved_by {
                by if by == clips.moves && by.is_some() => went,
                Some(by) => movers.get(&by).expect("a box around is told first").0,
                None => (0, 0),
            };
            clip = meet(clip, edges_of(part, by));
        }
        if let Some(within) = clips.within {
            clip = meet(clip, movers.get(&within).expect("a box around is told first").1);
        }
        if let Some(frame) = clips.moves {
            movers.insert(frame, (went, clip));
        }
        let expected = is.inherited_clip.map(|rect| {
            let (x, y) = (i64::from(rect.x), i64::from(rect.y));
            [x, y, x + i64::from(rect.width), y + i64::from(rect.height)]
        });
        let clip = Some(clip).filter(|clip| clip[0] < clip[2] && clip[1] < clip[3]);
        if is.visible || clip.is_some() {
            assert_eq!(clip, expected, "{label} clips {is:?} by {clips:?}");
        }
    }
    brought.len()
}
