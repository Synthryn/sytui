use std::collections::VecDeque;
use std::error::Error;
use std::fmt::Display;
use std::sync::{Arc, Mutex};

#[cfg(unix)]
use rustix::termios::{Winsize, tcsetwinsize};
use sytui_protocol::ClipRect;
use sytui_terminal::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    CompositionCapabilities, GeometryConfidence, KittyFrameBridge, KittyFrameGeometry,
    KittyFramePlacement, KittyFramePlan, KittyFrameResource, KittyGraphicsCapabilities,
    KittyTransferFrame, KittyTransferPayload, PlatformError, ProbeGeneration, TerminalCapabilities,
    TerminalIo, TerminalIoError, TerminalPlatform, TerminalSession, TerminalSize,
    TerminalTextGeometryCapabilities, TransferCapabilities, TransferLimits, TransferMedia,
    TransferRoute, TransferRouteEvidence,
};
#[cfg(unix)]
use sytui_terminal::{PhysicalTerminal, PhysicalTerminalIo};

const SESSION_GENERATION: u64 = 7;
const ROUTE_GENERATION: &str = "ssh";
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
    let mut capabilities = KittyGraphicsCapabilities::supported(generation, route);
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
    expected_initial.extend_from_slice(b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1\x1b\\");
    expected_initial
        .extend_from_slice(b"\x1b[1;2H\x1b_Ga=p,i=2,p=2,x=0,y=0,w=1,h=1,c=1,r=1,z=1\x1b\\");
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

#[test]
fn plain_ssh_physical_evidence_fixture_is_sanitized_and_exactly_framed() {
    let metadata = include_str!("fixtures/plain_ssh_physical.json");
    let stream = include_str!("fixtures/plain_ssh_physical_stream.hex").trim();
    assert!(metadata.contains("\"route\": \"ssh\""));
    assert!(metadata.contains("\"terminal\": \"kitty\""));
    assert!(metadata.contains("\"native_output_bytes\": 17313"));
    assert!(!metadata.contains("/tmp"));
    assert!(!metadata.contains("user_key"));
    assert!(!metadata.contains("GH_") && !metadata.contains("TOKEN"));
    assert_eq!(stream.len(), 34_626);
    assert!(stream.as_bytes().chunks_exact(2).all(|pair| pair.iter().all(u8::is_ascii_hexdigit)));
    assert!(stream.contains("1b5f4761"));
    assert!(stream.contains("743d64"));
}

#[cfg(unix)]
#[derive(Debug)]
struct PhysicalRecordingIo {
    inner: PhysicalTerminalIo,
    output: Arc<Mutex<Vec<u8>>>,
}

#[cfg(unix)]
impl PhysicalRecordingIo {
    fn new(inner: PhysicalTerminalIo, output: Arc<Mutex<Vec<u8>>>) -> Self {
        Self { inner, output }
    }
}

#[cfg(unix)]
impl TerminalIo for PhysicalRecordingIo {
    fn read(&mut self, buffer: &mut [u8]) -> Result<usize, TerminalIoError> {
        self.inner.read(buffer)
    }

    fn write(&mut self, bytes: &[u8]) -> Result<usize, TerminalIoError> {
        let written = self.inner.write(bytes)?;
        if let Ok(mut output) = self.output.lock() {
            output.extend_from_slice(&bytes[..written]);
        }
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
    let size = physical.observation().size;
    let output = Arc::new(Mutex::new(Vec::new()));
    let (io, platform) = physical.split();
    let mut session = stage(
        "physical session open",
        TerminalSession::open(PhysicalRecordingIo::new(io, Arc::clone(&output)), platform),
    )?;
    let generation = stage("physical generation", ProbeGeneration::new(1, ROUTE_GENERATION))?;
    stage("physical reconnect", session.reconnect_probes(generation, 0))?;

    let (text, frame_geometry) = geometry(1, size.columns, size.rows);
    let graphics = ssh_graphics_capabilities(1)?;
    let mut initial = scene_plan(frame_geometry.clone(), 0);
    initial.resources[1].width = 32;
    initial.resources[1].height = 32;
    initial.resources[1].rgba = vec![127; 32 * 32 * 4];
    let mut bridge = KittyFrameBridge::new();
    let (candidate, initial_frame) =
        bridge.prepare(b"physical-ssh\n", &initial, Some(&text), Some(&graphics))?;
    assert!(initial_frame.has_graphics());
    stage("physical initial write", initial_frame.write_to(&mut session, None))?;
    bridge = candidate;
    assert_eq!(bridge.residency_count(), 2);
    assert!(initial_frame.as_bytes().windows(4).any(|window| window == b"m=1;"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=f,"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=t,"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=s,"));

    let (reused, idle) =
        bridge.prepare(b"physical-ssh\n", &initial, Some(&text), Some(&graphics))?;
    assert!(idle.is_empty());
    bridge = reused;

    let mut moved = scene_plan(frame_geometry, 8);
    moved.resources[1] = initial.resources[1].clone();
    let (moved_bridge, movement) = bridge.prepare(b"", &moved, Some(&text), Some(&graphics))?;
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    stage("physical movement write", movement.write_to(&mut session, None))?;
    bridge = moved_bridge;

    let requested_resize = TerminalSize::new(size.columns.saturating_add(5), size.rows);
    resize_pty(requested_resize)?;
    let resized = stage("physical resize", session.resize())?;
    let resized_session_generation = session.probe_generation().session();
    assert_eq!(resized, requested_resize);
    let (resized_text, resized_geometry) =
        geometry_for(resized_session_generation, 2, resized.columns, resized.rows);
    let resized_graphics = ssh_graphics_capabilities(resized_session_generation)?;
    let mut resized_plan = scene_plan(resized_geometry, 0);
    resized_plan.resources[1] = initial.resources[1].clone();
    let (resized_bridge, resized_frame) = bridge.prepare(
        b"resized-ssh\n",
        &resized_plan,
        Some(&resized_text),
        Some(&resized_graphics),
    )?;
    assert!(resized_frame.as_bytes().windows(4).any(|window| window == b"a=t,"));
    stage("physical resized write", resized_frame.write_to(&mut session, None))?;
    bridge = resized_bridge;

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

    let (clean, cleanup) = bridge.prepare_cleanup_for_generation(
        b"cell-fallback\n",
        usize::MAX,
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"cell-fallback\n"));
    stage("physical cleanup write", cleanup.write_to(&mut session, None))?;
    bridge = clean;
    assert_eq!(bridge.residency_count(), 0);
    assert_eq!(bridge.placement_count(), 0);

    let (restored, restored_frame) = bridge.prepare(
        b"restored-ssh\n",
        &resized_plan,
        Some(&resized_text),
        Some(&resized_graphics),
    )?;
    stage("physical restored write", restored_frame.write_to(&mut session, None))?;
    bridge = restored;
    let (clean, teardown) = bridge.prepare_cleanup_for_generation(
        b"",
        usize::MAX,
        &ProbeGeneration::new(resized_session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(teardown.as_bytes().windows(4).any(|window| window == b"a=d,"));
    stage("physical teardown write", teardown.write_to(&mut session, None))?;
    bridge = clean;
    assert_eq!(bridge.residency_count(), 0);
    resize_pty(size)?;
    stage("physical session close", session.close())?;

    let output = output.lock().map_or_else(|_| Vec::new(), |output| output.clone());
    assert!(!output.windows(4).any(|window| window == b"t=f,"));
    assert!(!output.windows(4).any(|window| window == b"t=t,"));
    assert!(!output.windows(4).any(|window| window == b"t=s,"));
    assert!(!output.windows(4).any(|window| window == b"/tmp"));
    println!(
        "SYTUI53_PHYSICAL route=ssh size={}x{} resized={}x{} resize_generation={} bytes={} in_band=true no_local_media=true probe_fallback=true bandwidth_fallback=true teardown=true stream_hex={}",
        size.columns,
        size.rows,
        resized.columns,
        resized.rows,
        resized_session_generation,
        output.len(),
        hex(&output),
    );
    Ok(())
}
