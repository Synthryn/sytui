use sytui_terminal::KittyImageColorSpace;

use crate::terminal::image_color_space;

#[test]
fn ghostty_on_macos_reads_image_samples_as_display_p3_unless_declared_otherwise() {
    assert_eq!(
        image_color_space(None, Some("ghostty"), None, true),
        KittyImageColorSpace::DisplayP3
    );
    assert_eq!(image_color_space(None, Some("ghostty"), None, false), KittyImageColorSpace::Srgb);
    assert_eq!(image_color_space(None, Some("kitty"), None, true), KittyImageColorSpace::Srgb);
    assert_eq!(image_color_space(None, None, None, true), KittyImageColorSpace::Srgb);
    assert_eq!(
        image_color_space(Some("srgb"), Some("ghostty"), None, true),
        KittyImageColorSpace::Srgb
    );
    assert_eq!(
        image_color_space(Some("display-p3"), Some("kitty"), None, false),
        KittyImageColorSpace::DisplayP3
    );
    assert_eq!(
        image_color_space(Some("p3"), Some("ghostty"), None, true),
        KittyImageColorSpace::DisplayP3,
        "an unknown declaration decides nothing"
    );
}

#[test]
fn kitty_blends_images_in_linear_light_unless_a_space_is_declared() {
    let term = Some("xterm-kitty");
    assert_eq!(image_color_space(None, None, term, false), KittyImageColorSpace::SrgbLinearBlend);
    assert_eq!(image_color_space(Some("srgb"), None, term, false), KittyImageColorSpace::Srgb);
}
