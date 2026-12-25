//! The color space a terminal shows uploaded image samples in.
//!
//! Cell colors and image pixels must agree, because a rounded box is cells
//! with image corners. A terminal that displays image samples as Display P3
//! while its cells are sRGB shifts every image color; uploading the Display P3
//! encoding of the same colors cancels the shift.

use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::LazyLock;

/// How the terminal interprets the RGB samples of an uploaded image.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum KittyImageColorSpace {
    /// Samples are shown as sent, like cell colors.
    #[default]
    Srgb,
    /// Samples are read as Display P3 while cell colors are sRGB.
    DisplayP3,
    /// Samples are shown as sent, but translucent images are blended in linear light (Kitty),
    /// so a shadow needs a lower alpha to darken as much as a browser darkens.
    SrgbLinearBlend,
}

/// Linear sRGB to linear Display P3 (both D65).
const SRGB_TO_DISPLAY_P3: [[f32; 3]; 3] =
    [[0.822_462, 0.177_538, 0.0], [0.033_194, 0.966_806, 0.0], [0.017_083, 0.072_397, 0.910_52]];

/// Linear light for each encoded sRGB sample.
static LINEAR: LazyLock<[f32; 256]> = LazyLock::new(|| {
    let mut table = [0.0; 256];
    for (value, slot) in (0_u8..=255).zip(table.iter_mut()) {
        let encoded = f32::from(value) / 255.0;
        *slot = if encoded <= 0.040_45 {
            encoded / 12.92
        } else {
            ((encoded + 0.055) / 1.055).powf(2.4)
        };
    }
    table
});

/// The sRGB transfer function, which Display P3 shares.
#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the encoded sample is clamped to 0..=255 before the cast"
)]
fn encode_sample(linear: f32) -> u8 {
    let linear = linear.clamp(0.0, 1.0);
    let encoded =
        if linear <= 0.003_130_8 { linear * 12.92 } else { 1.055 * linear.powf(1.0 / 2.4) - 0.055 };
    (encoded * 255.0).round().clamp(0.0, 255.0) as u8
}

fn srgb_to_display_p3(rgb: [u8; 3]) -> [u8; 3] {
    let linear = rgb.map(|sample| LINEAR[usize::from(sample)]);
    SRGB_TO_DISPLAY_P3
        .map(|row| encode_sample(row[0] * linear[0] + row[1] * linear[1] + row[2] * linear[2]))
}

/// Give translucent black pixels the alpha with which linear-light blending darkens what is
/// below as much as gamma sRGB blending would with the authored one.
fn correct_shadow_alpha(pixels: &mut [u8]) {
    for pixel in pixels.as_chunks_mut::<4>().0 {
        if pixel[3] != 0 && pixel[3] != u8::MAX && pixel[..3].iter().all(|sample| *sample < 16) {
            let linear = LINEAR[usize::from(u8::MAX - pixel[3])];
            #[expect(
                clippy::cast_possible_truncation,
                clippy::cast_sign_loss,
                reason = "within 0..=255"
            )]
            let alpha = ((1.0 - linear) * 255.0).round() as u8;
            pixel[3] = alpha;
        }
    }
}

/// Convert `pixels` in place. UI surfaces hold few distinct colors: `converted` keeps each
/// one that was already worked out.
fn convert_pixels(converted: &mut HashMap<[u8; 3], [u8; 3]>, pixels: &mut [u8]) {
    for pixel in pixels.as_chunks_mut::<4>().0 {
        let rgb = [pixel[0], pixel[1], pixel[2]];
        let mapped = *converted.entry(rgb).or_insert_with(|| srgb_to_display_p3(rgb));
        pixel[..3].copy_from_slice(&mapped);
    }
}

/// Colors [`KittyImageColorSpace::encode_until`] remembers before it starts over.
const MAX_REMEMBERED_COLORS: usize = 4096;

impl KittyImageColorSpace {
    /// The samples to upload for straight-alpha sRGB `rgba` so the terminal
    /// shows the same colors as its cells do.
    #[must_use]
    pub fn encode(self, rgba: &[u8]) -> Cow<'_, [u8]> {
        if self == Self::Srgb {
            return Cow::Borrowed(rgba);
        }
        let mut output = rgba.to_vec();
        if self == Self::SrgbLinearBlend {
            correct_shadow_alpha(&mut output);
        } else {
            convert_pixels(&mut HashMap::new(), &mut output);
        }
        Cow::Owned(output)
    }

    /// [`Self::encode`] that asks `stop` before every `stride` bytes it converts and gives up
    /// with `None` once it answers yes.
    pub(crate) fn encode_until<'a>(
        self,
        rgba: &'a [u8],
        stride: usize,
        stop: &mut dyn FnMut() -> bool,
    ) -> Option<Cow<'a, [u8]>> {
        if self == Self::Srgb {
            return Some(Cow::Borrowed(rgba));
        }
        let mut converted = HashMap::new();
        let mut output = rgba.to_vec();
        // Whole pixels per stride, so none is split between two.
        for pixels in output.chunks_mut((stride / 4).max(1) * 4) {
            if stop() {
                return None;
            }
            // An image of many colors would grow the table until rehashing it outlasts a
            // stride; such an image gains nothing from remembering them.
            if converted.len() > MAX_REMEMBERED_COLORS {
                converted.clear();
            }
            if self == Self::SrgbLinearBlend {
                correct_shadow_alpha(pixels);
            } else {
                convert_pixels(&mut converted, pixels);
            }
        }
        Some(Cow::Owned(output))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Display P3 samples as an sRGB-referred display shows them: the inverse matrix.
    fn shown(rgb: [u8; 3]) -> [u8; 3] {
        const DISPLAY_P3_TO_SRGB: [[f32; 3]; 3] = [
            [1.224_94, -0.224_94, 0.0],
            [-0.042_057, 1.042_057, 0.0],
            [-0.019_638, -0.078_636, 1.098_274],
        ];
        let linear = rgb.map(|sample| LINEAR[usize::from(sample)]);
        DISPLAY_P3_TO_SRGB
            .map(|row| encode_sample(row[0] * linear[0] + row[1] * linear[1] + row[2] * linear[2]))
    }

    #[test]
    fn srgb_terminals_get_the_samples_unchanged_and_uncopied() {
        let rgba = [30, 58, 138, 255, 1, 2, 3, 4];
        assert!(
            matches!(KittyImageColorSpace::Srgb.encode(&rgba), Cow::Borrowed(same) if same == rgba)
        );
    }

    #[test]
    fn a_display_p3_terminal_shows_the_authored_color_after_encoding() {
        // Colors measured in a terminal that reads image samples as Display P3:
        // unencoded, (30, 58, 138) showed as (19, 59, 143).
        for color in [[30, 58, 138], [21, 128, 61], [161, 98, 7], [127, 29, 29], [244, 244, 245]] {
            let rgba = [color[0], color[1], color[2], 200];
            let encoded = KittyImageColorSpace::DisplayP3.encode(&rgba);
            assert_eq!(encoded[3], 200, "alpha is not a color");
            // Eight-bit samples round twice on the way, most coarsely in the dark end.
            let seen = shown([encoded[0], encoded[1], encoded[2]]);
            for (seen, wanted) in seen.into_iter().zip(color) {
                assert!(seen.abs_diff(wanted) <= 2, "{color:?} shows as {seen} for {wanted}");
            }
        }
        assert_eq!(shown([30, 58, 138]), [19, 59, 143], "the measured shift, reproduced");
    }

    #[test]
    fn linear_blending_gets_less_alpha_for_translucent_black_only() {
        // 10% black over white must read 0.9 of white in the encoded space: linear blending
        // reaches that with alpha 1 - lin(0.9) = 0.21.
        let rgba = [0, 0, 0, 26, 0, 0, 0, 255, 200, 0, 0, 26];
        let encoded = KittyImageColorSpace::SrgbLinearBlend.encode(&rgba);
        assert_eq!([encoded[3], encoded[7], encoded[11]], [55, 255, 26]);
    }

    #[test]
    fn neutral_colors_do_not_shift() {
        for gray in [0, 24, 128, 255] {
            let rgba = [gray, gray, gray, 255];
            let encoded = KittyImageColorSpace::DisplayP3.encode(&rgba);
            assert_eq!(&encoded[..3], &[gray, gray, gray]);
        }
    }

    #[test]
    fn samples_encoded_in_strides_are_the_samples_encoded_whole() {
        let rgba: Vec<u8> =
            (0..40_u8).flat_map(|index| [index * 6, 58, 255 - index, 200]).collect();
        for space in [
            KittyImageColorSpace::Srgb,
            KittyImageColorSpace::DisplayP3,
            KittyImageColorSpace::SrgbLinearBlend,
        ] {
            for stride in [1, 4, 6, 64, 160, 4096] {
                let encoded = space.encode_until(&rgba, stride, &mut || false);
                assert_eq!(encoded, Some(space.encode(&rgba)), "{space:?} in strides of {stride}");
            }
        }
        let mut asked = 0;
        let stopped = KittyImageColorSpace::DisplayP3.encode_until(&rgba, 16, &mut || {
            asked += 1;
            asked == 3
        });
        assert_eq!((stopped, asked), (None, 3), "nothing is converted after the stop");
    }
}
