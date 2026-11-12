use sytui_terminal::KittyImageColorSpace;

use crate::terminal::image_color_space;

#[test]
fn ghostty_on_macos_reads_image_samples_as_display_p3_unless_declared_otherwise() {
    assert_eq!(image_color_space(None, Some("ghostty"), true), KittyImageColorSpace::DisplayP3);
    assert_eq!(image_color_space(None, Some("ghostty"), false), KittyImageColorSpace::Srgb);
    assert_eq!(image_color_space(None, Some("kitty"), true), KittyImageColorSpace::Srgb);
    assert_eq!(image_color_space(None, None, true), KittyImageColorSpace::Srgb);
    assert_eq!(image_color_space(Some("srgb"), Some("ghostty"), true), KittyImageColorSpace::Srgb);
    assert_eq!(
        image_color_space(Some("display-p3"), Some("kitty"), false),
        KittyImageColorSpace::DisplayP3
    );
    assert_eq!(
        image_color_space(Some("p3"), Some("ghostty"), true),
        KittyImageColorSpace::DisplayP3,
        "an unknown declaration decides nothing"
    );
}
