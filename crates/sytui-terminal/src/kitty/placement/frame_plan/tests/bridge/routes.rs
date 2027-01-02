use super::*;

#[test]
fn fresh_visibility_recomputes_subcell_offset_even_when_footprint_is_unchanged() {
    let (text, graphics) = interactive_proof();
    let mut initial = bridge_plan(ClipRect::new(0, 0, 16, 16), Some(ClipRect::new(0, 0, 8, 16)));
    initial.resources[0].width = 16;
    initial.resources[0].height = 16;
    initial.resources[0].rgba = vec![255; 16 * 16 * 4].into();
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;
    initial.placements[0].visible_destination = Some(ClipRect::new(1, 0, 7, 16));
    let (_, update) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("fresh visibility");
    assert!(!update.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(update.as_bytes().windows(3).any(|window| window == b"X=1"));
    assert!(update.as_bytes().windows(5).any(|window| window == b"p=1,x"));
}

#[test]
fn bridge_candidate_is_not_published_when_the_envelope_write_fails() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (_, envelope) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut io = crate::testing::FakeTerminalIo::default();
    io.fail_after_bytes(2, crate::TerminalIoError::Failed);
    let mut session =
        crate::TerminalSession::open_headless(io, crate::testing::FakeTerminalPlatform::default())
            .expect("session");
    envelope.write_to(&mut session, None).unwrap_err();
    assert_eq!(bridge.residency_count(), 0);
    let (_, retry) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("retry frame");
    assert!(retry.as_bytes().windows(4).any(|window| window == b"a=t,"));
}

#[test]
fn failed_reflow_cleanup_retains_old_and_candidate_placement_ids() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (candidate, _) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let (_, cleanup) = bridge
        .prepare_cleanup_after_failure(&candidate, b"cells", usize::MAX, &generation)
        .expect("failure cleanup");
    let bytes = cleanup.as_bytes();
    assert!(bytes.windows(6).any(|window| window == b"p=1,d="));
    assert!(bytes.windows(6).any(|window| window == b"p=2,d="));
    let first_delete = bytes
        .windows(6)
        .position(|window| window == b"p=1,d=")
        .unwrap_or_else(|| panic!("old placement delete"));
    let second_delete = bytes
        .windows(6)
        .position(|window| window == b"p=2,d=")
        .unwrap_or_else(|| panic!("candidate placement delete"));
    let image_free = bytes
        .windows(3)
        .position(|window| window == b"d=I")
        .unwrap_or_else(|| panic!("image free"));
    assert!(first_delete < second_delete && second_delete < image_free);
    assert!(bytes.ends_with(b"cells"));
}

#[test]
fn capability_loss_emits_cleanup_without_publishing_until_delete_succeeds() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;
    assert_eq!(bridge.residency_count(), 1);

    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let (clean, cleanup) = bridge
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("capability downgrade cleanup");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(clean.residency_count(), 0);
    cleanup.write_to(&mut session, None).expect("cleanup write");
}

#[test]
fn missing_kitty_proof_keeps_cell_fallback_free_of_unproven_deletes() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");

    let (_, fallback) = bridge.prepare(b"cells", &plan, Some(&text), None).expect("cell fallback");
    assert_eq!(fallback.as_bytes(), b"cells");
    assert!(bridge.has_state());
}

#[test]
fn route_change_never_sends_cleanup_to_the_replacement_endpoint() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    bridge = next;
    let candidate = bridge
        .prepare_cleanup_after_failure(
            &bridge,
            b"cells",
            usize::MAX,
            &ProbeGeneration::new(7, "other-route").expect("generation"),
        )
        .expect("route cleanup");
    assert_eq!(candidate.1.as_bytes(), b"cells");
    assert!(!candidate.1.as_bytes().windows(4).any(|window| window == b"a=d,"));
}

#[test]
fn failed_new_route_frame_cleans_current_route_candidate_ids() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) =
        bridge.prepare(b"", &initial, Some(&text), Some(&graphics)).expect("frame");
    assert_eq!(bridge.generation.as_ref().map(|generation| generation.1.as_str()), Some("kitty"));
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let mut changed = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    changed.geometry.session_generation = 8;
    changed.geometry.route_generation = String::from("other-route");
    changed.placements[0].id = 2;
    changed.placements.push(KittyFramePlacement {
        id: 3,
        source_order: 1,
        ..changed.placements[0]
    });
    let (next_text, mut next_graphics) = proof_for(8, "other-route");
    next_graphics.composition.static_composition = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        8,
        2,
    );
    let (candidate, _) = bridge
        .prepare(b"", &changed, Some(&next_text), Some(&next_graphics))
        .expect("new route frame");
    assert_eq!(
        candidate.generation.as_ref().map(|generation| generation.1.as_str()),
        Some("other-route")
    );
    assert_eq!(candidate.placement_tokens.keys().copied().collect::<Vec<_>>(), vec![2, 3]);
    let cleanup = bridge
        .prepare_cleanup_after_failure(
            &candidate,
            b"cells",
            usize::MAX,
            &ProbeGeneration::new(8, "other-route").expect("generation"),
        )
        .expect("candidate cleanup")
        .1;
    assert!(cleanup.as_bytes().windows(5).any(|window| window == b"p=2,d"));
}

#[test]
fn same_route_resize_cleanup_precedes_cells_before_namespace_reuse() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let resized = ProbeGeneration::new(8, "kitty").expect("generation");
    let (candidate, cleanup) = bridge
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &resized)
        .expect("same route cleanup");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(cleanup.as_bytes().ends_with(b"cells"));
    assert!(!candidate.has_state());
}

#[test]
fn same_route_generation_reset_cleans_old_namespace_before_new_frame() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let mut next_plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    next_plan.geometry.session_generation = 8;
    let (next_text, next_graphics) = proof_for(8, "kitty");
    next_plan.geometry.cell_width = 8;
    next_plan.geometry.cell_height = 16;
    next_plan.geometry.window_width = 80;
    next_plan.geometry.window_height = 80;
    let (_, frame) = bridge
        .prepare(b"cells", &next_plan, Some(&next_text), Some(&next_graphics))
        .expect("reset frame");
    let bytes = frame.as_bytes();
    let delete = bytes
        .windows(4)
        .position(|window| window == b"a=d,")
        .unwrap_or_else(|| panic!("old cleanup"));
    let transfer = bytes
        .windows(4)
        .position(|window| window == b"a=t,")
        .unwrap_or_else(|| panic!("new transfer"));
    assert!(delete < transfer);
    let cells =
        bytes.windows(5).position(|window| window == b"cells").unwrap_or_else(|| panic!("cells"));
    assert!(transfer < cells);
}

#[test]
fn older_same_route_generation_cannot_repopulate_graphics_state() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let (bridge, first) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("write");
    let mut stale = plan;
    stale.geometry.session_generation = 6;
    let (mut candidate, fallback) =
        bridge.prepare(b"cells", &stale, Some(&text), Some(&graphics)).expect("stale fallback");
    assert_eq!(fallback.as_bytes(), b"cells");
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn oversized_scene_is_rejected_before_bridge_state_admission() {
    let (text, graphics) = proof();
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let template = plan.placements[0];
    for id in 2..=u64::try_from(crate::MAX_TERMINAL_PLACEMENTS).unwrap_or(u64::MAX) + 1 {
        plan.placements.push(KittyFramePlacement { id, source_order: id, ..template });
    }
    let bridge = KittyFrameBridge::new();
    let error =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect_err("placement bound");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
    assert_eq!(bridge.resource_count(), 0);
}

#[test]
fn route_change_abandons_old_ids_without_sending_them_to_the_new_route() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let mut changed = plan;
    changed.geometry.route_generation = String::from("replacement");
    let (candidate, abandoned) =
        bridge.prepare(b"cells", &changed, None, None).expect("route replacement");
    assert!(!abandoned.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(candidate.residency_count(), 0);
}

/// A frame is judged by the bytes it has, not by how many placements the page holds.
#[test]
fn a_page_of_thousands_of_placements_stays_within_the_output_budget() {
    const BUDGET: usize = 4 * 1024 * 1024;
    let (text, graphics) = proof();
    let mut plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let template = plan.placements[0];
    for id in 2..=5_000 {
        plan.placements.push(KittyFramePlacement { id, source_order: id, ..template });
    }
    let (bridge, first) = KittyFrameBridge::new()
        .prepare_with_budget(b"cells", &plan, Some(&text), Some(&graphics), BUDGET)
        .expect("first frame");
    assert!(first.len() < BUDGET);
    let (_, next) = bridge
        .prepare_with_budget(b"other", &plan, Some(&text), Some(&graphics), BUDGET)
        .expect("a frame in which no picture changes");
    assert!(next.len() < 1_024, "{} bytes", next.len());
}

#[test]
fn output_budget_rejects_before_candidate_admission() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let bridge = KittyFrameBridge::new();
    let error = bridge
        .prepare_with_budget(b"cells", &plan, Some(&text), Some(&graphics), 32)
        .expect_err("output budget");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
    assert_eq!(bridge.residency_count(), 0);
}

#[test]
fn same_generation_resource_metadata_and_bytes_cannot_change_in_place() {
    let (text, graphics) = proof();
    let original = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, _) =
        bridge.prepare(b"", &original, Some(&text), Some(&graphics)).expect("initial frame");
    bridge = next;
    let mut changed = original;
    changed.resources[0].width = 2;
    changed.resources[0].height = 2;
    changed.resources[0].rgba = vec![1; 16].into();
    let error = bridge
        .prepare(b"", &changed, Some(&text), Some(&graphics))
        .expect_err("same-generation mutation");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::StaleGeneration);
}

#[test]
fn newer_resource_generation_frees_the_old_terminal_image_before_replacement() {
    let (text, graphics) = proof();
    let original = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"", &original, Some(&text), Some(&graphics)).expect("initial frame");
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let mut replacement = original;
    replacement.resources[0].generation = 2;
    replacement.placements[0].resource_generation = 2;
    replacement.resources[0].rgba = vec![1; 4].into();
    let (_, envelope) =
        bridge.prepare(b"", &replacement, Some(&text), Some(&graphics)).expect("replacement frame");
    assert!(envelope.as_bytes().windows(3).any(|window| window == b"d=I"));
    assert!(envelope.as_bytes().windows(4).any(|window| window == b"a=t,"));
}

fn screen_plan(width: u32, height: u32) -> KittyFramePlan {
    let destination = ClipRect::new(0, 0, width, height);
    let mut plan = bridge_plan(destination, Some(destination));
    plan.geometry.window_width = width;
    plan.geometry.window_height = height;
    plan.geometry.columns = u16::try_from(width / 8).expect("columns");
    plan.geometry.rows = u16::try_from(height / 16).expect("rows");
    plan.resources[0].width = width;
    plan.resources[0].height = height;
    plan.resources[0].rgba = vec![255; width as usize * height as usize * 4].into();
    plan
}

#[test]
fn a_screen_sized_surface_is_split_into_bands_the_terminal_accepts() {
    let (_, graphics) = proof();
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(1200, 880));
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = text.reconcile_with_size(crate::TerminalSize::new(150, 55));
    // 1200x880 RGBA is 4_224_000 bytes, over the 4 MiB single-image bound.
    let mut plan = screen_plan(1200, 880);
    // Every pixel row differs, so no band repeats another.
    let row_bytes = 1200 * 4;
    plan.resources[0].rgba = (0..row_bytes * 880)
        .map(|at| u8::try_from(at / row_bytes % 251).unwrap_or(0))
        .collect::<Vec<_>>()
        .into();
    let unsplit = plan.clone();
    plan.split_oversized_resources(&mut KittyPictureFacts::default());

    assert!(plan.resources.len() > 1);
    let mut rows = 0;
    for (resource, placement) in plan.resources.iter().zip(&plan.placements) {
        assert!(resource.rgba.len() <= crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES / 4);
        assert_eq!(placement.resource_id, resource.id);
        assert_eq!(placement.destination, ClipRect::new(0, rows, 1200, resource.height));
        assert_eq!(placement.visible_destination, Some(placement.destination));
        assert_eq!(placement.engine_source_order(), unsplit.placements[0].source_order);
        assert_eq!(resource.height % 16, 0, "bands break on cell rows");
        rows += i32::try_from(resource.height).expect("height");
    }
    assert_eq!(rows, 880);
    assert_eq!(plan.resources.iter().map(|r| r.rgba.len()).sum::<usize>(), 4_224_000);
    assert_eq!(
        plan.resources.iter().map(|r| r.id).collect::<BTreeSet<_>>().len(),
        plan.resources.len()
    );
    assert_eq!(
        plan.placements.iter().map(|p| p.id).collect::<BTreeSet<_>>().len(),
        plan.placements.len()
    );

    // The whole image cannot upload in one frame, but the bands that fit do.
    let bridge = KittyFrameBridge::new();
    assert_eq!(bridge.deferred_source_orders(&plan), BTreeSet::from([0]));
    assert_eq!(bridge.deferred_placement_count(&plan), 1, "one band does not fit");
    let (_, frame) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("banded frame");
    assert!(frame.has_graphics());

    // The same image unsplit is a limit the commit degrades on, not a malformed plan.
    let error = KittyFrameBridge::new()
        .prepare(b"cells", &unsplit, Some(&text), Some(&graphics))
        .expect_err("single image over the payload bound");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
}

/// The engine paints a deferred surface whole with cells, so a band of it the budget did admit
/// must not be placed: its image would draw the same text a second time over those cells.
#[test]
fn a_surface_with_a_deferred_band_places_no_band_until_every_band_is_resident() {
    let (_, graphics) = proof();
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(1200, 880));
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = text.reconcile_with_size(crate::TerminalSize::new(150, 55));
    let mut plan = screen_plan(1200, 880);
    let row_bytes = 1200 * 4;
    plan.resources[0].rgba = (0..row_bytes * 880)
        .map(|at| u8::try_from(at / row_bytes % 251).unwrap_or(0))
        .collect::<Vec<_>>()
        .into();
    plan.split_oversized_resources(&mut KittyPictureFacts::default());

    let bridge = KittyFrameBridge::new();
    assert_eq!(bridge.deferred_source_orders(&plan), BTreeSet::from([0]));
    // Pixels sent through temporary files cost the link nothing, so both halves fit one frame.
    let files = KittyFramePlan { file_uploads: true, ..plan.clone() };
    assert!(bridge.deferred_source_orders(&files).is_empty());
    let (bridge, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("first frame");
    assert!(first.as_bytes().windows(4).any(|window| window == b"a=t,"), "bands still upload");
    assert!(
        !first.as_bytes().windows(4).any(|window| window == b"a=p,"),
        "no band shows while the surface is drawn by cells"
    );

    // The bands that landed cost no upload now, so the rest fit and the whole surface shows.
    assert!(bridge.deferred_source_orders(&plan).is_empty());
    let (_, second) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("second frame");
    let placed = second.as_bytes().windows(4).filter(|window| *window == b"a=p,").count();
    assert_eq!(placed, plan.placements.len(), "every band shows once the surface is resident");
}

/// A flat scrim over the screen is one band of pixels shown once per band row, not a screen of
/// resident bytes: the residency budget it takes decides how many other images stay pixels.
#[test]
fn a_uniform_screen_surface_is_resident_as_one_band_placed_down_the_screen() {
    let mut plan = screen_plan(1200, 880);
    let unsplit = plan.clone();
    plan.split_oversized_resources(&mut KittyPictureFacts::default());

    let bands = plan.placements.len();
    assert!(bands > 2, "the surface still covers every row: {bands} bands");
    let resident = plan.resources.iter().map(|resource| resource.rgba.len()).sum::<usize>();
    assert!(
        resident <= crate::MAX_GRAPHICS_RESOURCE_PAYLOAD_BYTES / 2,
        "a uniform surface keeps one full band and a remainder, not {resident} bytes"
    );
    let mut rows = 0;
    for placement in &plan.placements {
        assert_eq!(
            placement.destination,
            ClipRect::new(0, rows, 1200, placement.destination.height)
        );
        assert_eq!(placement.visible_destination, Some(placement.destination));
        assert_eq!(placement.engine_source_order(), unsplit.placements[0].source_order);
        let resource = plan
            .resources
            .iter()
            .find(|resource| resource.id == placement.resource_id)
            .expect("every band shows a resident resource");
        assert_eq!(resource.height, placement.destination.height, "a band shows its own rows");
        rows += i32::try_from(placement.destination.height).expect("height");
    }
    assert_eq!(rows, 880);
    assert_eq!(
        plan.placements.iter().map(|p| p.id).collect::<BTreeSet<_>>().len(),
        bands,
        "each band is its own placement"
    );
}

/// A window wider than the terminal's per-image bound still shows its full-width surface: the
/// surface is tiled across columns instead of failing the frame and the client with it.
#[test]
fn a_surface_wider_than_the_image_bound_is_tiled_across_columns_the_terminal_accepts() {
    let (_, graphics) = proof();
    let width = crate::MAX_GRAPHICS_RESOURCE_DIMENSION + 8;
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(width, 32));
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = text.reconcile_with_size(crate::TerminalSize::new(
        u16::try_from(width / 8).expect("columns"),
        2,
    ));
    let mut plan = screen_plan(width, 32);
    let row_bytes = width as usize * 4;
    // Every column differs, so no tile repeats another.
    plan.resources[0].rgba = (0..row_bytes * 32)
        .map(|at| u8::try_from(at % row_bytes / 4 % 251).unwrap_or(0))
        .collect::<Vec<_>>()
        .into();
    let unsplit = plan.clone();

    let error = KittyFrameBridge::new()
        .prepare(b"cells", &unsplit, Some(&text), Some(&graphics))
        .expect_err("one image wider than the bound");
    assert_ne!(error.kind(), KittyFramePlanErrorKind::StaleGeneration);

    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    assert_eq!(plan.resources.len(), 2);
    let mut columns = 0;
    for (resource, placement) in plan.resources.iter().zip(&plan.placements) {
        assert!(resource.width <= crate::MAX_GRAPHICS_RESOURCE_DIMENSION);
        assert_eq!(resource.width % 8, 0, "tiles break on cell columns");
        assert_eq!(placement.resource_id, resource.id);
        assert_eq!(placement.destination, ClipRect::new(columns, 0, resource.width, 32));
        assert_eq!(placement.visible_destination, Some(placement.destination));
        assert_eq!(placement.engine_source_order(), unsplit.placements[0].source_order);
        columns += i32::try_from(resource.width).expect("width");
    }
    assert_eq!(columns, i32::try_from(width).expect("width"));
    assert_eq!(plan.resources.iter().map(|r| r.rgba.len()).sum::<usize>(), row_bytes * 32);
    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("tiled frame");
    assert!(frame.has_graphics());
}

#[test]
fn a_surface_taller_than_the_image_bound_is_tiled_down_the_rows() {
    let height = crate::MAX_GRAPHICS_RESOURCE_DIMENSION + 16;
    let mut plan = screen_plan(8, height);
    plan.resources[0].rgba = (0..8 * 4 * height as usize)
        .map(|at| u8::try_from(at / 32 % 251).unwrap_or(0))
        .collect::<Vec<_>>()
        .into();
    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    assert_eq!(plan.resources.len(), 2);
    assert!(plan.resources.iter().all(|r| r.height <= crate::MAX_GRAPHICS_RESOURCE_DIMENSION));
    let heights = plan.placements.iter().map(|p| p.destination.height).sum::<u32>();
    assert_eq!(heights, height);
}

/// A card, a translucent full-window scrim over it and a dialog on top, in paint order.
fn dialog_plan(flat_scrim: bool) -> KittyFramePlan {
    let mut plan = screen_plan(1200, 800);
    let scrim = &mut plan.resources[0];
    scrim.rgba = [0, 0, 0, 128].repeat(1200 * 800).into();
    if !flat_scrim {
        redraw(&mut scrim.rgba, |rgba| {
            for (row, pixels) in rgba.chunks_mut(1200 * 4).enumerate() {
                pixels[3] = u8::try_from(row % 251).unwrap_or(0);
            }
        });
    }
    plan.placements[0].source_order = 1;
    for (order, id, destination) in
        [(0, 100, ClipRect::new(16, 16, 400, 208)), (2, 101, ClipRect::new(304, 256, 600, 304))]
    {
        let mut resource = plan.resources[0].clone();
        resource.id = id;
        resource.width = destination.width;
        resource.height = destination.height;
        resource.rgba = (0..destination.width * destination.height * 4)
            .map(|at| u8::try_from(at % (destination.width * 4) % 241).unwrap_or(0))
            .collect::<Vec<_>>()
            .into();
        plan.resources.push(resource);
        let mut placement = plan.placements[0];
        placement.id = id;
        placement.resource_id = id;
        placement.destination = destination;
        placement.visible_destination = Some(destination);
        placement.source_order = order;
        plan.placements.push(placement);
    }
    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    plan
}

/// Scrim and dialog together are past one frame's upload budget unless the flat scrim is cut to
/// the band it repeats and goes first.
#[test]
fn a_flat_scrim_and_its_dialog_upload_in_the_frame_that_opens_them() {
    let plan = dialog_plan(true);
    assert_eq!(KittyFrameBridge::new().deferred_source_orders(&plan), BTreeSet::new());
}

/// Cells lie under every image, so a surface left to cells would not dim, or would vanish
/// behind, an image it covers.
#[test]
fn an_image_under_a_surface_left_to_cells_is_left_to_cells_too() {
    let plan = dialog_plan(false);
    assert_eq!(KittyFrameBridge::new().deferred_source_orders(&plan), BTreeSet::from([0, 1]));

    let (_, graphics) = proof();
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(1200, 800));
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = text.reconcile_with_size(crate::TerminalSize::new(150, 50));
    let mut card = plan.clone();
    card.resources.retain(|resource| resource.id == 100);
    card.placements.retain(|placement| placement.resource_id == 100);
    let (mut bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &card, Some(&text), Some(&graphics))
        .expect("card alone");
    bridge.hold_uploads(true);
    assert_eq!(bridge.deferred_source_orders(&plan), BTreeSet::from([0, 1, 2]));
    let (_, frame) =
        bridge.prepare(b"dimmed", &plan, Some(&text), Some(&graphics)).expect("held frame");
    assert!(!frame.as_bytes().windows(4).any(|window| window == b"a=p,"));
    assert!(frame.as_bytes().windows(4).any(|window| window == b"a=d,"), "the card leaves");
}
