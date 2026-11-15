use super::*;

#[test]
fn bridge_reuses_resources_for_movement_and_retires_offscreen_placements() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut bridge = KittyFrameBridge::new();
    let (next, first) =
        bridge.prepare(b"cells", &initial, Some(&text), Some(&graphics)).expect("initial frame");
    assert!(first.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(first.as_bytes().windows(4).any(|window| window == b"a=p,"));
    let placement = b"\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\";
    assert!(first.as_bytes().windows(placement.len()).any(|window| window == placement));
    assert!(first.as_bytes().ends_with(b"cells"));
    let mut session = crate::TerminalSession::open_headless(
        crate::testing::FakeTerminalIo::default(),
        crate::testing::FakeTerminalPlatform::default(),
    )
    .expect("session");
    first.write_to(&mut session, None).expect("initial write");
    bridge = next;

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (next, movement) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(movement.as_bytes().windows(4).any(|window| window == b"a=p,"));
    assert_eq!(
            movement.as_bytes(),
            b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=2,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        );
    movement.write_to(&mut session, None).expect("movement write");
    bridge = next;

    let retired = bridge_plan(ClipRect::new(8, 0, 8, 16), None);
    let (next, cleanup) =
        bridge.prepare(b"", &retired, Some(&text), Some(&graphics)).expect("retirement frame");
    assert!(cleanup.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,p=2,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\");
    cleanup.write_to(&mut session, None).expect("retirement write");
    bridge = next;
    assert_eq!(bridge.placement_count(), 0);
    assert_eq!(bridge.residency_count(), 0);
}

#[test]
fn bridge_uses_the_current_visible_origin_after_nested_negative_scroll() {
    let (text, graphics) = proof();
    let nested = bridge_plan(ClipRect::new(-24, -16, 32, 32), Some(ClipRect::new(0, 0, 8, 16)));
    let (_, frame) = KittyFrameBridge::new()
        .prepare(b"", &nested, Some(&text), Some(&graphics))
        .expect("negative nested placement");
    assert!(
        frame.as_bytes().ends_with(
            b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
        )
    );
    assert!(!frame.as_bytes().windows(5).any(|window| window == b"-24"));
    assert!(!frame.as_bytes().windows(4).any(|window| window == b"-16"));
}

#[test]
fn fully_offscreen_plan_does_not_retain_or_transfer_resources() {
    let (text, graphics) = proof();
    let hidden = bridge_plan(ClipRect::new(8, 0, 8, 16), None);
    let (bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &hidden, Some(&text), Some(&graphics))
        .expect("offscreen frame");
    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
    assert!(!bridge.has_state());
}

#[test]
fn near_visible_resource_is_warmed_without_a_stale_placement() {
    let (text, graphics) = proof();
    let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
    let (mut bridge, frame) = KittyFrameBridge::new()
        .prepare(b"cells", &near, Some(&text), Some(&graphics))
        .expect("near-visible frame");
    assert_eq!(frame.as_bytes(), b"\x1b_Ga=t,f=32,t=d,s=1,v=1,i=1,m=0;/////w==\x1b\\cells");
    assert_eq!(bridge.resource_count(), 1);
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(bridge.placement_count(), 0);

    let visible = bridge_plan(ClipRect::new(72, 0, 8, 16), Some(ClipRect::new(72, 0, 8, 16)));
    let (_, frame) =
        bridge.prepare(b"", &visible, Some(&text), Some(&graphics)).expect("near-visible entry");
    assert_eq!(
        frame.as_bytes(),
        b"\x1b7\x1b[1;10H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
    );
}

#[test]
fn leaving_the_near_visible_set_retires_the_image_before_cells() {
    let (text, graphics) = proof();
    let near = bridge_plan(ClipRect::new(80, 0, 8, 16), None);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &near, Some(&text), Some(&graphics))
        .expect("near-visible frame");
    let far = bridge_plan(ClipRect::new(96, 0, 8, 16), None);
    let (bridge, cleanup) = bridge
        .prepare(b"cells", &far, Some(&text), Some(&graphics))
        .expect("near-visible retirement");
    assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,d=I\x1b\\cells");
    assert!(!bridge.has_state());
}

#[test]
fn recycled_application_placement_keeps_the_other_resident_resource() {
    let (text, graphics) = proof();
    let second_resource =
        KittyFrameResource { id: 2, generation: 1, width: 1, height: 1, rgba: vec![1, 2, 3, 4] };
    let mut initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    initial.resources.push(second_resource.clone());
    initial.placements.extend([
        KittyFramePlacement {
            id: 2,
            resource_id: 2,
            destination: ClipRect::new(80, 0, 8, 16),
            visible_destination: None,
            ..initial.placements[0]
        },
        KittyFramePlacement {
            id: 3,
            resource_id: 1,
            destination: ClipRect::new(80, 80, 8, 16),
            visible_destination: None,
            ..initial.placements[0]
        },
    ]);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &initial, Some(&text), Some(&graphics))
        .expect("initial resident set");
    assert_eq!(initial.resources.len(), 2);
    assert_eq!(
        initial.resident_resource_keys(),
        [(1, 1), (2, 1)].into_iter().collect::<BTreeSet<_>>()
    );
    assert_eq!(bridge.residency_count(), 2);
    assert_eq!(bridge.resource_count(), 2);

    let mut recycled = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    recycled.placements[0].resource_id = 2;
    recycled.resources.push(second_resource);
    recycled.placements.push(KittyFramePlacement {
        id: 3,
        resource_id: 1,
        destination: ClipRect::new(80, 80, 8, 16),
        visible_destination: None,
        ..recycled.placements[0]
    });
    let (mut bridge, frame) =
        bridge.prepare(b"", &recycled, Some(&text), Some(&graphics)).expect("recycled placement");
    assert!(frame.as_bytes().windows(15).any(|window| window == b"a=d,i=1,p=1,d=i"));
    assert!(frame.as_bytes().windows(11).any(|window| window == b"a=p,i=2,p=2"));
    assert_eq!(bridge.resource_count(), 2);
    assert_eq!(bridge.residency_count(), 2);
    assert_eq!(bridge.placement_count(), 1);
}

#[test]
fn stale_resize_plan_preserves_the_published_graphics_candidate() {
    let (text, graphics) = proof();
    let current = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (mut bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &current, Some(&text), Some(&graphics))
        .expect("current frame");
    let mut stale = current;
    stale.geometry.resize_generation = 0;
    let (mut candidate, frame) = bridge
        .prepare(b"cells", &stale, Some(&text), Some(&graphics))
        .expect("stale frame is held");
    assert_eq!(frame.as_bytes(), b"cells");
    assert!(!frame.has_graphics());
    assert_eq!(candidate.placement_count(), bridge.placement_count());
    assert_eq!(candidate.residency_count(), bridge.residency_count());
}

#[test]
fn subcell_scroll_reissues_the_placement_for_a_changed_pixel_offset() {
    let (text, graphics) = proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 7, 16), Some(ClipRect::new(0, 0, 7, 16)));
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"", &initial, Some(&text), Some(&graphics))
        .expect("initial subcell placement");
    let moved = bridge_plan(ClipRect::new(1, 0, 7, 16), Some(ClipRect::new(1, 0, 7, 16)));
    let (_, frame) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("subcell movement");
    assert_eq!(
        frame.as_bytes(),
        b"\x1b7\x1b[1;1H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,X=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
    );
}

#[test]
fn an_unscaled_surface_cut_inside_a_cell_is_placed_at_its_own_size() {
    // A two-row surface holding a one-row box a transform moved 5 px down, cut to that box.
    // With `c=2,r=2` Kitty draws the 16 px crop 27 px tall and Ghostty 32.
    let (text, graphics) = proof();
    let mut plan = bridge_plan(ClipRect::new(16, 0, 16, 32), Some(ClipRect::new(16, 5, 16, 16)));
    plan.resources[0].width = 16;
    plan.resources[0].height = 32;
    plan.resources[0].rgba = vec![255; 16 * 32 * 4];
    let (_, frame) =
        KittyFrameBridge::new().prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let placement = b"\x1b[1;3H\x1b_Ga=p,i=1,p=1,x=0,y=5,w=16,h=16,Y=5,C=1,z=-1\x1b\\\x1b8";
    assert!(
        frame.as_bytes().ends_with(placement),
        "{:?}",
        String::from_utf8_lossy(frame.as_bytes())
    );
}

#[test]
fn unsupported_interactive_evidence_recreates_with_absolute_positioning() {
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
    let (_, movement) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert!(movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(movement.as_bytes().windows(6).any(|window| window == b"\x1b[1;2H"));
    assert!(movement.as_bytes().windows(5).any(|window| window == b"p=2,x"));
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
}

#[test]
fn trusted_interactive_evidence_preserves_same_placement_id() {
    let (text, graphics) = interactive_proof();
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
    let (_, movement) =
        bridge.prepare(b"", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert!(movement.as_bytes().windows(5).any(|window| window == b"p=1,x"));
    assert!(!movement.as_bytes().windows(5).any(|window| window == b"p=2,x"));
}

#[test]
fn unchanged_frame_emits_no_cell_or_graphics_bytes() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, first) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("initial frame");
    assert!(!first.is_empty());

    let (mut candidate, repeat) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("unchanged frame");
    assert!(repeat.is_empty());
    assert!(!repeat.has_graphics());
    assert_eq!(candidate.resource_count(), 1);
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn clearing_repaint_precedes_uploads_and_placements() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let clearing = b"\x1b[2J\x1b[Hcells";
    let position = |bytes: &[u8], needle: &[u8]| {
        bytes.windows(needle.len()).position(|window| window == needle)
    };
    // Kitty frees every image and placement on ED 2, so each full repaint
    // must clear first, then upload, then place.
    let ordered = |bytes: &[u8]| {
        let clear = position(bytes, b"\x1b[2J").expect("clear is written");
        let upload = position(bytes, b"a=t,").expect("image is uploaded after the clear");
        let place = position(bytes, b"a=p,").expect("placement is written");
        assert!(clear < upload && upload < place, "clear {clear}, upload {upload}, place {place}");
    };
    let (mut bridge, first) = KittyFrameBridge::new()
        .prepare(clearing, &plan, Some(&text), Some(&graphics))
        .expect("initial clearing frame");
    ordered(first.as_bytes());

    bridge.invalidate_cell_cache();
    let (mut candidate, repaint) =
        bridge.prepare(clearing, &plan, Some(&text), Some(&graphics)).expect("repaint");
    ordered(repaint.as_bytes());
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn resize_invalidates_cells_without_retiring_graphics_state() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (mut bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("initial frame");
    bridge.invalidate_cell_cache();

    let mut resized = plan;
    resized.geometry.resize_generation = 2;
    let (mut candidate, frame) =
        bridge.prepare(b"cells", &resized, Some(&text), Some(&graphics)).expect("resized frame");
    assert_eq!(frame.as_bytes(), b"cells");
    assert_eq!(candidate.resource_count(), 1);
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn interactive_movement_reuses_resource_and_updates_placement_in_place() {
    let (text, graphics) = interactive_proof();
    let initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial, Some(&text), Some(&graphics))
        .expect("initial frame");

    let moved = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let (mut candidate, movement) =
        bridge.prepare(b"cells", &moved, Some(&text), Some(&graphics)).expect("movement frame");
    assert_eq!(
        movement.as_bytes(),
        b"\x1b7\x1b[1;2H\x1b_Ga=p,i=1,p=1,x=0,y=0,w=1,h=1,c=1,r=1,C=1,z=-1\x1b\\\x1b8"
    );
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=t,"));
    assert!(!movement.as_bytes().windows(4).any(|window| window == b"a=d,"));
    assert_eq!(candidate.resource_count(), 1);
    assert_eq!(candidate.residency_count(), 1);
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn an_image_that_scrolls_under_a_new_placement_id_is_moved_not_deleted_and_placed() {
    let (text, graphics) = interactive_proof();
    // Two placements of one image; paint order numbers them 5 and 6.
    let mut initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    initial.placements[0].id = 5;
    let mut second = initial.placements[0];
    second.id = 6;
    second.source_order = 1;
    second.destination = ClipRect::new(16, 0, 8, 16);
    second.visible_destination = Some(ClipRect::new(16, 0, 8, 16));
    initial.placements.push(second);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial, Some(&text), Some(&graphics))
        .expect("initial frame");

    // Content above them scrolled away, so the same two are numbered 1 and 2 now, one cell
    // further right each.
    let mut scrolled = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    let mut entering = scrolled.placements[0];
    entering.id = 2;
    entering.source_order = 1;
    entering.destination = ClipRect::new(24, 0, 8, 16);
    entering.visible_destination = Some(ClipRect::new(24, 0, 8, 16));
    scrolled.placements.push(entering);
    let (mut candidate, movement) =
        bridge.prepare(b"cells", &scrolled, Some(&text), Some(&graphics)).expect("scrolled frame");
    let bytes = String::from_utf8_lossy(movement.as_bytes()).into_owned();

    assert!(!bytes.contains("a=d,"), "{bytes:?}");
    assert!(!bytes.contains("a=t,"), "{bytes:?}");
    assert_eq!(bytes.matches("a=p,").count(), 2, "{bytes:?}");
    assert!(bytes.contains("\x1b[1;2H\x1b_Ga=p,i=1,p=1,"), "{bytes:?}");
    assert!(bytes.contains("\x1b[1;4H\x1b_Ga=p,i=1,p=2,"), "{bytes:?}");
    assert_eq!(candidate.placement_count(), 2);
}

#[test]
fn a_placement_nobody_takes_over_is_still_deleted() {
    let (text, graphics) = interactive_proof();
    let mut initial = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let mut second = initial.placements[0];
    second.id = 2;
    second.source_order = 1;
    second.destination = ClipRect::new(16, 0, 8, 16);
    second.visible_destination = Some(ClipRect::new(16, 0, 8, 16));
    initial.placements.push(second);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &initial, Some(&text), Some(&graphics))
        .expect("initial frame");

    // Only one copy remains, under an id neither had.
    let mut remaining = bridge_plan(ClipRect::new(8, 0, 8, 16), Some(ClipRect::new(8, 0, 8, 16)));
    remaining.placements[0].id = 9;
    let (mut candidate, update) =
        bridge.prepare(b"cells", &remaining, Some(&text), Some(&graphics)).expect("update");
    let bytes = String::from_utf8_lossy(update.as_bytes()).into_owned();

    assert_eq!(bytes.matches("a=d,").count(), 1, "{bytes:?}");
    assert_eq!(bytes.matches("a=p,").count(), 1, "{bytes:?}");
    assert_eq!(candidate.placement_count(), 1);
}

#[test]
fn cleanup_is_idempotent_after_the_first_successful_retirement() {
    let (text, graphics) = proof();
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("initial frame");
    let generation = ProbeGeneration::new(7, "kitty").expect("generation");
    let (mut clean, cleanup) =
        bridge.prepare_cleanup_for_generation(b"cells", usize::MAX, &generation).expect("cleanup");
    assert_eq!(cleanup.as_bytes(), b"\x1b_Ga=d,i=1,p=1,d=i\x1b\\\x1b_Ga=d,i=1,d=I\x1b\\");
    assert_eq!(clean.resource_count(), 0);
    assert_eq!(clean.residency_count(), 0);
    assert_eq!(clean.placement_count(), 0);

    let (repeat, idle) = clean
        .prepare_cleanup_for_generation(b"cells", usize::MAX, &generation)
        .expect("idempotent cleanup");
    assert!(idle.is_empty());
    assert!(!repeat.has_state());
}

#[test]
fn fresh_visibility_recomputes_subcell_offset_even_when_footprint_is_unchanged() {
    let (text, graphics) = interactive_proof();
    let mut initial = bridge_plan(ClipRect::new(0, 0, 16, 16), Some(ClipRect::new(0, 0, 8, 16)));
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
    let (candidate, envelope) =
        bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("frame");
    let mut io = crate::testing::FakeTerminalIo::default();
    io.fail_after_bytes(2, crate::TerminalIoError::Failed);
    let mut session =
        crate::TerminalSession::open_headless(io, crate::testing::FakeTerminalPlatform::default())
            .expect("session");
    assert!(envelope.write_to(&mut session, None).is_err());
    assert_eq!(bridge.residency_count(), 0);
    let (_, retry) = bridge.prepare(b"", &plan, Some(&text), Some(&graphics)).expect("retry frame");
    assert!(retry.as_bytes().windows(4).any(|window| window == b"a=t,"));
    let _ = candidate;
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
    assert!(bytes.ends_with(b"cells"));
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
    changed.resources[0].rgba = vec![1; 16];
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
    replacement.resources[0].rgba = vec![1; 4];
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
    plan.resources[0].rgba = vec![255; width as usize * height as usize * 4];
    plan
}

#[test]
fn a_screen_sized_surface_is_split_into_bands_the_terminal_accepts() {
    let (_, graphics) = proof();
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(1200, 880));
    let _ = text.reconcile_with_size(crate::TerminalSize::new(150, 55));
    // 1200x880 RGBA is 4_224_000 bytes, over the 4 MiB single-image bound.
    let mut plan = screen_plan(1200, 880);
    let unsplit = plan.clone();
    plan.split_oversized_resources();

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
    let (_, frame) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("banded frame");
    assert!(frame.has_graphics());

    // The same image unsplit is a limit the commit degrades on, not a malformed plan.
    let error = KittyFrameBridge::new()
        .prepare(b"cells", &unsplit, Some(&text), Some(&graphics))
        .expect_err("single image over the payload bound");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
}
