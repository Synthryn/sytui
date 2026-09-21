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
        if let Ok(mut buffer) = self.buffer.lock() {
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
        if let Ok(mut buffer) = self.buffer.lock() {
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
    pub(super) fn set_output_delay_hook(&self, hook: Arc<OutputDelayHook>) {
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
pub(super) struct PhysicalSessionPlatform {
    platform: Arc<Mutex<Option<PhysicalTerminalPlatform>>>,
}

impl PhysicalSessionPlatform {
    pub(super) fn new(platform: PhysicalTerminalPlatform) -> Self {
        Self { platform: Arc::new(Mutex::new(Some(platform))) }
    }

    pub(super) fn release(&self) {
        // The worker is quiescent and the restoration owner returned modes to
        // baseline, so the writer no longer needs the lease handle.
        if let Ok(mut platform) = self.platform.lock() {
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
        if let Ok(mut transcript) = self.transcript.lock() {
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
