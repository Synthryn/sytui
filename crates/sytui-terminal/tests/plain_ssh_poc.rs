use std::collections::{BTreeSet, VecDeque};
use std::error::Error;
#[cfg(unix)]
use std::fmt::Display;
use std::ops::Range;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[path = "plain_ssh_poc/physical_parse.rs"]
mod physical_parse;
#[path = "plain_ssh_poc/physical_scene.rs"]
mod physical_scene;
#[path = "plain_ssh_poc/physical_tests.rs"]
mod physical_tests;
#[path = "plain_ssh_poc/scenes.rs"]
mod scenes;
#[path = "plain_ssh_poc/transfer_tests.rs"]
mod transfer_tests;
use physical_parse::*;
use physical_scene::*;
use scenes::*;

#[cfg(unix)]
use rustix::termios::{Winsize, tcsetwinsize};
use sha2::{Digest, Sha256};
use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CompositionCapabilities, GeometryConfidence, GraphicsCapabilityProfile, KittyFrameBridge,
    KittyFrameGeometry, KittyFramePlacement, KittyFramePlan, KittyFrameResource,
    KittyGraphicsCapabilities, KittyStaticFeature, KittyStaticProfile, KittyTransferFrame,
    KittyTransferPayload, PlatformError, ProbeGeneration, TerminalCapabilities, TerminalIo,
    TerminalIoError, TerminalPlatform, TerminalSession, TerminalSize,
    TerminalTextGeometryCapabilities, TransferCapabilities, TransferLimits, TransferMedia,
    TransferRoute, TransferRouteEvidence,
};
#[cfg(unix)]
use sytui_terminal::{InputEvent, InputParser, KittyGraphicsProbe, WritePolicy};
#[cfg(unix)]
use sytui_terminal::{PhysicalTerminal, PhysicalTerminalIo, PhysicalTerminalPlatform};

const SESSION_GENERATION: u64 = 7;
const ROUTE_GENERATION: &str = "ssh";
#[cfg(unix)]
const KITTY_VERSION: &str = "0.48.1";
const CELL_WIDTH: u32 = 8;
const CELL_HEIGHT: u32 = 16;
const COLUMNS: u16 = 10;
const ROWS: u16 = 5;

#[derive(Clone, Debug, Default)]
struct RemoteTrace {
    state: Arc<Mutex<RemoteTraceState>>,
}

#[derive(Debug, Default)]
struct RemoteTraceState {
    input: VecDeque<u8>,
    output: Vec<u8>,
    writes: Vec<Vec<u8>>,
    flushes: usize,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
struct RemoteLinkProfile {
    /// Maximum bytes accepted by one underlying write.
    bytes_per_write: usize,
    /// Deterministic delay charged for each accepted write.
    delay_ms: u64,
    /// Output budget for decorative motion and media changes.
    decorative_bytes: usize,
    /// Output budget reserved for an interactive function frame.
    function_bytes: usize,
    /// Maximum virtual delay allowed before an interactive frame is usable.
    function_deadline_ms: u64,
}

impl RemoteLinkProfile {
    const fn constrained() -> Self {
        Self {
            bytes_per_write: 256,
            delay_ms: 1,
            decorative_bytes: 4 * 1024,
            function_bytes: 16 * 1024,
            function_deadline_ms: 100,
        }
    }

    fn is_valid(self) -> bool {
        self.bytes_per_write > 0
            && self.delay_ms > 0
            && self.decorative_bytes > 0
            && self.function_bytes >= self.decorative_bytes
            && self.function_deadline_ms > 0
    }

    const fn budget(self, kind: RemoteFrameKind) -> usize {
        match kind {
            RemoteFrameKind::Decorative => self.decorative_bytes,
            RemoteFrameKind::Function => self.function_bytes,
        }
    }

    fn virtual_delay_ms(self, bytes: usize) -> u64 {
        if bytes == 0 {
            return 0;
        }
        let writes =
            bytes.saturating_add(self.bytes_per_write.saturating_sub(1)) / self.bytes_per_write;
        u64::try_from(writes).unwrap_or(u64::MAX).saturating_mul(self.delay_ms)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RemoteFrameKind {
    Decorative,
    Function,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct RemoteLinkStats {
    bytes: usize,
    writes: usize,
    virtual_delay_ms: u64,
}

#[derive(Clone, Debug)]
struct ConstrainedRemoteSink {
    trace: RemoteTrace,
    profile: RemoteLinkProfile,
    stats: Arc<Mutex<RemoteLinkStats>>,
}

impl ConstrainedRemoteSink {
    fn new(trace: RemoteTrace, profile: RemoteLinkProfile) -> Self {
        Self { trace, profile, stats: Arc::new(Mutex::new(RemoteLinkStats::default())) }
    }

    fn stats(&self) -> RemoteLinkStats {
        self.stats.lock().map_or_else(|_| RemoteLinkStats::default(), |stats| *stats)
    }
}

impl TerminalIo for ConstrainedRemoteSink {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        RemoteFeedSink::new(self.trace.clone()).read(buffer)
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "The test-only constrained-link adapter injects one bounded physical delay profile."
    )]
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let count = bytes.len().min(self.profile.bytes_per_write);
        let mut state = self.trace.state.lock().map_err(|_| TerminalIoError::Failed)?;
        state.writes.push(bytes[..count].to_vec());
        state.output.extend_from_slice(&bytes[..count]);
        drop(state);
        let mut link_stats = self.stats.lock().map_err(|_| TerminalIoError::Failed)?;
        link_stats.bytes = link_stats.bytes.saturating_add(count);
        link_stats.writes = link_stats.writes.saturating_add(1);
        link_stats.virtual_delay_ms =
            link_stats.virtual_delay_ms.saturating_add(self.profile.delay_ms);
        drop(link_stats);
        std::thread::sleep(Duration::from_millis(self.profile.delay_ms));
        Ok(count)
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        RemoteFeedSink::new(self.trace.clone()).flush()
    }
}

impl RemoteTrace {
    fn with_input(input: &[u8]) -> Self {
        let trace = Self::default();
        if let Ok(mut state) = trace.state.lock() {
            state.input.extend(input.iter().copied());
        }
        trace
    }

    fn output(&self) -> Vec<u8> {
        self.state.lock().map_or_else(|_| Vec::new(), |state| state.output.clone())
    }

    fn writes(&self) -> Vec<Vec<u8>> {
        self.state.lock().map_or_else(|_| Vec::new(), |state| state.writes.clone())
    }

    fn flushes(&self) -> usize {
        self.state.lock().map_or(0, |state| state.flushes)
    }
}

#[derive(Clone, Debug)]
struct RemoteFeedSink {
    trace: RemoteTrace,
}

impl RemoteFeedSink {
    fn new(trace: RemoteTrace) -> Self {
        Self { trace }
    }
}

impl TerminalIo for RemoteFeedSink {
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.trace.state.lock().map_err(|_| TerminalIoError::Failed)?;
        let count = buffer.len().min(state.input.len());
        for slot in buffer.iter_mut().take(count) {
            if let Some(byte) = state.input.pop_front() {
                *slot = byte;
            }
        }
        if count == 0 { Err(TerminalIoError::WouldBlock) } else { Ok(count) }
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.trace.state.lock().map_err(|_| TerminalIoError::Failed)?;
        state.writes.push(bytes.to_vec());
        state.output.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn flush(&mut self) -> Result<(), TerminalIoError> {
        let mut state = self.trace.state.lock().map_err(|_| TerminalIoError::Failed)?;
        state.flushes = state.flushes.saturating_add(1);
        Ok(())
    }
}

#[derive(Clone, Debug)]
struct RemotePlatform {
    size: Arc<Mutex<TerminalSize>>,
}

impl RemotePlatform {
    fn new(size: TerminalSize) -> Self {
        Self { size: Arc::new(Mutex::new(size)) }
    }

    fn set_size(&self, size: TerminalSize) {
        if let Ok(mut current) = self.size.lock() {
            *current = size;
        }
    }
}

impl TerminalPlatform for RemotePlatform {
    fn capabilities(&self) -> TerminalCapabilities {
        TerminalCapabilities::unavailable()
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    fn size(&self) -> Result<TerminalSize, PlatformError> {
        self.size.lock().map(|size| *size).map_err(|_| PlatformError::Failed)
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
