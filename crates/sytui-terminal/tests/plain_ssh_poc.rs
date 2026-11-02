use std::collections::{BTreeSet, VecDeque};
use std::error::Error;
#[cfg(unix)]
use std::fmt::Display;
use std::ops::Range;
use std::sync::{Arc, Mutex};
use std::time::Duration;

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

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let mut state = self.trace.state.lock().map_err(|_| TerminalIoError::Failed)?;
        state.writes.push(bytes.to_vec());
        state.output.extend_from_slice(bytes);
        Ok(bytes.len())
    }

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

fn evidence(session_generation: u64, revision: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        session_generation,
        revision,
    )
}

fn ssh_transfer_capabilities(session_generation: u64) -> TransferCapabilities {
    TransferCapabilities::plain_ssh_for(session_generation)
}

fn ssh_graphics_capabilities(
    session_generation: u64,
) -> Result<KittyGraphicsCapabilities, Box<dyn Error>> {
    let generation = ProbeGeneration::new(session_generation, ROUTE_GENERATION)?;
    let route = TransferRouteEvidence::new(TransferRoute::Ssh, evidence(session_generation, 1));
    let mut capabilities = KittyGraphicsCapabilities::supported(generation.clone(), route);
    let evidence = evidence(session_generation, 1);
    capabilities.encoding = GraphicsCapabilityProfile::partial(session_generation);
    capabilities.static_profile = KittyStaticFeature::ALL
        .into_iter()
        .fold(KittyStaticProfile::unknown(generation), |profile, feature| {
            profile.with_evidence(feature, evidence)
        });
    capabilities.transfer = ssh_transfer_capabilities(session_generation);
    capabilities.composition = CompositionCapabilities::supported(session_generation);
    Ok(capabilities)
}

fn geometry(
    session_generation: u64,
    columns: u16,
    rows: u16,
) -> (TerminalTextGeometryCapabilities, KittyFrameGeometry) {
    geometry_for(session_generation, 1, columns, rows)
}

fn geometry_for(
    session_generation: u64,
    resize_generation: u64,
    columns: u16,
    rows: u16,
) -> (TerminalTextGeometryCapabilities, KittyFrameGeometry) {
    let window_width = u32::from(columns).saturating_mul(CELL_WIDTH);
    let window_height = u32::from(rows).saturating_mul(CELL_HEIGHT);
    let mut text = TerminalTextGeometryCapabilities::new(session_generation);
    text.observe_cell_dimensions(sytui_terminal::CellDimensions::new(CELL_WIDTH, CELL_HEIGHT));
    text.observe_window_pixels(sytui_terminal::WindowPixels::new(window_width, window_height));
    assert_eq!(
        text.reconcile_with_size(TerminalSize::new(columns, rows)),
        GeometryConfidence::Observed
    );
    (
        text,
        KittyFrameGeometry {
            session_generation,
            route_generation: String::from(ROUTE_GENERATION),
            resize_generation,
            columns,
            rows,
            cell_width: CELL_WIDTH,
            cell_height: CELL_HEIGHT,
            window_width,
            window_height,
        },
    )
}

fn scene_plan(geometry: KittyFrameGeometry, offset: i32) -> KittyFramePlan {
    KittyFramePlan {
        geometry,
        resources: vec![
            KittyFrameResource {
                id: 1,
                generation: 1,
                width: 1,
                height: 1,
                rgba: vec![255, 0, 0, 255],
            },
            KittyFrameResource {
                id: 2,
                generation: 1,
                width: 1,
                height: 1,
                rgba: vec![0, 255, 0, 255],
            },
        ],
        placements: vec![
            KittyFramePlacement {
                id: 1,
                resource_id: 1,
                resource_generation: 1,
                destination: ClipRect::new(offset, 0, CELL_WIDTH, CELL_HEIGHT),
                visible_destination: Some(ClipRect::new(offset, 0, CELL_WIDTH, CELL_HEIGHT)),
                crop: None,
                z_index: 0,
                source_order: 0,
                alpha: 255,
                text_layer: sytui_terminal::PlacementTextLayer::BelowText,
            },
            KittyFramePlacement {
                id: 2,
                resource_id: 2,
                resource_generation: 1,
                destination: ClipRect::new(offset + 8, 0, CELL_WIDTH, CELL_HEIGHT),
                visible_destination: Some(ClipRect::new(offset + 8, 0, CELL_WIDTH, CELL_HEIGHT)),
                crop: None,
                z_index: 1,
                source_order: 1,
                alpha: 255,
                text_layer: sytui_terminal::PlacementTextLayer::BelowText,
            },
        ],
    }
}

fn single_chunked_scene_plan(geometry: KittyFrameGeometry, offset: i32) -> KittyFramePlan {
    let mut plan = scene_plan(geometry, offset);
    plan.resources.truncate(1);
    plan.placements.truncate(1);
    plan.resources[0].width = 16;
    plan.resources[0].height = 49;
    // Noise-like pixels keep the upload large after zlib compression.
    let mut state = 0x9e37_79b9_u32;
    plan.resources[0].rgba = (0..16 * 49 * 4)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state.to_le_bytes()[0]
        })
        .collect();
    plan
}

fn decorative_upload_plan(geometry: KittyFrameGeometry, offset: i32) -> KittyFramePlan {
    let mut plan = single_chunked_scene_plan(geometry, offset);
    plan.resources[0].generation = 2;
    plan.placements[0].resource_generation = 2;
    plan
}

#[expect(
    clippy::too_many_arguments,
    reason = "The test helper binds one bridge operation to its explicit route proof and link policy."
)]
fn prepare_remote_frame(
    bridge: &KittyFrameBridge,
    kind: RemoteFrameKind,
    cell_bytes: &[u8],
    plan: &KittyFramePlan,
    text: &TerminalTextGeometryCapabilities,
    graphics: &KittyGraphicsCapabilities,
    profile: RemoteLinkProfile,
    generation: &ProbeGeneration,
) -> Result<(KittyFrameBridge, sytui_terminal::KittyFrameEnvelope, bool), Box<dyn Error>> {
    match bridge.prepare_with_budget(
        cell_bytes,
        plan,
        Some(text),
        Some(graphics),
        profile.budget(kind),
    ) {
        Ok((candidate, envelope)) => Ok((candidate, envelope, false)),
        Err(error)
            if kind == RemoteFrameKind::Decorative
                && error.kind() == sytui_terminal::KittyFramePlanErrorKind::LimitExceeded =>
        {
            let (candidate, envelope) = bridge.prepare_cleanup_for_generation(
                cell_bytes,
                profile.decorative_bytes,
                generation,
            )?;
            Ok((candidate, envelope, true))
        }
        Err(error) => Err(error.into()),
    }
}

fn write_envelope<IO: TerminalIo, PLATFORM: TerminalPlatform>(
    session: &mut TerminalSession<IO, PLATFORM>,
    envelope: &sytui_terminal::KittyFrameEnvelope,
) -> Result<(), sytui_terminal::SessionError> {
    envelope.write_to(session, None).map(|_| ())
}

#[cfg(unix)]
fn stage<T, E: Display>(label: &str, result: Result<T, E>) -> Result<T, Box<dyn Error>> {
    result.map_err(|error| std::io::Error::other(format!("{label}: {error}"))).map_err(Into::into)
}

#[cfg(unix)]
#[expect(
    clippy::disallowed_methods,
    reason = "The ignored physical POC adjusts its own SSH PTY window for a real resize event."
)]
fn resize_pty(size: TerminalSize) -> Result<(), Box<dyn Error>> {
    tcsetwinsize(
        std::io::stdout(),
        Winsize { ws_row: size.rows, ws_col: size.columns, ws_xpixel: 0, ws_ypixel: 0 },
    )?;
    Ok(())
}

#[cfg(unix)]
struct PtyResizeGuard {
    original: TerminalSize,
    active: bool,
}

#[cfg(unix)]
impl PtyResizeGuard {
    fn new(original: TerminalSize, resized: TerminalSize) -> Result<Self, Box<dyn Error>> {
        resize_pty(resized)?;
        Ok(Self { original, active: true })
    }

    fn restore(&mut self) -> Result<(), Box<dyn Error>> {
        if self.active {
            resize_pty(self.original)?;
            self.active = false;
        }
        Ok(())
    }
}

#[cfg(unix)]
impl Drop for PtyResizeGuard {
    fn drop(&mut self) {
        if self.active {
            let _ = resize_pty(self.original);
        }
    }
}

#[cfg(unix)]
fn physical_write(
    session: &mut TerminalSession<PhysicalRecordingIo, PhysicalTerminalPlatform>,
    envelope: &sytui_terminal::KittyFrameEnvelope,
) -> Result<(), Box<dyn Error>> {
    let policy =
        WritePolicy::new(envelope.len(), envelope.len().max(1)).with_retry_deadline_ms(250);
    envelope
        .write_to_with_policy(session, None, policy)
        .map(|_| ())
        .map_err(|error| std::io::Error::other(format!("physical frame write: {error}")).into())
}

#[cfg(unix)]
fn physical_kitty_probe(
    session: &mut TerminalSession<PhysicalRecordingIo, PhysicalTerminalPlatform>,
    generation: &ProbeGeneration,
) -> Result<KittyGraphicsCapabilities, Box<dyn Error>> {
    let route = TransferRouteEvidence::new(TransferRoute::Ssh, evidence(generation.session(), 1));
    let mut probe = KittyGraphicsProbe::new(route);
    let request = probe.start(generation.clone())?;
    let start = stage(
        "Kitty probe start",
        session.start_async_probe(request.spec, &request.query, generation.session()),
    )?;
    let bound = probe.bind(start)?;
    stage("Kitty probe write", session.write_probe_query(bound.token, &request.query))?;

    let mut parser = InputParser::new();
    for _ in 0..generation.session() {
        let _ = parser.begin_route(generation.route(), 0);
    }
    if parser.session_generation() != generation.session()
        || parser.route_generation() != generation.route()
    {
        return Err(std::io::Error::other("Kitty probe parser generation mismatch").into());
    }
    let command = format!("Gi={}", bound.id.get());
    let mut bytes = [0; 512];
    let mut records = Vec::new();
    for _ in 0..1_000_000 {
        match session.read(&mut bytes) {
            Ok(count) => {
                let feed = parser.feed_with_generation(
                    &bytes[..count],
                    generation.session(),
                    generation.session(),
                    generation.route(),
                );
                let has_reply = feed.events.iter().any(|record| {
                    matches!(
                        &record.event,
                        InputEvent::Reply { kind: sytui_terminal::InputReplyKind::Apc, command: received, .. }
                            if received == &command
                    )
                });
                records.extend(feed.events);
                if has_reply {
                    break;
                }
            }
            Err(sytui_terminal::SessionError::Io(TerminalIoError::WouldBlock)) => {
                std::thread::yield_now();
            }
            Err(error) => {
                return Err(std::io::Error::other(format!("Kitty probe read: {error}")).into());
            }
        }
    }
    if !records.iter().any(|record| {
        matches!(
            &record.event,
            InputEvent::Reply { kind: sytui_terminal::InputReplyKind::Apc, command: received, .. }
                if received == &command
        )
    }) {
        return Err(std::io::Error::other("Kitty probe reply was not received").into());
    }
    if records.iter().any(|record| {
        record.session_generation != generation.session()
            || record.route_generation != generation.route()
    }) {
        return Err(std::io::Error::other("Kitty probe reply generation is stale").into());
    }
    let events =
        stage("Kitty probe poll", session.poll_async_probes(records, generation.session()))?;
    probe.apply_events(events);
    if !probe.status().is_supported() {
        return Err(std::io::Error::other("Kitty probe did not confirm support").into());
    }
    let capabilities = probe
        .status()
        .capabilities()
        .cloned()
        .ok_or_else(|| std::io::Error::other("Kitty probe capabilities are unavailable"))?;
    if &capabilities.generation != generation || !capabilities.supports_direct_transfer() {
        return Err(std::io::Error::other("Kitty probe capability generation is stale").into());
    }
    if capabilities.transfer.route != TransferRoute::Ssh
        || capabilities.transfer.supports(TransferMedia::File)
        || capabilities.transfer.supports(TransferMedia::TemporaryFile)
        || capabilities.transfer.supports(TransferMedia::SharedMemory)
    {
        return Err(std::io::Error::other("Kitty probe enabled a local-only transfer").into());
    }
    Ok(capabilities)
}

#[test]
fn plain_ssh_transfer_only_admits_in_band_media() -> Result<(), Box<dyn Error>> {
    let capabilities = ssh_transfer_capabilities(SESSION_GENERATION);
    assert_eq!(capabilities.route, TransferRoute::Ssh);
    assert!(capabilities.supports(TransferMedia::Direct));
    assert!(capabilities.supports(TransferMedia::Chunked));
    assert!(!capabilities.supports(TransferMedia::File));
    assert!(!capabilities.supports(TransferMedia::TemporaryFile));
    assert!(!capabilities.supports(TransferMedia::SharedMemory));

    let direct = KittyTransferPayload::rgba(1, 1, [255, 0, 0, 255])?;
    let direct_frame =
        KittyTransferFrame::new(&direct, TransferLimits::default_for(TransferMedia::Direct))?;
    assert_eq!(direct_frame.chunk_count(), 1);

    let chunked = KittyTransferPayload::rgba(64, 64, vec![127; 64 * 64 * 4])?;
    let chunked_frame =
        KittyTransferFrame::new(&chunked, TransferLimits::default_for(TransferMedia::Chunked))?;
    assert!(chunked_frame.chunk_count() > 1);

    for frame in [direct_frame, chunked_frame] {
        assert!(
            frame
                .chunks()
                .next()
                .is_some_and(|chunk| chunk.windows(4).any(|window| window == b"t=d,"))
        );
        assert!(!frame.as_bytes().windows(4).any(|window| window == b"t=f,"));
        assert!(!frame.as_bytes().windows(4).any(|window| window == b"t=t,"));
        assert!(!frame.as_bytes().windows(4).any(|window| window == b"t=s,"));
    }
    Ok(())
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "The scripted constrained-link trace covers cache reuse, policy fallback, function priority, and cleanup."
)]
fn plain_ssh_remote_policy_bounds_decorative_work_before_function() -> Result<(), Box<dyn Error>> {
    let profile = RemoteLinkProfile::constrained();
    assert!(profile.is_valid());
    assert!(profile.decorative_bytes < profile.function_bytes);

    let trace = RemoteTrace::with_input(b"remote-function-input");
    let sink = ConstrainedRemoteSink::new(trace.clone(), profile);
    let platform = RemotePlatform::new(TerminalSize::new(COLUMNS, ROWS));
    let mut session = TerminalSession::open_headless(sink.clone(), platform)?;
    let generation = ProbeGeneration::new(SESSION_GENERATION, ROUTE_GENERATION)?;
    session.reconnect_probes(generation.clone(), 0)?;
    assert_eq!(session.read_bytes(64)?.as_slice(), b"remote-function-input");

    let (text, frame_geometry) = geometry(SESSION_GENERATION, COLUMNS, ROWS);
    let graphics = ssh_graphics_capabilities(SESSION_GENERATION)?;
    let initial = scene_plan(frame_geometry.clone(), 0);
    let (mut bridge, initial_frame, initial_fallback) = prepare_remote_frame(
        &KittyFrameBridge::new(),
        RemoteFrameKind::Function,
        b"remote-start\n",
        &initial,
        &text,
        &graphics,
        profile,
        &generation,
    )?;
    assert!(!initial_fallback);
    assert!(initial_frame.len() <= profile.function_bytes);
    assert!(initial_frame.as_bytes().windows(4).any(|window| window == b"t=d,"));
    write_envelope(&mut session, &initial_frame)?;

    let moved = scene_plan(frame_geometry.clone(), 8);
    let (moved_bridge, movement, movement_fallback) = prepare_remote_frame(
        &bridge,
        RemoteFrameKind::Decorative,
        b"decorative-motion\n",
        &moved,
        &text,
        &graphics,
        profile,
        &generation,
    )?;
    assert!(!movement_fallback);
    assert!(movement.len() <= profile.decorative_bytes);
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"t=d,"));
    assert!(movement.as_bytes().windows(4).any(|window| window == b"a=p,"));
    write_envelope(&mut session, &movement)?;
    bridge = moved_bridge;

    let upload = decorative_upload_plan(frame_geometry.clone(), 16);
    let unrestricted_upload =
        bridge.prepare(b"decorative-upload\n", &upload, Some(&text), Some(&graphics))?;
    assert!(unrestricted_upload.1.len() > profile.decorative_bytes);
    let (suppressed_bridge, suppressed, upload_fallback) = prepare_remote_frame(
        &bridge,
        RemoteFrameKind::Decorative,
        b"decorative-upload\n",
        &upload,
        &text,
        &graphics,
        profile,
        &generation,
    )?;
    assert!(upload_fallback);
    assert!(suppressed.len() <= profile.decorative_bytes);
    assert!(!suppressed.as_bytes().windows(4).any(|window| window == b"t=d,"));
    assert!(suppressed.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(suppressed.as_bytes().ends_with(b"decorative-upload\n"));
    write_envelope(&mut session, &suppressed)?;
    bridge = suppressed_bridge;
    assert!(!bridge.has_state());

    let function = scene_plan(frame_geometry, 0);
    let (function_bridge, function_frame, function_fallback) = prepare_remote_frame(
        &bridge,
        RemoteFrameKind::Function,
        b"function\n",
        &function,
        &text,
        &graphics,
        profile,
        &generation,
    )?;
    assert!(!function_fallback);
    assert!(function_frame.len() <= profile.function_bytes);
    assert!(function_frame.as_bytes().windows(4).any(|window| window == b"t=d,"));
    assert!(function_frame.as_bytes().ends_with(b"function\n"));
    let before_function = sink.stats();
    write_envelope(&mut session, &function_frame)?;
    let function_stats = sink.stats();
    let function_bytes = function_stats.bytes.saturating_sub(before_function.bytes);
    let function_delay =
        function_stats.virtual_delay_ms.saturating_sub(before_function.virtual_delay_ms);
    assert!(function_bytes <= profile.function_bytes);
    assert!(function_delay <= profile.function_deadline_ms);
    assert!(function_delay <= profile.virtual_delay_ms(function_frame.len()));
    bridge = function_bridge;

    let (clean_bridge, cleanup) =
        bridge.prepare_cleanup_for_generation(b"", profile.function_bytes, &generation)?;
    assert!(cleanup.len() <= profile.function_bytes);
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    write_envelope(&mut session, &cleanup)?;
    bridge = clean_bridge;
    assert!(!bridge.has_state());
    session.close()?;

    let output = trace.output();
    assert!(ordered_markers(
        &output,
        &[b"remote-start\n", b"decorative-motion\n", b"decorative-upload\n", b"function\n",],
    ));
    assert_eq!(count_bytes(&output, b"t=d,"), 4);
    assert!(count_bytes(&output, b"a=p,") >= 4);
    assert!(count_bytes(&output, b"a=d,") >= 3);
    let stats = sink.stats();
    assert!(stats.writes > 0);
    assert!(stats.bytes <= profile.function_bytes.saturating_mul(8));
    assert!(stats.virtual_delay_ms <= profile.function_deadline_ms.saturating_mul(8));
    assert!(trace.writes().iter().all(|write| write.len() <= profile.bytes_per_write));
    assert!(!output.windows(4).any(|window| window == b"t=f,"));
    assert!(!output.windows(4).any(|window| window == b"t=t,"));
    assert!(!output.windows(4).any(|window| window == b"t=s,"));
    assert!(!output.windows(4).any(|window| window == b"/tmp"));
    assert!(!output.windows(5).any(|window| window == b"TOKEN"));
    Ok(())
}

#[test]
#[expect(
    clippy::too_many_lines,
    reason = "One deterministic remote scene trace covers startup, reuse, interaction, resize, fallback, and teardown."
)]
fn plain_ssh_production_scene_trace_is_in_band_and_falls_back_to_cells()
-> Result<(), Box<dyn Error>> {
    let trace = RemoteTrace::with_input(b"remote-feed");
    let platform = RemotePlatform::new(TerminalSize::new(COLUMNS, ROWS));
    let mut session =
        TerminalSession::open_headless(RemoteFeedSink::new(trace.clone()), platform.clone())?;
    session.reconnect_probes(ProbeGeneration::new(SESSION_GENERATION, ROUTE_GENERATION)?, 0)?;
    assert_eq!(session.read_bytes(32)?.as_slice(), b"remote-feed");

    let (text, _) = geometry(SESSION_GENERATION, COLUMNS, ROWS);
    let graphics = ssh_graphics_capabilities(SESSION_GENERATION)?;
    let (_, frame_geometry) = geometry(SESSION_GENERATION, COLUMNS, ROWS);
    let initial = scene_plan(frame_geometry, 0);
    let mut bridge = KittyFrameBridge::new();
    let (candidate, initial_frame) =
        bridge.prepare(b"SSH\n", &initial, Some(&text), Some(&graphics))?;
    assert!(initial_frame.has_graphics());
    write_envelope(&mut session, &initial_frame)?;
    bridge = candidate;
    let initial_output = trace.output();
    assert_eq!(trace.writes().len(), 1);
    assert_eq!(trace.flushes(), 1);
    assert!(initial_output.windows(4).any(|window| window == b"t=d,"));
    for selector in [b"t=f,".as_slice(), b"t=t,".as_slice(), b"t=s,".as_slice()] {
        assert!(!initial_output.windows(selector.len()).any(|window| window == selector));
    }
    assert!(initial_output.ends_with(b"SSH\n"));
    let mut expected_initial = Vec::new();
    expected_initial.extend_from_slice(b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/wAA/w==\x1b\\");
    expected_initial.extend_from_slice(b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=2,m=0;AP8A/w==\x1b\\");
    expected_initial.extend_from_slice(
        b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-2\x1b\\",
    );
    expected_initial.extend_from_slice(
        b"\x1b[1;2H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8",
    );
    expected_initial.extend_from_slice(b"SSH\n");
    assert_eq!(initial_output, expected_initial);
    assert_eq!(bridge.residency_count(), 2);
    assert_eq!(bridge.placement_count(), 2);

    let (mut reused, idle) = bridge.prepare(b"SSH\n", &initial, Some(&text), Some(&graphics))?;
    assert!(idle.is_empty());
    assert_eq!(reused.residency_count(), 2);
    assert_eq!(reused.placement_count(), 2);
    bridge = reused;

    let (_, moved_geometry) = geometry(SESSION_GENERATION, COLUMNS, ROWS);
    let moved = scene_plan(moved_geometry, 8);
    let (moved_bridge, movement) = bridge.prepare(b"", &moved, Some(&text), Some(&graphics))?;
    assert!(movement.has_graphics());
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(movement.as_bytes().windows(5).any(|window| window == b"p=1,x"));
    write_envelope(&mut session, &movement)?;
    bridge = moved_bridge;

    platform.set_size(TerminalSize::new(12, 6));
    assert_eq!(session.resize()?, TerminalSize::new(12, 6));
    let resized_session_generation = SESSION_GENERATION.saturating_add(1);
    let (text_after_resize, resized_geometry) = geometry(resized_session_generation, 12, 6);
    let resized_graphics = ssh_graphics_capabilities(resized_session_generation)?;
    let resized = scene_plan(resized_geometry, 0);
    let (resized_bridge, resized_frame) = bridge.prepare(
        b"resized\n",
        &resized,
        Some(&text_after_resize),
        Some(&resized_graphics),
    )?;
    assert!(resized_frame.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(resized_frame.as_bytes().windows(4).any(|window| window == b"a=t,"));
    write_envelope(&mut session, &resized_frame)?;
    bridge = resized_bridge;
    assert_eq!(bridge.residency_count(), 2);

    let rejected = KittyGraphicsCapabilities::rejected(
        ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
        TransferRouteEvidence::new(TransferRoute::Ssh, evidence(resized_session_generation, 3)),
    );
    let (_, probe_fallback) =
        bridge.prepare(b"probe-fallback\n", &resized, Some(&text_after_resize), Some(&rejected))?;
    assert_eq!(probe_fallback.as_bytes(), b"probe-fallback\n");
    assert!(!probe_fallback.has_graphics());
    let (clean_bridge, cleanup) = bridge.prepare_cleanup_for_generation(
        b"probe-fallback\n",
        usize::MAX,
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"probe-fallback\n"));
    write_envelope(&mut session, &cleanup)?;
    bridge = clean_bridge;

    let bandwidth_error = bridge
        .prepare_with_budget(
            b"bandwidth-fallback\n",
            &resized,
            Some(&text_after_resize),
            Some(&resized_graphics),
            b"bandwidth-fallback\n".len(),
        )
        .expect_err("bandwidth preflight must reject the oversized scene");
    assert_eq!(bandwidth_error.kind(), sytui_terminal::KittyFramePlanErrorKind::LimitExceeded);
    let (fallback_bridge, bandwidth_fallback) = bridge.prepare_cleanup_for_generation(
        b"bandwidth-fallback\n",
        b"bandwidth-fallback\n".len(),
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert_eq!(bandwidth_fallback.as_bytes(), b"bandwidth-fallback\n");
    assert!(!bandwidth_fallback.has_graphics());
    bridge = fallback_bridge;

    let (restored_bridge, restored_frame) = bridge.prepare(
        b"restored\n",
        &resized,
        Some(&text_after_resize),
        Some(&resized_graphics),
    )?;
    write_envelope(&mut session, &restored_frame)?;
    bridge = restored_bridge;

    let (clean_bridge, teardown) = bridge.prepare_cleanup_for_generation(
        b"",
        usize::MAX,
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(teardown.as_bytes().windows(4).any(|window| window == b"a=d,"));
    write_envelope(&mut session, &teardown)?;
    bridge = clean_bridge;
    assert_eq!(bridge.residency_count(), 0);
    assert_eq!(bridge.placement_count(), 0);
    session.close()?;

    let output = trace.output();
    assert!(output.windows(4).any(|window| window == b"t=d,"));
    assert!(!output.windows(4).any(|window| window == b"t=f,"));
    assert!(!output.windows(4).any(|window| window == b"t=t,"));
    assert!(!output.windows(4).any(|window| window == b"t=s,"));
    assert!(!output.windows(4).any(|window| window == b"/tmp"));
    assert!(trace.flushes() >= 3);
    Ok(())
}

fn decode_hex(value: &str) -> Result<Vec<u8>, Box<dyn Error>> {
    if value.len() % 2 != 0 {
        return Err(std::io::Error::other("hex fixture has odd length").into());
    }
    let mut bytes = Vec::with_capacity(value.len() / 2);
    for pair in value.as_bytes().chunks_exact(2) {
        let text = std::str::from_utf8(pair)?;
        bytes.push(u8::from_str_radix(text, 16)?);
    }
    Ok(bytes)
}

const MAX_KITTY_APC_COMMANDS: usize = 64;
const MAX_KITTY_APC_COMMAND_BYTES: usize = 16 * 1024;

#[derive(Clone, Debug)]
struct ParsedKittyApc {
    control: Vec<u8>,
    payload: Vec<u8>,
    payload_range: Option<Range<usize>>,
}

impl ParsedKittyApc {
    fn field<'a>(&'a self, key: &[u8]) -> Result<Option<&'a [u8]>, String> {
        let mut found = None;
        for part in self.control.split(|byte| *byte == b',') {
            let Some(separator) = part.iter().position(|byte| *byte == b'=') else {
                return Err(format!("Kitty APC control field is missing '=': {:?}", self.control));
            };
            let name = &part[..separator];
            let value = &part[separator + 1..];
            if name.is_empty() || value.is_empty() {
                return Err(format!("Kitty APC control field is empty: {:?}", self.control));
            }
            if name == key {
                if found.is_some() {
                    return Err(format!("Kitty APC control field is duplicated: {:?}", key));
                }
                found = Some(value);
            }
        }
        Ok(found)
    }
}

fn parse_kitty_apc_commands(stream: &[u8]) -> Result<Vec<ParsedKittyApc>, String> {
    let mut commands = Vec::new();
    let mut offset = 0;
    while offset < stream.len() {
        if !stream[offset..].starts_with(b"\x1b_G") {
            offset = offset.saturating_add(1);
            continue;
        }
        let body_start = offset.saturating_add(3);
        let Some(relative_end) =
            stream[body_start..].windows(2).position(|window| window == b"\x1b\\")
        else {
            return Err(format!("unterminated Kitty APC at byte {offset}"));
        };
        let body_end = body_start.saturating_add(relative_end);
        if body_end.saturating_sub(offset) > MAX_KITTY_APC_COMMAND_BYTES {
            return Err(format!("Kitty APC exceeds {MAX_KITTY_APC_COMMAND_BYTES} bytes"));
        }
        if commands.len() >= MAX_KITTY_APC_COMMANDS {
            return Err(format!("more than {MAX_KITTY_APC_COMMANDS} Kitty APC commands"));
        }
        let body = &stream[body_start..body_end];
        let (control, payload, payload_range) = match body.iter().position(|byte| *byte == b';') {
            Some(separator) => (
                body[..separator].to_vec(),
                body[separator + 1..].to_vec(),
                Some(body_start.saturating_add(separator).saturating_add(1)..body_end),
            ),
            None => (body.to_vec(), Vec::new(), None),
        };
        if control.is_empty() {
            return Err(format!("Kitty APC has no control data at byte {offset}"));
        }
        let command = ParsedKittyApc { control, payload, payload_range };
        command.field(b"a")?;
        commands.push(command);
        offset = body_end.saturating_add(2);
    }
    Ok(commands)
}

fn base64_value(byte: u8) -> Option<u8> {
    match byte {
        b'A'..=b'Z' => Some(byte - b'A'),
        b'a'..=b'z' => Some(byte - b'a' + 26),
        b'0'..=b'9' => Some(byte - b'0' + 52),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

fn decode_base64(value: &[u8]) -> Result<Vec<u8>, String> {
    if value.len() % 4 != 0 {
        return Err(format!("base64 payload has length {}", value.len()));
    }
    let mut decoded = Vec::with_capacity(value.len().saturating_mul(3) / 4);
    for (index, quartet) in value.chunks_exact(4).enumerate() {
        let last = index.saturating_add(1) == value.len() / 4;
        let first = base64_value(quartet[0])
            .ok_or_else(|| format!("invalid base64 byte 0x{:02x}", quartet[0]))?;
        let second = base64_value(quartet[1])
            .ok_or_else(|| format!("invalid base64 byte 0x{:02x}", quartet[1]))?;
        decoded.push((first << 2) | (second >> 4));
        match (quartet[2], quartet[3]) {
            (b'=', b'=') => {
                if !last || second & 0x0f != 0 {
                    return Err("non-canonical base64 padding".to_owned());
                }
            }
            (third, b'=') => {
                if !last {
                    return Err("base64 padding appears before the final quartet".to_owned());
                }
                let third = base64_value(third)
                    .ok_or_else(|| format!("invalid base64 byte 0x{:02x}", third))?;
                if third & 0x03 != 0 {
                    return Err("non-canonical base64 padding".to_owned());
                }
                decoded.push((second << 4) | (third >> 2));
            }
            (third, fourth) => {
                let third = base64_value(third)
                    .ok_or_else(|| format!("invalid base64 byte 0x{:02x}", third))?;
                let fourth = base64_value(fourth)
                    .ok_or_else(|| format!("invalid base64 byte 0x{:02x}", fourth))?;
                decoded.push((second << 4) | (third >> 2));
                decoded.push((third << 6) | fourth);
            }
        }
    }
    Ok(decoded)
}

fn kitty_usize(command: &ParsedKittyApc, key: &[u8]) -> Result<usize, String> {
    let value = command.field(key)?.ok_or_else(|| format!("Kitty APC is missing {:?}", key))?;
    let text = std::str::from_utf8(value)
        .map_err(|error| format!("invalid Kitty APC integer: {error}"))?;
    text.parse::<usize>().map_err(|error| format!("invalid Kitty APC integer {text:?}: {error}"))
}

#[derive(Debug, Default, Eq, PartialEq)]
struct PhysicalActionCounts {
    direct_frames: usize,
    chunked_frames: usize,
    placements: usize,
    deletes: usize,
    probes: usize,
}

#[derive(Debug)]
struct PendingKittyTransfer {
    width: usize,
    height: usize,
    encoded: Vec<u8>,
}

fn finish_kitty_transfer(
    transfer: PendingKittyTransfer,
    expected_payload_bytes: usize,
    expected_payload_sha256: &str,
) -> Result<(), String> {
    let decoded = decode_base64(&transfer.encoded)?;
    let declared_bytes = transfer
        .width
        .checked_mul(transfer.height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or_else(|| "Kitty transfer dimensions overflow".to_owned())?;
    if declared_bytes != expected_payload_bytes {
        return Err(format!(
            "Kitty transfer declares {declared_bytes} bytes, fixture declares {expected_payload_bytes}"
        ));
    }
    if decoded.len() != declared_bytes {
        return Err(format!(
            "Kitty transfer reassembled {} bytes, declared {declared_bytes}",
            decoded.len()
        ));
    }
    let digest = format!("{:x}", Sha256::digest(&decoded));
    if digest != expected_payload_sha256 {
        return Err(format!("Kitty transfer digest {digest} != {expected_payload_sha256}"));
    }
    Ok(())
}

fn parse_physical_capture(
    stream: &[u8],
    expected_payload_bytes: usize,
    expected_payload_sha256: &str,
) -> Result<PhysicalActionCounts, String> {
    let commands = parse_kitty_apc_commands(stream)?;
    let mut counts = PhysicalActionCounts::default();
    let mut placements = BTreeSet::new();
    let mut pending = None;
    for command in &commands {
        let action = command.field(b"a")?;
        if pending.is_some() && !(action.is_none() && command.control.as_slice() == b"m=0") {
            return Err("Kitty transfer is missing its final chunk".to_owned());
        }
        match action {
            Some(action) if action == b"q" => {
                if command.field(b"t")? != Some(b"d".as_slice())
                    || command.field(b"f")? != Some(b"24".as_slice())
                {
                    return Err("Kitty probe is not an RGB direct query".to_owned());
                }
                if decode_base64(&command.payload)?.len() != 3 {
                    return Err("Kitty probe payload is not one RGB pixel".to_owned());
                }
                counts.probes = counts.probes.saturating_add(1);
            }
            Some(action) if action == b"t" => {
                if command.field(b"t")? != Some(b"d".as_slice())
                    || command.field(b"f")? != Some(b"32".as_slice())
                {
                    return Err("Kitty transfer is not an RGBA direct transfer".to_owned());
                }
                let width = kitty_usize(command, b"s")?;
                let height = kitty_usize(command, b"v")?;
                if width == 0 || height == 0 || kitty_usize(command, b"i")? == 0 {
                    return Err("Kitty transfer has an invalid identity or size".to_owned());
                }
                match command.field(b"m")? {
                    Some(more) if more == b"1" => {
                        counts.chunked_frames = counts.chunked_frames.saturating_add(1);
                        pending = Some(PendingKittyTransfer {
                            width,
                            height,
                            encoded: command.payload.clone(),
                        });
                    }
                    Some(more) if more == b"0" => {
                        counts.direct_frames = counts.direct_frames.saturating_add(1);
                        finish_kitty_transfer(
                            PendingKittyTransfer {
                                width,
                                height,
                                encoded: command.payload.clone(),
                            },
                            expected_payload_bytes,
                            expected_payload_sha256,
                        )?;
                    }
                    Some(more) => return Err(format!("unsupported Kitty transfer m={more:?}")),
                    None => return Err("Kitty transfer is missing m".to_owned()),
                }
            }
            Some(action) if action == b"p" => {
                if !command.payload.is_empty() {
                    return Err("Kitty placement unexpectedly carries a payload".to_owned());
                }
                let image = kitty_usize(command, b"i")?;
                let placement = kitty_usize(command, b"p")?;
                if image == 0 || placement == 0 {
                    return Err("Kitty placement has a zero identity".to_owned());
                }
                // A resize replay reuses (image, placement); count logical identities.
                placements.insert((image, placement));
            }
            Some(action) if action == b"d" => {
                if !command.payload.is_empty()
                    || kitty_usize(command, b"i")? == 0
                    || command.field(b"d")?.is_none()
                {
                    return Err("Kitty delete is malformed".to_owned());
                }
                counts.deletes = counts.deletes.saturating_add(1);
            }
            Some(action) => return Err(format!("unsupported Kitty action {action:?}")),
            None if command.control.as_slice() == b"m=0" => {
                let transfer = pending
                    .take()
                    .ok_or_else(|| "Kitty continuation has no transfer".to_owned())?;
                let mut transfer = transfer;
                transfer.encoded.extend_from_slice(&command.payload);
                finish_kitty_transfer(transfer, expected_payload_bytes, expected_payload_sha256)?;
            }
            None => return Err(format!("unsupported Kitty control {:?}", command.control)),
        }
    }
    if pending.is_some() {
        return Err("Kitty transfer ended without a final chunk".to_owned());
    }
    counts.placements = placements.len();
    Ok(counts)
}

fn metadata_usize(metadata: &serde_json::Value, key: &str) -> usize {
    let value = metadata.get(key).and_then(serde_json::Value::as_u64);
    assert!(value.is_some(), "physical SSH metadata field {key:?} is not a usize");
    value.and_then(|value| usize::try_from(value).ok()).unwrap_or_default()
}

fn count_bytes(haystack: &[u8], needle: &[u8]) -> usize {
    haystack.windows(needle.len()).filter(|window| *window == needle).count()
}

fn ordered_markers(bytes: &[u8], markers: &[&[u8]]) -> bool {
    let mut offset = 0;
    for marker in markers {
        let Some(relative) =
            bytes[offset..].windows(marker.len()).position(|window| window == *marker)
        else {
            return false;
        };
        offset = offset.saturating_add(relative).saturating_add(marker.len());
    }
    true
}

#[test]
fn plain_ssh_physical_evidence_fixture_is_sanitized_and_exactly_framed() {
    let metadata_text = include_str!("fixtures/plain_ssh_physical.json");
    let stream = include_str!("fixtures/plain_ssh_physical_stream.hex").trim();
    let metadata: serde_json::Value =
        serde_json::from_str(metadata_text).expect("physical metadata");
    assert!(metadata_text.contains("\"route\": \"ssh\""));
    assert!(metadata_text.contains("\"route_generation\": \"ssh\""));
    assert!(metadata_text.contains("\"terminal\": \"kitty\""));
    assert!(metadata_text.contains("\"terminal_version\": \"0.48.1\""));
    assert!(metadata_text.contains("\"session_generations\": [1, 2]"));
    assert!(metadata_text.contains("\"native_output_bytes\": 17501"));
    assert!(metadata_text.contains("\"bytes_per_write\": 256"));
    assert!(metadata_text.contains("\"delay_ms\": 1"));
    assert!(metadata_text.contains("\"decorative_output_bytes\": 4096"));
    assert!(metadata_text.contains("\"function_output_bytes\": 16384"));
    assert!(metadata_text.contains("\"function_deadline_ms\": 100"));
    assert!(!metadata_text.contains("/tmp"));
    assert!(!metadata_text.contains("user_key"));
    assert!(!metadata_text.contains("GH_") && !metadata_text.contains("TOKEN"));
    let decoded = decode_hex(stream).expect("physical stream hex");
    assert_eq!(decoded.len(), metadata_usize(&metadata, "native_output_bytes"));
    let expected_payload_sha256 = metadata
        .get("payload_sha256")
        .and_then(serde_json::Value::as_str)
        .expect("physical payload digest");
    let counts = parse_physical_capture(
        &decoded,
        metadata_usize(&metadata, "payload_bytes"),
        expected_payload_sha256,
    )
    .expect("physical Kitty capture");
    assert_eq!(counts.direct_frames, metadata_usize(&metadata, "direct_frames"));
    assert_eq!(counts.chunked_frames, metadata_usize(&metadata, "chunked_frames"));
    assert_eq!(counts.placements, metadata_usize(&metadata, "placements"));
    assert_eq!(counts.deletes, metadata_usize(&metadata, "cleanup_commands"));
    assert_eq!(counts.probes, metadata_usize(&metadata, "probes"));
    assert!(ordered_markers(
        &decoded,
        &[
            b"physical-ssh\n",
            b"resized-ssh\n",
            b"probe-fallback\n",
            b"after-probe-reupload\n",
            b"bandwidth-fallback\n",
            b"after-bandwidth-reupload\n",
        ],
    ));
    assert!(!decoded.windows(4).any(|window| window == b"t=f,"));
    assert!(!decoded.windows(4).any(|window| window == b"t=t,"));
    assert!(!decoded.windows(4).any(|window| window == b"t=s,"));
    assert!(!decoded.windows(4).any(|window| window == b"/tmp"));
}

#[test]
fn plain_ssh_physical_capture_rejects_a_valid_base64_mutation() {
    let metadata: serde_json::Value =
        serde_json::from_str(include_str!("fixtures/plain_ssh_physical.json"))
            .expect("physical metadata");
    let original = decode_hex(include_str!("fixtures/plain_ssh_physical_stream.hex").trim())
        .expect("physical stream hex");
    let commands = parse_kitty_apc_commands(&original).expect("physical Kitty commands");
    let transfer = commands
        .iter()
        .find(|command| command.field(b"a").ok().flatten() == Some(b"t".as_slice()))
        .expect("physical transfer command");
    let mutation_offset = transfer.payload_range.as_ref().expect("physical transfer payload").start;
    let mut mutated = original;
    let replacement = if mutated[mutation_offset] == b'A' { b'B' } else { b'A' };
    assert!(base64_value(replacement).is_some());
    mutated[mutation_offset] = replacement;
    let mutated_commands = parse_kitty_apc_commands(&mutated).expect("mutated Kitty commands");
    let mutated_transfer = mutated_commands
        .iter()
        .find(|command| command.field(b"a").ok().flatten() == Some(b"t".as_slice()))
        .expect("mutated transfer command");
    assert!(decode_base64(&mutated_transfer.payload).is_ok());
    let expected_payload_sha256 = metadata
        .get("payload_sha256")
        .and_then(serde_json::Value::as_str)
        .expect("physical payload digest");
    assert!(
        parse_physical_capture(
            &mutated,
            metadata_usize(&metadata, "payload_bytes"),
            expected_payload_sha256,
        )
        .is_err()
    );
}

#[cfg(unix)]
#[derive(Debug)]
struct PhysicalRecordingIo {
    inner: PhysicalTerminalIo,
    output: Arc<Mutex<Vec<u8>>>,
    profile: RemoteLinkProfile,
    stats: Arc<Mutex<RemoteLinkStats>>,
}

#[cfg(unix)]
impl PhysicalRecordingIo {
    fn with_profile(
        inner: PhysicalTerminalIo,
        output: Arc<Mutex<Vec<u8>>>,
        profile: RemoteLinkProfile,
    ) -> (Self, Arc<Mutex<RemoteLinkStats>>) {
        let stats = Arc::new(Mutex::new(RemoteLinkStats::default()));
        (Self { inner, output, profile, stats: Arc::clone(&stats) }, stats)
    }
}

#[cfg(unix)]
impl TerminalIo for PhysicalRecordingIo {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        self.inner.read(buffer)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let input = &bytes[..bytes.len().min(self.profile.bytes_per_write)];
        let written = self.inner.write(input)?;
        if let Ok(mut output) = self.output.lock() {
            output.extend_from_slice(&bytes[..written]);
        }
        let mut link_stats = self.stats.lock().map_err(|_| TerminalIoError::Failed)?;
        link_stats.bytes = link_stats.bytes.saturating_add(written);
        link_stats.writes = link_stats.writes.saturating_add(1);
        link_stats.virtual_delay_ms =
            link_stats.virtual_delay_ms.saturating_add(self.profile.delay_ms);
        drop(link_stats);
        #[expect(
            clippy::disallowed_methods,
            reason = "The ignored physical trace injects one bounded constrained-link delay."
        )]
        std::thread::sleep(Duration::from_millis(self.profile.delay_ms));
        Ok(written)
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        self.inner.flush()
    }
}

#[cfg(unix)]
fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        output.push(char::from(DIGITS[usize::from(byte >> 4)]));
        output.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    output
}

#[cfg(unix)]
#[test]
#[ignore = "requires a reachable SSH-backed Kitty PTY"]
#[expect(
    clippy::too_many_lines,
    reason = "The manual physical trace intentionally exercises every remote lifecycle phase."
)]
fn plain_ssh_physical_scene_trace() -> Result<(), Box<dyn Error>> {
    let physical = stage("physical open", PhysicalTerminal::open())?;
    if !physical.observation().is_interactive() {
        return Err(std::io::Error::other("physical SSH PTY is not interactive").into());
    }
    let size = physical.observation().size;
    let output = Arc::new(Mutex::new(Vec::new()));
    let (io, platform) = physical.split();
    let profile = RemoteLinkProfile::constrained();
    let (recording_io, link_stats) = PhysicalRecordingIo::with_profile(io, output.clone(), profile);
    let mut session =
        stage("physical session open", TerminalSession::open(recording_io, platform))?;
    let generation = stage("physical generation", ProbeGeneration::new(1, ROUTE_GENERATION))?;
    stage("physical reconnect", session.reconnect_probes(generation.clone(), 0))?;
    let graphics = physical_kitty_probe(&mut session, &generation)?;

    let (text, frame_geometry) = geometry(1, size.columns, size.rows);
    let initial = single_chunked_scene_plan(frame_geometry.clone(), 0);
    let mut bridge = KittyFrameBridge::new();
    let (candidate, initial_frame) =
        bridge.prepare(b"physical-ssh\n", &initial, Some(&text), Some(&graphics))?;
    assert!(initial_frame.has_graphics());
    physical_write(&mut session, &initial_frame)?;
    bridge = candidate;
    assert_eq!(bridge.residency_count(), 1);
    assert!(initial_frame.as_bytes().windows(4).any(|window| window == b"m=1;"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=f,"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=t,"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=s,"));

    let (reused, idle, initial_fallback) = prepare_remote_frame(
        &bridge,
        RemoteFrameKind::Decorative,
        b"physical-ssh\n",
        &initial,
        &text,
        &graphics,
        profile,
        &generation,
    )?;
    assert!(!initial_fallback);
    assert!(idle.is_empty());
    bridge = reused;

    let moved = single_chunked_scene_plan(frame_geometry, 8);
    let (moved_bridge, movement, movement_fallback) = prepare_remote_frame(
        &bridge,
        RemoteFrameKind::Decorative,
        b"",
        &moved,
        &text,
        &graphics,
        profile,
        &generation,
    )?;
    assert!(!movement_fallback);
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    physical_write(&mut session, &movement)?;
    bridge = moved_bridge;

    let requested_resize = TerminalSize::new(size.columns.saturating_add(5), size.rows);
    let mut resize_guard = PtyResizeGuard::new(size, requested_resize)?;
    let resized = stage("physical resize", session.resize())?;
    let resized_session_generation = session.probe_generation().session();
    assert_eq!(resized, requested_resize);
    assert_eq!(resized_session_generation, 2);
    let (resized_text, resized_geometry) =
        geometry_for(resized_session_generation, 2, resized.columns, resized.rows);
    let resized_generation = ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?;
    let resized_graphics = physical_kitty_probe(&mut session, &resized_generation)?;
    let resized_plan = single_chunked_scene_plan(resized_geometry, 0);
    let (resized_bridge, resized_frame) = bridge.prepare(
        b"resized-ssh\n",
        &resized_plan,
        Some(&resized_text),
        Some(&resized_graphics),
    )?;
    assert!(resized_frame.as_bytes().windows(4).any(|window| window == b"a=t,"));
    physical_write(&mut session, &resized_frame)?;
    bridge = resized_bridge;
    assert_eq!(bridge.residency_count(), 1);

    let disabled = KittyGraphicsCapabilities::disabled(
        ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
        TransferRouteEvidence::new(
            TransferRoute::Ssh,
            CapabilityEvidenceRecord::unknown(resized_session_generation),
        ),
    );
    let (_, probe_fallback) =
        bridge.prepare(b"probe-fallback\n", &resized_plan, Some(&resized_text), Some(&disabled))?;
    assert_eq!(probe_fallback.as_bytes(), b"probe-fallback\n");
    assert!(!probe_fallback.has_graphics());

    let (clean, cleanup) = bridge.prepare_cleanup_for_generation(
        b"probe-fallback\n",
        usize::MAX,
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"probe-fallback\n"));
    physical_write(&mut session, &cleanup)?;
    bridge = clean;
    assert_eq!(bridge.residency_count(), 0);
    assert_eq!(bridge.placement_count(), 0);

    let (after_probe, after_probe_frame, after_probe_fallback) = prepare_remote_frame(
        &bridge,
        RemoteFrameKind::Function,
        b"after-probe-reupload\n",
        &resized_plan,
        &resized_text,
        &resized_graphics,
        profile,
        &resized_generation,
    )?;
    assert!(!after_probe_fallback);
    physical_write(&mut session, &after_probe_frame)?;
    bridge = after_probe;

    let budget_error = bridge
        .prepare_with_budget(
            b"bandwidth-fallback\n",
            &resized_plan,
            Some(&resized_text),
            Some(&resized_graphics),
            b"bandwidth-fallback\n".len(),
        )
        .expect_err("physical bandwidth bound must select cell fallback");
    assert_eq!(budget_error.kind(), sytui_terminal::KittyFramePlanErrorKind::LimitExceeded);
    let (clean_after_bandwidth, bandwidth_cleanup) = bridge.prepare_cleanup_for_generation(
        b"bandwidth-fallback\n",
        usize::MAX,
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(bandwidth_cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(bandwidth_cleanup.as_bytes().ends_with(b"bandwidth-fallback\n"));
    physical_write(&mut session, &bandwidth_cleanup)?;
    bridge = clean_after_bandwidth;
    assert_eq!(bridge.residency_count(), 0);

    let (after_bandwidth, after_bandwidth_frame, after_bandwidth_fallback) = prepare_remote_frame(
        &bridge,
        RemoteFrameKind::Function,
        b"after-bandwidth-reupload\n",
        &resized_plan,
        &resized_text,
        &resized_graphics,
        profile,
        &resized_generation,
    )?;
    assert!(!after_bandwidth_fallback);
    physical_write(&mut session, &after_bandwidth_frame)?;
    bridge = after_bandwidth;
    let (clean, teardown) = bridge.prepare_cleanup_for_generation(
        b"",
        usize::MAX,
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(teardown.as_bytes().windows(4).any(|window| window == b"a=d,"));
    physical_write(&mut session, &teardown)?;
    bridge = clean;
    assert_eq!(bridge.residency_count(), 0);
    resize_guard.restore()?;
    stage("physical session close", session.close())?;

    let output = output.lock().map_or_else(|_| Vec::new(), |output| output.clone());
    assert!(!output.windows(4).any(|window| window == b"t=f,"));
    assert!(!output.windows(4).any(|window| window == b"t=t,"));
    assert!(!output.windows(4).any(|window| window == b"t=s,"));
    assert!(!output.windows(4).any(|window| window == b"/tmp"));
    assert!(ordered_markers(
        &output,
        &[
            b"physical-ssh\n",
            b"resized-ssh\n",
            b"probe-fallback\n",
            b"after-probe-reupload\n",
            b"bandwidth-fallback\n",
            b"after-bandwidth-reupload\n",
        ],
    ));
    let link_stats = link_stats.lock().map_or(RemoteLinkStats::default(), |stats| *stats);
    assert!(link_stats.bytes <= profile.function_bytes.saturating_mul(16));
    assert!(link_stats.virtual_delay_ms <= profile.function_deadline_ms.saturating_mul(16));
    println!(
        "SYTUI60_PHYSICAL route={} terminal=kitty terminal_version={} session_generations=1,2 size={}x{} resized={}x{} resize_generation={} bytes={} direct_frames={} chunked_frames={} cleanup_commands={} probe_reply=OK in_band=true no_local_media=true policy=decorative-upload-suppressed policy_decorative_budget={} policy_function_budget={} link_chunk_bytes={} link_delay_ms={} virtual_delay_ms={} probe_fallback=true bandwidth_fallback=true teardown=true stream_hex={}",
        ROUTE_GENERATION,
        KITTY_VERSION,
        size.columns,
        size.rows,
        resized.columns,
        resized.rows,
        resized_session_generation,
        output.len(),
        count_bytes(&output, b"t=d,"),
        count_bytes(&output, b"m=1;"),
        count_bytes(&output, b"a=d"),
        profile.decorative_bytes,
        profile.function_bytes,
        profile.bytes_per_write,
        profile.delay_ms,
        link_stats.virtual_delay_ms,
        hex(&output),
    );
    Ok(())
}
