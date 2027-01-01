use sytui_protocol::{BoundedText, HostHandle, MAX_TEXT_BYTES, NodeGeneration, NodeId, SessionId};
use sytui_terminal::{InputEvent, InputReplyKind, TerminalIoError};

use super::super::{NativeTerminal, NativeTerminalBackend};

pub(super) fn queue_write_results(
    terminal: &NativeTerminal,
    results: impl IntoIterator<Item = Result<usize, TerminalIoError>>,
) {
    let NativeTerminalBackend::Injected { io, .. } = &terminal.backend else {
        panic!("the test requires the injected terminal");
    };
    for result in results {
        io.queue_write_result(result);
    }
}

pub(super) fn handle(node: u64) -> HostHandle {
    HostHandle::new(
        SessionId::new(1).expect("session"),
        NodeId::new(node).expect("node"),
        NodeGeneration::new(1).expect("generation"),
    )
}

pub(super) fn text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("text")
}

pub(super) fn kitty_reply(
    session_generation: u64,
    route_generation: &str,
    command: &str,
    payload: &str,
) -> sytui_terminal::TerminalInputEvent {
    sytui_terminal::TerminalInputEvent {
        session_generation,
        route_generation: route_generation.to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Apc,
            command: command.to_owned(),
            payload: payload.to_owned(),
        },
    }
}

/// The `CSI 0 n` that answers the query following a frame's placements.
pub(super) fn sign_of_life(
    session_generation: u64,
    route_generation: &str,
) -> sytui_terminal::TerminalInputEvent {
    sytui_terminal::TerminalInputEvent {
        session_generation,
        route_generation: route_generation.to_owned(),
        event: InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: String::from("n"),
            payload: String::from("0"),
        },
    }
}

pub(super) fn committed_graphics_fixture(source_order: usize) -> sytui_engine::GraphicsFramePlan {
    committed_graphics_fixture_at(
        source_order,
        sytui_engine::PaintRect::new(0, 0, 8, 16),
        Some(sytui_engine::PaintRect::new(0, 0, 8, 16)),
    )
}

pub(super) fn committed_graphics_fixture_at(
    source_order: usize,
    destination: sytui_engine::PaintRect,
    visible_destination: Option<sytui_engine::PaintRect>,
) -> sytui_engine::GraphicsFramePlan {
    committed_graphics_fixture_rows(source_order, 5, destination, visible_destination)
}

pub(super) fn committed_graphics_fixture_rows(
    source_order: usize,
    rows: u32,
    destination: sytui_engine::PaintRect,
    visible_destination: Option<sytui_engine::PaintRect>,
) -> sytui_engine::GraphicsFramePlan {
    sized_graphics_fixture(source_order, rows, (64, 64), destination, visible_destination)
}

/// A frame with one image of `size` pixels shown over `destination`.
pub(super) fn sized_graphics_fixture(
    source_order: usize,
    rows: u32,
    size: (u32, u32),
    destination: sytui_engine::PaintRect,
    visible_destination: Option<sytui_engine::PaintRect>,
) -> sytui_engine::GraphicsFramePlan {
    with_image(empty_graphics_fixture(rows), source_order, size, destination, visible_destination)
}

/// `plan` with one image of `size` pixels shown over `destination`.
pub(super) fn with_image(
    mut plan: sytui_engine::GraphicsFramePlan,
    source_order: usize,
    size: (u32, u32),
    destination: sytui_engine::PaintRect,
    visible_destination: Option<sytui_engine::PaintRect>,
) -> sytui_engine::GraphicsFramePlan {
    let bytes = usize::try_from(size.0 * size.1 * 4).expect("image bytes");
    let resource = sytui_engine::GraphicsFrameResource::new(
        sytui_engine::PaintResourceRef::image(1, 1).expect("resource"),
        size.0,
        size.1,
        vec![255; bytes],
    )
    .expect("frame resource");
    let reference = resource.resource();
    plan.push_resource(resource).expect("resource admission");
    let placement = sytui_engine::GraphicsFramePlacement::new(1, reference, destination)
        .with_source_order(source_order)
        .with_visible_destination(visible_destination);
    plan.push_placement(placement).expect("placement admission");
    plan
}

/// A frame of the same geometry without any image.
pub(super) fn empty_graphics_fixture(rows: u32) -> sytui_engine::GraphicsFramePlan {
    empty_graphics_plan((10, rows), (7, "kitty", 1))
}

/// A frame of `columns` by `rows` cells for the session, route and resize of `generation`.
pub(super) fn empty_graphics_plan(
    (columns, rows): (u32, u32),
    (session, route, resize): (u64, &str, u64),
) -> sytui_engine::GraphicsFramePlan {
    let layout = sytui_engine::LayoutResult {
        viewport: sytui_engine::LayoutViewport { columns, rows },
        placements: sytui_engine::LayoutPlacements::default(),
        active_conditions: Vec::new(),
    };
    let generation =
        sytui_engine::PixelGeometryGeneration::new(session, route, resize).expect("generation");
    let cell = sytui_engine::PixelDimensions::try_new(8, 16).expect("cell");
    let window = sytui_engine::PixelDimensions::try_new(8 * columns, 16 * rows).expect("window");
    let witness = sytui_engine::PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        sytui_engine::PixelGeometryEvidence::observed(cell, generation.clone()),
        sytui_engine::PixelGeometryEvidence::observed(window, generation),
    )
    .expect("witness");
    let geometry =
        sytui_engine::PixelGeometry::from_observed(&layout, Some(&witness), witness.generation())
            .expect("geometry")
            .expect("geometry witness");
    sytui_engine::GraphicsFramePlan::for_geometry(&geometry)
}

pub(super) fn interrupted_frames() -> [(&'static [u8], usize, &'static [u8]); 4] {
    [
        (b"\x1b[31mred", 4, b"\x18\x1b[0m"),
        (b"\x1b_Gpayload", 4, b"\x1b\\"),
        (b"\x1bPpayload", 4, b"\x1b\\"),
        (b"\x1b[?2026hpayload", 8, b"\x1b[?2026l"),
    ]
}

pub(super) fn reference_graphics_plan(session_generation: u64) -> sytui_engine::GraphicsFramePlan {
    reference_graphics_plan_with_z(session_generation, [1, 2])
}

pub(super) fn reference_graphics_plan_with_z(
    session_generation: u64,
    z_indices: [i32; 2],
) -> sytui_engine::GraphicsFramePlan {
    let layout = sytui_engine::LayoutResult {
        viewport: sytui_engine::LayoutViewport { columns: 10, rows: 5 },
        placements: sytui_engine::LayoutPlacements::default(),
        active_conditions: Vec::new(),
    };
    let generation = sytui_engine::PixelGeometryGeneration::new(session_generation, "kitty", 1)
        .expect("generation");
    let cell = sytui_engine::PixelDimensions::try_new(8, 16).expect("cell");
    let window = sytui_engine::PixelDimensions::try_new(80, 80).expect("window");
    let witness = sytui_engine::PixelGeometryWitness::try_new(
        layout.viewport,
        generation.clone(),
        sytui_engine::PixelGeometryEvidence::observed(cell, generation.clone()),
        sytui_engine::PixelGeometryEvidence::observed(window, generation.clone()),
    )
    .expect("geometry witness");
    let geometry = sytui_engine::PixelGeometry::from_observed(&layout, Some(&witness), &generation)
        .expect("pixel geometry")
        .expect("observed geometry");

    let image = sytui_engine::PaintResourceRef::image(7, 1).expect("image resource");
    let text = sytui_engine::PaintResourceRef::native_text(8, 1).expect("text resource");
    let panel = sytui_engine::PaintRect::new(1, 1, 10, 6);
    let paint = sytui_engine::PaintIR::from_nodes(vec![
        sytui_engine::PaintNode::shadow(
            panel,
            sytui_engine::PaintPoint::new(1, 1),
            1,
            1,
            sytui_engine::PaintColor::rgba(0, 0, 0, 160),
        ),
        sytui_engine::PaintNode::rounded_rect(panel, 2, sytui_engine::PaintColor::rgb(20, 48, 90)),
        sytui_engine::PaintNode::gradient(
            panel,
            sytui_engine::PaintPoint::new(1, 1),
            sytui_engine::PaintPoint::new(11, 7),
            vec![
                sytui_engine::GradientStop::new(0, sytui_engine::PaintColor::rgb(20, 48, 90)),
                sytui_engine::GradientStop::new(
                    10_000,
                    sytui_engine::PaintColor::rgb(72, 144, 220),
                ),
            ],
        ),
        sytui_engine::PaintNode::native_text_with_source(
            text,
            sytui_engine::PaintRect::new(2, 3, 8, 2),
            sytui_engine::NativeTextSource::new("Kitty POC").expect("text source"),
        ),
    ])
    .expect("reference paint");
    let mut plan = sytui_engine::GraphicsFramePlan::for_geometry_with_paint_profile(
        &geometry,
        paint,
        sytui_engine::RasterPromotionProfile::supported(),
    )
    .expect("graphics paint plan");
    plan.push_resource(
        sytui_engine::GraphicsFrameResource::new(image, 16, 8, vec![64; 16 * 8 * 4])
            .expect("graphics resource"),
    )
    .expect("resource admission");
    plan.push_placement(
        sytui_engine::GraphicsFramePlacement::new(
            1,
            image,
            sytui_engine::PaintRect::new(0, 0, 13, 9),
        )
        .with_visible_destination(Some(sytui_engine::PaintRect::new(3, 2, 6, 5)))
        .with_crop(sytui_engine::GraphicsFrameCrop::new(2, 1, 12, 6))
        .with_z_index(z_indices[0])
        .with_source_order(0),
    )
    .expect("first placement");
    plan.push_placement(
        sytui_engine::GraphicsFramePlacement::new(
            2,
            image,
            sytui_engine::PaintRect::new(16, 16, 13, 9),
        )
        .with_visible_destination(Some(sytui_engine::PaintRect::new(19, 18, 6, 5)))
        .with_crop(sytui_engine::GraphicsFrameCrop::new(2, 1, 12, 6))
        .with_z_index(z_indices[1])
        .with_source_order(1),
    )
    .expect("second placement");
    plan.set_damage([panel]).expect("graphics damage");
    plan.validate().expect("complete graphics plan");
    plan
}

pub(super) fn apc_frames(bytes: &[u8]) -> Vec<&[u8]> {
    let mut frames = Vec::new();
    let mut start = 0;
    while start < bytes.len() {
        if bytes[start..].starts_with(b"\x1b7") || bytes[start..].starts_with(b"\x1b8") {
            start += 2;
            continue;
        }
        let offset = bytes[start..]
            .windows(sytui_terminal::KITTY_APC_TERMINATOR.len())
            .position(|window| window == sytui_terminal::KITTY_APC_TERMINATOR)
            .expect("APC terminator");
        let end = start + offset + sytui_terminal::KITTY_APC_TERMINATOR.len();
        frames.push(&bytes[start..end]);
        start = end;
    }
    frames
}

pub(super) fn expected_transfer() -> Vec<u8> {
    let payload = sytui_terminal::KittyTransferPayload::rgba(16, 8, vec![64; 16 * 8 * 4])
        .and_then(|payload| payload.compress())
        .expect("transfer payload");
    sytui_terminal::KittyTransferFrame::new(
        &payload,
        sytui_terminal::TransferLimits::default_for(sytui_terminal::TransferMedia::Chunked),
    )
    .expect("transfer frame")
    .with_image_id(sytui_terminal::KittyQueryId::new(1).expect("image id"))
    .expect("image transfer")
    .into_bytes()
}

pub(super) fn allow_static_composition(terminal: &mut NativeTerminal, session_generation: u64) {
    // Two placements require stronger proof than Kitty media support.
    terminal.trusted_graphics.as_mut().expect("trusted graphics").graphics.composition =
        sytui_terminal::CompositionCapabilities::supported(session_generation);
}

/// Keep uploads uncompressed so a transfer spans several chunks.
pub(super) fn without_zlib_proof(terminal: &mut NativeTerminal, session_generation: u64) {
    let record = sytui_terminal::CapabilityEvidenceRecord::new(
        sytui_terminal::CapabilityEvidence::Supported,
        sytui_terminal::CapabilityEvidenceSource::ProbeReply,
        sytui_terminal::CapabilityConfidence::Confirmed,
        session_generation,
        1,
    );
    let mut encoding = sytui_terminal::GraphicsCapabilityProfile::unknown(session_generation);
    for format in
        [sytui_terminal::GraphicsEncoding::RawRgb, sytui_terminal::GraphicsEncoding::RawRgba]
    {
        encoding.merge_encoding(format, record).expect("raw encoding proof");
    }
    terminal.trusted_graphics.as_mut().expect("trusted graphics").graphics.encoding = encoding;
}
