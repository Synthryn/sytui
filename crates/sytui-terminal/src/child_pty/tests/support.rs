use super::super::shutdown::{
    pending_construction_cleanup_len, prune_pending_construction_cleanup,
};
use super::super::*;
use crate::TerminalSize;
use std::collections::VecDeque;
use std::io::{self, Cursor, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Barrier, mpsc};
use std::thread;

#[derive(Clone)]
pub(crate) struct FakeProcess {
    pub(crate) exit: ChildPtyExit,
    pub(crate) killed: Arc<AtomicUsize>,
    pub(crate) reaped: Arc<AtomicBool>,
    pub(crate) release: Arc<AtomicBool>,
    pub(crate) wait_for_release: bool,
    pub(crate) kill_fails: bool,
    pub(crate) release_on_kill: bool,
}

impl FakeProcess {
    pub(crate) fn new(exit: ChildPtyExit) -> Self {
        Self {
            exit,
            killed: Arc::new(AtomicUsize::new(0)),
            reaped: Arc::new(AtomicBool::new(false)),
            release: Arc::new(AtomicBool::new(true)),
            wait_for_release: false,
            kill_fails: false,
            release_on_kill: true,
        }
    }

    pub(crate) fn waiting(exit: ChildPtyExit, kill_fails: bool) -> Self {
        Self {
            exit,
            killed: Arc::new(AtomicUsize::new(0)),
            reaped: Arc::new(AtomicBool::new(false)),
            release: Arc::new(AtomicBool::new(false)),
            wait_for_release: true,
            kill_fails,
            release_on_kill: true,
        }
    }

    pub(crate) fn waiting_without_release(exit: ChildPtyExit, kill_fails: bool) -> Self {
        Self {
            exit,
            killed: Arc::new(AtomicUsize::new(0)),
            reaped: Arc::new(AtomicBool::new(false)),
            release: Arc::new(AtomicBool::new(false)),
            wait_for_release: true,
            kill_fails,
            release_on_kill: false,
        }
    }

    pub(crate) fn kill_count(&self) -> usize {
        self.killed.load(Ordering::Acquire)
    }

    pub(crate) fn reaped(&self) -> bool {
        self.reaped.load(Ordering::Acquire)
    }
}

impl ChildPtyProcess for FakeProcess {
    fn wait(&mut self) -> io::Result<ChildPtyExit> {
        while self.wait_for_release && !self.release.load(Ordering::Acquire) {
            thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
        }
        self.reaped.store(true, Ordering::Release);
        Ok(self.exit)
    }

    fn killer(&self) -> Box<dyn ChildPtyKiller> {
        Box::new(FakeKiller {
            killed: Arc::clone(&self.killed),
            release: Arc::clone(&self.release),
            kill_fails: self.kill_fails,
            release_on_kill: self.release_on_kill,
        })
    }
}

struct FakeKiller {
    killed: Arc<AtomicUsize>,
    release: Arc<AtomicBool>,
    kill_fails: bool,
    release_on_kill: bool,
}

impl ChildPtyKiller for FakeKiller {
    fn kill(&self) -> io::Result<()> {
        self.killed.fetch_add(1, Ordering::AcqRel);
        if self.release_on_kill {
            self.release.store(true, Ordering::Release);
        }
        if self.kill_fails {
            return Err(io::Error::from(io::ErrorKind::PermissionDenied));
        }
        Ok(())
    }
}

pub(crate) struct FakeSpawner {
    pub(crate) output: Vec<u8>,
    pub(crate) process: FakeProcess,
}

pub(crate) struct InputSpawner {
    pub(crate) writer: RecordingWriter,
    pub(crate) process: FakeProcess,
}

#[derive(Clone, Copy)]
pub(crate) enum ScriptedWrite {
    Accept(usize),
    Error(io::ErrorKind),
}

#[derive(Clone)]
pub(crate) struct ScriptedWriter {
    pub(crate) bytes: Arc<Mutex<Vec<u8>>>,
    pub(crate) actions: Arc<Mutex<VecDeque<ScriptedWrite>>>,
    pub(crate) flush_error: Option<io::ErrorKind>,
}

impl ScriptedWriter {
    pub(crate) fn new(
        bytes: Arc<Mutex<Vec<u8>>>,
        actions: Arc<Mutex<VecDeque<ScriptedWrite>>>,
        flush_error: Option<io::ErrorKind>,
    ) -> Self {
        Self { bytes, actions, flush_error }
    }
}

impl Write for ScriptedWriter {
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let action = self
            .actions
            .lock()
            .map_err(|_| io::Error::other("scripted writer lock poisoned"))?
            .pop_front()
            .unwrap_or(ScriptedWrite::Accept(buf.len()));
        match action {
            ScriptedWrite::Accept(maximum) => {
                let accepted = buf.len().min(maximum);
                self.bytes
                    .lock()
                    .map_err(|_| io::Error::other("scripted writer lock poisoned"))?
                    .extend_from_slice(&buf[..accepted]);
                Ok(accepted)
            }
            ScriptedWrite::Error(kind) => Err(io::Error::from(kind)),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        self.flush_error.map_or(Ok(()), |kind| Err(io::Error::from(kind)))
    }
}

pub(crate) struct ScriptedSpawner {
    pub(crate) writer: ScriptedWriter,
    pub(crate) process: FakeProcess,
}

impl ChildPtySpawner for ScriptedSpawner {
    fn spawn(
        &self,
        _command: &ChildPtyCommand,
        _size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        Ok(ChildPtyParts {
            reader: ChildPtyReader::nonblocking(WouldBlockReader),
            writer: Box::new(self.writer.clone()),
            process: Box::new(self.process.clone()),
        })
    }
}

impl ChildPtySpawner for InputSpawner {
    fn spawn(
        &self,
        _command: &ChildPtyCommand,
        _size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        Ok(ChildPtyParts {
            reader: ChildPtyReader::nonblocking(WouldBlockReader),
            writer: Box::new(self.writer.clone()),
            process: Box::new(self.process.clone()),
        })
    }
}

#[derive(Clone)]
pub(crate) struct RecordingWriter {
    pub(crate) bytes: Arc<Mutex<Vec<u8>>>,
    pub(crate) maximum_write: usize,
    pub(crate) blocked: Option<Arc<AtomicBool>>,
}

impl RecordingWriter {
    pub(crate) fn new(bytes: Arc<Mutex<Vec<u8>>>, maximum_write: usize) -> Self {
        Self { bytes, maximum_write, blocked: None }
    }

    pub(crate) fn blocked(bytes: Arc<Mutex<Vec<u8>>>, blocked: Arc<AtomicBool>) -> Self {
        Self { bytes, maximum_write: usize::MAX, blocked: Some(blocked) }
    }
}

impl Write for RecordingWriter {
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.blocked.as_ref().is_some_and(|blocked| blocked.load(Ordering::Acquire)) {
            return Err(io::Error::from(io::ErrorKind::WouldBlock));
        }
        let accepted = buf.len().min(self.maximum_write);
        self.bytes
            .lock()
            .map_err(|_| io::Error::other("recording writer lock poisoned"))?
            .extend_from_slice(&buf[..accepted]);
        Ok(accepted)
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl FakeSpawner {
    pub(crate) fn new(output: Vec<u8>, process: FakeProcess) -> Self {
        Self { output, process }
    }
}

impl ChildPtySpawner for FakeSpawner {
    fn spawn(
        &self,
        _command: &ChildPtyCommand,
        _size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        Ok(ChildPtyParts {
            reader: ChildPtyReader::nonblocking(Cursor::new(self.output.clone())),
            writer: Box::new(Cursor::new(Vec::new())),
            process: Box::new(self.process.clone()),
        })
    }
}

pub(crate) struct WouldBlockSpawner {
    pub(crate) process: FakeProcess,
}

pub(crate) struct SlowSpawner {
    pub(crate) entered: Arc<Barrier>,
    pub(crate) release: Arc<Barrier>,
    pub(crate) process: FakeProcess,
}

pub(crate) struct ReentrantSpawner {
    pub(crate) process: FakeProcess,
    pub(crate) nested_done: Arc<AtomicBool>,
}

impl ChildPtySpawner for WouldBlockSpawner {
    fn spawn(
        &self,
        _command: &ChildPtyCommand,
        _size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        Ok(ChildPtyParts {
            reader: ChildPtyReader::nonblocking(WouldBlockReader),
            writer: Box::new(Cursor::new(Vec::new())),
            process: Box::new(self.process.clone()),
        })
    }
}

impl ChildPtySpawner for SlowSpawner {
    fn spawn(
        &self,
        _command: &ChildPtyCommand,
        _size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        self.entered.wait();
        self.release.wait();
        Ok(ChildPtyParts {
            reader: ChildPtyReader::nonblocking(Cursor::new(Vec::new())),
            writer: Box::new(Cursor::new(Vec::new())),
            process: Box::new(self.process.clone()),
        })
    }
}

impl ChildPtySpawner for ReentrantSpawner {
    fn spawn(
        &self,
        _command: &ChildPtyCommand,
        _size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        let nested_done = Arc::clone(&self.nested_done);
        let nested_spawner = FakeSpawner::new(Vec::new(), self.process.clone());
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
            let result = ChildPty::spawn_with(
                ChildPtyOptions::new("fake", TerminalSize::new(12, 3)),
                &nested_spawner,
            )
            .and_then(|mut child| child.wait().map(|_| ()));
            nested_done.store(true, Ordering::Release);
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the peer may already have exited; the outcome is asserted elsewhere"
            )]
            let _ = sender.send(result);
        });
        match receiver.recv_timeout(Duration::from_millis(500)) {
            Ok(Ok(())) => {}
            Ok(Err(error)) => return Err(error),
            Err(_) => return Err(ChildPtyError::Cleanup("reentrant-spawner")),
        }
        Ok(ChildPtyParts {
            reader: ChildPtyReader::nonblocking(Cursor::new(Vec::new())),
            writer: Box::new(Cursor::new(Vec::new())),
            process: Box::new(self.process.clone()),
        })
    }
}

pub(crate) struct WouldBlockReader;

impl Read for WouldBlockReader {
    fn read(&mut self, _buffer: &mut [u8]) -> io::Result<usize> {
        Err(io::Error::from(io::ErrorKind::WouldBlock))
    }
}

pub(crate) fn blocked_child() -> (ChildPty, Arc<Barrier>, Arc<Barrier>, FakeProcess) {
    let options = ChildPtyOptions::new("fake", TerminalSize::new(12, 3));
    let entered = Arc::new(Barrier::new(2));
    let release = Arc::new(Barrier::new(2));
    let interrupted = Arc::new(AtomicBool::new(false));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = BlockingSpawner {
        entered: Arc::clone(&entered),
        release: Arc::clone(&release),
        interrupted: Arc::clone(&interrupted),
        process: process.clone(),
    };
    let child = ChildPty::spawn_with(options, &spawner).expect("blocked PTY spawn");
    (child, entered, release, process)
}

pub(crate) fn spawn_with_injected_task_failure(
    options: ChildPtyOptions,
    spawner: WouldBlockSpawner,
    failures: usize,
    process: &FakeProcess,
) -> ChildPtyError {
    spawn_with_injected_task_failures(options, spawner, failures, 0, process)
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "The injected spawner is borrowed by the construction call."
)]
pub(crate) fn spawn_with_injected_task_failures_current(
    options: ChildPtyOptions,
    spawner: WouldBlockSpawner,
    failures: usize,
    cleanup_failures: usize,
) -> ChildPtyError {
    fail_task_spawns_after(failures);
    fail_cleanup_task_spawns_after(cleanup_failures);
    match ChildPty::spawn_with(options, &spawner) {
        Ok(_) => panic!("injected task spawn must fail"),
        Err(error) => error,
    }
}

pub(crate) fn wait_for_pending_construction_cleanup(processes: &[FakeProcess]) {
    for _ in 0..128 {
        prune_pending_construction_cleanup();
        if pending_construction_cleanup_len() == 0 && processes.iter().all(FakeProcess::reaped) {
            return;
        }
        thread::park_timeout(CHILD_PTY_POLL_INTERVAL);
    }
    assert_eq!(pending_construction_cleanup_len(), 0);
    assert!(processes.iter().all(FakeProcess::reaped));
}

pub(crate) fn spawn_with_injected_task_failures(
    options: ChildPtyOptions,
    spawner: WouldBlockSpawner,
    failures: usize,
    cleanup_failures: usize,
    process: &FakeProcess,
) -> ChildPtyError {
    let (sender, receiver) = mpsc::channel();
    let task = thread::spawn(move || {
        TEST_CONSTRUCTION_SERIAL_HELD.with(|held| held.set(true));
        fail_task_spawns_after(failures);
        fail_cleanup_task_spawns_after(cleanup_failures);
        let result = ChildPty::spawn_with(options, &spawner).map(|_| ());
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the peer may already have exited; the outcome is asserted elsewhere"
        )]
        let _ = sender.send(result);
    });
    let result = receiver.recv_timeout(Duration::from_secs(5));
    if result.is_err() {
        process.release.store(true, Ordering::Release);
    }
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the peer may already have exited; the outcome is asserted elsewhere"
    )]
    let _ = task.join();
    match result {
        Ok(Ok(())) => panic!("injected task spawn must fail"),
        Ok(Err(error)) => error,
        Err(error) => panic!("injected task spawn did not return: {error}"),
    }
}

pub(crate) fn bounded_cleanup<T: Send + 'static>(
    release: &Barrier,
    operation: impl FnOnce() -> T + Send + 'static,
) -> T {
    let (sender, receiver) = mpsc::channel();
    let task = thread::spawn(move || {
        #[expect(
            clippy::let_underscore_must_use,
            reason = "the peer may already have exited; the outcome is asserted elsewhere"
        )]
        let _ = sender.send(operation());
    });
    match receiver.recv_timeout(Duration::from_secs(1)) {
        Ok(result) => {
            task.join().expect("bounded child operation task");
            result
        }
        Err(error) => {
            release.wait();
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the peer may already have exited; the outcome is asserted elsewhere"
            )]
            let _ = task.join();
            panic!("child cleanup did not complete within its bound: {error}");
        }
    }
}

pub(crate) struct BlockingSpawner {
    pub(crate) entered: Arc<Barrier>,
    pub(crate) release: Arc<Barrier>,
    pub(crate) interrupted: Arc<AtomicBool>,
    pub(crate) process: FakeProcess,
}

impl ChildPtySpawner for BlockingSpawner {
    fn spawn(
        &self,
        _command: &ChildPtyCommand,
        _size: TerminalSize,
    ) -> Result<ChildPtyParts, ChildPtyError> {
        let control = Arc::new(BlockingReaderControl {
            release: Arc::clone(&self.release),
            interrupted: Arc::clone(&self.interrupted),
        });
        let reader = ChildPtyReader::with_control(
            BlockingReader {
                entered: Arc::clone(&self.entered),
                release: Arc::clone(&self.release),
                interrupted: Arc::clone(&self.interrupted),
            },
            control,
        );
        Ok(ChildPtyParts {
            reader,
            writer: Box::new(Cursor::new(Vec::new())),
            process: Box::new(self.process.clone()),
        })
    }
}

pub(crate) struct BlockingReader {
    pub(crate) entered: Arc<Barrier>,
    pub(crate) release: Arc<Barrier>,
    pub(crate) interrupted: Arc<AtomicBool>,
}

impl Read for BlockingReader {
    fn read(&mut self, _buffer: &mut [u8]) -> io::Result<usize> {
        self.entered.wait();
        self.release.wait();
        if self.interrupted.load(Ordering::Acquire) {
            Ok(0)
        } else {
            Err(io::Error::from(io::ErrorKind::WouldBlock))
        }
    }
}

pub(crate) struct BlockingReaderControl {
    pub(crate) release: Arc<Barrier>,
    pub(crate) interrupted: Arc<AtomicBool>,
}

impl ChildPtyReaderControl for BlockingReaderControl {
    fn interrupt(&self) {
        self.interrupted.store(true, Ordering::Release);
        self.release.wait();
    }
}
