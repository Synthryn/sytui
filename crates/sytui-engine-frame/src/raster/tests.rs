use super::*;
use crate::{Gradient, Shadow};
use sytui_engine_paint::RoundedRect;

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
    radii.top_left = 4;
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
