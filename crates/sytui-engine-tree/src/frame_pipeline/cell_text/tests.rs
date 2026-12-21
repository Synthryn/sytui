use super::*;

#[test]
fn overlays_without_a_raised_plane_stay_popovers_and_raised_ones_order_above() {
    assert_eq!(overlay_visual_layer(i32::MIN), VisualLayer::Popover);
    assert_eq!(overlay_visual_layer(0), VisualLayer::Popover);
    assert_eq!(overlay_visual_layer(1), VisualLayer::Popover);
    assert_eq!(overlay_visual_layer(2), VisualLayer::Modal);
    assert_eq!(overlay_visual_layer(3), VisualLayer::System);
}
