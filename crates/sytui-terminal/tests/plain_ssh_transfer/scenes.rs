use super::*;

pub(super) fn evidence(session_generation: u64, revision: u64) -> CapabilityEvidenceRecord {
    CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        session_generation,
        revision,
    )
}

pub(super) fn ssh_transfer_capabilities(session_generation: u64) -> TransferCapabilities {
    TransferCapabilities::plain_ssh_for(session_generation)
}

pub(super) fn ssh_graphics_capabilities(
    session_generation: u64,
) -> Result<KittyProbeCapabilities, Box<dyn Error>> {
    let generation = ProbeGeneration::new(session_generation, ROUTE_GENERATION)?;
    let route = TransferRouteEvidence::new(TransferRoute::Ssh, evidence(session_generation, 1));
    let mut capabilities = KittyProbeCapabilities::supported(generation.clone(), route);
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

pub(super) fn geometry(
    session_generation: u64,
    columns: u16,
    rows: u16,
) -> (TerminalTextGeometryCapabilities, KittyFrameGeometry) {
    geometry_for(session_generation, 1, columns, rows)
}

pub(super) fn geometry_for(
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

pub(super) fn scene_plan(geometry: KittyFrameGeometry, offset: i32) -> KittyFramePlan {
    KittyFramePlan {
        file_uploads: false,
        may_wait: false,
        overdue: false,
        geometry,
        resources: vec![
            KittyFrameResource {
                id: 1,
                generation: 1,
                width: 1,
                height: 1,
                rgba: vec![255, 0, 0, 255].into(),
            },
            KittyFrameResource {
                id: 2,
                generation: 1,
                width: 1,
                height: 1,
                rgba: vec![0, 255, 0, 255].into(),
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

pub(super) fn single_chunked_scene_plan(
    geometry: KittyFrameGeometry,
    offset: i32,
) -> KittyFramePlan {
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
        .collect::<Vec<_>>()
        .into();
    plan
}

pub(super) fn decorative_upload_plan(geometry: KittyFrameGeometry, offset: i32) -> KittyFramePlan {
    let mut plan = single_chunked_scene_plan(geometry, offset);
    plan.resources[0].generation = 2;
    plan.placements[0].resource_generation = 2;
    plan
}

#[expect(
    clippy::too_many_arguments,
    reason = "The test helper binds one bridge operation to its explicit route proof and link policy."
)]
pub(super) fn prepare_remote_frame(
    bridge: &KittyFrameBridge,
    kind: RemoteFrameKind,
    cell_bytes: &[u8],
    plan: &KittyFramePlan,
    text: &TerminalTextGeometryCapabilities,
    graphics: &KittyProbeCapabilities,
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

pub(super) fn write_envelope<IO: TerminalIo, PLATFORM: TerminalPlatform>(
    session: &mut TerminalSession<IO, PLATFORM>,
    envelope: &sytui_terminal::KittyFrameEnvelope,
) -> Result<(), sytui_terminal::SessionError> {
    envelope.write_to(session, None).map(|_| ())
}

#[cfg(unix)]
pub(super) fn stage<T, E: Display>(label: &str, result: Result<T, E>) -> Result<T, Box<dyn Error>> {
    result.map_err(|error| std::io::Error::other(format!("{label}: {error}"))).map_err(Into::into)
}

#[cfg(unix)]
#[expect(
    clippy::disallowed_methods,
    reason = "The ignored physical POC adjusts its own SSH PTY window for a real resize event."
)]
pub(super) fn resize_pty(size: TerminalSize) -> Result<(), Box<dyn Error>> {
    tcsetwinsize(
        std::io::stdout(),
        Winsize { ws_row: size.rows, ws_col: size.columns, ws_xpixel: 0, ws_ypixel: 0 },
    )?;
    Ok(())
}

#[cfg(unix)]
pub(super) struct PtyResizeGuard {
    pub(super) original: TerminalSize,
    pub(super) active: bool,
}

#[cfg(unix)]
impl PtyResizeGuard {
    pub(super) fn new(
        original: TerminalSize,
        resized: TerminalSize,
    ) -> Result<Self, Box<dyn Error>> {
        resize_pty(resized)?;
        Ok(Self { original, active: true })
    }

    pub(super) fn restore(&mut self) -> Result<(), Box<dyn Error>> {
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
            #[expect(
                clippy::let_underscore_must_use,
                reason = "the call is made for its side effect"
            )]
            let _ = resize_pty(self.original);
        }
    }
}

#[cfg(unix)]
pub(super) fn physical_write(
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
pub(super) fn physical_kitty_probe(
    session: &mut TerminalSession<PhysicalRecordingIo, PhysicalTerminalPlatform>,
    generation: &ProbeGeneration,
) -> Result<KittyProbeCapabilities, Box<dyn Error>> {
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
