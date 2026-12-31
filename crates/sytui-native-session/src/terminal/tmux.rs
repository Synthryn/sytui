//! Which terminals are attached to the tmux around the session, for the declared picture route.
//!
//! No terminal is asked anything: tmux types the answer to a wrapped question into whichever pane
//! has the focus. What tmux itself learned when a client attached decides instead.

use super::{
    NativeGraphicsRoute, NativeTerminal, graphics::KittyGraphicsCleanup, loss::GraphicsLoss,
    tmux_losses::TmuxLosses,
};
use crate::{BindingError, BindingResult};

/// After a start, a resize, an attach or a resume, tmux has heard from the terminals by then.
const CLIENTS_ANSWER_MS: u64 = 2_000;

/// The user's declaration that pictures show behind tmux, and when to compare it with the
/// attached terminals again.
#[derive(Debug, Default)]
pub(super) struct DeclaredTmux {
    declared: bool,
    check_at_ms: Option<u64>,
    /// The pictures wait for the terminal's name.
    awaits_name: bool,
    /// The route to take where the terminal turns out not to be tmux.
    route_outside: Option<NativeGraphicsRoute>,
}

/// tmux answers the version question itself, whatever terminal is around it.
const TMUX_NAME: &str = "tmux";
/// The first of its secondary attributes, which no other terminal gives.
const TMUX_ATTRIBUTES: &str = "84;";

impl NativeTerminal {
    pub(super) fn note_route_outside_tmux(&mut self, route: NativeGraphicsRoute) {
        self.declared_tmux.route_outside = Some(route);
    }

    /// Whether declared pictures have to wait: `TMUX` alone does not tell tmux from a window opened
    /// from one of its shells, where a passthrough must not be written. A tmux too old to give its
    /// name answers the device-attributes request behind the question.
    pub(super) fn await_tmux_name(&mut self) -> bool {
        self.declared_tmux.awaits_name = self.behind_tmux
            && self.identity_asked
            && self.identity.version().is_none()
            && self.identity.device_attributes().is_none();
        self.declared_tmux.awaits_name
    }

    pub(super) const fn awaits_tmux_name(&self) -> bool {
        self.declared_tmux.awaits_name
    }

    /// Shows the declared pictures once the terminal has answered and is not known to be another.
    pub(super) fn settle_awaited_tmux_name(&mut self) {
        if core::mem::take(&mut self.declared_tmux.awaits_name) {
            self.install_declared_graphics();
            self.log_route_change();
        }
    }

    /// The terminal's own name decides whether this is tmux, over `TMUX`: a window opened from a
    /// tmux shell inherits the variable, and an SSH login from a tmux pane does not carry it. One
    /// that gives no name is told by its secondary attributes, which it is asked for right after.
    pub(super) fn follow_terminal_name(&mut self) -> BindingResult<()> {
        let is_tmux = match (self.identity.version(), self.identity.secondary_attributes()) {
            (Some(version), _) => version.starts_with(TMUX_NAME),
            (None, Some(attributes)) if !attributes.starts_with(TMUX_ATTRIBUTES) => false,
            (None, _) => return Ok(()),
        };
        if is_tmux {
            if !self.behind_tmux && self.graphics_route.allows_graphics_probe() {
                self.behind_tmux = true;
                self.kitty_probe = None;
                self.release_static_probe();
                self.arm_colors_again();
            }
            self.settle_awaited_tmux_name();
            return self.ask_for_overlays();
        }
        let Some(route) = self.declared_tmux.route_outside.filter(|_| self.behind_tmux) else {
            return Ok(());
        };
        tracing::info!(event = "sytui.terminal.tmux-inherited", route = route.generation_name());
        self.behind_tmux = false;
        self.colors_again_ms = None;
        self.declared_tmux = DeclaredTmux::default();
        self.tmux_losses = TmuxLosses::default();
        self.graphics_loss = GraphicsLoss::default();
        self.trusted_graphics = None;
        self.graphics = std::mem::take(&mut self.graphics).with_virtual_placements_on_upload(
            crate::config::term().as_deref() == Some("xterm-kitty"),
        );
        self.graphics_route = route;
        if !route.allows_graphics_probe() {
            return Ok(());
        }
        let generation = self.probe_generation();
        self.start_picture_proof(&generation)
    }

    pub(super) fn declare_tmux_graphics(&mut self) {
        self.declared_tmux.declared = true;
        self.expect_tmux_clients();
    }

    /// Another terminal may be attached now: look once it had time to say what it is.
    pub(super) fn expect_tmux_clients(&mut self) {
        if self.declared_tmux.declared {
            self.declared_tmux.check_at_ms =
                Some(self.runtime_kitty_clock.now_ms().saturating_add(CLIENTS_ANSWER_MS));
        }
    }

    pub(super) const fn tmux_clients_due_ms(&self) -> Option<u64> {
        self.declared_tmux.check_at_ms
    }

    pub(super) fn check_due_tmux_clients(&mut self) {
        if self
            .declared_tmux
            .check_at_ms
            .take_if(|due| self.runtime_kitty_clock.now_ms() >= *due)
            .is_some()
        {
            self.follow_tmux_clients(crate::config::tmux_graphics());
        }
    }

    /// The terminal attached now has none of the images the last one was sent: delete them where
    /// they are and let the next frame upload its own.
    pub(super) fn forget_tmux_images(&mut self) -> BindingResult<()> {
        // A cleanup that still waits has forgotten them already.
        if !self.behind_tmux || !self.renders_kitty_graphics() || self.graphics_cleanup.is_some() {
            return Ok(());
        }
        let generation = self.probe_generation();
        let (candidate, envelope) = self
            .graphics
            .prepare_cleanup_for_generation(&[], self.maximum_output()?, &generation)
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "native Kitty images behind tmux could not be forgotten: {error}"
                ))
            })?;
        if !envelope.is_empty() {
            self.graphics_cleanup = Some(KittyGraphicsCleanup {
                source_route_generation: generation.route().to_owned(),
                candidate,
                envelope,
            });
            self.graphics_reupload_generation += 1;
        }
        Ok(())
    }

    /// Draws cells while a terminal is attached that shows no pictures, and pictures again once
    /// all of them do. Without an answer the route stays.
    pub(super) fn follow_tmux_clients(&mut self, clients: Option<Result<(), &'static str>>) {
        match clients {
            Some(Err(reason)) if self.graphics_route == NativeGraphicsRoute::TmuxKitty => {
                self.graphics_route = NativeGraphicsRoute::Multiplexer;
                self.trusted_graphics = None;
                self.positioned_output_committed = None;
                self.note_graphics_lost(reason);
            }
            Some(Ok(())) if self.graphics_route == NativeGraphicsRoute::Multiplexer => {
                self.graphics_route = NativeGraphicsRoute::TmuxKitty;
                self.install_declared_graphics();
                self.forget_graphics_loss();
                self.log_route_change();
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicBool;

    use super::{CLIENTS_ANSWER_MS, NativeGraphicsRoute, NativeTerminal};

    #[test]
    fn the_route_follows_the_terminals_attached_to_tmux() {
        const REASON: &str = "a terminal around tmux shows no Kitty placeholders";
        let mut terminal =
            NativeTerminal::new_probing_on_route_for_test(NativeGraphicsRoute::TmuxKitty);
        // An injected session starts at generation 0, which never holds a proof.
        let generation =
            sytui_terminal::ProbeGeneration::new(1, "tmux".to_owned()).expect("generation");
        terminal.bind_host_route_witness(None, &generation).expect("new generation");
        terminal.declare_tmux_graphics();
        assert!(terminal.renders_kitty_graphics());

        for (clients, pictures, reason) in [
            (None, true, None),
            (Some(Err(REASON)), false, Some(REASON)),
            (None, false, Some(REASON)),
            (Some(Ok(())), true, None),
        ] {
            terminal.follow_tmux_clients(clients);
            assert_eq!(terminal.renders_kitty_graphics(), pictures, "{clients:?}");
            assert_eq!(terminal.graphics_loss_field().as_deref(), reason, "{clients:?}");
        }
    }

    #[test]
    fn a_resize_or_an_attach_looks_at_the_terminals_again_and_a_plain_tmux_never_does() {
        let cancel = AtomicBool::new(false);
        let mut plain =
            NativeTerminal::new_probing_on_route_for_test(NativeGraphicsRoute::Multiplexer);
        plain.resize(100, 30).expect("resize");
        assert_eq!(plain.tmux_clients_due_ms(), None);

        let mut terminal =
            NativeTerminal::new_probing_on_route_for_test(NativeGraphicsRoute::TmuxKitty);
        terminal.declare_tmux_graphics();
        for now in [5_000, 9_000] {
            terminal.set_runtime_kitty_time_for_test(now);
            terminal.check_due_tmux_clients();
            assert_eq!(terminal.tmux_clients_due_ms(), None);
            if now == 5_000 {
                terminal.resize(100, 30).expect("resize");
            } else {
                terminal.replay_modes(false, &cancel).expect("attach");
            }
            assert_eq!(terminal.tmux_clients_due_ms(), Some(now + CLIENTS_ANSWER_MS));
        }
    }
}
