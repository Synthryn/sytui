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

/// The Lucide search icon (circle + handle) as `size` px square; one icon unit is `size / 24`.
#[expect(clippy::cast_possible_truncation, reason = "icon coordinates are small")]
fn search_icon(size: i32) -> Path {
    let k = f64::from(size) / 24.0 * 256.0;
    let f = |v: f64| (v * k).round() as i32;
    let arc = |a: [f64; 6]| C::CubicTo(f(a[0]), f(a[1]), f(a[2]), f(a[3]), f(a[4]), f(a[5]));
    let commands = vec![
        C::MoveTo(f(21.), f(21.)),
        C::LineTo(f(16.7), f(16.7)),
        C::MoveTo(f(11.), f(19.)),
        arc([15.418, 19., 19., 15.418, 19., 11.]),
        arc([19., 6.582, 15.418, 3., 11., 3.]),
        arc([6.582, 3., 3., 6.582, 3., 11.]),
        arc([3., 15.418, 6.582, 19., 11., 19.]),
        C::Close,
    ];
    let mut path = stroke(commands, PathCap::Round);
    path.bounds = PaintRect::new(0, 0, size.cast_unsigned(), size.cast_unsigned());
    let s = path.stroke.as_mut().unwrap_or_else(|| unreachable!("stroked path"));
    s.width = f(1.75);
    s.join = PathJoin::Round;
    path
}

/// Distance from a point to the ideal icon: the ring (radius 8 about 11,11) or the handle.
fn icon_distance(px: f64, py: f64, k: f64) -> f64 {
    let ring = ((px - 11. * k).hypot(py - 11. * k) - 8. * k).abs();
    let (ax, ay, bx, by) = (21. * k, 21. * k, 16.7 * k, 16.7 * k);
    let t = (((px - ax) * (bx - ax) + (py - ay) * (by - ay))
        / ((bx - ax).powi(2) + (by - ay).powi(2)))
    .clamp(0., 1.);
    ring.min((px - ax - t * (bx - ax)).hypot(py - ay - t * (by - ay)))
}

#[test]
#[expect(clippy::cast_precision_loss, reason = "pixel indices are small")]
fn a_thin_closed_cubic_ring_stays_on_its_ideal_geometry() {
    // A thin round-joined stroke over a long cubic arc used to bulge past the ring.
    for size in 14..=64_i32 {
        let k = f64::from(size) / 24.;
        let mut canvas =
            RasterCanvas::new(PaintRect::new(0, 0, size.cast_unsigned(), size.cast_unsigned()))
                .unwrap_or_else(|_| unreachable!("canvas"));
        canvas
            .draw(&PaintNode::Path(search_icon(size)), None)
            .unwrap_or_else(|_| unreachable!("draw"));
        let surface = canvas
            .into_surface()
            .unwrap_or_else(|_| unreachable!("surface"))
            .unwrap_or_else(|| unreachable!("ink"));
        let side = usize::try_from(size).unwrap_or_else(|_| unreachable!("size"));
        for (i, px) in surface.data().chunks(4).enumerate() {
            let (x, y) = ((i % side) as f64, (i / side) as f64);
            let ideal = (0..64)
                .filter(|n| {
                    let (sx, sy) = (f64::from(n % 8) + 0.5, f64::from(n / 8) + 0.5);
                    icon_distance(x + sx / 8., y + sy / 8., k) <= 1.75 * k / 2.
                })
                .count() as f64
                / 64.;
            let over = f64::from(px[3]) / 255. - ideal;
            assert!(over < 0.2, "size {size} px ({x},{y}) inks {over:.2} beyond the ideal icon");
        }
    }
}
