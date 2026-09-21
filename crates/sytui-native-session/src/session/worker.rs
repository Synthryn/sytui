use super::types::*;
use super::*;

pub(crate) fn release_reserved_completed_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    resident_bytes: usize,
) {
    if let Ok(mut guard) = state.lock() {
        if guard.disposed {
            signal.notify_all();
            return;
        }
        if let Err(error) = guard.release_completed_event(resident_bytes) {
            guard.worker_failure = Some(error);
        }
        signal.notify_all();
    }
}

#[derive(Clone)]
pub(crate) struct WakeNotifier {
    pub(crate) handler: Arc<Mutex<Option<WakeHandler>>>,
    pub(crate) dispatch: Arc<Mutex<()>>,
    #[cfg(test)]
    pub(crate) hook: Option<Arc<WakeDispatchHook>>,
}

impl WakeNotifier {
    pub(crate) fn dispatch_held(&self) -> BindingResult<()> {
        #[cfg(test)]
        if let Some(hook) = self.hook.as_ref() {
            hook.wait_if_armed();
        }
        let wake_handler = {
            let handler = self
                .handler
                .lock()
                .map_err(|_| BindingError::internal("native session wake lock is poisoned"))?;
            handler.as_ref().cloned()
        };
        if let Some(wake_handler) = wake_handler {
            match wake_handler.as_ref() {
                #[cfg(feature = "napi")]
                WakeHandlerInner::Native(wake_handler) => {
                    let _ = wake_handler.call(Ok(()), ThreadsafeFunctionCallMode::NonBlocking);
                }
                #[cfg(test)]
                WakeHandlerInner::Test(wake_count) => {
                    wake_count.fetch_add(1, Ordering::AcqRel);
                }
                #[cfg(not(feature = "napi"))]
                WakeHandlerInner::Standalone => {}
            }
        }
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct NativeInputRoute {
    pub(crate) action_id: Option<String>,
    pub(crate) command: Option<BoundedText>,
    pub(crate) input_route: String,
}

pub(crate) struct RegisteredInputRoute {
    pub(crate) handle: CallbackHandle,
    pub(crate) route: NativeInputRoute,
}

pub(crate) struct EmittedCommand {
    pub(crate) action_id: String,
    pub(crate) command: BoundedText,
    pub(crate) input_route: String,
    pub(crate) target: Option<HostHandle>,
    pub(crate) token: CallbackToken,
}

pub(crate) struct NativeInputDispatch {
    pub(crate) command:
        Option<(EmittedCommand, Result<DispatchOutcome, sytui_frontend::DispatchError>)>,
    pub(crate) emitted: Option<EmittedCommand>,
    pub(crate) key: Result<DispatchOutcome, sytui_frontend::DispatchError>,
}

pub(crate) struct NativeInputDispatcher {
    pub(crate) dispatcher: SemanticDispatcher,
    pub(crate) emitted: Rc<RefCell<VecDeque<EmittedCommand>>>,
    pub(crate) routes: BTreeMap<CallbackToken, RegisteredInputRoute>,
}

impl NativeInputDispatcher {
    pub(crate) fn new() -> Self {
        Self {
            dispatcher: SemanticDispatcher::new(),
            emitted: Rc::new(RefCell::new(VecDeque::new())),
            routes: BTreeMap::new(),
        }
    }

    pub(crate) fn from_engine(
        engine: &Engine,
        target_bindings: &[TargetBinding],
    ) -> BindingResult<Self> {
        let mut native = Self::new();
        let mut handles = Vec::new();
        for root in engine.roots() {
            collect_scene_handles(engine, root, &mut handles)?;
        }
        for handle in handles {
            let node = engine.node(handle).map_err(|error| {
                BindingError::internal(format!("native callback registration failed: {error}"))
            })?;
            let Some(token) = node.callback_token() else { continue };
            let target = if target_bindings.is_empty() {
                handle
            } else {
                bound_target_handle(handle, target_bindings)?
            };
            let expected_key = property_text(node.properties(), &["inputKey"]);
            let route = NativeInputRoute {
                action_id: property_text(node.properties(), &["actionId"]),
                command: property_bounded_text(node.properties(), "commandId"),
                input_route: property_text(node.properties(), &["inputRoute"])
                    .unwrap_or_else(|| String::from("keyboard")),
            };
            let callback_route = route.clone();
            let emitted = Rc::clone(&native.emitted);
            let callback = move |event: &ProtocolSemanticEvent| {
                let ProtocolSemanticEvent::Key { target, key, .. } = event else {
                    return;
                };
                let Some(expected_key) = expected_key.as_deref() else { return };
                let Some(command) = callback_route.command.clone() else { return };
                let Some(action_id) = callback_route.action_id.clone() else { return };
                if callback_route.input_route != "keyboard" || key.as_str() != expected_key {
                    return;
                }
                emitted.borrow_mut().push_back(EmittedCommand {
                    action_id,
                    command,
                    input_route: callback_route.input_route.clone(),
                    target: *target,
                    token,
                });
            };
            let registration = native
                .dispatcher
                .register_binding(
                    CallbackBinding::new(ViewId::from_handle(target), token),
                    callback,
                )
                .map_err(|error| {
                    BindingError::invalid_input(format!(
                        "native callback registration failed: {error}"
                    ))
                })?;
            native.routes.insert(token, RegisteredInputRoute { handle: registration, route });
        }
        Ok(native)
    }

    pub(crate) fn dispatch(&self, event: ProtocolSemanticEvent) -> NativeInputDispatch {
        self.emitted.borrow_mut().clear();
        let key = self.dispatcher.dispatch_event(event);
        let emitted = self.emitted.borrow_mut().pop_front();
        NativeInputDispatch { command: None, emitted, key }
    }

    pub(crate) fn dispatch_command(
        &self,
        dispatch: &mut NativeInputDispatch,
        sequence: EventSequence,
    ) {
        let Some(emitted) = dispatch.emitted.take() else { return };
        let event = ProtocolSemanticEvent::Command {
            sequence,
            target: emitted.target,
            token: emitted.token,
            command: emitted.command.clone(),
            outcome: CommandOutcome::Accepted,
        };
        let receipt = self.dispatcher.dispatch_event(event);
        dispatch.command = Some((emitted, receipt));
    }

    pub(crate) fn route(&self, receipt: DispatchOutcome) -> Option<&NativeInputRoute> {
        let token = receipt.token()?;
        let route = self.routes.get(&token)?;
        (receipt.registration() == Some(route.handle.registration())).then_some(&route.route)
    }
}

pub(crate) struct WorkerRuntime {
    pub(crate) engine: Engine,
    pub(crate) input_dispatcher: NativeInputDispatcher,
    pub(crate) terminal: NativeTerminal,
    pub(crate) pixel_surfaces: PixelSurfaceLedger,
    pub(crate) frame_columns: u16,
    pub(crate) frame_rows: u16,
    /// The last focus target admitted by the native interaction authority.
    /// Focus is explicit; an eligible node is never selected implicitly.
    pub(crate) focused_node: Option<HostHandle>,
    #[cfg(feature = "standalone")]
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
        pixel_surfaces: PixelSurfaceLedger,
        #[cfg(feature = "standalone")] ready_publication_clock: Arc<
            Mutex<Option<NativeReadyPublicationClock>>,
        >,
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
            NativeTerminalMode::Physical => {
                NativeTerminal::new(DEFAULT_COLUMNS, DEFAULT_ROWS, DEFAULT_OUTPUT_BYTES)?
            }
            NativeTerminalMode::Headless => {
                NativeTerminal::new_headless(DEFAULT_COLUMNS, DEFAULT_ROWS, DEFAULT_OUTPUT_BYTES)?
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
        let mut runtime = Self {
            engine: Engine::with_limits(engine_limits),
            input_dispatcher: NativeInputDispatcher::new(),
            terminal,
            pixel_surfaces,
            frame_columns: DEFAULT_COLUMNS,
            frame_rows: DEFAULT_ROWS,
            focused_node: None,
            #[cfg(feature = "standalone")]
            ready_publication_clock,
            #[cfg(test)]
            render_delay_hook,
            #[cfg(test)]
            output_failure_hook,
        };
        let initial_epoch = runtime.pixel_surfaces.invalidate_authority(1)?;
        runtime.refresh_pixel_surface_authority(initial_epoch)?;
        Ok(runtime)
    }

    pub(crate) fn refresh_pixel_surface_authority(&mut self, epoch: u64) -> BindingResult<()> {
        let _ = self
            .pixel_surfaces
            .complete_authority_operation(epoch, self.terminal.trusted_pixel_surface_authority())?;
        Ok(())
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

pub(crate) struct WorkerHandle {
    pub(crate) state: Arc<Mutex<SessionState>>,
    pub(crate) signal: Arc<Condvar>,
    pub(crate) cancel: Arc<AtomicBool>,
    pub(crate) restoration_owner: Arc<NativeTerminalRestorationOwner>,
    pub(crate) finished: Arc<(Mutex<bool>, Condvar)>,
    pub(crate) join: Mutex<Option<JoinHandle<()>>>,
}

impl WorkerHandle {
    #[cfg_attr(
        test,
        expect(
            clippy::too_many_arguments,
            reason = "The worker boundary carries terminal mode and test-only lifecycle hooks."
        )
    )]
    pub(crate) fn start(
        state: Arc<Mutex<SessionState>>,
        notifier: &WakeNotifier,
        terminal_mode: NativeTerminalMode,
        pixel_surfaces: PixelSurfaceLedger,
        #[cfg(feature = "standalone")] ready_publication_clock: Arc<
            Mutex<Option<NativeReadyPublicationClock>>,
        >,
        #[cfg(test)] render_delay_hook: Option<Arc<RenderDelayHook>>,
        #[cfg(test)] output_failure_hook: Option<Arc<OutputFailureHook>>,
        #[cfg(test)] output_delay_hook: Option<Arc<OutputDelayHook>>,
        #[cfg(test)] restoration_hook: Option<Arc<crate::terminal::RestorationHook>>,
        #[cfg(test)] startup_error: Option<BindingError>,
        #[cfg(test)] trusted_graphics: bool,
    ) -> Self {
        let signal = Arc::new(Condvar::new());
        let cancel = Arc::new(AtomicBool::new(false));
        let worker_state = Arc::clone(&state);
        let worker_signal = Arc::clone(&signal);
        let worker_cancel = Arc::clone(&cancel);
        let worker_notifier = notifier.clone();
        let worker_finished = Arc::new((Mutex::new(false), Condvar::new()));
        let worker_finished_signal = Arc::clone(&worker_finished);
        let (startup_sender, startup_receiver) = sync_channel(1);
        let join = std::thread::spawn(move || {
            let runtime = WorkerRuntime::new(
                terminal_mode,
                pixel_surfaces,
                #[cfg(feature = "standalone")]
                ready_publication_clock,
                #[cfg(test)]
                render_delay_hook,
                #[cfg(test)]
                output_failure_hook,
                #[cfg(test)]
                output_delay_hook.as_ref(),
                #[cfg(test)]
                restoration_hook,
                #[cfg(test)]
                startup_error,
                #[cfg(test)]
                trusted_graphics,
            );
            match runtime {
                Ok(mut runtime) => {
                    if let Ok(mut guard) = worker_state.lock() {
                        guard.terminal_observation = Some(runtime.terminal.observation());
                    }
                    if let Err(error) =
                        initialize_physical_input_parser(&worker_state, &runtime.terminal)
                    {
                        let _ = runtime.terminal.close();
                        publish_worker_outcome(
                            &worker_state,
                            &worker_signal,
                            &worker_notifier,
                            WorkerOutcome::Startup { error: error.clone() },
                        );
                        let _ = startup_sender.send(Err(error));
                        mark_worker_finished(&worker_finished_signal);
                        return;
                    }
                    let restoration_owner = runtime.terminal.restoration_owner();
                    let _ = startup_sender.send(Ok(Arc::clone(&restoration_owner)));
                    worker_loop(
                        &worker_state,
                        &worker_signal,
                        &worker_notifier,
                        runtime,
                        &worker_cancel,
                    );
                    mark_worker_finished(&worker_finished_signal);
                    restoration_owner.release_after_worker_quiesced();
                }
                Err(error) => {
                    publish_worker_outcome(
                        &worker_state,
                        &worker_signal,
                        &worker_notifier,
                        WorkerOutcome::Startup { error: error.clone() },
                    );
                    let _ = startup_sender.send(Err(error));
                    mark_worker_finished(&worker_finished_signal);
                }
            }
        });
        let restoration_owner = match startup_receiver.recv_timeout(WORKER_STARTUP_TIMEOUT) {
            Ok(Ok(restoration_owner)) => restoration_owner,
            Ok(Err(_)) => NativeTerminalRestorationOwner::noop(),
            Err(_) => {
                cancel.store(true, Ordering::Release);
                signal.notify_all();
                let error =
                    BindingError::internal("native session worker startup handshake failed");
                publish_worker_outcome(&state, &signal, notifier, WorkerOutcome::Startup { error });
                NativeTerminalRestorationOwner::noop()
            }
        };
        Self {
            state,
            signal,
            cancel,
            restoration_owner,
            finished: worker_finished,
            join: Mutex::new(Some(join)),
        }
    }

    pub(crate) fn notify(&self) {
        self.signal.notify_one();
    }

    pub(crate) fn request_restoration(&self) -> BindingResult<()> {
        if !self.restoration_owner.begin_restore()? {
            return Ok(());
        }
        let owner = Arc::clone(&self.restoration_owner);
        let result = std::thread::Builder::new()
            .name(String::from("sytui-native-terminal-restore"))
            .spawn(move || {
                let _ = owner.restore();
            });
        if result.is_err() {
            let error =
                BindingError::internal("native terminal restoration worker could not start");
            self.restoration_owner.cancel_restore(error.clone());
            return Err(error);
        }
        Ok(())
    }

    /// Request worker cancellation and wait for terminal IO to quiesce.
    pub(crate) fn stop_and_join(&self) -> BindingResult<()> {
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let deadline = shutdown_deadline();
        let mut finished = self.finished.0.lock().map_err(|_| {
            BindingError::internal("native session worker completion lock is poisoned")
        })?;
        while !*finished {
            let join_finished = self
                .join
                .lock()
                .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?
                .as_ref()
                .is_none_or(std::thread::JoinHandle::is_finished);
            if join_finished {
                *finished = true;
                break;
            }
            let remaining = remaining_shutdown_time(deadline);
            if remaining.is_zero() {
                return Err(BindingError::internal(
                    "native session worker did not quiesce before the shutdown deadline",
                ));
            }
            let (next_finished, wait_result) =
                self.finished.1.wait_timeout(finished, remaining).map_err(|_| {
                    BindingError::internal("native session worker completion lock is poisoned")
                })?;
            finished = next_finished;
            if wait_result.timed_out() && !*finished {
                return Err(BindingError::internal(
                    "native session worker did not quiesce before the shutdown deadline",
                ));
            }
        }
        drop(finished);
        let join = self
            .join
            .lock()
            .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?
            .take();
        let Some(join) = join else { return Ok(()) };
        if join.thread().id() == std::thread::current().id() {
            return Err(BindingError::internal("native session worker cannot join itself"));
        }
        join.join().map_err(|_| BindingError::internal("native session worker panicked"))
    }

    pub(crate) fn try_join_finished(&self) -> BindingResult<bool> {
        let mut join_slot = self
            .join
            .lock()
            .map_err(|_| BindingError::internal("native session worker lock is poisoned"))?;
        let Some(join) = join_slot.as_ref() else { return Ok(true) };
        if !join.is_finished() {
            return Ok(false);
        }
        if join.thread().id() == std::thread::current().id() {
            return Err(BindingError::internal("native session worker cannot join itself"));
        }
        let join = join_slot
            .take()
            .ok_or_else(|| BindingError::internal("native session worker handle changed"))?;
        drop(join_slot);
        join.join().map_err(|_| BindingError::internal("native session worker panicked"))?;
        Ok(true)
    }
}

pub(crate) fn initialize_physical_input_parser(
    state: &Arc<Mutex<SessionState>>,
    terminal: &NativeTerminal,
) -> BindingResult<()> {
    let Some(generation) = terminal.physical_probe_generation() else {
        return Ok(());
    };
    let parser = InputParser::with_generation(generation.session(), generation.route()).map_err(
        |error| {
            BindingError::invalid_state(format!("native physical input generation failed: {error}"))
        },
    )?;
    let mut guard = state
        .lock()
        .map_err(|_| BindingError::internal("native session state lock is poisoned"))?;
    guard.input_parser = parser;
    Ok(())
}

pub(crate) fn mark_worker_finished(finished: &Arc<(Mutex<bool>, Condvar)>) {
    if let Ok(mut done) = finished.0.lock() {
        *done = true;
        finished.1.notify_all();
    }
}

impl Drop for WorkerHandle {
    fn drop(&mut self) {
        if let Ok(mut state) = self.state.lock() {
            state.disposed = true;
            state.work.clear();
            state.completed_input.clear();
            state.pending_work_bytes = 0;
            state.last_applied_commit = None;
            state.clear_completed();
        }
        self.cancel.store(true, Ordering::Release);
        self.signal.notify_all();
        let worker_quiesced = self.try_join_finished().unwrap_or(false);
        if worker_quiesced {
            self.restoration_owner.release_after_worker_quiesced();
            let _ = self.request_restoration();
        }
    }
}

#[cfg(test)]
pub(crate) struct RenderDelayHook {
    pub(crate) armed: AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
}

#[cfg(test)]
impl RenderDelayHook {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: AtomicBool::new(true),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
        })
    }

    pub(crate) fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[cfg(test)]
pub(crate) struct OutputFailureHook {
    pub(crate) armed: AtomicBool,
}

#[expect(
    clippy::too_many_lines,
    reason = "Worker scheduling keeps authority, queue selection, and execution ordering together."
)]
pub(crate) fn worker_loop(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    mut runtime: WorkerRuntime,
    cancel: &Arc<AtomicBool>,
) {
    loop {
        let work = {
            let Ok(mut guard) = state.lock() else { return };
            loop {
                if guard.disposed
                    || guard.worker_failure.is_some()
                    || cancel.load(Ordering::Acquire)
                {
                    return;
                }
                let work = if guard.output_desynchronized {
                    guard
                        .work
                        .iter()
                        .position(|work| {
                            matches!(
                                work,
                                PendingWork::Commit(pending)
                                    if pending.recovery_for.is_some()
                            )
                        })
                        .and_then(|index| guard.work.remove(index))
                } else {
                    guard.work.pop_front()
                };
                if let Some(work) = work {
                    guard.in_flight = guard.in_flight.saturating_add(1);
                    match work {
                        PendingWork::Commit(_) => {
                            guard.in_flight_commits = guard.in_flight_commits.saturating_add(1);
                        }
                        PendingWork::Input(_) | PendingWork::Resize { .. } => {
                            guard.in_flight_input = guard.in_flight_input.saturating_add(1);
                        }
                    }
                    break work;
                }
                if let Some(deadline) = runtime.terminal.next_runtime_kitty_reply_deadline() {
                    let Ok((next_guard, wait_result)) = signal.wait_timeout(guard, deadline) else {
                        return;
                    };
                    guard = next_guard;
                    if wait_result.timed_out() {
                        drop(guard);
                        let timeout_epoch = match runtime.pixel_surfaces.invalidate_authority(1) {
                            Ok(epoch) => epoch,
                            Err(error) => {
                                publish_worker_outcome(
                                    state,
                                    signal,
                                    notifier,
                                    WorkerOutcome::Startup { error },
                                );
                                return;
                            }
                        };
                        if let Err(error) = runtime.terminal.poll_runtime_kitty_replies_now() {
                            publish_worker_outcome(
                                state,
                                signal,
                                notifier,
                                WorkerOutcome::Startup { error },
                            );
                            return;
                        }
                        if let Err(error) = runtime.refresh_pixel_surface_authority(timeout_epoch) {
                            publish_worker_outcome(
                                state,
                                signal,
                                notifier,
                                WorkerOutcome::Startup { error },
                            );
                            return;
                        }
                        guard = match state.lock() {
                            Ok(guard) => guard,
                            Err(_) => return,
                        };
                    }
                } else {
                    guard = match signal.wait(guard) {
                        Ok(guard) => guard,
                        Err(_) => return,
                    };
                }
            }
        };

        let pixel_authority_epoch = match &work {
            PendingWork::Commit(pending) => pending.pixel_authority_epoch,
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                pending.pixel_authority_epoch
            }
        };
        if let Err(error) = runtime.pixel_surfaces.clear_authority() {
            match work {
                PendingWork::Commit(pending) => publish_worker_outcome(
                    state,
                    signal,
                    notifier,
                    WorkerOutcome::StartupCommit {
                        error,
                        transaction: pending.transaction,
                        full_frame: pending.context.full_frame,
                        resident_bytes: pending.resident_bytes,
                    },
                ),
                PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                    publish_input_worker_failure(
                        state,
                        signal,
                        notifier,
                        error,
                        pending.resident_bytes,
                    );
                }
            }
            return;
        }

        match work {
            PendingWork::Commit(pending) => {
                execute_commit(state, signal, notifier, &mut runtime, pending, cancel);
            }
            PendingWork::Input(pending) => {
                execute_input(state, signal, notifier, &mut runtime, pending);
            }
            PendingWork::Resize { pending, columns, rows } => {
                execute_resize(state, signal, notifier, &mut runtime, pending, columns, rows);
            }
        }
        if let Err(error) = runtime.refresh_pixel_surface_authority(pixel_authority_epoch) {
            publish_worker_outcome(state, signal, notifier, WorkerOutcome::Startup { error });
            return;
        }
    }
}

#[expect(
    clippy::too_many_lines,
    reason = "Commit execution keeps candidate rendering and bounded output publication atomic."
)]
pub(crate) fn execute_commit(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingCommit,
    cancel: &Arc<AtomicBool>,
) {
    let full_frame = pending.context.full_frame;
    let recovery_for = pending.recovery_for;
    let transaction = pending.transaction;
    let pending_resident_bytes = pending.resident_bytes;
    #[cfg(feature = "standalone")]
    let mut completion = runtime
        .ready_publication_clock
        .lock()
        .ok()
        .and_then(|clock| clock.clone())
        .map(NativeWorkerCompletionRecorder::new);
    if commit_is_stale(state, transaction, &pending.context) {
        publish_worker_outcome(
            state,
            signal,
            notifier,
            WorkerOutcome::StaleCommit {
                transaction,
                recovery: recovery_for.is_some(),
                resident_bytes: pending_resident_bytes,
            },
        );
        return;
    }

    #[cfg(test)]
    runtime.wait_for_render_release();

    #[cfg(feature = "standalone")]
    if let Some(trace) = completion.as_mut() {
        trace.start(NativeWorkerCompletionPhase::AcceptedMutation);
    }
    let mut candidate = runtime.engine.clone();
    if full_frame {
        candidate.reset_frame_baseline();
    }
    let applied = apply_pending_commit(
        &mut candidate,
        &pending,
        &runtime.terminal,
        runtime.focused_node,
        #[cfg(feature = "standalone")]
        completion.as_mut(),
    );
    let (event, frame, observables, input_dispatcher, hit_test, focused_node) = match applied {
        Ok(applied) => applied,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let event = match CompactNativeEvent::from_native(event) {
        Ok(event) => event,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let applied_witness = event.applied.clone();
    let applied_resident_bytes = event
        .applied
        .as_ref()
        .map(|applied| compact_native_applied_resident_bytes(applied))
        .transpose()
        .map(|bytes| bytes.unwrap_or(0));
    let applied_resident_bytes = match applied_resident_bytes {
        Ok(bytes) => bytes,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    let completed_event_bytes = match compact_native_event_resident_bytes(&event) {
        Ok(bytes) => bytes,
        Err(error) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
    };
    loop {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, true, pending_resident_bytes, false);
            signal.notify_all();
            return;
        }
        if completed_event_bytes > guard.maximum_output {
            let error = BindingError::invalid_state(format!(
                "native completed frame payload exceeds resident byte limit ({} > {})",
                completed_event_bytes, guard.maximum_output
            ));
            drop(guard);
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
        if completed_event_bytes <= guard.maximum_output.saturating_sub(guard.completed_event_bytes)
        {
            if let Err(error) = guard.reserve_completed_event(completed_event_bytes) {
                drop(guard);
                publish_worker_outcome(
                    state,
                    signal,
                    notifier,
                    WorkerOutcome::Commit {
                        error,
                        transaction,
                        full_frame,
                        resident_bytes: pending_resident_bytes,
                    },
                );
                return;
            }
            break;
        }
        if guard.completed.is_empty() {
            let error = guard
                .completed_event_bytes
                .checked_add(completed_event_bytes)
                .map_or_else(
                    || {
                        BindingError::internal(
                            "native completed event resident-byte accounting overflowed",
                        )
                    },
                    |required| {
                        BindingError::invalid_state(format!(
                            "native completed frame payload plus retained applied frame exceeds resident byte limit ({} > {})",
                            required, guard.maximum_output
                        ))
                    },
                );
            drop(guard);
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction,
                    full_frame,
                    resident_bytes: pending_resident_bytes,
                },
            );
            return;
        }
        let Ok(guard) = signal.wait(guard) else {
            return;
        };
        drop(guard);
    }
    let output_result = write_commit_output(
        state,
        signal,
        notifier,
        runtime,
        &frame,
        cancel,
        CommitOutputContext { full_frame, transaction, resident_bytes: pending_resident_bytes },
    );
    let output = if let Ok(output) = output_result {
        output
    } else {
        release_reserved_completed_event(state, signal, completed_event_bytes);
        return;
    };
    #[cfg(feature = "standalone")]
    if let Some(trace) = completion.as_mut() {
        trace.finish(NativeWorkerCompletionPhase::CompositionDamageOutput);
        trace.start(NativeWorkerCompletionPhase::QueuePublication);
    }
    let revision = frame.revision();
    let recovery_context = recovery_for.map(|_| pending.context.clone());
    let applied_context = pending.context.clone();
    let pixel_mouse_geometry = runtime.terminal.trusted_graphics_geometry();

    let output_len = output.len();
    let output_frame = pending.context.frame.clone().map_or_else(
        || {
            applied_witness.as_ref().map_or_else(
                || format!("native-{transaction}"),
                |applied| applied.native_frame.frame_hash.clone(),
            )
        },
        |frame| frame,
    );
    let output_root_epoch = pending.context.root_epoch;
    let mut output = Some(output);
    loop {
        let output_available = {
            let Ok(mut guard) = state.lock() else {
                release_reserved_completed_event(state, signal, completed_event_bytes);
                return;
            };
            if guard.disposed {
                finish_in_flight(&mut guard, true, pending_resident_bytes, false);
                signal.notify_all();
                return;
            }
            if output_len > guard.maximum_output.saturating_sub(guard.pending_output_bytes()) {
                let Ok(guard) = signal.wait(guard) else {
                    release_reserved_completed_event(state, signal, completed_event_bytes);
                    return;
                };
                drop(guard);
                false
            } else {
                true
            }
        };
        if !output_available {
            continue;
        }

        // Serialize publication of the ready edge with handler replacement.
        // The capacity check above may release the state lock while waiting;
        // reacquiring both locks in this order prevents a replacement from
        // rearming the same completion just before its worker wake.
        let Ok(_dispatch) = notifier.dispatch.lock() else {
            release_reserved_completed_event(state, signal, completed_event_bytes);
            return;
        };
        let Ok(mut guard) = state.lock() else {
            release_reserved_completed_event(state, signal, completed_event_bytes);
            return;
        };
        if guard.disposed {
            finish_in_flight(&mut guard, true, pending_resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        if let Some(output) = output.take() {
            if !output.is_empty() {
                guard.output.push_back(OutputRecord {
                    transaction,
                    frame: output_frame,
                    root_epoch: output_root_epoch,
                    bytes: output,
                    offset: 0,
                });
            }
        }
        #[cfg(feature = "standalone")]
        if let Some(trace) = completion.as_ref() {
            guard.worker_completion_receipts.insert(
                transaction,
                WorkerCompletionReceiptState {
                    receipt: trace.snapshot(),
                    ready_signaled: false,
                    ready_publication_micros: None,
                },
            );
        }
        guard.completed.push_back(CompletedCommit::Event {
            event: Box::new(event),
            resident_bytes: completed_event_bytes,
            applied_resident_bytes,
        });
        #[cfg(feature = "standalone")]
        if let Some(trace) = completion.as_mut() {
            trace.finish(NativeWorkerCompletionPhase::QueuePublication);
            trace.start(NativeWorkerCompletionPhase::ReadySignaling);
        }
        guard.last_frame_revision = Some(revision);
        if let Some(applied) = applied_witness {
            let next = AppliedCommit {
                transaction,
                context: pending.context,
                hit_test,
                applied,
                applied_resident_bytes,
                observables,
            };
            if let Err(error) = guard.replace_last_applied_commit(next) {
                guard.worker_failure = Some(error);
                finish_in_flight(&mut guard, true, pending_resident_bytes, false);
                signal.notify_all();
                return;
            }
            guard.last_input_observation = None;
            guard.last_event_observations.clear();
            #[cfg(test)]
            {
                guard.last_graphics = Some(frame.graphics().clone());
            }
        }
        if let Some(assembler) = guard.assembler.as_mut() {
            if let Some(geometry) = pixel_mouse_geometry.as_ref() {
                if let Ok(generation) = ProbeGeneration::new(
                    geometry.session_generation,
                    geometry.route_generation.clone(),
                ) {
                    assembler.set_mouse_geometry(
                        generation,
                        CellDimensions::new(geometry.cell_width, geometry.cell_height),
                    );
                } else {
                    assembler.clear_mouse_geometry();
                }
            } else {
                assembler.clear_mouse_geometry();
            }
        }
        if recovery_for.is_some() {
            guard.output_desynchronized = false;
            guard.full_frame_pending = false;
            guard.recovery_transaction = None;
            if let Some(context) = recovery_context.as_ref() {
                // Recovery retags input admitted while the output edge was uncertain,
                // including completions that were already published to native state.
                if let Err(error) = refresh_pending_input_witness(
                    &mut guard,
                    &candidate,
                    transaction,
                    context,
                    focused_node,
                ) {
                    guard.completed_input.push_back(CompletedInput::Error(error));
                }
                if let Err(error) = refresh_completed_input_witness(
                    &mut guard,
                    &candidate,
                    transaction,
                    context,
                    focused_node,
                ) {
                    guard.completed_input.push_back(CompletedInput::Error(error));
                }
            }
        } else if let Err(error) = refresh_pending_input_witness(
            &mut guard,
            &candidate,
            transaction,
            &applied_context,
            focused_node,
        ) {
            guard.completed_input.push_back(CompletedInput::Error(error));
        }
        runtime.engine = candidate;
        runtime.input_dispatcher = input_dispatcher;
        runtime.focused_node = focused_node;
        finish_in_flight(&mut guard, true, pending_resident_bytes, false);
        #[cfg(not(feature = "standalone"))]
        {
            drop(guard);
            signal.notify_all();
            if ready_edge {
                let _ = notifier.dispatch_held();
            }
        }
        #[cfg(feature = "standalone")]
        {
            drop(guard);
            if ready_edge {
                let _ = notifier.dispatch_held();
            }
            if let Some(trace) = completion.as_mut() {
                let ready_publication_micros =
                    runtime.ready_publication_clock.lock().ok().and_then(|clock| {
                        clock.as_ref().map(NativeReadyPublicationClock::now_micros)
                    });
                if let Ok(mut guard) = state.lock() {
                    trace.finish(NativeWorkerCompletionPhase::ReadySignaling);
                    let receipt = trace.snapshot();
                    if let Some(state) = guard.worker_completion_receipts.get_mut(&transaction) {
                        state.receipt = receipt;
                        state.ready_signaled = true;
                        state.ready_publication_micros = ready_publication_micros;
                    }
                }
            }
            signal.notify_all();
        }
        return;
    }
}

#[derive(Clone, Copy)]
pub(crate) struct CommitOutputContext {
    pub(crate) full_frame: bool,
    pub(crate) transaction: u64,
    pub(crate) resident_bytes: usize,
}

pub(crate) fn write_commit_output(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    frame: &sytui_engine::CommittedFrame,
    cancel: &Arc<AtomicBool>,
    context: CommitOutputContext,
) -> Result<Vec<u8>, ()> {
    #[cfg(test)]
    let force_failure = runtime.should_fail_output();
    #[cfg(not(test))]
    let force_failure = false;
    let (write_result, expected_bytes) = if force_failure {
        (
            Err(CommittedFrameError::Output(BindingError::invalid_state(
                "native terminal output made partial progress",
            ))),
            None,
        )
    } else if frame.graphics().is_empty() && !runtime.terminal.has_graphics_state() {
        let envelope = KittyFrameEnvelope::new(frame.ansi().bytes().to_vec());
        let maximum_writes = envelope.len().max(1);
        (
            runtime
                .terminal
                .write_frame_envelope(&envelope, None, maximum_writes, cancel)
                .map_err(CommittedFrameError::Output),
            Some(envelope.len()),
        )
    } else {
        (
            runtime.terminal.write_committed_graphics_frame(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                DEFAULT_OUTPUT_BYTES,
                cancel,
            ),
            None,
        )
    };
    let receipt = match write_result {
        Ok(receipt) => receipt,
        Err(CommittedFrameError::Preparation(error)) => {
            publish_worker_outcome(
                state,
                signal,
                notifier,
                WorkerOutcome::Commit {
                    error,
                    transaction: context.transaction,
                    full_frame: context.full_frame,
                    resident_bytes: context.resident_bytes,
                },
            );
            return Err(());
        }
        Err(CommittedFrameError::Output(error)) => {
            let _ = runtime.terminal.take_output(usize::MAX);
            publish_output_failure(
                state,
                signal,
                notifier,
                error,
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            return Err(());
        }
    };
    if expected_bytes.is_some_and(|expected| receipt.bytes != expected) {
        let _ = runtime.terminal.take_output(usize::MAX);
        publish_output_failure(
            state,
            signal,
            notifier,
            BindingError::invalid_state("native terminal output made partial progress"),
            context.full_frame,
            context.transaction,
            context.resident_bytes,
        );
        return Err(());
    }
    match runtime.terminal.take_output(usize::MAX) {
        Ok(output) => {
            if expected_bytes.is_some() {
                runtime.terminal.commit_cell_bytes(frame.ansi().bytes());
            }
            Ok(output)
        }
        Err(error) => {
            publish_output_failure(
                state,
                signal,
                notifier,
                error,
                context.full_frame,
                context.transaction,
                context.resident_bytes,
            );
            Err(())
        }
    }
}

pub(crate) fn execute_input(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    mut pending: PendingInput,
) {
    if runtime.terminal.observe_probe_record(&pending.record, pending.sequence).is_err() {
        runtime.terminal.disable_graphics_probes();
    }
    let native_focus_target = pending.protocol_event.as_ref().and_then(|event| match event {
        ProtocolSemanticEvent::Focus { target, .. } => *target,
        _ => None,
    });
    if let Some(event) = pending.protocol_event.as_mut() {
        match resolve_input_target(
            &runtime.engine,
            event,
            &pending.context.target_bindings,
            runtime.focused_node,
        ) {
            Ok(target) => pending.target = target,
            Err(error) => {
                publish_input_error(state, signal, notifier, error, pending.resident_bytes);
                return;
            }
        }
    }
    pending.hit_test = match pending.protocol_event.as_ref() {
        Some(event) => match resolve_hit_test(&runtime.engine, event) {
            Ok(hit_test) => hit_test,
            Err(error) => {
                publish_input_error(state, signal, notifier, error, pending.resident_bytes);
                return;
            }
        },
        None => None,
    };
    if let Some(ProtocolSemanticEvent::Focus { focused, .. }) = pending.protocol_event.as_ref() {
        if *focused {
            if let Some(target) = native_focus_target {
                runtime.focused_node = Some(target);
            }
        } else {
            runtime.focused_node = None;
        }
        if let Ok(mut guard) = state.lock() {
            if let Some(applied) = guard.last_applied_commit.as_mut() {
                set_focus_observables(&mut applied.observables, runtime.focused_node);
            }
        }
    }
    let dispatch = match native_input_dispatch(state, &runtime.input_dispatcher, &pending) {
        Ok(dispatch) => dispatch,
        Err(error) => {
            publish_input_error(state, signal, notifier, error, pending.resident_bytes);
            return;
        }
    };
    if let Some(dispatch) = dispatch {
        if let Some((input, events)) =
            native_input_observation(&runtime.input_dispatcher, &pending, &dispatch)
        {
            if let Ok(mut guard) = state.lock() {
                guard.last_input_observation = Some(input);
                guard.last_event_observations = events;
            }
        }
    }
    publish_input_event(state, signal, notifier, pending);
}

pub(crate) fn execute_resize(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    runtime: &mut WorkerRuntime,
    pending: PendingInput,
    columns: u16,
    rows: u16,
) {
    if let Err(error) = runtime.terminal.resize(columns, rows) {
        publish_input_error(state, signal, notifier, error, pending.resident_bytes);
        return;
    }
    runtime.frame_columns = columns;
    runtime.frame_rows = rows;
    publish_input_event(state, signal, notifier, pending);
}

pub(crate) fn finish_in_flight(
    state: &mut SessionState,
    commit: bool,
    resident_bytes: usize,
    retain_pending: bool,
) {
    state.in_flight = state.in_flight.saturating_sub(1);
    if commit {
        state.in_flight_commits = state.in_flight_commits.saturating_sub(1);
    } else {
        state.in_flight_input = state.in_flight_input.saturating_sub(1);
    }
    if !retain_pending && !state.disposed {
        if let Err(error) = state.release_pending_work(resident_bytes) {
            state.worker_failure = Some(error);
        }
    }
}

pub(crate) fn take_terminal_failure_outcomes(
    state: &mut SessionState,
    error: &BindingError,
) -> BindingResult<(Vec<CompletedCommit>, Vec<CompletedInput>)> {
    let mut canceled_commits = Vec::new();
    let mut canceled_input = Vec::new();
    for completed in std::mem::take(&mut state.completed_input) {
        match completed {
            CompletedInput::Event(pending) => {
                canceled_input.push(CompletedInput::Unavailable(pending));
            }
            other => canceled_input.push(other),
        }
    }
    let work = std::mem::take(&mut state.work);
    let canceled_commit_bytes = work
        .iter()
        .filter_map(|work| match work {
            PendingWork::Commit(pending) => Some(pending.resident_bytes),
            PendingWork::Input(_) | PendingWork::Resize { .. } => None,
        })
        .try_fold(0usize, |total, resident_bytes| {
            total.checked_add(resident_bytes).ok_or_else(|| {
                BindingError::internal("native pending work resident-byte accounting overflowed")
            })
        })?;
    state.release_pending_work(canceled_commit_bytes)?;
    for work in work {
        match work {
            PendingWork::Commit(pending) => {
                canceled_commits.push(CompletedCommit::Error(CommitFailure {
                    error: error.clone(),
                    transaction: Some(pending.transaction),
                    recovery_required: false,
                }));
            }
            PendingWork::Input(pending) | PendingWork::Resize { pending, .. } => {
                canceled_input.push(CompletedInput::Unavailable(Box::new(pending)));
            }
        }
    }
    Ok((canceled_commits, canceled_input))
}

pub(crate) fn refresh_pending_input_witness(
    state: &mut SessionState,
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    let work = std::mem::take(&mut state.work);
    let mut retained = VecDeque::with_capacity(work.len());
    let mut first_error = None;
    for work in work {
        match work {
            PendingWork::Commit(commit) => retained.push_back(PendingWork::Commit(commit)),
            PendingWork::Input(mut pending) => {
                if let Err(error) = replace_pending_input_context(state, &mut pending, context) {
                    state.release_pending_work(pending.resident_bytes)?;
                    first_error.get_or_insert(error);
                    continue;
                }
                pending.transaction = transaction;
                match pending.protocol_event.as_mut() {
                    Some(event) => {
                        match refresh_input_target(
                            engine,
                            event,
                            &pending.context.target_bindings,
                            focused_node,
                        ) {
                            Ok(target) => {
                                pending.target = target;
                                match resolve_hit_test(engine, event) {
                                    Ok(hit_test) => {
                                        pending.hit_test = hit_test;
                                        retained.push_back(PendingWork::Input(pending));
                                    }
                                    Err(error) => {
                                        state.release_pending_work(pending.resident_bytes)?;
                                        first_error.get_or_insert(error);
                                    }
                                }
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    None => retained.push_back(PendingWork::Input(pending)),
                }
            }
            PendingWork::Resize { mut pending, columns, rows } => {
                if let Err(error) = replace_pending_input_context(state, &mut pending, context) {
                    state.release_pending_work(pending.resident_bytes)?;
                    first_error.get_or_insert(error);
                    continue;
                }
                pending.transaction = transaction;
                match pending.protocol_event.as_mut() {
                    Some(event) => {
                        match refresh_input_target(
                            engine,
                            event,
                            &pending.context.target_bindings,
                            focused_node,
                        ) {
                            Ok(target) => {
                                pending.target = target;
                                retained.push_back(PendingWork::Resize { pending, columns, rows });
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    None => retained.push_back(PendingWork::Resize { pending, columns, rows }),
                }
            }
        }
    }
    state.work = retained;
    first_error.map_or(Ok(()), Err)
}

pub(crate) fn replace_pending_input_context(
    state: &mut SessionState,
    pending: &mut PendingInput,
    context: &CommitContext,
) -> BindingResult<()> {
    let next_bytes = pending_input_resident_bytes_for(
        pending.protocol_event.as_ref(),
        &pending.record,
        context,
    )?;
    state.replace_pending_work_resident(pending.resident_bytes, next_bytes)?;
    pending.context = context.clone();
    pending.resident_bytes = next_bytes;
    Ok(())
}

pub(crate) fn commit_order(transaction: u64, context: &CommitContext) -> (u64, u64, u64, u64) {
    (context.session_generation, context.root_epoch, context.scene_revision, transaction)
}

pub(crate) fn refresh_completed_input_witness(
    state: &mut SessionState,
    engine: &Engine,
    transaction: u64,
    context: &CommitContext,
    focused_node: Option<HostHandle>,
) -> BindingResult<()> {
    let completed = std::mem::take(&mut state.completed_input);
    let mut retained = VecDeque::with_capacity(completed.len());
    let mut first_error = None;
    for completed in completed {
        let CompletedInput::Event(mut pending) = completed else {
            retained.push_back(completed);
            continue;
        };
        if let Err(error) = replace_pending_input_context(state, &mut pending, context) {
            state.release_pending_work(pending.resident_bytes)?;
            first_error.get_or_insert(error);
            continue;
        }
        pending.transaction = transaction;
        match pending.protocol_event.as_mut() {
            Some(event) => {
                match refresh_input_target(
                    engine,
                    event,
                    &pending.context.target_bindings,
                    focused_node,
                ) {
                    Ok(target) => {
                        pending.target = target;
                        match resolve_hit_test(engine, event) {
                            Ok(hit_test) => {
                                pending.hit_test = hit_test;
                                retained.push_back(CompletedInput::Event(pending));
                            }
                            Err(error) => {
                                state.release_pending_work(pending.resident_bytes)?;
                                first_error.get_or_insert(error);
                            }
                        }
                    }
                    Err(error) => {
                        state.release_pending_work(pending.resident_bytes)?;
                        first_error.get_or_insert(error);
                    }
                }
            }
            None => retained.push_back(CompletedInput::Event(pending)),
        }
    }
    state.completed_input = retained;
    first_error.map_or(Ok(()), Err)
}

pub(crate) enum WorkerOutcome {
    Startup { error: BindingError },
    StartupCommit { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    Commit { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    Output { error: BindingError, transaction: u64, full_frame: bool, resident_bytes: usize },
    StaleCommit { transaction: u64, recovery: bool, resident_bytes: usize },
}

pub(crate) fn stale_commit_error() -> BindingError {
    BindingError::invalid_state(
        "native commit is stale after a newer commit was applied; submit a new commit",
    )
}

pub(crate) fn commit_is_stale(
    state: &Arc<Mutex<SessionState>>,
    transaction: u64,
    context: &CommitContext,
) -> bool {
    state.lock().ok().is_some_and(|guard| {
        guard.last_applied_commit.as_ref().is_some_and(|applied| {
            commit_is_stale_order(transaction, context, applied.transaction, &applied.context)
        })
    })
}

pub(crate) fn commit_is_stale_order(
    transaction: u64,
    context: &CommitContext,
    applied_transaction: u64,
    applied_context: &CommitContext,
) -> bool {
    if context.session_generation != applied_context.session_generation {
        return context.session_generation < applied_context.session_generation;
    }
    // Legacy `commit` admissions carry zero scene and root witnesses. Keep
    // those ordered by their transaction while retaining full witness order
    // for contextual admissions.
    if context.scene_revision == 0 && context.root_epoch == 0
        || applied_context.scene_revision == 0 && applied_context.root_epoch == 0
    {
        return transaction < applied_transaction;
    }
    commit_order(transaction, context) < commit_order(applied_transaction, applied_context)
}

pub(crate) fn publish_output_failure(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    full_frame: bool,
    transaction: u64,
    resident_bytes: usize,
) {
    publish_worker_outcome(
        state,
        signal,
        notifier,
        WorkerOutcome::Output { error, transaction, full_frame, resident_bytes },
    );
}

#[expect(
    clippy::too_many_lines,
    reason = "Worker failure settlement keeps queue cancellation and wake publication atomic."
)]
pub(crate) fn publish_worker_outcome(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    outcome: WorkerOutcome,
) {
    let (
        error,
        output_desynchronized,
        work_kind,
        fail_closed,
        preserve_work,
        transaction,
        full_frame,
        clear_output,
        resident_bytes,
    ) = match outcome {
        WorkerOutcome::Startup { error } => {
            (error, false, None, true, false, None, false, true, None)
        }
        WorkerOutcome::StartupCommit { error, transaction, full_frame, resident_bytes } => (
            error,
            false,
            Some(true),
            true,
            false,
            Some(transaction),
            full_frame,
            true,
            Some(resident_bytes),
        ),
        WorkerOutcome::Commit { error, transaction, full_frame, resident_bytes } => {
            // A preparation/lowering failure never reached the terminal. Keep
            // earlier accepted output records available to the headless host.
            (
                error,
                false,
                Some(true),
                full_frame,
                !full_frame,
                Some(transaction),
                full_frame,
                false,
                Some(resident_bytes),
            )
        }
        WorkerOutcome::Output { error, transaction, full_frame, resident_bytes } => (
            error,
            true,
            Some(true),
            full_frame,
            !full_frame,
            Some(transaction),
            full_frame,
            true,
            Some(resident_bytes),
        ),
        WorkerOutcome::StaleCommit { transaction, recovery, resident_bytes } => (
            stale_commit_error(),
            false,
            Some(true),
            false,
            true,
            Some(transaction),
            recovery,
            false,
            Some(resident_bytes),
        ),
    };
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if let Some(commit) = work_kind {
            if let Some(resident_bytes) = resident_bytes {
                finish_in_flight(&mut guard, commit, resident_bytes, false);
            }
        }
        if guard.disposed {
            signal.notify_all();
            return;
        }
        if guard.worker_failure.is_some() {
            signal.notify_all();
            return;
        }
        if fail_closed {
            guard.worker_failure = Some(error.clone());
        }
        guard.output_desynchronized |= output_desynchronized;
        if output_desynchronized {
            if let Some(transaction) = transaction {
                guard.recovery_transaction.get_or_insert(transaction);
            }
        }
        if full_frame {
            guard.full_frame_pending = false;
        }
        if clear_output {
            guard.output.clear();
        }
        let ready_edge = !guard.has_ready_work();
        let (canceled_commits, canceled_input) = if preserve_work {
            (Vec::new(), Vec::new())
        } else {
            match take_terminal_failure_outcomes(&mut guard, &error) {
                Ok(outcomes) => outcomes,
                Err(accounting_error) => {
                    guard.worker_failure = Some(accounting_error);
                    (Vec::new(), Vec::new())
                }
            }
        };
        guard.completed.push_back(CompletedCommit::Error(CommitFailure {
            error,
            transaction,
            recovery_required: output_desynchronized && !full_frame,
        }));
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

pub(crate) fn publish_input_event(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    pending: PendingInput,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, pending.resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Event(Box::new(pending)));
        finish_in_flight(&mut guard, false, 0, true);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

pub(crate) fn publish_input_error(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    resident_bytes: usize,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, resident_bytes, false);
            signal.notify_all();
            return;
        }
        let ready_edge = !guard.has_ready_work();
        guard.completed_input.push_back(CompletedInput::Error(error));
        finish_in_flight(&mut guard, false, resident_bytes, false);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

pub(crate) fn publish_input_worker_failure(
    state: &Arc<Mutex<SessionState>>,
    signal: &Arc<Condvar>,
    notifier: &WakeNotifier,
    error: BindingError,
    resident_bytes: usize,
) {
    let Ok(_dispatch) = notifier.dispatch.lock() else { return };
    let ready_edge = {
        let Ok(mut guard) = state.lock() else { return };
        if guard.disposed {
            finish_in_flight(&mut guard, false, resident_bytes, false);
            signal.notify_all();
            return;
        }
        finish_in_flight(&mut guard, false, resident_bytes, false);
        if guard.worker_failure.is_some() {
            signal.notify_all();
            return;
        }
        guard.worker_failure = Some(error.clone());
        let ready_edge = !guard.has_ready_work();
        let (canceled_commits, canceled_input) =
            match take_terminal_failure_outcomes(&mut guard, &error) {
                Ok(outcomes) => outcomes,
                Err(accounting_error) => {
                    guard.worker_failure = Some(accounting_error);
                    (Vec::new(), Vec::new())
                }
            };
        guard.completed_input.push_back(CompletedInput::Error(error));
        guard.completed.extend(canceled_commits);
        guard.completed_input.extend(canceled_input);
        ready_edge
    };
    signal.notify_all();
    if ready_edge {
        let _ = notifier.dispatch_held();
    }
}

pub(crate) fn resolve_input_target(
    engine: &Engine,
    event: &mut ProtocolSemanticEvent,
    target_bindings: &[TargetBinding],
    focused_node: Option<HostHandle>,
) -> BindingResult<Option<InputTarget>> {
    if let ProtocolSemanticEvent::Key { target, token, .. } = event {
        let Some(focused) = focused_node.filter(|handle| focusable_node(engine, *handle)) else {
            *target = None;
            *token = None;
            return Ok(None);
        };
        let public_target = if target_bindings.is_empty() {
            focused
        } else {
            bound_target_handle(focused, target_bindings)?
        };
        *target = Some(public_target);
        *token = engine.node(focused).ok().and_then(|node| node.callback_token());
        return Ok(Some(InputTarget {
            session: public_target.session().get(),
            node: public_target.node().get(),
            generation: public_target.generation().get(),
        }));
    }
    if let ProtocolSemanticEvent::Focus { target, focused, .. } = event {
        let Some(native_target) = *target else { return Ok(None) };
        if engine.node(native_target).is_err() {
            return Err(BindingError::invalid_input("focus target is stale"));
        }
        if *focused && !semantic_focusable_node(engine, native_target) {
            return Err(BindingError::invalid_input("focus target is ineligible"));
        }
        let public_target = if target_bindings.is_empty() {
            native_target
        } else {
            bound_target_handle(native_target, target_bindings)?
        };
        *target = Some(public_target);
        return Ok(Some(InputTarget {
            session: public_target.session().get(),
            node: public_target.node().get(),
            generation: public_target.generation().get(),
        }));
    }
    if let ProtocolSemanticEvent::Pointer { target, pointer, column, row, .. } = event {
        let resolved = engine
            .resolve_pointer_target(pointer.get(), i64::from(*column), i64::from(*row))
            .map_err(|error| {
                BindingError::invalid_input(format!("pointer targeting failed: {error}"))
            })?;
        let public_target =
            resolved.map(|target| bound_target_handle(target, target_bindings)).transpose()?;
        *target = public_target;
        return Ok(public_target.map(|target| InputTarget {
            session: target.session().get(),
            node: target.node().get(),
            generation: target.generation().get(),
        }));
    }
    Ok(None)
}

pub(crate) fn resolve_hit_test(
    engine: &Engine,
    event: &ProtocolSemanticEvent,
) -> BindingResult<Option<HitTestResult>> {
    match event {
        ProtocolSemanticEvent::Pointer { pointer, column, row, .. } => engine
            .resolve_pointer_hit(pointer.get(), i64::from(*column), i64::from(*row))
            .map_err(|error| {
                BindingError::invalid_input(format!("pointer receipt query failed: {error}"))
            }),
        _ => Ok(None),
    }
}

pub(crate) fn bound_target_handle(
    target: HostHandle,
    target_bindings: &[TargetBinding],
) -> BindingResult<HostHandle> {
    let native_node = target.node().get();
    let Some(binding) = target_bindings.iter().find(|binding| binding.native_node == native_node)
    else {
        return Err(BindingError::invalid_input(format!(
            "pointer target native node {native_node} has no public target binding"
        )));
    };
    if binding.generation != target.generation().get() {
        return Err(BindingError::invalid_input(format!(
            "pointer target generation mismatch for native node {native_node}"
        )));
    }
    let node = NodeId::new(binding.public_node)
        .map_err(|_| BindingError::invalid_input("public pointer target node is invalid"))?;
    let generation = NodeGeneration::new(binding.generation)
        .map_err(|_| BindingError::invalid_input("public pointer target generation is invalid"))?;
    Ok(HostHandle::new(target.session(), node, generation))
}

pub(crate) fn refresh_input_target(
    engine: &Engine,
    event: &mut ProtocolSemanticEvent,
    target_bindings: &[TargetBinding],
    focused_node: Option<HostHandle>,
) -> BindingResult<Option<InputTarget>> {
    match event {
        ProtocolSemanticEvent::Pointer { target, .. }
        | ProtocolSemanticEvent::Key { target, .. } => {
            *target = None;
        }
        _ => {}
    }
    resolve_input_target(engine, event, target_bindings, focused_node)
}

#[derive(Clone, Debug)]
#[cfg(feature = "napi")]
pub(crate) struct NativeMotionClock {
    pub(crate) origin: Instant,
}

#[cfg(feature = "napi")]
impl NativeMotionClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "The native motion owner needs one process-local monotonic origin."
    )]
    pub(crate) fn new() -> Self {
        Self { origin: Instant::now() }
    }
}

#[cfg(feature = "napi")]
impl MonotonicClock for NativeMotionClock {
    fn now_micros(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_micros()).unwrap_or(u64::MAX)
    }
}

/// Process-local monotonic clock used only by the standalone native test
/// helper. The same origin is shared by admission, worker publication, and
/// observation so reported intervals never subtract unrelated clocks.
#[cfg(feature = "standalone")]
#[derive(Clone, Debug)]
pub struct NativeReadyPublicationClock {
    pub(crate) origin: Instant,
}

#[cfg(feature = "standalone")]
impl NativeReadyPublicationClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "The standalone readiness probe owns one process-monotonic timing origin."
    )]
    pub(crate) fn new() -> Self {
        Self { origin: Instant::now() }
    }

    /// Return elapsed microseconds from this probe's shared monotonic origin.
    pub fn now_micros(&self) -> u64 {
        u64::try_from(self.origin.elapsed().as_micros()).unwrap_or(u64::MAX)
    }
}

/// Fixed-size worker completion evidence used only by the standalone helper.
///
/// Every duration is measured from the readiness probe's shared monotonic
/// clock. The phases are recorded sequentially, so their sum is a bounded
/// non-overlapping witness for the worker's accepted-completion path.
#[cfg(feature = "standalone")]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct NativeWorkerCompletionReceipt {
    /// Accepted mutation processing before style and layout work.
    pub accepted_mutation_micros: u64,
    /// Style-state resolution, layout, and interaction geometry work.
    pub style_layout_micros: u64,
    /// Frame composition, damage calculation, and terminal output work.
    pub composition_damage_output_micros: u64,
    /// Completion/output queue capacity waits and publication.
    pub queue_publication_micros: u64,
    /// Ready-edge calculation and wake signaling.
    pub ready_signaling_micros: u64,
}

#[cfg(feature = "standalone")]
impl NativeWorkerCompletionReceipt {
    /// Return the sum of the fixed, non-overlapping phase durations.
    #[must_use]
    pub fn total_micros(self) -> u64 {
        self.accepted_mutation_micros
            .saturating_add(self.style_layout_micros)
            .saturating_add(self.composition_damage_output_micros)
            .saturating_add(self.queue_publication_micros)
            .saturating_add(self.ready_signaling_micros)
    }
}

#[cfg(feature = "standalone")]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum NativeWorkerCompletionPhase {
    AcceptedMutation,
    StyleLayout,
    CompositionDamageOutput,
    QueuePublication,
    ReadySignaling,
}

#[cfg(feature = "standalone")]
#[derive(Clone, Debug)]
pub(crate) struct NativeWorkerCompletionRecorder {
    pub(crate) clock: NativeReadyPublicationClock,
    pub(crate) receipt: NativeWorkerCompletionReceipt,
    pub(crate) active: Option<(NativeWorkerCompletionPhase, u64)>,
}

#[cfg(feature = "standalone")]
impl NativeWorkerCompletionRecorder {
    pub(crate) fn new(clock: NativeReadyPublicationClock) -> Self {
        Self { clock, receipt: NativeWorkerCompletionReceipt::default(), active: None }
    }

    pub(crate) fn start(&mut self, phase: NativeWorkerCompletionPhase) {
        if self.active.is_none() {
            self.active = Some((phase, self.clock.now_micros()));
        }
    }

    pub(crate) fn snapshot(&self) -> NativeWorkerCompletionReceipt {
        self.receipt
    }

    pub(crate) fn finish(&mut self, phase: NativeWorkerCompletionPhase) {
        let Some((active, started)) = self.active else { return };
        if active != phase {
            return;
        }
        self.active = None;
        let elapsed = self.clock.now_micros().saturating_sub(started);
        let duration = self.duration_mut(phase);
        *duration = duration.saturating_add(elapsed);
    }

    pub(crate) fn duration_mut(&mut self, phase: NativeWorkerCompletionPhase) -> &mut u64 {
        match phase {
            NativeWorkerCompletionPhase::AcceptedMutation => {
                &mut self.receipt.accepted_mutation_micros
            }
            NativeWorkerCompletionPhase::StyleLayout => &mut self.receipt.style_layout_micros,
            NativeWorkerCompletionPhase::CompositionDamageOutput => {
                &mut self.receipt.composition_damage_output_micros
            }
            NativeWorkerCompletionPhase::QueuePublication => {
                &mut self.receipt.queue_publication_micros
            }
            NativeWorkerCompletionPhase::ReadySignaling => &mut self.receipt.ready_signaling_micros,
        }
    }
}
