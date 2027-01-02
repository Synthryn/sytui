//! Converts a node's layout values to the solver's style types.

use super::{
    AlignContent, AlignItems, Dimension, GridPlacement, JustifyContent, LayoutAlign,
    LayoutAspectRatio, LayoutContentSize, LayoutGridBound, LayoutGridLine, LayoutGridTrack,
    LayoutInset, LayoutJustify, LayoutLength, LayoutOverflow, LengthPercentage,
    LengthPercentageAuto, MaxTrackSizingFunction, MinTrackSizingFunction, Overflow,
    PERCENT_BASIS_POINTS_PER_HUNDRED, TaffyGridLine, TrackSizingFunction,
};

#[expect(
    clippy::cast_possible_truncation,
    reason = "Layout values are bounded by the admitted dimension limits and rounded first."
)]
pub(super) fn cells(value: f32) -> i64 {
    value.round() as i64
}

/// How many parts of a cell exact places are added up in. Thirds and the like come out as whole
/// numbers again where they add up to one.
pub(crate) const PARTS: i64 = 1024;

/// `value` cells in [`PARTS`] of a cell.
pub(super) fn parts(value: f32) -> i64 {
    cells(value * 1024.0)
}

#[expect(
    clippy::cast_precision_loss,
    reason = "Admitted cell counts are far below the exact f32 integer range."
)]
pub(super) fn float(value: u32) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_precision_loss,
    reason = "Admitted signed cell counts are far below the exact f32 integer range."
)]
fn signed(value: i32) -> f32 {
    value as f32
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "Negative and fractional space is clamped before conversion."
)]
pub(super) fn columns(value: f32) -> usize {
    value.max(0.0).round() as usize
}

pub(super) fn length(value: u32) -> LengthPercentage {
    LengthPercentage::length(float(value))
}

fn percent(basis_points: u32) -> f32 {
    float(basis_points) / float(PERCENT_BASIS_POINTS_PER_HUNDRED)
}

pub(super) fn dimension(value: LayoutLength) -> Dimension {
    match value {
        LayoutLength::Fixed(cells) => Dimension::length(float(cells)),
        LayoutLength::Percent(points) => Dimension::percent(percent(points)),
        LayoutLength::Auto | LayoutLength::Flex { .. } => Dimension::auto(),
    }
}

/// `length`, unless the property names a content size.
pub(super) fn content_dimension(
    length: LayoutLength,
    content: Option<LayoutContentSize>,
) -> Dimension {
    match content {
        Some(LayoutContentSize::Min) => Dimension::min_content(),
        Some(LayoutContentSize::Max) => Dimension::max_content(),
        Some(LayoutContentSize::Fit) => Dimension::fit_content(),
        None => dimension(length),
    }
}

#[expect(
    clippy::cast_precision_loss,
    clippy::cast_possible_truncation,
    reason = "A ratio of two bounded terms is only used as an f32 factor."
)]
pub(super) fn aspect_ratio(value: LayoutAspectRatio) -> f32 {
    (value.width as f64 / value.height as f64) as f32
}

pub(super) fn bound(cells: Option<u32>, percent_points: Option<u32>) -> LengthPercentageAuto {
    if let Some(points) = percent_points {
        return LengthPercentageAuto::percent(percent(points));
    }
    cells
        .map_or_else(LengthPercentageAuto::auto, |cells| LengthPercentageAuto::length(float(cells)))
}

pub(super) fn inset(value: LayoutInset) -> LengthPercentageAuto {
    match value {
        LayoutInset::Unset | LayoutInset::Auto => LengthPercentageAuto::auto(),
        LayoutInset::Fixed(cells) => LengthPercentageAuto::length(float(cells)),
        LayoutInset::Percent(points) => {
            LengthPercentageAuto::percent(signed(points) / float(PERCENT_BASIS_POINTS_PER_HUNDRED))
        }
        LayoutInset::Signed(cells) => LengthPercentageAuto::length(signed(cells)),
    }
}

pub(super) fn margin(fixed: i32, auto: bool) -> LengthPercentageAuto {
    if auto { LengthPercentageAuto::auto() } else { LengthPercentageAuto::length(signed(fixed)) }
}

pub(super) fn overflow(value: LayoutOverflow) -> Overflow {
    match value {
        LayoutOverflow::Visible => Overflow::Visible,
        LayoutOverflow::Clip => Overflow::Clip,
        LayoutOverflow::Hidden => Overflow::Hidden,
        LayoutOverflow::Scroll => Overflow::Scroll,
    }
}

pub(super) fn item_alignment(value: LayoutAlign) -> AlignItems {
    match value {
        LayoutAlign::Start => AlignItems::FLEX_START,
        LayoutAlign::Center => AlignItems::CENTER,
        LayoutAlign::End => AlignItems::FLEX_END,
        LayoutAlign::SafeCenter => AlignItems::SAFE_CENTER,
        LayoutAlign::SafeEnd => AlignItems::SAFE_FLEX_END,
        LayoutAlign::Baseline => AlignItems::BASELINE,
        LayoutAlign::Stretch
        | LayoutAlign::SpaceBetween
        | LayoutAlign::SpaceAround
        | LayoutAlign::SpaceEvenly => AlignItems::STRETCH,
    }
}

pub(super) fn content_alignment(value: LayoutAlign) -> AlignContent {
    match value {
        LayoutAlign::Start | LayoutAlign::Baseline => AlignContent::FLEX_START,
        LayoutAlign::Center => AlignContent::CENTER,
        LayoutAlign::End => AlignContent::FLEX_END,
        LayoutAlign::SafeCenter => AlignContent::SAFE_CENTER,
        LayoutAlign::SafeEnd => AlignContent::SAFE_FLEX_END,
        LayoutAlign::Stretch => AlignContent::STRETCH,
        LayoutAlign::SpaceBetween => AlignContent::SPACE_BETWEEN,
        LayoutAlign::SpaceAround => AlignContent::SPACE_AROUND,
        LayoutAlign::SpaceEvenly => AlignContent::SPACE_EVENLY,
    }
}

pub(super) fn justification(value: LayoutJustify) -> JustifyContent {
    match value {
        LayoutJustify::Start => JustifyContent::FLEX_START,
        LayoutJustify::Center => JustifyContent::CENTER,
        LayoutJustify::End => JustifyContent::FLEX_END,
        LayoutJustify::SpaceBetween => JustifyContent::SPACE_BETWEEN,
        LayoutJustify::SpaceAround => JustifyContent::SPACE_AROUND,
        LayoutJustify::SpaceEvenly => JustifyContent::SPACE_EVENLY,
        LayoutJustify::SafeCenter => JustifyContent::SAFE_CENTER,
        LayoutJustify::SafeEnd => JustifyContent::SAFE_FLEX_END,
        LayoutJustify::Stretch => JustifyContent::STRETCH,
    }
}

fn track_min(bound: LayoutGridBound) -> MinTrackSizingFunction {
    match bound {
        LayoutGridBound::Auto
        | LayoutGridBound::Fr(_)
        | LayoutGridBound::FitContent(_)
        | LayoutGridBound::FitContentPercent(_) => MinTrackSizingFunction::auto(),
        LayoutGridBound::MinContent => MinTrackSizingFunction::min_content(),
        LayoutGridBound::MaxContent => MinTrackSizingFunction::max_content(),
        LayoutGridBound::Fixed(cells) => MinTrackSizingFunction::length(float(cells)),
        LayoutGridBound::Percent(points) => MinTrackSizingFunction::percent(percent(points)),
    }
}

fn track_max(bound: LayoutGridBound) -> MaxTrackSizingFunction {
    match bound {
        LayoutGridBound::Auto => MaxTrackSizingFunction::auto(),
        LayoutGridBound::MinContent => MaxTrackSizingFunction::min_content(),
        LayoutGridBound::MaxContent => MaxTrackSizingFunction::max_content(),
        LayoutGridBound::Fixed(cells) => MaxTrackSizingFunction::length(float(cells)),
        LayoutGridBound::Percent(points) => MaxTrackSizingFunction::percent(percent(points)),
        LayoutGridBound::FitContent(cells) => MaxTrackSizingFunction::fit_content_px(float(cells)),
        LayoutGridBound::FitContentPercent(points) => {
            MaxTrackSizingFunction::fit_content_percent(percent(points))
        }
        LayoutGridBound::Fr(milli) => MaxTrackSizingFunction::fr(float(milli) / 1000.0),
    }
}

pub(super) fn track(track: LayoutGridTrack) -> TrackSizingFunction {
    TrackSizingFunction { min: track_min(track.min), max: track_max(track.max) }
}

pub(super) fn placement(line: &LayoutGridLine) -> GridPlacement {
    match line {
        LayoutGridLine::Auto => GridPlacement::Auto,
        &LayoutGridLine::Line(index) => {
            GridPlacement::from_line_index(i16::try_from(index).unwrap_or(i16::MAX))
        }
        &LayoutGridLine::Span(count) => {
            GridPlacement::Span(u16::try_from(count).unwrap_or(u16::MAX))
        }
        LayoutGridLine::Named(name, index) => GridPlacement::NamedLine(
            name.as_ref().into(),
            i16::try_from(*index).unwrap_or(i16::MAX),
        ),
        &LayoutGridLine::NamedSpan(ref name, count) => {
            GridPlacement::NamedSpan(name.as_ref().into(), u16::try_from(count).unwrap_or(u16::MAX))
        }
    }
}

pub(super) fn root_dimension(
    length: LayoutLength,
    content: Option<LayoutContentSize>,
    viewport: u32,
) -> Dimension {
    match length {
        LayoutLength::Auto | LayoutLength::Flex { .. } if content.is_none() => {
            Dimension::length(float(viewport))
        }
        other => content_dimension(other, content),
    }
}
