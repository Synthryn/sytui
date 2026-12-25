use tiny_skia::{FillRule, Mask, PathBuilder, Transform};
fn rr(b: &mut PathBuilder, x: f32, y: f32, w: f32, h: f32, r: f32) {
    let k = r * 0.552_284_8;
    let (l, t, rt, bt) = (x, y, x + w, y + h);
    b.move_to(l + r, t);
    b.line_to(rt - r, t);
    b.cubic_to(rt - r + k, t, rt, t + r - k, rt, t + r);
    b.line_to(rt, bt - r);
    b.cubic_to(rt, bt - r + k, rt - r + k, bt, rt - r, bt);
    b.line_to(l + r, bt);
    b.cubic_to(l + r - k, bt, l, bt - r + k, l, bt - r);
    b.line_to(l, t + r);
    b.cubic_to(l, t + r - k, l + r - k, t, l + r, t);
    b.close();
}
#[test]
fn dump() {
    for (name, inner) in [("outer", false), ("ring", true)] {
        let mut b = PathBuilder::new();
        rr(&mut b, 0.0, 0.0, 32.0, 32.0, 8.0);
        if inner {
            rr(&mut b, 1.0, 1.0, 30.0, 30.0, 7.0);
        }
        let mut m = Mask::new(32, 32).unwrap();
        m.fill_path(&b.finish().unwrap(), FillRule::EvenOdd, true, Transform::identity());
        for y in 0..9 {
            println!("{name} {:?}", &m.data()[y * 32..y * 32 + 9]);
        }
    }
}
