use crate::raster::RasterCanvas;
use crate::{PaintColor, PaintNode, PaintRect};
#[test]
fn check_mark_raster_has_ink_only_inside_reserved_box() {
    let bounds = PaintRect::new(4, 4, 24, 24);
    let path = crate::icons::path("check", bounds, PaintColor::rgb(20, 80, 160)).expect("icon");
    let mut canvas = RasterCanvas::new(PaintRect::new(0, 0, 32, 32)).expect("canvas");
    canvas.draw(&PaintNode::Path(path), None).expect("draw");
    let surface = canvas.into_surface().expect("surface").expect("ink");
    let mut ink = 0;
    for y in 0..32 {
        for x in 0..32 {
            let alpha = surface.data()[(y * 32 + x) * 4 + 3];
            if (4..28).contains(&x) && (4..28).contains(&y) {
                ink += usize::from(alpha > 0);
            } else {
                assert_eq!(alpha, 0);
            }
        }
    }
    assert!(ink > 30);
}
#[test]
fn every_original_icon_is_valid_and_unknown_names_have_no_artwork() {
    for name in crate::icons::names() {
        crate::icons::path(name, PaintRect::new(0, 0, 24, 24), PaintColor::rgb(1, 2, 3))
            .expect("known")
            .validate()
            .expect("valid");
    }
    assert!(
        crate::icons::path("not-an-icon", PaintRect::new(0, 0, 24, 24), PaintColor::rgb(1, 2, 3))
            .is_none()
    );
}
