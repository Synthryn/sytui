//! The rules a commit gives for placing its overlays.

use std::collections::BTreeMap;

use sytui_engine::{LayoutOverlayAlign, LayoutOverlayInset, LayoutOverlayRule, LayoutOverlaySide};

use super::super::super::{BindingError, BindingResult};
use super::parse_binding_id;

/// The rules of `overlays`, by overlay root.
pub(super) fn parse_overlay_rules(
    overlays: &[crate::NativeOverlay],
) -> BindingResult<BTreeMap<u64, LayoutOverlayRule>> {
    let mut rules = BTreeMap::new();
    for overlay in overlays {
        let Some(placement) = overlay.placement.as_ref() else { continue };
        if overlay.retained_root.as_ref() != Some(&overlay.owner) {
            return Err(BindingError::invalid_input(
                "only the entry of a retained overlay root carries a placement",
            ));
        }
        let root = parse_binding_id(&overlay.owner, "overlay owner", false)?;
        rules.insert(root, parse_rule(placement)?);
    }
    Ok(rules)
}

fn parse_rule(placement: &crate::NativeOverlayPlacement) -> BindingResult<LayoutOverlayRule> {
    let node = |value: Option<&String>, name: &str| {
        value.map(|value| parse_binding_id(value, name, false)).transpose()
    };
    let missing = || BindingError::invalid_input("overlay placement lacks what its kind needs");
    let target = node(placement.node.as_ref(), "overlay placement node")?;
    match placement.kind.as_str() {
        "anchored" => Ok(LayoutOverlayRule::Anchored {
            anchor: target.ok_or_else(missing)?,
            side: parse_side(placement.side.as_deref())?,
            align: parse_align(placement.align.as_deref())?,
            offset: placement.offset.unwrap_or(0),
            cross_offset: placement.cross_offset.unwrap_or(0),
            flip: placement.flip.unwrap_or(true),
            padding: placement.padding.unwrap_or(0),
        }),
        "within" => Ok(LayoutOverlayRule::Within {
            owner: target,
            column: inset(placement.left, placement.right)?,
            row: inset(placement.top, placement.bottom)?,
        }),
        "arrow" => Ok(LayoutOverlayRule::Arrow {
            overlay: node(placement.overlay.as_ref(), "arrow overlay")?.ok_or_else(missing)?,
            anchor: target.ok_or_else(missing)?,
            side: parse_side(placement.side.as_deref())?,
            gap: placement.gap.unwrap_or(false),
        }),
        _ => {
            Err(BindingError::invalid_input("overlay placement must be anchored, within or arrow"))
        }
    }
}

fn inset(leading: Option<u32>, trailing: Option<u32>) -> BindingResult<LayoutOverlayInset> {
    match (leading, trailing) {
        (Some(_), Some(_)) => {
            Err(BindingError::invalid_input("overlay placement insets opposite edges of one axis"))
        }
        (None, Some(trailing)) => Ok(LayoutOverlayInset::Trailing(trailing)),
        (leading, None) => Ok(LayoutOverlayInset::Leading(leading.unwrap_or(0))),
    }
}

fn parse_side(side: Option<&str>) -> BindingResult<LayoutOverlaySide> {
    match side {
        Some("top") => Ok(LayoutOverlaySide::Top),
        Some("bottom") => Ok(LayoutOverlaySide::Bottom),
        Some("left") => Ok(LayoutOverlaySide::Left),
        Some("right") => Ok(LayoutOverlaySide::Right),
        _ => Err(BindingError::invalid_input("overlay side must be top, bottom, left or right")),
    }
}

fn parse_align(align: Option<&str>) -> BindingResult<LayoutOverlayAlign> {
    match align {
        Some("start") => Ok(LayoutOverlayAlign::Start),
        Some("end") => Ok(LayoutOverlayAlign::End),
        Some("center") | None => Ok(LayoutOverlayAlign::Center),
        Some(_) => Err(BindingError::invalid_input("overlay align must be start, center or end")),
    }
}
