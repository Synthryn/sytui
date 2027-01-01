//! What the session worker owns between commits: the engine, the terminal and their pending copies.

use std::sync::Arc;
use std::sync::Mutex;

use std::sync::atomic::AtomicBool;
#[cfg(test)]
use std::sync::atomic::Ordering;

use super::super::coordinator::FrameEncoding;
use super::super::types::{CommitContext, NATIVE_ENGINE_MAX_RECORDS};
use super::super::{
    AuthoritySnapshot, HostHandle, Limits, MAX_BATCH_BYTES, MAX_DIAGNOSTIC_BYTES, MAX_EVENT_BYTES,
    MAX_NESTING_DEPTH, MAX_PENDING_COMMITS, MAX_TEXT_BYTES,
};
use super::clocks::NativeReadyPublicationClock;
use super::deferred_uploads::DeferredUploads;
use super::dispatch::NativeInputDispatcher;
#[cfg(test)]
use super::lifecycle::{OutputFailureHook, RenderDelayHook};
#[cfg(test)]
use crate::terminal::OutputDelayHook;
use crate::terminal::{
    DEFAULT_COLUMNS, DEFAULT_OUTPUT_BYTES, DEFAULT_ROWS, NativeTerminal, NativeTerminalMode,
};
use crate::{BindingError, BindingResult};
use sytui_engine::Engine;

pub(crate) struct WorkerRuntime {
    pub(crate) engine: Engine,
    // Discarded layout probes retain mutations without replacing presented input authority.
    pub(crate) pending_engine: Option<Engine>,
    /// Observables of `engine` and `pending_engine`: the base a text-only commit patches.
    pub(crate) authority: Option<AuthoritySnapshot>,
    pub(crate) pending_authority: Option<AuthoritySnapshot>,
    pub(crate) input_dispatcher: NativeInputDispatcher,
    pub(crate) terminal: NativeTerminal,
    /// Whether a suspend gave the terminal back and no resume has taken it again.
    pub(crate) terminal_released: bool,
    /// The context of the last commit; detached paints derive their style options from it.
    pub(crate) detached_context: Option<crate::session::types::CommitContext>,
    /// The viewport of the last commit, for drawing its scene again.
    pub(crate) committed_viewport: Option<crate::session::types::ViewportSnapshot>,
    pub(crate) committed_transaction: u64,
    pub(crate) frame_columns: u16,
    pub(crate) frame_rows: u16,
    /// The last focus target admitted by the native interaction authority.
    /// Focus is explicit; an eligible node is never selected implicitly.
    pub(crate) focused_node: Option<HostHandle>,
    /// Where the pointer was last reported.
    pub(crate) pointer: Option<super::pointer_shape::PointerPosition>,
    /// Follow-up frames still owed to image uploads the last commit deferred.
    pub(crate) deferred_uploads: Option<DeferredUploads>,
    /// How the last frame written to the terminal was encoded.
    pub(crate) encoded_as: Option<crate::session::coordinator::FrameEncoding>,
    pub(crate) ready_publication_clock: Arc<Mutex<Option<NativeReadyPublicationClock>>>,
    #[cfg(test)]
    pub(crate) render_delay_hook: Option<Arc<RenderDelayHook>>,
    #[cfg(test)]
    pub(crate) output_failure_hook: Option<Arc<OutputFailureHook>>,
}

impl WorkerRuntime {
    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The test boundary carries the ledger and independent terminal fault hooks."
        )
    )]
    pub(crate) fn new(
        terminal_mode: NativeTerminalMode,
        ready_publication_clock: Arc<Mutex<Option<NativeReadyPublicationClock>>>,
        cancel: &Arc<AtomicBool>,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<&Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> BindingResult<Self> {
        #[cfg(test)]
        if let Some(error) = startup_error {
            return Err(error);
        }
        let terminal = match terminal_mode {
            NativeTerminalMode::Physical(renderer, pixels) => NativeTerminal::new(
                DEFAULT_COLUMNS,
                DEFAULT_ROWS,
                DEFAULT_OUTPUT_BYTES,
                renderer,
                None,
                pixels,
                cancel,
            )?,
            NativeTerminalMode::PhysicalSplitFooter(renderer, footer, pixels) => {
                NativeTerminal::new(
                    DEFAULT_COLUMNS,
                    DEFAULT_ROWS,
                    DEFAULT_OUTPUT_BYTES,
                    renderer,
                    Some(footer),
                    pixels,
                    cancel,
                )?
            }
            NativeTerminalMode::Headless => {
                NativeTerminal::new_headless(DEFAULT_COLUMNS, DEFAULT_ROWS, DEFAULT_OUTPUT_BYTES)?
            }
            NativeTerminalMode::HeadlessPictureLayout => {
                let mut terminal = NativeTerminal::new_headless(
                    DEFAULT_COLUMNS,
                    DEFAULT_ROWS,
                    DEFAULT_OUTPUT_BYTES,
                )?;
                terminal.preview_picture_layout();
                terminal
            }
        };
        #[cfg(test)]
        let terminal = if trusted_graphics {
            let mut terminal = terminal;
            terminal.enable_trusted_graphics_for_worker()?;
            terminal
        } else {
            terminal
        };
        #[cfg(test)]
        if let Some(hook) = restoration_hook {
            terminal.set_restoration_hook(hook);
        }
        #[cfg(test)]
        if let Some(hook) = output_delay_hook {
            terminal.set_output_delay_hook(Arc::clone(hook));
        }
        let engine_limits = Limits::new(
            MAX_BATCH_BYTES,
            NATIVE_ENGINE_MAX_RECORDS,
            MAX_NESTING_DEPTH,
            MAX_TEXT_BYTES,
            MAX_EVENT_BYTES,
            MAX_DIAGNOSTIC_BYTES,
            MAX_PENDING_COMMITS,
        )
        .map_err(|error| {
            BindingError::internal(format!("native engine limits are invalid: {error}"))
        })?;
        let mut engine = Engine::with_limits(engine_limits);
        engine.set_motion_frame_micros(
            crate::terminal::motion_frame_interval_ms(crate::config::is_present) * 1_000,
        );
        let runtime = Self {
            engine,
            pending_engine: None,
            authority: None,
            pending_authority: None,
            input_dispatcher: NativeInputDispatcher::new(),
            terminal,
            detached_context: None,
            committed_viewport: None,
            committed_transaction: 0,
            frame_columns: DEFAULT_COLUMNS,
            frame_rows: DEFAULT_ROWS,
            terminal_released: false,
            focused_node: None,
            pointer: None,
            deferred_uploads: None,
            encoded_as: None,
            ready_publication_clock,
            #[cfg(test)]
            render_delay_hook,
            #[cfg(test)]
            output_failure_hook,
        };
        Ok(runtime)
    }

    /// Makes the next frame complete, for a screen that does not show what the engines diff against.
    pub(crate) fn reset_frame_baselines(&mut self) {
        self.engine.reset_frame_baseline();
        if let Some(pending) = self.pending_engine.as_mut() {
            pending.reset_frame_baseline();
        }
    }

    /// Whether the terminal takes the cells of the last frame in another way than they were
    /// written, because it answered in the meantime.
    pub(crate) fn last_frame_needs_rewriting(&self, context: &CommitContext) -> bool {
        self.encoded_as.is_some_and(|earlier| {
            FrameEncoding::of(&self.terminal, context).repaints(earlier, self.engine.shown_screen())
        })
    }

    #[cfg(test)]
    pub(crate) fn wait_for_render_release(&self) {
        if let Some(hook) = self.render_delay_hook.as_ref() {
            hook.wait_if_armed();
        }
    }

    #[cfg(test)]
    pub(crate) fn should_fail_output(&self) -> bool {
        self.output_failure_hook
            .as_ref()
            .is_some_and(|hook| hook.armed.swap(false, Ordering::AcqRel))
    }
}
