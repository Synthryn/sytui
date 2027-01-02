//! Rows that go from the footer to the lines above it, in one write.
//!
//! The frame without them in the footer is made before the app prints them: what it prints is painted
//! from that frame. So the frame is not drawn by itself. The footer stays as it was until the
//! lines come, and then its new height, the lines and the frame go out together.

use super::asked::ANSWER_WAIT_MS;
use super::bytes;
use super::draw::Looks;
use super::overlay::HELD_BYTES;
use super::{KittyScrollGuard, NativeTerminal, SplitFooter, cut};
use crate::terminal::KittyGraphicsCleanup;

/// How long the lines may take. An app that is that late is busy, and its next frame shows more than the old one.
const LINES_WAIT_MS: u64 = 100;

/// A change around the footer that a frame is drawn with.
#[derive(Clone, Copy, Debug)]
pub(crate) struct FooterChange<'a> {
    /// The rows the footer gets.
    pub(crate) rows: Option<u16>,
    /// What is printed above it.
    pub(crate) lines: &'a [String],
}

/// The cells of a frame, and what goes out ahead of them.
#[derive(Clone, Copy, Debug)]
pub(in crate::terminal) struct FrameCells<'a> {
    pub(in crate::terminal) bytes: &'a [u8],
    pub(in crate::terminal) change: Option<&'a FooterChange<'a>>,
}

/// Frames that are not drawn before lines are printed.
#[derive(Clone, Copy, Debug)]
pub(super) struct Held {
    /// The last one that took rows out of the footer to be printed.
    transaction: u64,
    due_ms: u64,
    /// The height the footer was to get meanwhile.
    rows: Option<u16>,
    /// Painting its lines has given it more time already.
    extended: bool,
    /// Lines of an earlier frame came while it waited.
    passed: bool,
}

impl SplitFooter {
    /// Draw the frames that were held back with the next one.
    pub(super) fn stop_holding(&mut self) {
        self.repaint |= self.together.held.take().is_some();
    }

    /// The same, and hold none back until the lines have caught up.
    fn give_up_on_lines(&mut self) {
        self.together.behind = self.together.held.map(|held| held.transaction);
        self.stop_holding();
    }

    /// The change, and the complete `frame` below it. The footer stands on a screen of `size`.
    fn change_with_frame(
        &mut self,
        size: (u16, u16),
        change: &FooterChange<'_>,
        frame: &[u8],
        most: usize,
    ) -> Vec<u8> {
        let now = self.check.now_ms();
        let shrinks = change.rows.is_some_and(|rows| rows < self.settings.rows);
        let mut out = change.rows.map_or_else(Vec::new, |rows| self.set_rows(size, rows));
        // Under a menu in Ghostty lines wait to be printed together. Those the footer has shown until now would
        // be gone for that long.
        let waits = !shrinks && self.holds_back(change.lines, most, now);
        if !waits && !change.lines.is_empty() {
            if self.together.looks == Looks::Pictures {
                self.together.show(None);
            }
            self.together.printed_ms = Some(now);
            // The pictures are placed again with the frame.
            out.extend(self.write_above(size, change.lines, &KittyScrollGuard::default()));
        }
        self.together.waiting = None;
        self.together.held = None;
        out.extend(self.frame(size, frame));
        // The frame has left the cursor where it rests.
        self.take_parked();
        bytes::one_block(&out)
    }
}

impl NativeTerminal {
    /// Whether the frame of `transaction` is not drawn: it takes rows out of the footer that are printed
    /// after it (`hands_over`), or one before it did and they have not been yet.
    pub(crate) fn holds_frame(&mut self, transaction: u64, hands_over: bool) -> bool {
        let now = self.runtime_now_ms();
        let late = self.held_frame_is_due();
        let Some(footer) = &mut self.split_footer else { return false };
        if late {
            footer.give_up_on_lines();
        }
        if let Some(last) = &mut footer.together.behind {
            if hands_over {
                *last = transaction;
            }
        } else if hands_over && footer.placed.is_some() && !footer.check.is_ended() {
            let due_ms = now.saturating_add(LINES_WAIT_MS);
            let held = footer.together.held.get_or_insert(Held {
                transaction,
                due_ms,
                rows: None,
                extended: false,
                passed: false,
            });
            held.transaction = transaction;
        }
        footer.together.held.is_some()
    }

    /// Whether a frame waits for the lines printed with it.
    pub(crate) fn is_holding_frame(&self) -> bool {
        self.held_frame_due_ms().is_some()
    }

    pub(in crate::terminal) fn held_frame_due_ms(&self) -> Option<u64> {
        let held = self.split_footer.as_ref()?.together.held?;
        // While the terminal owes an answer nothing can be drawn.
        let asked = self.footer_asked_ms().map_or(0, |asked| asked.saturating_add(ANSWER_WAIT_MS));
        Some(held.due_ms.max(asked))
    }

    /// The lines for it are being painted, which can take long: they come after that. Only once, so that an
    /// app that prints without a pause is drawn too.
    pub(crate) fn wait_on_for_lines(&mut self) {
        let due_ms = self.runtime_now_ms().saturating_add(LINES_WAIT_MS);
        if let Some(held) =
            self.split_footer.as_mut().and_then(|footer| footer.together.held.as_mut())
            && !held.extended
        {
            held.extended = true;
            held.due_ms = held.due_ms.max(due_ms);
        }
    }

    /// Whether a frame has waited long enough for its lines.
    pub(crate) fn held_frame_is_due(&self) -> bool {
        self.held_frame_due_ms().is_some_and(|due| self.runtime_now_ms() >= due)
    }

    /// Give up on the lines: returns the height the footer was to get meanwhile.
    pub(crate) fn give_up_on_lines(&mut self) -> Option<u16> {
        let footer = self.split_footer.as_mut()?;
        let rows = footer.together.held.and_then(|held| held.rows);
        footer.give_up_on_lines();
        rows
    }

    /// The lines are printed, and the frame is drawn next.
    pub(crate) fn stop_holding_frames(&mut self) {
        if let Some(footer) = &mut self.split_footer {
            footer.stop_holding();
        }
    }

    /// Whether a frame waits that lines printed for those up to `transaction` are not all there is for. Where
    /// frames are always ahead of their lines it waits for no more than one such print: what is typed
    /// would not be seen.
    pub(crate) fn holds_frame_after(&mut self, transaction: Option<u64>) -> bool {
        let Some(footer) = &mut self.split_footer else { return false };
        let together = &mut footer.together;
        together.behind = together.behind.filter(|last| transaction.is_none_or(|it| it < *last));
        let Some(held) = &mut together.held else { return false };
        match transaction {
            None => true,
            Some(through) if through >= held.transaction => false,
            Some(_) if held.passed => {
                together.behind = Some(held.transaction);
                false
            }
            Some(_) => {
                held.passed = true;
                true
            }
        }
    }

    /// The footer is to get `rows` rows once the frame that waits is drawn.
    pub(crate) fn note_held_rows(&mut self, rows: Option<u16>) {
        if let Some(held) =
            self.split_footer.as_mut().and_then(|footer| footer.together.held.as_mut())
        {
            held.rows = rows.or(held.rows);
        }
    }

    /// Whether the footer is on the screen with another height than `rows` gives it.
    pub(crate) fn changes_footer_height(&self, rows: u16) -> bool {
        self.split_footer
            .as_ref()
            .is_some_and(|footer| footer.placed.is_some() && footer.settings.rows != rows)
    }

    /// Whether a frame laid out for `columns` can be drawn in the same write as `change`: the footer stands
    /// where it was put last, on a screen of that width.
    pub(crate) fn draws_with(&self, change: &FooterChange<'_>, columns: u16) -> bool {
        let size = self.terminal_dimensions();
        let bytes: usize = change.lines.iter().map(String::len).sum();
        self.live_dimensions() == size
            && columns == size.0
            && self.maximum_output().is_ok_and(|most| bytes <= HELD_BYTES.min(most / 2))
            && self.split_footer.as_ref().is_some_and(|footer| {
                footer.stands(size) && footer.rest.is_none() && !footer.check.waits()
            })
    }

    /// Have the next frame take every picture off the screen and place its own. They would move with the
    /// lines printed ahead of it.
    pub(crate) fn place_pictures_again(&mut self) {
        match self.images_to_take_along() {
            Ok(Some((bare, envelope))) => {
                self.pictures_pending = false;
                self.graphics_cleanup = Some(KittyGraphicsCleanup {
                    source_route_generation: self.probe_generation().route().to_owned(),
                    candidate: bare.clone(),
                    envelope,
                });
                self.graphics = bare;
            }
            Ok(None) => {}
            Err(error) => {
                tracing::debug!(event = "sytui.terminal.images-kept", reason = error.message());
            }
        }
    }

    /// The bytes of `change` and of the complete `frame` below it, for a footer that [`Self::draws_with`] it.
    pub(super) fn changed_footer_frame(
        &mut self,
        change: &FooterChange<'_>,
        frame: &[u8],
    ) -> Option<Vec<u8>> {
        let size = self.terminal_dimensions();
        let (told, now) = (self.told_dimensions(), self.runtime_now_ms());
        let looks = self.footer_looks();
        let most = self.maximum_output().map_or(0, |bytes| HELD_BYTES.min(bytes / 2));
        let footer = self.footer_mut()?;
        footer.together.looks = looks;
        footer.check.pass_time(now);
        footer.doubt_rows(size, false);
        footer.check.note_size(size, size);
        footer.check.pay_frame();
        footer.note_frame_with_change(change);
        let asked = footer.asks();
        let start = footer.back_to_caret();
        let bytes = footer.change_with_frame(size, change, frame, most);
        let asks = asked || footer.asks();
        let mut bytes = footer.checked(cut::joined(start, bytes), asks, told, now);
        footer.probe(&mut bytes, size.1, told, now);
        Some(footer.at_once(bytes))
    }
}
