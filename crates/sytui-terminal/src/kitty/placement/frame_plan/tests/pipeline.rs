use super::*;
use crate::KittyFrameEnvelope;

const LOCAL_COLUMNS: u16 = 16;
const LOCAL_ROWS: u32 = 2;
const LOCAL_ROOT: u64 = 1;
const LOCAL_NATIVE: u64 = 2;
const LOCAL_RASTER: u64 = 3;
const LOCAL_NEIGHBOR: u64 = 4;

fn local_handle(node: u64) -> sytui_protocol::HostHandle {
    sytui_protocol::HostHandle::new(
        sytui_protocol::SessionId::new(1).expect("session"),
        sytui_protocol::NodeId::new(node).expect("node"),
        sytui_protocol::NodeGeneration::new(1).expect("generation"),
    )
}

fn local_text(value: &str) -> BoundedText {
    BoundedText::try_from_str(value, MAX_TEXT_BYTES).expect("bounded text")
}

fn local_style(handle: HostHandle, name: &str, value: &str) -> Mutation {
    Mutation::SetStyle {
        handle,
        name: local_text(name),
        value: sytui_protocol::PropertyValue::Text(local_text(value)),
    }
}

fn local_style_int(handle: HostHandle, name: &str, value: i64) -> Mutation {
    Mutation::SetStyle { handle, name: local_text(name), value: PropertyValue::Integer(value) }
}

fn local_property(handle: HostHandle, name: &str, value: PropertyValue) -> Mutation {
    Mutation::SetProperty { handle, name: local_text(name), value }
}

fn local_batch(transaction: u64, mut operations: Vec<Mutation>) -> MutationBatch {
    operations.push(Mutation::Commit {
        transaction: TransactionId::new(transaction).expect("transaction"),
    });
    MutationBatch::new(CURRENT_PROTOCOL_REVISION, operations).expect("mutation batch")
}

fn local_scene() -> MutationBatch {
    local_batch(
        1,
        vec![
            Mutation::CreateRoot { handle: local_handle(LOCAL_ROOT) },
            Mutation::CreateView {
                handle: local_handle(LOCAL_NATIVE),
                parent: local_handle(LOCAL_ROOT),
            },
            Mutation::CreateView {
                handle: local_handle(LOCAL_RASTER),
                parent: local_handle(LOCAL_ROOT),
            },
            Mutation::CreateView {
                handle: local_handle(LOCAL_NEIGHBOR),
                parent: local_handle(LOCAL_ROOT),
            },
            local_property(
                local_handle(LOCAL_NATIVE),
                "text",
                PropertyValue::Text(local_text("NAT")),
            ),
            local_property(
                local_handle(LOCAL_NEIGHBOR),
                "text",
                PropertyValue::Text(local_text("NEIGH")),
            ),
            local_style(local_handle(LOCAL_ROOT), "direction", "row"),
            local_style_int(local_handle(LOCAL_ROOT), "width", 16),
            local_style_int(local_handle(LOCAL_ROOT), "height", 2),
            local_style_int(local_handle(LOCAL_ROOT), "gap", 1),
            local_style_int(local_handle(LOCAL_NATIVE), "width", 4),
            local_style_int(local_handle(LOCAL_NATIVE), "height", 1),
            local_style(local_handle(LOCAL_NATIVE), "background", "default"),
            local_style_int(local_handle(LOCAL_RASTER), "width", 5),
            local_style_int(local_handle(LOCAL_RASTER), "height", 2),
            local_style(local_handle(LOCAL_RASTER), "background", "default"),
            local_style_int(local_handle(LOCAL_NEIGHBOR), "width", 5),
            local_style_int(local_handle(LOCAL_NEIGHBOR), "height", 1),
            local_style(local_handle(LOCAL_NEIGHBOR), "background", "default"),
        ],
    )
}

fn local_update(transaction: u64, node: u64, background: &str) -> MutationBatch {
    local_batch(transaction, vec![local_style(local_handle(node), "background", background)])
}

fn local_native_update() -> MutationBatch {
    local_batch(
        2,
        vec![
            local_style(local_handle(LOCAL_NATIVE), "background", "blue"),
            local_property(local_handle(LOCAL_NATIVE), "inputFocused", PropertyValue::Bool(true)),
            local_property(local_handle(LOCAL_NATIVE), "inputCursor", PropertyValue::Integer(1)),
        ],
    )
}

fn local_generation() -> PixelGeometryGeneration {
    PixelGeometryGeneration::new(7, "kitty", 1).expect("geometry generation")
}

fn local_witness(layout: &LayoutResult) -> PixelGeometryWitness {
    let generation = local_generation();
    let cell = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(2, 2).expect("cell dimensions"),
        generation.clone(),
    );
    let window = PixelGeometryEvidence::observed(
        PixelDimensions::try_new(
            layout.viewport.columns.saturating_mul(2),
            layout.viewport.rows.saturating_mul(2),
        )
        .expect("window dimensions"),
        generation.clone(),
    );
    PixelGeometryWitness::try_new(layout.viewport, generation, cell, window)
        .expect("geometry witness")
}

fn local_paint(
    bounds: PaintRect,
    radius: u32,
    resource: PaintResourceRef,
) -> sytui_engine::PaintIR {
    let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, radius))
        .expect("rounded paint clip");
    let text = PaintNode::native_text_with_source(
        resource,
        bounds,
        NativeTextSource::new("raster control").expect("text source"),
    );
    sytui_engine::PaintIR::from_nodes(vec![PaintNode::opacity_group(
        bounds,
        128,
        vec![PaintNode::clip_chain(clip, vec![text])],
    )])
    .expect("paint IR")
}

fn local_surface(
    bounds: PaintRect,
    radius: u32,
    pixel: [u8; 4],
) -> (RgbaSurface, sytui_engine::CrossPlaneClipVisibility) {
    let clip = PaintClipChain::from_clip(PaintClip::rounded_rect(bounds, radius))
        .expect("rounded surface clip");
    let chain = CrossPlaneClipChain::from_paint_chain(clip).expect("cross-plane clip");
    let visibility = chain.resolve_with_mask(bounds).expect("rounded visibility");
    let mut surface =
        RgbaSurface::from_cross_plane_clip_visibility(&visibility, RgbaSurfaceLimits::default())
            .expect("surface allocation")
            .expect("visible surface");
    surface.fill(pixel);
    if let Some(mask) = visibility.mask().cloned() {
        mask.apply_to(&mut surface).expect("rounded mask");
    }
    (surface, visibility)
}

fn local_plan(
    pixels: &PixelGeometry,
    revision: u64,
    bounds: PaintRect,
    paint: sytui_engine::PaintIR,
    image: PaintResourceRef,
    surface: &RgbaSurface,
    damage: &[PaintRect],
) -> GraphicsFramePlan {
    let mut plan = GraphicsFramePlan::for_geometry_with_paint(pixels, paint)
        .expect("graphics plan paint")
        .with_revision(revision);
    plan.push_resource(GraphicsFrameResource::from_surface(image, surface).expect("resource"))
        .expect("resource admission");
    let window = ClipRect::new(
        0,
        0,
        pixels.identity().window_pixels().width(),
        pixels.identity().window_pixels().height(),
    );
    let visible = as_clip(bounds)
        .intersect(window)
        .map(|rect| PaintRect::new(rect.x, rect.y, rect.width, rect.height));
    plan.push_placement(
        GraphicsFramePlacement::new(7, image, bounds).with_visible_destination(visible),
    )
    .expect("placement admission");
    plan.set_damage(damage.iter().copied()).expect("damage admission");
    plan.validate().expect("graphics plan validation");
    plan
}

fn as_clip(rect: PaintRect) -> ClipRect {
    ClipRect::new(rect.x, rect.y, rect.width, rect.height)
}

fn local_kitty_plan(plan: &GraphicsFramePlan) -> KittyFramePlan {
    let identity = plan.geometry().expect("geometry identity");
    let resources = plan
        .resources()
        .iter()
        .map(|resource| KittyFrameResource {
            id: resource.resource().get(),
            generation: resource.resource().generation(),
            width: resource.width(),
            height: resource.height(),
            rgba: resource.pixels().clone(),
        })
        .collect();
    let placements = plan
        .placements()
        .iter()
        .map(|placement| KittyFramePlacement {
            id: placement.id(),
            resource_id: placement.resource().get(),
            resource_generation: placement.resource().generation(),
            destination: as_clip(placement.destination()),
            visible_destination: placement.visible_destination().map(as_clip),
            crop: placement
                .crop()
                .map(|crop| crate::CropRect::new(crop.x, crop.y, crop.width, crop.height)),
            z_index: placement.z_index(),
            source_order: placement.source_order() as u64,
            alpha: u8::MAX,
            text_layer: crate::PlacementTextLayer::BelowText,
        })
        .collect();
    KittyFramePlan {
        file_uploads: false,
        may_wait: false,
        overdue: false,
        geometry: local_kitty_geometry(identity),
        resources,
        placements,
    }
}

fn local_kitty_geometry(identity: &sytui_engine::PixelGeometryIdentity) -> KittyFrameGeometry {
    KittyFrameGeometry {
        session_generation: identity.generation().session(),
        route_generation: identity.generation().route().to_owned(),
        resize_generation: identity.generation().resize(),
        columns: u16::try_from(identity.viewport().columns).expect("bounded columns"),
        rows: u16::try_from(identity.viewport().rows).expect("bounded rows"),
        cell_width: identity.cell_dimensions().width(),
        cell_height: identity.cell_dimensions().height(),
        window_width: identity.window_pixels().width(),
        window_height: identity.window_pixels().height(),
    }
}

fn local_proof(
    geometry: &KittyFrameGeometry,
) -> (TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    let generation =
        ProbeGeneration::new(geometry.session_generation, geometry.route_generation.clone())
            .expect("terminal generation");
    let mut text = TerminalTextGeometryCapabilities::new(geometry.session_generation);
    text.observe_cell_dimensions(crate::CellDimensions::new(
        geometry.cell_width,
        geometry.cell_height,
    ));
    text.observe_window_pixels(crate::WindowPixels::new(
        geometry.window_width,
        geometry.window_height,
    ));
    assert_eq!(
        text.reconcile_with_size(crate::TerminalSize::new(geometry.columns, geometry.rows)),
        crate::GeometryConfidence::Observed
    );
    let evidence = CapabilityEvidenceRecord::new(
        CapabilityEvidence::Supported,
        CapabilityEvidenceSource::ProbeReply,
        CapabilityConfidence::Confirmed,
        geometry.session_generation,
        1,
    );
    let graphics = KittyProbeCapabilities::complete_static_for_test(
        generation,
        TransferRouteEvidence::new(TransferRoute::Local, evidence),
    );
    (text, graphics)
}

fn local_apc_frames(bytes: &[u8]) -> (Vec<u8>, Vec<&[u8]>) {
    let mut cells = Vec::new();
    let mut frames = Vec::new();
    let mut offset = 0;
    while offset < bytes.len() {
        let remaining = &bytes[offset..];
        if remaining.starts_with(b"\x1b_G") {
            let end = remaining[3..]
                .windows(2)
                .position(|window| window == b"\x1b\\")
                .map(|end| end + 5)
                .expect("APC terminator");
            frames.push(&remaining[..end]);
            offset += end;
            continue;
        }
        if remaining.starts_with(KITTY_CURSOR_SAVE) || remaining.starts_with(KITTY_CURSOR_RESTORE) {
            offset += 2;
            continue;
        }
        if remaining.starts_with(b"\x1b[?2026h") || remaining.starts_with(b"\x1b[?2026l") {
            cells.extend_from_slice(&remaining[..8]);
            offset += 8;
            continue;
        }
        if remaining.starts_with(b"\x1b[") {
            let end = remaining[2..]
                .iter()
                .position(|byte| (0x40..=0x7e).contains(byte))
                .map(|offset| offset + 2)
                .expect("CSI terminator");
            let sequence = &remaining[..=end];
            if remaining[end] == b'H' && remaining[end + 1..].starts_with(b"\x1b_G") {
                offset += sequence.len();
                continue;
            }
            cells.extend_from_slice(sequence);
            offset += sequence.len();
            continue;
        }
        cells.push(remaining[0]);
        offset += 1;
    }
    (cells, frames)
}

#[test]
fn retained_hover_focus_and_raster_damage_cross_the_production_boundaries() {
    let viewport = LayoutViewport { columns: u32::from(LOCAL_COLUMNS), rows: LOCAL_ROWS };
    assert_native_hover_emits_no_graphics(viewport);
    let mut raster = Engine::new();
    let plans = raster_plans(&mut raster, viewport);
    let (hover_envelope, text_proof, graphics_proof) =
        raster_hover_envelope(&mut raster, viewport, &plans);
    assert_repeat_envelope_matches(viewport, &plans, &text_proof, &graphics_proof, &hover_envelope);
}

fn assert_native_hover_emits_no_graphics(viewport: LayoutViewport) {
    let mut native = Engine::new();
    native.apply_batch(&local_scene()).expect("native scene");
    let native_layout = native.layout(viewport).expect("native layout");
    let native_baseline = native.commit_frame(LOCAL_COLUMNS).expect("native baseline");
    assert!(native_baseline.graphics().is_empty());
    native.apply_batch(&local_native_update()).expect("native hover");
    let native_revision = native.revision();
    assert_eq!(
        native.dirty(local_handle(LOCAL_NATIVE)).expect("native dirty").paint_revision(),
        native_revision
    );
    assert_eq!(
        native.dirty(local_handle(LOCAL_NEIGHBOR)).expect("neighbor dirty").paint_revision(),
        1
    );
    native.layout(viewport).expect("native hover layout");
    let native_frame = native.commit_frame(LOCAL_COLUMNS).expect("native hover frame");
    assert_eq!(native_frame.revision(), native_revision);
    assert!(native_frame.graphics().is_empty());
    assert_eq!(
        native_frame.composite().cursor().map(|cursor| (cursor.column(), cursor.row())),
        Some((1, 0))
    );
    assert_eq!(native_frame.diff().cursor(), Some((0, 1)));
    assert!(
        native_frame.ansi().as_str().contains("\x1b[6 q\x1b[1;2H\x1b[?25h"),
        "the hardware cursor is a bar parked on the caret cell: {:?}",
        native_frame.ansi().as_str()
    );
    assert!(!native_frame.diff().is_noop());
    assert!(native_frame.diff().operations().iter().all(|operation| match operation {
        sytui_engine::DiffOperation::ReplaceSpan(replacement) => {
            replacement.column < 4
                && replacement.new.as_ref().map_or(replacement.old_width, |span| span.width)
                    <= 4 - replacement.column
        }
        sytui_engine::DiffOperation::ReplaceStyle(replacement) => {
            replacement.column < 4 && replacement.width <= 4 - replacement.column
        }
        sytui_engine::DiffOperation::Resize { .. } => false,
    }));
    assert_eq!(native_frame.screen().text_at(0, 0), Some("N"));
    assert_eq!(native_frame.screen().text_at(0, 11), Some("N"));
    assert!(!native_frame.ansi().bytes().windows(3).any(|window| window == b"\x1b_G"));
    let native_pixels = PixelGeometry::from_observed(
        &native_layout,
        Some(&local_witness(&native_layout)),
        &local_generation(),
    )
    .expect("native pixel projection")
    .expect("native observed geometry");
    let native_plan = KittyFramePlan {
        file_uploads: false,
        may_wait: false,
        overdue: false,
        geometry: local_kitty_geometry(&native_pixels.identity()),
        resources: Vec::new(),
        placements: Vec::new(),
    };
    let (text_proof, graphics_proof) = local_proof(&native_plan.geometry);
    let (_, native_envelope) = KittyFrameBridge::new()
        .prepare(
            native_frame.ansi().bytes(),
            &native_plan,
            Some(&text_proof),
            Some(&graphics_proof),
        )
        .expect("native envelope");
    assert_eq!(native_envelope.as_bytes(), native_frame.ansi().bytes());
    let (native_prefix, native_frames) = local_apc_frames(native_envelope.as_bytes());
    assert_eq!(native_prefix, native_frame.ansi().bytes());
    assert_eq!(native_frames, [] as [&[u8]; 0]);
}

struct RasterPlans {
    old_bounds: PaintRect,
    image_old: PaintResourceRef,
    old_surface: RgbaSurface,
    new_surface: RgbaSurface,
    old_plan: GraphicsFramePlan,
    new_plan: GraphicsFramePlan,
}

fn raster_plans(raster: &mut Engine, viewport: LayoutViewport) -> RasterPlans {
    raster.apply_batch(&local_scene()).expect("raster scene");
    let raster_layout = raster.layout(viewport).expect("raster layout");
    let pixels = PixelGeometry::from_observed(
        &raster_layout,
        Some(&local_witness(&raster_layout)),
        &local_generation(),
    )
    .expect("pixel projection")
    .expect("observed pixel geometry");
    let raster_placement = raster_layout
        .placements
        .iter()
        .find(|placement| placement.id == LOCAL_RASTER)
        .copied()
        .expect("raster placement");
    let raster_pixels = pixels
        .placements()
        .iter()
        .find(|placement| placement.id() == LOCAL_RASTER)
        .expect("raster pixels");
    let neighbor_pixels = pixels
        .placements()
        .iter()
        .find(|placement| placement.id() == LOCAL_NEIGHBOR)
        .expect("neighbor pixels");
    let old_device = raster_pixels.rect().device();
    let old_bounds =
        PaintRect::new(old_device.x(), old_device.y(), old_device.width(), old_device.height());
    let new_bounds =
        PaintRect::new(old_bounds.x - 2, old_bounds.y, old_bounds.width + 4, old_bounds.height + 2);
    assert_eq!(old_bounds, PaintRect::new(10, 0, 10, 4));
    assert_eq!(new_bounds, PaintRect::new(8, 0, 14, 6));
    assert_eq!(raster_placement.rect.x, 5);
    assert_eq!(neighbor_pixels.rect().device().x(), 22);
    assert_eq!(new_bounds.x + i32::try_from(new_bounds.width).expect("effect width"), 22);

    let image_old = PaintResourceRef::image(91, 1).expect("old image");
    let image_new = PaintResourceRef::image(91, 2).expect("new image");
    let (old_surface, old_visibility) = local_surface(old_bounds, 2, [20, 30, 40, 255]);
    let (new_surface, new_visibility) = local_surface(new_bounds, 3, [50, 60, 70, 255]);
    assert!(old_visibility.requires_mask());
    assert!(new_visibility.requires_mask());
    assert_eq!(old_visibility.visible_bounds(), Some(old_bounds));
    assert_eq!(new_visibility.visible_bounds(), Some(new_bounds));
    assert_eq!(old_surface.pixel(0, 0), Some([0, 0, 0, 0]));
    assert_eq!(new_surface.pixel(0, 0), Some([0, 0, 0, 0]));
    assert_ne!(old_surface.data(), new_surface.data());
    let damage =
        sytui_engine::damage_regions(Some(old_bounds), Some(new_bounds)).expect("raster damage");
    assert_eq!(damage.previous(), Some(old_bounds));
    assert_eq!(damage.current(), Some(new_bounds));
    assert_eq!(damage.regions(), &[old_bounds, new_bounds]);
    assert_eq!(damage.bounds(), Some(new_bounds));

    let old_plan = local_plan(
        &pixels,
        raster.revision(),
        old_bounds,
        local_paint(old_bounds, 2, PaintResourceRef::native_text(92, 1).expect("old text")),
        image_old,
        &old_surface,
        &[old_bounds],
    );
    let new_plan = local_plan(
        &pixels,
        raster.revision().saturating_add(1),
        new_bounds,
        local_paint(new_bounds, 3, PaintResourceRef::native_text(92, 2).expect("new text")),
        image_new,
        &new_surface,
        damage.regions(),
    );
    assert_eq!(old_plan.damage(), &[old_bounds]);
    assert_eq!(new_plan.damage(), &[old_bounds, new_bounds]);
    assert_eq!(old_plan.resources()[0].rgba(), old_surface.data());
    assert_eq!(new_plan.resources()[0].rgba(), new_surface.data());
    assert_eq!(old_plan.promotion().expect("old promotion").promotions()[0].bounds(), old_bounds);
    assert_eq!(new_plan.promotion().expect("new promotion").promotions()[0].bounds(), new_bounds);
    RasterPlans { old_bounds, image_old, old_surface, new_surface, old_plan, new_plan }
}

fn raster_hover_envelope(
    raster: &mut Engine,
    viewport: LayoutViewport,
    plans: &RasterPlans,
) -> (KittyFrameEnvelope, TerminalTextGeometryCapabilities, KittyProbeCapabilities) {
    let RasterPlans { old_surface, new_surface, old_plan, new_plan, .. } = plans;
    // Cells come from the retained frame; the hand-authored plan exercises the Kitty adapter.
    let mut raster_output = raster.commit_frame(LOCAL_COLUMNS).expect("raster baseline frame");
    assert!(old_plan.placements()[0].is_visible());
    let old_kitty = local_kitty_plan(old_plan);
    let (text_proof, graphics_proof) = local_proof(&old_kitty.geometry);
    let (bridge, initial_envelope) = KittyFrameBridge::new()
        .prepare(raster_output.ansi().bytes(), &old_kitty, Some(&text_proof), Some(&graphics_proof))
        .expect("initial raster envelope");
    let (initial_prefix, initial_frames) = local_apc_frames(initial_envelope.as_bytes());
    assert_eq!(
        initial_prefix,
        [raster_output.ansi().bytes(), crate::KITTY_SIGN_OF_LIFE_QUERY].concat()
    );
    assert_eq!(initial_frames.len(), 2);
    let initial_payload =
        KittyTransferPayload::rgba(old_surface.width(), old_surface.height(), old_surface.data())
            .expect("initial payload");
    let initial_transfer = KittyTransferFrame::new(
        &initial_payload,
        TransferLimits::default_for(crate::TransferMedia::Chunked),
    )
    .expect("initial transfer")
    .with_image_id(crate::KittyQueryId::new(1).expect("initial image"))
    .expect("initial image id");
    assert_eq!(initial_frames[0], initial_transfer.as_bytes());
    assert_eq!(
        initial_frames[1],
        b"\x1b_Ga=p,q=1,i=1,p=1,x=0,y=0,w=10,h=4,c=5,r=2,C=1,z=-1024\x1b\\"
    );

    raster.apply_batch(&local_update(2, LOCAL_RASTER, "blue")).expect("raster hover");
    let raster_revision = raster.revision();
    assert_eq!(
        raster.dirty(local_handle(LOCAL_RASTER)).expect("raster dirty").paint_revision(),
        raster_revision
    );
    assert_eq!(
        raster.dirty(local_handle(LOCAL_NEIGHBOR)).expect("neighbor dirty").paint_revision(),
        1
    );
    raster.layout(viewport).expect("raster hover layout");
    raster_output = raster.commit_frame(LOCAL_COLUMNS).expect("raster hover frame");
    assert!(
        raster_output
            .diff()
            .operations()
            .iter()
            .any(|operation| { matches!(operation, sytui_engine::DiffOperation::ReplaceStyle(_)) })
    );
    assert_ne!(raster_output.ansi().bytes(), []);
    let new_kitty = local_kitty_plan(new_plan);
    let (next_bridge, hover_envelope) = bridge
        .prepare(raster_output.ansi().bytes(), &new_kitty, Some(&text_proof), Some(&graphics_proof))
        .expect("hover raster envelope");
    let (hover_prefix, hover_frames) = local_apc_frames(hover_envelope.as_bytes());
    assert_eq!(
        hover_prefix,
        [raster_output.ansi().bytes(), crate::KITTY_SIGN_OF_LIFE_QUERY].concat()
    );
    assert_eq!(hover_frames.len(), 4);
    assert!(hover_frames[0].windows(4).any(|window| window == b"a=t,"));
    assert!(hover_frames[1].windows(4).any(|window| window == b"a=p,"));
    assert!(hover_frames[2].windows(4).any(|window| window == b"a=d,"));
    assert!(hover_frames[3].windows(4).any(|window| window == b"a=d,"));
    assert!(hover_frames.iter().all(|frame| frame.windows(3).any(|window| window == b"\x1b_G")));
    let hover_payload =
        KittyTransferPayload::rgba(new_surface.width(), new_surface.height(), new_surface.data())
            .expect("hover payload");
    let hover_transfer = KittyTransferFrame::new(
        &hover_payload,
        TransferLimits::default_for(crate::TransferMedia::Chunked),
    )
    .expect("hover transfer")
    .with_image_id(crate::KittyQueryId::new(2).expect("hover image"))
    .expect("hover image id");
    assert_eq!(hover_frames[0], hover_transfer.as_bytes());
    assert_eq!(
        hover_frames[1],
        b"\x1b_Ga=p,q=1,i=2,p=2,x=0,y=0,w=14,h=4,c=7,r=2,C=1,z=-1024\x1b\\"
    );
    let (_, repeat_envelope) = next_bridge
        .prepare(&[], &new_kitty, Some(&text_proof), Some(&graphics_proof))
        .expect("unchanged hover envelope");
    assert_eq!(repeat_envelope.as_bytes(), []);
    assert!(next_bridge.has_state());
    (hover_envelope, text_proof, graphics_proof)
}

fn assert_repeat_envelope_matches(
    viewport: LayoutViewport,
    plans: &RasterPlans,
    text_proof: &TerminalTextGeometryCapabilities,
    graphics_proof: &KittyProbeCapabilities,
    hover_envelope: &KittyFrameEnvelope,
) {
    let old_bounds = plans.old_bounds;
    let image_old = plans.image_old;
    let mut repeat_raster = Engine::new();
    repeat_raster.apply_batch(&local_scene()).expect("repeat raster scene");
    let repeat_layout = repeat_raster.layout(viewport).expect("repeat raster layout");
    let repeat_pixels = PixelGeometry::from_observed(
        &repeat_layout,
        Some(&local_witness(&repeat_layout)),
        &local_generation(),
    )
    .expect("repeat projection")
    .expect("repeat observed geometry");
    let repeat_old = local_plan(
        &repeat_pixels,
        repeat_raster.revision(),
        old_bounds,
        local_paint(old_bounds, 2, PaintResourceRef::native_text(92, 1).expect("repeat text")),
        image_old,
        &plans.old_surface,
        &[old_bounds],
    );
    let repeat_baseline = repeat_raster.commit_frame(LOCAL_COLUMNS).expect("repeat baseline frame");
    let repeat_kitty_baseline = local_kitty_plan(&repeat_old);
    let (repeat_bridge, _) = KittyFrameBridge::new()
        .prepare(
            repeat_baseline.ansi().bytes(),
            &repeat_kitty_baseline,
            Some(text_proof),
            Some(graphics_proof),
        )
        .expect("repeat baseline envelope");
    repeat_raster.apply_batch(&local_update(2, LOCAL_RASTER, "blue")).expect("repeat hover");
    repeat_raster.layout(viewport).expect("repeat hover layout");
    let repeat_output = repeat_raster.commit_frame(LOCAL_COLUMNS).expect("repeat hover frame");
    let repeat_kitty = local_kitty_plan(&plans.new_plan);
    let (_, repeat_envelope) = repeat_bridge
        .prepare(
            repeat_output.ansi().bytes(),
            &repeat_kitty,
            Some(text_proof),
            Some(graphics_proof),
        )
        .expect("repeat hover envelope");
    assert_eq!(hover_envelope.as_bytes(), repeat_envelope.as_bytes());
}
