//! A writer thread that is descheduled inside the readiness wait is not a stalled terminal.

use std::time::Duration;

use super::*;

/// Output that is full once, then drains while the writing thread sleeps far past the window.
struct StarvedIo {
    full: bool,
    written: usize,
}

impl crate::TerminalIo for StarvedIo {
    fn read(&mut self, _buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        Err(TerminalIoError::WouldBlock)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        if self.full {
            return Err(TerminalIoError::WouldBlock);
        }
        self.written += bytes.len();
        Ok(bytes.len())
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        Ok(())
    }

    fn wait_writable(&mut self, _timeout: Duration) -> bool {
        super::super::model::pause(Duration::from_secs(5));
        self.full = false;
        true
    }
}

#[test]
fn a_thread_starved_inside_the_wait_retries_instead_of_failing() {
    let io = StarvedIo { full: true, written: 0 };
    let mut session =
        TerminalSession::open(io, FakeTerminalPlatform::default()).expect("fake platform opens");
    let policy = WritePolicy::new(8, 8).with_retry_deadline_ms(1_500);
    let receipt = session
        .write_frame_with_policy(b"abcdefgh", policy)
        .expect("the terminal drained; only this thread was late");
    assert_eq!(receipt.bytes, 8);
    session.close().expect("close after the frame drained");
}
