//! Injected terminal IO and platform used when another host owns process stdio.

use std::collections::VecDeque;
use std::io::{self, Write};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};

use sytui_terminal::{
    PhysicalTerminalPlatform, PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError,
    TerminalPlatform, TerminalSize,
};

use crate::{BindingError, BindingResult};

#[derive(Debug)]
pub(super) struct InjectedTerminalBuffer {
    output: VecDeque<u8>,
    maximum_output: usize,
    /// Bytes held until they are taken.
    capacity: usize,
    closed: bool,
    #[cfg(test)]
    output_delay_hook: Option<Arc<OutputDelayHook>>,
    #[cfg(test)]
    write_results: VecDeque<Result<usize, TerminalIoError>>,
    /// The most bytes a write takes, and the clock on which it takes ten milliseconds.
    #[cfg(test)]
    pace: Option<(usize, super::runtime::RuntimeKittyClock)>,
}

#[derive(Clone, Debug)]
pub(super) struct InjectedTerminalIo {
    buffer: Arc<Mutex<InjectedTerminalBuffer>>,
}

impl InjectedTerminalIo {
    pub(super) fn new(maximum_output: usize) -> Self {
        Self {
            buffer: Arc::new(Mutex::new(InjectedTerminalBuffer {
                output: VecDeque::new(),
                maximum_output,
                capacity: maximum_output,
                closed: false,
                #[cfg(test)]
                output_delay_hook: None,
                #[cfg(test)]
                write_results: VecDeque::new(),
                #[cfg(test)]
                pace: None,
            })),
        }
    }

    #[cfg(test)]
    pub(super) fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        crate::lock::lock(&self.buffer).output_delay_hook = Some(hook);
    }

    pub(super) fn maximum_output(&self) -> BindingResult<usize> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        Ok(buffer.maximum_output)
    }

    /// Take in any number of bytes, as a terminal does that reads on while it is written to.
    #[cfg(test)]
    pub(super) fn read_on(&self) {
        crate::lock::lock(&self.buffer).capacity = usize::MAX;
    }

    /// Take at most `bytes` with each write, which takes ten milliseconds on `clock`.
    #[cfg(test)]
    pub(super) fn read_slowly(&self, bytes: usize, clock: super::runtime::RuntimeKittyClock) {
        crate::lock::lock(&self.buffer).pace = Some((bytes, clock));
    }

    #[cfg(test)]
    pub(super) fn forget_write_results(&self) {
        crate::lock::lock(&self.buffer).write_results.clear();
    }

    #[cfg(test)]
    pub(super) fn queue_write_result(&self, result: Result<usize, TerminalIoError>) {
        crate::lock::lock(&self.buffer).write_results.push_back(result);
    }

    pub(super) fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
        let mut buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        if buffer.closed {
            return Err(BindingError::invalid_state("injected native terminal is closed"));
        }
        let count = maximum.min(buffer.output.len());
        Ok(buffer.output.drain(..count).collect())
    }

    pub(super) fn close(&self) -> BindingResult<()> {
        let mut buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        buffer.closed = true;
        Ok(())
    }
}

impl TerminalIo for InjectedTerminalIo {
    fn read(&mut self, _bytes: &mut [u8]) -> Result<usize, TerminalIoError> {
        let state = self.buffer.lock().map_err(|_| TerminalIoError::Failed)?;
        if state.closed { Err(TerminalIoError::Closed) } else { Err(TerminalIoError::WouldBlock) }
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let mut buffer = self.buffer.lock().map_err(|_| TerminalIoError::Failed)?;
        if buffer.closed {
            return Err(TerminalIoError::Closed);
        }
        #[cfg(test)]
        if let Some(hook) = buffer.output_delay_hook.as_ref() {
            hook.record(bytes);
            hook.wait_if_armed();
        }
        #[cfg(test)]
        if let Some(result) = buffer.write_results.pop_front() {
            let count = result?;
            if count > bytes.len() {
                buffer.output.extend(bytes.iter().copied());
                return Ok(count);
            }
            if count > buffer.capacity.saturating_sub(buffer.output.len()) {
                return Err(TerminalIoError::WouldBlock);
            }
            buffer.output.extend(bytes.iter().take(count).copied());
            return Ok(count);
        }
        #[cfg(test)]
        let bytes = buffer.pace.as_ref().map_or(bytes, |(most, clock)| {
            clock.set_for_test(clock.now_ms() + 10);
            &bytes[..bytes.len().min(*most)]
        });
        if bytes.len() > buffer.capacity.saturating_sub(buffer.output.len()) {
            return Err(TerminalIoError::WouldBlock);
        }
        buffer.output.extend(bytes.iter().copied());
        Ok(bytes.len())
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        let buffer = self.buffer.lock().map_err(|_| TerminalIoError::Failed)?;
        if buffer.closed { Err(TerminalIoError::Closed) } else { Ok(()) }
    }
}

#[derive(Debug)]
pub(super) struct InjectedTerminalPlatformState {
    size: TerminalSize,
    closed: bool,
}

#[derive(Clone, Debug)]
pub(super) struct InjectedTerminalPlatform {
    state: Arc<Mutex<InjectedTerminalPlatformState>>,
}

impl InjectedTerminalPlatform {
    pub(super) fn new(columns: u16, rows: u16) -> Self {
        Self {
            state: Arc::new(Mutex::new(InjectedTerminalPlatformState {
                size: TerminalSize::new(columns, rows),
                closed: false,
            })),
        }
    }

    pub(super) fn set_size(&self, size: TerminalSize) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("injected terminal platform lock is poisoned"))?;
        state.size = size;
        Ok(())
    }

    pub(super) fn close(&self) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("injected terminal platform lock is poisoned"))?;
        state.closed = true;
        Ok(())
    }
}

impl TerminalPlatform for InjectedTerminalPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        // An injected stream is never probed, so it must not claim physical terminal support.
        TerminalCapabilities::unavailable()
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        let state = self.state.lock().map_err(|_| PlatformError::Failed)?;
        if state.closed { Err(PlatformError::Failed) } else { Ok(state.size) }
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        Ok(())
    }

    fn enter_alternate_screen(&mut self) -> Result<&'static [u8], PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        Ok(())
    }
}

/// How long a terminal takes nothing at all before it counts as stopped. One that is only slow
/// takes a part of a frame far more often.
const STOPPED_AFTER: std::time::Duration = std::time::Duration::from_millis(500);

/// Told `true` again and again while a write waits for a terminal that has stopped reading, and
/// `false` once it reads again. Runs on the thread that writes.
pub(crate) type OutputWatch = Box<dyn FnMut(bool) + Send>;

// Frame writes use a separate descriptor so a stalled write cannot hold the
// platform adapter's mode/restoration mutex.
pub(super) struct DirectPhysicalIo {
    output: std::fs::File,
    /// The host waits for the session to open, so nothing may wait for the terminal until it has:
    /// what a full terminal does not take is held, write by write, and goes out ahead of the next.
    opening: AtomicBool,
    held: VecDeque<Vec<u8>>,
    /// The terminal has the start of the first held write.
    held_begun: bool,
    /// The terminal has taken a byte.
    reached: bool,
    /// How long the terminal has taken nothing of the write under way.
    stopped_for: std::time::Duration,
    watch: Mutex<Option<OutputWatch>>,
    #[cfg(test)]
    output_delay_hook: Arc<Mutex<Option<Arc<OutputDelayHook>>>>,
}

impl DirectPhysicalIo {
    pub(super) fn new() -> Result<Self, io::Error> {
        #[cfg(unix)]
        let output = open_physical_tty_output()?;
        #[cfg(windows)]
        let output = std::fs::OpenOptions::new().write(true).open("CONOUT$")?;
        #[cfg(not(any(unix, windows)))]
        let output = {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "direct physical output is unsupported on this platform",
            ));
        };
        Ok(Self {
            output,
            opening: AtomicBool::new(true),
            held: VecDeque::new(),
            held_begun: false,
            reached: false,
            stopped_for: std::time::Duration::ZERO,
            watch: Mutex::new(None),
            #[cfg(test)]
            output_delay_hook: Arc::new(Mutex::new(None)),
        })
    }

    /// From now on a full terminal refuses writes, and the caller waits for it. `watch` is told
    /// when it has stopped reading.
    pub(super) fn finish_opening(&self, watch: OutputWatch) {
        self.opening.store(false, Ordering::Release);
        *crate::lock::lock(&self.watch) = Some(watch);
    }

    /// The terminal refused a write for `waited` more. A write to a Windows console waits by itself.
    #[cfg(unix)]
    fn note_refusal(&mut self, waited: std::time::Duration) {
        self.stopped_for = self.stopped_for.saturating_add(waited);
        if self.stopped_for >= STOPPED_AFTER {
            self.tell_watch(true);
        }
    }

    fn note_progress(&mut self) {
        let waited = std::mem::take(&mut self.stopped_for);
        if waited >= STOPPED_AFTER {
            self.tell_watch(false);
        }
    }

    fn tell_watch(&mut self, stopped: bool) {
        if let Some(watch) = crate::lock::lock(&self.watch).as_mut() {
            watch(stopped);
        }
    }

    fn send(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        #[cfg(test)]
        self.wait_for_output_release(bytes)?;
        let sent = self.output.write(bytes).map_err(|error| terminal_io_error(&error))?;
        if sent > 0 {
            self.reached = true;
            self.note_progress();
        }
        Ok(sent)
    }

    fn send_held(&mut self) -> Result<(), TerminalIoError> {
        while let Some(mut first) = self.held.pop_front() {
            let sent = self.send(&first);
            let taken = *sent.as_ref().unwrap_or(&0);
            if taken < first.len() {
                first.drain(..taken);
                self.held.push_front(first);
                self.held_begun |= taken > 0;
                return sent.and(Err(TerminalIoError::WouldBlock));
            }
            self.held_begun = false;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        *crate::lock::lock(&self.output_delay_hook) = Some(hook);
    }

    #[cfg(test)]
    fn wait_for_output_release(&self, bytes: &[u8]) -> Result<(), TerminalIoError> {
        let hook = crate::lock::lock(&self.output_delay_hook).clone();
        if let Some(hook) = hook {
            hook.record(bytes);
            hook.wait_if_armed();
            if hook.stalled.load(std::sync::atomic::Ordering::Acquire) {
                return Err(TerminalIoError::WouldBlock);
            }
        }
        Ok(())
    }
}

#[cfg(unix)]
fn same_tty_device(left: &rustix::fs::Stat, right: &rustix::fs::Stat) -> bool {
    use rustix::fs::FileType;

    FileType::from_raw_mode(left.st_mode).is_char_device()
        && FileType::from_raw_mode(right.st_mode).is_char_device()
        && left.st_dev == right.st_dev
        && left.st_ino == right.st_ino
        && left.st_rdev == right.st_rdev
}

#[cfg(target_os = "linux")]
fn verify_linux_pty_slave(
    tty_name: &std::ffi::CStr,
    identity: &rustix::fs::Stat,
    filesystem: &rustix::fs::StatFs,
) -> io::Result<()> {
    use rustix::fs::{FileType, makedev};

    const DEVPTS_SUPER_MAGIC: rustix::fs::FsWord = 0x1cd1;
    const UNIX98_PTY_SLAVE_MAJOR: u32 = 136;
    const UNIX98_PTY_INDEX_LIMIT: u32 = 1 << 20;

    let Some(index) = tty_name.to_bytes().strip_prefix(b"/dev/pts/") else {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "physical stdout is not a numbered devpts slave",
        ));
    };
    if index.is_empty()
        || (index.len() > 1 && index[0] == b'0')
        || index.iter().any(|byte| !byte.is_ascii_digit())
    {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "physical stdout is not a numbered devpts slave",
        ));
    }
    let index = std::str::from_utf8(index)
        .ok()
        .and_then(|index| index.parse::<u32>().ok())
        .ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::Unsupported,
                "physical stdout is not a numbered devpts slave",
            )
        })?;
    if index >= UNIX98_PTY_INDEX_LIMIT {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "physical stdout is not a numbered devpts slave",
        ));
    }

    if filesystem.f_type != DEVPTS_SUPER_MAGIC
        || !FileType::from_raw_mode(identity.st_mode).is_char_device()
        || identity.st_rdev != makedev(UNIX98_PTY_SLAVE_MAJOR, index)
    {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "physical stdout device is not the matching devpts slave",
        ));
    }

    Ok(())
}

#[cfg(unix)]
fn open_physical_tty_output() -> io::Result<std::fs::File> {
    open_nonblocking_tty_output(&rustix::stdio::stdout())
}

#[cfg(unix)]
fn open_nonblocking_tty_output(stdout: &impl rustix::fd::AsFd) -> io::Result<std::fs::File> {
    use rustix::fs::{AtFlags, FileType, Mode, OFlags, fcntl_getfl, fstat, openat, statat};
    use rustix::termios::ttyname;

    let stdout_fd = stdout.as_fd();
    let stdout_identity = fstat(stdout_fd)?;
    if !FileType::from_raw_mode(stdout_identity.st_mode).is_char_device() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "physical stdout is not a character device",
        ));
    }

    let tty_name = ttyname(stdout_fd, Vec::new())?;
    if tty_name.as_bytes() == b"/dev/tty" {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "physical stdout resolved to the controlling-terminal proxy",
        ));
    }
    #[cfg(target_os = "linux")]
    verify_linux_pty_slave(&tty_name, &stdout_identity, &rustix::fs::fstatfs(stdout_fd)?)?;
    let path_before = statat(rustix::fs::CWD, tty_name.as_c_str(), AtFlags::SYMLINK_NOFOLLOW)?;
    if !same_tty_device(&stdout_identity, &path_before) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "physical stdout terminal identity changed while resolving its path",
        ));
    }

    let output = openat(
        rustix::fs::CWD,
        tty_name.as_c_str(),
        OFlags::WRONLY | OFlags::NONBLOCK | OFlags::NOCTTY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )?;
    let output_identity = fstat(&output)?;
    let path_after = statat(rustix::fs::CWD, tty_name.as_c_str(), AtFlags::SYMLINK_NOFOLLOW)?;
    if !same_tty_device(&stdout_identity, &output_identity)
        || !same_tty_device(&stdout_identity, &path_after)
        || !fcntl_getfl(&output)?.contains(OFlags::NONBLOCK)
    {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "physical stdout terminal identity or nonblocking mode could not be verified",
        ));
    }
    #[cfg(target_os = "linux")]
    verify_linux_pty_slave(&tty_name, &output_identity, &rustix::fs::fstatfs(&output)?)?;

    Ok(std::fs::File::from(output))
}

fn terminal_io_error(error: &io::Error) -> TerminalIoError {
    if error.kind() == io::ErrorKind::WouldBlock {
        TerminalIoError::WouldBlock
    } else {
        TerminalIoError::Failed
    }
}

impl TerminalIo for DirectPhysicalIo {
    fn read(&mut self, _bytes: &mut [u8]) -> Result<usize, TerminalIoError> {
        Err(TerminalIoError::WouldBlock)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let sent = self.send_held().and_then(|()| self.send(bytes));
        if !self.opening.load(Ordering::Acquire) {
            return sent;
        }
        let taken = match sent {
            Ok(taken) => taken,
            Err(TerminalIoError::WouldBlock) => 0,
            Err(error) => return Err(error),
        };
        if taken < bytes.len() {
            self.held_begun |= taken > 0;
            self.held.push_back(bytes[taken..].to_vec());
        }
        Ok(bytes.len())
    }

    fn discard_held(&mut self) -> bool {
        let unreached = !self.held.is_empty() && !self.reached;
        self.held.truncate(usize::from(self.held_begun));
        unreached
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        self.output.flush().map_err(|error| terminal_io_error(&error))
    }

    #[cfg(unix)]
    fn wait_writable(&mut self, timeout: std::time::Duration) -> bool {
        use rustix::event::{PollFd, PollFlags, Timespec, poll};

        let waited = timeout;
        let timeout = Timespec {
            tv_sec: i64::try_from(timeout.as_secs()).unwrap_or(i64::MAX),
            tv_nsec: timeout.subsec_nanos().into(),
        };
        let mut descriptors = [PollFd::new(&self.output, PollFlags::OUT)];
        // A descriptor poll cannot watch, an interrupted wait, and any other failure fall back
        // to the caller's fixed pause; a hang-up is left for the next write to report.
        match poll(&mut descriptors, Some(&timeout)) {
            Ok(0) => {
                self.note_refusal(waited);
                true
            }
            Ok(_) => !descriptors[0].revents().contains(PollFlags::NVAL),
            Err(_) => false,
        }
    }
}

#[derive(Clone)]
pub(super) struct PhysicalSessionPlatform {
    platform: Arc<Mutex<Option<PhysicalTerminalPlatform>>>,
    vt_controls_allowed: bool,
}

impl PhysicalSessionPlatform {
    pub(super) fn new(platform: PhysicalTerminalPlatform, vt_controls_allowed: bool) -> Self {
        Self { platform: Arc::new(Mutex::new(Some(platform))), vt_controls_allowed }
    }

    pub(super) fn release(&self) {
        // The worker is quiescent and the restoration owner returned modes to
        // baseline, so the writer no longer needs the lease handle.
        *crate::lock::lock(&self.platform) = None;
    }

    pub(super) fn with_platform<T>(
        &self,
        operation: impl FnOnce(&mut PhysicalTerminalPlatform) -> Result<T, PlatformError>,
    ) -> Result<T, PlatformError> {
        let mut platform = self.platform.lock().map_err(|_| PlatformError::Failed)?;
        let platform = platform.as_mut().ok_or(PlatformError::Unsupported)?;
        operation(platform)
    }
}

impl TerminalPlatform for PhysicalSessionPlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        let mut capabilities = crate::lock::lock(&self.platform)
            .as_ref()
            .map_or_else(TerminalCapabilities::unavailable, TerminalPlatform::capabilities);
        // Environment evidence leaves the alternate screen unknown. A native owner that
        // already writes VT cursor and graphics controls to this terminal owns the screen
        // too, so it takes the alternate screen and restores the primary one on release,
        // as the host-owned writer does for the same interactive TTY.
        if self.vt_controls_allowed && capabilities.raw_mode {
            capabilities.alternate_screen = true;
        }
        capabilities
    }

    fn size(&self) -> Result<TerminalSize, PlatformError> {
        self.with_platform(|platform| platform.size())
    }

    fn enable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.with_platform(TerminalPlatform::enable_raw_mode)
    }

    fn disable_raw_mode(&mut self) -> Result<(), PlatformError> {
        self.with_platform(TerminalPlatform::disable_raw_mode)
    }

    fn enter_alternate_screen(&mut self) -> Result<&'static [u8], PlatformError> {
        self.with_platform(TerminalPlatform::enter_alternate_screen)
    }

    fn forget_alternate_screen(&mut self) {
        if let Some(platform) = crate::lock::lock(&self.platform).as_mut() {
            platform.forget_alternate_screen();
        }
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.with_platform(TerminalPlatform::leave_alternate_screen)
    }

    fn expect_replies_within(&mut self, window: std::time::Duration) {
        if let Some(platform) = crate::lock::lock(&self.platform).as_mut() {
            platform.expect_replies_within(window);
        }
    }

    fn ask_closing_question(&mut self, earlier: usize) {
        if let Some(platform) = crate::lock::lock(&self.platform).as_mut() {
            platform.ask_closing_question(earlier);
        }
    }

    fn hung_up(&self) -> bool {
        crate::lock::lock(&self.platform).as_ref().is_some_and(TerminalPlatform::hung_up)
    }

    fn set_control_write_window(&mut self, window: Option<std::time::Duration>) {
        if let Some(platform) = crate::lock::lock(&self.platform).as_mut() {
            platform.set_control_write_window(window);
        }
    }
}

/// Test-only gate used to prove that restoration starts only after worker
/// quiescence.
#[cfg(test)]
pub(crate) struct RestorationHook {
    pub(crate) armed: std::sync::atomic::AtomicBool,
    pub(crate) requested: std::sync::atomic::AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
    pub(crate) completed: std::sync::atomic::AtomicBool,
}

/// Test-only gate that stalls output so disposal ordering can be observed.
#[cfg(test)]
#[derive(Debug)]
pub(crate) struct OutputDelayHook {
    pub(crate) armed: std::sync::atomic::AtomicBool,
    pub(crate) entered: Arc<std::sync::Barrier>,
    pub(crate) release: Arc<std::sync::Barrier>,
    /// The terminal takes no byte while this is set.
    pub(crate) stalled: std::sync::atomic::AtomicBool,
    transcript: Mutex<Vec<Vec<u8>>>,
}

#[cfg(test)]
impl OutputDelayHook {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: std::sync::atomic::AtomicBool::new(true),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
            stalled: std::sync::atomic::AtomicBool::new(false),
            transcript: Mutex::new(Vec::new()),
        })
    }

    fn record(&self, bytes: &[u8]) {
        crate::lock::lock(&self.transcript).push(bytes.to_vec());
    }

    pub(crate) fn transcript(&self) -> Vec<Vec<u8>> {
        self.transcript.lock().map_or_else(|_| Vec::new(), |transcript| transcript.clone())
    }

    pub(crate) fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[cfg(test)]
impl RestorationHook {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: std::sync::atomic::AtomicBool::new(true),
            requested: std::sync::atomic::AtomicBool::new(false),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
            completed: std::sync::atomic::AtomicBool::new(false),
        })
    }

    pub(crate) fn wait_if_armed(&self) {
        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[cfg(all(test, unix))]
mod direct_physical_tests;
