//! Scroll feel owned by the engine: wheel acceleration, glides and the choice of container.
//!
//! The host forwards gestures as [`ScrollCommand`]s with their own timestamps; the engine decides
//! which container moves and to which row or column. A glide is a target the engine steps on its motion
//! clock, one step per commit, and reports the wake it needs so an idle session schedules nothing.
//! Reduced motion turns every glide into an immediate move.

use std::collections::BTreeMap;
use std::sync::Arc;

use crate::{LayoutPlacement, LayoutPlacements, LayoutScrollAxes, MAX_FOCUS_DEPTH};

mod axis;
mod snap;

pub use axis::ScrollAxis;
use axis::clamp_offset;
use snap::{Heading, Rest, Rests, nearest};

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
/// How long the wheel is still before a snapping container comes to rest.
const SNAP_SETTLE_MICROS: u64 = 120_000;
/// A row is as tall as two columns are wide, so a notch goes equally far both ways.
const COLUMNS_PER_ROW: i32 = 2;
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
    /// A wheel report of this many rows or columns (negative is up or left); one notch or a dense
    /// stream.
    Wheel(i32),
    /// A line step, made at once.
    Line(i32),
    /// This many pages, one row or column of overlap each; glides.
    Page(i32),
    /// The start or the end; glides.
    Edge {
        /// Whether the end is meant.
        end: bool,
    },
    /// An exact row or column of exactly the named container, gliding when `smooth`.
    To {
        /// The requested row or column, clamped to the container's range.
        offset: u32,
        /// Whether to glide there.
        smooth: bool,
    },
}

/// One gesture of the host, in the order it happened.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollCommand {
    /// The node under the pointer or holding focus; `To` names the container itself.
    pub node: u64,
    /// The axis it moves.
    pub axis: ScrollAxis,
    /// What the gesture asks.
    pub intent: ScrollIntent,
    /// When the host saw the report, on the host's monotonic clock.
    pub at_micros: u64,
    /// The root a gesture may not leave: only this node's subtree scrolls (an open modal).
    pub scope: Option<u64>,
}

/// The row or column a container must be set to.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ScrollOffsetRequest {
    /// Retained node identity of the container.
    pub container: u64,
    /// Generation paired with the identity in the retained tree.
    pub generation: u64,
    /// Which scroll direction `offset` is in.
    pub axis: ScrollAxis,
    /// The row to show at the top, or the column at the left.
    pub offset: u32,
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
    /// The offset the engine last set; any other offset means something else moved the container.
    expected: u32,
}

/// The wheel reports of one burst.
#[derive(Clone, Copy, Debug)]
struct WheelBurst {
    last_at: u64,
    axis: ScrollAxis,
    heading: i32,
    opened_at: u64,
    reports: u32,
}

/// One axis of one container.
type Port = (u64, ScrollAxis);

/// Where a snapping container stood, and among which boxes.
#[derive(Clone, Debug)]
struct Standing {
    port: u32,
    reach: u32,
    /// The boxes it snaps to.
    rests: Arc<[Rest]>,
    /// The box it stood at.
    at: Option<u64>,
}

/// Wheel policy, glides and the recent container of one engine.
#[derive(Clone, Debug, Default)]
pub struct ScrollFeel {
    config: ScrollFeelConfig,
    wheel: Option<WheelBurst>,
    recent: Option<(u64, u8)>,
    glides: BTreeMap<Port, Glide>,
    /// Snapping containers the wheel moved, and when they come to rest.
    settling: BTreeMap<Port, u64>,
    /// Where each snapping container stood after the last commit.
    standing: BTreeMap<Port, Standing>,
    rests: Rests,
    /// Time between the frames of a glide on the route that carries it; 0 keeps the default.
    frame_micros: u64,
}

/// Easing of a glide: starts fast and settles, as permille of the distance for permille of the time.
#[must_use]
pub fn ease_out_cubic(progress: u64) -> u64 {
    let left = PERMILLE.saturating_sub(progress.min(PERMILLE));
    PERMILLE - left * left * left / (PERMILLE * PERMILLE)
}

/// How long a glide of `cells` takes: a tenth of a second, growing to 150 ms for a long jump.
#[must_use]
pub fn glide_duration_micros(cells: u32) -> u64 {
    (MIN_GLIDE_MICROS + GLIDE_MICROS_PER_ROW * u64::from(cells)).min(MAX_GLIDE_MICROS)
}

fn glide_offset(glide: &Glide, now: u64) -> u32 {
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

/// Whether `container` is `scope` or lies beneath it on the owner chain.
fn within(placements: &LayoutPlacements, container: &LayoutPlacement, scope: u64) -> bool {
    let mut at = Some(*container);
    for _ in 0..MAX_FOCUS_DEPTH {
        let Some(placement) = at else { return false };
        if placement.id == scope {
            return true;
        }
        at = placement.owner_id.and_then(|owner| placements.of_node(owner));
    }
    false
}

/// What the commands of one commit run over.
struct Scene<'a> {
    placements: &'a LayoutPlacements,
    reduced_motion: bool,
    now: u64,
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

    /// Whether a glide is still moving something, or a container has yet to come to rest.
    #[must_use]
    pub fn is_active(&self) -> bool {
        !self.glides.is_empty() || !self.settling.is_empty()
    }

    /// Delay until the next step while something moves or settles; `None` when nothing does.
    #[must_use]
    pub fn wake_delay_micros(&self) -> Option<u64> {
        if self.glides.is_empty() {
            return (!self.settling.is_empty()).then_some(SNAP_SETTLE_MICROS);
        }
        Some(if self.frame_micros == 0 { GLIDE_FRAME_MICROS } else { self.frame_micros })
    }

    /// The rows or columns a wheel report moves: a notch after a pause or a reversal, nothing for
    /// the rest of that notch's burst, one cell a report in a dense run. No delta says how far a
    /// wheel turned, so the gap between reports tells.
    pub fn wheel_cells(&mut self, axis: ScrollAxis, at_micros: u64, delta: i32) -> i32 {
        let heading = delta.signum();
        let running = self.wheel.filter(|burst| {
            burst.axis == axis
                && burst.heading == heading
                && at_micros.saturating_sub(burst.last_at) < NOTCH_GAP_MICROS
        });
        let burst = WheelBurst {
            last_at: at_micros,
            axis,
            heading,
            opened_at: running.map_or(at_micros, |burst| burst.opened_at),
            reports: running.map_or(1, |burst| burst.reports.saturating_add(1)),
        };
        self.wheel = Some(burst);
        if running.is_none() {
            let rows = i32::try_from(self.config.notch_rows).unwrap_or(i32::MAX);
            return delta.saturating_mul(match axis {
                ScrollAxis::Columns if rows > 1 => rows.saturating_mul(COLUMNS_PER_ROW),
                _ => rows,
            });
        }
        if self.config.notch_rows > 1
            && burst.reports <= NOTCH_BURST_REPORTS
            && at_micros.saturating_sub(burst.opened_at) <= NOTCH_BURST_MICROS
        {
            return 0;
        }
        delta
    }

    /// Ends every glide of one container, where it stands.
    pub fn stop(&mut self, container: u64) {
        self.glides.retain(|(gliding, _), _| *gliding != container);
        self.settling.retain(|(settling, _), _| *settling != container);
    }

    fn animates(&self, reduced_motion: bool) -> bool {
        self.config.animate && !reduced_motion
    }

    fn start_glide(&mut self, port: Port, from: u32, to: u32, now: u64) {
        self.glides.insert(
            port,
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

    /// Runs the commands over the solved `placements` and returns the offsets to set at once.
    /// Glides they start step in [`Self::step`].
    pub fn run(
        &mut self,
        commands: &[ScrollCommand],
        placements: &LayoutPlacements,
        reduced_motion: bool,
        now: u64,
    ) -> Vec<ScrollOffsetRequest> {
        if commands.is_empty() {
            return Vec::new();
        }
        let scene = Scene { placements, reduced_motion, now };
        // Offsets a container shows once the commands so far landed; a burst arrives before its
        // frame.
        let mut shown: BTreeMap<Port, u32> = BTreeMap::new();
        for command in commands {
            self.command(command, &scene, &mut shown);
        }
        shown
            .into_iter()
            .filter_map(|((container, axis), offset)| {
                let placement = scene.placements.of_node(container)?;
                (axis.offset(&placement) != offset).then_some(ScrollOffsetRequest {
                    container,
                    generation: placement.generation,
                    axis,
                    offset,
                })
            })
            .collect()
    }

    fn command(
        &mut self,
        command: &ScrollCommand,
        scene: &Scene<'_>,
        shown: &mut BTreeMap<Port, u32>,
    ) {
        let axis = command.axis;
        let delta = match command.intent {
            ScrollIntent::Wheel(delta) => self.wheel_cells(axis, command.at_micros, delta),
            ScrollIntent::Line(delta) => delta,
            _ => 0,
        };
        let exact = matches!(command.intent, ScrollIntent::To { .. });
        // A burst whose node a virtual list unmounted continues in the container it was scrolling.
        let start = scene.placements.of_node(command.node).or_else(|| {
            let (container, _) = self.recent.filter(|_| !exact)?;
            scene.placements.of_node(container)
        });
        let mut seen = Vec::new();
        let mut at = start;
        while let Some(placement) = at {
            if seen.contains(&placement.id) || seen.len() >= MAX_FOCUS_DEPTH {
                return;
            }
            seen.push(placement.id);
            let reach = if exact { axis.reach(&placement) } else { axis.user_reach(&placement) };
            let eligible = reach > 0
                && command.scope.is_none_or(|scope| within(scene.placements, &placement, scope));
            if eligible && self.move_port(command, delta, &placement, reach, scene, shown) {
                return;
            }
            if exact || axis.keeps_scrolling(&placement) {
                return;
            }
            at = placement.owner_id.and_then(|owner| scene.placements.of_node(owner));
        }
    }

    /// Moves one container as `command` asks; false when it already stands there.
    fn move_port(
        &mut self,
        command: &ScrollCommand,
        delta: i32,
        placement: &LayoutPlacement,
        reach: u32,
        scene: &Scene<'_>,
        shown: &mut BTreeMap<Port, u32>,
    ) -> bool {
        let axis = command.axis;
        let port = (placement.id, axis);
        let smooth = match command.intent {
            ScrollIntent::Wheel(_) | ScrollIntent::Line(_) => false,
            ScrollIntent::Page(_) | ScrollIntent::Edge { .. } => true,
            ScrollIntent::To { smooth, .. } => smooth,
        };
        let current = shown.get(&port).copied().unwrap_or(axis.offset(placement));
        // A glide in flight is what a further jump adds to; any other gesture takes over where it
        // stands.
        let gliding = self.glides.get(&port).map(|glide| glide.to);
        let base = if smooth { gliding.unwrap_or(current) } else { current };
        let page = i64::from(axis.port(placement).saturating_sub(1).max(1));
        let wanted = match command.intent {
            ScrollIntent::Wheel(reports) => {
                // A longer step would pass over cells that nobody has seen.
                let seen = scene.placements.whole_cells_in(placement.id);
                let seen = i64::from(seen.map_or(1, |cells| axis.along(cells)).max(1));
                let most = seen * i64::from(reports.unsigned_abs());
                i64::from(base) + i64::from(delta).clamp(-most, most)
            }
            ScrollIntent::Line(_) => i64::from(base) + i64::from(delta),
            ScrollIntent::Page(pages) => i64::from(base) + page * i64::from(pages),
            ScrollIntent::Edge { end } => i64::from(if end { reach } else { 0 }),
            ScrollIntent::To { offset, .. } => i64::from(offset),
        };
        let mut offset = clamp_offset(wanted, reach);
        let heading = match command.intent {
            // The wheel is followed as it turns; the container comes to rest once it is still.
            ScrollIntent::Wheel(_) => None,
            ScrollIntent::To { .. } => Some(Heading::Any),
            _ => Some(Heading::from(base, offset)),
        };
        // A step against the end it stands at goes nowhere, to no other box either.
        if let Some(heading) = heading
            && (offset != base || heading == Heading::Any)
            && axis.snaps(placement)
        {
            let rests = self.rests.of(scene.placements, placement, axis);
            offset = nearest(&rests, placement, axis, offset, heading);
        }
        if offset == base {
            // A plain scroll to where the container stands still ends a glide away from there.
            if matches!(command.intent, ScrollIntent::To { smooth: false, .. }) {
                self.glides.remove(&port);
            }
            return false;
        }
        let animate = smooth && self.animates(scene.reduced_motion);
        self.land(port, (current, offset), animate, scene.now, shown);
        if heading.is_none() && axis.snaps(placement) {
            self.settling.insert(port, scene.now.saturating_add(SNAP_SETTLE_MICROS));
        }
        self.recent = Some((placement.id, RECENT_COMMITS));
        true
    }

    fn land(
        &mut self,
        port: Port,
        (current, offset): (u32, u32),
        animate: bool,
        now: u64,
        shown: &mut BTreeMap<Port, u32>,
    ) {
        self.glides.remove(&port);
        self.settling.remove(&port);
        if animate && current.abs_diff(offset) >= MIN_GLIDE_ROWS {
            shown.insert(port, current);
            self.start_glide(port, current, offset, now);
        } else {
            shown.insert(port, offset);
        }
    }

    /// The offsets at which snapping containers come to rest: those in `ports`, which something
    /// else has just scrolled, at the box nearest to where they are; any other at the box it stood
    /// at, once its own size or the boxes in it have changed.
    pub fn rest(
        &mut self,
        ports: &[(u64, ScrollAxis)],
        placements: &LayoutPlacements,
    ) -> Vec<ScrollOffsetRequest> {
        let containers = snapping(placements);
        if containers.is_empty() {
            self.standing.clear();
            return Vec::new();
        }
        let mut requests = Vec::new();
        for (axis, placement) in &containers {
            let axis = *axis;
            let port = (placement.id, axis);
            let scrolled = ports.contains(&port);
            if scrolled {
                self.settling.remove(&port);
            } else if self.is_moving(port) {
                continue;
            }
            let rests = self.rests.of(placements, placement, axis);
            let before = self.standing.get(&port);
            if !scrolled && before.is_some_and(|before| before.is_among(&rests, placement, axis)) {
                continue;
            }
            let current = axis.offset(placement);
            let kept = before.and_then(|before| before.at).filter(|_| !scrolled);
            let offset = rests.iter().find(|rest| Some(rest.id) == kept).map_or_else(
                || nearest(&rests, placement, axis, current, Heading::Any),
                |rest| rest.offset,
            );
            let standing = Standing::new(rests, placement, axis, offset, kept);
            self.standing.insert(port, standing);
            if offset != current {
                requests.push(ScrollOffsetRequest {
                    container: placement.id,
                    generation: placement.generation,
                    axis,
                    offset,
                });
            }
        }
        requests
    }

    /// Remember where the snapping containers stand at the end of a commit, for [`Self::rest`].
    pub fn note_standing(&mut self, placements: &LayoutPlacements) {
        let containers = snapping(placements);
        self.standing.retain(|port, _| {
            containers.iter().any(|(axis, placement)| (placement.id, *axis) == *port)
        });
        if containers.is_empty() {
            self.rests = Rests::default();
            return;
        }
        for (axis, placement) in &containers {
            let axis = *axis;
            let port = (placement.id, axis);
            if self.is_moving(port) {
                // On its way to another box.
                if let Some(standing) = self.standing.get_mut(&port) {
                    standing.at = None;
                }
                continue;
            }
            let rests = self.rests.of(placements, placement, axis);
            let before = self.standing.get(&port).and_then(|standing| standing.at);
            let standing = Standing::new(rests, placement, axis, axis.offset(placement), before);
            self.standing.insert(port, standing);
        }
    }

    /// Whether a glide moves this axis of a container, or the wheel has just done so.
    fn is_moving(&self, port: Port) -> bool {
        self.glides.contains_key(&port) || self.settling.contains_key(&port)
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
            self.stop(movement.container);
        }
        if !self.animates(reduced_motion)
            || !moves.iter().any(|movement| movement.from.abs_diff(movement.to) >= MIN_GLIDE_ROWS)
        {
            return false;
        }
        for movement in moves.iter().filter(|movement| movement.from != movement.to) {
            let port = (movement.container, ScrollAxis::Rows);
            self.start_glide(port, movement.from, movement.to, now);
            // The layout holds the end of the reveal until the first step takes it back.
            if let Some(glide) = self.glides.get_mut(&port) {
                glide.expected = movement.to;
            }
        }
        true
    }

    /// One step of every glide at `now`; the commit counts down the life of the recent container.
    pub fn step(
        &mut self,
        placements: &LayoutPlacements,
        reduced_motion: bool,
        now: u64,
    ) -> Vec<ScrollOffsetRequest> {
        self.recent = self.recent.and_then(|(container, left)| {
            left.checked_sub(1).filter(|left| *left > 0).map(|left| (container, left))
        });
        if !self.is_active() {
            return Vec::new();
        }
        let mut requests = self.settle(placements, reduced_motion, now);
        self.glides.retain(|(container, axis), glide| {
            let Some(placement) = placements.of_node(*container) else { return false };
            // Something else moved the container (the author's offset, a jump): the glide yields.
            if axis.offset(&placement) != glide.expected {
                return false;
            }
            let offset = if reduced_motion { glide.to } else { glide_offset(glide, now) };
            if offset != glide.expected {
                glide.expected = offset;
                requests.push(ScrollOffsetRequest {
                    container: *container,
                    generation: placement.generation,
                    axis: *axis,
                    offset,
                });
            }
            offset != glide.to
        });
        requests
    }

    /// Brings the containers the wheel has left alone to rest: at once for a short way or without
    /// animation, else by a glide.
    fn settle(
        &mut self,
        placements: &LayoutPlacements,
        reduced_motion: bool,
        now: u64,
    ) -> Vec<ScrollOffsetRequest> {
        let due: Vec<Port> =
            self.settling.iter().filter(|(_, at)| **at <= now).map(|(port, _)| *port).collect();
        let mut requests = Vec::new();
        for port in due {
            self.settling.remove(&port);
            let Some(placement) = placements.of_node(port.0) else { continue };
            let axis = port.1;
            if !axis.snaps(&placement) {
                continue;
            }
            let from = axis.offset(&placement);
            let rests = self.rests.of(placements, &placement, axis);
            let offset = nearest(&rests, &placement, axis, from, Heading::Any);
            if offset == from {
                continue;
            }
            if self.animates(reduced_motion) && from.abs_diff(offset) >= MIN_GLIDE_ROWS {
                self.start_glide(port, from, offset, now);
            } else {
                let (container, generation) = (placement.id, placement.generation);
                requests.push(ScrollOffsetRequest { container, generation, axis, offset });
            }
        }
        requests
    }
}

/// The containers that snap, with each axis they snap along.
fn snapping(placements: &LayoutPlacements) -> Vec<(ScrollAxis, LayoutPlacement)> {
    placements
        .snapping(None)
        .filter(|(_, style)| style.axes != LayoutScrollAxes::default())
        .filter_map(|(index, _)| placements.at(index))
        .flat_map(|placement| {
            [ScrollAxis::Rows, ScrollAxis::Columns]
                .into_iter()
                .filter(move |axis| axis.snaps(&placement))
                .map(move |axis| (axis, placement))
        })
        .collect()
}

impl Standing {
    /// `container` at `offset`; `before` is the box it stood at, which keeps it where several
    /// boxes rest at the same offset.
    fn new(
        rests: Arc<[Rest]>,
        container: &LayoutPlacement,
        axis: ScrollAxis,
        offset: u32,
        before: Option<u64>,
    ) -> Self {
        let here = || rests.iter().filter(|rest| rest.offset == offset).map(|rest| rest.id);
        let at = here().find(|id| Some(*id) == before).or_else(|| here().next());
        Self { port: axis.port(container), reach: axis.reach(container), rests, at }
    }

    /// Whether `container` still has the size it had, and `rests` where they were.
    fn is_among(&self, rests: &Arc<[Rest]>, container: &LayoutPlacement, axis: ScrollAxis) -> bool {
        let same = |(old, new): (&Rest, &Rest)| (old.id, old.offset) == (new.id, new.offset);
        self.port == axis.port(container)
            && self.reach == axis.reach(container)
            && (Arc::ptr_eq(&self.rests, rests)
                || self.rests.len() == rests.len() && self.rests.iter().zip(&**rests).all(same))
    }
}

#[cfg(test)]
mod tests;
