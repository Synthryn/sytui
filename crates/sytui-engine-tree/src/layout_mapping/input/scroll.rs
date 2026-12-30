//! Lowers the styles that say how a box scrolls and how it is scrolled to.

use crate::{LayoutScrollAxes, LayoutScrollSnap, LayoutSnapAlign};

use super::style_lowering::StyleLowering;
use super::{
    LayoutMapper, LayoutMappingError, LayoutNode, MarginSide, PropertyValue, StyleUnitAxis, text_of,
};

impl LayoutMapper {
    pub(super) fn lower_scroll_key(
        &self,
        key: &str,
        value: &PropertyValue,
        node: &mut LayoutNode,
        low: &StyleLowering<'_>,
    ) -> Result<bool, LayoutMappingError> {
        let scroll = &mut node.scroll_style;
        match key {
            "overscroll-behavior-x" => scroll.contain.columns = text_of(value, key)? != "auto",
            "overscroll-behavior-y" => scroll.contain.rows = text_of(value, key)? != "auto",
            "overflow-anchor" => scroll.unanchored = text_of(value, key)? == "none",
            "scroll-snap-type" => {
                let (axes, mandatory) = snap_axes(text_of(value, key)?)?;
                scroll.snap = LayoutScrollSnap { axes, mandatory, ..scroll.snap };
            }
            "scroll-snap-align" => {
                let (block, inline) = snap_align(text_of(value, key)?)?;
                scroll.snap = LayoutScrollSnap { block, inline, ..scroll.snap };
            }
            _ => {
                let Some((edge, side)) =
                    key.strip_prefix("scroll-").and_then(|k| k.split_once('-'))
                else {
                    return Ok(false);
                };
                let axis = match side {
                    "top" | "bottom" => StyleUnitAxis::Height,
                    "left" | "right" => StyleUnitAxis::Width,
                    _ => return Ok(false),
                };
                // The host scrolls a target into view by cells.
                let cells = match self.margin_on(value, key, low, axis)? {
                    MarginSide::Cells(length) => self.whole_cells(axis, length),
                    MarginSide::Auto => 0,
                };
                match edge {
                    "margin" => {
                        let margin = &mut scroll.margin;
                        *match side {
                            "top" => &mut margin.top,
                            "right" => &mut margin.right,
                            "bottom" => &mut margin.bottom,
                            _ => &mut margin.left,
                        } = bounded(cells, key)?;
                    }
                    "padding" => {
                        let padding = &mut scroll.padding;
                        *match side {
                            "top" => &mut padding.top,
                            "right" => &mut padding.right,
                            "bottom" => &mut padding.bottom,
                            _ => &mut padding.left,
                        } = bounded(cells, key)?;
                    }
                    _ => return Ok(false),
                }
            }
        }
        Ok(true)
    }
}

fn bounded<T: TryFrom<i32>>(cells: i32, key: &str) -> Result<T, LayoutMappingError> {
    T::try_from(cells)
        .map_err(|_| LayoutMappingError::limit(format!("style {key:?} is out of range")))
}

fn snap_axes(value: &str) -> Result<(LayoutScrollAxes, bool), LayoutMappingError> {
    if value == "none" {
        return Ok((LayoutScrollAxes::default(), false));
    }
    let malformed = || LayoutMappingError::invalid(format!("invalid scroll-snap-type {value:?}"));
    let (axes, strictness) = value.split_once(' ').ok_or_else(malformed)?;
    let axes = match axes {
        "x" => LayoutScrollAxes { columns: true, rows: false },
        "y" => LayoutScrollAxes { columns: false, rows: true },
        "both" => LayoutScrollAxes { columns: true, rows: true },
        _ => return Err(malformed()),
    };
    Ok((axes, strictness == "mandatory"))
}

type SnapPair = (Option<LayoutSnapAlign>, Option<LayoutSnapAlign>);

fn snap_align(value: &str) -> Result<SnapPair, LayoutMappingError> {
    let malformed = || LayoutMappingError::invalid(format!("invalid scroll-snap-align {value:?}"));
    let (block, inline) = value.split_once(' ').ok_or_else(malformed)?;
    let side = |word| match word {
        "none" => Ok(None),
        "start" => Ok(Some(LayoutSnapAlign::Start)),
        "center" => Ok(Some(LayoutSnapAlign::Center)),
        "end" => Ok(Some(LayoutSnapAlign::End)),
        _ => Err(malformed()),
    };
    Ok((side(block)?, side(inline)?))
}
