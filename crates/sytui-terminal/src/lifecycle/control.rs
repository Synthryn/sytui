//! Bounded writes of terminal controls to a terminal that may drain slowly or not at all.

use super::model::{ControlWriteError, TerminalSession, retry_deadline, wait_for_write_retry};
use crate::{TerminalIo, TerminalIoError, TerminalPlatform};

impl<IO, PLATFORM> TerminalSession<IO, PLATFORM>
where
    IO: TerminalIo,
    PLATFORM: TerminalPlatform,
{
    /// Sets how long one setup control write (taking a mouse lease, synchronized output or a
    /// hidden cursor) waits while the terminal does not drain. Progress renews the wait; `0`
    /// makes a stalled write fail at once. The flag from [`Self::set_control_cancel`] ends the
    /// wait immediately.
    /// Releasing and restoring wait only after [`Self::set_cleanup_retry_deadline_ms`].
    pub fn set_control_retry_deadline_ms(&mut self, milliseconds: u64) {
        self.control_retry_deadline_ms = milliseconds;
    }

    /// Makes release and restore controls wait for a slow terminal too; `0` makes them fail at
    /// once. While the session runs they wait like setup controls. Once the flag from
    /// [`Self::set_control_cancel`] is raised they get this window instead, renewed by every
    /// drained byte, so a slow terminal is still restored and a stopped one does not hold the
    /// exit. The platform's mode controls get the same window. A cleanup control that runs out of
    /// time, or [`Self::report_output_stalled`], returns later controls to the short bound.
    pub fn set_cleanup_retry_deadline_ms(&mut self, milliseconds: u64) {
        self.cleanup_retry_deadline_ms = milliseconds;
        let window = (milliseconds > 0).then(|| std::time::Duration::from_millis(milliseconds));
        self.platform.set_control_write_window(window);
    }

    /// Leaving raw mode first waits up to `window` for replies that are still on the way.
    pub fn expect_replies_within(&mut self, window: std::time::Duration) {
        self.platform.expect_replies_within(window);
    }

    /// Leaving raw mode next waits for the answer to one last status question, after those to
    /// `earlier` ones.
    pub fn ask_closing_question(&mut self, earlier: usize) {
        self.platform.ask_closing_question(earlier);
    }

    /// Records that the terminal stopped draining, so restoring it stays bounded.
    pub fn report_output_stalled(&mut self) {
        self.set_cleanup_retry_deadline_ms(0);
    }

    /// Shares the flag that ends a waiting setup control write; raised on disposal.
    pub fn set_control_cancel(&mut self, cancel: std::sync::Arc<std::sync::atomic::AtomicBool>) {
        self.control_cancel = cancel;
    }

    pub(super) fn write_control(&mut self, bytes: &[u8]) -> Result<(), ControlWriteError> {
        self.write_control_for(bytes, false)
    }

    pub(super) fn write_control_for(
        &mut self,
        bytes: &[u8],
        wait: bool,
    ) -> Result<(), ControlWriteError> {
        let patient = !wait && self.cleanup_retry_deadline_ms > 0;
        let mut wait_ms = if wait || patient { self.control_retry_deadline_ms } else { 0 };
        let mut closing = false;
        let mut offset = 0;
        let mut deadline = retry_deadline(wait_ms);
        while offset < bytes.len() {
            let written = match self.io.write(&bytes[offset..]) {
                Ok(written) => written,
                Err(TerminalIoError::WouldBlock) => 0,
                Err(error) => return Err(ControlWriteError { error, accepted: offset }),
            };
            if written == 0 {
                // A stalled reader is not a failure: wait for it, bounded by the deadline and,
                // unless this is cleanup, by disposal.
                let disposing = self.control_cancel.load(std::sync::atomic::Ordering::Acquire);
                if patient && disposing && !closing {
                    closing = true;
                    wait_ms = self.cleanup_retry_deadline_ms;
                    deadline = retry_deadline(wait_ms);
                }
                let cancelled = disposing && !patient;
                if !cancelled && wait_for_write_retry(&mut self.io, deadline) {
                    continue;
                }
                if !cancelled && wait_ms > 0 {
                    self.report_output_stalled();
                }
                return Err(ControlWriteError {
                    error: TerminalIoError::WouldBlock,
                    accepted: offset,
                });
            }
            let remaining = bytes.len() - offset;
            if written > remaining {
                self.output.observe(&bytes[offset..]);
                return Err(ControlWriteError {
                    error: TerminalIoError::Failed,
                    accepted: offset + remaining,
                });
            }
            self.output.observe(&bytes[offset..offset + written]);
            offset += written;
            deadline = retry_deadline(wait_ms);
        }
        self.flush_control(offset, wait_ms, patient)
    }

    fn flush_control(
        &mut self,
        accepted: usize,
        wait_ms: u64,
        patient: bool,
    ) -> Result<(), ControlWriteError> {
        let deadline = retry_deadline(wait_ms);
        loop {
            let cancelled =
                !patient && self.control_cancel.load(std::sync::atomic::Ordering::Acquire);
            match self.io.flush() {
                Err(TerminalIoError::WouldBlock)
                    if !cancelled && wait_for_write_retry(&mut self.io, deadline) => {}
                result => {
                    if !cancelled
                        && wait_ms > 0
                        && matches!(result, Err(TerminalIoError::WouldBlock))
                    {
                        self.report_output_stalled();
                    }
                    return result.map_err(|error| ControlWriteError { error, accepted });
                }
            }
        }
    }
}
