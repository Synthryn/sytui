use std::io::{self, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, TryRecvError};
use std::thread::{self, JoinHandle};

use crate::{
    ChildVtCellFrame, ChildVtDiagnostic, ChildVtFeed, ChildVtModel, ChildVtParser, TerminalSize,
};

use super::CHILD_PTY_POLL_INTERVAL;
use super::io::{
    ChildPtyKiller, ChildPtyParts, ChildPtyReaderControl, ChildPtyResizer, ChildPtySpawner,
    ReaderControl, decrement_buffered, read_child_pty, spawn_child_pty_task,
};
#[cfg(unix)]
use super::process::PosixChildPtySpawner;
#[cfg(not(unix))]
use super::process::unsupported_platform_name;
use super::shutdown::{
    ConstructionPermit, acquire_construction_permit, finish_construction_cleanup,
    spawn_process_cleanup,
};
use super::validation::{
    ChildPtyError, ChildPtyExit, ChildPtyOptions, ChildPtyPoll, ChildPtySnapshot, ChildPtyState,
    ChildPtyStopReason, MAX_CHILD_PTY_DIAGNOSTICS,
};
#[cfg(test)]
use super::{TEST_CONSTRUCTION_SERIAL_HELD, hold_test_construction_serial};

static NEXT_CHILD_PTY_IDENTITY: AtomicU64 = AtomicU64::new(1);

pub(super) enum ChildPtyEvent {
    Output(Vec<u8>),
    ReaderClosed,
    ReaderFailed(io::ErrorKind),
    Exited(ChildPtyExit),
    ProcessFailed(io::ErrorKind),
}

/// Owns one bounded child PTY process and its isolated parser/model.
#[expect(
    clippy::struct_excessive_bools,
    reason = "The owner tracks independent lifecycle, reader, child, and input state."
)]
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct ChildPty {
    pub(super) identity: u64,
    pub(super) options: ChildPtyOptions,
    pub(super) parser: ChildVtParser,
    pub(super) model: ChildVtModel,
    pub(super) receiver: Option<Receiver<ChildPtyEvent>>,
    pub(super) reader_task: Option<JoinHandle<()>>,
    pub(super) reader_wake: Option<thread::Thread>,
    pub(super) reader_control: Option<Arc<dyn ChildPtyReaderControl>>,
    pub(super) waiter_task: Option<JoinHandle<()>>,
    pub(super) writer: Option<Box<dyn Write + Send>>,
    pub(super) resizer: Option<Box<dyn ChildPtyResizer>>,
    pub(super) killer: Option<Box<dyn ChildPtyKiller>>,
    pub(super) cancelled: Arc<AtomicBool>,
    pub(super) reader_active: Arc<AtomicBool>,
    pub(super) child_active: Arc<AtomicBool>,
    pub(super) exit_slot: Arc<std::sync::Mutex<Option<ChildPtyExit>>>,
    pub(super) backpressured: Arc<AtomicBool>,
    pub(super) buffered_output_bytes: Arc<AtomicUsize>,
    pub(super) state: ChildPtyState,
    pub(super) stop_reason: Option<ChildPtyStopReason>,
    pub(super) exit: Option<ChildPtyExit>,
    pub(super) error: Option<ChildPtyError>,
    pub(super) output_bytes: usize,
    pub(super) diagnostics: usize,
    pub(super) last_diagnostic: Option<ChildVtDiagnostic>,
    pub(super) reader_closed: bool,
    pub(super) close_requested: bool,
    pub(super) input_pending: Vec<u8>,
    pub(super) input_backpressured: bool,
    pub(super) input_poisoned: bool,
}

impl ChildPty {
    /// Open a native child PTY on the current platform.
    ///
    /// On Windows, ConPTY is intentionally not guessed or emulated by this
    /// boundary; callers receive [`ChildPtyError::UnsupportedPlatform`] before
    /// any PTY or child ownership is established.
    ///
    /// # Errors
    ///
    /// Returns a validation, platform, PTY, or process-spawn error.
    pub fn spawn(options: ChildPtyOptions) -> Result<Self, ChildPtyError> {
        #[cfg(unix)]
        {
            let spawner = PosixChildPtySpawner;
            Self::spawn_with(options, &spawner)
        }
        #[cfg(not(unix))]
        {
            let _ = options;
            Err(ChildPtyError::UnsupportedPlatform {
                platform: unsupported_platform_name(),
                capability: "POSIX PTY (ConPTY is not admitted)",
            })
        }
    }

    /// Open a child PTY through an injected backend.
    ///
    /// This is the deterministic seam for hosts that own a PTY primitive and
    /// for tests that need to exercise lifecycle transitions without a real
    /// process.
    ///
    /// # Errors
    ///
    /// Returns a validation, backend, parser, model, or task-spawn error.
    pub fn spawn_with<S: ChildPtySpawner + ?Sized>(
        options: ChildPtyOptions,
        spawner: &S,
    ) -> Result<Self, ChildPtyError> {
        #[cfg(test)]
        let _test_serial = TEST_CONSTRUCTION_SERIAL_HELD
            .with(|held| if held.get() { None } else { Some(hold_test_construction_serial()) });
        options.validate()?;
        let parser = ChildVtParser::with_limits(options.parser_limits)
            .map_err(ChildPtyError::ParserConfiguration)?;
        let model = ChildVtModel::with_limits(
            usize::from(options.size.columns),
            usize::from(options.size.rows),
            options.model_limits,
        )
        .map_err(ChildPtyError::ModelConfiguration)?;
        let mut permit = acquire_construction_permit()?;
        let parts = spawner.spawn(&options.command, options.size)?;
        Self::from_parts(options, parser, model, parts, &mut permit)
    }

    #[expect(
        clippy::too_many_lines,
        reason = "Resource acquisition keeps the reader and waiter ownership paths together."
    )]
    fn from_parts(
        options: ChildPtyOptions,
        parser: ChildVtParser,
        model: ChildVtModel,
        parts: ChildPtyParts,
        permit: &mut ConstructionPermit,
    ) -> Result<Self, ChildPtyError> {
        let ChildPtyParts { reader, writer, process } = parts;
        let reader_interrupt = reader.control();
        let resizer = process.resizer();
        let killer = process.killer();
        let channel_capacity =
            options.limits.max_buffered_output_bytes.div_ceil(options.limits.max_read_bytes).max(1);
        let (sender, receiver) = mpsc::sync_channel(channel_capacity);
        let cancelled = Arc::new(AtomicBool::new(false));
        let reader_active = Arc::new(AtomicBool::new(true));
        let child_active = Arc::new(AtomicBool::new(true));
        let exit_slot = Arc::new(std::sync::Mutex::new(None));
        let backpressured = Arc::new(AtomicBool::new(false));
        let buffered_output_bytes = Arc::new(AtomicUsize::new(0));

        let process_slot = Arc::new(std::sync::Mutex::new(Some(process)));
        let waiter_sender = sender.clone();
        let waiter_slot = Arc::clone(&process_slot);
        let waiter_active = Arc::clone(&child_active);
        let waiter_exit_slot = Arc::clone(&exit_slot);
        let Ok(waiter_task) = spawn_child_pty_task("sytui-child-pty-wait", move || {
            let process = waiter_slot.lock().ok().and_then(|mut slot| slot.take());
            let Some(mut process) = process else {
                waiter_active.store(false, Ordering::Release);
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the receiver may already be gone; its side owns the outcome"
                )]
                let _ =
                    waiter_sender.send(ChildPtyEvent::ProcessFailed(io::ErrorKind::InvalidData));
                return;
            };
            let event = loop {
                match process.try_wait() {
                    Ok(Some(exit)) => {
                        {
                            let mut slot = waiter_exit_slot
                                .lock()
                                .unwrap_or_else(std::sync::PoisonError::into_inner);
                            *slot = Some(exit);
                        };
                        break ChildPtyEvent::Exited(exit);
                    }
                    Ok(None) => thread::park_timeout(CHILD_PTY_POLL_INTERVAL),
                    Err(error) => break ChildPtyEvent::ProcessFailed(error.kind()),
                }
            };
            waiter_active.store(false, Ordering::Release);
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the receiver may already be gone; its side owns the outcome"
            )]
            let _ = waiter_sender.send(event);
        }) else {
            let process = match process_slot.lock() {
                Ok(mut slot) => slot.take(),
                Err(poisoned) => poisoned.into_inner().take(),
            }
            .ok_or(ChildPtyError::Cleanup("process-slot"))?;
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = process.killer().kill();
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = spawn_process_cleanup(process, "waiter-task", permit);
            return Err(ChildPtyError::Cleanup("waiter-task"));
        };

        let reader_control = ReaderControl {
            sender,
            cancelled: Arc::clone(&cancelled),
            reader_active: Arc::clone(&reader_active),
            backpressured: Arc::clone(&backpressured),
            buffered_output_bytes: Arc::clone(&buffered_output_bytes),
            maximum_buffered_output_bytes: options.limits.max_buffered_output_bytes,
        };
        let read_bytes = options.limits.max_read_bytes;
        let Ok(reader_task) = spawn_child_pty_task("sytui-child-pty-read", move || {
            read_child_pty(reader, &reader_control, read_bytes);
        }) else {
            cancelled.store(true, Ordering::Release);
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the child may already have exited; cleanup is best effort"
            )]
            let _ = killer.kill();
            drop(receiver);
            drop(writer);
            #[expect(
                clippy::let_underscore_must_use,
                reason = "best-effort cleanup; the entry may already be gone and no caller can act on a failure"
            )]
            let _ = finish_construction_cleanup(waiter_task, "reader-task", permit);
            return Err(ChildPtyError::Cleanup("reader-task"));
        };
        let reader_wake = Some(reader_task.thread().clone());

        Ok(Self {
            identity: NEXT_CHILD_PTY_IDENTITY.fetch_add(1, Ordering::Relaxed),
            options,
            parser,
            model,
            receiver: Some(receiver),
            reader_task: Some(reader_task),
            reader_wake,
            reader_control: Some(reader_interrupt),
            waiter_task: Some(waiter_task),
            writer: Some(writer),
            resizer: Some(resizer),
            killer: Some(killer),
            cancelled,
            reader_active,
            child_active,
            exit_slot,
            backpressured,
            buffered_output_bytes,
            state: ChildPtyState::Running,
            stop_reason: None,
            exit: None,
            error: None,
            output_bytes: 0,
            diagnostics: 0,
            last_diagnostic: None,
            reader_closed: false,
            close_requested: false,
            input_pending: Vec::new(),
            input_backpressured: false,
            input_poisoned: false,
        })
    }

    /// Return the current child lifecycle snapshot.
    #[must_use]
    pub fn snapshot(&self) -> ChildPtySnapshot {
        ChildPtySnapshot {
            state: self.state,
            size: self.options.size,
            output_bytes: self.output_bytes,
            buffered_output_bytes: self.buffered_output_bytes.load(Ordering::Acquire),
            backpressured: self.backpressured.load(Ordering::Acquire),
            reader_active: self.reader_active.load(Ordering::Acquire),
            child_active: self.child_active.load(Ordering::Acquire),
            cleanup_pending: self.cleanup_pending(),
            stop_reason: self.stop_reason,
            exit: self.exit,
            error: self.error,
            diagnostics: self.diagnostics,
            parser_state: self.parser.state(),
            parser_pending_bytes: self.parser.pending_len(),
            input_pending_bytes: self.input_pending.len(),
            input_backpressured: self.input_backpressured,
            input_poisoned: self.input_poisoned,
        }
    }

    /// Return the isolated child VT parser.
    #[must_use]
    pub const fn parser(&self) -> &ChildVtParser {
        &self.parser
    }

    /// Return the isolated child VT model.
    #[must_use]
    pub const fn model(&self) -> &ChildVtModel {
        &self.model
    }

    /// Return a detached frame of the isolated child model.
    #[must_use]
    pub fn frame(&self) -> ChildVtCellFrame {
        self.model.frame()
    }

    /// Return the authoritative child PTY dimensions.
    #[must_use]
    pub const fn size(&self) -> TerminalSize {
        self.options.size
    }

    pub(crate) const fn identity(&self) -> u64 {
        self.identity
    }

    /// Return the number of parser diagnostics observed by this owner.
    #[must_use]
    pub const fn diagnostic_count(&self) -> usize {
        self.diagnostics
    }

    /// Return the most recent parser diagnostic, if one was observed.
    #[must_use]
    pub const fn last_diagnostic(&self) -> Option<ChildVtDiagnostic> {
        self.last_diagnostic
    }

    /// Consume currently available reader/process events without blocking.
    ///
    /// # Errors
    ///
    /// Returns a parser-model, output-limit, task, or cleanup error. The
    /// owner still transitions to a terminal failed state before returning.
    pub fn poll(&mut self) -> Result<ChildPtyPoll, ChildPtyError> {
        if self.receiver.is_none() {
            self.finish_pending_cleanup()?;
            return Ok(ChildPtyPoll { state: self.state, ..ChildPtyPoll::default() });
        }
        let mut progress = ChildPtyPoll { state: self.state, ..ChildPtyPoll::default() };
        loop {
            let event = self.receiver.as_ref().map(Receiver::try_recv);
            let Some(event) = event else { break };
            match event {
                Ok(event) => {
                    progress.events = progress.events.saturating_add(1);
                    self.handle_event(event, &mut progress)?;
                }
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.reader_closed = true;
                    if self.exit.is_none() {
                        let error = ChildPtyError::EventChannelClosed;
                        #[expect(
                            clippy::let_underscore_must_use,
                            reason = "the original error is reported; a cleanup error is secondary"
                        )]
                        let _ = self.fail_and_cleanup(error);
                        return Err(error);
                    }
                    break;
                }
            }
        }
        self.finish_if_ready()?;
        progress.state = self.state;
        Ok(progress)
    }

    /// Block while consuming child events until the child and reader finish.
    ///
    /// # Errors
    ///
    /// Returns the first parser-model, output-limit, task, or cleanup error.
    pub fn wait(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        loop {
            if self.receiver.is_none() {
                self.finish_pending_cleanup()?;
                return Ok(self.snapshot());
            }
            self.poll()?;
            if !self.snapshot().cleanup_pending {
                return Ok(self.snapshot());
            }
            let event = match self.receiver.as_ref() {
                Some(receiver) => receiver.recv(),
                None => return Ok(self.snapshot()),
            };
            if let Ok(event) = event {
                let mut progress = ChildPtyPoll::default();
                self.handle_event(event, &mut progress)?;
                self.finish_if_ready()?;
            } else {
                self.reader_closed = true;
                let error = ChildPtyError::EventChannelClosed;
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the original error is reported; a cleanup error is secondary"
                )]
                let _ = self.fail_and_cleanup(error);
                return Err(error);
            }
        }
    }

    /// Stop the child and synchronously release its PTY/task ownership.
    ///
    /// # Errors
    ///
    /// Returns a termination or task-cleanup error while still releasing all
    /// resources that can be released safely.
    pub fn cancel(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        if self.state == ChildPtyState::Closed && !self.cleanup_pending() {
            return Ok(self.snapshot());
        }
        if self.receiver.is_none() {
            self.finish_pending_cleanup()?;
            if !self.cleanup_pending() {
                return Ok(self.snapshot());
            }
        }
        self.stop_reason = Some(ChildPtyStopReason::Cancelled);
        self.state = ChildPtyState::Stopping;
        if let Err(error) = self.terminate_resources(true) {
            self.state = ChildPtyState::Failed;
            return Err(error);
        }
        if self.error.is_none() {
            self.state = ChildPtyState::Exited;
        } else {
            self.state = ChildPtyState::Failed;
        }
        Ok(self.snapshot())
    }

    /// Close the owner, stopping an active child first.
    ///
    /// # Errors
    ///
    /// Returns a termination or task-cleanup error while still finalizing the
    /// owner as closed.
    pub fn close(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        if self.state == ChildPtyState::Closed && !self.cleanup_pending() {
            return Ok(self.snapshot());
        }
        self.close_requested = true;
        if self.receiver.is_some() {
            self.stop_reason = Some(ChildPtyStopReason::Shutdown);
            self.state = ChildPtyState::Stopping;
            if let Err(error) = self.terminate_resources(true) {
                self.state = ChildPtyState::Closed;
                return Err(error);
            }
        } else {
            if let Err(error) = self.finish_pending_cleanup() {
                self.state = ChildPtyState::Closed;
                return Err(error);
            }
            if self.cleanup_pending() {
                self.stop_reason = Some(ChildPtyStopReason::Shutdown);
                self.state = ChildPtyState::Stopping;
                if let Err(error) = self.terminate_resources(true) {
                    self.state = ChildPtyState::Closed;
                    return Err(error);
                }
            }
        }
        self.state = ChildPtyState::Closed;
        Ok(self.snapshot())
    }

    /// Alias for [`Self::close`], useful for parent-shutdown hooks.
    ///
    /// # Errors
    ///
    /// Returns a termination or task-cleanup error while still finalizing the
    /// owner as closed.
    pub fn shutdown(&mut self) -> Result<ChildPtySnapshot, ChildPtyError> {
        self.close()
    }

    fn handle_event(
        &mut self,
        event: ChildPtyEvent,
        progress: &mut ChildPtyPoll,
    ) -> Result<(), ChildPtyError> {
        match event {
            ChildPtyEvent::Output(bytes) => {
                decrement_buffered(
                    &self.buffered_output_bytes,
                    bytes.len(),
                    self.reader_wake.as_ref(),
                );
                if self.state != ChildPtyState::Running {
                    return Ok(());
                }
                let actual = self.output_bytes.saturating_add(bytes.len());
                if actual > self.options.limits.max_output_bytes {
                    let error = ChildPtyError::OutputLimit {
                        actual,
                        maximum: self.options.limits.max_output_bytes,
                    };
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the original error is reported; a cleanup error is secondary"
                    )]
                    let _ = self.fail_and_cleanup(error);
                    return Err(error);
                }
                self.output_bytes = actual;
                let feed = self.parser.feed(&bytes);
                self.record_feed(&feed, progress);
                if let Err(error) = self.model.apply_feed(&feed) {
                    let error = ChildPtyError::Model(error);
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the original error is reported; a cleanup error is secondary"
                    )]
                    let _ = self.fail_and_cleanup(error);
                    return Err(error);
                }
            }
            ChildPtyEvent::ReaderClosed => {
                self.reader_closed = true;
                self.reader_active.store(false, Ordering::Release);
                let feed = self.parser.end_of_stream();
                self.record_feed(&feed, progress);
                if let Err(error) = self.model.apply_feed(&feed) {
                    let error = ChildPtyError::Model(error);
                    #[expect(
                        clippy::let_underscore_must_use,
                        reason = "the original error is reported; a cleanup error is secondary"
                    )]
                    let _ = self.fail_and_cleanup(error);
                    return Err(error);
                }
            }
            ChildPtyEvent::ReaderFailed(kind) => {
                self.reader_closed = true;
                let error = ChildPtyError::Read(kind);
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the original error is reported; a cleanup error is secondary"
                )]
                let _ = self.fail_and_cleanup(error);
                return Err(error);
            }
            ChildPtyEvent::Exited(exit) => {
                self.exit = Some(exit);
                self.child_active.store(false, Ordering::Release);
            }
            ChildPtyEvent::ProcessFailed(kind) => {
                let error = ChildPtyError::Process(kind);
                #[expect(
                    clippy::let_underscore_must_use,
                    reason = "the original error is reported; a cleanup error is secondary"
                )]
                let _ = self.fail_and_cleanup(error);
                return Err(error);
            }
        }
        Ok(())
    }

    fn record_feed(&mut self, feed: &ChildVtFeed, progress: &mut ChildPtyPoll) {
        progress.output_bytes = progress.output_bytes.saturating_add(feed.accepted_bytes);
        progress.operations = progress.operations.saturating_add(feed.operations.len());
        progress.diagnostics = progress.diagnostics.saturating_add(feed.diagnostics.len());
        self.diagnostics =
            self.diagnostics.saturating_add(feed.diagnostics.len()).min(MAX_CHILD_PTY_DIAGNOSTICS);
        self.last_diagnostic = feed.diagnostics.last().copied();
    }

    fn finish_if_ready(&mut self) -> Result<(), ChildPtyError> {
        if self.exit.is_none() || !self.reader_closed || self.receiver.is_none() {
            return Ok(());
        }
        if self.error.is_none()
            && !self.stop_reason.is_some_and(|reason| reason == ChildPtyStopReason::Failed)
        {
            if let Some(exit) = self.exit {
                if !exit.success() {
                    self.error = Some(ChildPtyError::ProcessExit(exit));
                }
            }
        }
        let cleanup_error = self.terminate_resources(false).err();
        self.state = if self.close_requested {
            ChildPtyState::Closed
        } else if self.error.is_some() {
            ChildPtyState::Failed
        } else {
            ChildPtyState::Exited
        };
        cleanup_error.map_or(Ok(()), Err)
    }

    fn fail_and_cleanup(&mut self, error: ChildPtyError) -> Result<(), ChildPtyError> {
        if self.error.is_none() {
            self.error = Some(error);
        }
        self.stop_reason = Some(ChildPtyStopReason::Failed);
        self.state = ChildPtyState::Stopping;
        let result = self.terminate_resources(true);
        self.state = ChildPtyState::Failed;
        result
    }
}
