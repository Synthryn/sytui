//! Wheel, keys, glides and the choice of container.

use super::*;
use crate::{LayoutRect, LayoutScroll, LayoutSize};

const MS: u64 = 1_000;

fn container(id: u64, owner: Option<u64>, extent: u32, view: u32, rows: u32) -> LayoutPlacement {
    LayoutPlacement {
        id,
        generation: 1,
        owner_id: owner,
        content_rect: LayoutRect { x: 0, y: 0, width: 10, height: view },
        scroll_extent: LayoutSize { width: 10, height: extent },
        scroll_offset: LayoutScroll { columns: 0, rows },
        scroll_axes: LayoutScrollAxes { columns: false, rows: true },
        user_scroll_axes: LayoutScrollAxes { columns: false, rows: true },
        ..LayoutPlacement::default()
    }
}

fn leaf(id: u64, owner: u64) -> LayoutPlacement {
    LayoutPlacement { id, generation: 1, owner_id: Some(owner), ..LayoutPlacement::default() }
}

fn wheel(node: u64, delta: i32, at_ms: u64) -> ScrollCommand {
    ScrollCommand {
        node,
        axis: ScrollAxis::Rows,
        intent: ScrollIntent::Wheel(delta),
        at_micros: at_ms * MS,
        scope: None,
    }
}

/// A gesture over the leaf under the pointer; `To` names the list itself.
fn command(intent: ScrollIntent) -> ScrollCommand {
    let node = if matches!(intent, ScrollIntent::To { .. }) { 1 } else { 2 };
    ScrollCommand { node, axis: ScrollAxis::Rows, intent, at_micros: 0, scope: None }
}

/// A list of 60 rows in a 10-row view, with one leaf under the pointer.
fn list(rows: u32) -> LayoutPlacements {
    vec![container(1, None, 60, 10, rows), leaf(2, 1)].into()
}

fn rows_of(requests: &[ScrollOffsetRequest]) -> Vec<u32> {
    requests.iter().map(|request| request.offset).collect()
}

#[test]
fn a_lone_notch_moves_three_rows_and_a_dense_stream_one_row_a_report() {
    let mut feel = ScrollFeel::default();
    assert_eq!(feel.wheel_cells(ScrollAxis::Rows, 0, 1), 3);
    assert_eq!(feel.wheel_cells(ScrollAxis::Rows, 100 * MS, 1), 3);
    assert_eq!(feel.wheel_cells(ScrollAxis::Rows, 116 * MS, 1), 1);
    assert_eq!(feel.wheel_cells(ScrollAxis::Rows, 132 * MS, 2), 2);
    assert_eq!(feel.wheel_cells(ScrollAxis::Rows, 164 * MS, 1), 3);
    assert_eq!(
        feel.wheel_cells(ScrollAxis::Rows, 180 * MS, -1),
        -3,
        "a reversal is a notch of its own"
    );
    let burst =
        [300 * MS, 300 * MS + 1, 302 * MS].map(|at| feel.wheel_cells(ScrollAxis::Rows, at, 1));
    assert_eq!(burst, [3, 0, 0], "one notch reported three times");
}

#[test]
fn notch_rows_of_one_turns_acceleration_off() {
    let mut feel = ScrollFeel::default();
    feel.configure(ScrollFeelConfig { notch_rows: 1, animate: false });
    assert_eq!(feel.wheel_cells(ScrollAxis::Rows, 0, 1), 1);
    assert_eq!(feel.wheel_cells(ScrollAxis::Rows, 500 * MS, 4), 4);
}

#[test]
fn a_burst_in_one_commit_accumulates_and_clamps_at_both_ends() {
    let mut feel = ScrollFeel::default();
    let burst: Vec<ScrollCommand> = (0..30).map(|i| wheel(2, 1, i)).collect();
    let requests = feel.run(&burst, &list(0), false, 0);
    assert_eq!(rows_of(&requests), vec![3 + 27]);
    let end = feel.run(&[wheel(2, 500, 1_000)], &list(0), false, 0);
    assert_eq!(rows_of(&end), vec![50]);
    let up = feel.run(&[wheel(2, -500, 2_000)], &list(50), false, 0);
    assert_eq!(rows_of(&up), vec![0]);
    assert_eq!(feel.run(&[wheel(2, -1, 3_000)], &list(0), false, 0).len(), 0);
}

#[test]
fn a_wheel_report_moves_no_further_than_its_container_shows() {
    for (view, step) in [(0, 1), (1, 1), (2, 2), (3, 3), (10, 3)] {
        let list: LayoutPlacements = vec![container(1, None, 60, view, 20), leaf(2, 1)].into();
        let moved = |commands: &[ScrollCommand]| {
            rows_of(&ScrollFeel::default().run(commands, &list, false, 0))
        };
        assert_eq!(moved(&[wheel(2, 1, 0)]), [20 + step], "down in {view} rows");
        assert_eq!(moved(&[wheel(2, -1, 0)]), [20 - step], "up in {view} rows");
        let two_notches = [wheel(2, 1, 0), wheel(2, 1, 100)];
        assert_eq!(moved(&two_notches), [20 + 2 * step], "two notches in {view} rows");
        let stream = [wheel(2, 1, 0), wheel(2, 1, 16), wheel(2, 1, 32)];
        assert_eq!(moved(&stream), [20 + step + 2], "a stream in {view} rows");
        assert_eq!(moved(&[wheel(2, 4, 0)]), [20 + 4 * step], "four at once in {view} rows");
    }
}

#[test]
fn a_sideways_wheel_report_moves_no_further_than_its_container_shows() {
    for (view, step) in [(1, 1), (4, 4), (6, 6), (20, 6)] {
        let axes = LayoutScrollAxes { columns: true, rows: false };
        let strip = LayoutPlacement {
            content_rect: LayoutRect { x: 0, y: 0, width: view, height: 1 },
            scroll_extent: LayoutSize { width: 60, height: 1 },
            scroll_axes: axes,
            user_scroll_axes: axes,
            ..container(1, None, 1, 1, 0)
        };
        let report = ScrollCommand { axis: ScrollAxis::Columns, ..wheel(2, 1, 0) };
        let strip = vec![strip, leaf(2, 1)].into();
        let moved = ScrollFeel::default().run(&[report], &strip, false, 0);
        assert_eq!(rows_of(&moved), [step], "{view} columns");
    }
}

#[test]
fn the_container_that_cannot_move_leaves_the_wheel_to_the_one_around_it() {
    let mut feel = ScrollFeel::default();
    // Inner list (id 2) at its end, outer (id 1) with room.
    let placements =
        vec![container(1, None, 40, 10, 0), container(2, Some(1), 20, 10, 10), leaf(3, 2)].into();
    let requests = feel.run(&[wheel(3, 1, 0)], &placements, false, 0);
    assert_eq!(requests.len(), 1);
    assert_eq!((requests[0].container, requests[0].offset), (1, 3));
}

#[test]
fn a_scope_keeps_a_gesture_inside_its_subtree() {
    let mut feel = ScrollFeel::default();
    let placements =
        vec![container(1, None, 40, 10, 0), container(2, Some(1), 20, 10, 10), leaf(3, 2)].into();
    let scoped = ScrollCommand { scope: Some(2), ..wheel(3, 1, 0) };
    assert_eq!(feel.run(&[scoped], &placements, false, 0).len(), 0);
}

#[test]
fn a_burst_continues_in_its_container_when_the_target_node_is_gone() {
    let mut feel = ScrollFeel::default();
    feel.run(&[wheel(2, 1, 0)], &list(0), false, 0);
    let requests = feel.run(&[wheel(99, 1, 10)], &list(3), false, 0);
    assert_eq!(rows_of(&requests), vec![4]);
    for _ in 0..RECENT_COMMITS {
        feel.step(&list(4), false, 0);
    }
    assert_eq!(feel.run(&[wheel(99, 1, 20)], &list(4), false, 0).len(), 0);
}

#[test]
fn easing_starts_fast_settles_and_ends_exactly() {
    assert_eq!(ease_out_cubic(0), 0);
    assert_eq!(ease_out_cubic(1_000), 1_000);
    assert_eq!(ease_out_cubic(500), 875);
    let curve: Vec<u64> = (0..=10).map(|step| ease_out_cubic(step * 100)).collect();
    assert!(curve.windows(2).all(|pair| pair[0] <= pair[1]));
    let steps: Vec<u64> = curve.windows(2).map(|pair| pair[1] - pair[0]).collect();
    assert!(steps.first() > steps.last(), "the steps shrink toward the end");
}

#[test]
fn a_glide_lasts_a_tenth_of_a_second_to_a_hundred_and_fifty_milliseconds() {
    assert_eq!(glide_duration_micros(9), 118_000);
    assert_eq!(glide_duration_micros(1_000), 150_000);
    assert_eq!(glide_duration_micros(0), 100_000);
}

/// Steps a glide from `from` in frame-sized steps, applying each request to the next solve.
fn glide_tops(feel: &mut ScrollFeel, from: u32, frames: u32) -> Vec<u32> {
    let mut top = from;
    let mut tops = Vec::new();
    for frame in 1..=frames {
        let requests = feel.step(&list(top), false, u64::from(frame) * GLIDE_FRAME_MICROS);
        if let Some(request) = requests.first() {
            top = request.offset;
        }
        tops.push(top);
    }
    tops
}

#[test]
fn a_page_glides_row_by_row_inside_its_budget_and_ends_on_the_target() {
    let mut feel = ScrollFeel::default();
    let started = feel.run(&[command(ScrollIntent::Page(1))], &list(0), false, 0);
    assert!(started.is_empty(), "the glide's own step moves the first row");
    assert_eq!(feel.wake_delay_micros(), Some(GLIDE_FRAME_MICROS));
    feel.set_frame_micros(50_000);
    assert_eq!(feel.wake_delay_micros(), Some(50_000), "a slow route paces the glide");
    let tops = glide_tops(&mut feel, 0, 10);
    assert_eq!(tops.last(), Some(&9));
    assert!(tops.windows(2).all(|pair| pair[0] <= pair[1]));
    let frames = tops.iter().position(|top| *top == 9).map_or(usize::MAX, |at| at + 1);
    assert!((4..=9).contains(&frames), "{frames} frames");
    let budget = MAX_GLIDE_MICROS + GLIDE_FRAME_MICROS;
    assert!(u64::try_from(frames).is_ok_and(|frames| frames * GLIDE_FRAME_MICROS <= budget));
    assert!(!feel.is_active());
    assert_eq!(feel.wake_delay_micros(), None);
}

#[test]
fn a_second_page_adds_to_the_glide_in_flight() {
    let mut feel = ScrollFeel::default();
    feel.run(&[command(ScrollIntent::Page(1))], &list(0), false, 0);
    feel.run(&[command(ScrollIntent::Page(1))], &list(0), false, 0);
    let tops = glide_tops(&mut feel, 0, 20);
    assert_eq!(tops.last(), Some(&18));
}

#[test]
fn a_wheel_report_takes_over_where_the_glide_stands() {
    let mut feel = ScrollFeel::default();
    feel.config.notch_rows = 1;
    feel.run(&[command(ScrollIntent::Page(1))], &list(0), false, 0);
    let standing = feel.step(&list(0), false, 2 * GLIDE_FRAME_MICROS);
    let at = standing.first().map_or(0, |request| request.offset);
    assert!((1..9).contains(&at));
    let taken = feel.run(&[wheel(2, 1, 100)], &list(at), false, 3 * GLIDE_FRAME_MICROS);
    assert_eq!(rows_of(&taken), vec![at + 1]);
    assert!(!feel.is_active());
}

#[test]
fn home_and_end_glide_across_the_whole_list() {
    let mut feel = ScrollFeel::default();
    feel.run(&[command(ScrollIntent::Edge { end: true })], &list(0), false, 0);
    assert_eq!(glide_tops(&mut feel, 0, 20).last(), Some(&50));
    feel.run(&[command(ScrollIntent::Edge { end: false })], &list(50), false, 0);
    assert_eq!(glide_tops(&mut feel, 50, 20).last(), Some(&0));
}

#[test]
fn a_line_and_a_small_jump_are_made_at_once() {
    let mut feel = ScrollFeel::default();
    let line = feel.run(&[command(ScrollIntent::Line(1))], &list(0), false, 0);
    assert_eq!(rows_of(&line), vec![1]);
    let small =
        feel.run(&[command(ScrollIntent::To { offset: 1, smooth: true })], &list(0), false, 0);
    assert_eq!(rows_of(&small), vec![1]);
    assert!(!feel.is_active());
}

#[test]
fn reduced_motion_and_animate_off_jump_at_once() {
    for (reduced, animate) in [(true, true), (false, false)] {
        let mut feel = ScrollFeel::default();
        feel.config.animate = animate;
        let page = feel.run(&[command(ScrollIntent::Page(1))], &list(0), reduced, 0);
        assert_eq!(rows_of(&page), vec![9]);
        assert!(!feel.is_active());
    }
}

#[test]
fn a_plain_scroll_to_ends_a_glide_and_a_smooth_one_glides() {
    let mut feel = ScrollFeel::default();
    let to = |offset, smooth| command(ScrollIntent::To { offset, smooth });
    assert_eq!(feel.run(&[to(30, true)], &list(0), false, 0).len(), 0);
    assert!(feel.is_active());
    let at = feel.step(&list(0), false, GLIDE_FRAME_MICROS);
    let top = at.first().map_or(0, |request| request.offset);
    let plain = feel.run(&[to(40, false)], &list(top), false, 0);
    assert_eq!(rows_of(&plain), vec![40]);
    assert!(!feel.is_active());
}

#[test]
fn a_plain_scroll_to_where_a_container_stands_ends_the_glide_asked_before_it() {
    let mut feel = ScrollFeel::default();
    let stay = command(ScrollIntent::To { offset: 40, smooth: false });
    let asked = feel.run(&[command(ScrollIntent::Page(-1)), stay], &list(40), false, 0);
    assert_eq!(asked, []);
    assert!(!feel.is_active());
}

#[test]
fn a_container_the_author_moved_ends_its_glide() {
    let mut feel = ScrollFeel::default();
    feel.run(&[command(ScrollIntent::Page(1))], &list(0), false, 0);
    // The layout shows a row the engine did not set.
    assert_eq!(feel.step(&list(7), false, GLIDE_FRAME_MICROS).len(), 0);
    assert!(!feel.is_active());
}

#[test]
fn a_focus_reveal_glides_from_where_the_container_stood() {
    let mut feel = ScrollFeel::default();
    let reveal = [ScrollRevealMove { container: 1, from: 0, to: 40 }];
    assert!(feel.glide_reveal(&reveal, false, 0));
    let first = feel.step(&list(40), false, 0);
    assert_eq!(first.len(), 1);
    assert!(first[0].offset < 40);
    let mut other = ScrollFeel::default();
    assert!(!other.glide_reveal(&[ScrollRevealMove { container: 1, from: 0, to: 1 }], false, 0));
    assert!(!other.glide_reveal(&reveal, true, 0));
    assert!(!other.is_active());
}

#[test]
fn a_glide_under_reduced_motion_lands_on_its_target() {
    let mut feel = ScrollFeel::default();
    feel.run(&[command(ScrollIntent::Page(1))], &list(0), false, 0);
    let landed = feel.step(&list(0), true, GLIDE_FRAME_MICROS);
    assert_eq!(rows_of(&landed), vec![9]);
    assert!(!feel.is_active());
}
