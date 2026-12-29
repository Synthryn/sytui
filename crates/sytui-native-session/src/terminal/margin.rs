//! The terminal's margin around the grid, painted in the page's own background (OSC 11).

use std::sync::atomic::AtomicBool;

use sytui_terminal::{KittyFrameEnvelope, TerminalColorDepth};

use super::{NativeGraphicsRoute, NativeTerminal};
use crate::BindingResult;

impl NativeTerminal {
    /// Sets the terminal's background to the colour at the page's four corners, so that no frame
    /// of another colour stands around the app, and gives it back when the corners have none.
    /// Restoring and suspending the session reset it.
    pub(crate) fn follow_margin_colour(
        &mut self,
        screen: &sytui_engine::ScreenBuffer,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let wanted = self.paints_margin().then(|| corner_background(screen)).flatten();
        if wanted == self.margin_colour {
            return Ok(());
        }
        let bytes = wanted.map_or_else(|| b"\x1b]111\x1b\\".to_vec(), set_background);
        let envelope = KittyFrameEnvelope::new(bytes);
        self.write_envelope(&envelope, None, envelope.len().max(1), cancel)?;
        self.margin_colour = wanted;
        Ok(())
    }

    /// Only a terminal that told its own background is known to take another, and only a screen
    /// the app owns has a margin of its own. A multiplexer would colour its pane, not the margin.
    fn paints_margin(&self) -> bool {
        self.draws_own_screen
            && !self.behind_tmux
            && !self.inside_pane
            && !self.released
            && matches!(
                self.graphics_route,
                NativeGraphicsRoute::Direct
                    | NativeGraphicsRoute::Ssh
                    | NativeGraphicsRoute::CellOverride
                    | NativeGraphicsRoute::TerminalLimit
            )
            && self.identity.default_background().is_some()
            && self.capabilities().color_depth == TerminalColorDepth::TrueColor
    }

    /// `query` with the margin's colour taken back around it, so the terminal answers with its
    /// own background and not with the one set here.
    pub(super) fn around_own_background(&self, query: Vec<u8>) -> Vec<u8> {
        let Some(margin) = self.margin_colour else { return query };
        let mut bytes = b"\x1b]111\x1b\\".to_vec();
        bytes.extend(query);
        bytes.extend(set_background(margin));
        bytes
    }
}

fn set_background([red, green, blue]: [u8; 3]) -> Vec<u8> {
    format!("\x1b]11;#{red:02x}{green:02x}{blue:02x}\x1b\\").into_bytes()
}

/// The background all four corner cells are drawn in, when it is one 24-bit colour.
fn corner_background(screen: &sytui_engine::ScreenBuffer) -> Option<[u8; 3]> {
    let styles = sytui_engine::AnsiStyleTable::new();
    shared_by_corners(screen.rows(), screen.columns(), |row, column| {
        let style = styles.get(screen.cell(row, column)?.style());
        match style.background {
            sytui_engine::AnsiColor::TrueColor { red, green, blue } if !style.reverse => {
                Some([red, green, blue])
            }
            _ => None,
        }
    })
}

/// The colour `background` gives for all four corners of a grid of this size.
fn shared_by_corners(
    rows: usize,
    columns: usize,
    background: impl Fn(usize, usize) -> Option<[u8; 3]>,
) -> Option<[u8; 3]> {
    let (bottom, right) = (rows.checked_sub(1)?, columns.checked_sub(1)?);
    let first = background(0, 0)?;
    [(0, right), (bottom, 0), (bottom, right)]
        .into_iter()
        .all(|(row, column)| background(row, column) == Some(first))
        .then_some(first)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use sytui_terminal::TerminalIoError;

    use super::super::NativeTerminalBackend;
    use super::{NativeTerminal, shared_by_corners};

    #[test]
    fn the_margin_takes_a_colour_only_when_all_four_corners_share_it() {
        let dark = Some([16, 20, 24]);
        assert_eq!(shared_by_corners(24, 80, |_, _| dark), dark);
        let sidebar = |_, column: usize| if column == 0 { Some([1, 2, 3]) } else { dark };
        assert_eq!(shared_by_corners(24, 80, sidebar), None);
        assert_eq!(shared_by_corners(0, 80, |_, _| dark), None);
    }

    #[test]
    fn the_apps_own_colour_question_reaches_the_terminals_background() {
        let mut terminal = NativeTerminal::new_probing_for_test();
        terminal.take_output(1 << 20).expect("startup questions");
        terminal.margin_colour = Some([16, 20, 24]);
        let cancel = AtomicBool::new(false);
        terminal.write_control_sequence(b"\x1b]11;?\x1b\\", &cancel).expect("question");
        assert_eq!(
            terminal.take_output(1 << 20).expect("output"),
            b"\x1b]111\x1b\\\x1b]11;?\x1b\\\x1b]11;#101418\x1b\\"
        );
    }

    #[test]
    fn a_failed_write_and_a_mode_replay_forget_the_margin_colour() {
        let cancel = AtomicBool::new(false);
        let mut terminal = NativeTerminal::new_probing_for_test();
        terminal.margin_colour = Some([16, 20, 24]);
        terminal.replay_modes(&cancel).expect("replay");
        assert_eq!(terminal.margin_colour, None);

        terminal.margin_colour = Some([16, 20, 24]);
        let NativeTerminalBackend::Injected { io, .. } = &terminal.backend else {
            panic!("an injected terminal");
        };
        io.queue_write_result(Err(TerminalIoError::Failed));
        terminal.write_control_sequence(b"\x07", &cancel).expect_err("refused write");
        assert_eq!(terminal.margin_colour, None);
    }

    #[test]
    fn asking_the_colours_again_takes_the_margin_colour_back_around_the_question() {
        let mut terminal = NativeTerminal::new_probing_for_test();
        assert_eq!(terminal.around_own_background(b"?".to_vec()), b"?");
        terminal.margin_colour = Some([16, 20, 24]);
        assert_eq!(
            terminal.around_own_background(b"?".to_vec()),
            b"\x1b]111\x1b\\?\x1b]11;#101418\x1b\\"
        );
    }
}
