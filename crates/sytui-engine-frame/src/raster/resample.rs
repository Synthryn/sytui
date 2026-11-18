//! Lanczos-3 resampling of a cropped image region to its device-pixel size.
//!
//! A 2x2 bilinear lookup reads only four source pixels per output pixel, so a
//! large photograph shown small aliases and a small image shown large looks
//! soft. The separable windowed-sinc kernel below widens its support with the
//! scale (an area filter when shrinking) and runs in premultiplied alpha so a
//! transparent edge never bleeds its colour into its neighbours.

use tiny_skia::Pixmap;

/// Lobes of the Lanczos window: three is the usual balance of sharpness and ringing.
const LOBES: f32 = 3.0;

/// The source pixels one output sample reads, with weights that sum to one.
struct Taps {
    first: usize,
    weights: Vec<f32>,
}

fn lanczos(x: f32) -> f32 {
    if x == 0.0 {
        return 1.0;
    }
    if x.abs() >= LOBES {
        return 0.0;
    }
    let angle = std::f32::consts::PI * x;
    LOBES * angle.sin() * (angle / LOBES).sin() / (angle * angle)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    clippy::cast_precision_loss,
    reason = "indices and extents are bounded by the 4096 px image admission limit, far inside f32's exact integer range"
)]
fn taps(source: usize, target: usize) -> Vec<Taps> {
    let scale = source as f32 / target as f32;
    let filter_scale = scale.max(1.0);
    let support = LOBES * filter_scale;
    (0..target)
        .map(|index| {
            let center = (index as f32 + 0.5) * scale;
            let first = (center - support).floor().max(0.0) as usize;
            let end = ((center + support).ceil().max(0.0) as usize).min(source);
            let first = first.min(end.saturating_sub(1));
            let mut weights: Vec<f32> = (first..end)
                .map(|at| lanczos(((at as f32 + 0.5) - center) / filter_scale))
                .collect();
            let sum: f32 = weights.iter().sum();
            if sum.abs() < 1e-6 {
                // A degenerate window falls back to the nearest source pixel.
                let nearest = (center.floor().max(0.0) as usize).min(source.saturating_sub(1));
                return Taps { first: nearest, weights: vec![1.0] };
            }
            for weight in &mut weights {
                *weight /= sum;
            }
            Taps { first, weights }
        })
        .collect()
}

/// The region of a straight-alpha RGBA8 image to resample.
pub(super) struct Source<'a> {
    pub(super) rgba: &'a [u8],
    pub(super) width: usize,
    pub(super) height: usize,
    pub(super) crop: (usize, usize, usize, usize),
}

/// Whether the crop lies inside a well-formed `source` and the target has pixels.
fn admits(source: &Source<'_>, width: usize, height: usize) -> Option<()> {
    let (crop_x, crop_y, crop_width, crop_height) = source.crop;
    (width != 0
        && height != 0
        && crop_width != 0
        && crop_height != 0
        && crop_x.checked_add(crop_width)? <= source.width
        && crop_y.checked_add(crop_height)? <= source.height
        && source.rgba.len() >= source.width.checked_mul(source.height)?.checked_mul(4)?)
    .then_some(())
}

/// Resample the crop of `source` to `width` x `height` pixels by taking the nearest source
/// pixel (`image-rendering: pixelated`): no blending, so every output pixel is a source pixel.
///
/// `None` when the crop leaves the image, the buffer is short, or a size is zero.
pub(super) fn nearest(source: &Source<'_>, width: usize, height: usize) -> Option<Pixmap> {
    admits(source, width, height)?;
    let (crop_x, crop_y, crop_width, crop_height) = source.crop;
    let mut pixmap = Pixmap::new(u32::try_from(width).ok()?, u32::try_from(height).ok()?)?;
    for (row, out_row) in pixmap.pixels_mut().chunks_exact_mut(width).enumerate() {
        let y = crop_y + row * crop_height / height;
        for (column, out) in out_row.iter_mut().enumerate() {
            let x = crop_x + column * crop_width / width;
            let at = (y * source.width + x) * 4;
            let [red, green, blue, alpha] =
                *source.rgba.get(at..at + 4)?.as_chunks::<4>().0.first()?;
            *out = tiny_skia::ColorU8::from_rgba(red, green, blue, alpha).premultiply();
        }
    }
    Some(pixmap)
}

/// Resample the crop of `source` to `width` x `height` premultiplied pixels.
///
/// `None` when the crop leaves the image, the buffer is short, or a size is zero.
pub(super) fn resample(source: &Source<'_>, width: usize, height: usize) -> Option<Pixmap> {
    admits(source, width, height)?;
    let (crop_x, crop_y, crop_width, crop_height) = source.crop;
    let horizontal = taps(crop_width, width);
    // Horizontal pass: premultiplied f32 rows of the cropped height at the target width.
    let mut across = vec![0.0_f32; width.checked_mul(crop_height)?.checked_mul(4)?];
    for (row, out_row) in across.chunks_exact_mut(width * 4).enumerate() {
        let start = ((crop_y + row) * source.width + crop_x) * 4;
        let line = source.rgba.get(start..start + crop_width * 4)?;
        for (taps, out) in horizontal.iter().zip(out_row.as_chunks_mut::<4>().0) {
            let mut sum = [0.0_f32; 4];
            for (weight, pixel) in
                taps.weights.iter().zip(line[taps.first * 4..].as_chunks::<4>().0)
            {
                let alpha = f32::from(pixel[3]) / 255.0;
                sum[0] += weight * f32::from(pixel[0]) / 255.0 * alpha;
                sum[1] += weight * f32::from(pixel[1]) / 255.0 * alpha;
                sum[2] += weight * f32::from(pixel[2]) / 255.0 * alpha;
                sum[3] += weight * alpha;
            }
            out.copy_from_slice(&sum);
        }
    }
    let vertical = taps(crop_height, height);
    let mut pixmap = Pixmap::new(u32::try_from(width).ok()?, u32::try_from(height).ok()?)?;
    for (taps, out_row) in vertical.iter().zip(pixmap.data_mut().chunks_exact_mut(width * 4)) {
        for (column, out) in out_row.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let mut sum = [0.0_f32; 4];
            for (offset, weight) in taps.weights.iter().enumerate() {
                let at = ((taps.first + offset) * width + column) * 4;
                let sample = across.get(at..at + 4)?;
                for (total, value) in sum.iter_mut().zip(sample) {
                    *total += weight * value;
                }
            }
            // The window rings; clamp so premultiplied colour never exceeds its alpha.
            let alpha = sum[3].clamp(0.0, 1.0);
            let alpha_byte = unit_to_byte(alpha);
            for (channel, value) in out.iter_mut().zip(&sum[..3]) {
                *channel = unit_to_byte(value.clamp(0.0, alpha)).min(alpha_byte);
            }
            out[3] = alpha_byte;
        }
    }
    Some(pixmap)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "the value is clamped to 0..=255 before the cast"
)]
fn unit_to_byte(value: f32) -> u8 {
    (value * 255.0).round().clamp(0.0, 255.0) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(width: usize, height: usize, pixel: [u8; 4]) -> Vec<u8> {
        pixel.repeat(width * height)
    }

    fn whole(rgba: &[u8], width: usize, height: usize) -> Source<'_> {
        Source { rgba, width, height, crop: (0, 0, width, height) }
    }

    fn mean_and_deviation(values: impl Iterator<Item = u8>) -> (f32, f32) {
        let values: Vec<f32> = values.map(f32::from).collect();
        let count = f32::from(u16::try_from(values.len()).expect("sample count fits u16"));
        let mean = values.iter().sum::<f32>() / count;
        let variance = values.iter().map(|value| (value - mean).powi(2)).sum::<f32>() / count;
        (mean, variance.sqrt())
    }

    #[test]
    fn a_flat_image_stays_flat_at_any_scale() {
        let rgba = solid(37, 23, [200, 100, 50, 255]);
        for (width, height) in [(9, 5), (37, 23), (90, 61)] {
            let pixmap = resample(&whole(&rgba, 37, 23), width, height).unwrap();
            assert!(
                pixmap.data().as_chunks::<4>().0.iter().all(|pixel| *pixel == [200, 100, 50, 255]),
                "{width}x{height}"
            );
        }
    }

    #[test]
    fn a_pixel_checkerboard_shrinks_to_its_area_average() {
        // One-pixel black and white squares carry no detail at a quarter of the size:
        // an area filter returns mid grey everywhere, bilinear sampling would alias.
        let mut rgba = Vec::new();
        for y in 0..64 {
            for x in 0..64 {
                let value = if (x + y) % 2 == 0 { 255 } else { 0 };
                rgba.extend([value, value, value, 255]);
            }
        }
        let pixmap = resample(&whole(&rgba, 64, 64), 16, 16).unwrap();
        let (mean, deviation) =
            mean_and_deviation(pixmap.data().as_chunks::<4>().0.iter().map(|p| p[0]));
        assert!((mean - 127.5).abs() <= 1.0, "mean {mean}");
        assert!(deviation <= 1.5, "deviation {deviation}");
    }

    #[test]
    fn transparent_pixels_do_not_darken_their_neighbours() {
        // Left half opaque white, right half fully transparent black: premultiplied
        // filtering keeps the edge white where it has coverage.
        let mut rgba = Vec::new();
        for _ in 0..16 {
            for x in 0..32 {
                rgba.extend(if x < 16 { [255, 255, 255, 255] } else { [0, 0, 0, 0] });
            }
        }
        let pixmap = resample(&whole(&rgba, 32, 16), 8, 4).unwrap();
        for pixel in pixmap.data().as_chunks::<4>().0 {
            assert!(pixel[0] <= pixel[3] && pixel[1] <= pixel[3] && pixel[2] <= pixel[3]);
            if pixel[3] > 0 {
                assert_eq!(pixel[0], pixel[3], "colour follows coverage: {pixel:?}");
            }
        }
        let alphas: Vec<u8> =
            pixmap.data().as_chunks::<4>().0.iter().take(8).map(|p| p[3]).collect();
        assert_eq!(alphas.first(), Some(&255));
        assert_eq!(alphas.last(), Some(&0));
    }

    #[test]
    fn upscaling_a_ramp_stays_monotonic_and_rings_less_than_one_source_step() {
        let rgba: Vec<u8> = (0..16_u8)
            .flat_map(|x| {
                let value = 20 + x * 10;
                [value, value, value, 255]
            })
            .collect();
        let pixmap = resample(&whole(&rgba, 16, 1), 64, 1).unwrap();
        let ramp: Vec<u8> = pixmap.data().as_chunks::<4>().0.iter().map(|p| p[0]).collect();
        assert!(ramp.iter().all(|value| (10..=180).contains(value)), "{ramp:?}");
        assert!(ramp.windows(2).all(|pair| pair[0] <= pair[1] + 1), "{ramp:?}");
    }

    /// A 2x2 image of four distinct opaque colours.
    fn quad() -> Vec<u8> {
        [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255], [255, 255, 0, 255]].concat()
    }

    #[test]
    fn nearest_upscaling_replicates_source_pixels_without_blending() {
        let rgba = quad();
        let pixmap = nearest(&whole(&rgba, 2, 2), 6, 4).unwrap();
        let (rows, _) = pixmap.data().as_chunks::<{ 6 * 4 }>();
        let source = |x: usize, y: usize| &rgba[(y * 2 + x) * 4..][..4];
        for (y, row) in rows.iter().enumerate() {
            for (x, pixel) in row.as_chunks::<4>().0.iter().enumerate() {
                assert_eq!(pixel, source(x / 3, y / 2), "({x}, {y})");
            }
        }
        // Lanczos of the same input blends the seam; nearest keeps only the four source colours.
        let smooth = resample(&whole(&rgba, 2, 2), 6, 4).unwrap();
        assert_ne!(smooth.data(), pixmap.data());
    }

    #[test]
    fn nearest_downscaling_picks_one_source_pixel_per_output_pixel() {
        let rgba: Vec<u8> = (0..16_u8).flat_map(|value| [value * 16, 0, 0, 255]).collect();
        let pixmap = nearest(&whole(&rgba, 4, 4), 2, 2).unwrap();
        let reds: Vec<u8> = pixmap.data().as_chunks::<4>().0.iter().map(|pixel| pixel[0]).collect();
        // Output (x, y) reads source (2x, 2y): indices 0, 2, 8 and 10.
        assert_eq!(reds, [0, 32, 128, 160]);
    }

    #[test]
    fn nearest_honours_the_crop_and_refuses_what_resample_refuses() {
        let rgba = quad();
        let source = Source { crop: (1, 1, 1, 1), ..whole(&rgba, 2, 2) };
        let pixmap = nearest(&source, 3, 3).unwrap();
        assert!(pixmap.data().as_chunks::<4>().0.iter().all(|pixel| *pixel == [255, 255, 0, 255]));
        let outside = Source { crop: (1, 1, 2, 2), ..whole(&rgba, 2, 2) };
        assert!(nearest(&outside, 2, 2).is_none());
        assert!(nearest(&whole(&rgba, 2, 2), 0, 2).is_none());
    }

    #[test]
    fn a_crop_resamples_only_its_region() {
        // Left half red, right half blue; the right-half crop is blue only.
        let mut rgba = Vec::new();
        for _ in 0..8 {
            for x in 0..16 {
                rgba.extend(if x < 8 { [255, 0, 0, 255] } else { [0, 0, 255, 255] });
            }
        }
        let source = Source { rgba: &rgba, width: 16, height: 8, crop: (8, 0, 8, 8) };
        let pixmap = resample(&source, 4, 4).unwrap();
        assert!(pixmap.data().as_chunks::<4>().0.iter().all(|pixel| *pixel == [0, 0, 255, 255]));
    }

    #[test]
    fn a_crop_outside_the_image_is_refused() {
        let rgba = solid(4, 4, [1, 2, 3, 255]);
        let source = Source { rgba: &rgba, width: 4, height: 4, crop: (2, 2, 4, 4) };
        assert!(resample(&source, 2, 2).is_none());
    }
}
