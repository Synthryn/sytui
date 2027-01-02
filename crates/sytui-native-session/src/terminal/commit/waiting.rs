//! A frame that waits for its pictures while the one before it stays on the screen.

use std::borrow::Cow;
use std::sync::{Arc, atomic::AtomicBool};

use sytui_terminal::{KittyFramePlan, WriteReceipt};

use super::{CommittedFrameError, FrameLimits, NativeTerminal};

/// A frame some of whose pictures were sent, while the one before it stays on the screen.
pub(in crate::terminal) struct WaitingFrame {
    plan: Arc<KittyFramePlan>,
    /// The cells to write once its pictures are there.
    cells: Vec<u8>,
    maximum_encoded_bytes: usize,
}

impl WaitingFrame {
    pub(super) fn new(
        plan: &Arc<KittyFramePlan>,
        cells: &[u8],
        maximum_encoded_bytes: usize,
    ) -> Self {
        Self { plan: Arc::clone(plan), cells: cells.to_vec(), maximum_encoded_bytes }
    }
}

impl NativeTerminal {
    /// A frame is composed next. Tells whether it clears the screen.
    pub(crate) fn begin_frame(&self, clears: bool) {
        self.frame_clears.set(clears);
        self.pace.begin(self.runtime_now_ms());
    }

    /// What is still to come for the frame last written, of which `deferred` surfaces were
    /// composed from cells. It falls with every follow-up.
    pub(crate) fn owed_uploads(&self, deferred: usize) -> usize {
        deferred.max(self.graphics.owed_images())
    }

    /// Whether the screen may keep its frame until the next one has its pictures.
    // shortcut: a footer moves between frames and its cells with it, so it does not wait.
    pub(super) fn may_keep_earlier_frame(&self) -> bool {
        !self.behind_tmux && self.split_footer.is_none() && !self.frame_clears.get()
    }

    /// The cells to write with `cells`: those of frames still waiting for their pictures go
    /// first, unless the screen is cleared.
    pub(super) fn with_waiting_cells<'a>(&self, cells: &'a [u8]) -> Cow<'a, [u8]> {
        match &self.waiting_frame {
            Some(waiting) if !cells.windows(4).any(|control| control == b"\x1b[2J") => {
                Cow::Owned([&waiting.cells, cells].concat())
            }
            _ => Cow::Borrowed(cells),
        }
    }

    /// Whether the last frame is still to be shown.
    pub(crate) const fn has_waiting_frame(&self) -> bool {
        self.waiting_frame.is_some()
    }

    /// Send more pictures of the frame that waits for them, and show it with the last. `None`
    /// where it has to be composed again.
    pub(crate) fn continue_waiting_frame(
        &mut self,
        maximum_writes: usize,
        cancel: &AtomicBool,
        cursor_requires_physical_proof: bool,
    ) -> Option<Result<WriteReceipt, CommittedFrameError>> {
        let evidence = self.trusted_graphics_evidence()?;
        let waiting = self.waiting_frame.as_ref().filter(|waiting| {
            waiting.plan.geometry.resize_generation == evidence.resize_generation
                && self.graphics.continues_with(&waiting.plan)
        })?;
        let (cells, plan) = (waiting.cells.clone(), Arc::clone(&waiting.plan));
        let encoded_bytes = waiting.maximum_encoded_bytes;
        self.pace.begin(self.runtime_now_ms());
        let limits =
            self.begin_graphics_frame(maximum_writes, cancel, cursor_requires_physical_proof).map(
                |output_bytes| FrameLimits { output_bytes, writes: maximum_writes, encoded_bytes },
            );
        Some(
            limits.and_then(|limits| self.write_planned_frame(&cells, &plan, None, limits, cancel)),
        )
    }
}
