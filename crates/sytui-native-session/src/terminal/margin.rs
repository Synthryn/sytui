//! The terminal's margin around the grid, painted in the page's own background (OSC 11).

use std::sync::atomic::AtomicBool;

use sytui_terminal::{
    KittyFrameEnvelope, TerminalColorDepth, TerminalIdentity, TerminalInputEvent, set_background,
};

use super::{NativeGraphicsRoute, NativeTerminal, NativeTerminalBackend};
use crate::BindingResult;

/// Where the background the terminal showed before the app comes from, which says how to give it
/// back.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum BackgroundOrigin {
    #[default]
    Unknown,
    /// The terminal was asked for its configured background.
    Asked,
    /// Its settings, which it goes back to when told to (OSC 111). It may choose another colour
    /// later, as at night, so the colour is not written.
    Settings,
    /// A program set it, such as a shell theme (OSC 11): the settings hold another one.
    Program,
}

/// Ask for the configured background, behind which comes a device-attributes request.
const CONFIGURED_BACKGROUND_QUERY: &[u8] = b"\x1b]111\x1b\\\x1b]11;?\x1b\\\x1b[c";

impl NativeTerminal {
    /// Sets the terminal's background to the colour at the page's four corners, so that no frame
    /// of another colour stands around the app, and gives it back when the corners have none.
    /// Restoring and suspending the session reset it.
    pub(crate) fn follow_margin_colour(
        &mut self,
        screen: &sytui_engine::ScreenBuffer,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let own = self.identity.default_background();
        let wanted =
            self.paints_margin().then(|| corner_background(screen)).flatten().and_then(|corners| {
                margin_beside(corners, own, |color| screen.shows_background(color))
            });
        let asks = wanted.is_some()
            && self.background_origin == BackgroundOrigin::Unknown
            // An answer to another question would be taken for this one's.
            && self.unanswered_da1_probes.is_empty()
            && !self.app_asked_background;
        if wanted == self.margin_colour && !asks {
            return Ok(());
        }
        let mut bytes = if asks { CONFIGURED_BACKGROUND_QUERY.to_vec() } else { Vec::new() };
        bytes.extend(wanted.map_or_else(|| self.own_background_bytes(), set_background));
        let envelope = KittyFrameEnvelope::new(bytes);
        self.write_envelope(&envelope, None, envelope.len().max(1), cancel)?;
        self.margin_colour = wanted;
        if asks {
            self.background_origin = BackgroundOrigin::Asked;
            self.track_da1(None);
        }
        Ok(())
    }

    /// The colour to write to show the terminal's own background again; `None` where it is the
    /// configured one.
    fn own_background_to_write(&self) -> Option<[u8; 3]> {
        self.identity
            .default_background()
            .filter(|_| self.background_origin != BackgroundOrigin::Settings)
    }

    fn own_background_bytes(&self) -> Vec<u8> {
        self.own_background_to_write().map_or_else(|| b"\x1b]111\x1b\\".to_vec(), set_background)
    }

    /// Tell the session which background to give back when it ends.
    pub(super) fn follow_own_background(&mut self) {
        let own = self.own_background_to_write();
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.set_outer_background(own),
            NativeTerminalBackend::Injected { session, .. } => session.set_outer_background(own),
        }
        self.note_changes();
    }

    /// Take in the answer to the question for the configured background, which is not the colour the
    /// terminal shows. Returns whether `record` is that answer.
    pub(super) fn take_configured_background(&mut self, record: &TerminalInputEvent) -> bool {
        let mut answers = TerminalIdentity::default();
        answers.observe(record);
        let answer = answers.default_background();
        if self.background_origin != BackgroundOrigin::Asked {
            self.app_asked_background &= answer.is_none();
            return false;
        }
        if answer.is_none() && answers.device_attributes().is_none() {
            return false;
        }
        // Without an answer the colour told at start is still the one to go back to.
        self.background_origin = if answer.is_some() && answer == self.identity.default_background()
        {
            BackgroundOrigin::Settings
        } else {
            BackgroundOrigin::Program
        };
        self.follow_own_background();
        answer.is_some()
    }

    /// The terminal's own background, which no cell of a screen the app owns may be sent in: a
    /// translucent window shows the desktop through such a cell.
    pub(crate) fn own_background_to_avoid(&self) -> Option<[u8; 3]> {
        self.identity.default_background().filter(|_| self.draws_own_screen)
    }

    /// Only a terminal that told its own background is known to take another, and only a screen
    /// the app owns has a margin of its own. A multiplexer would colour its pane, not the margin.
    pub(super) fn paints_margin(&self) -> bool {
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

    /// `query` with the terminal's own background shown around it, so the terminal answers with that
    /// and not with the margin's colour. One that comes from its settings can have changed since.
    pub(super) fn around_own_background(&self, query: Vec<u8>) -> Vec<u8> {
        let Some(margin) = self.margin_colour else { return query };
        let mut bytes = self.own_background_bytes();
        bytes.extend(query);
        bytes.extend(set_background(margin));
        bytes
    }
}

/// The margin's colour beside cells sent for `corners`: the nearest that no cell is sent in,
/// because the cells in the terminal's background colour are the ones a translucent window shows
/// the desktop through. `None` where the page has the terminal's `own` background, which is the
/// right margin already, or where the cells use every colour that looks the same.
fn margin_beside(
    corners: [u8; 3],
    own: Option<[u8; 3]>,
    shown: impl Fn([u8; 3]) -> bool,
) -> Option<[u8; 3]> {
    if own == Some(corners) {
        return None;
    }
    let [red, green, blue] = corners;
    // Cells in the terminal's own background are sent one level off it.
    let sent_for_own = own.map(sytui_engine::one_level_off);
    let beside = |channel: u8| {
        (1..=4)
            .flat_map(move |step| [channel.checked_add(step), channel.checked_sub(step)])
            .flatten()
    };
    beside(blue)
        .map(|blue| [red, green, blue])
        .chain(beside(green).map(|green| [red, green, blue]))
        .find(|&color| own != Some(color) && sent_for_own != Some(color) && !shown(color))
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

    use super::{
        BackgroundOrigin, NativeTerminal, NativeTerminalBackend, margin_beside, shared_by_corners,
    };

    #[test]
    fn the_margin_takes_a_colour_only_when_all_four_corners_share_it() {
        let dark = Some([16, 20, 24]);
        assert_eq!(shared_by_corners(24, 80, |_, _| dark), dark);
        let sidebar = |_, column: usize| if column == 0 { Some([1, 2, 3]) } else { dark };
        assert_eq!(shared_by_corners(24, 80, sidebar), None);
        assert_eq!(shared_by_corners(0, 80, |_, _| dark), None);
    }

    #[test]
    fn no_cell_of_the_page_has_the_background_colour_set_around_it() {
        // Kitty shows the desktop through cells in its background colour when its window is
        // translucent, and the page would be made of such cells.
        let page = |shown: &'static [[u8; 3]]| move |color: [u8; 3]| shown.contains(&color);
        let dark = [16, 20, 24];
        assert_eq!(margin_beside(dark, Some([0, 0, 0]), page(&[])), Some([16, 20, 25]));
        // A box on the page may be one level beside it.
        assert_eq!(margin_beside(dark, Some([0, 0, 0]), page(&[[16, 20, 25]])), Some([16, 20, 23]));
        // White cells of a white terminal are sent as #fffffe.
        assert_eq!(
            margin_beside([255, 255, 253], Some([255; 3]), page(&[[255; 3]])),
            Some([255, 255, 252])
        );
        // The cells of a black page in a black terminal are sent one level off already.
        assert_eq!(margin_beside([0, 0, 0], Some([0, 0, 0]), page(&[])), None);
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
        terminal.replay_modes(false, &cancel).expect("replay");
        assert_eq!(terminal.margin_colour, None);

        terminal.margin_colour = Some([16, 20, 24]);
        let NativeTerminalBackend::Injected { io, .. } = &terminal.backend else {
            panic!("an injected terminal");
        };
        io.queue_write_result(Err(TerminalIoError::Failed));
        terminal.write_control_sequence(b"\x07", &cancel).expect_err("refused write");
        assert_eq!(terminal.margin_colour, None);
    }

    /// A terminal that showed `own` when the app started and has the margin's colour now, after it
    /// answered the question for its configured background with `configured`.
    fn asked_for_configured(own: &str, configured: &str) -> NativeTerminal {
        let mut terminal = NativeTerminal::new_probing_for_test();
        terminal.receive_for_test(format!("\x1b]11;{own}\x1b\\").as_bytes());
        terminal.margin_colour = Some([16, 20, 24]);
        terminal.background_origin = BackgroundOrigin::Asked;
        terminal.receive_for_test(format!("\x1b]11;{configured}\x1b\\").as_bytes());
        terminal
    }

    #[test]
    fn a_background_a_program_had_set_comes_back_and_a_configured_one_is_left_to_the_settings() {
        const SHELL: &str = "rgb:2020/3030/5050";
        for (configured, back) in
            [("rgb:0000/0000/0000", "\x1b]11;#203050\x1b\\"), (SHELL, "\x1b]111\x1b\\")]
        {
            let mut terminal = asked_for_configured(SHELL, configured);
            assert_eq!(terminal.identity.default_background(), Some([0x20, 0x30, 0x50]));
            assert_eq!(
                terminal.around_own_background(b"?".to_vec()),
                format!("{back}?\x1b]11;#101418\x1b\\").into_bytes()
            );
            terminal.take_output(usize::MAX).expect("startup questions");
            terminal
                .write_control_sequence(b"\x1b]11;#101418\x1b\\", &AtomicBool::new(false))
                .expect("margin");
            terminal.suspend(&AtomicBool::new(false)).expect("suspend");
            let output = terminal.take_output(usize::MAX).expect("output");
            let output = String::from_utf8_lossy(&output);
            let (_, restored) = output.split_once("#101418\x1b\\").expect("margin");
            assert!(restored.contains(back), "{restored:?}");
            assert_eq!(restored.matches("\x1b]11").count(), 1, "{restored:?}");
        }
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
