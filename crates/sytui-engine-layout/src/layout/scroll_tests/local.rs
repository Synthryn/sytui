//! What a layout tells of its boxes and frames as they are kept: put together again they are the
//! boxes it tells in the viewport, and what it says can differ from another layout is all that does.

use std::collections::BTreeSet;

use super::super::helpers::shown_rect;
use super::super::placements::{LocalClip, LocalFrame, LocalPlacement};
use super::{LayoutPlacements, LayoutRect, LayoutScroll};

/// Two edges along one axis.
type Span = (i64, i64);

fn spans(rect: LayoutRect, by: (i64, i64)) -> [Span; 2] {
    let (x, y) = (i64::from(rect.x) + by.0, i64::from(rect.y) + by.1);
    [(x, x + i64::from(rect.width)), (y, y + i64::from(rect.height))]
}

fn rect_of(spans: [Span; 2]) -> LayoutRect {
    let [(left, right), (top, bottom)] = spans;
    LayoutRect {
        x: i32::try_from(left).expect("column"),
        y: i32::try_from(top).expect("row"),
        width: u32::try_from(right - left).expect("width"),
        height: u32::try_from(bottom - top).expect("height"),
    }
}

/// What both `shown` and `clip`, which counts from `by`, leave; `None` when that is nothing.
fn cut(shown: [Span; 2], clip: LocalClip, by: (i64, i64)) -> Option<[Span; 2]> {
    let clip = match clip {
        LocalClip::Everywhere => return Some(shown),
        LocalClip::Nothing => return None,
        LocalClip::Rect(rect) => rect,
    };
    let [columns, rows] = spans(clip, by);
    let meet = |one: Span, other: Span| (one.0.max(other.0), one.1.min(other.1));
    let left = [meet(shown[0], columns), meet(shown[1], rows)];
    left.iter().all(|(start, end)| start < end).then_some(left)
}

/// The frames from the one `own` stands in to the viewport.
fn way_out(placements: &LayoutPlacements, own: &LocalPlacement) -> Vec<LocalFrame> {
    let mut way = Vec::new();
    let mut number = own.frame;
    loop {
        let frame = placements.local_frame(number).expect("a frame");
        way.push(frame);
        if number == 0 {
            return way;
        }
        assert!(frame.parent < number, "a frame follows the one it stands in");
        number = frame.parent;
    }
}

/// Every box of `placements`, put together from its place in its frame.
pub(super) fn assert_told_as_kept(label: &str, placements: &LayoutPlacements) {
    for index in 0..placements.len() {
        let own = placements.local_at(index).expect("a box");
        let shown_at = if own.is_overlay { Some(index) } else { placements.presented(own.id) };
        let shown_at = shown_at.expect("where it shows");
        let told = placements.exact_at(shown_at).or_else(|| placements.at(shown_at));
        let told = told.expect("a box in the viewport");
        let way = way_out(placements, &own);
        // Where what stands in the frame so many steps further out counts from.
        let from = |step: usize| {
            way.iter().skip(step).fold((0, 0), |(x, y), frame| {
                (x + i64::from(frame.shift.0), y + i64::from(frame.shift.1))
            })
        };
        let label = format!("{label}, box {index}, {own:?}");
        assert_eq!(rect_of(spans(own.rect, from(0))), told.rect, "{label}");
        assert_eq!(rect_of(spans(own.content_rect, from(0))), told.content_rect, "{label}");

        let is_copy = placements.at(shown_at).expect("a box").is_overlay;
        let shown = if is_copy { own.rect } else { shown_rect(own.rect, own.content_rect) };
        let shown = spans(shown, from(0));
        let is_something = shown.iter().all(|(start, end)| start < end);
        let clips = way.iter().enumerate().map(|(step, frame)| (frame.clip, from(step + 1)));
        let left = std::iter::once((own.clip, from(0)))
            .chain(clips)
            .try_fold(shown, |shown, (clip, by)| cut(shown, clip, by))
            .filter(|_| is_something);
        assert_eq!(left.map(rect_of), told.clipped_rect, "{label}");

        let port = (own.port != 0).then(|| placements.local_frame(own.port).expect("a port"));
        assert!(port.is_none_or(|port| port.is_port), "{label}");
        let offset = port.map_or_else(LayoutScroll::default, |port| port.scroll_offset);
        assert_eq!(offset, placements.at(shown_at).expect("a box").scroll_offset, "{label}");
    }
}

/// That `now` names every box and frame that is not as in `before`.
pub(super) fn assert_changes_told(
    label: &str,
    now: &LayoutPlacements,
    before: &LayoutPlacements,
) -> bool {
    let named = |at: &LayoutPlacements| -> Vec<_> {
        let of = |index| at.local_at(index).expect("a box");
        (0..at.len())
            .map(of)
            .map(|own| (own.id, own.generation, own.owner_id, own.z_index, own.is_overlay))
            .collect()
    };
    let (same_nodes, head) = (now.same_nodes(before), now.same_nodes_until(before));
    let (named_now, named_before) = (named(now), named(before));
    assert_eq!(named_now[..head], named_before[..head], "{label}");
    assert!(!same_nodes || named_now == named_before, "{label}");
    let changed: BTreeSet<usize> =
        now.stretches_changed_from(before).into_iter().flatten().collect();
    for index in (0..head).filter(|index| !changed.contains(index)) {
        assert_eq!(now.local_at(index), before.local_at(index), "{label}, box {index}");
    }
    let changed = now.frames_changed_from(before, head);
    assert!(changed.is_sorted(), "{label}");
    for number in (0..now.frame_count()).filter(|number| !changed.contains(number)) {
        assert_eq!(now.local_frame(number), before.local_frame(number), "{label}, {number}");
    }
    same_nodes
}
