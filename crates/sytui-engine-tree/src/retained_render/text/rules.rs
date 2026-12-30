//! The underline and strike-through under pixel glyphs, as the cells would have drawn them.

use sytui_engine_core::SaturatingFrom;
use tiny_skia::Mask;

use super::{TextPaint, fill_run_cells};
use crate::{FramePipelineError, RasterCanvas, ShapedText, UnderlineStyle};

/// The lines pixel text carries.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) struct Rules {
    pub(super) underline: Option<UnderlineStyle>,
    pub(super) strikethrough: bool,
}

impl Rules {
    fn thickness(device_scale: f32) -> i64 {
        i64::saturating_from(device_scale.round()).max(1)
    }

    /// Rows from the baseline to the top of the underline.
    fn drop(device_scale: f32) -> i64 {
        i64::saturating_from((device_scale * 1.5).round()).max(1)
    }

    /// Rows from the baseline to the end of the underline, if there is one.
    pub(super) fn depth(self, device_scale: f32) -> Option<i64> {
        let bars = match self.underline? {
            UnderlineStyle::Double | UnderlineStyle::Wavy => 3,
            UnderlineStyle::Solid | UnderlineStyle::Dotted | UnderlineStyle::Dashed => 1,
        };
        Some(Self::drop(device_scale) + bars * Self::thickness(device_scale))
    }
}

/// `baseline` is the glyph baseline row and `left`, `across` the span of the run.
pub(super) fn draw_rules(
    canvas: &mut RasterCanvas,
    paint: &TextPaint,
    shaped: &ShapedText,
    device_scale: f32,
    (left, baseline, across): (i64, i64, i64),
    mask: Option<&Mask>,
) -> Result<(), FramePipelineError> {
    let thickness = Rules::thickness(device_scale);
    if paint.rules.strikethrough {
        let above = i64::saturating_from(shaped.ascent() * device_scale * 0.3);
        fill_run_cells(canvas, paint.color, (left, baseline - above, across, thickness), mask)?;
    }
    let Some(style) = paint.rules.underline else { return Ok(()) };
    let top = baseline + Rules::drop(device_scale);
    for (x, y, width) in marks(style, (left, across), thickness) {
        fill_run_cells(canvas, paint.color, (x, top + y, width, thickness), mask)?;
    }
    Ok(())
}

/// The bars an underline of `thickness` consists of: left edge, distance below its top, width.
/// The pattern starts at a fixed pixel of the surface, so neighbouring runs continue it.
fn marks(
    style: UnderlineStyle,
    (left, across): (i64, i64),
    thickness: i64,
) -> Vec<(i64, i64, i64)> {
    // The pattern repeats every `period` steps of this length.
    let (step, period) = match style {
        UnderlineStyle::Solid => return vec![(left, 0, across)],
        UnderlineStyle::Double => return vec![(left, 0, across), (left, 2 * thickness, across)],
        UnderlineStyle::Dotted => (thickness, 2),
        UnderlineStyle::Dashed => (3 * thickness, 2),
        UnderlineStyle::Wavy => (thickness, 4),
    };
    let end = left + across;
    let mut index = left.div_euclid(step);
    let mut marks = Vec::new();
    while index * step < end {
        let slot = index.rem_euclid(period);
        // A wave goes two steps down and two back up; dots and dashes skip every other step.
        let down = match style {
            UnderlineStyle::Wavy => Some(2 - (slot - 2).abs()),
            _ => (slot == 0).then_some(0),
        };
        if let Some(down) = down {
            let (from, to) = ((index * step).max(left), ((index + 1) * step).min(end));
            marks.push((from, down * thickness, to - from));
        }
        index += 1;
    }
    marks
}

#[cfg(test)]
mod tests {
    use super::{UnderlineStyle, marks};

    #[test]
    fn an_underline_split_into_runs_shows_the_same_pattern() {
        for style in [
            UnderlineStyle::Solid,
            UnderlineStyle::Double,
            UnderlineStyle::Wavy,
            UnderlineStyle::Dotted,
            UnderlineStyle::Dashed,
        ] {
            let pixels = |runs: &[(i64, i64)]| {
                let mut pixels: Vec<(i64, i64)> = runs
                    .iter()
                    .flat_map(|run| marks(style, *run, 2))
                    .flat_map(|(x, y, width)| (x..x + width).map(move |x| (x, y)))
                    .collect();
                pixels.sort_unstable();
                pixels
            };
            let whole = pixels(&[(5, 40)]);
            assert_eq!(whole, pixels(&[(5, 13), (18, 27)]), "{style:?}");
            assert!(whole.iter().all(|(x, _)| (5..45).contains(x)), "{style:?}");
        }
    }
}
