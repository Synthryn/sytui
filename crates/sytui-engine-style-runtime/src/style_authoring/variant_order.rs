use crate::{CONTAINER_BREAKPOINTS, VARIANT_ORDER, VIEWPORT_BREAKPOINTS};

/// Variants absent from the order table sort after the listed ones.
const UNLISTED_VARIANT_ORDER: u32 = 290;

#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub(super) struct Rank {
    order: u32,
    threshold: Option<u32>,
}

pub(super) fn rank(name: &str) -> Rank {
    let (family, threshold) = if let Some(container) = name.strip_prefix('@') {
        let condition = container.split('/').next().unwrap_or(container);
        ("container", threshold(condition, CONTAINER_BREAKPOINTS))
    } else if let Some(condition) = name.strip_prefix("max-") {
        ("max", bound(condition, VIEWPORT_BREAKPOINTS).map(descending))
    } else if let Some(condition) = name.strip_prefix("min-") {
        ("min", bound(condition, VIEWPORT_BREAKPOINTS))
    } else if let Some(value) = lookup(VIEWPORT_BREAKPOINTS, name) {
        (name, Some(value))
    } else {
        (family(name), None)
    };
    Rank { order: lookup(VARIANT_ORDER, family).unwrap_or(UNLISTED_VARIANT_ORDER), threshold }
}

fn family(name: &str) -> &str {
    if lookup(VARIANT_ORDER, name).is_some() {
        return name;
    }
    for family in ["group", "peer", "has", "aria", "data", "supports"] {
        if name.strip_prefix(family).is_some_and(|suffix| suffix.starts_with('-')) {
            return family;
        }
    }
    name
}

fn threshold(name: &str, breakpoints: &[(&str, u32)]) -> Option<u32> {
    if let Some(name) = name.strip_prefix("max-") {
        bound(name, breakpoints).map(descending)
    } else {
        bound(name.strip_prefix("min-").unwrap_or(name), breakpoints)
    }
}

fn bound(name: &str, breakpoints: &[(&str, u32)]) -> Option<u32> {
    crate::style_responsive_threshold::ordered_value(name, breakpoints)
}

const fn descending(value: u32) -> u32 {
    65_536 - value
}

fn lookup(values: &[(&str, u32)], name: &str) -> Option<u32> {
    values.binary_search_by_key(&name, |(key, _)| *key).ok().map(|index| values[index].1)
}
