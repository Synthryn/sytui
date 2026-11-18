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
#[test]
#[ignore = "requires a reachable SSH-backed Kitty PTY"]
#[expect(
    clippy::too_many_lines,
    reason = "The manual physical trace intentionally exercises every remote lifecycle phase."
)]
pub(super) fn plain_ssh_physical_scene_trace() -> Result<(), Box<dyn Error>> {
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
