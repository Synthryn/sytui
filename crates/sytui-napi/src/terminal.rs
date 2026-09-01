//! Native terminal construction and ownership.
//!
//! A native session first attempts to open the process terminal through the
//! operating-system adapter supplied by `sytui-terminal`. Non-interactive
//! consumers use an explicit headless injected boundary instead; this keeps
//! packed tests deterministic without pretending that a pipe supports raw
//! mode, alternate screen, or terminal capabilities.

use std::collections::VecDeque;
use std::io::{self, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use sytui_terminal::{
    KittyFrameBridge, KittyFrameEnvelope, KittyFramePlan, KittyGraphicsCapabilities,
    PhysicalTerminal, PhysicalTerminalPlatform, PlatformError, SessionError, TerminalCapabilities,
    TerminalIo, TerminalIoError, TerminalPlatform, TerminalSession, TerminalSize,
    TerminalTextGeometryCapabilities, WritePolicy, WriteReceipt,
};

use crate::{BindingError, BindingResult};

/// Default viewport used before a headless host supplies a resize record.
pub(super) const DEFAULT_COLUMNS: u16 = 80;
pub(super) const DEFAULT_ROWS: u16 = 24;
/// Maximum bytes retained by a headless native output boundary by default.
pub(super) const DEFAULT_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy, Debug)]
pub(super) enum NativeTerminalMode {
    Physical,
    Headless,
}

#[derive(Debug)]
struct InjectedTerminalBuffer {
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
struct InjectedTerminalIo {
    buffer: Arc<Mutex<InjectedTerminalBuffer>>,
}

impl InjectedTerminalIo {
    fn new(maximum_output: usize) -> Self {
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
    fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        if let Ok(mut buffer) = self.buffer.lock() {
            buffer.output_delay_hook = Some(hook);
        }
    }

    fn maximum_output(&self) -> BindingResult<usize> {
        let buffer = self
            .buffer
            .lock()
            .map_err(|_| BindingError::internal("injected terminal buffer lock is poisoned"))?;
        Ok(buffer.maximum_output)
    }

    #[cfg(test)]
    fn queue_write_result(&self, result: Result<usize, TerminalIoError>) {
        if let Ok(mut buffer) = self.buffer.lock() {
            buffer.write_results.push_back(result);
        }
    }

    fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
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

    fn close(&self) -> BindingResult<()> {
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
struct InjectedTerminalPlatformState {
    capabilities: TerminalCapabilities,
    size: TerminalSize,
    closed: bool,
}

#[derive(Clone, Debug)]
struct InjectedTerminalPlatform {
    state: Arc<Mutex<InjectedTerminalPlatformState>>,
}

impl InjectedTerminalPlatform {
    fn new(columns: u16, rows: u16) -> Self {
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

    fn set_size(&self, size: TerminalSize) -> BindingResult<()> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("injected terminal platform lock is poisoned"))?;
        state.size = size;
        Ok(())
    }

    fn close(&self) -> BindingResult<()> {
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
enum DirectPhysicalOutput {
    File(std::fs::File),
}

struct DirectPhysicalIo {
    output: DirectPhysicalOutput,
    #[cfg(test)]
    output_delay_hook: Arc<Mutex<Option<Arc<OutputDelayHook>>>>,
}

impl DirectPhysicalIo {
    fn new() -> Result<Self, io::Error> {
        #[cfg(unix)]
        let output = std::fs::OpenOptions::new().write(true).open("/dev/stdout")?;
        #[cfg(windows)]
        let output = std::fs::OpenOptions::new().write(true).open("CONOUT$")?;
        #[cfg(not(any(unix, windows)))]
        let output = return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "direct physical output is unsupported on this platform",
        ));
        Ok(Self {
            output: DirectPhysicalOutput::File(output),
            #[cfg(test)]
            output_delay_hook: Arc::new(Mutex::new(None)),
        })
    }

    #[cfg(test)]
    fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        if let Ok(mut output_delay_hook) = self.output_delay_hook.lock() {
            *output_delay_hook = Some(hook);
        }
    }

    #[cfg(test)]
    fn wait_for_output_release(&self, bytes: &[u8]) {
        let hook = self.output_delay_hook.lock().ok().and_then(|hook| hook.clone());
        if let Some(hook) = hook {
            hook.record(bytes);
            hook.wait_if_armed();
        }
    }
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
}

#[derive(Clone)]
struct PhysicalSessionPlatform {
    platform: Arc<Mutex<Option<PhysicalTerminalPlatform>>>,
}

impl PhysicalSessionPlatform {
    fn new(platform: PhysicalTerminalPlatform) -> Self {
        Self { platform: Arc::new(Mutex::new(Some(platform))) }
    }

    fn release(&self) {
        // The worker is quiescent and the restoration owner returned modes to
        // baseline, so the writer no longer needs the lease handle.
        if let Ok(mut platform) = self.platform.lock() {
            let _ = platform.take();
        }
    }

    fn with_platform<T>(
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
        self.platform.lock().map_or_else(
            |_| TerminalCapabilities::unavailable(),
            |platform| {
                platform
                    .as_ref()
                    .map_or_else(TerminalCapabilities::unavailable, TerminalPlatform::capabilities)
            },
        )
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
pub(super) struct RestorationHook {
    pub(super) armed: std::sync::atomic::AtomicBool,
    pub(super) requested: std::sync::atomic::AtomicBool,
    pub(super) entered: Arc<std::sync::Barrier>,
    pub(super) release: Arc<std::sync::Barrier>,
    pub(super) completed: std::sync::atomic::AtomicBool,
}

/// Test-only gate that stalls output so disposal ordering can be observed.
#[cfg(test)]
#[derive(Debug)]
pub(super) struct OutputDelayHook {
    pub(super) armed: std::sync::atomic::AtomicBool,
    pub(super) entered: Arc<std::sync::Barrier>,
    pub(super) release: Arc<std::sync::Barrier>,
    transcript: Mutex<Vec<Vec<u8>>>,
}

#[cfg(test)]
impl OutputDelayHook {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: std::sync::atomic::AtomicBool::new(true),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
            transcript: Mutex::new(Vec::new()),
        })
    }

    fn record(&self, bytes: &[u8]) {
        if let Ok(mut transcript) = self.transcript.lock() {
            transcript.push(bytes.to_vec());
        }
    }

    pub(super) fn transcript(&self) -> Vec<Vec<u8>> {
        self.transcript.lock().map_or_else(|_| Vec::new(), |transcript| transcript.clone())
    }

    fn wait_if_armed(&self) {
        use std::sync::atomic::Ordering;

        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

#[cfg(test)]
impl RestorationHook {
    pub(super) fn new() -> Arc<Self> {
        Arc::new(Self {
            armed: std::sync::atomic::AtomicBool::new(true),
            requested: std::sync::atomic::AtomicBool::new(false),
            entered: Arc::new(std::sync::Barrier::new(2)),
            release: Arc::new(std::sync::Barrier::new(2)),
            completed: std::sync::atomic::AtomicBool::new(false),
        })
    }

    fn wait_if_armed(&self) {
        use std::sync::atomic::Ordering;

        if self.armed.swap(false, Ordering::AcqRel) {
            self.entered.wait();
            self.release.wait();
        }
    }
}

enum NativeTerminalRestorationBackend {
    Physical(PhysicalTerminalPlatform),
    Injected(InjectedTerminalPlatform),
    Noop,
}

struct NativeTerminalRestorationState {
    backend: NativeTerminalRestorationBackend,
    session_platform: Option<PhysicalSessionPlatform>,
    restored: bool,
    in_progress: bool,
    result: Option<BindingResult<()>>,
    lease_released: bool,
}

#[expect(
    clippy::disallowed_methods,
    reason = "The terminal shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
fn restoration_deadline(timeout: Duration) -> Instant {
    Instant::now() + timeout
}

#[expect(
    clippy::disallowed_methods,
    reason = "The terminal shutdown boundary needs a real monotonic deadline for Condvar timeouts."
)]
fn remaining_restoration_time(deadline: Instant) -> Duration {
    deadline.saturating_duration_since(Instant::now())
}

/// Terminal mode owner kept separate from the byte-writing worker and released
/// only after that worker is quiescent.
pub(super) struct NativeTerminalRestorationOwner {
    state: Mutex<NativeTerminalRestorationState>,
    completion: Condvar,
    worker_quiesced: AtomicBool,
    #[cfg(test)]
    hook: Mutex<Option<Arc<RestorationHook>>>,
}

impl NativeTerminalRestorationOwner {
    fn physical(
        platform: PhysicalTerminalPlatform,
        session_platform: PhysicalSessionPlatform,
    ) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(NativeTerminalRestorationState {
                backend: NativeTerminalRestorationBackend::Physical(platform),
                session_platform: Some(session_platform),
                restored: false,
                in_progress: false,
                result: None,
                lease_released: false,
            }),
            completion: Condvar::new(),
            worker_quiesced: AtomicBool::new(false),
            #[cfg(test)]
            hook: Mutex::new(None),
        })
    }

    fn injected(platform: InjectedTerminalPlatform) -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(NativeTerminalRestorationState {
                backend: NativeTerminalRestorationBackend::Injected(platform),
                session_platform: None,
                restored: false,
                in_progress: false,
                result: None,
                lease_released: true,
            }),
            completion: Condvar::new(),
            worker_quiesced: AtomicBool::new(false),
            #[cfg(test)]
            hook: Mutex::new(None),
        })
    }

    pub(super) fn noop() -> Arc<Self> {
        Arc::new(Self {
            state: Mutex::new(NativeTerminalRestorationState {
                backend: NativeTerminalRestorationBackend::Noop,
                session_platform: None,
                restored: true,
                in_progress: false,
                result: Some(Ok(())),
                lease_released: true,
            }),
            completion: Condvar::new(),
            worker_quiesced: AtomicBool::new(true),
            #[cfg(test)]
            hook: Mutex::new(None),
        })
    }

    #[cfg(test)]
    fn set_hook(&self, hook: Arc<RestorationHook>) {
        if let Ok(mut slot) = self.hook.lock() {
            *slot = Some(hook);
        }
    }

    pub(super) fn begin_restore(&self) -> BindingResult<bool> {
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal restoration lock is poisoned"))?;
        if state.restored {
            self.release_lease_if_ready(&mut state);
            return Ok(false);
        }
        if state.in_progress {
            return Ok(false);
        }
        state.in_progress = true;
        state.result = None;
        #[cfg(test)]
        if let Ok(hook) = self.hook.lock() {
            if let Some(hook) = hook.as_ref() {
                hook.requested.store(true, Ordering::Release);
            }
        }
        Ok(true)
    }

    pub(super) fn cancel_restore(&self, error: BindingError) {
        if let Ok(mut state) = self.state.lock() {
            state.in_progress = false;
            state.result = Some(Err(error));
            self.completion.notify_all();
        }
    }

    pub(super) fn release_after_worker_quiesced(&self) {
        self.worker_quiesced.store(true, Ordering::Release);
        if let Ok(mut state) = self.state.try_lock() {
            self.release_lease_if_ready(&mut state);
            self.completion.notify_all();
        }
    }

    fn release_lease_if_ready(&self, state: &mut NativeTerminalRestorationState) {
        if self.worker_quiesced.load(Ordering::Acquire) && state.restored && !state.lease_released {
            if let Some(session_platform) = state.session_platform.take() {
                session_platform.release();
            }
            state.lease_released = true;
        }
    }

    pub(super) fn wait_for_restore(&self, timeout: Duration) -> BindingResult<()> {
        let deadline = restoration_deadline(timeout);
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal restoration lock is poisoned"))?;
        loop {
            self.release_lease_if_ready(&mut state);
            if state.restored && state.lease_released {
                return state.result.clone().unwrap_or(Ok(()));
            }
            if let Some(Err(error)) = state.result.as_ref() {
                return Err(error.clone());
            }
            if !state.in_progress {
                if state.restored
                    && !self.worker_quiesced.load(Ordering::Acquire)
                    && !state.lease_released
                {
                    let remaining = remaining_restoration_time(deadline);
                    if remaining.is_zero() {
                        return Err(BindingError::internal(
                            "native terminal lease was not released before the shutdown deadline",
                        ));
                    }
                    let (next_state, wait_result) =
                        self.completion.wait_timeout(state, remaining).map_err(|_| {
                            BindingError::internal("native terminal restoration lock is poisoned")
                        })?;
                    state = next_state;
                    if wait_result.timed_out() {
                        return Err(BindingError::internal(
                            "native terminal lease was not released before the shutdown deadline",
                        ));
                    }
                    continue;
                }
                return Err(BindingError::internal("native terminal restoration was not started"));
            }
            let remaining = remaining_restoration_time(deadline);
            if remaining.is_zero() {
                return Err(BindingError::internal(
                    "native terminal restoration did not complete before the shutdown deadline",
                ));
            }
            let (next_state, wait_result) =
                self.completion.wait_timeout(state, remaining).map_err(|_| {
                    BindingError::internal("native terminal restoration lock is poisoned")
                })?;
            state = next_state;
            if wait_result.timed_out() {
                return Err(BindingError::internal(
                    "native terminal restoration did not complete before the shutdown deadline",
                ));
            }
        }
    }

    pub(super) fn restore(&self) -> BindingResult<()> {
        #[cfg(test)]
        if let Ok(hook) = self.hook.lock() {
            if let Some(hook) = hook.as_ref() {
                hook.wait_if_armed();
            }
        }

        let mut backend = {
            let mut state = self.state.lock().map_err(|_| {
                BindingError::internal("native terminal restoration lock is poisoned")
            })?;
            if state.restored {
                self.release_lease_if_ready(&mut state);
                state.in_progress = false;
                state.result = Some(Ok(()));
                self.completion.notify_all();
                return Ok(());
            }
            std::mem::replace(&mut state.backend, NativeTerminalRestorationBackend::Noop)
        };
        // Do not hold the owner mutex across platform calls. A terminal write
        // can block, and disposal must still be able to observe a bounded
        // restoration timeout while that happens.
        let result = match &mut backend {
            NativeTerminalRestorationBackend::Physical(platform) => restore_platform(platform),
            NativeTerminalRestorationBackend::Injected(platform) => restore_platform(platform),
            NativeTerminalRestorationBackend::Noop => Ok(()),
        };
        let mut state = self
            .state
            .lock()
            .map_err(|_| BindingError::internal("native terminal restoration lock is poisoned"))?;
        if result.is_ok() {
            state.restored = true;
            self.release_lease_if_ready(&mut state);
        } else {
            state.backend = backend;
        }
        state.in_progress = false;
        state.result = Some(result.clone());
        self.completion.notify_all();
        drop(state);
        if result.is_ok() {
            #[cfg(test)]
            if let Ok(hook) = self.hook.lock() {
                if let Some(hook) = hook.as_ref() {
                    hook.completed.store(true, std::sync::atomic::Ordering::Release);
                }
            }
        }
        result
    }
}

fn restore_platform(platform: &mut dyn TerminalPlatform) -> BindingResult<()> {
    let alternate = platform.leave_alternate_screen();
    let raw_mode = platform.disable_raw_mode();
    let alternate_ok = alternate.is_ok() || alternate == Err(PlatformError::Unsupported);
    let raw_mode_ok = raw_mode.is_ok() || raw_mode == Err(PlatformError::Unsupported);
    if alternate_ok && raw_mode_ok {
        Ok(())
    } else {
        Err(BindingError::internal(
            "native terminal restoration owner could not restore terminal modes",
        ))
    }
}

enum NativeTerminalBackend {
    Physical {
        session: TerminalSession<DirectPhysicalIo, PhysicalSessionPlatform>,
        maximum_output: usize,
    },
    Injected {
        session: TerminalSession<InjectedTerminalIo, InjectedTerminalPlatform>,
        io: InjectedTerminalIo,
        platform: InjectedTerminalPlatform,
    },
}

impl std::fmt::Debug for NativeTerminalBackend {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(match self {
            Self::Physical { .. } => "NativeTerminalBackend::Physical",
            Self::Injected { .. } => "NativeTerminalBackend::Injected",
        })
    }
}

/// Concrete terminal owner used by one native session.
pub(super) struct NativeTerminal {
    backend: NativeTerminalBackend,
    restoration_owner: Arc<NativeTerminalRestorationOwner>,
    graphics: KittyFrameBridge,
}

impl NativeTerminal {
    fn validate_configuration(columns: u16, rows: u16, maximum_output: usize) -> BindingResult<()> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        if maximum_output == 0 {
            return Err(BindingError::invalid_input(
                "native terminal output limit must be non-zero",
            ));
        }
        Ok(())
    }

    /// Construct the native terminal route. Process stdio is preferred when it
    /// is a proven interactive terminal and is held by one exclusive owner;
    /// pipes and test consumers use the explicitly mode-free injected route.
    pub(super) fn new(columns: u16, rows: u16, maximum_output: usize) -> BindingResult<Self> {
        Self::validate_configuration(columns, rows, maximum_output)?;
        match PhysicalTerminal::open() {
            Ok(physical) => Self::from_physical(&physical, maximum_output),
            Err(sytui_terminal::TerminalAdapterError::NotTerminal) => {
                Self::new_injected(columns, rows, maximum_output)
            }
            Err(error) => Err(BindingError::internal(format!(
                "native physical terminal could not be opened: {error}"
            ))),
        }
    }

    /// Construct a mode-free native terminal for a host that owns process
    /// stdio and terminal modes separately.
    pub(super) fn new_headless(
        columns: u16,
        rows: u16,
        maximum_output: usize,
    ) -> BindingResult<Self> {
        Self::validate_configuration(columns, rows, maximum_output)?;
        Self::new_injected(columns, rows, maximum_output)
    }

    fn from_physical(physical: &PhysicalTerminal, maximum_output: usize) -> BindingResult<Self> {
        let (_, platform) = physical.split();
        let session_platform = PhysicalSessionPlatform::new(platform.clone());
        let restoration_owner =
            NativeTerminalRestorationOwner::physical(platform, session_platform.clone());
        let io = DirectPhysicalIo::new().map_err(|error| {
            BindingError::internal(format!(
                "native physical terminal output could not open: {error}"
            ))
        })?;
        let session = TerminalSession::open(io, session_platform).map_err(|error| {
            BindingError::internal(format!("native physical terminal failed to open: {error}"))
        })?;
        Ok(Self {
            backend: NativeTerminalBackend::Physical { session, maximum_output },
            restoration_owner,
            graphics: KittyFrameBridge::new(),
        })
    }

    fn new_injected(columns: u16, rows: u16, maximum_output: usize) -> BindingResult<Self> {
        let io = InjectedTerminalIo::new(maximum_output);
        let platform = InjectedTerminalPlatform::new(columns, rows);
        let restoration_owner = NativeTerminalRestorationOwner::injected(platform.clone());
        let session =
            TerminalSession::open_headless(io.clone(), platform.clone()).map_err(|error| {
                BindingError::internal(format!("injected native terminal failed to open: {error}"))
            })?;
        Ok(Self {
            backend: NativeTerminalBackend::Injected { session, io, platform },
            restoration_owner,
            graphics: KittyFrameBridge::new(),
        })
    }

    pub(super) fn restoration_owner(&self) -> Arc<NativeTerminalRestorationOwner> {
        Arc::clone(&self.restoration_owner)
    }

    #[cfg(test)]
    pub(super) fn set_restoration_hook(&self, hook: Arc<RestorationHook>) {
        self.restoration_owner.set_hook(hook);
    }

    #[cfg(test)]
    pub(super) fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.io().set_output_delay_hook(hook);
            }
            NativeTerminalBackend::Injected { io, .. } => {
                io.set_output_delay_hook(hook);
            }
        }
    }

    pub(super) fn capabilities(&self) -> TerminalCapabilities {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.capabilities(),
            NativeTerminalBackend::Injected { session, .. } => session.capabilities(),
        }
    }

    pub(super) fn probe_generation(&self) -> sytui_terminal::ProbeGeneration {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.probe_generation().clone(),
            NativeTerminalBackend::Injected { session, .. } => session.probe_generation().clone(),
        }
    }

    pub(super) fn is_headless(&self) -> bool {
        matches!(&self.backend, NativeTerminalBackend::Injected { .. })
    }

    #[cfg(test)]
    pub(super) fn write_frame(
        &mut self,
        bytes: &[u8],
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        let envelope = KittyFrameEnvelope::new(bytes.to_vec());
        self.write_frame_envelope(&envelope, None, maximum_writes, cancel)
    }

    pub(super) fn write_frame_envelope(
        &mut self,
        envelope: &KittyFrameEnvelope,
        capability: Option<sytui_terminal::SynchronizedOutputCapability>,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        let maximum_bytes = match &self.backend {
            NativeTerminalBackend::Physical { maximum_output, .. } => *maximum_output,
            NativeTerminalBackend::Injected { io, .. } => io.maximum_output()?,
        };
        if envelope.len() > maximum_bytes || maximum_writes == 0 {
            return Err(BindingError::invalid_state(
                "native terminal output write budget exhausted",
            ));
        }

        let policy = WritePolicy::new(maximum_bytes, maximum_writes);
        let result: Result<WriteReceipt, SessionError> = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => envelope
                .write_to_with_policy_cancellable(session, capability, policy, || {
                    cancel.load(Ordering::Acquire)
                }),
            NativeTerminalBackend::Injected { session, .. } => envelope
                .write_to_with_policy_cancellable(session, capability, policy, || {
                    cancel.load(Ordering::Acquire)
                }),
        };
        result.map_err(|error| match error {
            SessionError::WriteCancelled => {
                BindingError::invalid_state("native terminal output cancelled during disposal")
            }
            SessionError::WriteLimitExceeded { .. } => {
                BindingError::invalid_state("native terminal output write budget exhausted")
            }
            SessionError::Io(TerminalIoError::WouldBlock) => {
                BindingError::invalid_state("native terminal output made no progress")
            }
            error => BindingError::invalid_state(format!("native terminal output failed: {error}")),
        })
    }

    #[expect(
        clippy::too_many_arguments,
        reason = "The native graphics seam carries the neutral plan, capability proofs, and cancellation boundary."
    )]
    pub(super) fn write_graphics_frame(
        &mut self,
        cell_bytes: &[u8],
        plan: &KittyFramePlan,
        geometry: Option<&TerminalTextGeometryCapabilities>,
        graphics: Option<&KittyGraphicsCapabilities>,
        synchronized: Option<sytui_terminal::SynchronizedOutputCapability>,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<WriteReceipt> {
        let current = self.probe_generation();
        if graphics.is_some()
            && geometry.is_some()
            && (current.session() == 0 && current.route() == "0"
                || plan.geometry.session_generation > current.session()
                || plan.geometry.session_generation == current.session()
                    && plan.geometry.route_generation != current.route())
        {
            let generation = sytui_terminal::ProbeGeneration::new(
                plan.geometry.session_generation,
                plan.geometry.route_generation.clone(),
            )
            .map_err(|_| BindingError::invalid_input("native graphics generation is invalid"))?;
            match &mut self.backend {
                NativeTerminalBackend::Physical { session, .. } => {
                    if session.reconnect_probes(generation, 0).is_err() {
                        return self.write_frame_envelope(
                            &KittyFrameEnvelope::new(cell_bytes.to_vec()),
                            None,
                            maximum_writes,
                            cancel,
                        );
                    }
                }
                NativeTerminalBackend::Injected { session, .. } => {
                    if session.reconnect_probes(generation, 0).is_err() {
                        return self.write_frame_envelope(
                            &KittyFrameEnvelope::new(cell_bytes.to_vec()),
                            None,
                            maximum_writes,
                            cancel,
                        );
                    }
                }
            }
        }
        let current = self.probe_generation();
        if current.session() != plan.geometry.session_generation
            || current.route() != plan.geometry.route_generation
        {
            return self.write_frame_envelope(
                &KittyFrameEnvelope::new(cell_bytes.to_vec()),
                None,
                maximum_writes,
                cancel,
            );
        }
        let (candidate, envelope) =
            self.graphics.prepare(cell_bytes, plan, geometry, graphics).map_err(|error| {
                BindingError::invalid_input(format!(
                    "native graphics frame assembly failed: {error}"
                ))
            })?;
        let receipt = self.write_frame_envelope(&envelope, synchronized, maximum_writes, cancel)?;
        self.graphics = candidate;
        Ok(receipt)
    }

    pub(super) fn resize(&mut self, columns: u16, rows: u16) -> BindingResult<TerminalSize> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.resize().map_err(|error| {
                BindingError::invalid_state(format!(
                    "native physical terminal resize failed: {error}"
                ))
            }),
            NativeTerminalBackend::Injected { session, platform, .. } => {
                platform.set_size(TerminalSize::new(columns, rows))?;
                session.resize().map_err(|error| {
                    BindingError::invalid_state(format!(
                        "injected native terminal resize failed: {error}"
                    ))
                })
            }
        }
    }

    pub(super) fn take_output(&self, maximum: usize) -> BindingResult<Vec<u8>> {
        match &self.backend {
            NativeTerminalBackend::Physical { .. } => Ok(Vec::new()),
            NativeTerminalBackend::Injected { io, .. } => io.take_output(maximum),
        }
    }

    pub(super) fn maximum_output(&self) -> BindingResult<usize> {
        match &self.backend {
            NativeTerminalBackend::Physical { maximum_output, .. } => Ok(*maximum_output),
            NativeTerminalBackend::Injected { io, .. } => io.maximum_output(),
        }
    }

    pub(super) fn close(&mut self) -> BindingResult<()> {
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => session
                .close()
                .map_err(|error| {
                    BindingError::internal(format!(
                        "native physical terminal restore failed: {error}"
                    ))
                })
                .map(|_| ()),
            NativeTerminalBackend::Injected { session, io, platform } => {
                session.close().map_err(|error| {
                    BindingError::internal(format!(
                        "injected native terminal restore failed: {error}"
                    ))
                })?;
                io.close()?;
                platform.close()?;
                Ok(())
            }
        }
    }
}

impl Drop for NativeTerminal {
    fn drop(&mut self) {
        let _ = self.close();
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    use sytui_terminal::TerminalIoError;

    use super::{NativeTerminal, NativeTerminalBackend, OutputDelayHook, TerminalSize};

    fn queue_write_results(
        terminal: &NativeTerminal,
        results: impl IntoIterator<Item = Result<usize, TerminalIoError>>,
    ) {
        let NativeTerminalBackend::Injected { io, .. } = &terminal.backend else {
            panic!("the test requires the injected terminal");
        };
        for result in results {
            io.queue_write_result(result);
        }
    }

    fn interrupted_frames() -> [(&'static [u8], usize, &'static [u8]); 4] {
        [
            (b"\x1b[31mred", 4, b"\x1b[0m"),
            (b"\x1b_Gpayload", 4, b"\x1b\\"),
            (b"\x1bPpayload", 4, b"\x1b\\"),
            (b"\x1b[?2026hpayload", 8, b"\x1b[?2026l"),
        ]
    }

    #[test]
    fn injected_resize_updates_the_session_platform() {
        let mut terminal = NativeTerminal::new_injected(80, 24, 1024).expect("injected terminal");

        assert_eq!(terminal.resize(100, 30).expect("resize"), TerminalSize::new(100, 30));
        assert_eq!(terminal.resize(120, 40).expect("second resize"), TerminalSize::new(120, 40));
    }

    #[test]
    fn injected_frame_cancellation_cleans_every_partial_control() {
        for (frame, prefix_len, cleanup) in interrupted_frames() {
            let mut terminal = NativeTerminal::new_injected(80, 24, 4096).expect("terminal");
            queue_write_results(&terminal, [Ok(prefix_len)]);
            let hook = OutputDelayHook::new();
            terminal.set_output_delay_hook(Arc::clone(&hook));
            let cancel = Arc::new(AtomicBool::new(false));
            let worker_cancel = Arc::clone(&cancel);
            let worker = std::thread::spawn(move || {
                let result = terminal.write_frame(frame, frame.len(), &worker_cancel);
                (terminal, result)
            });

            hook.entered.wait();
            cancel.store(true, Ordering::Release);
            hook.release.wait();
            let (terminal, result) = worker.join().expect("frame worker");
            assert!(result.is_err(), "cancellation must stop the frame");
            let mut expected = frame[..prefix_len].to_vec();
            expected.extend_from_slice(cleanup);
            assert_eq!(terminal.take_output(usize::MAX).expect("output"), expected);
        }
    }

    #[test]
    fn injected_frame_budget_cleanup_covers_every_partial_control() {
        for (frame, prefix_len, cleanup) in interrupted_frames() {
            let mut terminal = NativeTerminal::new_injected(80, 24, 4096).expect("terminal");
            queue_write_results(&terminal, [Ok(prefix_len)]);

            let result = terminal.write_frame(frame, 1, &AtomicBool::new(false));
            assert!(result.is_err(), "the write budget must stop the frame");
            let mut expected = frame[..prefix_len].to_vec();
            expected.extend_from_slice(cleanup);
            assert_eq!(terminal.take_output(usize::MAX).expect("output"), expected);
        }
    }

    #[test]
    fn injected_frame_zero_progress_cleanup_covers_every_partial_control() {
        for (frame, prefix_len, cleanup) in interrupted_frames() {
            let mut terminal = NativeTerminal::new_injected(80, 24, 4096).expect("terminal");
            queue_write_results(&terminal, [Ok(prefix_len), Ok(0)]);

            let result = terminal.write_frame(frame, frame.len(), &AtomicBool::new(false));
            assert!(result.is_err(), "zero progress must stop the frame");
            let mut expected = frame[..prefix_len].to_vec();
            expected.extend_from_slice(cleanup);
            assert_eq!(terminal.take_output(usize::MAX).expect("output"), expected);
        }
    }
}
