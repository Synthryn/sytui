use std::sync::atomic::AtomicBool;

use super::super::NativeTerminal;
use super::support::*;

fn terminal() -> NativeTerminal {
    let mut terminal =
        NativeTerminal::new_injected(10, 5, 4 * 1024 * 1024).expect("injected terminal");
    terminal
        .install_trusted_graphics_for_test(7, "kitty", 10, 5, 8, 16, 80, 80)
        .expect("trusted test evidence");
    terminal
}

fn write(terminal: &mut NativeTerminal, graphics: &sytui_engine::GraphicsFramePlan) -> Vec<u8> {
    terminal
        .write_committed_graphics_frame(b"cells", Some(graphics), 8, &AtomicBool::new(false))
        .expect("graphics frame");
    terminal.take_output(usize::MAX).expect("output")
}

fn moved() -> sytui_engine::GraphicsFramePlan {
    committed_graphics_fixture_at(
        0,
        sytui_engine::PaintRect::new(8, 0, 8, 16),
        Some(sytui_engine::PaintRect::new(8, 0, 8, 16)),
    )
}

#[test]
fn a_write_after_preparing_its_uploads_is_the_same_bytes() {
    let graphics = committed_graphics_fixture(0);
    let expected = write(&mut terminal(), &graphics);
    assert!(expected.windows(4).any(|window| window == b"a=t,"), "the frame uploads an image");

    let mut terminal = terminal();
    terminal.prepare_graphics_uploads(&graphics, &mut || false);
    assert!(terminal.prepared_uploads.is_some(), "the upload is prepared ahead of the write");
    assert!(
        terminal.take_output(usize::MAX).expect("output").is_empty(),
        "preparing writes nothing"
    );
    assert_eq!(write(&mut terminal, &graphics), expected);
    assert!(terminal.prepared_uploads.is_none(), "the write consumes what was prepared");
}

#[test]
fn a_discarded_frame_leaves_no_output_and_no_graphics_state() {
    let graphics = committed_graphics_fixture(0);
    let mut terminal = terminal();
    terminal.prepare_graphics_uploads(&graphics, &mut || false);
    terminal.discard_prepared_uploads();

    assert_eq!(terminal.take_output(usize::MAX).expect("output"), [] as [u8; 0]);
    assert!(!terminal.has_graphics_state(), "no image became resident");
    assert_eq!(terminal.graphics_uploads_in_flight, 0, "no upload slot is held");
    assert_eq!(terminal.deferred_upload_count(&graphics), 0);
    let lowered = terminal.lower_committed_graphics(&graphics).expect("plan");
    assert_eq!(
        std::sync::Arc::strong_count(&lowered),
        2,
        "only the commit's own lowering still holds the pixels"
    );
    drop(lowered);
    assert_eq!(
        write(&mut terminal, &graphics),
        write(&mut self::terminal(), &graphics),
        "the next frame is written as if nothing had been prepared"
    );
}

/// Prepare `graphics` and stop at the second look, which falls inside the image's digest.
fn stopped_inside_the_image(graphics: &sytui_engine::GraphicsFramePlan) -> NativeTerminal {
    let mut terminal = terminal();
    let mut asked = 0;
    terminal.prepare_graphics_uploads(graphics, &mut || {
        asked += 1;
        asked == 2
    });
    assert_eq!(asked, 2, "the preparation ends at the stop");
    terminal
}

#[test]
fn a_preparation_stopped_for_a_discard_leaves_no_output_and_no_graphics_state() {
    let graphics = committed_graphics_fixture(0);
    let mut terminal = stopped_inside_the_image(&graphics);
    terminal.discard_prepared_uploads();

    assert_eq!(terminal.take_output(usize::MAX).expect("output"), [] as [u8; 0]);
    assert!(!terminal.has_graphics_state(), "no image became resident");
    assert_eq!(terminal.graphics_uploads_in_flight, 0, "no upload slot is held");
    assert_eq!(terminal.deferred_upload_count(&graphics), 0);
    assert_eq!(
        write(&mut terminal, &graphics),
        write(&mut self::terminal(), &graphics),
        "the next frame is written as if nothing had been prepared"
    );
}

#[test]
fn a_write_after_a_stopped_preparation_is_the_same_bytes() {
    let graphics = committed_graphics_fixture(0);
    let expected = write(&mut terminal(), &graphics);
    let mut terminal = stopped_inside_the_image(&graphics);
    assert_eq!(write(&mut terminal, &graphics), expected);
}

#[test]
fn uploads_prepared_for_another_frame_are_not_written() {
    let moved = moved();
    let expected = write(&mut terminal(), &moved);

    let mut terminal = terminal();
    terminal.prepare_graphics_uploads(&committed_graphics_fixture(0), &mut || false);
    assert_eq!(write(&mut terminal, &moved), expected, "the write is of the frame it was given");
}

#[test]
fn uploads_prepared_under_other_evidence_are_encoded_again() {
    let graphics = committed_graphics_fixture(0);
    let mut uncompressed = terminal();
    without_zlib_proof(&mut uncompressed, 7);
    let expected = write(&mut uncompressed, &graphics);
    assert_ne!(expected, write(&mut terminal(), &graphics), "the evidence decides the encoding");

    let mut terminal = terminal();
    terminal.prepare_graphics_uploads(&graphics, &mut || false);
    without_zlib_proof(&mut terminal, 7);
    let output = write(&mut terminal, &graphics);
    assert!(!output.windows(3).any(|window| window == b"o=z"), "zlib is no longer proven");
    assert_eq!(output, expected);
}

/// The cells of a frame are composed before it is written: they stand in for the pictures that
/// have to wait, and one that goes out all the same would show them through itself.
#[test]
fn the_first_frame_waits_for_no_picture_that_goes_by_file() {
    let side = 480_u32;
    let mut state = 1_u32;
    let noise = std::iter::repeat_with(|| {
        state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        state.to_be_bytes()[0]
    });
    let bytes = usize::try_from(side * side * 4).expect("bytes");
    let pixels = noise.take(bytes).collect::<Vec<_>>();
    let mut graphics = empty_graphics_fixture(5);
    for (id, x) in [(1, 0), (2, 40)] {
        let image = sytui_engine::PaintResourceRef::image(id, 1).expect("resource");
        let picture = sytui_engine::GraphicsFrameResource::new(image, side, side, pixels.clone());
        graphics.push_resource(picture.expect("image")).expect("resource admission");
        let half = sytui_engine::PaintRect::new(x, 0, 40, 80);
        let placement = sytui_engine::GraphicsFramePlacement::new(id, image, half)
            .with_source_order(usize::try_from(id).expect("order"))
            .with_visible_destination(Some(half));
        graphics.push_placement(placement).expect("placement admission");
    }
    assert!(terminal().deferred_upload_count(&graphics) > 0, "in band it takes several frames");

    let mut local = terminal();
    let evidence = local.trusted_graphics.as_mut().expect("evidence");
    let proven = sytui_terminal::CapabilityEvidenceRecord::new(
        sytui_terminal::CapabilityEvidence::Supported,
        sytui_terminal::CapabilityEvidenceSource::ProbeReply,
        sytui_terminal::CapabilityConfidence::Confirmed,
        7,
        1,
    );
    evidence.graphics.transfer = evidence.graphics.transfer.with_temp_file(proven);
    assert_eq!(local.deferred_upload_count(&graphics), 0);
}
