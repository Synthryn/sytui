//! Pictures that tmux threw away on their way to a terminal that was behind.
//!
//! tmux keeps the cells of a pane and draws them again after a loss, but it forgets the picture
//! commands it forwards. No answer to them reaches the session either, so it reads how much tmux
//! has thrown away, and sends its pictures again once that number stands still.

use sytui_terminal::{KittyFrameEnvelope, TmuxClientDiscards};

use super::NativeTerminal;
use crate::BindingResult;

/// tmux counts what it throws away in rounds of 100 ms.
const FIRST_LOOK_MS: u64 = 250;
const NEXT_LOOK_MS: u64 = 1_000;
/// A look this long after the last picture is the last one.
const SETTLED_MS: u64 = 1_500;
/// How long the number has to stand still, for each time the pictures were lost again.
const RESEND_PAUSES_MS: [u64; 4] = [250, 2_000, 10_000, 30_000];

#[derive(Debug, Default)]
pub(super) struct TmuxLosses {
    /// What each terminal had lost at the last look; `None` while tmux does not count.
    seen: Option<Vec<TmuxClientDiscards>>,
    pictures_at_ms: u64,
    look_at_ms: Option<u64>,
    lost: bool,
    resends: usize,
}

impl NativeTerminal {
    /// Compares later losses with `discards`.
    pub(super) fn watch_tmux_losses(&mut self, discards: Option<Vec<TmuxClientDiscards>>) {
        self.tmux_losses.seen = discards;
    }

    /// A frame went out: look soon whether tmux passed its pictures on.
    pub(super) fn note_pictures_through_tmux(&mut self, envelope: &KittyFrameEnvelope) {
        if self.tmux_losses.seen.is_none() || !envelope.has_graphics() {
            return;
        }
        let now = self.runtime_now_ms();
        self.tmux_losses.pictures_at_ms = now;
        self.tmux_losses.look_at_ms.get_or_insert(now.saturating_add(FIRST_LOOK_MS));
    }

    pub(super) const fn tmux_losses_due_ms(&self) -> Option<u64> {
        self.tmux_losses.look_at_ms
    }

    pub(super) fn check_due_tmux_losses(&mut self) -> BindingResult<()> {
        let now = self.runtime_now_ms();
        if self.tmux_losses.look_at_ms.take_if(|due| now >= *due).is_none() {
            return Ok(());
        }
        self.follow_tmux_losses(crate::config::tmux_discards())
    }

    /// Without an answer the next picture brings the next look.
    pub(super) fn follow_tmux_losses(
        &mut self,
        discards: Option<Vec<TmuxClientDiscards>>,
    ) -> BindingResult<()> {
        let now = self.runtime_now_ms();
        let losses = &mut self.tmux_losses;
        let Some((discards, seen)) = discards.zip(losses.seen.as_mut()) else {
            return Ok(());
        };
        let rose = discards.iter().any(|client| {
            seen.iter().any(|seen| seen.client == client.client && seen.bytes < client.bytes)
        });
        *seen = discards;
        if rose {
            losses.lost = true;
            let last = RESEND_PAUSES_MS.len() - 1;
            let pause = RESEND_PAUSES_MS[losses.resends.min(last)];
            losses.look_at_ms = Some(now.saturating_add(pause));
            return Ok(());
        }
        if core::mem::take(&mut losses.lost) {
            losses.resends += 1;
            tracing::info!(
                event = "sytui.terminal.graphics-lost-in-tmux",
                resends = losses.resends
            );
            return self.forget_tmux_images();
        }
        losses.resends = 0;
        if now.saturating_sub(losses.pictures_at_ms) < SETTLED_MS {
            losses.look_at_ms = Some(now.saturating_add(NEXT_LOOK_MS));
        }
        Ok(())
    }
}
