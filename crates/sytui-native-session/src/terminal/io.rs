use std::collections::VecDeque;
use std::io::{self, Write};
use std::sync::{Arc, Mutex};

use sytui_terminal::{
    PhysicalTerminalPlatform, PlatformError, TerminalCapabilities, TerminalIo, TerminalIoError,
    TerminalPlatform, TerminalSize,
};

use crate::{BindingError, BindingResult};

#[derive(Debug)]
pub(super) struct InjectedTerminalBuffer {
    input: VecDeque<u8>,
    output: VecDeque<u8>,
    maximum_output: usize,
    closed: bool,
    #[cfg(test)]
    output_delay_hook: Option<Arc<OutputDelayHook>>,
    #[cfg(test)]
    write_results: VecDeque<Result<usize, TerminalIoError>>,
}

#[derive(Clone, Debug)]
pub(super) struct InjectedTerminalIo {
    buffer: Arc<Mutex<InjectedTerminalBuffer>>,
}

impl InjectedTerminalIo {
    pub(super) fn new(maximum_output: usize) -> Self {
        Self {
            buffer: Arc::new(Mutex::new(InjectedTerminalBuffer {
                input: VecDeque::new(),
                output: VecDeque::new(),
                maximum_output,
                closed: false,
                #[cfg(test)]
                output_delay_hook: None,
                #[cfg(test)]
                write_results: VecDeque::new(),
            })),
        }
    }

    #[cfg(test)]
    pub(super) fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        {
            let mut buffer = crate::lock::lock(&self.buffer);
            buffer.output_delay_hook = Some(hook);
        }
    }

    pub(super) fn maximum_output(&self) -> BindingResult<usize> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        Ok(buffer.maximum_output)
    }

    #[cfg(test)]
    pub(super) fn queue_write_result(&self, result: Result<usize, TerminalIoError>) {
        {
            let mut buffer = crate::lock::lock(&self.buffer);
            buffer.write_results.push_back(result);
        }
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
        buffer.input.clear();
        Ok(())
    }
}

impl TerminalIo for InjectedTerminalIo {
    fn read(&mut self, bytes: &mut [u8]) -> Result<usize, TerminalIoError> {
        let mut buffer = self.buffer.lock().map_err(|_| TerminalIoError::Failed)?;
        if buffer.closed {
            return Err(TerminalIoError::Closed);
        }
        let count = bytes.len().min(buffer.input.len());
        if count == 0 {
            return Err(TerminalIoError::WouldBlock);
        }
        for slot in bytes.iter_mut().take(count) {
            if let Some(value) = buffer.input.pop_front() {
                *slot = value;
            }
        }
        Ok(count)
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
            if count > buffer.maximum_output.saturating_sub(buffer.output.len()) {
                return Err(TerminalIoError::WouldBlock);
            }
            buffer.output.extend(bytes.iter().take(count).copied());
            return Ok(count);
        }
        if bytes.len() > buffer.maximum_output.saturating_sub(buffer.output.len()) {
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
    capabilities: TerminalCapabilities,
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
                // The injected stream has no terminal probe. A host may
                // explicitly supply output evidence per commit, but this
                // boundary must never claim physical terminal support.
                capabilities: TerminalCapabilities::unavailable(),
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
        self.state
            .lock()
            .map_or_else(|_| TerminalCapabilities::unavailable(), |state| state.capabilities)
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

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        Err(PlatformError::Unsupported)
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        Ok(())
    }
}

// Frame writes use a separate descriptor so a stalled write cannot hold the
// platform adapter's mode/restoration mutex.
pub(super) enum DirectPhysicalOutput {
    File(std::fs::File),
}

pub(super) struct DirectPhysicalIo {
    output: DirectPhysicalOutput,
    #[cfg(test)]
    output_delay_hook: Arc<Mutex<Option<Arc<OutputDelayHook>>>>,
}

impl DirectPhysicalIo {
    pub(super) fn new() -> Result<Self, io::Error> {
        #[cfg(unix)]
        let output = DirectPhysicalOutput::File(open_physical_tty_output()?);
        #[cfg(windows)]
        let output =
            DirectPhysicalOutput::File(std::fs::OpenOptions::new().write(true).open("CONOUT$")?);
        #[cfg(not(any(unix, windows)))]
        let output = {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "direct physical output is unsupported on this platform",
            ));
        };
        Ok(Self {
            output,
            #[cfg(test)]
            output_delay_hook: Arc::new(Mutex::new(None)),
        })
    }

    #[cfg(test)]
    pub(super) fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        {
            let mut output_delay_hook = crate::lock::lock(&self.output_delay_hook);
            *output_delay_hook = Some(hook);
        }
    }

    #[cfg(test)]
    fn wait_for_output_release(&self, bytes: &[u8]) {
        let hook = {
            let hook = crate::lock::lock(&self.output_delay_hook);
            hook.clone()
        };
        if let Some(hook) = hook {
            hook.record(bytes);
            hook.wait_if_armed();
        }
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

impl TerminalIo for DirectPhysicalIo {
    fn read(&mut self, _bytes: &mut [u8]) -> Result<usize, TerminalIoError> {
        Err(TerminalIoError::WouldBlock)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        #[cfg(test)]
        self.wait_for_output_release(bytes);
        match &mut self.output {
            DirectPhysicalOutput::File(output) => output.write(bytes).map_err(|error| {
                if error.kind() == io::ErrorKind::WouldBlock {
                    TerminalIoError::WouldBlock
                } else {
                    TerminalIoError::Failed
                }
            }),
        }
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        match &mut self.output {
            DirectPhysicalOutput::File(output) => output.flush().map_err(|error| {
                if error.kind() == io::ErrorKind::WouldBlock {
                    TerminalIoError::WouldBlock
                } else {
                    TerminalIoError::Failed
                }
            }),
        }
    }

    #[cfg(unix)]
    fn wait_writable(&mut self, timeout: std::time::Duration) -> bool {
        use rustix::event::{PollFd, PollFlags, Timespec, poll};

        let DirectPhysicalOutput::File(output) = &self.output;
        let timeout = Timespec {
            tv_sec: i64::try_from(timeout.as_secs()).unwrap_or(i64::MAX),
            tv_nsec: timeout.subsec_nanos().into(),
        };
        let mut descriptors = [PollFd::new(output, PollFlags::OUT)];
        // A descriptor poll cannot watch, an interrupted wait, and any other failure fall back
        // to the caller's fixed pause; a hang-up is left for the next write to report.
        match poll(&mut descriptors, Some(&timeout)) {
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
        {
            let mut platform = crate::lock::lock(&self.platform);
            let _ = platform.take();
        }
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

    fn enter_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.with_platform(TerminalPlatform::enter_alternate_screen)
    }

    fn leave_alternate_screen(&mut self) -> Result<(), PlatformError> {
        self.with_platform(TerminalPlatform::leave_alternate_screen)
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
    transcript: Mutex<Vec<Vec<u8>>>,
}

#[cfg(test)]
impl OutputDelayHook {
    pub(crate) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: std::sync::atomic::AtomicBool::new(true),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
            transcript: Mutex::new(Vec::new()),
        })
    }

    fn record(&self, bytes: &[u8]) {
        {
            let mut transcript = crate::lock::lock(&self.transcript);
            transcript.push(bytes.to_vec());
        }
    }

    pub(crate) fn transcript(&self) -> Vec<Vec<u8>> {
        self.transcript.lock().map_or_else(|_| Vec::new(), |transcript| transcript.clone())
    }

    pub(crate) fn wait_if_armed(&self) {
        use std::sync::atomic::Ordering;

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
        use std::sync::atomic::Ordering;

        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[cfg(all(test, unix))]
mod direct_physical_tests {
    use super::{DirectPhysicalIo, DirectPhysicalOutput, same_tty_device};
    use std::fs::File;
    use std::io::Read;
    use std::process::{Child, Command, Stdio};
    use std::time::{Duration, Instant};
    use sytui_terminal::TerminalIo;

    const CHILD_MARKER: &str = "SYTUI_TEST_DIRECT_PHYSICAL_CHILD";
    const FRAME: &[u8] = b"SYTUI-1717-frame";

    #[test]
    fn direct_physical_output_uses_verified_nonblocking_tty()
    -> Result<(), Box<dyn std::error::Error>> {
        use rustix::fs::{Mode, OFlags, open};
        use rustix::pty::{OpenptFlags, grantpt, openpt, ptsname, unlockpt};

        let master = openpt(OpenptFlags::RDWR | OpenptFlags::NOCTTY)?;
        grantpt(&master)?;
        unlockpt(&master)?;
        let slave_name = ptsname(&master, Vec::new())?;
        let slave = File::from(open(&slave_name, OFlags::RDWR | OFlags::NOCTTY, Mode::empty())?);
        let child_stdout = slave.try_clone()?;
        let mut child = Command::new(std::env::current_exe()?)
            .args([
                "--exact",
                "terminal::io::direct_physical_tests::direct_physical_output_child",
                "--quiet",
            ])
            .env(CHILD_MARKER, "1")
            .stdin(Stdio::null())
            .stdout(Stdio::from(child_stdout))
            .stderr(Stdio::piped())
            .spawn()?;

        let status = wait_bounded(&mut child)?;
        let mut stderr = String::new();
        let mut child_stderr = child
            .stderr
            .take()
            .ok_or_else(|| std::io::Error::other("child stderr was not captured"))?;
        child_stderr.read_to_string(&mut stderr)?;
        assert!(status.success(), "PTY child failed: {stderr}");

        let mut master = File::from(master);
        let mut output = [0; 16 * 1024];
        let count = master.read(&mut output)?;
        assert!(
            output[..count].windows(FRAME.len()).any(|window| window == FRAME),
            "PTY output ({} bytes): {:?}",
            count,
            &output[..count.min(128)]
        );
        Ok(())
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "The test-only subprocess marker distinguishes this helper from the parent test."
    )]
    #[expect(
        clippy::exit,
        reason = "The helper exits before libtest writes to the deliberately full PTY."
    )]
    #[test]
    fn direct_physical_output_child() {
        if crate::config::test_variable(CHILD_MARKER).is_none() {
            return;
        }

        match verify_and_fill_tty_output() {
            Ok(()) => std::process::exit(0),
            Err(error) => {
                let message = format!("{error}\n");
                let _ = rustix::io::write(rustix::stdio::stderr(), message.as_bytes());
                std::process::exit(1);
            }
        }
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "This integration test measures real nonblocking PTY write latency."
    )]
    fn verify_and_fill_tty_output() -> Result<(), String> {
        use rustix::fs::{AtFlags, FileType, OFlags, fcntl_getfl, fstat, statat};
        use rustix::stdio::stdout;
        use rustix::termios::ttyname;

        let stdout_fd = stdout();
        let flags_before = fcntl_getfl(stdout_fd).map_err(|error| error.to_string())?;
        let stdout_identity = fstat(stdout_fd).map_err(|error| error.to_string())?;
        let tty_name = ttyname(stdout_fd, Vec::new()).map_err(|error| error.to_string())?;
        let path_identity = statat(rustix::fs::CWD, tty_name.as_c_str(), AtFlags::SYMLINK_NOFOLLOW)
            .map_err(|error| error.to_string())?;

        let mut output = DirectPhysicalIo::new().map_err(|error| error.to_string())?;
        if fcntl_getfl(stdout_fd).map_err(|error| error.to_string())? != flags_before {
            return Err("opening physical output changed stdout flags".to_owned());
        }
        let DirectPhysicalOutput::File(output_file) = &output.output;
        let output_flags = fcntl_getfl(output_file).map_err(|error| error.to_string())?;
        let output_identity = fstat(output_file).map_err(|error| error.to_string())?;
        if !output_flags.contains(OFlags::NONBLOCK)
            || FileType::from_raw_mode(path_identity.st_mode).is_symlink()
            || !same_tty_device(&stdout_identity, &path_identity)
            || !same_tty_device(&stdout_identity, &output_identity)
        {
            return Err("physical output tty identity or flags did not match".to_owned());
        }

        let written = output.write(FRAME).map_err(|error| format!("write frame: {error:?}"))?;
        if written != FRAME.len() {
            return Err("physical output did not write the complete frame".to_owned());
        }
        output.flush().map_err(|error| format!("flush frame: {error:?}"))?;

        #[cfg(target_os = "linux")]
        verify_linux_tty_proxies(&tty_name)
            .map_err(|error| format!("ttyname proxy validation: {error}"))?;

        let start = Instant::now();
        let mut total = 0;
        let chunk = [b'x'; 16 * 1024];
        loop {
            match output.write(&chunk) {
                Ok(0) => return Err("physical output made no progress".to_owned()),
                Ok(count) => {
                    total += count;
                    if total > 8 * 1024 * 1024 {
                        return Err("unread PTY output did not fill within the bound".to_owned());
                    }
                }
                Err(sytui_terminal::TerminalIoError::WouldBlock) => break,
                Err(error) => return Err(format!("filling PTY output: {error:?}")),
            }
        }
        if total == 0 || start.elapsed() > Duration::from_secs(1) {
            return Err("unread PTY output did not return WouldBlock promptly".to_owned());
        }
        Ok(())
    }

    #[cfg(target_os = "linux")]
    fn verify_linux_tty_proxies(tty_name: &std::ffi::CStr) -> Result<(), String> {
        use rustix::fs::{AtFlags, Mode, OFlags, open, statat, statfs};
        use rustix::process::{ioctl_tiocsctty, setsid};
        use rustix::stdio::stdout;
        use rustix::termios::ttyname;

        setsid().map_err(|error| error.to_string())?;
        ioctl_tiocsctty(stdout()).map_err(|error| error.to_string())?;
        let proxy = open(c"/dev/tty", OFlags::WRONLY | OFlags::NOCTTY, Mode::empty())
            .map_err(|error| error.to_string())?;
        let name = ttyname(&proxy, Vec::new()).map_err(|error| error.to_string())?;
        if name.as_bytes() != b"/dev/tty" {
            return Err(format!("expected /dev/tty proxy, got {name:?}"));
        }
        let error = match super::open_nonblocking_tty_output(&proxy) {
            Ok(_) => return Err("controlling-terminal proxy was accepted".to_owned()),
            Err(error) => error,
        };
        if error.kind() != std::io::ErrorKind::Unsupported
            || error.to_string() != "physical stdout resolved to the controlling-terminal proxy"
        {
            return Err(format!("unexpected proxy rejection: {error}"));
        }

        let ptmx_path = c"/dev/pts/ptmx";
        if super::verify_linux_pty_slave(
            ptmx_path,
            &statat(rustix::fs::CWD, ptmx_path, AtFlags::empty())
                .map_err(|error| error.to_string())?,
            &statfs(ptmx_path).map_err(|error| error.to_string())?,
        )
        .is_ok()
        {
            return Err("devpts ptmx clone path was accepted".to_owned());
        }

        let ptmx_metadata = statat(rustix::fs::CWD, c"/dev/pts/ptmx", AtFlags::empty())
            .map_err(|error| error.to_string())?;
        let ptmx_filesystem = statfs(c"/dev/pts/ptmx").map_err(|error| error.to_string())?;
        if super::verify_linux_pty_slave(tty_name, &ptmx_metadata, &ptmx_filesystem).is_ok() {
            return Err("devpts ptmx clone metadata passed under the numeric slave path".to_owned());
        }
        Ok(())
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "The subprocess timeout prevents a blocking PTY regression from hanging tests."
    )]
    fn wait_bounded(child: &mut Child) -> std::io::Result<std::process::ExitStatus> {
        let started = Instant::now();
        loop {
            if let Some(status) = child.try_wait()? {
                return Ok(status);
            }
            if started.elapsed() >= Duration::from_secs(4) {
                let _ = child.kill();
                let _ = child.wait();
                return Err(std::io::Error::new(
                    std::io::ErrorKind::TimedOut,
                    "PTY child did not finish with bounded output",
                ));
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}
