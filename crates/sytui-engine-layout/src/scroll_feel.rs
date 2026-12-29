//! Scroll feel owned by the engine: wheel acceleration, glides and the choice of container.
//!
//! The host forwards gestures as [`ScrollCommand`]s with their own timestamps; the engine decides
//! which container moves and to which row. A glide is a target the engine steps on its motion
//! clock, one step per commit, and reports the wake it needs so an idle session schedules nothing.
//! Reduced motion turns every glide into an immediate move.

use std::collections::{BTreeMap, HashMap};

use crate::{LayoutPlacement, MAX_FOCUS_DEPTH};

/// Rows a lone wheel notch moves, like a browser.
pub const DEFAULT_NOTCH_ROWS: u32 = 3;
/// Most commands one commit carries.
pub const MAX_SCROLL_COMMANDS: usize = 1024;
/// Wheel reports closer than this are one stream (a trackpad, a spinning wheel), not notches.
pub const NOTCH_GAP_MICROS: u64 = 32_000;
/// Reports this close to the notch that opened a burst are the same notch (Ghostty sends three).
const NOTCH_BURST_MICROS: u64 = 2_000;
/// Most reports one notch is; more than that at once is a stream that moves a row a report.
const NOTCH_BURST_REPORTS: u32 = 3;
/// A glide steps at the frame rate the host commits at.
pub const GLIDE_FRAME_MICROS: u64 = 16_000;
/// A jump of fewer rows is just made.
pub const MIN_GLIDE_ROWS: u32 = 2;
const MIN_GLIDE_MICROS: u64 = 100_000;
const MAX_GLIDE_MICROS: u64 = 150_000;
const GLIDE_MICROS_PER_ROW: u64 = 2_000;
/// A burst keeps its container for this many commits after the node it targeted may be gone.
const RECENT_COMMITS: u8 = 3;
const PERMILLE: u64 = 1_000;

/// The constants a host may tune; the defaults are what an application gets.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollFeelConfig {
    /// Rows of a lone wheel notch; 1 turns acceleration off.
    pub notch_rows: u32,
    /// Whether page, end, scrollbar and focus jumps glide.
    pub animate: bool,
}

impl Default for ScrollFeelConfig {
    fn default() -> Self {
        Self { notch_rows: DEFAULT_NOTCH_ROWS, animate: true }
    }
}

/// What a gesture asks of a container.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ScrollIntent {
    /// A wheel report of this many rows (negative is up); one notch or a dense stream.
    Wheel(i32),
    /// A line step, made at once.
    Line(i32),
    /// This many pages, one row of overlap each; glides.
    Page(i32),
    /// The top or the bottom; glides.
    Edge {
        /// Whether the bottom is meant.
        end: bool,
    },
    /// An exact row of exactly the named container, gliding when `smooth`.
    To {
        /// The requested row, clamped to the container's range.
        row: u32,
        /// Whether to glide there.
        smooth: bool,
    },
}

/// One gesture of the host, in the order it happened.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollCommand {
    /// The node under the pointer or holding focus; `To` names the container itself.
    pub node: u64,
    /// What the gesture asks.
    pub intent: ScrollIntent,
    /// When the host saw the report, on the host's monotonic clock.
    pub at_micros: u64,
    /// The root a gesture may not leave: only this node's subtree scrolls (an open modal).
    pub scope: Option<u64>,
}

/// The row a container must be set to.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollRowRequest {
    /// Retained node identity of the container.
    pub container: u64,
    /// Generation paired with the identity in the retained tree.
    pub generation: u64,
    /// The row to show at the top.
    pub rows: u32,
}

/// A container whose offset the focus reveal moved, with where it was and where it ended.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollRevealMove {
    /// Retained node identity of the container.
    pub container: u64,
    /// Row before the reveal.
    pub from: u32,
    /// Row after the reveal.
    pub to: u32,
}

#[derive(Clone, Copy, Debug)]
struct Glide {
    from: u32,
    to: u32,
    started_at: u64,
    duration: u64,
    /// The row the engine last set; any other offset means something else moved the container.
    expected: u32,
}

/// Wheel policy, glides and the recent container of one engine.
#[derive(Clone, Debug, Default)]
pub struct ScrollFeel {
    config: ScrollFeelConfig,
    wheel: Option<(u64, i32, u64, u32)>,
    recent: Option<(u64, u8)>,
    glides: BTreeMap<u64, Glide>,
    /// Time between the frames of a glide on the route that carries it; 0 keeps the default.
    frame_micros: u64,
}

/// Easing of a glide: starts fast and settles, as permille of the distance for permille of the time.
#[must_use]
pub fn ease_out_cubic(progress: u64) -> u64 {
    let left = PERMILLE.saturating_sub(progress.min(PERMILLE));
    PERMILLE - left * left * left / (PERMILLE * PERMILLE)
}

/// How long a glide of `rows` takes: a tenth of a second, growing to 150 ms for a long jump.
#[must_use]
pub fn glide_duration_micros(rows: u32) -> u64 {
    (MIN_GLIDE_MICROS + GLIDE_MICROS_PER_ROW * u64::from(rows)).min(MAX_GLIDE_MICROS)
}

fn glide_row(glide: &Glide, now: u64) -> u32 {
    let elapsed = now.saturating_sub(glide.started_at);
    let progress = (elapsed * PERMILLE / glide.duration).min(PERMILLE);
    if progress >= PERMILLE {
        return glide.to;
    }
    let span = i64::from(glide.to) - i64::from(glide.from);
    let eased = i64::try_from(ease_out_cubic(progress)).unwrap_or(0);
    // Rounded half away from zero, like `Math.round` of a positive distance.
    let moved = (span * eased + span.signum() * 500) / 1_000;
    u32::try_from((i64::from(glide.from) + moved).max(0)).unwrap_or(glide.to)
}

/// Rows a container can scroll: the extent beyond its content box, when its solved overflow allows.
fn max_rows(placement: &LayoutPlacement) -> u32 {
    if !placement.scroll_axes.rows {
        return 0;
    }
    placement.scroll_extent.height.saturating_sub(placement.content_rect.height)
}

fn is_container(placement: &LayoutPlacement) -> bool {
    !placement.is_overlay && max_rows(placement) > 0
}

fn clamp_row(row: i64, max: u32) -> u32 {
    u32::try_from(row.clamp(0, i64::from(max))).unwrap_or(max)
}

type Index<'a> = HashMap<u64, &'a LayoutPlacement>;

fn index(placements: &[LayoutPlacement]) -> Index<'_> {
    placements.iter().filter(|placement| !placement.is_overlay).map(|p| (p.id, p)).collect()
}

/// Whether `container` is `scope` or lies beneath it on the owner chain.
fn within(index: &Index<'_>, container: &LayoutPlacement, scope: u64) -> bool {
    let mut at = Some(container);
    for _ in 0..MAX_FOCUS_DEPTH {
        let Some(placement) = at else { return false };
        if placement.id == scope {
            return true;
        }
        at = placement.owner_id.and_then(|owner| index.get(&owner).copied());
    }
    false
}

impl ScrollFeel {
    /// Replaces the tunable constants.
    pub fn configure(&mut self, config: ScrollFeelConfig) {
        self.config = config;
    }

    /// Pace the frames of a glide at `micros`, for a route that cannot carry every frame.
    pub fn set_frame_micros(&mut self, micros: u64) {
        self.frame_micros = micros;
    }

    /// Whether a glide is still moving something.
    #[must_use]
    pub fn is_active(&self) -> bool {
        !self.glides.is_empty()
    }

    /// Delay until the next step while a glide runs; `None` when nothing moves.
    #[must_use]
    pub fn wake_delay_micros(&self) -> Option<u64> {
        let frame = if self.frame_micros == 0 { GLIDE_FRAME_MICROS } else { self.frame_micros };
        self.is_active().then_some(frame)
    }

    /// The rows a wheel report moves: a notch after a pause or a reversal, nothing for the rest of
    /// that notch's burst, one row a report in a dense run. No delta says how far a wheel turned,
    /// so the gap between reports tells.
    pub fn wheel_rows(&mut self, at_micros: u64, delta: i32) -> i32 {
        let heading = delta.signum();
        let pause = self.wheel.is_none_or(|(at, last, _, _)| {
            last != heading || at_micros.saturating_sub(at) >= NOTCH_GAP_MICROS
        });
        let (opened, reports) = match self.wheel {
            Some((_, _, opened, reports)) if !pause => (opened, reports.saturating_add(1)),
            _ => (at_micros, 1),
        };
        self.wheel = Some((at_micros, heading, opened, reports));
        if !pause
            && self.config.notch_rows > 1
            && reports <= NOTCH_BURST_REPORTS
            && at_micros.saturating_sub(opened) <= NOTCH_BURST_MICROS
        {
            return 0;
        }
        if pause {
            delta.saturating_mul(i32::try_from(self.config.notch_rows).unwrap_or(i32::MAX))
        } else {
            delta
        }
    }

    /// Ends the glide of one container, where it stands.
    pub fn stop(&mut self, container: u64) {
        self.glides.remove(&container);
    }

    fn animates(&self, reduced_motion: bool) -> bool {
        self.config.animate && !reduced_motion
    }

    fn start_glide(&mut self, container: u64, from: u32, to: u32, now: u64) {
        self.glides.insert(
            container,
            Glide {
                from,
                to,
                // The first step is made in the commit of the gesture itself: the glide answers at once.
                started_at: now.saturating_sub(GLIDE_FRAME_MICROS),
                duration: glide_duration_micros(from.abs_diff(to)),
                expected: from,
            },
        );
    }

    /// Runs the commands over the solved `placements` and returns the rows to set at once.
    /// Glides they start step in [`Self::step`].
    pub fn run(
        &mut self,
        commands: &[ScrollCommand],
        placements: &[LayoutPlacement],
        reduced_motion: bool,
        now: u64,
    ) -> Vec<ScrollRowRequest> {
        if commands.is_empty() {
            return Vec::new();
        }
        let index = index(placements);
        // Rows a container shows once the commands so far landed; a burst arrives before its frame.
        let mut shown: BTreeMap<u64, u32> = BTreeMap::new();
        for command in commands {
            self.command(command, &index, &mut shown, reduced_motion, now);
        }
        shown
            .into_iter()
            .filter_map(|(container, rows)| {
                let placement = index.get(&container)?;
                (placement.scroll_offset.rows != rows).then_some(ScrollRowRequest {
                    container,
                    generation: placement.generation,
                    rows,
                })
            })
            .collect()
    }

    fn command(
        &mut self,
        command: &ScrollCommand,
        index: &Index<'_>,
        shown: &mut BTreeMap<u64, u32>,
        reduced_motion: bool,
        now: u64,
    ) {
        let smooth_intent = match command.intent {
            ScrollIntent::Wheel(_) | ScrollIntent::Line(_) => false,
            ScrollIntent::Page(_) | ScrollIntent::Edge { .. } => true,
            ScrollIntent::To { smooth, .. } => smooth,
        };
        let delta = match command.intent {
            ScrollIntent::Wheel(delta) => self.wheel_rows(command.at_micros, delta),
            ScrollIntent::Line(delta) => delta,
            _ => 0,
        };
        let exact = matches!(command.intent, ScrollIntent::To { .. });
        // A burst whose node a virtual list unmounted continues in the container it was scrolling.
        let start = index.get(&command.node).copied().or_else(|| {
            let (container, _) = self.recent.filter(|_| !exact)?;
            index.get(&container).copied()
        });
        let mut seen = Vec::new();
        let mut at = start;
        while let Some(placement) = at {
            if seen.contains(&placement.id) || seen.len() >= MAX_FOCUS_DEPTH {
                return;
            }
            seen.push(placement.id);
            let eligible = is_container(placement)
                && command.scope.is_none_or(|scope| within(index, placement, scope));
            if eligible {
                let max = max_rows(placement);
                let current =
                    shown.get(&placement.id).copied().unwrap_or(placement.scroll_offset.rows);
                let gliding = self.glides.get(&placement.id).map(|glide| glide.to);
                // A glide in flight is what a further jump adds to; any other gesture takes over where it stands.
                let base = if smooth_intent { gliding.unwrap_or(current) } else { current };
                let page = i64::from(placement.content_rect.height.saturating_sub(1).max(1));
                let wanted = match command.intent {
                    ScrollIntent::Wheel(_) | ScrollIntent::Line(_) => {
                        i64::from(base) + i64::from(delta)
                    }
                    ScrollIntent::Page(pages) => i64::from(base) + page * i64::from(pages),
                    ScrollIntent::Edge { end } => i64::from(if end { max } else { 0 }),
                    ScrollIntent::To { row, .. } => i64::from(row),
                };
                let row = clamp_row(wanted, max);
                if row != base {
                    let animate = smooth_intent && self.animates(reduced_motion);
                    self.land(placement.id, (current, row), animate, now, shown);
                    self.recent = Some((placement.id, RECENT_COMMITS));
                    return;
                }
                if exact {
                    return;
                }
            } else if exact && placement.id == command.node {
                return;
            }
            at = placement.owner_id.and_then(|owner| index.get(&owner).copied());
        }
    }

    fn land(
        &mut self,
        container: u64,
        (current, row): (u32, u32),
        animate: bool,
        now: u64,
        shown: &mut BTreeMap<u64, u32>,
    ) {
        self.glides.remove(&container);
        if animate && current.abs_diff(row) >= MIN_GLIDE_ROWS {
            shown.insert(container, current);
            self.start_glide(container, current, row, now);
        } else {
            shown.insert(container, row);
        }
    }

    /// Turns a focus reveal the engine already applied into glides from where the containers stood.
    /// False when the reveal stays as made: animation is off, reduced motion is asked for, or no
    /// container moved by more than a couple of rows.
    pub fn glide_reveal(
        &mut self,
        moves: &[ScrollRevealMove],
        reduced_motion: bool,
        now: u64,
    ) -> bool {
        for movement in moves {
            // The reveal starts from where a container stands now, so no glide of it keeps going.
            self.glides.remove(&movement.container);
        }
        if !self.animates(reduced_motion)
            || !moves.iter().any(|movement| movement.from.abs_diff(movement.to) >= MIN_GLIDE_ROWS)
        {
            return false;
        }
        for movement in moves.iter().filter(|movement| movement.from != movement.to) {
            self.start_glide(movement.container, movement.from, movement.to, now);
            // The layout holds the end of the reveal until the first step takes it back.
            if let Some(glide) = self.glides.get_mut(&movement.container) {
                glide.expected = movement.to;
            }
        }
        true
    }

    /// One step of every glide at `now`; the commit counts down the life of the recent container.
    pub fn step(
        &mut self,
        placements: &[LayoutPlacement],
        reduced_motion: bool,
        now: u64,
    ) -> Vec<ScrollRowRequest> {
        self.recent = self.recent.and_then(|(container, left)| {
            left.checked_sub(1).filter(|left| *left > 0).map(|left| (container, left))
        });
        if self.glides.is_empty() {
            return Vec::new();
        }
        let index = index(placements);
        let mut requests = Vec::new();
        self.glides.retain(|container, glide| {
            let Some(placement) = index.get(container) else { return false };
            // Something else moved the container (the author's offset, a jump): the glide yields.
            if placement.scroll_offset.rows != glide.expected {
                return false;
            }
            let row = if reduced_motion { glide.to } else { glide_row(glide, now) };
            if row != glide.expected {
                glide.expected = row;
                requests.push(ScrollRowRequest {
                    container: *container,
                    generation: placement.generation,
                    rows: row,
                });
            }
            row != glide.to
        });
        requests
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{LayoutRect, LayoutScroll, LayoutScrollAxes, LayoutSize};

    const MS: u64 = 1_000;

    fn container(
        id: u64,
        owner: Option<u64>,
        extent: u32,
        view: u32,
        rows: u32,
    ) -> LayoutPlacement {
        LayoutPlacement {
            id,
            generation: 1,
            owner_id: owner,
            content_rect: LayoutRect { x: 0, y: 0, width: 10, height: view },
            scroll_extent: LayoutSize { width: 10, height: extent },
            scroll_offset: LayoutScroll { columns: 0, rows },
            scroll_axes: LayoutScrollAxes { columns: false, rows: true },
            ..LayoutPlacement::default()
        }
    }

    fn leaf(id: u64, owner: u64) -> LayoutPlacement {
        LayoutPlacement { id, generation: 1, owner_id: Some(owner), ..LayoutPlacement::default() }
    }

    fn wheel(node: u64, delta: i32, at_ms: u64) -> ScrollCommand {
        ScrollCommand {
            node,
            intent: ScrollIntent::Wheel(delta),
            at_micros: at_ms * MS,
            scope: None,
        }
    }

    /// A gesture over the leaf under the pointer; `To` names the list itself.
    fn command(intent: ScrollIntent) -> ScrollCommand {
        let node = if matches!(intent, ScrollIntent::To { .. }) { 1 } else { 2 };
        ScrollCommand { node, intent, at_micros: 0, scope: None }
    }

    /// A list of 60 rows in a 10-row view, with one leaf under the pointer.
    fn list(rows: u32) -> Vec<LayoutPlacement> {
        vec![container(1, None, 60, 10, rows), leaf(2, 1)]
    }

    fn rows_of(requests: &[ScrollRowRequest]) -> Vec<u32> {
        requests.iter().map(|request| request.rows).collect()
    }

    #[test]
    fn a_lone_notch_moves_three_rows_and_a_dense_stream_one_row_a_report() {
        let mut feel = ScrollFeel::default();
        assert_eq!(feel.wheel_rows(0, 1), 3);
        assert_eq!(feel.wheel_rows(100 * MS, 1), 3);
        assert_eq!(feel.wheel_rows(116 * MS, 1), 1);
        assert_eq!(feel.wheel_rows(132 * MS, 2), 2);
        assert_eq!(feel.wheel_rows(164 * MS, 1), 3);
        assert_eq!(feel.wheel_rows(180 * MS, -1), -3, "a reversal is a notch of its own");
        let burst = [300 * MS, 300 * MS + 1, 302 * MS].map(|at| feel.wheel_rows(at, 1));
        assert_eq!(burst, [3, 0, 0], "one notch reported three times");
    }

    #[test]
    fn notch_rows_of_one_turns_acceleration_off() {
        let mut feel = ScrollFeel::default();
        feel.configure(ScrollFeelConfig { notch_rows: 1, animate: false });
        assert_eq!(feel.wheel_rows(0, 1), 1);
        assert_eq!(feel.wheel_rows(500 * MS, 4), 4);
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
    fn the_container_that_cannot_move_leaves_the_wheel_to_the_one_around_it() {
        let mut feel = ScrollFeel::default();
        // Inner list (id 2) at its end, outer (id 1) with room.
        let placements =
            vec![container(1, None, 40, 10, 0), container(2, Some(1), 20, 10, 10), leaf(3, 2)];
        let requests = feel.run(&[wheel(3, 1, 0)], &placements, false, 0);
        assert_eq!(requests.len(), 1);
        assert_eq!((requests[0].container, requests[0].rows), (1, 3));
    }

    #[test]
    fn a_scope_keeps_a_gesture_inside_its_subtree() {
        let mut feel = ScrollFeel::default();
        let placements =
            vec![container(1, None, 40, 10, 0), container(2, Some(1), 20, 10, 10), leaf(3, 2)];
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
                top = request.rows;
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
        let at = standing.first().map_or(0, |request| request.rows);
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
            feel.run(&[command(ScrollIntent::To { row: 1, smooth: true })], &list(0), false, 0);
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
        let to = |row, smooth| command(ScrollIntent::To { row, smooth });
        assert_eq!(feel.run(&[to(30, true)], &list(0), false, 0).len(), 0);
        assert!(feel.is_active());
        let at = feel.step(&list(0), false, GLIDE_FRAME_MICROS);
        let top = at.first().map_or(0, |request| request.rows);
        let plain = feel.run(&[to(40, false)], &list(top), false, 0);
        assert_eq!(rows_of(&plain), vec![40]);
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
        assert!(first[0].rows < 40);
        let mut other = ScrollFeel::default();
        assert!(!other.glide_reveal(
            &[ScrollRevealMove { container: 1, from: 0, to: 1 }],
            false,
            0
        ));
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
}
