//! Who the terminal is and which colours it draws with: the questions and what their answers change.

use sytui_terminal::{DEFAULT_COLORS_QUERY, GraphicsQuestions, IdentityQuestions};

use super::{
    Arc, BindingError, BindingResult, DEVICE_ATTRIBUTES_QUERY, KittyFrameEnvelope,
    NativeGraphicsRoute, NativeTerminal, NativeTerminalBackend, TerminalInputEvent,
};
use crate::terminal::split_footer::SplitFooter;

/// How long tmux may take to learn the colours of the terminal around it.
const TMUX_COLORS_WAIT_MS: u64 = 2_000;

impl NativeTerminal {
    /// Whether the terminal answers each question it is asked, so that a probe needs no DA1
    /// request behind it to learn that no answer comes. Kitty does; every probe keeps its own
    /// deadline for an answer that gets lost.
    pub(super) fn answers_every_question(&self) -> bool {
        self.identity.version().is_some_and(|version| version.starts_with("kitty("))
    }

    /// Ask who the terminal is before any graphics question: answers come back in order, so
    /// they are in before a proof has to choose.
    pub(in crate::terminal) fn ask_terminal_identity(&mut self) -> BindingResult<()> {
        if self.identity_asked {
            return Ok(());
        }
        self.identity_asked = true;
        let mut query = self.identity.query(IdentityQuestions {
            graphics: if self.prints_apc || !self.graphics_route.allows_graphics_probe() {
                GraphicsQuestions::Never
            } else if self.named && !self.behind_tmux {
                GraphicsQuestions::AtOnce
            } else {
                GraphicsQuestions::FeaturesLater
            },
            settings: !self.prints_apc && !self.dcs_passes_through,
            // `TMUX` alone is inherited by a terminal opened from a tmux shell, which names itself.
            tmux: self.behind_tmux && !self.named,
            // The first page paints over the scaled space only on a screen of its own.
            text_sizing: self.draws_own_screen,
        });
        query.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
        let envelope = KittyFrameEnvelope::new(query);
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel)?;
        self.track_da1(None);
        self.arm_colors_again();
        Ok(())
    }

    pub(in crate::terminal) fn arm_colors_again(&mut self) {
        if self.behind_tmux && self.identity_asked {
            self.colors_again_ms = Some(self.runtime_kitty_clock.now_ms() + TMUX_COLORS_WAIT_MS);
        }
    }

    pub(in crate::terminal) fn ask_due_default_colors(&mut self) -> BindingResult<()> {
        if self.colors_again_ms.is_none_or(|due| self.runtime_kitty_clock.now_ms() < due) {
            return Ok(());
        }
        self.colors_again_ms = None;
        self.ask_default_colors()
    }

    /// Ask the default colours again. The closing device-attributes query makes an exit wait for
    /// the answers, so they never reach the shell.
    pub(in crate::terminal) fn ask_default_colors(&mut self) -> BindingResult<()> {
        let mut query = DEFAULT_COLORS_QUERY.to_vec();
        query.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
        let envelope = KittyFrameEnvelope::new(self.around_own_background(query));
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel)?;
        self.track_da1(None);
        Ok(())
    }

    /// Ask tmux whether it shows an alternate screen at all, which its configuration decides: a
    /// split footer draws its menus there.
    pub(in crate::terminal) fn ask_for_overlays(&mut self) -> BindingResult<()> {
        let (columns, rows) = self.live_dimensions();
        // The question needs three rows and columns to tell by.
        if columns.min(rows) < 3
            || !self.split_footer.as_mut().is_some_and(SplitFooter::take_overlay_question)
        {
            return Ok(());
        }
        let question = self.identity.ask_alternate_screen();
        let envelope = KittyFrameEnvelope::new([question, DEVICE_ATTRIBUTES_QUERY].concat());
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel)?;
        self.track_da1(None);
        Ok(())
    }

    /// Says the caret's colour again. A theme change replaces it in the terminal without a word,
    /// and until the next frame the caret can have the page's own colour.
    pub(super) fn restate_cursor_color(&mut self) -> BindingResult<()> {
        let color = match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.cursor_color_sequence(),
            NativeTerminalBackend::Injected { session, .. } => session.cursor_color_sequence(),
        };
        let Some(color) = color.filter(|_| !self.released) else { return Ok(()) };
        let envelope = KittyFrameEnvelope::new(color);
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel).map(|_| ())
    }

    /// Take in an answer about the terminal itself; returns whether it was one.
    pub(super) fn take_identity_answer(&mut self, record: &TerminalInputEvent) -> bool {
        (!self.answers_cursor_probe(record) && self.take_footer_size(record))
            || self.take_configured_background(record)
            || self.identity.observe(record)
    }

    /// Whether `record` says the terminal's colours may have changed: its own report, or the
    /// window coming back into focus where the terminal has no such report.
    pub(super) fn may_change_default_colors(&self, record: &TerminalInputEvent) -> bool {
        if !self.identity_asked || !self.runs_probe_chain() || !colors_may_have_changed(record) {
            return false;
        }
        // A terminal that never told its colours is not asked at every focus.
        !matches!(record.event, sytui_terminal::InputEvent::Focus(_))
            || (!self.identity.color_scheme_reports()
                && self.identity.default_background().is_some())
    }

    /// Shows the shape of the CSS `cursor` keyword, in terminals that take pointer shapes.
    pub(crate) fn set_pointer_shape(&mut self, cursor: &str) {
        if let Some(names) = self.identity.pointer_shape_names()
            && let NativeTerminalBackend::Physical { session, .. } = &mut self.backend
        {
            // A failed write is retried by the next change and reset by the restore.
            let name = sytui_terminal::pointer_shape_name(cursor, names);
            let _written = session.set_pointer_shape(name).is_ok();
        }
    }

    pub(super) fn apply_terminal_identity(&mut self) -> BindingResult<()> {
        // Pixel reports are asked for only once their cell size is known, or they could not be
        // read.
        if self.mouse_pixels().is_some()
            && let NativeTerminalBackend::Physical { session, .. } = &mut self.backend
        {
            session.acquire_pixel_mouse().map_err(|error| {
                BindingError::invalid_state(format!("native pixel mouse failed: {error}"))
            })?;
        }
        // An injected session owns no terminal modes to switch.
        if self.identity.color_scheme_reports()
            && let NativeTerminalBackend::Physical { session, .. } = &mut self.backend
        {
            session.acquire_color_scheme_reports().map_err(|error| {
                BindingError::invalid_state(format!("native color reports failed: {error}"))
            })?;
        }
        if self.identity.bidi_layout_off()
            && let NativeTerminalBackend::Physical { session, .. } = &mut self.backend
        {
            session.acquire_bidi_layout().map_err(|error| {
                BindingError::invalid_state(format!("native bidi layout failed: {error}"))
            })?;
        }
        if let Some(flags) = self.identity.keyboard_flags() {
            match &mut self.backend {
                NativeTerminalBackend::Physical { session, .. } => {
                    session.set_outer_key_flags(flags);
                    session.confirm_keyboard_protocol()
                }
                NativeTerminalBackend::Injected { session, .. } => {
                    session.set_outer_key_flags(flags);
                    session.confirm_keyboard_protocol()
                }
            }
            .map_err(|error| {
                BindingError::invalid_state(format!("native keyboard setup failed: {error}"))
            })?;
        }
        if self.identity.true_color() {
            match &mut self.backend {
                NativeTerminalBackend::Physical { session, .. } => session.confirm_true_color(),
                NativeTerminalBackend::Injected { session, .. } => session.confirm_true_color(),
            }
        }
        if let (Some(shape), NativeTerminalBackend::Physical { session, .. }) =
            (self.identity.cursor_shape(), &mut self.backend)
        {
            session.set_reported_cursor_shape(shape);
        }
        self.follow_own_background();
        self.follow_terminal_name()?;
        // Over SSH nothing but its answers tells Apple Terminal, so the first graphics question
        // is dropped here, before it is written.
        if self.identity.prints_apc() {
            self.prints_apc = true;
            self.kitty_probe = None;
            self.release_static_probe();
        }
        if self.identity.is_mosh() {
            self.paces_motion = true;
        }
        // Kitty's version answer keeps uploaded images alive where TERM did not name it.
        if self.identity.version().is_some_and(|version| version.starts_with("kitty(")) {
            self.graphics =
                std::mem::take(&mut self.graphics).with_virtual_placements_on_upload(true);
        }
        self.rule_out_pictures();
        self.ask_kitty_features()
    }

    /// Writes the feature questions as soon as the terminal is known not to print them.
    fn ask_kitty_features(&mut self) -> BindingResult<()> {
        // tmux answers no feature question, and a terminal that printed one would keep it.
        if self.prints_apc || self.behind_tmux || !self.graphics_route.allows_graphics_probe() {
            return Ok(());
        }
        let Some(mut query) = self.identity.feature_query() else { return Ok(()) };
        // As with the other later questions, none where every question is answered by itself.
        let fence = !self.answers_every_question();
        if fence {
            query.extend_from_slice(DEVICE_ATTRIBUTES_QUERY);
        }
        let envelope = KittyFrameEnvelope::new(query);
        let cancel = Arc::clone(&self.cancel);
        self.write_envelope(&envelope, None, envelope.len().max(1), &cancel)?;
        if fence {
            self.track_da1(None);
        }
        Ok(())
    }

    /// Keeps cells in a terminal that answers the graphics questions and is known to draw text
    /// beside pictures wrongly, or is a Rex that is not known to draw it right: an old one, or one
    /// that has answered without its version.
    pub(super) fn rule_out_pictures(&mut self) {
        if !self.graphics_route.allows_graphics_probe() {
            return;
        }
        let unnamed_rex = self.rex_variables
            && self.identity.version().is_none()
            && self.identity.device_attributes().is_some();
        let old_rex = unnamed_rex || self.identity.is_rex_before_pictures();
        if self.identity.draws_no_text_beside_pictures() || (old_rex && !self.kitty_opt_in) {
            self.graphics_route = NativeGraphicsRoute::TerminalLimit;
            // The cursor and frame-mark questions go on: cells use both answers.
            self.geometry_probe = None;
            self.kitty_probe = None;
            self.release_static_probe();
            self.trusted_graphics = None;
        }
    }
}

/// Whether `record` is the terminal's report of another colour scheme, or the window coming back
/// into focus, which is when a person has changed the theme elsewhere.
pub(super) fn colors_may_have_changed(record: &TerminalInputEvent) -> bool {
    use sytui_terminal::{InputEvent, InputReplyKind};
    match &record.event {
        InputEvent::Reply { kind: InputReplyKind::Csi, command, payload } => {
            command == "n" && payload.starts_with("997;")
        }
        InputEvent::Focus(focused) => *focused,
        _ => false,
    }
}

/// Apple Terminal prints APC commands as text, the graphics question included.
/// Kitty and Ghostty draw pictures; one started from Apple Terminal can inherit `TERM_PROGRAM`.
pub(super) fn prints_apc(terminal_program: Option<&str>, term: Option<&str>) -> bool {
    terminal_program == Some("Apple_Terminal") && !names_a_terminal(None, term)
}

/// Whether the environment names a terminal other than Apple's. Over SSH and under `sudo` it often
/// names none; tmux names itself, not the terminal around it.
pub(super) fn names_a_terminal(terminal_program: Option<&str>, term: Option<&str>) -> bool {
    terminal_program.is_some_and(|program| !matches!(program, "" | "Apple_Terminal" | "tmux"))
        || matches!(term, Some("xterm-kitty" | "xterm-ghostty"))
}

#[cfg(test)]
mod tests {
    use super::{names_a_terminal, prints_apc};

    #[test]
    fn only_another_terminal_than_apples_is_asked_for_pictures_before_it_has_answered() {
        for (program, term, named, prints) in [
            (Some("rex"), Some("xterm-256color"), true, false),
            (Some("WezTerm"), None, true, false),
            (None, Some("xterm-kitty"), true, false),
            (Some("Apple_Terminal"), Some("xterm-kitty"), true, false),
            (Some("Apple_Terminal"), Some("xterm-256color"), false, true),
            (Some("tmux"), Some("tmux-256color"), false, false),
            (Some(""), Some("xterm-256color"), false, false),
            (None, Some("xterm-256color"), false, false),
        ] {
            assert_eq!(names_a_terminal(program, term), named, "{program:?} {term:?}");
            assert_eq!(prints_apc(program, term), prints, "{program:?} {term:?}");
        }
    }
}
