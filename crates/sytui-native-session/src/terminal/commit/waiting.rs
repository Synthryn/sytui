//! Pictures that go ahead of the frame they belong to, while the one before it stays on the screen.

use std::sync::atomic::AtomicBool;

use sytui_terminal::{KittyFrameBridge, KittyFrameEnvelope, KittyImagesAhead, WriteReceipt};

use super::{CommittedFrameError, NativeTerminal};
use crate::BindingError;

/// What became of the pictures a composed frame is not shown without.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum PicturesAhead {
    /// The frame does not wait for them: it has cells for what is missing.
    NotAwaited,
    /// The frame can be written.
    Ready,
    /// Some were written, and the frame needs more.
    Sent,
    /// They do not fit beside those on the screen, so the frame has to be composed with cells.
    NoRoom,
}

impl NativeTerminal {
    /// The frame composed next clears the screen, or does not.
    pub(crate) fn note_frame_clears(&self, clears: bool) {
        self.frame_clears.set(clears);
    }

    /// Whether the frames composed from now on wait for their pictures where they may.
    pub(crate) fn let_frames_wait(&self, wait: bool) {
        self.frames_wait.set(wait);
    }

    /// Whether photographs the last frame was shown without are still to come.
    pub(crate) const fn owes_photographs(&self) -> bool {
        self.graphics.owed_images() > 0
    }

    /// What is still to come for the frame last written, of which `deferred` surfaces were
    /// composed from cells. It falls with every follow-up.
    pub(crate) fn owed_uploads(&self, deferred: usize) -> usize {
        deferred.max(self.graphics.owed_images())
    }

    /// Whether the screen may keep its frame until the next one has its pictures.
    // shortcut: a footer moves between frames and its cells with it, so it does not wait.
    pub(super) fn may_keep_earlier_frame(&self) -> bool {
        self.frames_wait.get()
            && !self.behind_tmux
            && self.split_footer.is_none()
            && !self.frame_clears.get()
    }

    /// Write some of the pictures the frame of `graphics` is not shown without, and nothing else.
    pub(crate) fn send_pictures_ahead(
        &mut self,
        graphics: &sytui_engine::GraphicsFramePlan,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> Result<PicturesAhead, CommittedFrameError> {
        let plan = self.committed_graphics_plan(graphics).filter(|plan| plan.may_wait);
        let Some((plan, evidence)) = plan.zip(self.trusted_graphics_evidence()) else {
            return Ok(PicturesAhead::NotAwaited);
        };
        let proof = evidence.graphics.clone();
        let maximum_output = self.begin_graphics_frame(maximum_writes, cancel, false)?;
        let ahead = self.graphics.prepare_images_ahead(&plan, &proof, maximum_output);
        let (next, mut envelope) = match ahead {
            Ok(KittyImagesAhead::Part(next, envelope)) => (*next, envelope),
            Ok(KittyImagesAhead::NotAwaited) => return Ok(PicturesAhead::NotAwaited),
            Ok(KittyImagesAhead::Ready) => return Ok(PicturesAhead::Ready),
            Ok(KittyImagesAhead::NoRoom) => return Ok(PicturesAhead::NoRoom),
            Err(error) => {
                return Err(CommittedFrameError::Preparation(BindingError::invalid_input(
                    format!("native graphics could not be sent ahead: {error}"),
                )));
            }
        };
        self.reserve_graphics_upload().map_err(CommittedFrameError::Preparation)?;
        let written =
            self.write_graphics_state(next, &mut envelope, maximum_output, maximum_writes, cancel);
        self.release_graphics_upload();
        written.map(|_| PicturesAhead::Sent)
    }

    /// Write `envelope`, after which the terminal holds the pictures of `next`.
    pub(super) fn write_graphics_state(
        &mut self,
        next: KittyFrameBridge,
        envelope: &mut KittyFrameEnvelope,
        maximum_output: usize,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        let failure_cleanup = self
            .prepare_graphics_failure_cleanup(&next, maximum_output)
            .map_err(CommittedFrameError::Preparation)?;
        let receipt = match self.write_frame_after_cleanup(envelope, maximum_writes, cancel) {
            Ok(receipt) => receipt,
            Err(error) => {
                // A one-chunk transfer can fail without setting the session
                // fence even though the terminal may retain its image id.
                // Retain a bounded delete candidate for every failed frame;
                // the next write clears it only after cleanup succeeds.
                if let Some(cleanup) = failure_cleanup {
                    self.retain_failed_frame_cleanup(cleanup);
                }
                return Err(CommittedFrameError::Output(error));
            }
        };
        let source = std::mem::replace(&mut self.graphics, next);
        self.retain_runtime_kitty_frame(envelope, source, self.graphics.clone())
            .map_err(|error| CommittedFrameError::Written(receipt, error))?;
        Ok(receipt)
    }
}
