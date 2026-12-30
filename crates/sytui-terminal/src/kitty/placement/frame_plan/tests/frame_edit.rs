use super::super::bridge::PAYLOADS_BUILT;
use super::*;
use std::collections::BTreeMap;
use std::sync::Arc;

const WIDTH: u32 = 64;
const HEIGHT: u32 = 32;

fn commands(bytes: &[u8], needle: &[u8]) -> usize {
    bytes.windows(needle.len()).filter(|window| *window == needle).count()
}

/// A surface with a flat background and a bright block of `word` columns starting at `x`, the
/// way one word of a line of text differs between two strings.
fn surface(id: u64, x: u32, word: u32) -> KittyFramePlan {
    let mut plan = bridge_plan(ClipRect::new(0, 0, 64, 32), Some(ClipRect::new(0, 0, 64, 32)));
    let mut rgba = [20, 30, 60, 255].repeat((WIDTH * HEIGHT) as usize);
    for row in 4..8 {
        for column in x..x + word {
            let at = ((row * WIDTH + column) * 4) as usize;
            rgba[at..at + 4].copy_from_slice(&[250, 250, 250, 255]);
        }
    }
    plan.resources[0] =
        KittyFrameResource { id, generation: id, width: WIDTH, height: HEIGHT, rgba: rgba.into() };
    plan.placements[0].resource_id = id;
    plan.placements[0].resource_generation = id;
    plan
}

fn editing_proof() -> (crate::TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    let (text, mut graphics) = proof();
    graphics.frame_edit = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        1,
    );
    (text, graphics)
}

fn image_id(bridge: &KittyFrameBridge) -> u32 {
    bridge.images.residencies().next().expect("one resident image").image_id().get()
}

#[test]
fn changing_one_word_edits_only_its_rectangle_of_the_resident_image() {
    let (text, graphics) = editing_proof();
    let (bridge, first) = KittyFrameBridge::new()
        .prepare(b"cells", &surface(1, 4, 8), Some(&text), Some(&graphics))
        .expect("first frame");
    assert_eq!(commands(first.as_bytes(), b"a=t,"), 1);
    let resident = image_id(&bridge);

    let (bridge, second) = bridge
        .prepare(b"cells", &surface(2, 4, 12), Some(&text), Some(&graphics))
        .expect("edited frame");
    let bytes = second.as_bytes();
    assert_eq!(commands(bytes, b"a=t,"), 0, "the changed surface is not uploaded again");
    assert_eq!(commands(bytes, b"a=f,"), 1, "one rectangle changed");
    for key in [format!("i={resident}"), "x=12".to_owned(), "y=4".to_owned(), "s=4".to_owned()] {
        assert!(commands(bytes, format!(",{key},").as_bytes()) > 0, "{key} in the edit");
    }
    assert!(commands(bytes, b",v=4,") > 0);
    assert!(commands(bytes, b",q=2") > 0, "the terminal does not answer an edit");
    assert!(bytes.len() < usize::try_from(WIDTH * HEIGHT).expect("size") / 2);
    assert_eq!(image_id(&bridge), resident, "the new surface lives in the same terminal image");
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(bridge.resource_count(), 1);
    assert_eq!(commands(bytes, b"a=p,"), 0, "the placement shows the new pixels where it is");
    assert_eq!(commands(bytes, b"a=d,"), 0, "nothing is deleted");
    assert_eq!(commands(bytes, b"d=I"), 0, "the image is not freed");
}

#[test]
fn a_surface_that_is_edited_again_keeps_editing_the_same_image() {
    let (text, graphics) = editing_proof();
    let (mut bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &surface(1, 4, 4), Some(&text), Some(&graphics))
        .expect("first frame");
    let resident = image_id(&bridge);
    for (id, word) in [(2_u64, 6_u32), (3, 8), (4, 10)] {
        let (next, envelope) = bridge
            .prepare(b"cells", &surface(id, 4, word), Some(&text), Some(&graphics))
            .expect("frame");
        assert_eq!(commands(envelope.as_bytes(), b"a=t,"), 0);
        assert_eq!(commands(envelope.as_bytes(), b"a=f,"), 1);
        bridge = next;
    }
    assert_eq!(bridge.residency_count(), 1);
    assert_eq!(image_id(&bridge), resident);
}

#[test]
fn without_edit_proof_a_changed_surface_uploads_whole() {
    let (text, graphics) = proof();
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &surface(1, 4, 8), Some(&text), Some(&graphics))
        .expect("first frame");
    let (_, second) = bridge
        .prepare(b"cells", &surface(2, 4, 12), Some(&text), Some(&graphics))
        .expect("second frame");
    assert_eq!(commands(second.as_bytes(), b"a=t,"), 1);
    assert_eq!(commands(second.as_bytes(), b"a=f,"), 0);
}

#[test]
fn a_surface_that_changed_everywhere_is_edited_as_one_whole_rectangle() {
    let (text, graphics) = editing_proof();
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &surface(1, 4, 8), Some(&text), Some(&graphics))
        .expect("first frame");
    let mut replacement = surface(2, 4, 8);
    replacement.resources[0].rgba = [90, 10, 10, 255].repeat((WIDTH * HEIGHT) as usize).into();
    let (_, second) =
        bridge.prepare(b"cells", &replacement, Some(&text), Some(&graphics)).expect("second frame");
    assert_eq!(commands(second.as_bytes(), b"a=t,"), 0);
    assert_eq!(commands(second.as_bytes(), b",X=1,"), 1, "one edit, in however many chunks");
    assert!(commands(second.as_bytes(), b",s=64,v=32,") > 0, "the rectangle is the surface");
}

#[test]
fn a_new_surface_with_the_same_pixels_takes_over_the_image_and_sends_nothing() {
    let (text, graphics) = editing_proof();
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &surface(1, 4, 8), Some(&text), Some(&graphics))
        .expect("first frame");
    let resident = image_id(&bridge);
    // Text a clip hides changes the surface's content address and not its pixels.
    let (bridge, second) = bridge
        .prepare(b"cells", &surface(2, 4, 8), Some(&text), Some(&graphics))
        .expect("second frame");
    assert_eq!(commands(second.as_bytes(), b"a=t,"), 0);
    assert_eq!(commands(second.as_bytes(), b"a=f,"), 0);
    assert_eq!(image_id(&bridge), resident);
    assert_eq!(bridge.residency_count(), 1);
}

#[test]
fn moving_an_unchanged_surface_sends_no_pixels() {
    let (text, graphics) = editing_proof();
    let plan = surface(1, 4, 8);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &plan, Some(&text), Some(&graphics))
        .expect("first frame");
    let mut moved = plan;
    moved.placements[0].destination = ClipRect::new(8, 16, 64, 32);
    moved.placements[0].visible_destination = Some(ClipRect::new(8, 16, 64, 32));
    let (_, second) =
        bridge.prepare(b"cells", &moved, Some(&text), Some(&graphics)).expect("moved frame");
    assert_eq!(commands(second.as_bytes(), b"a=t,"), 0);
    assert_eq!(commands(second.as_bytes(), b"a=f,"), 0);
}

#[test]
fn each_new_surface_edits_the_retiring_one_it_resembles() {
    let (text, graphics) = editing_proof();
    let pair = |first: u64, second: u64, left: u32, right: u32| {
        let mut plan = surface(first, left, 8);
        let mut other = surface(second, right, 8);
        other.placements[0].id = 2;
        other.placements[0].source_order = 1;
        other.placements[0].destination = ClipRect::new(0, 32, 64, 32);
        other.placements[0].visible_destination = Some(ClipRect::new(0, 32, 64, 32));
        plan.resources.append(&mut other.resources);
        plan.placements.append(&mut other.placements);
        plan
    };
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &pair(1, 2, 4, 30), Some(&text), Some(&graphics))
        .expect("first frame");
    let ids = |bridge: &KittyFrameBridge| {
        bridge
            .images
            .residencies()
            .map(|image| (image.resource_id().get(), image.image_id().get()))
            .collect::<BTreeMap<_, _>>()
    };
    let before = ids(&bridge);
    // Each block grows by four columns: the pairing follows what changed least, not the order.
    let mut next = pair(3, 4, 4, 30);
    for resource in &mut next.resources {
        let column = if resource.id == 3 { 12 } else { 38 };
        redraw(&mut resource.rgba, |rgba| {
            for row in 4..8 {
                let at = ((row * WIDTH + column) * 4) as usize;
                rgba[at..at + 16].copy_from_slice(&[250; 16]);
            }
        });
    }
    let (bridge, second) =
        bridge.prepare(b"cells", &next, Some(&text), Some(&graphics)).expect("second frame");
    assert_eq!(commands(second.as_bytes(), b"a=t,"), 0);
    assert_eq!(commands(second.as_bytes(), b"a=f,"), 2);
    let after = ids(&bridge);
    assert_eq!(after.get(&3), before.get(&1));
    assert_eq!(after.get(&4), before.get(&2));
}

// Kitty before 0.38.1 frees every unplaced image on any `d=I`, so an adopted image must not lose
// its placement while another image is freed.
#[test]
fn an_adopted_image_keeps_its_placement_while_another_image_is_freed() {
    let (text, graphics) = editing_proof();
    let mut first = surface(1, 4, 8);
    let mut other = surface(2, 30, 8);
    other.resources[0].height = HEIGHT / 2;
    redraw(&mut other.resources[0].rgba, |rgba| rgba.truncate((WIDTH * HEIGHT * 2) as usize));
    other.placements[0].id = 2;
    other.placements[0].source_order = 1;
    first.resources.append(&mut other.resources);
    first.placements.append(&mut other.placements);
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &first, Some(&text), Some(&graphics))
        .expect("first frame");

    let (bridge, second) = bridge
        .prepare(b"cells", &surface(3, 4, 12), Some(&text), Some(&graphics))
        .expect("second frame");
    let frame = String::from_utf8_lossy(second.as_bytes()).into_owned();
    assert!(frame.contains("a=f,"), "the image is adopted");
    assert!(frame.contains("d=I"), "the other image is freed");
    let deleted = format!("a=d,i={},p=", image_id(&bridge));
    assert!(!frame.contains(&deleted), "{frame:?}");
}

#[test]
fn a_cleared_screen_uploads_every_surface_again() {
    let (text, graphics) = editing_proof();
    let (bridge, _) = KittyFrameBridge::new()
        .prepare(b"cells", &surface(1, 4, 8), Some(&text), Some(&graphics))
        .expect("first frame");
    let (_, second) = bridge
        .prepare(b"\x1b[2Jcells", &surface(2, 4, 12), Some(&text), Some(&graphics))
        .expect("cleared frame");
    assert_eq!(commands(second.as_bytes(), b"a=t,"), 1);
    assert_eq!(commands(second.as_bytes(), b"a=f,"), 0);
}

#[test]
fn a_frame_edit_names_its_image_and_rectangle_and_asks_no_reply() {
    let payload = KittyTransferPayload::rgba(2, 3, [7; 24]).expect("rgba");
    let image = crate::KittyQueryId::new(9).expect("id");
    let frame = KittyTransferFrame::frame_edit(
        &payload,
        TransferLimits::new(4096, crate::MAX_TRANSFER_PAYLOAD_BYTES),
        image,
        (5, 6),
    )
    .expect("frame edit");
    let text = String::from_utf8(frame.into_bytes()).expect("ascii");
    let control = text.strip_prefix("\x1b_G").and_then(|rest| rest.split(';').next());
    let fields = control.expect("control").split(',').collect::<Vec<_>>();
    for field in ["a=f", "f=32", "t=d", "s=2", "v=3", "i=9", "x=5", "y=6", "r=1", "X=1", "q=2"] {
        assert!(fields.contains(&field), "{field} missing from {fields:?}");
    }
    assert!(text.ends_with("\x1b\\"));
}

#[test]
fn a_chunked_frame_edit_names_the_edited_frame_on_every_chunk() {
    let payload = KittyTransferPayload::rgba(32, 32, vec![7; 32 * 32 * 4]).expect("rgba");
    let image = crate::KittyQueryId::new(9).expect("id");
    let frame = KittyTransferFrame::frame_edit(
        &payload,
        TransferLimits::new(1024, crate::MAX_TRANSFER_PAYLOAD_BYTES),
        image,
        (0, 0),
    )
    .expect("frame edit");
    assert!(frame.chunk_count() > 1);
    let chunks = frame.chunks().map(|chunk| String::from_utf8_lossy(chunk).into_owned());
    let chunks = chunks.collect::<Vec<_>>();
    assert!(chunks[0].starts_with("\x1b_Ga=f,") && chunks[0].contains("m=1"));
    let last = chunks.len() - 1;
    for (index, chunk) in chunks.iter().enumerate().skip(1) {
        let more = u8::from(index < last);
        let start = format!("\x1b_Ga=f,i=9,r=1,q=2,m={more};");
        assert!(chunk.starts_with(&start), "chunk {index}: {chunk:.40}");
    }
}

fn payloads_built() -> usize {
    PAYLOADS_BUILT.with(std::cell::Cell::get)
}

fn zlib_editing_proof() -> (crate::TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    let (text, mut graphics) = editing_proof();
    graphics.encoding = crate::GraphicsCapabilityProfile::partial(7);
    (text, graphics)
}

fn prepared_frame(
    bridge: &KittyFrameBridge,
    plan: &Arc<KittyFramePlan>,
    graphics: &KittyProbeCapabilities,
    text: &crate::TerminalTextGeometryCapabilities,
) -> Vec<u8> {
    let uploads = bridge.prepare_uploads(Arc::clone(plan), graphics, &mut || false);
    bridge
        .prepare_with_uploads(
            b"cells",
            &uploads,
            Some(text),
            Some(graphics),
            MAX_KITTY_FRAME_OUTPUT_BYTES,
            MAX_KITTY_ENCODED_BYTES,
        )
        .expect("prepared frame")
        .1
        .into_bytes()
}

#[test]
fn an_image_that_will_be_edited_has_no_whole_payload_prepared_ahead() {
    let (text, graphics) = zlib_editing_proof();
    let first = Arc::new(surface(1, 4, 8));
    let before = payloads_built();
    let bridge = KittyFrameBridge::new();
    let bytes = prepared_frame(&bridge, &first, &graphics, &text);
    assert_eq!(payloads_built(), before + 1, "a first surface has nothing to edit: it is encoded");
    assert_eq!(commands(&bytes, b"a=t,"), 1);
    let (bridge, _) =
        bridge.prepare(b"cells", &first, Some(&text), Some(&graphics)).expect("first frame");

    let edited = Arc::new(surface(2, 4, 12));
    let before = payloads_built();
    let bytes = prepared_frame(&bridge, &edited, &graphics, &text);
    assert_eq!(payloads_built(), before, "an edit sends rectangles: no whole image is encoded");
    assert_eq!(commands(&bytes, b"a=t,"), 0);
    assert_eq!(commands(&bytes, b"a=f,"), 1);
    let (_, unprepared) =
        bridge.prepare(b"cells", &edited, Some(&text), Some(&graphics)).expect("unprepared frame");
    assert_eq!(bytes, unprepared.into_bytes(), "preparing ahead changes no output byte");
}
