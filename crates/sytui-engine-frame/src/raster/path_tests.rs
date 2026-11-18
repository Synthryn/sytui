use super::*;
use crate::{Path, PathCap, PathCommand as C, PathFillRule, PathJoin};
use sytui_engine_paint::{PathFill, PathStroke};

const WHITE: PaintColor = PaintColor::rgb(255, 255, 255);
fn shape(commands: Vec<C>) -> Path {
    let mut path = Path::new(PaintRect::new(0, 0, 16, 16), commands);
    path.fill = Some(PathFill { color: WHITE, rule: PathFillRule::NonZero });
    path
}
fn square(low: i32, high: i32) -> Vec<C> {
    vec![
        C::MoveTo(low, low),
        C::LineTo(high, low),
        C::LineTo(high, high),
        C::LineTo(low, high),
        C::Close,
    ]
}
fn draw(path: Path, clips: &[PaintClip]) -> RgbaSurface {
    let bounds = PaintRect::new(0, 0, 16, 16);
    let mut canvas = RasterCanvas::new(bounds).expect("canvas");
    let mask = clip_mask(bounds, clips.iter().map(RasterClipShape::Paint)).expect("mask");
    canvas.draw(&PaintNode::Path(path), mask.as_ref()).expect("draw");
    canvas.into_surface().expect("surface").expect("ink")
}
fn alpha(surface: &RgbaSurface, x: usize, y: usize) -> u8 {
    surface.data()[(y * 16 + x) * 4 + 3]
}
fn stroke(commands: Vec<C>, cap: PathCap) -> Path {
    let mut path = shape(commands);
    path.fill = None;
    path.stroke = Some(PathStroke {
        color: WHITE,
        width: 512,
        cap,
        join: PathJoin::Miter,
        miter_limit: 1024,
    });
    path
}
#[test]
fn rectangle_has_half_pixel_coverage_and_translated_origin() {
    let mut path = shape(square(128, 1664)); // [0.5,6.5]^2
    path.bounds = PaintRect::new(2, 2, 10, 10);
    let surface = draw(path, &[]);
    assert_eq!(alpha(&surface, 4, 4), 255);
    assert_eq!(alpha(&surface, 1, 4), 0);
    assert!((120..=136).contains(&alpha(&surface, 2, 4)));
    assert!((56..=72).contains(&alpha(&surface, 2, 2)));
    assert_eq!(alpha(&surface, 9, 4), 0);
}
#[test]
fn triangle_centroid_is_inside_and_outside_corner_is_empty() {
    let path =
        shape(vec![C::MoveTo(256, 256), C::LineTo(3328, 256), C::LineTo(256, 3328), C::Close]);
    let surface = draw(path, &[]);
    assert_eq!(alpha(&surface, 5, 5), 255); // centroid (5,5)
    assert_eq!(alpha(&surface, 12, 12), 0);
}
#[test]
fn quadratic_and_cubic_strokes_follow_curves_not_control_polygon() {
    // Q(.5)=(8,8); C(.5)=(8,11). Control points lie far from curves.
    for (command, y, control_x, control_y) in [
        (C::QuadTo(2048, 3840, 3840, 256), 8, 8, 14),
        (C::CubicTo(256, 3840, 3840, 3840, 3840, 256), 11, 1, 14),
    ] {
        let surface = draw(stroke(vec![C::MoveTo(256, 256), command], PathCap::Butt), &[]);
        assert!(alpha(&surface, 8, y) > 100);
        assert_eq!(alpha(&surface, control_x, control_y), 0);
    }
}
#[test]
fn caps_extend_by_half_width_and_stroke_width_is_centered() {
    let line = vec![C::MoveTo(1024, 2048), C::LineTo(2560, 2048)];
    let butt = draw(stroke(line.clone(), PathCap::Butt), &[]);
    let square = draw(stroke(line.clone(), PathCap::Square), &[]);
    let round = draw(stroke(line, PathCap::Round), &[]);
    assert_eq!(alpha(&butt, 3, 8), 0);
    assert_eq!(alpha(&square, 3, 8), 255);
    assert!(alpha(&round, 3, 8) > 100);
    assert_eq!(alpha(&square, 2, 8), 0);
    assert_eq!(alpha(&butt, 6, 7), 255);
    assert_eq!(alpha(&butt, 6, 6), 0);
    assert_eq!(alpha(&butt, 6, 9), 0);
}
#[test]
fn nested_contours_distinguish_evenodd_and_nonzero() {
    let mut commands = square(256, 3840);
    commands.extend(square(1024, 3072)); // same winding
    let path = shape(commands);
    let nonzero = draw(path.clone(), &[]);
    let mut evenodd = path;
    evenodd.fill.as_mut().expect("fill").rule = PathFillRule::EvenOdd;
    let evenodd = draw(evenodd, &[]);
    assert_eq!(alpha(&nonzero, 8, 8), 255);
    assert_eq!(alpha(&evenodd, 8, 8), 0);
    assert_eq!(alpha(&evenodd, 2, 8), 255);
}
#[test]
fn rounded_scope_and_group_opacity_apply_to_vector_ink() {
    let path = shape(square(0, 4096));
    let clipped = draw(path.clone(), &[PaintClip::rounded_rect(PaintRect::new(0, 0, 16, 16), 8)]);
    assert_eq!(alpha(&clipped, 0, 0), 0);
    assert_eq!(alpha(&clipped, 8, 8), 255);
    let bounds = PaintRect::new(0, 0, 16, 16);
    let mut layer = RasterCanvas::new(bounds).expect("layer");
    layer.draw(&PaintNode::Path(path.clone()), None).expect("draw");
    layer.draw(&PaintNode::Path(path), None).expect("overlap");
    let mut canvas = RasterCanvas::new(bounds).expect("canvas");
    canvas.composite(&layer, 128);
    let surface = canvas.into_surface().expect("surface").expect("ink");
    assert_eq!(alpha(&surface, 8, 8), 128); // opacity once, not twice (192)
}
#[test]
fn reserved_box_clips_stroke_ink() {
    let mut path = stroke(vec![C::MoveTo(0, 1024), C::LineTo(2048, 1024)], PathCap::Square);
    path.bounds = PaintRect::new(4, 4, 4, 8);
    let surface = draw(path, &[]);
    assert_eq!(alpha(&surface, 3, 8), 0);
    assert_eq!(alpha(&surface, 4, 8), 255);
    assert_eq!(alpha(&surface, 8, 8), 0);
}
