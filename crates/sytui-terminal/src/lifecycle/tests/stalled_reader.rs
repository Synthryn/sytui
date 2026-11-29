//! A real nonblocking socket whose reader stalls: setup writes wait for it and deliver.

use std::io::{Read, Write};
use std::os::unix::net::UnixStream;
use std::sync::mpsc::{RecvTimeoutError, channel};
use std::time::Duration;

use rustix::event::{PollFd, PollFlags, Timespec, poll};

use super::*;

/// Terminal byte IO over a nonblocking socket, the way a PTY master that nobody reads behaves.
struct SocketIo(UnixStream);

impl crate::TerminalIo for SocketIo {
    fn read(&mut self, _buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        Err(TerminalIoError::WouldBlock)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        self.0.write(bytes).map_err(|error| {
            if error.kind() == std::io::ErrorKind::WouldBlock {
                TerminalIoError::WouldBlock
            } else {
                TerminalIoError::Failed
            }
        })
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        Ok(())
    }

    fn wait_writable(&mut self, timeout: Duration) -> bool {
        let timeout = Timespec {
            tv_sec: i64::try_from(timeout.as_secs()).unwrap_or(i64::MAX),
            tv_nsec: timeout.subsec_nanos().into(),
        };
        let mut descriptors = [PollFd::new(&self.0, PollFlags::OUT)];
        poll(&mut descriptors, Some(&timeout)).is_ok()
    }
}

const LEASE: &[u8] = b"\x1b[?1003h\x1b[?1006h\x1b[?2004h\x1b[=1;1u";

#[test]
fn a_mouse_lease_waits_out_a_reader_that_stalled_and_is_delivered() -> std::io::Result<()> {
    let (writer, mut reader) = UnixStream::pair()?;
    writer.set_nonblocking(true)?;
    let mut fill_io = SocketIo(writer.try_clone()?);
    let mut filled = 0;
    while let Ok(count) = crate::TerminalIo::write(&mut fill_io, &[b'x'; 4096]) {
        filled += count;
    }
    assert!(filled > 0, "the socket must be full before the lease");

    let (outcome_tx, outcome_rx) = channel();
    let worker = std::thread::spawn(move || {
        let mut session = TerminalSession::open(SocketIo(writer), FakeTerminalPlatform::default())
            .expect("fake platform opens");
        outcome_tx.send(session.acquire_mouse_mode_lease()).expect("the test is listening");
        // Returned, not dropped here: dropping restores the modes, which would write more bytes.
        session
    });

    // The reader is away: the lease neither fails nor completes.
    assert_eq!(outcome_rx.recv_timeout(Duration::from_millis(200)), Err(RecvTimeoutError::Timeout));

    // The reader returns and drains everything, filler first.
    reader.set_read_timeout(Some(Duration::from_secs(10)))?;
    let mut received = Vec::new();
    let mut chunk = [0_u8; 8192];
    while !received.ends_with(LEASE) {
        let count = reader.read(&mut chunk)?;
        assert!(count > 0, "the stream ended before the lease arrived");
        received.extend_from_slice(&chunk[..count]);
    }

    assert_eq!(outcome_rx.recv_timeout(Duration::from_secs(10)), Ok(Ok(())));
    assert_eq!(received.len(), filled + LEASE.len());
    let session = worker.join().expect("the lease worker does not panic");
    drop(session);
    Ok(())
}
