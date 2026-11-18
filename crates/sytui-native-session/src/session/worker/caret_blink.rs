//! Blink of the text caret, scheduled by the worker.
//!
//! The caret is the terminal's own cursor, parked by every frame that writes. A
//! terminal only blinks it when the user configured that, so the worker owns the
//! blink: it hides and shows the cursor at half-second edges and sleeps in
//! between. The deadline joins the worker's existing timed wait, so an idle
//! screen wakes twice a second while a caret is focused and not at all when
//! there is none. A frame that writes restarts the blink in its solid phase, so
//! the caret stays visible while typing.

use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

use super::runtime::WorkerRuntime;

/// One phase of the blink: a web text field uses about half a second.
pub(crate) const CARET_BLINK_PHASE: Duration = Duration::from_millis(500);

/// What a frame writes to show the cursor at the caret.
const PARK: &[u8] = b"\x1b[?25h";

/// Where the caret is, whether it is drawn now, and when the phase flips.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) struct CaretBlink {
    row: usize,
    column: usize,
    visible: bool,
    edge: Instant,
}

impl CaretBlink {
    /// The blink after a frame: `caret` is where the frame places the cursor, `wrote` whether it
    /// wrote any bytes and `parked` whether those bytes showed the cursor (a route without cursor
    /// addressing never does, and then there is nothing to blink). A frame that wrote leaves the
    /// caret solid and restarts the phase; a frame that wrote nothing leaves a running blink alone.
    pub(crate) fn after_frame(
        previous: Option<Self>,
        caret: Option<(usize, usize)>,
        wrote: bool,
        parked: bool,
        now: Instant,
    ) -> Option<Self> {
        let (row, column) = caret?;
        if wrote {
            return parked.then_some(Self {
                row,
                column,
                visible: true,
                edge: now + CARET_BLINK_PHASE,
            });
        }
        previous.filter(|running| (running.row, running.column) == (row, column))
    }

    /// Time until the phase flips.
    pub(crate) fn wait(&self, now: Instant) -> Duration {
        self.edge.saturating_duration_since(now)
    }

    /// Flip the phase when its edge has come and return the bytes that draw it.
    pub(crate) fn flip(&mut self, now: Instant) -> Option<Vec<u8>> {
        if now < self.edge {
            return None;
        }
        self.visible = !self.visible;
        // Late wake-ups never queue catch-up flips: the next edge counts from now.
        self.edge = now + CARET_BLINK_PHASE;
        let bytes = if self.visible {
            format!(
                "\x1b[{};{}H\x1b[?25h",
                self.row.saturating_add(1),
                self.column.saturating_add(1)
            )
        } else {
            String::from("\x1b[?25l")
        };
        Some(bytes.into_bytes())
    }
}

/// Remember the caret a written frame parked so the worker can blink it.
#[expect(
    clippy::disallowed_methods,
    reason = "The caret blink needs a real monotonic deadline for the worker wait."
)]
pub(crate) fn arm_after_frame(
    runtime: &mut WorkerRuntime,
    caret: Option<(usize, usize)>,
    ansi: &[u8],
) {
    // A headless session hands its output to the host, which owns the cursor.
    let caret = caret.filter(|_| !runtime.terminal.is_headless());
    let parked = ansi.windows(PARK.len()).any(|window| window == PARK);
    runtime.caret_blink = CaretBlink::after_frame(
        runtime.caret_blink.take(),
        caret,
        !ansi.is_empty(),
        parked,
        Instant::now(),
    );
}

/// Time until the next blink edge, if a caret is blinking.
#[expect(
    clippy::disallowed_methods,
    reason = "The caret blink needs a real monotonic deadline for the worker wait."
)]
pub(crate) fn wait(runtime: &WorkerRuntime) -> Option<Duration> {
    runtime.caret_blink.as_ref().map(|blink| blink.wait(Instant::now()))
}

/// Draw the next phase. A terminal that refuses the write stops the blink; the session's own
/// output fence reports a failed write on the next frame.
#[expect(
    clippy::disallowed_methods,
    reason = "The caret blink needs a real monotonic deadline for the worker wait."
)]
pub(crate) fn flip(runtime: &mut WorkerRuntime, cancel: &AtomicBool) {
    let Some(bytes) = runtime.caret_blink.as_mut().and_then(|blink| blink.flip(Instant::now()))
    else {
        return;
    };
    if runtime.terminal.write_control_sequence(&bytes, cancel).is_err() {
        runtime.caret_blink = None;
    }
}

#[cfg(test)]
#[expect(
    clippy::disallowed_methods,
    reason = "The tests anchor their synthetic timeline to one real monotonic instant."
)]
mod tests {
    use super::*;

    fn at(base: Instant, millis: u64) -> Instant {
        base + Duration::from_millis(millis)
    }

    #[test]
    fn no_caret_means_no_wake() {
        let now = Instant::now();
        assert_eq!(CaretBlink::after_frame(None, None, true, true, now), None);
        let blink = CaretBlink::after_frame(None, Some((1, 2)), true, true, now);
        assert_eq!(
            CaretBlink::after_frame(blink, None, true, true, now),
            None,
            "a blur ends the blink"
        );
    }

    #[test]
    fn a_focused_caret_wakes_only_at_blink_edges() {
        // Ten idle seconds: one wake per phase edge, none in between, alternating hide/show.
        let base = Instant::now();
        let mut blink = CaretBlink::after_frame(None, Some((2, 5)), true, true, base).unwrap();
        let mut now = base;
        let mut wakes = Vec::new();
        while now < at(base, 10_000) {
            let wait = blink.wait(now);
            assert!(wait <= CARET_BLINK_PHASE);
            now += wait;
            wakes.push(blink.flip(now).expect("the edge has come"));
        }
        assert_eq!(wakes.len(), 20, "two wakes a second, so idle CPU stays negligible");
        assert_eq!(wakes[0], b"\x1b[?25l");
        assert_eq!(wakes[1], b"\x1b[3;6H\x1b[?25h");
        assert!(wakes.chunks(2).all(|pair| pair[0] == b"\x1b[?25l"));
    }

    #[test]
    fn flipping_before_the_edge_writes_nothing() {
        let base = Instant::now();
        let mut blink = CaretBlink::after_frame(None, Some((0, 0)), true, true, base).unwrap();
        assert_eq!(blink.flip(at(base, 499)), None);
        assert!(blink.flip(at(base, 500)).is_some());
    }

    #[test]
    fn a_written_frame_restarts_the_blink_solid() {
        let base = Instant::now();
        let mut blink = CaretBlink::after_frame(None, Some((0, 0)), true, true, base).unwrap();
        assert!(blink.flip(at(base, 500)).is_some(), "hidden phase");
        let typed =
            CaretBlink::after_frame(Some(blink), Some((0, 1)), true, true, at(base, 600)).unwrap();
        assert_eq!(typed.wait(at(base, 600)), CARET_BLINK_PHASE, "full solid phase after a key");
        let mut typed = typed;
        assert_eq!(
            typed.flip(at(base, 1100)).as_deref(),
            Some(&b"\x1b[?25l"[..]),
            "visible until the restarted phase ends"
        );
    }

    #[test]
    fn a_route_that_never_showed_the_cursor_does_not_blink() {
        let base = Instant::now();
        assert_eq!(CaretBlink::after_frame(None, Some((0, 0)), true, false, base), None);
        assert_eq!(CaretBlink::after_frame(None, Some((0, 0)), false, false, base), None);
    }

    #[test]
    fn a_frame_that_wrote_nothing_keeps_the_running_blink() {
        let base = Instant::now();
        let running = CaretBlink::after_frame(None, Some((4, 4)), true, true, base).unwrap();
        let later =
            CaretBlink::after_frame(Some(running), Some((4, 4)), false, false, at(base, 300));
        assert_eq!(later, Some(running));
    }
}
