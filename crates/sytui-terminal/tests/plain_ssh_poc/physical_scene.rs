use super::*;

#[cfg(unix)]
#[derive(Debug)]
pub(super) struct PhysicalRecordingIo {
    pub(super) inner: PhysicalTerminalIo,
    pub(super) output: Arc<Mutex<Vec<u8>>>,
    pub(super) profile: RemoteLinkProfile,
    pub(super) stats: Arc<Mutex<RemoteLinkStats>>,
}

#[cfg(unix)]
impl PhysicalRecordingIo {
    pub(super) fn with_profile(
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

    #[expect(clippy::map_err_ignore, reason = "the source adds nothing")]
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
        // Kept as a sleep: the delay is the simulated constrained link.
        std::thread::sleep(Duration::from_millis(self.profile.delay_ms));
        Ok(written)
    }

    fn flush(&mut self) -> Result<(), TerminalIoError> {
        self.inner.flush()
    }
}

#[cfg(unix)]
pub(super) fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut output = String::with_capacity(bytes.len().saturating_mul(2));
    for byte in bytes {
        output.push(char::from(DIGITS[usize::from(byte >> 4)]));
        output.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    output
}

#[cfg(unix)]
type PhysicalSession = TerminalSession<PhysicalRecordingIo, PhysicalTerminalPlatform>;

/// Live state the physical trace carries between its remote lifecycle phases.
#[cfg(unix)]
struct PhysicalRun {
    session: PhysicalSession,
    bridge: KittyFrameBridge,
    profile: RemoteLinkProfile,
    size: TerminalSize,
    output: Arc<Mutex<Vec<u8>>>,
    link_stats: Arc<Mutex<RemoteLinkStats>>,
}

/// Geometry, proofs and plan of the resized terminal that later phases reuse.
#[cfg(unix)]
struct ResizedScene {
    size: TerminalSize,
    session_generation: u64,
    generation: ProbeGeneration,
    text: TerminalTextGeometryCapabilities,
    graphics: KittyProbeCapabilities,
    plan: KittyFramePlan,
}

#[cfg(unix)]
#[test]
#[ignore = "requires a reachable SSH-backed Kitty PTY"]
pub(super) fn plain_ssh_physical_scene_trace() -> Result<(), Box<dyn Error>> {
    let (mut run, generation) = open_physical_run()?;
    drive_initial_frames(&mut run, &generation)?;
    let (mut resize_guard, scene) = drive_resize(&mut run)?;
    drive_probe_fallback(&mut run, &scene)?;
    drive_bandwidth_fallback(&mut run, &scene)?;
    drive_teardown(&mut run, &scene)?;
    resize_guard.restore()?;
    stage("physical session close", run.session.close())?;
    let summary = report_physical_trace(&run, &scene);
    println!("{summary}");
    Ok(())
}

#[cfg(unix)]
fn open_physical_run() -> Result<(PhysicalRun, ProbeGeneration), Box<dyn Error>> {
    let physical = stage("physical open", PhysicalTerminal::open())?;
    if !physical.observation().is_interactive() {
        return Err(std::io::Error::other("physical SSH PTY is not interactive").into());
    }
    let size = physical.observation().size;
    let output = Arc::new(Mutex::new(Vec::new()));
    let (io, platform) = physical.split();
    let profile = RemoteLinkProfile::constrained();
    let (recording_io, link_stats) =
        PhysicalRecordingIo::with_profile(io, Arc::clone(&output), profile);
    let mut session =
        stage("physical session open", TerminalSession::open(recording_io, platform))?;
    let generation = stage("physical generation", ProbeGeneration::new(1, ROUTE_GENERATION))?;
    stage("physical reconnect", session.reconnect_probes(generation.clone(), 0))?;
    let run =
        PhysicalRun { session, bridge: KittyFrameBridge::new(), profile, size, output, link_stats };
    Ok((run, generation))
}

/// First upload, an idle repeat that must reuse residency, and a move that must not re-upload.
#[cfg(unix)]
fn drive_initial_frames(
    run: &mut PhysicalRun,
    generation: &ProbeGeneration,
) -> Result<(), Box<dyn Error>> {
    let graphics = physical_kitty_probe(&mut run.session, generation)?;
    let (text, frame_geometry) = geometry(1, run.size.columns, run.size.rows);
    let initial = single_chunked_scene_plan(frame_geometry.clone(), 0);
    let (candidate, initial_frame) =
        run.bridge.prepare(b"physical-ssh\n", &initial, Some(&text), Some(&graphics))?;
    assert!(initial_frame.has_graphics());
    physical_write(&mut run.session, &initial_frame)?;
    run.bridge = candidate;
    assert_eq!(run.bridge.residency_count(), 1);
    assert!(initial_frame.as_bytes().windows(4).any(|window| window == b"m=1;"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=f,"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=t,"));
    assert!(!initial_frame.as_bytes().windows(4).any(|window| window == b"t=s,"));

    let (reused, idle, initial_fallback) = prepare_remote_frame(
        &run.bridge,
        RemoteFrameKind::Decorative,
        b"physical-ssh\n",
        &initial,
        &text,
        &graphics,
        run.profile,
        generation,
    )?;
    assert!(!initial_fallback);
    assert!(idle.is_empty());
    run.bridge = reused;

    let moved = single_chunked_scene_plan(frame_geometry, 8);
    let (moved_bridge, movement, movement_fallback) = prepare_remote_frame(
        &run.bridge,
        RemoteFrameKind::Decorative,
        b"",
        &moved,
        &text,
        &graphics,
        run.profile,
        generation,
    )?;
    assert!(!movement_fallback);
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    physical_write(&mut run.session, &movement)?;
    run.bridge = moved_bridge;
    Ok(())
}

/// Resize the real PTY and re-upload for the new generation. The guard restores the window.
#[cfg(unix)]
fn drive_resize(run: &mut PhysicalRun) -> Result<(PtyResizeGuard, ResizedScene), Box<dyn Error>> {
    let requested_resize = TerminalSize::new(run.size.columns.saturating_add(5), run.size.rows);
    let resize_guard = PtyResizeGuard::new(run.size, requested_resize)?;
    let resized = stage("physical resize", run.session.resize())?;
    let session_generation = run.session.probe_generation().session();
    assert_eq!(resized, requested_resize);
    assert_eq!(session_generation, 2);
    let (text, resized_geometry) =
        geometry_for(session_generation, 2, resized.columns, resized.rows);
    let generation = ProbeGeneration::new(session_generation, ROUTE_GENERATION)?;
    let graphics = physical_kitty_probe(&mut run.session, &generation)?;
    let plan = single_chunked_scene_plan(resized_geometry, 0);
    let (resized_bridge, resized_frame) =
        run.bridge.prepare(b"resized-ssh\n", &plan, Some(&text), Some(&graphics))?;
    assert!(resized_frame.as_bytes().windows(4).any(|window| window == b"a=t,"));
    physical_write(&mut run.session, &resized_frame)?;
    run.bridge = resized_bridge;
    assert_eq!(run.bridge.residency_count(), 1);
    Ok((
        resize_guard,
        ResizedScene { size: resized, session_generation, generation, text, graphics, plan },
    ))
}

/// A disabled probe falls back to cells; cleanup then clears residency and a function frame re-uploads.
#[cfg(unix)]
fn drive_probe_fallback(run: &mut PhysicalRun, scene: &ResizedScene) -> Result<(), Box<dyn Error>> {
    let disabled = KittyProbeCapabilities::disabled(
        ProbeGeneration::new(scene.session_generation, ROUTE_GENERATION)?,
        TransferRouteEvidence::new(
            TransferRoute::Ssh,
            CapabilityEvidenceRecord::unknown(scene.session_generation),
        ),
    );
    let (_, probe_fallback) =
        run.bridge.prepare(b"probe-fallback\n", &scene.plan, Some(&scene.text), Some(&disabled))?;
    assert_eq!(probe_fallback.as_bytes(), b"probe-fallback\n");
    assert!(!probe_fallback.has_graphics());

    let (clean, cleanup) = run.bridge.prepare_cleanup_for_generation(
        b"probe-fallback\n",
        usize::MAX,
        &ProbeGeneration::new(scene.session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"probe-fallback\n"));
    physical_write(&mut run.session, &cleanup)?;
    run.bridge = clean;
    assert_eq!(run.bridge.residency_count(), 0);
    assert_eq!(run.bridge.placement_count(), 0);

    let (after_probe, after_probe_frame, after_probe_fallback) = prepare_remote_frame(
        &run.bridge,
        RemoteFrameKind::Function,
        b"after-probe-reupload\n",
        &scene.plan,
        &scene.text,
        &scene.graphics,
        run.profile,
        &scene.generation,
    )?;
    assert!(!after_probe_fallback);
    physical_write(&mut run.session, &after_probe_frame)?;
    run.bridge = after_probe;
    Ok(())
}

/// A bandwidth bound selects the cell fallback; cleanup then clears residency and a function frame re-uploads.
#[cfg(unix)]
fn drive_bandwidth_fallback(
    run: &mut PhysicalRun,
    scene: &ResizedScene,
) -> Result<(), Box<dyn Error>> {
    let Err(budget_error) = run.bridge.prepare_with_budget(
        b"bandwidth-fallback\n",
        &scene.plan,
        Some(&scene.text),
        Some(&scene.graphics),
        b"bandwidth-fallback\n".len(),
    ) else {
        return Err(
            std::io::Error::other("physical bandwidth bound must select cell fallback").into()
        );
    };
    assert_eq!(budget_error.kind(), sytui_terminal::KittyFramePlanErrorKind::LimitExceeded);
    let (clean_after_bandwidth, bandwidth_cleanup) = run.bridge.prepare_cleanup_for_generation(
        b"bandwidth-fallback\n",
        usize::MAX,
        &ProbeGeneration::new(scene.session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(bandwidth_cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(bandwidth_cleanup.as_bytes().ends_with(b"bandwidth-fallback\n"));
    physical_write(&mut run.session, &bandwidth_cleanup)?;
    run.bridge = clean_after_bandwidth;
    assert_eq!(run.bridge.residency_count(), 0);

    let (after_bandwidth, after_bandwidth_frame, after_bandwidth_fallback) = prepare_remote_frame(
        &run.bridge,
        RemoteFrameKind::Function,
        b"after-bandwidth-reupload\n",
        &scene.plan,
        &scene.text,
        &scene.graphics,
        run.profile,
        &scene.generation,
    )?;
    assert!(!after_bandwidth_fallback);
    physical_write(&mut run.session, &after_bandwidth_frame)?;
    run.bridge = after_bandwidth;
    Ok(())
}

#[cfg(unix)]
fn drive_teardown(run: &mut PhysicalRun, scene: &ResizedScene) -> Result<(), Box<dyn Error>> {
    let (clean, teardown) = run.bridge.prepare_cleanup_for_generation(
        b"",
        usize::MAX,
        &ProbeGeneration::new(scene.session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(teardown.as_bytes().windows(4).any(|window| window == b"a=d,"));
    physical_write(&mut run.session, &teardown)?;
    run.bridge = clean;
    assert_eq!(run.bridge.residency_count(), 0);
    Ok(())
}

/// Assert the recorded wire output stayed in band and ordered, then return the trace summary.
#[cfg(unix)]
fn report_physical_trace(run: &PhysicalRun, scene: &ResizedScene) -> String {
    let profile = run.profile;
    let size = run.size;
    let resized = scene.size;
    let output = run.output.lock().map_or_else(|_| Vec::new(), |output| output.clone());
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
    let link_stats = run.link_stats.lock().map_or(RemoteLinkStats::default(), |stats| *stats);
    assert!(link_stats.bytes <= profile.function_bytes.saturating_mul(16));
    assert!(link_stats.virtual_delay_ms <= profile.function_deadline_ms.saturating_mul(16));
    format!(
        "SYTUI60_PHYSICAL route={} terminal=kitty terminal_version={} session_generations=1,2 size={}x{} resized={}x{} resize_generation={} bytes={} direct_frames={} chunked_frames={} cleanup_commands={} probe_reply=OK in_band=true no_local_media=true policy=decorative-upload-suppressed policy_decorative_budget={} policy_function_budget={} link_chunk_bytes={} link_delay_ms={} virtual_delay_ms={} probe_fallback=true bandwidth_fallback=true teardown=true stream_hex={}",
        ROUTE_GENERATION,
        KITTY_VERSION,
        size.columns,
        size.rows,
        resized.columns,
        resized.rows,
        scene.session_generation,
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
    )
}
