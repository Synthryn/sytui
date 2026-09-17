//! Native terminal construction and ownership.
//!
//! A native session first attempts to open the process terminal through the
//! operating-system adapter supplied by `sytui-terminal`. Non-interactive
//! consumers use an explicit headless injected boundary instead; this keeps
//! packed tests deterministic without pretending that a pipe supports raw
//! mode, alternate screen, or terminal capabilities.

use std::collections::{BTreeSet, VecDeque};
use std::io::{self, Write};
#[cfg(test)]
use std::sync::atomic::AtomicU64;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CompositionFeature, GeometryProbe, GeometryProbeKind, GraphicsEncoding, InputEvent,
    InputReplyKind, KittyFrameBridge, KittyFrameEnvelope, KittyFrameGeometry, KittyFramePlacement,
    KittyFramePlan, KittyFrameResource, KittyGraphicsCapabilities, KittyGraphicsProbe, KittyQuiet,
    KittyStaticFeature, MAX_KITTY_IN_FLIGHT_UPLOADS, PhysicalTerminal, PhysicalTerminalPlatform,
    PlatformError, ProbeEventSink, ProbeGeneration, ProbeStart, ProbeSubmission, SessionError,
    TerminalCapabilities, TerminalInputEvent, TerminalIo, TerminalIoError, TerminalPlatform,
    TerminalSession, TerminalSize, TerminalTextGeometryCapabilities, TransferMedia, TransferRoute,
    TransferRouteEvidence, WritePolicy, WriteReceipt,
};

use crate::NativeTerminalObservation;
use crate::{BindingError, BindingResult};

/// Default viewport used before a headless host supplies a resize record.
pub(super) const DEFAULT_COLUMNS: u16 = 80;
pub(super) const DEFAULT_ROWS: u16 = 24;
/// Maximum bytes retained by a headless native output boundary by default.
pub(super) const DEFAULT_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
/// Bounded retry window for nonblocking physical PTY output.
const PHYSICAL_WRITE_RETRY_DEADLINE_MS: u64 = 250;
/// Bounded reply window for runtime Kitty uploads and placements.
const RUNTIME_KITTY_REPLY_DEADLINE_MS: u64 = 5_000;
/// Maximum runtime Kitty replies retained across frames.
const MAX_RUNTIME_KITTY_REPLIES: usize = 4_096;
/// Maximum bytes retained while parsing one runtime Kitty reply command.
const MAX_RUNTIME_KITTY_COMMAND_BYTES: usize = 256;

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
    trusted_graphics: Option<TrustedGraphicsEvidence>,
    graphics_cleanup: Option<KittyGraphicsCleanup>,
    runtime_kitty_frames: VecDeque<RuntimeKittyFrame>,
    runtime_kitty_clock: RuntimeKittyClock,
    graphics_uploads_in_flight: usize,
    geometry_probe: Option<GeometryProbe>,
    kitty_probe: Option<KittyGraphicsProbe>,
    // Probe ids have their own monotonic namespace; runtime image ids remain
    // owned by the retained Kitty bridge and are never allocated here.
    resize_generation: u64,
    #[cfg(test)]
    test_graphics: bool,
    #[cfg(test)]
    cleanup_preparation_failure_hook: Option<Arc<AtomicBool>>,
}

/// Failure while assembling or publishing one committed cell/graphics frame.
///
/// Preparation only touches a cloned bridge and has not reached the terminal;
/// output failures may have left a partial protocol frame that needs recovery.
#[derive(Debug)]
pub(super) enum CommittedFrameError {
    Preparation(BindingError),
    Output(BindingError),
}

impl CommittedFrameError {
    #[cfg(test)]
    fn is_output_fenced(&self) -> bool {
        matches!(self, Self::Output(error) if error.is_output_fenced())
    }
}

#[derive(Clone, Debug)]
struct TrustedGraphicsEvidence {
    geometry: TerminalTextGeometryCapabilities,
    graphics: KittyGraphicsCapabilities,
    resize_generation: u64,
}

#[derive(Clone, Debug)]
struct KittyGraphicsCleanup {
    source_route_generation: String,
    candidate: KittyFrameBridge,
    envelope: KittyFrameEnvelope,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RuntimeKittyOperation {
    Upload,
    Placement,
    Delete,
}

impl RuntimeKittyOperation {
    const fn name(self) -> &'static str {
        match self {
            Self::Upload => "upload",
            Self::Placement => "placement",
            Self::Delete => "delete",
        }
    }
}

#[derive(Clone, Debug)]
struct RuntimeKittyReplyExpectation {
    command: String,
    operation: RuntimeKittyOperation,
    requires_success: bool,
}

#[derive(Clone, Debug)]
struct RuntimeKittyFrame {
    generation: ProbeGeneration,
    submitted_at: u64,
    expectations: Vec<RuntimeKittyReplyExpectation>,
    source: KittyFrameBridge,
    candidate: KittyFrameBridge,
}

#[derive(Clone, Debug)]
struct RuntimeKittyClock {
    started: Instant,
    #[cfg(test)]
    injected_ms: Arc<AtomicU64>,
}

impl RuntimeKittyClock {
    #[expect(
        clippy::disallowed_methods,
        reason = "Runtime Kitty deadlines use one monotonic origin; tests replace the elapsed value."
    )]
    fn new() -> Self {
        Self {
            started: Instant::now(),
            #[cfg(test)]
            injected_ms: Arc::new(AtomicU64::new(0)),
        }
    }

    #[cfg(test)]
    fn now_ms(&self) -> u64 {
        let _ = &self.started;
        self.injected_ms.load(Ordering::Acquire)
    }

    #[cfg(not(test))]
    fn now_ms(&self) -> u64 {
        u64::try_from(self.started.elapsed().as_millis()).unwrap_or(u64::MAX)
    }

    #[cfg(test)]
    fn set_for_test(&self, now_ms: u64) {
        self.injected_ms.store(now_ms, Ordering::Release);
    }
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
        let mut session = TerminalSession::open(io, session_platform).map_err(|error| {
            BindingError::internal(format!("native physical terminal failed to open: {error}"))
        })?;
        // PhysicalTerminal owns the process-monotonic epoch. Share it with
        // the probe coordinator before any reply can be trusted.
        let generation = ProbeGeneration::new(physical.ownership_epoch(), "direct")
            .map_err(|_| BindingError::invalid_state("native physical probe generation invalid"))?;
        session.reconnect_probes(generation, 0).map_err(|error| {
            BindingError::invalid_state(format!("native physical probe generation failed: {error}"))
        })?;
        let mut terminal = Self {
            backend: NativeTerminalBackend::Physical { session, maximum_output },
            restoration_owner,
            graphics: KittyFrameBridge::new(),
            trusted_graphics: None,
            graphics_cleanup: None,
            runtime_kitty_frames: VecDeque::new(),
            runtime_kitty_clock: RuntimeKittyClock::new(),
            graphics_uploads_in_flight: 0,
            geometry_probe: None,
            kitty_probe: None,
            resize_generation: 0,
            #[cfg(test)]
            test_graphics: false,
            #[cfg(test)]
            cleanup_preparation_failure_hook: None,
        };
        if terminal.start_real_graphics_probes().is_err() {
            terminal.disable_graphics_probes();
        }
        Ok(terminal)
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
            trusted_graphics: None,
            graphics_cleanup: None,
            runtime_kitty_frames: VecDeque::new(),
            runtime_kitty_clock: RuntimeKittyClock::new(),
            graphics_uploads_in_flight: 0,
            geometry_probe: None,
            kitty_probe: None,
            resize_generation: 0,
            #[cfg(test)]
            test_graphics: false,
            #[cfg(test)]
            cleanup_preparation_failure_hook: None,
        })
    }

    fn start_real_graphics_probes(&mut self) -> BindingResult<()> {
        if !matches!(self.backend, NativeTerminalBackend::Physical { .. }) {
            return Ok(());
        }
        let generation = self.probe_generation();
        let geometry = GeometryProbe::with_generation(self.session_size(), generation.clone())
            .map_err(|error| {
                BindingError::invalid_state(format!("native geometry probe setup failed: {error}"))
            })?;
        let route = TransferRouteEvidence::new(
            TransferRoute::Local,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::Observation,
                CapabilityConfidence::Confirmed,
                generation.session(),
                1,
            ),
        );
        self.geometry_probe = Some(geometry);
        self.kitty_probe = Some(self.new_kitty_probe(route, GraphicsEncoding::RawRgb)?);
        self.start_next_graphics_probe(0)
    }

    fn new_kitty_probe(
        &mut self,
        route: TransferRouteEvidence,
        encoding: GraphicsEncoding,
    ) -> BindingResult<KittyGraphicsProbe> {
        KittyGraphicsProbe::with_process_unique_id_and_encoding(route, encoding).map_err(|error| {
            BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
        })
    }

    fn start_next_graphics_probe(&mut self, at_ms: u64) -> BindingResult<()> {
        if let Some(submission) = self
            .geometry_probe
            .as_ref()
            .filter(|probe| probe.token(GeometryProbeKind::CellDimensions).is_none())
            .and_then(|probe| probe.submissions().ok())
            .and_then(|submissions| submissions.into_iter().next())
        {
            let start = self.start_probe_submission(submission, at_ms)?;
            if let Some(probe) = self.geometry_probe.as_mut() {
                probe.probe_started(&start);
            }
            return self.write_probe_query(&start);
        }
        let geometry_pending = self.geometry_probe.as_ref().is_some_and(|probe| {
            probe.is_active(GeometryProbeKind::CellDimensions)
                || probe.is_active(GeometryProbeKind::WindowPixels)
                || probe.has_pending_queries()
        });
        if geometry_pending {
            return Ok(());
        }
        let current_generation = self.probe_generation();
        let generation = ProbeGeneration::new(
            current_generation.session(),
            current_generation.route().to_owned(),
        )
        .map_err(|_| BindingError::invalid_state("native graphics probe generation is invalid"))?;
        let switch_to_rgba = self.kitty_probe.as_ref().is_some_and(|probe| {
            probe.encoding() == GraphicsEncoding::RawRgb
                && !matches!(probe.status(), sytui_terminal::KittyProbeStatus::Pending)
        });
        if switch_to_rgba {
            let route =
                self.kitty_probe.as_ref().map(KittyGraphicsProbe::route).ok_or_else(|| {
                    BindingError::internal("native Kitty RGB probe disappeared before RGBA probe")
                })?;
            self.kitty_probe = Some(self.new_kitty_probe(route, GraphicsEncoding::RawRgba)?);
        }
        let Some(probe) = self.kitty_probe.as_mut() else { return Ok(()) };
        if probe.token().is_some()
            || !matches!(probe.status(), sytui_terminal::KittyProbeStatus::Pending)
        {
            return Ok(());
        }
        let request = probe.start(generation).map_err(|error| {
            BindingError::invalid_state(format!("native Kitty probe setup failed: {error}"))
        })?;
        let start =
            self.start_probe_submission(ProbeSubmission::new(request.spec, request.query), at_ms)?;
        if let Some(probe) = self.kitty_probe.as_mut() {
            probe.probe_started(&start);
        }
        self.write_probe_query(&start)
    }

    fn start_probe_submission(
        &mut self,
        submission: ProbeSubmission,
        at_ms: u64,
    ) -> BindingResult<ProbeStart> {
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.start_async_probe(submission.spec, &submission.query, at_ms)
            }
            NativeTerminalBackend::Injected { .. } => {
                return Err(BindingError::invalid_state(
                    "native graphics probes require the physical terminal route",
                ));
            }
        };
        result.map_err(|error| {
            BindingError::invalid_state(format!("native graphics probe admission failed: {error}"))
        })
    }

    fn write_probe_query(&mut self, start: &ProbeStart) -> BindingResult<()> {
        let envelope = KittyFrameEnvelope::new(start.query.clone());
        let maximum_writes = envelope.len().max(1);
        self.write_frame_envelope(&envelope, None, maximum_writes, &AtomicBool::new(false))
            .and_then(|receipt| {
                if receipt.bytes == envelope.len() {
                    Ok(())
                } else {
                    Err(BindingError::invalid_state(
                        "native graphics probe query made partial progress",
                    ))
                }
            })
    }

    pub(super) fn observe_probe_record(
        &mut self,
        record: &TerminalInputEvent,
        at_ms: u64,
    ) -> BindingResult<()> {
        let timeout_error = self.poll_runtime_kitty_replies()?;
        let reply_error = self.observe_runtime_kitty_reply(record)?;
        let runtime_error = reply_error.or(timeout_error);
        if self.geometry_probe.is_none() && self.kitty_probe.is_none() {
            return runtime_error.map_or(Ok(()), Err);
        }
        let events = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.poll_async_probes([record.clone()], at_ms)
            }
            NativeTerminalBackend::Injected { .. } => return Ok(()),
        }
        .map_err(|error| {
            BindingError::invalid_state(format!("native graphics probe polling failed: {error}"))
        })?;
        for event in &events {
            if let Some(probe) = self.geometry_probe.as_mut() {
                probe.probe_event(event);
            }
            if let Some(probe) = self.kitty_probe.as_mut() {
                probe.apply_event(event);
            }
        }
        if matches!(record.event, sytui_terminal::InputEvent::Resize(_)) {
            self.reset_graphics_probes_after_resize()?;
        } else {
            self.update_trusted_graphics();
            self.start_next_graphics_probe(at_ms)?;
        }
        runtime_error.map_or(Ok(()), Err)
    }

    pub(super) fn disable_graphics_probes(&mut self) {
        self.geometry_probe = None;
        self.kitty_probe = None;
        self.trusted_graphics = None;
    }

    fn reset_graphics_probes_after_resize(&mut self) -> BindingResult<()> {
        self.trusted_graphics = None;
        let generation = self.probe_generation();
        let geometry = GeometryProbe::with_generation(self.session_size(), generation.clone())
            .map_err(|error| {
                BindingError::invalid_state(format!("native geometry probe reset failed: {error}"))
            })?;
        let route = TransferRouteEvidence::new(
            TransferRoute::Local,
            CapabilityEvidenceRecord::new(
                CapabilityEvidence::Supported,
                CapabilityEvidenceSource::Observation,
                CapabilityConfidence::Confirmed,
                generation.session(),
                1,
            ),
        );
        self.geometry_probe = Some(geometry);
        self.kitty_probe = Some(self.new_kitty_probe(route, GraphicsEncoding::RawRgb)?);
        self.start_next_graphics_probe(0)
    }

    fn update_trusted_graphics(&mut self) {
        let Some(geometry) = self.geometry_probe.as_ref() else {
            self.trusted_graphics = None;
            return;
        };
        let Some(kitty) = self.kitty_probe.as_ref() else {
            self.trusted_graphics = None;
            return;
        };
        let Some(graphics) = kitty.status().capabilities().cloned() else {
            self.trusted_graphics = None;
            return;
        };
        if !geometry.supports_compositing()
            || !graphics.supports_media()
            || !graphics.supports_rgba()
        {
            self.trusted_graphics = None;
            return;
        }
        self.trusted_graphics = Some(TrustedGraphicsEvidence {
            geometry: geometry.capabilities().clone(),
            graphics,
            resize_generation: self.resize_generation,
        });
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

    #[cfg(test)]
    pub(super) fn set_cleanup_preparation_failure_hook(&mut self, hook: Arc<AtomicBool>) {
        self.cleanup_preparation_failure_hook = Some(hook);
    }

    pub(super) fn capabilities(&self) -> TerminalCapabilities {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.capabilities(),
            NativeTerminalBackend::Injected { session, .. } => session.capabilities(),
        }
    }

    pub(super) fn observation(&self) -> NativeTerminalObservation {
        let size = self.session_size();
        let (color_depth, input_is_terminal, output_is_terminal, route) = match &self.backend {
            NativeTerminalBackend::Physical { .. } => (
                Some(match self.capabilities().color_depth {
                    sytui_terminal::TerminalColorDepth::Monochrome => "monochrome",
                    sytui_terminal::TerminalColorDepth::Ansi16 => "ansi16",
                    sytui_terminal::TerminalColorDepth::Ansi256 => "ansi256",
                    sytui_terminal::TerminalColorDepth::TrueColor => "truecolor",
                }),
                true,
                true,
                if cfg!(windows) { "windows" } else { "posix" },
            ),
            NativeTerminalBackend::Injected { .. } => (None, false, false, "headless"),
        };
        NativeTerminalObservation {
            route: String::from(route),
            columns: u32::from(size.columns),
            rows: u32::from(size.rows),
            color_depth: color_depth.map(String::from),
            input_is_terminal,
            output_is_terminal,
            headless: self.is_headless(),
        }
    }

    pub(super) fn probe_generation(&self) -> sytui_terminal::ProbeGeneration {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.probe_generation().clone(),
            NativeTerminalBackend::Injected { session, .. } => session.probe_generation().clone(),
        }
    }

    pub(super) fn physical_probe_generation(&self) -> Option<sytui_terminal::ProbeGeneration> {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                Some(session.probe_generation().clone())
            }
            NativeTerminalBackend::Injected { .. } => None,
        }
    }

    fn session_size(&self) -> TerminalSize {
        match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.size(),
            NativeTerminalBackend::Injected { session, .. } => session.size(),
        }
    }

    /// Return graphics evidence captured by the native terminal probe path.
    ///
    /// The host context may carry advisory capability metadata, but it never
    /// populates this record. Only the terminal owner can install evidence
    /// after a correlated probe and current-session geometry observation.
    fn trusted_graphics_evidence(&self) -> Option<&TrustedGraphicsEvidence> {
        let evidence = self.trusted_graphics.as_ref()?;
        let generation = self.probe_generation();
        if generation.session() == 0 {
            return None;
        }
        let size = self.session_size();
        let cell = evidence.geometry.observed.cell_dimensions?;
        let window = evidence.geometry.observed.window_pixels?;
        let expected_window = (
            u32::from(size.columns).checked_mul(cell.width)?,
            u32::from(size.rows).checked_mul(cell.height)?,
        );
        if evidence.graphics.generation != generation
            || evidence.geometry.session_generation() != generation.session()
            || evidence.resize_generation != self.resize_generation
            || !evidence.geometry.supports_compositing()
            || !evidence.graphics.supports_media()
            || window.width != expected_window.0
            || window.height != expected_window.1
        {
            return None;
        }
        Some(evidence)
    }

    pub(super) fn trusted_graphics_geometry(&self) -> Option<KittyFrameGeometry> {
        let evidence = self.trusted_graphics_evidence()?;
        let generation = self.probe_generation();
        let size = self.session_size();
        let cell = evidence.geometry.observed.cell_dimensions?;
        let window = evidence.geometry.observed.window_pixels?;
        Some(KittyFrameGeometry {
            session_generation: generation.session(),
            route_generation: generation.route().to_owned(),
            resize_generation: evidence.resize_generation,
            columns: size.columns,
            rows: size.rows,
            cell_width: cell.width,
            cell_height: cell.height,
            window_width: window.width,
            window_height: window.height,
        })
    }

    /// Return the stricter evidence required by a retained RGBA placement.
    pub(super) fn trusted_pixel_surface_geometry(&self) -> Option<KittyFrameGeometry> {
        let evidence = self.trusted_graphics_evidence()?;
        if !evidence.graphics.encoding.supports_encoding(GraphicsEncoding::RawRgba)
            || !evidence.graphics.transfer.supports(TransferMedia::Direct)
            || !evidence.graphics.composition.supports(CompositionFeature::StaticComposition)
            || !KittyStaticFeature::ALL
                .into_iter()
                .all(|feature| evidence.graphics.supports_static_feature(feature))
        {
            return None;
        }
        #[cfg(test)]
        if self.is_headless() && !self.test_graphics {
            return None;
        }
        #[cfg(not(test))]
        if self.is_headless() {
            return None;
        }
        self.trusted_graphics_geometry()
    }

    /// Return the current geometry together with the independently observed
    /// static Kitty evidence required by the pixel-surface authority.
    pub(super) fn trusted_pixel_surface_authority(
        &self,
    ) -> Option<(KittyFrameGeometry, KittyGraphicsCapabilities)> {
        let evidence = self.trusted_graphics_evidence()?;
        let geometry = self.trusted_pixel_surface_geometry()?;
        Some((geometry, evidence.graphics.clone()))
    }

    #[cfg(test)]
    #[expect(
        clippy::too_many_arguments,
        reason = "The test-only evidence fixture spells out the complete trusted geometry witness."
    )]
    fn install_trusted_graphics_for_test(
        &mut self,
        session_generation: u64,
        route_generation: &str,
        columns: u16,
        rows: u16,
        cell_width: u32,
        cell_height: u32,
        window_width: u32,
        window_height: u32,
    ) -> BindingResult<()> {
        let generation =
            sytui_terminal::ProbeGeneration::new(session_generation, route_generation.to_owned())
                .map_err(|_| BindingError::invalid_input("test graphics generation is invalid"))?;
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.reconnect_probes(generation.clone(), 0).map_err(|error| {
                    BindingError::invalid_state(format!("test graphics generation failed: {error}"))
                })?;
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.reconnect_probes(generation.clone(), 0).map_err(|error| {
                    BindingError::invalid_state(format!("test graphics generation failed: {error}"))
                })?;
            }
        }
        let mut geometry = TerminalTextGeometryCapabilities::new(session_generation);
        geometry
            .observe_cell_dimensions(sytui_terminal::CellDimensions::new(cell_width, cell_height));
        geometry
            .observe_window_pixels(sytui_terminal::WindowPixels::new(window_width, window_height));
        let _ = geometry.reconcile_with_size(TerminalSize::new(columns, rows));
        let evidence = sytui_terminal::CapabilityEvidenceRecord::new(
            sytui_terminal::CapabilityEvidence::Supported,
            sytui_terminal::CapabilityEvidenceSource::ProbeReply,
            sytui_terminal::CapabilityConfidence::Confirmed,
            session_generation,
            1,
        );
        let graphics = KittyGraphicsCapabilities::supported(
            generation.clone(),
            sytui_terminal::TransferRouteEvidence::new(
                sytui_terminal::TransferRoute::Local,
                evidence,
            ),
        );
        let static_evidence = evidence;
        let mut graphics = graphics;
        graphics.encoding =
            sytui_terminal::GraphicsCapabilityProfile::partial(generation.session());
        graphics.static_profile = KittyStaticFeature::ALL
            .into_iter()
            .fold(sytui_terminal::KittyStaticProfile::unknown(generation), |profile, feature| {
                profile.with_evidence(feature, static_evidence)
            });
        // Test plans use resize generation one; keep the injected fixture
        // aligned with that explicit geometry witness.
        self.resize_generation = 1;
        self.trusted_graphics =
            Some(TrustedGraphicsEvidence { geometry, graphics, resize_generation: 1 });
        Ok(())
    }

    #[cfg(test)]
    pub(super) fn enable_trusted_graphics_for_worker(&mut self) -> BindingResult<()> {
        self.test_graphics = true;
        let generation = sytui_terminal::ProbeGeneration::new(7, "kitty")
            .map_err(|_| BindingError::invalid_input("test graphics generation is invalid"))?;
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.reconnect_probes(generation, 0).map_err(|error| {
                    BindingError::invalid_state(format!("test graphics generation failed: {error}"))
                })?;
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.reconnect_probes(generation, 0).map_err(|error| {
                    BindingError::invalid_state(format!("test graphics generation failed: {error}"))
                })?;
            }
        }
        self.refresh_trusted_graphics_for_worker()
    }

    #[cfg(test)]
    fn refresh_trusted_graphics_for_worker(&mut self) -> BindingResult<()> {
        let generation = self.probe_generation();
        let size = self.session_size();
        let mut geometry = TerminalTextGeometryCapabilities::new(generation.session());
        geometry.observe_cell_dimensions(sytui_terminal::CellDimensions::new(8, 16));
        geometry.observe_window_pixels(sytui_terminal::WindowPixels::new(
            u32::from(size.columns).saturating_mul(8),
            u32::from(size.rows).saturating_mul(16),
        ));
        let _ = geometry.reconcile_with_size(size);
        let evidence = sytui_terminal::CapabilityEvidenceRecord::new(
            sytui_terminal::CapabilityEvidence::Supported,
            sytui_terminal::CapabilityEvidenceSource::ProbeReply,
            sytui_terminal::CapabilityConfidence::Confirmed,
            generation.session(),
            1,
        );
        let graphics = KittyGraphicsCapabilities::supported(
            generation.clone(),
            sytui_terminal::TransferRouteEvidence::new(
                sytui_terminal::TransferRoute::Local,
                evidence,
            ),
        );
        let static_evidence = evidence;
        let mut graphics = graphics;
        graphics.static_profile = KittyStaticFeature::ALL.into_iter().fold(
            sytui_terminal::KittyStaticProfile::unknown(generation.clone()),
            |profile, feature| profile.with_evidence(feature, static_evidence),
        );
        match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.reconnect_probes(generation.clone(), 0).map_err(|error| {
                    BindingError::invalid_state(format!("test graphics generation failed: {error}"))
                })?;
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.reconnect_probes(generation.clone(), 0).map_err(|error| {
                    BindingError::invalid_state(format!("test graphics generation failed: {error}"))
                })?;
            }
        }
        self.trusted_graphics = Some(TrustedGraphicsEvidence {
            geometry,
            graphics: {
                let mut graphics = graphics;
                graphics.encoding =
                    sytui_terminal::GraphicsCapabilityProfile::partial(generation.session());
                graphics.composition =
                    sytui_terminal::CompositionCapabilities::supported(generation.session());
                graphics
            },
            resize_generation: self.resize_generation,
        });
        Ok(())
    }

    pub(super) fn is_headless(&self) -> bool {
        matches!(&self.backend, NativeTerminalBackend::Injected { .. })
    }

    pub(super) fn has_graphics_state(&self) -> bool {
        self.graphics.has_state() || self.graphics_cleanup.is_some()
    }

    fn reserve_graphics_upload(&mut self) -> BindingResult<()> {
        let next = self.graphics_uploads_in_flight.checked_add(1).ok_or_else(|| {
            BindingError::invalid_state("native graphics upload count overflowed")
        })?;
        if next > MAX_KITTY_IN_FLIGHT_UPLOADS {
            return Err(BindingError::invalid_state(
                "native graphics in-flight upload budget exceeded",
            ));
        }
        self.graphics_uploads_in_flight = next;
        Ok(())
    }

    fn release_graphics_upload(&mut self) {
        self.graphics_uploads_in_flight = self.graphics_uploads_in_flight.saturating_sub(1);
    }

    pub(super) fn commit_cell_bytes(&mut self, cell_bytes: &[u8]) {
        self.graphics.commit_cell_bytes(cell_bytes);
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
        let policy = if matches!(self.backend, NativeTerminalBackend::Physical { .. }) {
            policy.with_retry_deadline_ms(PHYSICAL_WRITE_RETRY_DEADLINE_MS)
        } else {
            policy
        };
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
        let output_fenced = match &self.backend {
            NativeTerminalBackend::Physical { session, .. } => session.output_is_fenced(),
            NativeTerminalBackend::Injected { session, .. } => session.output_is_fenced(),
        };
        let receipt = result.map_err(|error| match error {
            SessionError::OutputFenced => BindingError::output_fenced(
                "native terminal output is fenced; recovery is required",
            ),
            _ if output_fenced => BindingError::output_fenced(
                "native terminal output is fenced; recovery is required",
            ),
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
        })?;
        if receipt.bytes != envelope.len() {
            return Err(BindingError::invalid_state(
                "native terminal output byte count did not match the prepared frame",
            ));
        }
        Ok(receipt)
    }

    fn clear_output_fence_after_cleanup(&mut self) -> BindingResult<()> {
        let result = match &mut self.backend {
            NativeTerminalBackend::Physical { session, .. } => {
                session.clear_output_fence_after_cleanup()
            }
            NativeTerminalBackend::Injected { session, .. } => {
                session.clear_output_fence_after_cleanup()
            }
        };
        result.map_err(|error| match error {
            SessionError::OutputFenced => {
                BindingError::output_fenced("native terminal output cleanup remains fenced")
            }
            error => BindingError::invalid_state(format!(
                "native terminal output cleanup failed: {error}"
            )),
        })
    }

    fn lower_committed_graphics(
        &self,
        graphics: &sytui_engine::GraphicsFramePlan,
        cell_bytes: usize,
        maximum_output: usize,
    ) -> Option<KittyFramePlan> {
        let evidence = self.trusted_graphics_evidence()?;
        let identity = graphics.geometry()?;
        let pixel_geometry = graphics.pixel_geometry()?;
        let generation = self.probe_generation();
        let size = self.session_size();
        let cell = evidence.geometry.observed.cell_dimensions?;
        let window = evidence.geometry.observed.window_pixels?;
        if identity.generation().session() != generation.session()
            || identity.generation().route() != generation.route()
            || identity.generation().resize() != evidence.resize_generation
            || identity.viewport().columns != u32::from(size.columns)
            || identity.viewport().rows != u32::from(size.rows)
            || identity.cell_dimensions().width() != cell.width
            || identity.cell_dimensions().height() != cell.height
            || identity.window_pixels().width() != window.width
            || identity.window_pixels().height() != window.height
            || pixel_geometry.identity() != identity.clone()
        {
            return None;
        }
        let mut plan = KittyFramePlan {
            geometry: KittyFrameGeometry {
                session_generation: generation.session(),
                route_generation: generation.route().to_owned(),
                resize_generation: identity.generation().resize(),
                columns: u16::try_from(identity.viewport().columns).ok()?,
                rows: u16::try_from(identity.viewport().rows).ok()?,
                cell_width: cell.width,
                cell_height: cell.height,
                window_width: window.width,
                window_height: window.height,
            },
            resources: Vec::new(),
            placements: Vec::with_capacity(graphics.placements().len()),
        };
        for placement in graphics.placements() {
            let destination = placement.destination();
            let visible_destination =
                if graphics.admits_placement_source_order(placement.source_order()) {
                    placement.visible_destination()
                } else {
                    None
                };
            plan.placements.push(KittyFramePlacement {
                id: placement.id(),
                resource_id: placement.resource().get(),
                resource_generation: placement.resource().generation(),
                destination: sytui_protocol::ClipRect::new(
                    destination.x,
                    destination.y,
                    destination.width,
                    destination.height,
                ),
                visible_destination: visible_destination.map(|visible| {
                    sytui_protocol::ClipRect::new(
                        visible.x,
                        visible.y,
                        visible.width,
                        visible.height,
                    )
                }),
                crop: placement.crop().map(|crop| {
                    sytui_terminal::CropRect::new(crop.x, crop.y, crop.width, crop.height)
                }),
                z_index: placement.z_index(),
                source_order: u64::try_from(placement.source_order()).ok()?,
                alpha: 255,
                text_layer: sytui_terminal::PlacementTextLayer::BelowText,
            });
        }
        let (resources, aggregate) = resident_graphics_resources(graphics, &plan)?;
        let estimate = aggregate.checked_mul(2)?.checked_add(cell_bytes)?.checked_add(
            plan.placements
                .iter()
                .filter(|placement| placement.visible_destination.is_some())
                .count()
                .checked_mul(512)?,
        )?;
        if estimate > maximum_output {
            return None;
        }
        plan.resources = resources;
        Some(plan)
    }

    fn poll_runtime_kitty_replies(&mut self) -> BindingResult<Option<BindingError>> {
        let now = self.runtime_kitty_clock.now_ms();
        if self.runtime_kitty_frames.iter().any(|frame| frame.generation != self.probe_generation())
        {
            self.runtime_kitty_frames.clear();
        }
        let Some(index) = self.runtime_kitty_frames.iter().position(|frame| {
            frame.expectations.iter().any(|expectation| {
                expectation.requires_success
                    && now.saturating_sub(frame.submitted_at) >= RUNTIME_KITTY_REPLY_DEADLINE_MS
            })
        }) else {
            for frame in &mut self.runtime_kitty_frames {
                frame.expectations.retain(|expectation| {
                    expectation.requires_success
                        || now.saturating_sub(frame.submitted_at) < RUNTIME_KITTY_REPLY_DEADLINE_MS
                });
            }
            self.runtime_kitty_frames.retain(|frame| !frame.expectations.is_empty());
            return Ok(None);
        };
        let operation = self
            .runtime_kitty_frames
            .get(index)
            .and_then(|frame| {
                frame
                    .expectations
                    .iter()
                    .find(|expectation| expectation.requires_success)
                    .map(|expectation| expectation.operation)
            })
            .unwrap_or(RuntimeKittyOperation::Upload);
        let frames = self.runtime_kitty_frames.iter().skip(index).cloned().collect::<Vec<_>>();
        let error = BindingError::invalid_state(format!(
            "native Kitty {} reply timed out",
            operation.name()
        ));
        self.invalidate_graphics_after_runtime_failure(&frames)?;
        self.runtime_kitty_frames.clear();
        Ok(Some(error))
    }

    pub(super) fn next_runtime_kitty_reply_deadline(&self) -> Option<Duration> {
        let now = self.runtime_kitty_clock.now_ms();
        self.runtime_kitty_frames
            .iter()
            .flat_map(|frame| {
                frame.expectations.iter().map(|expectation| {
                    let due = frame.submitted_at.saturating_add(RUNTIME_KITTY_REPLY_DEADLINE_MS);
                    (expectation.requires_success, due)
                })
            })
            .min_by_key(|(_, due)| *due)
            .map(|(_, due)| Duration::from_millis(due.saturating_sub(now)))
    }

    pub(super) fn poll_runtime_kitty_replies_now(&mut self) -> BindingResult<()> {
        let _ = self.poll_runtime_kitty_replies()?;
        Ok(())
    }

    #[cfg(test)]
    fn set_runtime_kitty_time_for_test(&self, now_ms: u64) {
        self.runtime_kitty_clock.set_for_test(now_ms);
    }

    fn observe_runtime_kitty_reply(
        &mut self,
        record: &TerminalInputEvent,
    ) -> BindingResult<Option<BindingError>> {
        let InputEvent::Reply { kind: InputReplyKind::Apc, command, payload } = &record.event
        else {
            return Ok(None);
        };
        let Ok(generation) =
            ProbeGeneration::new(record.session_generation, record.route_generation.clone())
        else {
            return Ok(None);
        };
        if generation != self.probe_generation() {
            return Ok(None);
        }
        let Some((frame_index, expectation_index)) =
            self.runtime_kitty_frames.iter().enumerate().find_map(|(frame_index, frame)| {
                frame
                    .expectations
                    .iter()
                    .position(|expectation| expectation.command == *command)
                    .map(|expectation_index| (frame_index, expectation_index))
            })
        else {
            return Ok(None);
        };
        let frame = self
            .runtime_kitty_frames
            .get_mut(frame_index)
            .ok_or_else(|| BindingError::internal("native Kitty reply frame changed"))?;
        let expectation = frame
            .expectations
            .get(expectation_index)
            .cloned()
            .ok_or_else(|| BindingError::internal("native Kitty reply expectation changed"))?;
        if payload == "OK" {
            frame.expectations.remove(expectation_index);
            if frame.expectations.is_empty() {
                let _ = self.runtime_kitty_frames.remove(frame_index);
            }
            return Ok(None);
        }
        let frames =
            self.runtime_kitty_frames.iter().skip(frame_index).cloned().collect::<Vec<_>>();
        let detail = if payload.is_empty() { "malformed reply" } else { payload.as_str() };
        let error = BindingError::invalid_state(format!(
            "native Kitty {} reply rejected for {}: {detail}",
            expectation.operation.name(),
            expectation.command
        ));
        self.invalidate_graphics_after_runtime_failure(&frames)?;
        self.runtime_kitty_frames.clear();
        Ok(Some(error))
    }

    fn invalidate_graphics_after_runtime_failure(
        &mut self,
        frames: &[RuntimeKittyFrame],
    ) -> BindingResult<()> {
        self.trusted_graphics = None;
        let generation = self.probe_generation();
        let maximum_output = self.maximum_output()?;
        let (candidate, current_envelope) = self
            .graphics
            .prepare_cleanup_for_generation(&[], maximum_output, &generation)
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "native Kitty runtime cleanup could not be retained: {error}"
                ))
            })?;
        let mut seen = BTreeSet::new();
        let mut placement_commands = Vec::new();
        let mut image_commands = Vec::new();
        for frame in frames {
            let (_, frame_envelope) = frame
                .source
                .prepare_cleanup_after_failure(&frame.candidate, &[], maximum_output, &generation)
                .map_err(|error| {
                    BindingError::invalid_state(format!(
                        "native Kitty runtime cleanup could not be retained: {error}"
                    ))
                })?;
            collect_runtime_kitty_cleanup_commands(
                &frame_envelope,
                &mut seen,
                &mut placement_commands,
                &mut image_commands,
            )?;
        }
        collect_runtime_kitty_cleanup_commands(
            &current_envelope,
            &mut seen,
            &mut placement_commands,
            &mut image_commands,
        )?;
        let mut envelope = KittyFrameEnvelope::new(Vec::new());
        for command in placement_commands.into_iter().chain(image_commands) {
            envelope.push_graphics(command);
        }
        if envelope.len() > maximum_output {
            return Err(BindingError::invalid_state(
                "native Kitty runtime cleanup exceeds the terminal output budget",
            ));
        }
        if envelope.is_empty() {
            self.graphics_cleanup = None;
        } else {
            self.graphics_cleanup = Some(KittyGraphicsCleanup {
                source_route_generation: generation.route().to_owned(),
                candidate,
                envelope,
            });
        }
        Ok(())
    }

    fn retain_runtime_kitty_frame(
        &mut self,
        envelope: &KittyFrameEnvelope,
        source: KittyFrameBridge,
        candidate: KittyFrameBridge,
    ) -> BindingResult<()> {
        let expectations = runtime_kitty_reply_expectations(envelope.as_bytes())?;
        if expectations.is_empty() {
            return Ok(());
        }
        let pending =
            self.runtime_kitty_frames.iter().map(|frame| frame.expectations.len()).sum::<usize>();
        let total = pending
            .checked_add(expectations.len())
            .ok_or_else(|| BindingError::invalid_state("native Kitty reply state overflowed"))?;
        if total > MAX_RUNTIME_KITTY_REPLIES {
            self.trusted_graphics = None;
            self.invalidate_graphics_after_runtime_failure(&[RuntimeKittyFrame {
                generation: self.probe_generation(),
                submitted_at: self.runtime_kitty_clock.now_ms(),
                expectations,
                source,
                candidate,
            }])?;
            return Err(BindingError::invalid_state("native Kitty runtime reply budget exhausted"));
        }
        let generation = self.probe_generation();
        self.runtime_kitty_frames.push_back(RuntimeKittyFrame {
            generation,
            submitted_at: self.runtime_kitty_clock.now_ms(),
            expectations,
            source,
            candidate,
        });
        Ok(())
    }

    fn recover_graphics_cleanup(
        &mut self,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> BindingResult<()> {
        let Some(cleanup) = self.graphics_cleanup.take() else {
            return Ok(());
        };
        let generation = self.probe_generation();
        if cleanup.source_route_generation != generation.route() {
            let maximum_output = match self.maximum_output() {
                Ok(maximum_output) => maximum_output,
                Err(error) => {
                    self.graphics_cleanup = Some(cleanup);
                    return Err(error);
                }
            };
            let (candidate, _) = match self.graphics.prepare_cleanup_for_generation(
                &[],
                maximum_output,
                &generation,
            ) {
                Ok(result) => result,
                Err(error) => {
                    self.graphics_cleanup = Some(cleanup);
                    return Err(BindingError::invalid_input(format!(
                        "native graphics cleanup generation reset failed: {error}"
                    )));
                }
            };
            // A failed multi-chunk frame fences the session even when its
            // graphics belong to a route that is no longer current. The
            // replacement endpoint must close any partial control sequence,
            // then clear that fence without sending stale Kitty deletes.
            if let Err(error) = self.clear_output_fence_after_cleanup() {
                self.graphics_cleanup = Some(cleanup);
                return Err(error);
            }
            self.graphics = candidate;
            return Ok(());
        }
        if let Err(error) = self.clear_output_fence_after_cleanup() {
            self.graphics_cleanup = Some(cleanup);
            return Err(error);
        }
        let source = self.graphics.clone();
        let result = self.write_frame_envelope(&cleanup.envelope, None, maximum_writes, cancel);
        match result {
            Ok(_) => {
                self.graphics = cleanup.candidate;
                self.retain_runtime_kitty_frame(&cleanup.envelope, source, self.graphics.clone())?;
                Ok(())
            }
            Err(error) => {
                self.graphics_cleanup = Some(cleanup);
                Err(error)
            }
        }
    }

    fn prepare_graphics_failure_cleanup(
        &mut self,
        candidate: &KittyFrameBridge,
        maximum_output: usize,
    ) -> BindingResult<Option<KittyGraphicsCleanup>> {
        if !candidate.has_state() && !self.graphics.has_state() {
            return Ok(None);
        }
        #[cfg(test)]
        if self
            .cleanup_preparation_failure_hook
            .as_ref()
            .is_some_and(|hook| hook.swap(false, Ordering::AcqRel))
        {
            return Err(BindingError::invalid_state(
                "injected native graphics cleanup preparation failure",
            ));
        }
        let generation = self.probe_generation();
        let (cleanup_candidate, envelope) = self
            .graphics
            .prepare_cleanup_after_failure(candidate, &[], maximum_output, &generation)
            .map_err(|error| {
                BindingError::invalid_state(format!(
                    "native graphics failure cleanup could not be retained: {error}"
                ))
            })?;
        Ok(Some(KittyGraphicsCleanup {
            source_route_generation: generation.route().to_owned(),
            candidate: cleanup_candidate,
            envelope,
        }))
    }

    pub(super) fn write_committed_graphics_frame(
        &mut self,
        cell_bytes: &[u8],
        graphics: Option<&sytui_engine::GraphicsFramePlan>,
        maximum_writes: usize,
        cancel: &AtomicBool,
    ) -> Result<WriteReceipt, CommittedFrameError> {
        self.poll_runtime_kitty_replies().map_err(CommittedFrameError::Output)?;
        self.recover_graphics_cleanup(maximum_writes, cancel)
            .map_err(CommittedFrameError::Output)?;
        let maximum_output = self.maximum_output().map_err(CommittedFrameError::Preparation)?;
        let maximum_encoded_bytes = graphics
            .map_or(sytui_terminal::MAX_KITTY_ENCODED_BYTES, |graphics| {
                graphics.budget().max_encoded_bytes
            });
        let plan = graphics.and_then(|graphics| {
            if graphics.is_cell_only_fallback() {
                return None;
            }
            // A plan with only near-visible resources has no immediate
            // placement output but still needs the bridge to warm its
            // bounded image residency for the next virtualized scroll.
            if graphics.is_noop() && graphics.resources().is_empty() {
                None
            } else {
                self.lower_committed_graphics(graphics, cell_bytes.len(), maximum_output)
            }
        });
        let Some(plan) = plan else {
            let source = self.graphics.clone();
            let generation = self.probe_generation();
            let (candidate, envelope) = self
                .graphics
                .prepare_cleanup_for_generation(cell_bytes, maximum_output, &generation)
                .map_err(|error| {
                    CommittedFrameError::Preparation(BindingError::invalid_input(format!(
                        "native graphics cleanup failed: {error}"
                    )))
                })?;
            // A failed cell write cannot be repaired by replaying the same
            // bytes before a full recovery frame. Retain only graphics
            // cleanup; the next attempted frame supplies its own cells.
            let (failure_candidate, failure_envelope) = self
                .graphics
                .prepare_cleanup_for_generation(&[], maximum_output, &generation)
                .map_err(|error| {
                    CommittedFrameError::Preparation(BindingError::invalid_input(format!(
                        "native graphics failure cleanup failed: {error}"
                    )))
                })?;
            let receipt = match self.write_frame_envelope(&envelope, None, maximum_writes, cancel) {
                Ok(receipt) => receipt,
                Err(error) => {
                    let generation = self.probe_generation();
                    self.graphics_cleanup = Some(KittyGraphicsCleanup {
                        source_route_generation: generation.route().to_owned(),
                        candidate: failure_candidate,
                        envelope: failure_envelope,
                    });
                    return Err(CommittedFrameError::Output(error));
                }
            };
            self.graphics = candidate;
            self.retain_runtime_kitty_frame(&envelope, source, self.graphics.clone())
                .map_err(CommittedFrameError::Output)?;
            return Ok(receipt);
        };
        let Some(trusted) = self.trusted_graphics_evidence() else {
            return Err(CommittedFrameError::Preparation(BindingError::invalid_state(
                "native terminal graphics evidence is unavailable",
            )));
        };
        let trusted_geometry = trusted.geometry.clone();
        let trusted_graphics = trusted.graphics.clone();
        let source = self.graphics.clone();
        self.reserve_graphics_upload().map_err(CommittedFrameError::Preparation)?;
        let result = (|| -> Result<WriteReceipt, CommittedFrameError> {
            let (candidate, envelope) = self
                .graphics
                .prepare_with_graphics_budget(
                    cell_bytes,
                    &plan,
                    Some(&trusted_geometry),
                    Some(&trusted_graphics),
                    maximum_output,
                    maximum_encoded_bytes,
                )
                .map_err(|error| {
                    CommittedFrameError::Preparation(BindingError::invalid_input(format!(
                        "native graphics frame assembly failed: {error}"
                    )))
                })?;
            let failure_cleanup = self
                .prepare_graphics_failure_cleanup(&candidate, maximum_output)
                .map_err(CommittedFrameError::Preparation)?;
            let receipt = match self.write_frame_envelope(&envelope, None, maximum_writes, cancel) {
                Ok(receipt) => receipt,
                Err(error) => {
                    // A one-chunk transfer can fail without setting the session
                    // fence even though the terminal may retain its image id.
                    // Retain a bounded delete candidate for every failed frame;
                    // the next write clears it only after cleanup succeeds.
                    if let Some(cleanup) = failure_cleanup {
                        self.graphics_cleanup = Some(cleanup);
                    }
                    return Err(CommittedFrameError::Output(error));
                }
            };
            self.graphics = candidate;
            self.retain_runtime_kitty_frame(&envelope, source, self.graphics.clone())
                .map_err(CommittedFrameError::Output)?;
            Ok(receipt)
        })();
        self.release_graphics_upload();
        result
    }

    pub(super) fn resize(&mut self, columns: u16, rows: u16) -> BindingResult<TerminalSize> {
        if columns == 0 || rows == 0 {
            return Err(BindingError::invalid_input("native terminal dimensions must be non-zero"));
        }
        let result = match &mut self.backend {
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
        };
        if result.is_ok() {
            self.trusted_graphics = None;
            self.runtime_kitty_frames.clear();
            self.graphics.invalidate_cell_cache();
            self.resize_generation = self.resize_generation.saturating_add(1);
            #[cfg(test)]
            if self.test_graphics {
                self.refresh_trusted_graphics_for_worker()?;
            }
            if (self.geometry_probe.is_some() || self.kitty_probe.is_some())
                && self.reset_graphics_probes_after_resize().is_err()
            {
                self.disable_graphics_probes();
            }
        }
        result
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
        let cancel = AtomicBool::new(false);
        let maximum_writes = self.maximum_output()?.max(1);
        self.recover_graphics_cleanup(maximum_writes, &cancel)?;
        if self.graphics.has_state() {
            let maximum_output = self.maximum_output()?;
            let generation = self.probe_generation();
            let (candidate, envelope) = self
                .graphics
                .prepare_cleanup_for_generation(&[], maximum_output, &generation)
                .map_err(|error| {
                    BindingError::invalid_input(format!("native graphics cleanup failed: {error}"))
                })?;
            match self.write_frame_envelope(&envelope, None, maximum_writes, &cancel) {
                Ok(_) => self.graphics = candidate,
                Err(error) => {
                    let generation = self.probe_generation();
                    self.graphics_cleanup = Some(KittyGraphicsCleanup {
                        source_route_generation: generation.route().to_owned(),
                        candidate,
                        envelope,
                    });
                    return Err(error);
                }
            }
        }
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

fn collect_runtime_kitty_cleanup_commands(
    envelope: &KittyFrameEnvelope,
    seen: &mut BTreeSet<Vec<u8>>,
    placement_commands: &mut Vec<Vec<u8>>,
    image_commands: &mut Vec<Vec<u8>>,
) -> BindingResult<()> {
    let bytes = envelope.as_bytes();
    let mut offset = 0;
    while let Some(relative) = bytes[offset..]
        .windows(sytui_terminal::KITTY_APC_PREFIX.len())
        .position(|window| window == sytui_terminal::KITTY_APC_PREFIX)
    {
        let start = offset + relative + sytui_terminal::KITTY_APC_PREFIX.len();
        let Some(terminator) = bytes[start..]
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
        else {
            return Err(BindingError::invalid_state(
                "native Kitty cleanup has an unterminated APC command",
            ));
        };
        let end = start + terminator + sytui_terminal::KITTY_APC_TERMINATOR.len();
        let body = &bytes[start..start + terminator];
        let command_end = body.iter().position(|byte| *byte == b';').unwrap_or(body.len());
        if command_end > MAX_RUNTIME_KITTY_COMMAND_BYTES {
            return Err(BindingError::invalid_state(
                "native Kitty cleanup command exceeds the reply correlation bound",
            ));
        }
        let command = std::str::from_utf8(&body[..command_end]).map_err(|_| {
            BindingError::invalid_state("native Kitty cleanup command is not valid UTF-8")
        })?;
        let mut action = None;
        let mut has_placement = false;
        for field in command.split(',') {
            let Some((key, value)) = field.split_once('=') else { continue };
            match key {
                "a" => action = value.as_bytes().first().copied(),
                "p" => has_placement = true,
                _ => {}
            }
        }
        if action == Some(b'd') {
            let command = bytes[start - sytui_terminal::KITTY_APC_PREFIX.len()..end].to_vec();
            if seen.insert(command.clone()) {
                if has_placement {
                    placement_commands.push(command);
                } else {
                    image_commands.push(command);
                }
            }
        }
        offset = end;
    }
    Ok(())
}

fn runtime_kitty_reply_expectations(
    bytes: &[u8],
) -> BindingResult<Vec<RuntimeKittyReplyExpectation>> {
    let mut expectations = Vec::new();
    let mut offset = 0;
    while let Some(relative) = bytes[offset..]
        .windows(sytui_terminal::KITTY_APC_PREFIX.len())
        .position(|window| window == sytui_terminal::KITTY_APC_PREFIX)
    {
        let start = offset + relative + sytui_terminal::KITTY_APC_PREFIX.len();
        let Some(terminator) = bytes[start..]
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
        else {
            return Err(BindingError::invalid_state(
                "native Kitty frame has an unterminated APC command",
            ));
        };
        let body = &bytes[start..start + terminator];
        let command_end = body.iter().position(|byte| *byte == b';').unwrap_or(body.len());
        if command_end > MAX_RUNTIME_KITTY_COMMAND_BYTES {
            return Err(BindingError::invalid_state(
                "native Kitty frame command exceeds the reply correlation bound",
            ));
        }
        if let Ok(command) = std::str::from_utf8(&body[..command_end]) {
            let mut action = None;
            let mut image = None;
            let mut placement = None;
            let mut quiet = None;
            for field in command.split(',') {
                let Some((key, value)) = field.split_once('=') else { continue };
                match key {
                    "a" => action = value.as_bytes().first().copied(),
                    "i" => image = parse_runtime_kitty_id(value),
                    "p" => placement = parse_runtime_kitty_id(value),
                    "q" => quiet = value.parse::<u8>().ok().and_then(KittyQuiet::from_wire),
                    _ => {}
                }
            }
            let operation = match action {
                Some(b't' | b'T') => Some(RuntimeKittyOperation::Upload),
                Some(b'p') if image.is_some() && placement.is_some() => {
                    Some(RuntimeKittyOperation::Placement)
                }
                Some(b'd') if image.is_some() => Some(RuntimeKittyOperation::Delete),
                _ => None,
            };
            if let (Some(operation), Some(image)) = (operation, image) {
                let mut reply = format!("Gi={image}");
                if matches!(operation, RuntimeKittyOperation::Placement)
                    || (matches!(operation, RuntimeKittyOperation::Delete) && placement.is_some())
                {
                    if let Some(placement) = placement {
                        reply.push_str(&format!(",p={placement}"));
                    }
                }
                if !quiet.is_some_and(KittyQuiet::suppresses_failures) {
                    expectations.push(RuntimeKittyReplyExpectation {
                        command: reply,
                        operation,
                        requires_success: !matches!(operation, RuntimeKittyOperation::Delete)
                            && !quiet.is_some_and(KittyQuiet::suppresses_success),
                    });
                    if expectations.len() > MAX_RUNTIME_KITTY_REPLIES {
                        return Err(BindingError::invalid_state(
                            "native Kitty frame reply count exceeds the correlation bound",
                        ));
                    }
                }
            }
        }
        offset = start + terminator + sytui_terminal::KITTY_APC_TERMINATOR.len();
    }
    Ok(expectations)
}

fn parse_runtime_kitty_id(value: &str) -> Option<u32> {
    if value.is_empty() || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let value = value.parse::<u32>().ok()?;
    (value > 0).then_some(value)
}

fn resident_graphics_resources(
    graphics: &sytui_engine::GraphicsFramePlan,
    plan: &KittyFramePlan,
) -> Option<(Vec<KittyFrameResource>, usize)> {
    let resident_resource_keys = plan.resident_resource_keys();
    let resident_resources = plan
        .placements
        .iter()
        .filter(|placement| {
            resident_resource_keys.contains(&(placement.resource_id, placement.resource_generation))
                && graphics.placements().iter().any(|source| {
                    source.id() == placement.id
                        && graphics.admits_placement_source_order(source.source_order())
                })
        })
        .map(|placement| (placement.resource_id, placement.resource_generation))
        .collect::<std::collections::BTreeSet<_>>();
    let mut resources = Vec::new();
    let mut bytes = 0_usize;
    for resource in graphics.resources() {
        if !resident_resources
            .contains(&(resource.resource().get(), resource.resource().generation()))
        {
            continue;
        }
        bytes = bytes.checked_add(resource.rgba().len())?;
        resources.push(KittyFrameResource {
            id: resource.resource().get(),
            generation: resource.resource().generation(),
            width: resource.width(),
            height: resource.height(),
            rgba: resource.rgba().to_owned(),
        });
    }
    Some((resources, bytes))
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

    use sytui_engine::{
        Engine, FramePipelineOptions, GraphicsBudget, LayoutViewport, PixelDimensions,
        PixelGeometry, PixelGeometryEvidence, PixelGeometryGeneration, PixelGeometryWitness,
    };
    use sytui_protocol::{
        BoundedText, CURRENT_PROTOCOL_REVISION, HostHandle, MAX_TEXT_BYTES, Mutation,
        MutationBatch, NodeGeneration, NodeId, PropertyValue, SessionId, TransactionId,
    };
    use sytui_terminal::{InputEvent, InputReplyKind, TerminalIoError};

    use crate::pixel_surface::PixelSurfaceLedger;

    use super::{
        CommittedFrameError, MAX_RUNTIME_KITTY_REPLIES, NativeTerminal, NativeTerminalBackend,
        OutputDelayHook, RUNTIME_KITTY_REPLY_DEADLINE_MS, TerminalSize,
    };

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

    fn handle(node: u64) -> HostHandle {
        HostHandle::new(
            SessionId::new(1).expect("session"),
            NodeId::new(node).expect("node"),
            NodeGeneration::new(1).expect("generation"),
        )
    }

    fn text(value: &str) -> BoundedText {
        BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
    }

    fn kitty_reply(
        session_generation: u64,
        route_generation: &str,
        command: &str,
        payload: &str,
    ) -> sytui_terminal::TerminalInputEvent {
        sytui_terminal::TerminalInputEvent {
            session_generation,
            route_generation: route_generation.to_owned(),
            event: InputEvent::Reply {
                kind: InputReplyKind::Apc,
                command: command.to_owned(),
                payload: payload.to_owned(),
            },
        }
    }

    #[test]
    fn retained_engine_graphics_are_consumed_by_the_native_bridge() {
        let root = handle(1);
        let label = handle(2);
        let batch = MutationBatch::new(
            CURRENT_PROTOCOL_REVISION,
            vec![
                Mutation::CreateRoot { handle: root },
                Mutation::CreateText { handle: label, parent: root, text: text("label") },
                Mutation::SetStyle {
                    handle: root,
                    name: text("width"),
                    value: PropertyValue::Integer(4),
                },
                Mutation::SetStyle {
                    handle: root,
                    name: text("height"),
                    value: PropertyValue::Integer(1),
                },
                Mutation::SetStyle {
                    handle: root,
                    name: text("background"),
                    value: PropertyValue::Text(text("blue")),
                },
                Mutation::SetStyle {
                    handle: root,
                    name: text("shadow"),
                    value: PropertyValue::Text(text("0,0,1,0,black")),
                },
                Mutation::SetStyle {
                    handle: root,
                    name: text("opacity"),
                    value: PropertyValue::Integer(128),
                },
                Mutation::Append { parent: root, child: label },
                Mutation::Commit { transaction: TransactionId::new(1).expect("transaction") },
            ],
        )
        .expect("batch");
        let mut engine = Engine::new();
        engine.apply_batch(&batch).expect("batch applies");
        let layout = engine.layout(LayoutViewport { columns: 4, rows: 1 }).expect("layout");
        let generation = PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
        let cell = PixelDimensions::try_new(8, 16).expect("cell");
        let window = PixelDimensions::try_new(32, 16).expect("window");
        let witness = PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            PixelGeometryEvidence::observed(cell, generation.clone()),
            PixelGeometryEvidence::observed(window, generation.clone()),
        )
        .expect("witness");
        let geometry = PixelGeometry::from_observed(&layout, Some(&witness), &generation)
            .expect("projection")
            .expect("geometry");
        let frame = engine
            .commit_frame_with_pixel_geometry(FramePipelineOptions::new(4), geometry)
            .expect("frame");
        assert!(!frame.graphics().resources().is_empty());

        let mut terminal = NativeTerminal::new_injected(4, 1, 4 * 1024 * 1024).expect("terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 4, 1, 8, 16, 32, 16)
            .expect("graphics evidence");
        terminal
            .write_committed_graphics_frame(
                frame.ansi().bytes(),
                Some(frame.graphics()),
                8,
                &AtomicBool::new(false),
            )
            .expect("graphics output");
        assert_eq!(terminal.graphics_uploads_in_flight, 0);
        let output = terminal.take_output(usize::MAX).expect("output");
        assert!(output.windows(4).any(|window| window == b"a=t,"));
    }

    #[test]
    fn unproven_graphics_fall_back_to_cells_without_kitty_controls() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        let plan = committed_graphics_fixture(0);

        terminal
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect("cell fallback");
        let output = terminal.take_output(usize::MAX).expect("output");

        assert_eq!(output, b"cells");
        assert!(!output.windows(3).any(|window| window == b"\x1b_G"));
    }

    #[test]
    fn zero_session_graphics_evidence_falls_back_to_cells() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(0, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("zero-generation test evidence");
        terminal.test_graphics = true;
        let evidence = terminal.trusted_graphics.as_mut().expect("trusted graphics");
        evidence.graphics.encoding = sytui_terminal::GraphicsCapabilityProfile::partial(0);
        evidence.graphics.composition = sytui_terminal::CompositionCapabilities::supported(0);

        assert!(terminal.trusted_graphics_geometry().is_none());
        terminal
            .write_committed_graphics_frame(
                b"cells",
                Some(&committed_graphics_fixture(0)),
                8,
                &AtomicBool::new(false),
            )
            .expect("cell fallback");
        let output = terminal.take_output(usize::MAX).expect("output");
        assert_eq!(output, b"cells");
        assert!(!output.windows(3).any(|window| window == b"\x1b_G"));
    }

    #[test]
    fn failed_graphics_output_releases_the_upload_slot() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        queue_write_results(&terminal, [Err(TerminalIoError::Failed)]);

        let result = terminal.write_committed_graphics_frame(
            b"cells",
            Some(&plan),
            8,
            &AtomicBool::new(false),
        );
        assert!(result.is_err());
        assert_eq!(terminal.graphics_uploads_in_flight, 0);
    }

    #[test]
    fn kitty_upload_error_downgrades_and_cleans_before_cells() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        let initial = terminal.take_output(usize::MAX).expect("initial output");
        assert!(initial.windows(4).any(|window| window == b"a=t,"));

        let error = terminal
            .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "EINVAL: upload rejected"), 1)
            .expect_err("upload error reply");
        assert!(error.message().contains("upload"));
        assert!(terminal.trusted_graphics.is_none());
        assert!(terminal.graphics_cleanup.is_some());

        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("cell fallback");
        let output = terminal.take_output(usize::MAX).expect("fallback output");
        assert!(output.windows(4).any(|window| window == b"a=d,"));
        assert!(!output.windows(4).any(|window| window == b"a=t,"));
        assert!(output.ends_with(b"cells"));
        assert!(terminal.graphics_cleanup.is_none());
    }

    #[test]
    fn kitty_malformed_upload_reply_downgrades_without_emitting_more_graphics() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        terminal
            .write_committed_graphics_frame(
                b"",
                Some(&committed_graphics_fixture(0)),
                8,
                &AtomicBool::new(false),
            )
            .expect("graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        let error = terminal
            .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", ""), 1)
            .expect_err("malformed upload reply");
        assert!(error.message().contains("malformed"));
        assert!(terminal.trusted_graphics.is_none());
        assert!(terminal.graphics_cleanup.is_some());

        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("cell fallback");
        let output = terminal.take_output(usize::MAX).expect("fallback output");
        assert!(output.windows(4).any(|window| window == b"a=d,"));
        assert!(!output.windows(4).any(|window| window == b"a=t,"));
        assert!(output.ends_with(b"cells"));
    }

    #[test]
    fn kitty_placement_error_downgrades_and_cleans_before_cells() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");
        terminal
            .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK"), 1)
            .expect("upload acknowledgement");

        let error = terminal
            .observe_probe_record(
                &kitty_reply(7, "kitty", "Gi=1,p=1", "EINVAL: placement rejected"),
                2,
            )
            .expect_err("placement error reply");
        assert!(error.message().contains("placement"));
        assert!(terminal.trusted_graphics.is_none());
        assert!(terminal.graphics_cleanup.is_some());

        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("cell fallback");
        let output = terminal.take_output(usize::MAX).expect("fallback output");
        assert!(output.windows(4).any(|window| window == b"a=d,"));
        assert!(!output.windows(4).any(|window| window == b"a=t,"));
        assert!(output.ends_with(b"cells"));
        assert!(terminal.graphics_cleanup.is_none());
    }

    #[test]
    fn kitty_delete_error_retains_ownership_for_retry_and_close() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");
        terminal
            .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1", "OK"), 1)
            .expect("upload acknowledgement");
        terminal
            .observe_probe_record(&kitty_reply(7, "kitty", "Gi=1,p=1", "OK"), 2)
            .expect("placement acknowledgement");

        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("initial cell cleanup");
        let _ = terminal.take_output(usize::MAX).expect("initial cleanup output");
        assert!(!terminal.graphics.has_state());

        let error = terminal
            .observe_probe_record(
                &kitty_reply(7, "kitty", "Gi=1,p=1", "ENOENT: placement missing"),
                3,
            )
            .expect_err("delete error reply");
        assert!(error.message().contains("delete"));
        assert!(terminal.graphics_cleanup.is_some());

        terminal
            .write_committed_graphics_frame(b"retry", None, 8, &AtomicBool::new(false))
            .expect("delete retry and cell fallback");
        let output = terminal.take_output(usize::MAX).expect("retry output");
        assert!(output.windows(4).any(|window| window == b"a=d,"));
        assert!(output.ends_with(b"retry"));
        assert!(terminal.graphics_cleanup.is_none());

        terminal.close().expect("close after delete error");
        terminal.close().expect("idempotent close");
    }

    #[test]
    fn kitty_required_reply_timeout_downgrades_before_cells() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        terminal
            .write_committed_graphics_frame(
                b"",
                Some(&committed_graphics_fixture(0)),
                8,
                &AtomicBool::new(false),
            )
            .expect("graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1);
        terminal.poll_runtime_kitty_replies_now().expect("required reply timeout poll");
        assert!(terminal.trusted_graphics.is_none());
        assert!(terminal.graphics_cleanup.is_some());
    }

    #[test]
    fn commit_time_kitty_timeout_revokes_pixel_surface_authority() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal.test_graphics = true;
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let evidence = terminal.trusted_graphics.as_mut().expect("trusted graphics");
        evidence.graphics.encoding = sytui_terminal::GraphicsCapabilityProfile::partial(7);
        evidence.graphics.composition = sytui_terminal::CompositionCapabilities::supported(7);

        let ledger = PixelSurfaceLedger::new(1);
        ledger
            .update_authority(terminal.trusted_pixel_surface_geometry())
            .expect("initial authority");
        assert!(ledger.capability().is_ok());
        let commit_epoch = ledger.invalidate_authority(1).expect("commit invalidation");
        terminal
            .write_committed_graphics_frame(
                b"",
                Some(&committed_graphics_fixture(0)),
                8,
                &AtomicBool::new(false),
            )
            .expect("graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");
        assert!(
            ledger
                .complete_authority_operation(
                    commit_epoch,
                    terminal.trusted_pixel_surface_authority(),
                )
                .expect("commit publication")
        );
        assert!(ledger.capability().is_ok());

        let timeout_epoch = ledger.invalidate_authority(1).expect("timeout invalidation");
        terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1);
        terminal.poll_runtime_kitty_replies_now().expect("required reply timeout poll");
        assert!(
            ledger
                .complete_authority_operation(
                    timeout_epoch,
                    terminal.trusted_pixel_surface_authority(),
                )
                .expect("timeout publication")
        );
        assert!(ledger.capability().is_err());
    }

    #[test]
    fn earlier_runtime_kitty_failure_cleans_later_frame_candidates() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let initial = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"", Some(&initial), 8, &AtomicBool::new(false))
            .expect("initial graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        let moved = committed_graphics_fixture_at(
            0,
            sytui_engine::PaintRect::new(8, 0, 8, 16),
            Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
        );
        terminal
            .write_committed_graphics_frame(b"", Some(&moved), 8, &AtomicBool::new(false))
            .expect("moved graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("moved output");

        terminal
            .observe_probe_record(
                &kitty_reply(7, "kitty", "Gi=1", "EINVAL: initial upload rejected"),
                1,
            )
            .expect_err("initial upload error");
        assert!(terminal.graphics_cleanup.is_some());

        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("ordered cleanup and cell fallback");
        let output = terminal.take_output(usize::MAX).expect("cleanup output");
        let first_placement = output
            .windows(6)
            .position(|window| window == b"p=1,d=")
            .expect("first placement delete");
        let second_placement = output
            .windows(6)
            .position(|window| window == b"p=2,d=")
            .expect("second placement delete");
        let image_free =
            output.windows(3).position(|window| window == b"d=I").expect("image delete");
        assert!(first_placement < second_placement);
        assert!(second_placement < image_free);
        assert!(output.ends_with(b"cells"));
        assert!(!terminal.has_graphics_state());
    }

    #[test]
    fn quiet_runtime_kitty_replies_expire_without_queue_growth_or_trust_loss() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");

        for index in 0..MAX_RUNTIME_KITTY_REPLIES.saturating_add(64) {
            let now = u64::try_from(index).expect("test timestamp");
            terminal.set_runtime_kitty_time_for_test(now);
            let id = index.saturating_add(1);
            let envelope = sytui_terminal::KittyFrameEnvelope::new(
                format!("\x1b_Ga=t,q=1,i={id};payload\x1b\\").into_bytes(),
            );
            terminal
                .retain_runtime_kitty_frame(
                    &envelope,
                    sytui_terminal::KittyFrameBridge::new(),
                    sytui_terminal::KittyFrameBridge::new(),
                )
                .expect("quiet reply tracking");
            terminal.set_runtime_kitty_time_for_test(
                now.saturating_add(RUNTIME_KITTY_REPLY_DEADLINE_MS),
            );
            terminal.poll_runtime_kitty_replies_now().expect("quiet reply expiry");
            assert!(terminal.next_runtime_kitty_reply_deadline().is_none());
        }
        assert!(terminal.trusted_graphics.is_some());
        assert!(terminal.runtime_kitty_frames.is_empty());
    }

    #[test]
    fn quiet_runtime_kitty_reply_still_accepts_negative_acknowledgements() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let envelope =
            sytui_terminal::KittyFrameEnvelope::new("\x1b_Ga=t,q=1,i=99;payload\x1b\\".to_owned());
        terminal
            .retain_runtime_kitty_frame(
                &envelope,
                sytui_terminal::KittyFrameBridge::new(),
                sytui_terminal::KittyFrameBridge::new(),
            )
            .expect("quiet reply tracking");
        let error = terminal
            .observe_probe_record(&kitty_reply(7, "kitty", "Gi=99", "EINVAL"), 1)
            .expect_err("quiet reply error");
        assert!(error.message().contains("upload"));
        assert!(terminal.trusted_graphics.is_none());
    }

    #[test]
    fn silent_runtime_kitty_q2_has_no_expectations_or_reply_deadline() {
        let envelope =
            sytui_terminal::KittyFrameEnvelope::new("\x1b_Ga=t,q=2,i=99;payload\x1b\\".to_owned());
        assert!(
            super::runtime_kitty_reply_expectations(envelope.as_bytes())
                .expect("silent q2 expectation parsing")
                .is_empty()
        );

        for payload in ["OK", "EINVAL"] {
            let mut terminal =
                NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
            terminal
                .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
                .expect("trusted test evidence");
            terminal
                .retain_runtime_kitty_frame(
                    &envelope,
                    sytui_terminal::KittyFrameBridge::new(),
                    sytui_terminal::KittyFrameBridge::new(),
                )
                .expect("silent q2 tracking");
            assert!(terminal.runtime_kitty_frames.is_empty());
            assert!(terminal.next_runtime_kitty_reply_deadline().is_none());
            terminal.set_runtime_kitty_time_for_test(RUNTIME_KITTY_REPLY_DEADLINE_MS + 1);
            terminal.poll_runtime_kitty_replies_now().expect("silent q2 expiry poll");
            assert!(terminal.trusted_graphics.is_some());
            assert!(
                terminal
                    .observe_probe_record(&kitty_reply(7, "kitty", "Gi=99", payload), 1)
                    .is_ok()
            );
            assert!(terminal.trusted_graphics.is_some());
        }
    }

    #[test]
    fn graphics_preparation_failure_does_not_publish_bridge_state() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let mut budget = GraphicsBudget::default_budget();
        budget.max_encoded_bytes = 1;
        let plan = committed_graphics_fixture(0)
            .with_budget(budget)
            .expect("small graphics budget remains a valid plan");

        let result = terminal.write_committed_graphics_frame(
            b"cells",
            Some(&plan),
            8,
            &AtomicBool::new(false),
        );
        assert!(matches!(result, Err(CommittedFrameError::Preparation(_))));
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert_eq!(terminal.graphics.placement_count(), 0);
        assert_eq!(terminal.graphics_uploads_in_flight, 0);
        assert!(!terminal.has_graphics_state());
        assert!(terminal.take_output(usize::MAX).expect("output").is_empty());
    }

    #[test]
    fn cleanup_preparation_failure_emits_no_graphics_bytes() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let hook = Arc::new(AtomicBool::new(true));
        terminal.set_cleanup_preparation_failure_hook(Arc::clone(&hook));
        let failure = terminal
            .write_committed_graphics_frame(
                b"cells",
                Some(&committed_graphics_fixture(0)),
                8,
                &AtomicBool::new(false),
            )
            .expect_err("cleanup preparation failure");
        assert!(matches!(failure, CommittedFrameError::Preparation(_)));
        assert!(!hook.load(Ordering::Acquire));
        assert!(terminal.take_output(usize::MAX).expect("output").is_empty());
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert_eq!(terminal.graphics.placement_count(), 0);
        assert!(!terminal.has_graphics_state());
    }

    #[test]
    fn injected_frame_failure_matrix_preserves_atomic_planes_and_recovers() {
        let plan = committed_graphics_fixture(0);
        let mut baseline =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        baseline
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        baseline
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect("baseline frame");
        let baseline_output = baseline.take_output(usize::MAX).expect("baseline output");
        let graphics_prefixes =
            [0, 1, baseline_output.len() / 2, baseline_output.len().saturating_sub(1)];

        for prefix in graphics_prefixes {
            let mut terminal =
                NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
            terminal
                .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
                .expect("trusted test evidence");
            if prefix == 0 {
                queue_write_results(&terminal, [Ok(0)]);
            } else {
                queue_write_results(&terminal, [Ok(prefix), Err(TerminalIoError::Failed)]);
            }
            let failure = terminal
                .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
                .expect_err("graphics write failure");
            assert!(matches!(failure, CommittedFrameError::Output(_)));
            assert_eq!(terminal.graphics.resource_count(), 0);
            assert_eq!(terminal.graphics.residency_count(), 0);
            assert_eq!(terminal.graphics.placement_count(), 0);
            assert!(terminal.graphics_cleanup.is_some());
            let _ = terminal.take_output(usize::MAX).expect("partial graphics output");

            terminal
                .write_committed_graphics_frame(b"recovered", None, 8, &AtomicBool::new(false))
                .expect("recovery frame");
            let output = terminal.take_output(usize::MAX).expect("recovery output");
            assert!(output.ends_with(b"recovered"));
            assert_eq!(terminal.graphics.resource_count(), 0);
            assert_eq!(terminal.graphics.residency_count(), 0);
            assert_eq!(terminal.graphics.placement_count(), 0);
            assert!(terminal.graphics_cleanup.is_none());
        }

        for prefix in [0, 1, 3, 4] {
            let mut terminal =
                NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
            if prefix == 0 {
                queue_write_results(&terminal, [Ok(0)]);
            } else {
                queue_write_results(&terminal, [Ok(prefix), Err(TerminalIoError::Failed)]);
            }
            let failure = terminal
                .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
                .expect_err("cell write failure");
            assert!(matches!(failure, CommittedFrameError::Output(_)));
            assert_eq!(terminal.graphics.resource_count(), 0);
            assert_eq!(terminal.graphics.residency_count(), 0);
            assert!(terminal.graphics_cleanup.is_some());
            let _ = terminal.take_output(usize::MAX).expect("partial cell output");

            terminal
                .write_committed_graphics_frame(b"recovered", None, 8, &AtomicBool::new(false))
                .expect("cell recovery frame");
            let output = terminal.take_output(usize::MAX).expect("cell recovery output");
            assert!(output.ends_with(b"recovered"));
            assert!(!output.windows(b"cells".len()).any(|window| window == b"cells"));
            assert!(terminal.graphics_cleanup.is_none());
        }
    }

    fn committed_graphics_fixture(source_order: usize) -> sytui_engine::GraphicsFramePlan {
        committed_graphics_fixture_at(
            source_order,
            sytui_engine::PaintRect::new(0, 0, 8, 16),
            Some(sytui_engine::PaintRect::new(0, 0, 8, 16)),
        )
    }

    fn committed_graphics_fixture_at(
        source_order: usize,
        destination: sytui_engine::PaintRect,
        visible_destination: Option<sytui_engine::PaintRect>,
    ) -> sytui_engine::GraphicsFramePlan {
        let layout = sytui_engine::LayoutResult {
            viewport: sytui_engine::LayoutViewport { columns: 10, rows: 5 },
            placements: Vec::new(),
            active_conditions: Vec::new(),
        };
        let generation =
            sytui_engine::PixelGeometryGeneration::new(7, "kitty", 1).expect("generation");
        let cell = sytui_engine::PixelDimensions::try_new(8, 16).expect("cell");
        let window = sytui_engine::PixelDimensions::try_new(80, 80).expect("window");
        let witness = sytui_engine::PixelGeometryWitness::try_new(
            layout.viewport,
            generation,
            sytui_engine::PixelGeometryEvidence::observed(
                cell,
                sytui_engine::PixelGeometryGeneration::new(7, "kitty", 1).expect("generation"),
            ),
            sytui_engine::PixelGeometryEvidence::observed(
                window,
                sytui_engine::PixelGeometryGeneration::new(7, "kitty", 1).expect("generation"),
            ),
        )
        .expect("witness");
        let geometry = sytui_engine::PixelGeometry::from_observed(
            &layout,
            Some(&witness),
            witness.generation(),
        )
        .expect("geometry")
        .expect("geometry witness");
        let resource = sytui_engine::GraphicsFrameResource::new(
            sytui_engine::PaintResourceRef::image(1, 1).expect("resource"),
            64,
            64,
            vec![255; 64 * 64 * 4],
        )
        .expect("frame resource");
        let reference = resource.resource();
        let mut plan = sytui_engine::GraphicsFramePlan::for_geometry(&geometry);
        plan.push_resource(resource).expect("resource admission");
        let placement = sytui_engine::GraphicsFramePlacement::new(1, reference, destination)
            .with_source_order(source_order)
            .with_visible_destination(visible_destination);
        plan.push_placement(placement).expect("placement admission");
        plan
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
    fn pixel_surface_authority_requires_more_than_media_only_evidence() {
        let mut terminal = NativeTerminal::new_injected(80, 24, 1024).expect("injected terminal");
        terminal.test_graphics = true;
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 80, 24, 8, 16, 640, 384)
            .expect("trusted test evidence");
        assert!(terminal.trusted_pixel_surface_geometry().is_none());

        let evidence = terminal.trusted_graphics.as_mut().expect("trusted graphics");
        evidence.graphics.encoding = sytui_terminal::GraphicsCapabilityProfile::partial(7);
        evidence.graphics.composition = sytui_terminal::CompositionCapabilities::supported(7);
        assert!(terminal.trusted_pixel_surface_geometry().is_some());
    }

    #[test]
    fn committed_graphics_resize_abandons_stale_placements_before_cells() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("initial graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        assert_eq!(terminal.resize(12, 6).expect("resize"), TerminalSize::new(12, 6));
        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("resize cleanup frame");
        assert_eq!(
            terminal.take_output(usize::MAX).expect("resize cleanup output"),
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\cells"
        );
        assert!(!terminal.has_graphics_state());
    }

    #[test]
    fn committed_near_graphics_warms_without_emitting_a_hidden_placement() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan =
            committed_graphics_fixture_at(0, sytui_engine::PaintRect::new(80, 0, 8, 16), None);
        terminal
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect("near graphics frame");
        let output = terminal.take_output(usize::MAX).expect("output");
        assert!(output.windows(4).any(|window| window == b"a=t,"));
        assert!(!output.windows(4).any(|window| window == b"a=p,"));
        assert!(output.ends_with(b"cells"));
        assert_eq!(terminal.graphics.residency_count(), 1);
        assert_eq!(terminal.graphics.placement_count(), 0);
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

    #[test]
    fn output_fenced_graphics_frame_recovers_before_the_next_cell_frame() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        queue_write_results(&terminal, [Ok(10_000), Err(TerminalIoError::Failed)]);
        let result =
            terminal.write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false));
        let error = result.expect_err("partial transfer must fail");
        assert!(error.is_output_fenced());
        let _ = terminal.take_output(usize::MAX).expect("partial output");

        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("recovery cleanup and cell frame");
        let output = terminal.take_output(usize::MAX).expect("recovered output");
        assert!(output.windows(4).any(|window| window == b"a=d,"));
        assert!(output.ends_with(b"cells"));
    }

    #[test]
    fn output_fence_clears_when_failed_graphics_route_is_replaced() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        queue_write_results(&terminal, [Ok(10_000), Err(TerminalIoError::Failed)]);
        let failure = terminal
            .write_committed_graphics_frame(
                b"",
                Some(&committed_graphics_fixture(0)),
                8,
                &AtomicBool::new(false),
            )
            .expect_err("partial transfer must fail");
        assert!(failure.is_output_fenced());
        let _ = terminal.take_output(usize::MAX).expect("partial output");

        terminal
            .install_trusted_graphics_for_test(8, "replacement", 10, 5, 8, 16, 80, 80)
            .expect("replacement test evidence");
        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("replacement route recovery");
        let output = terminal.take_output(usize::MAX).expect("recovered output");
        assert_eq!(output, b"cells");
        assert!(!output.windows(4).any(|window| window == b"a=d,"));
        assert!(terminal.graphics_cleanup.is_none());
        assert!(!terminal.graphics.has_state());
    }

    #[test]
    fn committed_promotion_fallback_suppresses_the_graphics_placement() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let text = sytui_engine::PaintNode::native_text_with_source(
            sytui_engine::PaintResourceRef::native_text(7, 1).expect("text resource"),
            sytui_engine::PaintRect::new(0, 0, 4, 2),
            sytui_engine::NativeTextSource::new("text").expect("source"),
        );
        let paint = sytui_engine::PaintIR::from_nodes(vec![sytui_engine::PaintNode::transform(
            sytui_engine::PaintRect::new(0, 0, 4, 2),
            sytui_engine::PaintTransform::translation(1, 0),
            vec![text],
        )])
        .expect("paint");
        let plan = committed_graphics_fixture(1)
            .with_paint_profile(paint, sytui_engine::RasterPromotionProfile::unsupported())
            .expect("promotion analysis");
        terminal
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect("cell fallback");
        let output = terminal.take_output(usize::MAX).expect("output");
        assert_eq!(output, b"cells");
    }

    #[test]
    fn cleanup_failure_retains_old_graphics_ownership_for_retry() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"", Some(&plan), 8, &AtomicBool::new(false))
            .expect("initial graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        queue_write_results(&terminal, [Err(TerminalIoError::Failed)]);
        assert!(
            terminal.write_committed_graphics_frame(b"", None, 8, &AtomicBool::new(false)).is_err()
        );
        assert!(terminal.graphics.has_state());

        terminal
            .write_committed_graphics_frame(b"", None, 8, &AtomicBool::new(false))
            .expect("cleanup retry");
        assert!(!terminal.graphics.has_state());
        let output = terminal.take_output(usize::MAX).expect("cleanup output");
        assert!(output.windows(4).any(|window| window == b"a=d,"));
    }

    #[test]
    fn unchanged_committed_graphics_plan_emits_only_changed_cell_bytes() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        let plan = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect("initial frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");
        terminal
            .write_committed_graphics_frame(b"cells", Some(&plan), 8, &AtomicBool::new(false))
            .expect("unchanged frame");
        assert!(terminal.take_output(usize::MAX).expect("unchanged output").is_empty());
    }

    #[test]
    fn proven_interactive_movement_reuses_resource_and_placement() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        allow_static_composition(&mut terminal, 7);

        let initial = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
            .expect("initial frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        let moved = committed_graphics_fixture_at(
            0,
            sytui_engine::PaintRect::new(8, 0, 8, 16),
            Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
        );
        terminal
            .write_committed_graphics_frame(b"cells", Some(&moved), 8, &AtomicBool::new(false))
            .expect("movement frame");
        assert_eq!(
            terminal.take_output(usize::MAX).expect("movement output"),
            b"\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=64,h=64,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
        assert_eq!(terminal.graphics.resource_count(), 1);
        assert_eq!(terminal.graphics.residency_count(), 1);
        assert_eq!(terminal.graphics.placement_count(), 1);
    }

    #[test]
    fn changed_cells_update_the_idle_cache_before_later_graphics_movement() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        allow_static_composition(&mut terminal, 7);

        let initial = committed_graphics_fixture(0);
        terminal
            .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
            .expect("initial frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        terminal
            .write_committed_graphics_frame(b"changed", Some(&initial), 8, &AtomicBool::new(false))
            .expect("changed cells");
        assert_eq!(terminal.take_output(usize::MAX).expect("changed output"), b"changed");

        let moved = committed_graphics_fixture_at(
            0,
            sytui_engine::PaintRect::new(8, 0, 8, 16),
            Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
        );
        terminal
            .write_committed_graphics_frame(b"changed", Some(&moved), 8, &AtomicBool::new(false))
            .expect("movement frame");
        assert_eq!(
            terminal.take_output(usize::MAX).expect("movement output"),
            b"\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=64,h=64,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
    }

    fn reference_graphics_plan(session_generation: u64) -> sytui_engine::GraphicsFramePlan {
        reference_graphics_plan_with_z(session_generation, [1, 2])
    }

    fn reference_graphics_plan_with_z(
        session_generation: u64,
        z_indices: [i32; 2],
    ) -> sytui_engine::GraphicsFramePlan {
        let layout = sytui_engine::LayoutResult {
            viewport: sytui_engine::LayoutViewport { columns: 10, rows: 5 },
            placements: Vec::new(),
            active_conditions: Vec::new(),
        };
        let generation = sytui_engine::PixelGeometryGeneration::new(session_generation, "kitty", 1)
            .expect("generation");
        let cell = sytui_engine::PixelDimensions::try_new(8, 16).expect("cell");
        let window = sytui_engine::PixelDimensions::try_new(80, 80).expect("window");
        let witness = sytui_engine::PixelGeometryWitness::try_new(
            layout.viewport,
            generation.clone(),
            sytui_engine::PixelGeometryEvidence::observed(cell, generation.clone()),
            sytui_engine::PixelGeometryEvidence::observed(window, generation.clone()),
        )
        .expect("geometry witness");
        let geometry =
            sytui_engine::PixelGeometry::from_observed(&layout, Some(&witness), &generation)
                .expect("pixel geometry")
                .expect("observed geometry");

        let image = sytui_engine::PaintResourceRef::image(7, 1).expect("image resource");
        let text = sytui_engine::PaintResourceRef::native_text(8, 1).expect("text resource");
        let panel = sytui_engine::PaintRect::new(1, 1, 10, 6);
        let paint = sytui_engine::PaintIR::from_nodes(vec![
            sytui_engine::PaintNode::shadow(
                panel,
                sytui_engine::PaintPoint::new(1, 1),
                1,
                1,
                sytui_engine::PaintColor::rgba(0, 0, 0, 160),
            ),
            sytui_engine::PaintNode::rounded_rect(
                panel,
                2,
                sytui_engine::PaintColor::rgb(20, 48, 90),
            ),
            sytui_engine::PaintNode::gradient(
                panel,
                sytui_engine::PaintPoint::new(1, 1),
                sytui_engine::PaintPoint::new(11, 7),
                vec![
                    sytui_engine::GradientStop::new(0, sytui_engine::PaintColor::rgb(20, 48, 90)),
                    sytui_engine::GradientStop::new(
                        10_000,
                        sytui_engine::PaintColor::rgb(72, 144, 220),
                    ),
                ],
            ),
            sytui_engine::PaintNode::native_text_with_source(
                text,
                sytui_engine::PaintRect::new(2, 3, 8, 2),
                sytui_engine::NativeTextSource::new("Kitty POC").expect("text source"),
            ),
        ])
        .expect("reference paint");
        let mut plan = sytui_engine::GraphicsFramePlan::for_geometry_with_paint_profile(
            &geometry,
            paint,
            sytui_engine::RasterPromotionProfile::supported(),
        )
        .expect("graphics paint plan");
        plan.push_resource(
            sytui_engine::GraphicsFrameResource::new(image, 16, 8, vec![64; 16 * 8 * 4])
                .expect("graphics resource"),
        )
        .expect("resource admission");
        plan.push_placement(
            sytui_engine::GraphicsFramePlacement::new(
                1,
                image,
                sytui_engine::PaintRect::new(0, 0, 13, 9),
            )
            .with_visible_destination(Some(sytui_engine::PaintRect::new(3, 2, 6, 5)))
            .with_crop(sytui_engine::GraphicsFrameCrop::new(2, 1, 12, 6))
            .with_z_index(z_indices[0])
            .with_source_order(0),
        )
        .expect("first placement");
        plan.push_placement(
            sytui_engine::GraphicsFramePlacement::new(
                2,
                image,
                sytui_engine::PaintRect::new(16, 16, 13, 9),
            )
            .with_visible_destination(Some(sytui_engine::PaintRect::new(19, 18, 6, 5)))
            .with_crop(sytui_engine::GraphicsFrameCrop::new(2, 1, 12, 6))
            .with_z_index(z_indices[1])
            .with_source_order(1),
        )
        .expect("second placement");
        plan.set_damage([panel]).expect("graphics damage");
        plan.validate().expect("complete graphics plan");
        plan
    }

    fn apc_frames(bytes: &[u8]) -> Vec<&[u8]> {
        let mut frames = Vec::new();
        let mut start = 0;
        while start < bytes.len() {
            if bytes[start..].starts_with(b"\x1b7") || bytes[start..].starts_with(b"\x1b8") {
                start += 2;
                continue;
            }
            let offset = bytes[start..]
                .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
                .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
                .expect("APC terminator");
            let end = start + offset + sytui_terminal::KITTY_APC_TERMINATOR.len();
            frames.push(&bytes[start..end]);
            start = end;
        }
        frames
    }

    fn expected_transfer() -> Vec<u8> {
        let payload = sytui_terminal::KittyTransferPayload::rgba(16, 8, vec![64; 16 * 8 * 4])
            .expect("transfer payload");
        sytui_terminal::KittyTransferFrame::new(
            &payload,
            sytui_terminal::TransferLimits::default_for(sytui_terminal::TransferMedia::Chunked),
        )
        .expect("transfer frame")
        .with_image_id(sytui_terminal::KittyImageId::new(1).expect("image id"))
        .expect("image transfer")
        .into_bytes()
    }

    fn allow_static_composition(terminal: &mut NativeTerminal, session_generation: u64) {
        // Two placements require stronger proof than Kitty media support.
        terminal.trusted_graphics.as_mut().expect("trusted graphics").graphics.composition =
            sytui_terminal::CompositionCapabilities::supported(session_generation);
    }

    #[test]
    fn committed_reference_scene_has_exact_initial_reconnect_and_cleanup_frames() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        allow_static_composition(&mut terminal, 7);
        let initial = reference_graphics_plan(7);
        assert_eq!(initial.paint().map(sytui_engine::PaintIR::node_count), Some(4));
        assert_eq!(initial.resources().len(), 1);
        assert_eq!(initial.resources()[0].byte_len(), 16 * 8 * 4);
        let transfer = expected_transfer();
        let placements = [
            b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=4,y=2,w=7,h=4,X=3,Y=2,c=2,r=1,C=1,z=-2\x1b\\".as_slice(),
            b"\x1b[2;3H\x1b_Ga=p,i=1,p=2,x=4,y=2,w=7,h=4,X=3,Y=2,c=2,r=1,C=1,z=-1\x1b\\".as_slice(),
        ];
        terminal
            .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
            .expect("initial graphics frame");
        let initial_output = terminal.take_output(usize::MAX).expect("initial output");
        assert!(initial_output.ends_with(b"cells"));
        let initial_frames = apc_frames(&initial_output[..initial_output.len() - 5]);
        assert_eq!(initial_frames.len(), 3);
        assert_eq!(initial_frames[0], transfer.as_slice());
        assert_eq!(initial_frames[1], placements[0]);
        assert_eq!(initial_frames[2], placements[1]);
        assert_eq!(terminal.graphics.resource_count(), 1);
        assert_eq!(terminal.graphics.residency_count(), 1);
        assert_eq!(terminal.graphics.placement_count(), 2);

        terminal
            .install_trusted_graphics_for_test(8, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("reconnected test evidence");
        allow_static_composition(&mut terminal, 8);
        let reconnect = reference_graphics_plan(8);
        terminal
            .write_committed_graphics_frame(b"cells", Some(&reconnect), 8, &AtomicBool::new(false))
            .expect("reconnect graphics frame");
        let reconnect_output = terminal.take_output(usize::MAX).expect("reconnect output");
        assert!(reconnect_output.ends_with(b"cells"));
        let reconnect_frames = apc_frames(&reconnect_output[..reconnect_output.len() - 5]);
        assert_eq!(reconnect_frames.len(), 6);
        assert_eq!(reconnect_frames[0], b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\");
        assert_eq!(reconnect_frames[1], b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\");
        assert_eq!(reconnect_frames[2], b"\x1b_Ga=d,i=1,d=I\x1b\\");
        assert_eq!(reconnect_frames[3], transfer.as_slice());
        assert_eq!(reconnect_frames[4], placements[0]);
        assert_eq!(reconnect_frames[5], placements[1]);
        assert_eq!(terminal.graphics.residency_count(), 1);
        assert_eq!(terminal.graphics.placement_count(), 2);

        terminal
            .write_committed_graphics_frame(b"cells", None, 8, &AtomicBool::new(false))
            .expect("graphics cleanup");
        let cleanup_output = terminal.take_output(usize::MAX).expect("cleanup output");
        assert_eq!(
            apc_frames(&cleanup_output),
            vec![
                b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\".as_slice(),
                b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\".as_slice(),
                b"\x1b_Ga=d,i=1,d=I\x1b\\".as_slice(),
            ]
        );
        assert_eq!(terminal.graphics.resource_count(), 0);
        assert_eq!(terminal.graphics.residency_count(), 0);
        assert_eq!(terminal.graphics.placement_count(), 0);
        assert!(!terminal.graphics.has_state());

        terminal
            .write_committed_graphics_frame(b"forced-cells", None, 8, &AtomicBool::new(false))
            .expect("forced-cell frame");
        assert_eq!(terminal.take_output(usize::MAX).expect("forced-cell output"), b"forced-cells");
    }

    #[test]
    fn committed_below_text_threshold_z_values_emit_safe_ordered_bytes() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        allow_static_composition(&mut terminal, 7);
        let initial = reference_graphics_plan_with_z(
            7,
            [i32::MIN, sytui_terminal::KITTY_Z_INDEX_CELL_BACKGROUND_THRESHOLD],
        );
        terminal
            .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
            .expect("initial graphics frame");
        let output = terminal.take_output(usize::MAX).expect("initial output");
        let transfer = expected_transfer();
        assert!(output.ends_with(b"cells"));
        assert_eq!(
            apc_frames(&output[..output.len() - 5]),
            vec![
                transfer.as_slice(),
                b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=4,y=2,w=7,h=4,X=3,Y=2,c=2,r=1,C=1,z=-2\x1b\\"
                    .as_slice(),
                b"\x1b[2;3H\x1b_Ga=p,i=1,p=2,x=4,y=2,w=7,h=4,X=3,Y=2,c=2,r=1,C=1,z=-1\x1b\\"
                    .as_slice(),
            ]
        );
    }

    #[test]
    fn resize_invalidates_cell_cache_before_replaying_same_graphics_frame() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");
        allow_static_composition(&mut terminal, 7);
        let initial = reference_graphics_plan(7);
        terminal
            .write_committed_graphics_frame(b"cells", Some(&initial), 8, &AtomicBool::new(false))
            .expect("initial graphics frame");
        let _ = terminal.take_output(usize::MAX).expect("initial output");

        assert_eq!(terminal.resize(10, 5).expect("resize"), TerminalSize::new(10, 5));
        assert!(terminal.graphics.has_state());
        terminal
            .install_trusted_graphics_for_test(8, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("resized trusted test evidence");
        allow_static_composition(&mut terminal, 8);
        let resized = reference_graphics_plan(8);
        terminal
            .write_committed_graphics_frame(b"cells", Some(&resized), 8, &AtomicBool::new(false))
            .expect("resized graphics frame");
        let output = terminal.take_output(usize::MAX).expect("resized output");
        assert!(output.ends_with(b"cells"));
        assert!(output.windows(4).any(|window| window == b"a=d,"));
        assert!(output.windows(4).any(|window| window == b"a=t,"));
        assert_eq!(terminal.graphics.resource_count(), 1);
        assert_eq!(terminal.graphics.residency_count(), 1);
        assert_eq!(terminal.graphics.placement_count(), 2);
    }

    #[test]
    fn committed_graphics_scroll_uses_translated_origin_once_and_retires_exactly() {
        let mut terminal =
            NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
        terminal
            .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
            .expect("trusted test evidence");

        let nested = committed_graphics_fixture_at(
            0,
            sytui_engine::PaintRect::new(-24, -16, 32, 32),
            Some(sytui_engine::PaintRect::new(0, 0, 8, 16)),
        );
        terminal
            .write_committed_graphics_frame(b"", Some(&nested), 8, &AtomicBool::new(false))
            .expect("nested graphics frame");
        let initial = terminal.take_output(usize::MAX).expect("initial output");
        assert!(initial.ends_with(
            b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=48,y=32,w=16,h=32,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        ));

        let moved = committed_graphics_fixture_at(
            0,
            sytui_engine::PaintRect::new(8, 0, 8, 16),
            Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
        );
        terminal
            .write_committed_graphics_frame(b"", Some(&moved), 8, &AtomicBool::new(false))
            .expect("moved graphics frame");
        assert_eq!(
            terminal.take_output(usize::MAX).expect("movement output"),
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=2,x=0,y=0,w=64,h=64,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );

        let retired =
            committed_graphics_fixture_at(0, sytui_engine::PaintRect::new(8, 0, 8, 16), None);
        terminal
            .write_committed_graphics_frame(b"", Some(&retired), 8, &AtomicBool::new(false))
            .expect("retired graphics frame");
        assert_eq!(
            terminal.take_output(usize::MAX).expect("retirement output"),
            b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\"
        );
        assert!(!terminal.has_graphics_state());
    }
}
