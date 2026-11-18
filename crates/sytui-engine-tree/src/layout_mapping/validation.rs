use std::collections::BTreeMap;

use sytui_protocol::PropertyValue;

use crate::{
    LayoutAlign, LayoutAxis, LayoutError, LayoutErrorKind, LayoutInset, LayoutJustify,
    LayoutLength, LayoutOverflow, LayoutPosition, LayoutSize, PERCENT_BASIS_POINTS_PER_HUNDRED,
};
use crate::{
    ResolvedStyleLength, StyleLength, StyleResolutionContext, StyleUnitAxis, StyleUnitErrorKind,
};

use super::lowered::{self, Basis, Resolved};
use super::model::LayoutMapper;
use super::{LayoutMappingError, LayoutMappingErrorKind};

/// One margin side: signed cells, or `auto`.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum MarginSide {
    Cells(i32),
    Auto,
}

impl LayoutMapper {
    pub(super) fn length(
        &self,
        value: &PropertyValue,
        key: &str,
        main_axis: bool,
        context: &StyleResolutionContext,
        containing_available: bool,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        match value {
            PropertyValue::Integer(value) => Ok(LayoutLength::fixed(self.integer(*value, key)?)),
            PropertyValue::Text(value) => {
                let value = value.as_str();
                if value == "auto" {
                    return Ok(LayoutLength::auto());
                }
                if lowered::is_lowered(value) {
                    let resolved = self.lowered(value, key, context, axis, containing_available)?;
                    return match resolved {
                        Resolved::Auto | Resolved::Content => Ok(LayoutLength::auto()),
                        Resolved::Percent(points) if points <= 100_000 => {
                            Ok(LayoutLength::percent(points))
                        }
                        Resolved::Percent(_) => Err(LayoutMappingError::limit(format!(
                            "style {key:?} percentage exceeds 100000 basis points"
                        ))),
                        Resolved::Cells(cells) => Ok(LayoutLength::fixed(self.bound_dimension(
                            u32::try_from(cells.max(0)).unwrap_or(u32::MAX),
                            key,
                        )?)),
                    };
                }
                if value.starts_with("minmax(") {
                    return self.contextual_length(value, key, context, containing_available, axis);
                }
                let (kind, encoded) = value.split_once(':').ok_or_else(|| {
                    LayoutMappingError::invalid(format!(
                        "style {key:?} expects an integer or auto/percent/fraction token"
                    ))
                })?;
                if matches!(
                    kind,
                    "pixels"
                        | "viewport-width"
                        | "viewport-height"
                        | "container-width"
                        | "container-height"
                ) {
                    return self.contextual_length(value, key, context, containing_available, axis);
                }
                let number = Self::token_integer(encoded, key)?;
                match kind {
                    "cells" => Ok(LayoutLength::fixed(self.bound_dimension(number, key)?)),
                    "percent" if number <= 100_000 => Ok(LayoutLength::percent(number)),
                    "percent" => Err(LayoutMappingError::limit(format!(
                        "style {key:?} percentage exceeds 100000 basis points"
                    ))),
                    "fraction" if (1..=1_000_000).contains(&number) && main_axis => {
                        Ok(LayoutLength::flex(number, 1))
                    }
                    "fraction" if (1..=1_000_000).contains(&number) => {
                        Ok(LayoutLength::percent(PERCENT_BASIS_POINTS_PER_HUNDRED))
                    }
                    "fraction" => Err(LayoutMappingError::limit(format!(
                        "style {key:?} fraction weight is outside 1..=1000000"
                    ))),
                    _ => Err(LayoutMappingError::invalid(format!(
                        "style {key:?} has unknown length token {kind:?}"
                    ))),
                }
            }
            _ => Err(LayoutMappingError::invalid(format!(
                "style {key:?} expects an integer or text length"
            ))),
        }
    }

    pub(super) fn dimension(
        &self,
        value: &PropertyValue,
        key: &str,
    ) -> Result<u32, LayoutMappingError> {
        match value {
            PropertyValue::Integer(value) => self.integer(*value, key),
            _ => Err(LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative integer"
            ))),
        }
    }

    fn lowered(
        &self,
        value: &str,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
    ) -> Result<Resolved, LayoutMappingError> {
        let parsed = lowered::parse(value).ok_or_else(|| {
            LayoutMappingError::invalid(format!(
                "style {key:?} has an unsupported length {value:?}"
            ))
        })?;
        lowered::resolve(&parsed, &Basis::new(context, axis, containing_available))
            .map_err(|error| LayoutMappingError::invalid(format!("style {key:?}: {error}")))
    }

    /// Whole cells of a lowered or legacy length on `axis`; `None` for `auto` and sizing keywords.
    fn signed_cells(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
    ) -> Result<Option<i64>, LayoutMappingError> {
        let cells = match value {
            PropertyValue::Integer(value) => Some(*value),
            PropertyValue::Text(text) if lowered::is_lowered(text.as_str()) => {
                let resolved =
                    self.lowered(text.as_str(), key, context, axis, containing_available)?;
                match resolved {
                    Resolved::Auto | Resolved::Content => None,
                    Resolved::Cells(cells) => Some(cells),
                    Resolved::Percent(_) => Some(
                        lowered::cells_of(
                            resolved,
                            &Basis::new(context, axis, containing_available),
                        )
                        .ok_or_else(|| {
                            LayoutMappingError::invalid(format!(
                                "style {key:?} containing content-box context is unavailable"
                            ))
                        })?,
                    ),
                }
            }
            PropertyValue::Text(text) if text.as_str() == "auto" => None,
            _ => {
                return Err(LayoutMappingError::invalid(format!(
                    "style {key:?} expects an integer or lowered length"
                )));
            }
        };
        Ok(cells)
    }

    /// Non-negative whole cells on `axis` (padding, border, gap).
    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn cells(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
    ) -> Result<u32, LayoutMappingError> {
        if let PropertyValue::Integer(_) = value {
            return self.dimension(value, key);
        }
        let cells = self
            .signed_cells(value, key, context, axis, containing_available)?
            .ok_or_else(|| {
                LayoutMappingError::invalid(format!("style {key:?} expects a non-negative length"))
            })?;
        let cells = u32::try_from(cells).map_err(|_| {
            LayoutMappingError::invalid(format!("style {key:?} expects a non-negative length"))
        })?;
        self.bound_dimension(cells, key)
    }

    /// Optional minimum or maximum size; `auto`/`none` leave it unbounded.
    pub(super) fn optional_cells(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
    ) -> Result<Option<u32>, LayoutMappingError> {
        if let PropertyValue::Integer(_) = value {
            return self.dimension(value, key).map(Some);
        }
        match self.signed_cells(value, key, context, axis, containing_available)? {
            None => Ok(None),
            Some(cells) => {
                let cells = u32::try_from(cells.max(0)).unwrap_or(u32::MAX);
                self.bound_dimension(cells, key).map(Some)
            }
        }
    }

    /// Minimum or maximum size as `(cells, basis points)`. A pure percentage is left to the
    /// solver, which resolves it against the containing block even where mapping has none.
    pub(super) fn bound(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
    ) -> Result<(Option<u32>, Option<u32>), LayoutMappingError> {
        if let PropertyValue::Text(text) = value {
            if lowered::is_lowered(text.as_str()) {
                if let Resolved::Percent(points) =
                    self.lowered(text.as_str(), key, context, axis, containing_available)?
                {
                    if points > 100_000 {
                        return Err(LayoutMappingError::limit(format!(
                            "style {key:?} percentage exceeds 100000 basis points"
                        )));
                    }
                    return Ok((None, Some(points)));
                }
            }
        }
        self.optional_cells(value, key, context, axis, containing_available)
            .map(|cells| (cells, None))
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn margin_side(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
    ) -> Result<MarginSide, LayoutMappingError> {
        match self.signed_cells(value, key, context, axis, containing_available)? {
            None => Ok(MarginSide::Auto),
            Some(cells) => {
                let cells = i32::try_from(cells).map_err(|_| {
                    LayoutMappingError::limit(format!("style {key:?} margin is out of range"))
                })?;
                self.bound_dimension(cells.unsigned_abs(), key)?;
                Ok(MarginSide::Cells(cells))
            }
        }
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn inset(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        axis: StyleUnitAxis,
        containing_available: bool,
    ) -> Result<LayoutInset, LayoutMappingError> {
        match value {
            PropertyValue::Integer(value) if *value < 0 => {
                let cells = i32::try_from(*value).map_err(|_| {
                    LayoutMappingError::limit(format!("style {key:?} offset is out of range"))
                })?;
                self.bound_dimension(cells.unsigned_abs(), key)?;
                Ok(LayoutInset::Signed(cells))
            }
            PropertyValue::Integer(value) => Ok(LayoutInset::Fixed(self.integer(*value, key)?)),
            PropertyValue::Text(value) => {
                let value = value.as_str();
                if value == "auto" {
                    return Ok(LayoutInset::Auto);
                }
                if lowered::is_lowered(value) {
                    return match self.lowered(value, key, context, axis, containing_available)? {
                        Resolved::Auto | Resolved::Content => Ok(LayoutInset::Auto),
                        Resolved::Percent(points) if points <= 100_000 => {
                            Ok(LayoutInset::Percent(points))
                        }
                        Resolved::Percent(_) => Err(LayoutMappingError::limit(format!(
                            "style {key:?} percentage exceeds 100000 basis points"
                        ))),
                        Resolved::Cells(cells) if cells >= 0 => Ok(LayoutInset::Fixed(
                            self.bound_dimension(u32::try_from(cells).unwrap_or(u32::MAX), key)?,
                        )),
                        Resolved::Cells(cells) => {
                            let cells = i32::try_from(cells).map_err(|_| {
                                LayoutMappingError::limit(format!(
                                    "style {key:?} offset is out of range"
                                ))
                            })?;
                            self.bound_dimension(cells.unsigned_abs(), key)?;
                            Ok(LayoutInset::Signed(cells))
                        }
                    };
                }
                if value == "unset" {
                    return Ok(LayoutInset::Unset);
                }
                let (kind, encoded) = value.split_once(':').ok_or_else(|| {
                    LayoutMappingError::invalid(format!(
                        "style {key:?} expects an integer or auto/unset/cells/percent token"
                    ))
                })?;
                let number = Self::token_integer(encoded, key)?;
                match kind {
                    "cells" => Ok(LayoutInset::Fixed(self.bound_dimension(number, key)?)),
                    "percent" if number <= 100_000 => Ok(LayoutInset::Percent(number)),
                    "percent" => Err(LayoutMappingError::limit(format!(
                        "style {key:?} percentage exceeds 100000 basis points"
                    ))),
                    _ => Err(LayoutMappingError::invalid(format!(
                        "style {key:?} has unknown inset token {kind:?}"
                    ))),
                }
            }
            _ => Err(LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative integer or text inset"
            ))),
        }
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn flex_weight(value: &PropertyValue, key: &str) -> Result<u32, LayoutMappingError> {
        let parsed;
        let value = match value {
            PropertyValue::Integer(value) => value,
            // Lowered numbers arrive as shortest-round-trip decimal text; weights are integral.
            PropertyValue::Text(text) => {
                parsed =
                    text.as_str().parse::<f64>().ok().filter(|number| number.fract() == 0.0).map(
                        #[expect(
                            clippy::cast_possible_truncation,
                            reason = "integral value checked above"
                        )]
                        |number| number as i64,
                    );
                parsed.as_ref().ok_or_else(|| {
                    LayoutMappingError::invalid(format!(
                        "style {key:?} supports integral weights only"
                    ))
                })?
            }
            _ => {
                return Err(LayoutMappingError::invalid(format!(
                    "style {key:?} expects a non-negative integer"
                )));
            }
        };
        let value = u32::try_from(*value).map_err(|_| {
            LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative 32-bit integer"
            ))
        })?;
        if value > 1_000_000 {
            return Err(LayoutMappingError::limit(format!(
                "style {key:?} weight {value} exceeds maximum 1000000"
            )));
        }
        Ok(value)
    }

    pub(super) fn flex_basis(
        &self,
        value: &PropertyValue,
        key: &str,
        context: &StyleResolutionContext,
        containing_available: bool,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        let length = self.length(value, key, true, context, containing_available, axis)?;
        if matches!(length, LayoutLength::Flex { .. }) {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} cannot use a fraction token"
            )));
        }
        Ok(length)
    }

    fn contextual_length(
        &self,
        value: &str,
        key: &str,
        context: &StyleResolutionContext,
        containing_available: bool,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        let length = parse_retained_style_length(value, key)?;
        if !containing_available && style_length_requires_containing(&length) {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} containing content-box context is unavailable"
            )));
        }
        let resolved = length
            .resolve_cells(context, axis)
            .map_err(|error| style_unit_error(error.kind(), error.message(), key))?;
        match resolved {
            ResolvedStyleLength::Cells(value) => {
                Ok(LayoutLength::fixed(self.bound_dimension(value, key)?))
            }
            ResolvedStyleLength::Pixels(_) => Err(LayoutMappingError::invalid(format!(
                "style {key:?} resolved to native pixels at a cell layout boundary"
            ))),
            ResolvedStyleLength::Unresolved(reason) => Err(LayoutMappingError::invalid(format!(
                "style {key:?} length cannot be resolved: {reason:?}"
            ))),
        }
    }

    pub(super) fn property_dimension(
        &self,
        properties: &BTreeMap<String, PropertyValue>,
        key: &str,
        fallback: u32,
    ) -> Result<u32, LayoutMappingError> {
        properties.get(key).map_or(Ok(fallback), |value| self.dimension(value, key))
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn integer(&self, value: i64, key: &str) -> Result<u32, LayoutMappingError> {
        let value = u32::try_from(value).map_err(|_| {
            LayoutMappingError::invalid(format!(
                "style {key:?} expects a non-negative 32-bit integer"
            ))
        })?;
        if value > self.limits.max_dimension {
            return Err(LayoutMappingError::limit(format!(
                "style {key:?} value {} exceeds maximum dimension {}",
                value, self.limits.max_dimension
            )));
        }
        Ok(value)
    }

    #[expect(
        clippy::map_err_ignore,
        reason = "the discarded source adds nothing to the returned error"
    )]
    pub(super) fn token_integer(value: &str, key: &str) -> Result<u32, LayoutMappingError> {
        let value = value.parse::<u32>().map_err(|_| {
            LayoutMappingError::invalid(format!("style {key:?} token must contain an integer"))
        })?;
        Ok(value)
    }

    pub(super) fn bound_dimension(&self, value: u32, key: &str) -> Result<u32, LayoutMappingError> {
        if value > self.limits.max_dimension {
            return Err(LayoutMappingError::limit(format!(
                "style {key:?} value {} exceeds maximum dimension {}",
                value, self.limits.max_dimension
            )));
        }
        Ok(value)
    }

    pub(super) fn validate_size(
        &self,
        size: LayoutSize,
        label: &str,
    ) -> Result<(), LayoutMappingError> {
        if size.width > self.limits.max_dimension || size.height > self.limits.max_dimension {
            return Err(LayoutMappingError::limit(format!(
                "{label} exceeds maximum dimension {}",
                self.limits.max_dimension
            )));
        }
        Ok(())
    }
}

fn parse_retained_style_length(value: &str, key: &str) -> Result<StyleLength, LayoutMappingError> {
    parse_retained_style_length_at_depth(value, key, 0)
}

#[expect(
    clippy::map_err_ignore,
    reason = "the discarded source adds nothing to the returned error"
)]
fn parse_retained_style_length_at_depth(
    value: &str,
    key: &str,
    depth: usize,
) -> Result<StyleLength, LayoutMappingError> {
    if depth > crate::MAX_STYLE_UNIT_DEPTH {
        return Err(LayoutMappingError::limit(format!(
            "style {key:?} length nesting exceeds maximum {}",
            crate::MAX_STYLE_UNIT_DEPTH
        )));
    }
    if value == "auto" {
        return Ok(StyleLength::auto());
    }
    if let Some(arguments) = value.strip_prefix("minmax(").and_then(|value| value.strip_suffix(')'))
    {
        let (minimum, maximum) = split_minmax_arguments(arguments).ok_or_else(|| {
            LayoutMappingError::invalid(format!("style {key:?} minmax token requires two bounds"))
        })?;
        let nested_depth = depth
            .checked_add(1)
            .ok_or_else(|| LayoutMappingError::limit("style length nesting overflows"))?;
        let minimum = parse_retained_style_length_at_depth(minimum, key, nested_depth)?;
        let maximum = parse_retained_style_length_at_depth(maximum, key, nested_depth)?;
        return StyleLength::try_minmax(minimum, maximum)
            .map_err(|error| style_unit_error(error.kind(), error.message(), key));
    }
    let (kind, encoded) = value.split_once(':').ok_or_else(|| {
        LayoutMappingError::invalid(format!("style {key:?} has an invalid typed length token"))
    })?;
    let number = encoded.parse::<u32>().map_err(|_| {
        LayoutMappingError::invalid(format!("style {key:?} typed length must contain an integer"))
    })?;
    let length = match kind {
        "cells" => StyleLength::try_cells(i64::from(number)),
        "percent" => StyleLength::try_percent(i64::from(number)),
        "fraction" => StyleLength::try_fraction(i64::from(number)),
        "pixels" => StyleLength::try_pixel_logical(i64::from(number)),
        "viewport-width" => StyleLength::try_viewport(StyleUnitAxis::Width, i64::from(number)),
        "viewport-height" => StyleLength::try_viewport(StyleUnitAxis::Height, i64::from(number)),
        "container-width" => StyleLength::try_container(StyleUnitAxis::Width, i64::from(number)),
        "container-height" => StyleLength::try_container(StyleUnitAxis::Height, i64::from(number)),
        _ => {
            return Err(LayoutMappingError::invalid(format!(
                "style {key:?} has unknown typed length token {kind:?}"
            )));
        }
    };
    length.map_err(|error| style_unit_error(error.kind(), error.message(), key))
}

fn split_minmax_arguments(value: &str) -> Option<(&str, &str)> {
    let mut depth = 0_usize;
    for (index, character) in value.char_indices() {
        match character {
            '(' => depth = depth.saturating_add(1),
            ')' => depth = depth.checked_sub(1)?,
            ',' if depth == 0 => {
                let minimum = value[..index].trim();
                let maximum = value[index + character.len_utf8()..].trim();
                return (!minimum.is_empty() && !maximum.is_empty()).then_some((minimum, maximum));
            }
            _ => {}
        }
    }
    None
}

fn style_unit_error(kind: StyleUnitErrorKind, message: &str, key: &str) -> LayoutMappingError {
    match kind {
        StyleUnitErrorKind::LimitExceeded => {
            LayoutMappingError::limit(format!("style {key:?} {message}"))
        }
        StyleUnitErrorKind::InvalidValue
        | StyleUnitErrorKind::ArithmeticOverflow
        | StyleUnitErrorKind::InvalidContext
        | StyleUnitErrorKind::UnsupportedUnit => {
            LayoutMappingError::invalid(format!("style {key:?} {message}"))
        }
    }
}

fn style_length_requires_containing(length: &StyleLength) -> bool {
    matches!(length, StyleLength::MinMax { .. })
}

pub(super) fn parse_direction(value: &PropertyValue) -> Result<LayoutAxis, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "row" => Ok(LayoutAxis::Row),
            "column" => Ok(LayoutAxis::Column),
            _ => Err(LayoutMappingError::invalid("direction must be row or column")),
        },
        _ => Err(LayoutMappingError::invalid("direction must be text")),
    }
}

pub(super) fn parse_position(value: &PropertyValue) -> Result<LayoutPosition, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "static" => Ok(LayoutPosition::Static),
            "relative" => Ok(LayoutPosition::Relative),
            "absolute" => Ok(LayoutPosition::Absolute),
            "fixed" => Ok(LayoutPosition::Fixed),
            "sticky" => Ok(LayoutPosition::Sticky),
            _ => Err(LayoutMappingError::invalid(
                "position must be static, relative, absolute, fixed, or sticky",
            )),
        },
        _ => Err(LayoutMappingError::invalid("position must be text")),
    }
}

pub(super) fn parse_flex_direction(
    value: &PropertyValue,
) -> Result<(LayoutAxis, bool), LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "row" => Ok((LayoutAxis::Row, false)),
            "row-reverse" => Ok((LayoutAxis::Row, true)),
            "column" => Ok((LayoutAxis::Column, false)),
            "column-reverse" => Ok((LayoutAxis::Column, true)),
            _ => Err(LayoutMappingError::invalid(
                "flex-direction must be row, row-reverse, column, or column-reverse",
            )),
        },
        _ => Err(LayoutMappingError::invalid("flex-direction must be text")),
    }
}

pub(super) fn parse_flex_wrap(value: &PropertyValue) -> Result<(bool, bool), LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "nowrap" => Ok((false, false)),
            "wrap" => Ok((true, false)),
            "wrap-reverse" => Ok((true, true)),
            _ => {
                Err(LayoutMappingError::invalid("flex-wrap must be nowrap, wrap, or wrap-reverse"))
            }
        },
        _ => Err(LayoutMappingError::invalid("flex-wrap must be text")),
    }
}

pub(super) fn parse_overflow(value: &PropertyValue) -> Result<LayoutOverflow, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "clip" => Ok(LayoutOverflow::Clip),
            "hidden" => Ok(LayoutOverflow::Hidden),
            "scroll" => Ok(LayoutOverflow::Scroll),
            "visible" => Ok(LayoutOverflow::Visible),
            _ => Err(LayoutMappingError::invalid(
                "overflow must be clip, hidden, scroll, or visible",
            )),
        },
        _ => Err(LayoutMappingError::invalid("overflow must be text")),
    }
}

pub(super) fn parse_justify(value: &PropertyValue) -> Result<LayoutJustify, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "start" => Ok(LayoutJustify::Start),
            "center" => Ok(LayoutJustify::Center),
            "end" => Ok(LayoutJustify::End),
            "space-between" => Ok(LayoutJustify::SpaceBetween),
            "space-around" => Ok(LayoutJustify::SpaceAround),
            "space-evenly" => Ok(LayoutJustify::SpaceEvenly),
            _ => Err(LayoutMappingError::invalid(
                "justify must be start, center, end, space-between, space-around, or space-evenly",
            )),
        },
        _ => Err(LayoutMappingError::invalid("justify must be text")),
    }
}

pub(super) fn parse_align(value: &PropertyValue) -> Result<LayoutAlign, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "start" => Ok(LayoutAlign::Start),
            "center" => Ok(LayoutAlign::Center),
            "end" => Ok(LayoutAlign::End),
            "stretch" => Ok(LayoutAlign::Stretch),
            "baseline" => Ok(LayoutAlign::Baseline),
            _ => Err(LayoutMappingError::invalid(
                "align must be start, center, end, stretch, or baseline",
            )),
        },
        _ => Err(LayoutMappingError::invalid("align must be text")),
    }
}

pub(super) fn parse_text_align(value: &PropertyValue) -> Result<(), LayoutMappingError> {
    match value {
        PropertyValue::Text(value) if matches!(value.as_str(), "start" | "center" | "end") => {
            Ok(())
        }
        PropertyValue::Text(_) => {
            Err(LayoutMappingError::invalid("textAlign must be start, center, or end"))
        }
        _ => Err(LayoutMappingError::invalid("textAlign must be text")),
    }
}

pub(super) fn parse_align_content(
    value: &PropertyValue,
) -> Result<LayoutAlign, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) => match value.as_str() {
            "start" => Ok(LayoutAlign::Start),
            "center" => Ok(LayoutAlign::Center),
            "end" => Ok(LayoutAlign::End),
            "stretch" => Ok(LayoutAlign::Stretch),
            "baseline" => Ok(LayoutAlign::Baseline),
            "space-between" => Ok(LayoutAlign::SpaceBetween),
            "space-around" => Ok(LayoutAlign::SpaceAround),
            "space-evenly" => Ok(LayoutAlign::SpaceEvenly),
            _ => Err(LayoutMappingError::invalid("align-content has an unsupported value")),
        },
        _ => Err(LayoutMappingError::invalid("align-content must be text")),
    }
}

pub(super) fn parse_align_self(
    value: &PropertyValue,
) -> Result<Option<LayoutAlign>, LayoutMappingError> {
    match value {
        PropertyValue::Text(value) if value.as_str() == "auto" => Ok(None),
        _ => parse_align(value).map(Some),
    }
}

pub(super) fn parse_bool(value: &PropertyValue, key: &str) -> Result<bool, LayoutMappingError> {
    match value {
        PropertyValue::Bool(value) => Ok(*value),
        _ => Err(LayoutMappingError::invalid(format!("style {key:?} expects a boolean"))),
    }
}

impl From<LayoutMappingError> for LayoutError {
    fn from(error: LayoutMappingError) -> Self {
        let kind = match error.kind {
            LayoutMappingErrorKind::InvalidInput | LayoutMappingErrorKind::MissingNode => {
                LayoutErrorKind::InvalidInput
            }
            LayoutMappingErrorKind::LimitExceeded => LayoutErrorKind::LimitExceeded,
        };
        Self::mapped(kind, error.message)
    }
}

/// Paint-time access to the layout length resolver of one node.
///
/// Padding, border widths and sizes that arrive as lowered `sum()/min()/max()` text resolve
/// through the same D-05 resolver layout uses, so paint never applies a second rounding rule.
#[derive(Clone, Debug)]
pub(crate) struct PaintLengths {
    mapper: LayoutMapper,
    context: StyleResolutionContext,
    containing_available: bool,
    /// Border widths are logical pixels (a pixel witness exists) rather than cells.
    border_in_pixels: bool,
}

impl PaintLengths {
    /// Resolution inputs of a node whose containing content box is `containing`
    /// (`None` where layout has no containing context either).
    pub(crate) fn new(
        mapper: LayoutMapper,
        viewport: crate::LayoutViewport,
        containing: Option<LayoutSize>,
        border_in_pixels: bool,
    ) -> Self {
        let mut context =
            StyleResolutionContext::with_sizes(containing.unwrap_or_default(), viewport);
        context.pixel_metrics = mapper.pixel_metrics;
        Self { mapper, context, containing_available: containing.is_some(), border_in_pixels }
    }

    /// Non-negative whole cells of a padding or border width on `axis`.
    pub(crate) fn cells(
        &self,
        value: &PropertyValue,
        key: &str,
        axis: StyleUnitAxis,
    ) -> Result<u32, LayoutMappingError> {
        self.mapper.cells(value, key, &self.context, axis, self.containing_available)
    }

    /// Non-negative border width: whole cells, or whole logical pixels when painting with a
    /// pixel witness. The pixel form is the same D-05 resolution over a one-pixel metric.
    pub(crate) fn border_width(
        &self,
        value: &PropertyValue,
        key: &str,
        axis: StyleUnitAxis,
    ) -> Result<u32, LayoutMappingError> {
        if !self.border_in_pixels {
            return self.cells(value, key, axis);
        }
        let mut context = self.context;
        context.pixel_metrics = crate::PixelDimensions::try_new(1, 1).ok();
        self.mapper.cells(value, key, &context, axis, self.containing_available)
    }

    /// A `width`/`height` value.
    pub(crate) fn length(
        &self,
        value: &PropertyValue,
        key: &str,
        axis: StyleUnitAxis,
    ) -> Result<LayoutLength, LayoutMappingError> {
        self.mapper.length(value, key, false, &self.context, self.containing_available, axis)
    }
}
