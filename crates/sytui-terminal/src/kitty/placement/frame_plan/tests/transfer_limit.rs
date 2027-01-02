use super::super::model::PICTURES_READ;
use super::*;

const SIDE: u32 = 512;

/// `pixels` opaque pixels of which none repeats its neighbour.
fn noise(pixels: u32) -> Vec<u8> {
    noise_from(1, pixels)
}

/// [`noise`] that differs with `seed`, which is not zero.
pub(super) fn noise_from(mut seed: u32, pixels: u32) -> Vec<u8> {
    (0..pixels)
        .flat_map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            let [red, green, blue, _] = seed.to_le_bytes();
            [red, green, blue, 255]
        })
        .collect()
}

/// One picture of `SIDE` pixels squared in which no pixel repeats its neighbour: 1 MiB that
/// compression does not shrink much.
fn picture_plan() -> KittyFramePlan {
    let destination = ClipRect::new(0, 0, SIDE, SIDE);
    let mut plan = bridge_plan(destination, Some(destination));
    plan.geometry.window_width = SIDE;
    plan.geometry.window_height = SIDE;
    plan.geometry.columns = u16::try_from(SIDE / 8).expect("columns");
    plan.geometry.rows = u16::try_from(SIDE / 16).expect("rows");
    plan.resources[0].rgba = noise(SIDE * SIDE).into();
    (plan.resources[0].width, plan.resources[0].height) = (SIDE, SIDE);
    plan
}

fn uploads(frame: &[u8]) -> usize {
    frame.windows(4).filter(|window| *window == b"a=t,").count()
}

fn picture_geometry() -> TerminalTextGeometryCapabilities {
    let mut text = TerminalTextGeometryCapabilities::new(7);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(SIDE, SIDE));
    #[expect(
        clippy::let_underscore_must_use,
        reason = "the test asserts the resulting state, not the call result"
    )]
    let _ = text.reconcile_with_size(crate::TerminalSize::new(64, 32));
    text
}

/// The picture as frame `frame` draws it: a few pixels in its first part differ in every frame,
/// and with them the identity of the whole surface.
fn animated_picture(frame: u64) -> KittyFramePlan {
    let mut plan = picture_plan();
    let shade = u8::try_from(frame).expect("few frames");
    let id = 100 + frame;
    let resource = &mut plan.resources[0];
    (resource.id, resource.generation) = (id, id);
    redraw(&mut resource.rgba, |rgba| {
        rgba[4000..4016].copy_from_slice(&[shade, 7, 7, 255].repeat(4));
    });
    (plan.placements[0].resource_id, plan.placements[0].resource_generation) = (id, id);
    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    plan
}

/// The bytes of frames that each change the picture, all checked to show it whole in pixels.
fn changing_frames(graphics: &KittyProbeCapabilities) -> Vec<Vec<u8>> {
    let text = picture_geometry();
    let mut bridge = KittyFrameBridge::new();
    // The picture changes while it loads, too, and still becomes whole.
    for frame in 0..2 {
        (bridge, _) = bridge
            .prepare(b"cells", &animated_picture(frame), Some(&text), Some(graphics))
            .expect("loading frame");
    }
    let mut frames = Vec::new();
    for frame in 2..6 {
        let plan = animated_picture(frame);
        assert_eq!(bridge.deferred_placement_count(&plan), 0, "frame {frame}");
        let (next, envelope) =
            bridge.prepare(b"cells", &plan, Some(&text), Some(graphics)).expect("changed frame");
        assert_eq!(next.placement_tokens.len(), 2, "both parts show in frame {frame}");
        bridge = next;
        frames.push(envelope.as_bytes().to_vec());
    }
    frames
}

#[test]
fn a_few_changed_pixels_of_a_split_picture_send_only_those() {
    let (_, mut graphics) = proof();
    graphics.frame_edit = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    );
    for frame in changing_frames(&graphics) {
        assert_eq!(uploads(&frame), 0);
        assert!(frame.len() < 4096, "{} bytes", frame.len());
    }
}

#[test]
fn a_changed_split_picture_is_replaced_in_one_frame_where_it_cannot_be_edited() {
    let (_, graphics) = proof();
    for frame in changing_frames(&graphics) {
        assert_eq!(uploads(&frame), 2);
    }
}

#[test]
fn a_wide_detailed_picture_with_tall_cells_is_cut_into_single_cell_rows() {
    let (width, height) = (3840, 400);
    let destination = ClipRect::new(0, 0, width, height);
    let mut plan = bridge_plan(destination, Some(destination));
    (plan.geometry.cell_width, plan.geometry.cell_height) = (20, 40);
    (plan.geometry.window_width, plan.geometry.window_height) = (width, height);
    (plan.geometry.columns, plan.geometry.rows) = (192, 10);
    plan.resources[0].rgba = noise(width * height).into();
    (plan.resources[0].width, plan.resources[0].height) = (width, height);
    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    assert_eq!(plan.resources.len(), 10);
    assert!(plan.resources.iter().all(|part| (part.width, part.height) == (3840, 40)));
}

#[test]
fn a_picture_goes_out_over_several_frames_and_shows_once_whole() {
    let (_, graphics) = proof();
    let text = picture_geometry();
    let mut plan = picture_plan();
    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    assert_eq!(plan.resources.len(), 2);

    let bridge = KittyFrameBridge::new();
    let (bridge, first) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("first frame");
    assert_eq!(uploads(first.as_bytes()), 1);
    assert!(first.as_bytes().len() < 800 * 1024, "{} bytes", first.as_bytes().len());
    assert_eq!(bridge.deferred_placement_count(&plan), 0, "the next frame has room for the rest");
    let (_, second) =
        bridge.prepare(b"cells", &plan, Some(&text), Some(&graphics)).expect("second frame");
    assert_eq!(uploads(second.as_bytes()), 1);
    let placed = second.as_bytes().windows(4).filter(|window| *window == b"a=p,").count();
    assert_eq!(placed, 2, "both parts show together");
}

#[test]
fn pixels_sent_through_a_file_are_not_held_back() {
    let mut plan = picture_plan();
    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    let bridge = KittyFrameBridge::new();
    assert_eq!(bridge.deferred_placement_count(&plan), 1);
    plan.file_uploads = true;
    assert_eq!(bridge.deferred_placement_count(&plan), 0);
}

#[test]
fn a_frame_and_the_ledger_hold_the_pixels_they_were_given() {
    let (_, graphics) = proof();
    let mut plan = picture_plan();
    plan.resources.push(KittyFrameResource {
        id: 9,
        generation: 1,
        width: 8,
        height: 16,
        rgba: noise(8 * 16).into(),
    });
    let corner = ClipRect::new(0, 0, 8, 16);
    plan.placements.push(KittyFramePlacement {
        id: 9,
        resource_id: 9,
        source_order: 1,
        destination: corner,
        visible_destination: Some(corner),
        ..plan.placements[0]
    });
    let painted =
        plan.resources.iter().map(|resource| resource.rgba.as_ptr_range()).collect::<Vec<_>>();
    plan.split_oversized_resources(&mut KittyPictureFacts::default());
    assert_eq!(plan.resources.len(), 3, "the picture is cut into two parts");
    let mut bridge = KittyFrameBridge::new();
    // The link limit spreads the parts over several frames, at least one in each.
    for _ in 0..3 {
        (bridge, _) = bridge
            .prepare(b"cells", &plan, Some(&picture_geometry()), Some(&graphics))
            .expect("frame");
    }
    assert_eq!(bridge.resource_keys.len(), 3, "every part is held");
    for resource in &plan.resources {
        let id = resource.id;
        assert!(
            painted.iter().any(|range| range.contains(&resource.rgba.as_ptr())),
            "image {id} was copied on its way to the bridge"
        );
        let key = bridge.resource_keys[&(id, resource.generation)];
        let held = bridge.resources.pixels(key).expect("held pixels");
        assert!(held.is_same_buffer(&resource.rgba), "the ledger copied image {id}");
    }
}

#[test]
fn a_picture_shown_again_is_split_the_same_way_without_reading_it() {
    let read = || PICTURES_READ.with(std::cell::Cell::get);
    let mut facts = KittyPictureFacts::default();
    let mut split = |plan: &KittyFramePlan| {
        let mut plan = plan.clone();
        let before = read();
        plan.split_oversized_resources(&mut facts);
        (plan, read() - before)
    };
    let detailed = picture_plan();
    let (first, looks) = split(&detailed);
    assert_eq!((first.resources.len(), looks), (2, 1));
    let (again, looks) = split(&detailed);
    assert_eq!((again, looks), (first, 0));

    // Other pixels under the same identity are another picture: this one is flat and stays whole.
    let mut flat = picture_plan();
    flat.resources[0].rgba = [9, 9, 9, 255].repeat((SIDE * SIDE) as usize).into();
    let (whole, looks) = split(&flat);
    assert_eq!((whole.resources.len(), looks), (1, 1));
    assert_eq!(split(&detailed).1, 1, "a picture that left is forgotten");
}
