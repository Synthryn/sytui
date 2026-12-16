//! Session construction and state accessors on the coordinator.

#[cfg(test)]
use super::super::BindingError;
use super::super::{
    Arc, AtomicBool, AtomicU64, ContextBase, DEFAULT_EVENT_LIMIT, DisposalGate, Mutex,
    NativeSession, NativeTerminalMode, SessionState, WakeNotifier, WorkerHandle,
};
#[cfg(test)]
use super::super::{
    OutputDelayHook, OutputFailureHook, PHYSICAL_TERMINAL_TEST_LOCK, RenderDelayHook,
    WakeDispatchHook,
};

use crate::config::SessionSettings;

impl NativeSession {
    /// Create a session attached to the physical terminal with automatic renderer selection.
    #[must_use]
    pub fn new_handle() -> Self {
        Self::with_event_limit_and_mode(
            DEFAULT_EVENT_LIMIT,
            NativeTerminalMode::Physical(crate::config::Renderer::Auto, false),
        )
    }

    /// A physical-terminal session that takes the renderer choice and the log setting from the
    /// host instead of the environment.
    #[must_use]
    pub fn new_handle_with_settings(settings: &SessionSettings) -> Self {
        // Diagnostic setup failures remain inspectable without preventing terminal restoration.
        crate::logging::initialize(settings.log.as_deref());
        Self::with_event_limit_and_mode(
            DEFAULT_EVENT_LIMIT,
            settings
                .split_footer_rows
                .map_or(
                    NativeTerminalMode::Physical(settings.renderer, settings.terminal_text),
                    |rows| {
                        NativeTerminalMode::PhysicalSplitFooter(
                            settings.renderer,
                            rows,
                            settings.terminal_text,
                        )
                    },
                ),
        )
    }

    /// Create a session without a terminal.
    #[must_use]
    pub fn new_headless_handle() -> Self {
        Self::with_event_limit_and_mode(DEFAULT_EVENT_LIMIT, NativeTerminalMode::Headless)
    }

    /// A headless session that takes the log setting from the host instead of the environment.
    #[must_use]
    pub fn new_headless_handle_with_settings(settings: &SessionSettings) -> Self {
        crate::logging::initialize(settings.log.as_deref());
        Self::with_event_limit_and_mode(DEFAULT_EVENT_LIMIT, NativeTerminalMode::Headless)
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit(event_limit: usize) -> Self {
        Self::with_event_limit_and_mode(event_limit, NativeTerminalMode::Headless)
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_physical_terminal(event_limit: usize) -> Self {
        Self::with_event_limit_and_mode(
            event_limit,
            NativeTerminalMode::Physical(crate::config::Renderer::Auto, false),
        )
    }

    #[cfg(test)]
    pub(crate) fn lock_physical_terminal_test() -> std::sync::MutexGuard<'static, ()> {
        PHYSICAL_TERMINAL_TEST_LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_trusted_graphics(event_limit: usize) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            None,
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_trusted_graphics_and_output_failure_hook(
        event_limit: usize,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            Some(output_failure_hook),
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_trusted_graphics_and_render_hook(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            None,
            None,
            None,
            None,
            true,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_trusted_graphics_and_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            true,
        )
    }

    pub(in crate::session) fn with_event_limit_and_mode(
        event_limit: usize,
        terminal_mode: NativeTerminalMode,
    ) -> Self {
        Self::with_event_limit_and_hook(
            terminal_mode,
            event_limit,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            false,
        )
    }

    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The test seam carries terminal mode and independent worker fault hooks."
        )
    )]
    fn with_event_limit_and_hook(
        terminal_mode: NativeTerminalMode,
        event_limit: usize,
        #[cfg(test)] wake_dispatch_hook: Option<Arc<WakeDispatchHook>>,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> Self {
        let initial_state = SessionState::with_event_limit(event_limit);
        let state = Arc::new(Mutex::new(initial_state));
        let wake_handler = Arc::new(Mutex::new(None));
        let wake_dispatch = Arc::new(Mutex::new(()));
        let notifier = WakeNotifier {
            handler: Arc::clone(&wake_handler),
            dispatch: Arc::clone(&wake_dispatch),
            #[cfg(test)]
            hook: wake_dispatch_hook.clone(),
        };
        let ready_publication_clock = Arc::new(Mutex::new(None));
        Self {
            worker: WorkerHandle::start(
                Arc::clone(&state),
                &notifier,
                terminal_mode,
                Arc::clone(&ready_publication_clock),
                #[cfg(test)]
                render_delay_hook,
                #[cfg(test)]
                output_failure_hook,
                #[cfg(test)]
                output_delay_hook,
                #[cfg(test)]
                restoration_hook,
                #[cfg(test)]
                startup_error,
                #[cfg(test)]
                trusted_graphics,
                #[cfg(test)]
                false,
            ),
            state,
            dispose_gate: DisposalGate::default(),
            #[cfg(feature = "napi")]
            motion_owner: Mutex::new(None),
            wake_count: Arc::new(AtomicU64::new(0)),
            wake_handler,
            wake_dispatch,
            context_base: Mutex::new(ContextBase::default()),
            wake_cleanup_complete: Arc::new(AtomicBool::new(false)),
            ready_publication_clock,
            #[cfg(test)]
            wake_dispatch_hook,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_wake_hook(
        event_limit: usize,
        wake_dispatch_hook: Arc<WakeDispatchHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            Some(wake_dispatch_hook),
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            None,
            #[cfg(test)]
            false,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_render_hook(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            None,
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_output_failure_hook(
        event_limit: usize,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_headless_render_and_output_failure_hooks(
        event_limit: usize,
        render_delay_hook: Arc<RenderDelayHook>,
        output_failure_hook: Arc<OutputFailureHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            Some(render_delay_hook),
            Some(output_failure_hook),
            None,
            None,
            None,
            false,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_startup_error(
        event_limit: usize,
        startup_error: BindingError,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Headless,
            event_limit,
            None,
            None,
            None,
            None,
            None,
            Some(startup_error),
            false,
        )
    }

    #[cfg(test)]
    pub(crate) fn with_event_limit_and_stalled_output(
        event_limit: usize,
        output_delay_hook: Arc<OutputDelayHook>,
        restoration_hook: Arc<crate::terminal::RestorationHook>,
    ) -> Self {
        Self::with_event_limit_and_hook(
            NativeTerminalMode::Physical(crate::config::Renderer::Auto, false),
            event_limit,
            None,
            None,
            None,
            Some(output_delay_hook),
            Some(restoration_hook),
            None,
            false,
        )
    }
}
