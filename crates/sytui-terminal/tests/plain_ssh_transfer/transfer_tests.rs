use super::*;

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
fn plain_ssh_remote_policy_bounds_decorative_work_before_function() -> Result<(), Box<dyn Error>> {
    let profile = RemoteLinkProfile::constrained();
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
    let at = |needle: &[u8]| {
        function_frame.as_bytes().windows(needle.len()).position(|window| window == needle)
    };
    assert!(at(b"function\n").is_some() && at(b"function\n") < at(b"a=p,"));
    write_function_frame_within_budget(&mut session, &sink, &function_frame, profile)?;
    bridge = function_bridge;

    let (clean_bridge, cleanup) =
        bridge.prepare_cleanup_for_generation(b"", profile.function_bytes, &generation)?;
    assert!(cleanup.len() <= profile.function_bytes);
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    write_envelope(&mut session, &cleanup)?;
    bridge = clean_bridge;
    assert!(!bridge.has_state());
    session.close()?;

    assert_constrained_trace_output(&trace, &sink, profile);
    Ok(())
}

#[test]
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
    assert_initial_frame_bytes(&initial_output);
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

    bridge = prepare_probe_fallback_cleanup(
        &mut session,
        &bridge,
        &resized,
        &text_after_resize,
        resized_session_generation,
    )?;

    bridge = prepare_bandwidth_fallback(
        &bridge,
        &resized,
        &text_after_resize,
        &resized_graphics,
        resized_session_generation,
    )?;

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

    assert_scene_trace_output(&trace);
    Ok(())
}

fn assert_constrained_trace_output(
    trace: &RemoteTrace,
    sink: &ConstrainedRemoteSink,
    profile: RemoteLinkProfile,
) {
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
}

/// Write one function frame and assert the link bytes and virtual delay stay inside the policy.
fn write_function_frame_within_budget<IO: TerminalIo, PLATFORM: TerminalPlatform>(
    session: &mut TerminalSession<IO, PLATFORM>,
    sink: &ConstrainedRemoteSink,
    function_frame: &sytui_terminal::KittyFrameEnvelope,
    profile: RemoteLinkProfile,
) -> Result<(), Box<dyn Error>> {
    let before_function = sink.stats();
    write_envelope(session, function_frame)?;
    let function_stats = sink.stats();
    let function_bytes = function_stats.bytes.saturating_sub(before_function.bytes);
    let function_delay =
        function_stats.virtual_delay_ms.saturating_sub(before_function.virtual_delay_ms);
    assert!(function_bytes <= profile.function_bytes);
    assert!(function_delay <= profile.function_deadline_ms);
    assert!(function_delay <= profile.virtual_delay_ms(function_frame.len()));
    Ok(())
}

/// The exact in-band wire bytes of the first two-image scene frame.
fn assert_initial_frame_bytes(initial_output: &[u8]) {
    assert!(initial_output.windows(4).any(|window| window == b"t=d,"));
    for selector in [b"t=f,".as_slice(), b"t=t,".as_slice(), b"t=s,".as_slice()] {
        assert!(!initial_output.windows(selector.len()).any(|window| window == selector));
    }
    let mut expected_initial = Vec::new();
    expected_initial.extend_from_slice(b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/wAA/w==\x1b\\");
    expected_initial.extend_from_slice(b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=2,m=0;AP8A/w==\x1b\\");
    expected_initial.extend_from_slice(b"SSH\n");
    expected_initial.extend_from_slice(
        b"\x1b7\x1b[1;1H\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024\x1b\\",
    );
    expected_initial.extend_from_slice(
        b"\x1b[1;2H\x1b_Ga=p,q=1,i=2,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1024\x1b\\\x1b8\x1b[5n",
    );
    assert_eq!(initial_output, expected_initial);
}

/// An oversized scene must fail the bandwidth preflight and fall back to cell-only output.
fn prepare_bandwidth_fallback(
    bridge: &KittyFrameBridge,
    resized: &KittyFramePlan,
    text: &TerminalTextGeometryCapabilities,
    graphics: &KittyProbeCapabilities,
    session_generation: u64,
) -> Result<KittyFrameBridge, Box<dyn Error>> {
    let Err(bandwidth_error) = bridge.prepare_with_budget(
        b"bandwidth-fallback\n",
        resized,
        Some(text),
        Some(graphics),
        b"bandwidth-fallback\n".len(),
    ) else {
        return Err(
            std::io::Error::other("bandwidth preflight must reject the oversized scene").into()
        );
    };
    assert_eq!(bandwidth_error.kind(), sytui_terminal::KittyFramePlanErrorKind::LimitExceeded);
    let (fallback_bridge, bandwidth_fallback) = bridge.prepare_cleanup_for_generation(
        b"bandwidth-fallback\n",
        b"bandwidth-fallback\n".len(),
        &ProbeGeneration::new(session_generation, ROUTE_GENERATION)?,
    )?;
    assert_eq!(bandwidth_fallback.as_bytes(), b"bandwidth-fallback\n");
    assert!(!bandwidth_fallback.has_graphics());
    Ok(fallback_bridge)
}

/// A rejected probe must leave cells only; the cleanup frame then clears the resident images.
fn prepare_probe_fallback_cleanup<IO: TerminalIo, PLATFORM: TerminalPlatform>(
    session: &mut TerminalSession<IO, PLATFORM>,
    bridge: &KittyFrameBridge,
    resized: &KittyFramePlan,
    text: &TerminalTextGeometryCapabilities,
    session_generation: u64,
) -> Result<KittyFrameBridge, Box<dyn Error>> {
    let rejected = KittyProbeCapabilities::rejected(
        ProbeGeneration::new(session_generation, ROUTE_GENERATION)?,
        TransferRouteEvidence::new(TransferRoute::Ssh, evidence(session_generation, 3)),
    );
    let (_, probe_fallback) =
        bridge.prepare(b"probe-fallback\n", resized, Some(text), Some(&rejected))?;
    assert_eq!(probe_fallback.as_bytes(), b"probe-fallback\n");
    assert!(!probe_fallback.has_graphics());
    let (clean_bridge, cleanup) = bridge.prepare_cleanup_for_generation(
        b"probe-fallback\n",
        usize::MAX,
        &ProbeGeneration::new(session_generation, ROUTE_GENERATION)?,
    )?;
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"probe-fallback\n"));
    write_envelope(session, &cleanup)?;
    Ok(clean_bridge)
}

fn assert_scene_trace_output(trace: &RemoteTrace) {
    let output = trace.output();
    assert!(output.windows(4).any(|window| window == b"t=d,"));
    assert!(!output.windows(4).any(|window| window == b"t=f,"));
    assert!(!output.windows(4).any(|window| window == b"t=t,"));
    assert!(!output.windows(4).any(|window| window == b"t=s,"));
    assert!(!output.windows(4).any(|window| window == b"/tmp"));
    assert!(trace.flushes() >= 3);
}
