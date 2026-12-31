//! A writer for a pipe that has no non-blocking mode.

use std::io::{self, Write};
use std::sync::mpsc::{self, SyncSender, TrySendError};

use super::io::spawn_child_pty_task;

/// The most one queue entry holds.
const CHUNK_BYTES: usize = 4 * 1024;
/// Entries that wait for a pipe that takes none.
const QUEUED_CHUNKS: usize = 16;

/// Hands bytes to a thread that writes them, and answers `WouldBlock` when too many wait.
///
/// The thread ends, and closes its pipe, once this is dropped and the queue is written, or as soon
/// as the other end of the pipe is gone.
pub(super) struct QueuedWriter {
    sender: SyncSender<Vec<u8>>,
}

impl QueuedWriter {
    pub(super) fn new(mut pipe: impl Write + Send + 'static) -> io::Result<Self> {
        let (sender, receiver) = mpsc::sync_channel::<Vec<u8>>(QUEUED_CHUNKS);
        // The handle is not kept: the thread ends by itself, as described above.
        drop(spawn_child_pty_task("sytui-child-pty-write", move || {
            for chunk in receiver {
                if pipe.write_all(&chunk).is_err() {
                    break;
                }
            }
        })?);
        Ok(Self { sender })
    }
}

impl Write for QueuedWriter {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let chunk = &bytes[..bytes.len().min(CHUNK_BYTES)];
        match self.sender.try_send(chunk.to_vec()) {
            Ok(()) => Ok(chunk.len()),
            Err(TrySendError::Full(_)) => Err(io::Error::from(io::ErrorKind::WouldBlock)),
            Err(TrySendError::Disconnected(_)) => Err(io::Error::from(io::ErrorKind::BrokenPipe)),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
