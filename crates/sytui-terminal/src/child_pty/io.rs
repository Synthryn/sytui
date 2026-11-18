//! Reader, writer and process traits for the child PTY, with bounded input and resize.

use std::io::{self, Read, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{SyncSender, TrySendError};
use std::thread::{self, JoinHandle};

use crate::TerminalSize;

use super::CHILD_PTY_POLL_INTERVAL;
#[cfg(test)]
use super::TASK_SPAWN_FAILURES_REMAINING;
use super::lifecycle::{ChildPty, ChildPtyEvent};
use super::validation::{
    ChildPtyCommand, ChildPtyError, ChildPtyExit, ChildPtyState, MAX_CHILD_PTY_INPUT_BYTES,
    MAX_CHILD_PTY_INTERRUPTED_WRITES,
};

/// Control contract supplied by a PTY backend for interrupting its reader.
pub trait ChildPtyReaderControl: Send + Sync {
    /// Interrupt a read that may currently be blocked.
    ///
    /// The implementation must wake the reader and return once the wakeup has
    /// been issued. It must not depend on the owner joining the reader task;
    /// cleanup waits for that task only after requesting this interruption.
    fn interrupt(&self);
}

struct NoopReaderControl;

impl ChildPtyReaderControl for NoopReaderControl {
    fn interrupt(&self) {}
}

/// A child PTY reader with an explicit cancellation/wakeup contract.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct ChildPtyReader {
    reader: Box<dyn Read + Send>,
    control: Arc<dyn ChildPtyReaderControl>,
}

impl ChildPtyReader {
    /// Wrap a reader that is guaranteed not to block after cancellation.
    ///
    /// Cancellation is supplied by the owner task flag and reader-thread
    /// wakeup. Use [`Self::with_control`] when the reader can block in
    /// [`Read::read`].
    #[must_use]
    pub fn nonblocking(reader: impl Read + Send + 'static) -> Self {
        Self { reader: Box::new(reader), control: Arc::new(NoopReaderControl) }
    }

    /// Wrap a reader with a control handle that interrupts blocked reads.
    ///
    /// The control handle is part of the reader's ownership contract. It must
    /// make an active [`Read::read`] return and must not require the reader
    /// task to be joined before returning.
    #[must_use]
    pub fn with_control(
        reader: impl Read + Send + 'static,
        control: Arc<dyn ChildPtyReaderControl>,
    ) -> Self {
        Self { reader: Box::new(reader), control }
    }

    pub(super) fn control(&self) -> Arc<dyn ChildPtyReaderControl> {
        Arc::clone(&self.control)
    }
}

impl Read for ChildPtyReader {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.reader.read(buf)
    }
}

/// A reader/writer/process bundle supplied by a PTY backend.
#[expect(
    missing_debug_implementations,
    reason = "a field holds a trait object or foreign handle without Debug"
)]
pub struct ChildPtyParts {
    /// Reader carrying the required interruption contract.
    pub reader: ChildPtyReader,
    /// PTY master writer retained until owner cleanup.
    pub writer: Box<dyn Write + Send>,
    /// Child process wait handle.
    pub process: Box<dyn ChildPtyProcess>,
}

/// Process operations needed by the bounded child PTY owner.
pub trait ChildPtyProcess: Send {
    /// Poll for a completed and reaped child.
    ///
    /// The default implementation preserves compatibility for injected
    /// blocking process seams; native implementations should override it.
    ///
    /// # Errors
    ///
    /// Returns the underlying process-wait error.
    fn try_wait(&mut self) -> io::Result<Option<ChildPtyExit>> {
        self.wait().map(Some)
    }

    /// Wait for and reap the child process.
    ///
    /// # Errors
    ///
    /// Returns the underlying process-wait error.
    fn wait(&mut self) -> io::Result<ChildPtyExit>;
    /// Return a signal handle that can be used while `wait` runs elsewhere.
    fn killer(&self) -> Box<dyn ChildPtyKiller>;
    /// Return a PTY resize handle that remains valid while `wait` runs elsewhere.
    fn resizer(&self) -> Box<dyn ChildPtyResizer> {
        Box::new(UnavailableChildPtyResizer)
    }
}

/// Concurrent child termination operation.
pub trait ChildPtyKiller: Send + Sync {
    /// Terminate the child process or process group.
    ///
    /// # Errors
    ///
    /// Returns the underlying termination error.
    fn kill(&self) -> io::Result<()>;
}

/// Platform operation used to update the child PTY window size.
pub trait ChildPtyResizer: Send + Sync {
    /// Apply rows and columns to the child PTY.
    ///
    /// # Errors
    ///
    /// Returns the underlying platform error when the PTY cannot be resized.
    fn resize(&self, size: TerminalSize) -> io::Result<()>;
}

struct UnavailableChildPtyResizer;

impl ChildPtyResizer for UnavailableChildPtyResizer {
    fn resize(&self, _size: TerminalSize) -> io::Result<()> {
        Err(io::Error::from(io::ErrorKind::Unsupported))
    }
}

/// Injectable PTY backend used by deterministic tests and host adapters.
pub trait ChildPtySpawner: Send + Sync {
    /// Open one PTY, attach the direct command, and return owned resources.
    ///
    /// # Errors
    ///
    /// Returns a platform or process-spawn error.
    fn spawn(
        &self,
        command: &ChildPtyCommand,
        size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError>;
}

pub(super) fn spawn_child_pty_task<F>(name: &'static str, task: F) -> io::Result<JoinHandle<()>>
where
    F: FnOnce() + Send + 'static,
{
    #[cfg(test)]
    if TASK_SPAWN_FAILURES_REMAINING.with(|remaining| {
        let count = remaining.get();
        if count == 0 {
            false
        } else {
            remaining.set(count - 1);
            count == 1
        }
    }) {
        return Err(io::Error::from(io::ErrorKind::WouldBlock));
    }
    thread::Builder::new().name(name.into()).spawn(task)
}

impl ChildPty {
    /// Return the number of input bytes retained for a retry.
    #[must_use]
    pub fn pending_input_bytes(&self) -> usize {
        self.input_pending.len()
    }

    /// Return whether an input failure permanently fences later records.
    #[must_use]
    pub const fn input_poisoned(&self) -> bool {
        self.input_poisoned
    }

    /// Write one bounded, already-encoded input record to the child PTY.
    ///
    /// A short or backpressured write retains its unwritten suffix and blocks
    /// later records until [`Self::drain_input`] succeeds. Unrecoverable
    /// mid-record and flush failures poison the input boundary so a caller
    /// cannot accidentally reorder bytes after an ambiguous write.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyError::Closed`] when the child is not live,
    /// [`ChildPtyError::InputLimit`] when the record is oversized, or
    /// [`ChildPtyError::Write`] when the PTY rejects a write or flush.
    pub(crate) fn write_input(&mut self, bytes: &[u8]) -> Result<usize, ChildPtyError> {
        self.ensure_live_input()?;
        if self.input_poisoned {
            return Err(ChildPtyError::InputPoisoned);
        }
        if !self.input_pending.is_empty() {
            return Err(ChildPtyError::InputBackpressure { pending: self.input_pending.len() });
        }
        if bytes.len() > MAX_CHILD_PTY_INPUT_BYTES {
            return Err(ChildPtyError::InputLimit {
                actual: bytes.len(),
                maximum: MAX_CHILD_PTY_INPUT_BYTES,
            });
        }
        if bytes.is_empty() {
            return Ok(0);
        }
        self.write_input_record(bytes)
    }

    /// Retry the retained suffix of a backpressured input record.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyError::InputBackpressure`] when the PTY still cannot
    /// accept the suffix, [`ChildPtyError::InputPoisoned`] after an
    /// unrecoverable earlier failure, or the same lifecycle/write errors as
    /// [`Self::write_input`].
    pub(crate) fn drain_input(&mut self) -> Result<usize, ChildPtyError> {
        self.ensure_live_input()?;
        if self.input_poisoned {
            return Err(ChildPtyError::InputPoisoned);
        }
        if self.input_pending.is_empty() {
            return Ok(0);
        }
        let pending = std::mem::take(&mut self.input_pending);
        self.write_input_record(&pending)
    }

    fn write_input_record(&mut self, bytes: &[u8]) -> Result<usize, ChildPtyError> {
        let Some(_) = self.writer.as_ref() else {
            return Err(ChildPtyError::Closed);
        };
        let mut offset = 0;
        let mut interrupted: usize = 0;
        while offset < bytes.len() {
            let remaining = bytes.len() - offset;
            let result = self.writer.as_mut().map(|writer| writer.write(&bytes[offset..]));
            let result = result.ok_or(ChildPtyError::Closed)?;
            match result {
                Ok(0) => {
                    self.input_backpressured = true;
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    return Err(ChildPtyError::Write(io::ErrorKind::WouldBlock));
                }
                Ok(written) if written <= remaining => {
                    offset += written;
                    interrupted = 0;
                }
                Ok(_) => {
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(io::ErrorKind::InvalidData));
                }
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {
                    interrupted = interrupted.saturating_add(1);
                    if interrupted <= MAX_CHILD_PTY_INTERRUPTED_WRITES {
                        continue;
                    }
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(io::ErrorKind::Interrupted));
                }
                Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                    self.input_backpressured = true;
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    return Err(ChildPtyError::Write(error.kind()));
                }
                Err(error) => {
                    self.input_pending.extend_from_slice(&bytes[offset..]);
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(error.kind()));
                }
            }
        }
        let mut interrupted: usize = 0;
        loop {
            let result = self.writer.as_mut().map(Write::flush).ok_or(ChildPtyError::Closed)?;
            match result {
                Ok(()) => break,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => {
                    interrupted = interrupted.saturating_add(1);
                    if interrupted <= MAX_CHILD_PTY_INTERRUPTED_WRITES {
                        continue;
                    }
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(io::ErrorKind::Interrupted));
                }
                Err(error) => {
                    self.input_backpressured = false;
                    self.input_poisoned = true;
                    return Err(ChildPtyError::Write(error.kind()));
                }
            }
        }
        self.input_backpressured = false;
        Ok(offset)
    }

    /// Resize the PTY and both nested child screens as one ordered update.
    ///
    /// The model validates the dimensions before the platform ioctl runs, so
    /// an invalid request cannot leave the PTY and its nested model divergent.
    ///
    /// # Errors
    ///
    /// Returns [`ChildPtyError::Closed`] when the child is not live,
    /// [`ChildPtyError::InvalidDimensions`] when the request exceeds model
    /// bounds, [`ChildPtyError::Resize`] when the PTY ioctl fails, or
    /// [`ChildPtyError::Model`] when the model rejects the update.
    pub(crate) fn resize(&mut self, size: TerminalSize) -> Result<TerminalSize, ChildPtyError> {
        self.ensure_live_input()?;
        if !size.is_valid()
            || usize::from(size.columns) > self.options.model_limits.max_columns
            || usize::from(size.rows) > self.options.model_limits.max_rows
        {
            return Err(ChildPtyError::InvalidDimensions(size));
        }
        if size == self.options.size {
            return Ok(size);
        }

        let mut model = self.model.clone();
        model
            .resize(usize::from(size.columns), usize::from(size.rows))
            .map_err(ChildPtyError::Model)?;
        let Some(resizer) = self.resizer.as_ref() else {
            return Err(ChildPtyError::Resize(io::ErrorKind::Unsupported));
        };
        resizer.resize(size).map_err(|error| ChildPtyError::Resize(error.kind()))?;
        self.model = model;
        self.options.size = size;
        Ok(size)
    }

    fn ensure_live_input(&self) -> Result<(), ChildPtyError> {
        if self.state != ChildPtyState::Running
            || !self.child_active.load(Ordering::Acquire)
            || self.reader_closed
        {
            return Err(ChildPtyError::Closed);
        }
        Ok(())
    }
}
pub(super) struct ReaderControl {
    pub(super) sender: SyncSender<ChildPtyEvent>,
    pub(super) cancelled: Arc<AtomicBool>,
    pub(super) reader_active: Arc<AtomicBool>,
    pub(super) backpressured: Arc<AtomicBool>,
    pub(super) buffered_output_bytes: Arc<AtomicUsize>,
    pub(super) maximum_buffered_output_bytes: usize,
}

pub(super) fn read_child_pty(
    mut reader: ChildPtyReader,
    control: &ReaderControl,
    read_bytes: usize,
) {
    let mut buffer = vec![0_u8; read_bytes];
    loop {
        if control.cancelled.load(Ordering::Acquire) {
            break;
        }
        match reader.read(&mut buffer) {
            Ok(0) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderClosed,
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
            Ok(count) if count <= buffer.len() => {
                let bytes = buffer[..count].to_vec();
                if !send_event(
                    &control.sender,
                    ChildPtyEvent::Output(bytes),
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    count,
                    control.maximum_buffered_output_bytes,
                ) {
                    break;
                }
            }
            Ok(_) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderFailed(io::ErrorKind::InvalidData),
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => {
                if !control.cancelled.load(Ordering::Acquire) {
                    thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
                }
            }
            Err(error) if pty_eof(&error) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderClosed,
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
            Err(error) => {
                let _ = send_event(
                    &control.sender,
                    ChildPtyEvent::ReaderFailed(error.kind()),
                    &control.cancelled,
                    &control.backpressured,
                    &control.buffered_output_bytes,
                    0,
                    control.maximum_buffered_output_bytes,
                );
                break;
            }
        }
    }
    control.reader_active.store(false, Ordering::Release);
}

fn send_event(
    sender: &SyncSender<ChildPtyEvent>,
    event: ChildPtyEvent,
    cancelled: &AtomicBool,
    backpressured: &AtomicBool,
    buffered_output_bytes: &AtomicUsize,
    output_bytes: usize,
    maximum_buffered_output_bytes: usize,
) -> bool {
    if output_bytes != 0
        && !reserve_buffered(
            buffered_output_bytes,
            output_bytes,
            maximum_buffered_output_bytes,
            cancelled,
            backpressured,
        )
    {
        return false;
    }
    match sender.try_send(event) {
        Ok(()) => {
            backpressured.store(false, Ordering::Release);
            true
        }
        Err(TrySendError::Disconnected(_)) => {
            release_buffered(buffered_output_bytes, output_bytes);
            false
        }
        Err(TrySendError::Full(event)) => {
            backpressured.store(true, Ordering::Release);
            if cancelled.load(Ordering::Acquire) {
                release_buffered(buffered_output_bytes, output_bytes);
                return false;
            }
            if sender.send(event).is_ok() {
                backpressured.store(false, Ordering::Release);
                true
            } else {
                release_buffered(buffered_output_bytes, output_bytes);
                false
            }
        }
    }
}

fn reserve_buffered(
    buffered: &AtomicUsize,
    amount: usize,
    maximum: usize,
    cancelled: &AtomicBool,
    backpressured: &AtomicBool,
) -> bool {
    if amount > maximum {
        return false;
    }
    loop {
        if cancelled.load(Ordering::Acquire) {
            return false;
        }
        let current = buffered.load(Ordering::Acquire);
        let Some(next) = current.checked_add(amount) else {
            return false;
        };
        if next > maximum {
            backpressured.store(true, Ordering::Release);
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
            continue;
        }
        if buffered.compare_exchange(current, next, Ordering::AcqRel, Ordering::Acquire).is_ok() {
            return true;
        }
    }
}

fn release_buffered(buffered: &AtomicUsize, amount: usize) {
    if amount == 0 {
        return;
    }
    let previous = buffered.fetch_sub(amount, Ordering::AcqRel);
    if previous < amount {
        buffered.store(0, Ordering::Release);
    }
}

pub(super) fn decrement_buffered(
    buffered: &AtomicUsize,
    amount: usize,
    reader_wake: Option<&thread::Thread>,
) {
    release_buffered(buffered, amount);
    if let Some(reader_wake) = reader_wake {
        reader_wake.unpark();
    }
}

#[cfg(unix)]
fn pty_eof(error: &io::Error) -> bool {
    error.raw_os_error() == Some(rustix::io::Errno::IO.raw_os_error())
}

#[cfg(not(unix))]
const fn pty_eof(_error: &io::Error) -> bool {
    false
}
