use super::*;
use std::collections::BTreeSet;

use crate::{
    CapabilityConfidence, CapabilityEvidence, CapabilityEvidenceRecord, CapabilityEvidenceSource,
    KittyProbeCapabilities, KittyTransferFrame, KittyTransferPayload, ProbeGeneration,
    TerminalTextGeometryCapabilities, TransferLimits, TransferRoute, TransferRouteEvidence,
};
use sytui_engine::{
    CrossPlaneClipChain, Engine, GraphicsFramePlacement, GraphicsFramePlan, GraphicsFrameResource,
    LayoutResult, LayoutViewport, NativeTextSource, PaintClip, PaintClipChain, PaintNode,
    PaintRect, PaintResourceRef, PixelDimensions, PixelGeometry, PixelGeometryEvidence,
    PixelGeometryGeneration, PixelGeometryWitness, RgbaSurface, RgbaSurfaceLimits, SharedPixels,
};
use sytui_protocol::{
    BoundedText, CURRENT_PROTOCOL_REVISION, ClipRect, HostHandle, MAX_TEXT_BYTES, Mutation,
    MutationBatch, PropertyValue, TransactionId,
};

fn geometry() -> KittyFrameGeometry {
    KittyFrameGeometry {
        session_generation: 7,
        route_generation: String::from("kitty"),
        resize_generation: 1,
        columns: 10,
        rows: 5,
        cell_width: 8,
        cell_height: 16,
        window_width: 80,
        window_height: 80,
    }
}

fn proof() -> (TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    proof_for(7, "kitty")
}

fn proof_for(
    session: u64,
    route: &str,
) -> (TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    let mut text = TerminalTextGeometryCapabilities::new(session);
    text.observe_cell_dimensions(crate::CellDimensions::new(8, 16));
    text.observe_window_pixels(crate::WindowPixels::new(80, 80));
    assert_eq!(
        text.reconcile_with_size(crate::TerminalSize::new(10, 5)),
        crate::GeometryConfidence::Observed
    );
    let generation = ProbeGeneration::new(session, route).expect("generation");
    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        session,
        1,
    );
    let graphics = KittyProbeCapabilities::complete_static_for_test(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    (text, graphics)
}

fn interactive_proof() -> (TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    let (text, mut graphics) = proof();
    graphics.composition.interactive_placement = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        7,
        2,
    );
    (text, graphics)
}

#[test]
fn unsupported_proof_preserves_forced_cell_bytes() {
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (text, _) = proof();
    let (_, envelope) =
        KittyFrameBridge::new().prepare(b"cells", &plan, Some(&text), None).expect("cell fallback");
    assert_eq!(envelope.as_bytes(), b"cells");
}

#[test]
fn encoded_graphics_budget_is_checked_before_transfer_framing() {
    let plan = bridge_plan(ClipRect::new(0, 0, 8, 16), Some(ClipRect::new(0, 0, 8, 16)));
    let (text, graphics) = proof();
    let error = KittyFrameBridge::new()
        .prepare_with_graphics_budget(b"cells", &plan, Some(&text), Some(&graphics), 1024, 1)
        .expect_err("encoded budget");
    assert_eq!(error.kind(), KittyFramePlanErrorKind::LimitExceeded);
    assert!(error.message().contains("encoded graphics bytes"));
    assert!(error.message().contains("maximum 1"));
}

#[test]
fn upload_slots_release_after_each_serial_transfer() {
    let mut slots = KittyUploadSlots::default();
    slots.reserve().expect("first upload slot");
    assert!(slots.reserve().is_err());
    slots.release();
    slots.reserve().expect("released upload slot");
    slots.release();
    assert_eq!(slots.in_flight, 0);
}

fn bridge_plan(destination: ClipRect, visible_destination: Option<ClipRect>) -> KittyFramePlan {
    KittyFramePlan {
        geometry: geometry(),
        resources: vec![KittyFrameResource {
            id: 1,
            generation: 1,
            width: 1,
            height: 1,
            rgba: vec![255; 4].into(),
        }],
        placements: vec![KittyFramePlacement {
            id: 1,
            resource_id: 1,
            resource_generation: 1,
            destination,
            visible_destination,
            crop: None,
            z_index: 0,
            source_order: 0,
            alpha: 255,
            text_layer: crate::PlacementTextLayer::BelowText,
        }],
        file_uploads: false,
        may_wait: false,
        overdue: false,
    }
}

/// Change the bytes of a picture, which other holders of its buffer do not see.
fn redraw(pixels: &mut SharedPixels, draw: impl FnOnce(&mut Vec<u8>)) {
    let mut bytes = pixels.to_vec();
    draw(&mut bytes);
    *pixels = bytes.into();
}

mod ahead;
mod bridge;
mod caching;
mod coverage;
mod frame_edit;
mod pipeline;
mod placeholder;
mod retention;
mod temp_file;
mod transfer_limit;
mod uploads;
