use super::*;
use crate::{Gradient, GradientStop, Shadow};
use sytui_engine_core::SaturatingFrom;
use sytui_engine_paint::{CornerRadius, RoundedRect};

const WHITE: PaintColor = PaintColor::rgb(255, 255, 255);

fn render(bounds: PaintRect, node: &PaintNode, clips: &[PaintClip]) -> RgbaSurface {
    let mut canvas = RasterCanvas::new(bounds).expect("canvas");
    let mask = clip_mask(bounds, clips.iter().map(RasterClipShape::Paint)).expect("clip coverage");
    canvas.draw(node, mask.as_ref()).expect("paint");
    canvas.into_surface().expect("surface").expect("visible pixels")
}

fn pixel(surface: &RgbaSurface, x: u32, y: u32) -> [u8; 4] {
    let offset = ((y * surface.width() + x) * 4) as usize;
    surface.data()[offset..offset + 4].try_into().expect("RGBA")
}

#[test]
fn rounded_fill_edges_match_circle_area_without_dark_fringe() {
    let surface = render(
        PaintRect::new(0, 0, 12, 12),
        &PaintNode::rounded_rect(PaintRect::new(2, 2, 8, 8), 4, WHITE),
        &[],
    );
    assert_eq!(pixel(&surface, 0, 0), [0; 4]);
    assert_eq!(pixel(&surface, 6, 6), [255; 4]);
    // Circle centered at (6,6), radius 4. The pixel [3,4]x[2,3]
    // covers approximately 0.16 square pixels, not a binary center sample.
    let edge = pixel(&surface, 3, 2);
    assert_eq!(&edge[..3], &[255; 3]);
    assert!((25..65).contains(&edge[3]), "{edge:?}");
    assert_eq!(edge, pixel(&surface, 8, 2));
}

#[test]
fn inner_aligned_borders_keep_holes_and_saturate_at_large_widths() {
    for radius in [0, 1, 4, 100] {
        for stroke in [1, 2, 4, 20] {
            let bounds = PaintRect::new(2, 2, 8, 8);
            let surface = render(
                PaintRect::new(0, 0, 12, 12),
                &PaintNode::RoundedRect(
                    RoundedRect::new(bounds, radius, WHITE).with_stroke(stroke),
                ),
                &[],
            );
            assert_eq!(pixel(&surface, 1, 6), [0; 4]);
            assert_eq!(&pixel(&surface, 2, 6)[..3], &[255; 3]);
            assert!(pixel(&surface, 2, 6)[3] > 200);
            assert_eq!(pixel(&surface, 6, 6)[3], if stroke < 4 { 0 } else { 255 });
            if radius >= 4 {
                let edge = pixel(&surface, 3, 2)[3];
                assert!((25..65).contains(&edge), "radius={radius}, stroke={stroke}: {edge}");
            }
        }
    }
}

#[test]
fn independent_corners_and_square_offscreen_fills_keep_their_geometry() {
    let mut radii = CornerRadii::uniform(0);
    // Corner order is top-left, top-right, bottom-right, bottom-left.
    radii.top_left = CornerRadius { x: 4, y: 4 };
    let node = PaintNode::RoundedRect(
        RoundedRect::new(PaintRect::new(-2, -2, 8, 8), 0, WHITE).with_radii(radii),
    );
    let surface = render(PaintRect::new(-4, -4, 12, 12), &node, &[]);
    assert_eq!(pixel(&surface, 2, 2), [0; 4]);
    assert_eq!(pixel(&surface, 9, 2), [255; 4]);
    let square = render(
        PaintRect::new(0, 0, 4, 4),
        &PaintNode::rect(PaintRect::new(-2, -2, 4, 4), PaintColor::rgba(255, 0, 0, 128)),
        &[],
    );
    assert_eq!(pixel(&square, 0, 0), [255, 0, 0, 128]);
    assert_eq!(pixel(&square, 2, 0), [0; 4]);
}

#[test]
fn linear_and_radial_gradients_keep_rounded_scope_coverage() {
    let bounds = PaintRect::new(0, 0, 12, 12);
    let clips = [PaintClip::rounded_rect(PaintRect::new(2, 2, 8, 8), 4)];
    let stops =
        vec![GradientStop::new(0, WHITE), GradientStop::new(10_000, PaintColor::rgb(0, 0, 0))];
    for radial in [false, true] {
        let node = PaintNode::Gradient(
            Gradient::new(bounds, PaintPoint::new(0, 0), PaintPoint::new(12, 0), stops.clone())
                .with_shape(if radial {
                    crate::GradientShape::Radial
                } else {
                    crate::GradientShape::Line
                }),
        );
        let surface = render(bounds, &node, &clips);
        assert_eq!(pixel(&surface, 0, 0), [0; 4]);
        assert_eq!(pixel(&surface, 6, 6)[3], 255);
        assert!((25..65).contains(&pixel(&surface, 3, 2)[3]));
        if radial {
            assert!(pixel(&surface, 6, 6)[0] > pixel(&surface, 6, 2)[0]);
            assert_eq!(pixel(&surface, 5, 6), pixel(&surface, 6, 6));
        } else {
            assert!((115..120).contains(&pixel(&surface, 6, 6)[0]));
            assert!(pixel(&surface, 2, 6)[0] > pixel(&surface, 9, 6)[0]);
        }
    }
}

#[test]
fn rounded_shadow_coverage_and_falloff_are_clipped_after_blur() {
    let bounds = PaintRect::new(0, 0, 20, 20);
    let source = PaintRect::new(6, 6, 8, 8);
    let crisp = render(
        bounds,
        &PaintNode::Shadow(Shadow::new(source, PaintPoint::new(0, 0), 0, 1, WHITE).with_radius(4)),
        &[],
    );
    assert_eq!(pixel(&crisp, 5, 10)[3], 255);
    assert_eq!(pixel(&crisp, 4, 10), [0; 4]);
    let shadow =
        PaintNode::Shadow(Shadow::new(source, PaintPoint::new(1, 0), 3, 1, WHITE).with_radius(4));
    let surface = render(bounds, &shadow, &[]);
    assert_eq!(pixel(&surface, 0, 10), [0; 4]);
    assert_eq!(pixel(&surface, 10, 10), [0; 4]);
    assert!(pixel(&surface, 15, 10)[3] > pixel(&surface, 17, 10)[3]);
    assert!(pixel(&surface, 17, 10)[3] > 0);
    let clipped =
        render(bounds, &shadow, &[PaintClip::rounded_rect(PaintRect::new(0, 0, 16, 20), 4)]);
    assert_eq!(pixel(&clipped, 17, 10), [0; 4]);
    assert_eq!(pixel(&clipped, 15, 10), pixel(&surface, 15, 10));
}

#[test]
fn a_blurred_shadow_edge_falls_off_as_in_a_browser() {
    let shadow = Shadow::new(PaintRect::new(0, 0, 80, 40), PaintPoint::new(0, 0), 15, 0, WHITE);
    let surface = render(PaintRect::new(0, 0, 80, 64), &PaintNode::Shadow(shadow), &[]);
    // Chrome's coverage this many rows below the edge of a `0 0 15px` shadow.
    for (below, browser) in [(0, 121_u8), (7, 39), (11, 14), (12, 10)] {
        let alpha = pixel(&surface, 40, 40 + below)[3];
        assert!(alpha.abs_diff(browser) <= 1, "{below} rows below: {alpha}, browser {browser}");
    }
}

#[test]
fn outer_ring_leaves_the_unfilled_interior_untouched() {
    let bounds = PaintRect::new(0, 0, 20, 20);
    let backdrop = PaintColor::rgb(10, 20, 30);
    for radius in [0, 4] {
        let mut canvas = RasterCanvas::new(bounds).expect("canvas");
        canvas.draw(&PaintNode::rect(bounds, backdrop), None).expect("backdrop");
        let ring = Shadow::new(PaintRect::new(4, 4, 12, 12), PaintPoint::new(0, 0), 0, 1, WHITE)
            .with_radius(radius);
        canvas.draw(&PaintNode::Shadow(ring), None).expect("ring");
        let surface = canvas.into_surface().expect("surface").expect("visible");
        assert_eq!(pixel(&surface, 10, 10), [10, 20, 30, 255], "radius={radius}");
        assert_eq!(pixel(&surface, 4, 10), [10, 20, 30, 255], "radius={radius}");
        assert_eq!(pixel(&surface, 3, 10), [255; 4], "radius={radius}");
        assert_eq!(pixel(&surface, 16, 10), [255; 4], "radius={radius}");
    }
}

#[test]
fn cropped_outer_and_inset_shadows_match_uncropped_rendering() {
    let full = PaintRect::new(-12, -12, 40, 40);
    let crop = PaintRect::new(-6, -6, 28, 28);
    for inset in [false, true] {
        let node = PaintNode::Shadow(
            Shadow::new(PaintRect::new(0, 0, 16, 16), PaintPoint::new(2, 1), 4, 2, WHITE)
                .with_radius(5)
                .with_inset(inset),
        );
        let reference = render(full, &node, &[]);
        let cropped = render(crop, &node, &[]);
        for y in 0..crop.height {
            for x in 0..crop.width {
                assert_eq!(
                    pixel(&cropped, x, y),
                    pixel(&reference, x + 6, y + 6),
                    "inset={inset}, ({x},{y})"
                );
            }
        }
    }
}

#[test]
fn nested_rounded_scopes_contain_scrolled_content_on_any_backdrop() {
    let bounds = PaintRect::new(0, 0, 16, 16);
    let clips = [
        PaintClip::rounded_rect(PaintRect::new(1, 1, 10, 14), 4),
        PaintClip::rounded_rect(PaintRect::new(3, 3, 10, 10), 4),
    ];
    for backdrop in [PaintColor::rgb(0, 0, 0), WHITE, PaintColor::rgba(0, 0, 255, 128)] {
        let mut canvas = RasterCanvas::new(bounds).expect("canvas");
        canvas.draw(&PaintNode::rect(bounds, backdrop), None).expect("backdrop");
        let mask = clip_mask(bounds, clips.iter().map(RasterClipShape::Paint)).expect("mask");
        canvas
            .draw(
                &PaintNode::rect(PaintRect::new(-4, -6, 24, 24), PaintColor::rgb(255, 0, 0)),
                mask.as_ref(),
            )
            .expect("scrolled child");
        let surface = canvas.into_surface().expect("surface").expect("visible");
        assert_eq!(
            pixel(&surface, 2, 8),
            [backdrop.red, backdrop.green, backdrop.blue, backdrop.alpha]
        );
        assert_eq!(
            pixel(&surface, 12, 8),
            [backdrop.red, backdrop.green, backdrop.blue, backdrop.alpha]
        );
        assert_eq!(pixel(&surface, 8, 8), [255, 0, 0, 255]);
        let edge = pixel(&surface, 4, 3);
        assert!(edge[0] > 0 && edge[3] >= backdrop.alpha, "{edge:?}");
        if backdrop.alpha == 255 {
            assert_eq!(edge[3], 255);
        } else {
            assert!(edge[3] > 128 && edge[3] < 200, "{edge:?}");
        }
    }
}

#[test]
fn group_opacity_is_applied_once_to_overlapping_children() {
    let bounds = PaintRect::new(0, 0, 8, 8);
    let mut group = RasterCanvas::new(bounds).expect("group");
    group.draw(&PaintNode::rect(bounds, PaintColor::rgb(255, 0, 0)), None).expect("first");
    group
        .draw(&PaintNode::rect(PaintRect::new(4, 0, 4, 8), PaintColor::rgb(0, 0, 255)), None)
        .expect("second");
    let mut target = RasterCanvas::new(bounds).expect("target");
    target.composite(&group, 128);
    let surface = target.into_surface().expect("surface").expect("visible");
    assert_eq!(pixel(&surface, 1, 1), [255, 0, 0, 128]);
    assert_eq!(pixel(&surface, 5, 1), [0, 0, 255, 128]);
}

/// Premultiplied text pixels with every alpha from transparent to opaque.
fn glyph_image(width: u32, height: u32) -> crate::RasterText {
    let rgba = (0..width * height)
        .flat_map(|index| {
            let alpha = u8::try_from(index * 37 % 256).expect("a byte");
            let channel =
                |scale: u32| u8::try_from(u32::from(alpha) * scale / 255).expect("a byte");
            [channel(200), channel(90), channel(30), alpha]
        })
        .collect();
    crate::RasterText { origin_x: 0, origin_y: 0, width, height, rgba }
}

fn full_mask(width: u32, height: u32) -> Mask {
    let mut mask = Mask::new(width, height).expect("mask");
    let path = PathBuilder::from_rect(
        Rect::from_xywh(
            0.0,
            0.0,
            f32::from(u8::try_from(width).expect("small")),
            f32::from(u8::try_from(height).expect("small")),
        )
        .expect("rect"),
    );
    mask.fill_path(&path, FillRule::Winding, false, Transform::identity());
    mask
}

#[test]
fn text_copied_onto_an_empty_canvas_is_what_blending_it_gives_at_every_offset() {
    let text = glyph_image(9, 7);
    let bounds = PaintRect::new(10, 20, 16, 12);
    let mask = full_mask(16, 12);
    for (x, y) in [(10, 20), (13, 22), (-4, 5), (30, 20), (16, 28), (18, 31), (4, 11)] {
        let mut copied = RasterCanvas::new(bounds).expect("canvas");
        copied.draw_text(&text, x, y, None);
        let mut blended = RasterCanvas::new(bounds).expect("canvas");
        blended.draw_text(&text, x, y, Some(&mask));
        assert_eq!(copied.pixmap.data(), blended.pixmap.data(), "text at ({x}, {y})");
    }
}

#[test]
fn text_over_paint_is_blended_not_copied() {
    let text = glyph_image(6, 6);
    let bounds = PaintRect::new(0, 0, 12, 12);
    let mask = full_mask(12, 12);
    let mut painted = RasterCanvas::new(bounds).expect("canvas");
    painted
        .draw(&PaintNode::rect(PaintRect::new(2, 2, 3, 3), PaintColor::rgb(10, 200, 10)), None)
        .expect("fill");
    let mut reference = RasterCanvas::new(bounds).expect("canvas");
    reference
        .draw(&PaintNode::rect(PaintRect::new(2, 2, 3, 3), PaintColor::rgb(10, 200, 10)), None)
        .expect("fill");
    painted.draw_text(&text, 1, 1, None);
    reference.draw_text(&text, 1, 1, Some(&mask));
    assert_eq!(painted.pixmap.data(), reference.pixmap.data());
    assert_ne!(pixel_at(&painted, 3, 3), [10, 200, 10, 255], "the text shows over the fill");
}

fn pixel_at(canvas: &RasterCanvas, x: usize, y: usize) -> [u8; 4] {
    let at = (y * canvas.pixmap.width() as usize + x) * 4;
    canvas.pixmap.data()[at..at + 4].try_into().expect("RGBA")
}

#[test]
fn a_surface_keeps_opaque_pixels_and_straightens_translucent_ones() {
    let mut canvas = RasterCanvas::new(PaintRect::new(0, 0, 4, 1)).expect("canvas");
    canvas
        .draw(&PaintNode::rect(PaintRect::new(0, 0, 1, 1), PaintColor::rgb(1, 2, 3)), None)
        .expect("opaque");
    canvas
        .draw(
            &PaintNode::rect(PaintRect::new(1, 0, 1, 1), PaintColor::rgba(200, 100, 50, 128)),
            None,
        )
        .expect("translucent");
    let surface = canvas.into_surface().expect("surface").expect("visible");
    assert_eq!(pixel(&surface, 0, 0), [1, 2, 3, 255]);
    let [red, green, blue, alpha] = pixel(&surface, 1, 0);
    assert_eq!(alpha, 128);
    assert!(red.abs_diff(200) <= 2 && green.abs_diff(100) <= 2 && blue.abs_diff(50) <= 2);
    assert_eq!(pixel(&surface, 2, 0), [0; 4]);
}

#[test]
fn a_dashed_side_leaves_gaps_and_a_double_ring_keeps_its_middle_clear() {
    let bounds = PaintRect::new(0, 0, 16, 16);
    let dashed = RoundedRect::new(PaintRect::new(0, 0, 16, 1), 0, WHITE)
        .with_line_style(sytui_engine_paint::BorderLineStyle::Dashed);
    let surface = render(bounds, &PaintNode::RoundedRect(dashed), &[]);
    let row: Vec<bool> = (0..8).map(|x| pixel(&surface, x, 0)[3] > 0).collect();
    assert_eq!(row, [true, true, true, false, false, false, true, true]);

    let double = RoundedRect::new(bounds, 0, WHITE)
        .with_stroke(3)
        .with_line_style(sytui_engine_paint::BorderLineStyle::Double);
    let surface = render(bounds, &PaintNode::RoundedRect(double), &[]);
    let column: Vec<u8> = (0..4).map(|x| pixel(&surface, x, 8)[3]).collect();
    assert_eq!(column, [255, 0, 255, 0]);
}

#[test]
fn a_dashed_rounded_ring_is_cut_into_dashes_along_its_curve() {
    let bounds = PaintRect::new(0, 0, 40, 40);
    let ring = RoundedRect::new(bounds, 20, WHITE)
        .with_stroke(2)
        .with_line_style(sytui_engine_paint::BorderLineStyle::Dashed);
    let surface = render(bounds, &PaintNode::RoundedRect(ring), &[]);
    // Once round the stroke's centre line, radius 19 about the middle of the box.
    let around: Vec<bool> = (0..360_u16)
        .map(|degree| {
            let (sin, cos) = f32::from(degree).to_radians().sin_cos();
            let at = |value: f32| u32::saturating_from(19.0_f32.mul_add(value, 20.0).floor());
            pixel(&surface, at(cos), at(sin))[3] > 128
        })
        .collect();
    let dashes = (0..360).filter(|&at| around[at] && !around[(at + 359) % 360]).count();
    assert!(dashes >= 6, "{dashes} dashes");
    assert_eq!(pixel(&surface, 20, 20), [0; 4]);
}

#[test]
fn an_uneven_rounded_border_curves_along_its_inner_edge_too() {
    let bounds = PaintRect::new(0, 0, 20, 20);
    let ring = RoundedRect::new(bounds, 8, WHITE).with_side_widths([1, 1, 1, 4]);
    let surface = render(bounds, &PaintNode::RoundedRect(ring), &[]);
    assert_eq!(pixel(&surface, 2, 10)[3], 255, "the wide side");
    assert_eq!(pixel(&surface, 10, 10)[3], 0, "the middle");
    // Inside the wide side's inner edge, but beyond the square corner the sides would leave.
    assert_eq!(pixel(&surface, 4, 2)[3], 255);
}
