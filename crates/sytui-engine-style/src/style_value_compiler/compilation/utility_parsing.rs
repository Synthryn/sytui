use super::{
    StyleCatalog, StyleCatalogEntry, UtilitySpec, UtilityToken, looks_like_color,
    looks_like_length, split_type_hint,
};

pub(super) fn utility_spec(catalog: &StyleCatalog, body: &str) -> Option<UtilitySpec> {
    if body.starts_with('[') && body.ends_with(']') {
        let pair = split_property_pair(&body[1..body.len() - 1])?;
        let property = catalog.get_by_name(crate::STYLE_CORE_NAMESPACE, pair.0)?.id();
        return Some(UtilitySpec { property, value: pair.1.to_owned() });
    }
    let mut candidates = Vec::new();
    for contract in catalog.utility_contracts() {
        if contract.utility() == body {
            if contract.properties().len() != 1 {
                continue;
            }
            let value = contract
                .values()
                .first()
                .copied()
                // grow is the only closed utility whose value is implicit.
                .or_else(|| (contract.property() == "flex-grow").then_some("1"))?;
            let Some(property) = catalog
                .get_by_name(crate::STYLE_CORE_NAMESPACE, contract.properties()[0])
                .filter(|entry| entry.is_supported() && entry.is_authorable())
                .map(StyleCatalogEntry::id)
            else {
                continue;
            };
            return Some(UtilitySpec { property, value: value.to_owned() });
        }
        let Some((kind, raw)) = utility_pattern_value(contract.utility(), body) else {
            continue;
        };
        let value = utility_value(contract.property(), raw)?.into_owned();
        let (_, value_without_hint) = split_type_hint(&value);
        if value.is_empty() || (kind == "color" && !looks_like_color(value_without_hint)) {
            continue;
        }
        if contract.properties().len() != 1 {
            continue;
        }
        let Some(property) = catalog
            .get_by_name(crate::STYLE_CORE_NAMESPACE, contract.properties()[0])
            .filter(|entry| entry.is_supported() && entry.is_authorable())
            .map(StyleCatalogEntry::id)
        else {
            continue;
        };
        candidates.push((kind, property, value, contract.utility().find('<').unwrap_or(0)));
    }
    // A more specific literal prefix (`rounded-tl-<cells>`) owns the body over a
    // broader pattern (`rounded-<cells>`) that also captures it.
    if let Some(longest) = candidates.iter().map(|candidate| candidate.3).max() {
        candidates.retain(|candidate| candidate.3 == longest);
    }
    if candidates.len() == 1 {
        let (_, property, value, _) = candidates.pop()?;
        return Some(UtilitySpec { property, value });
    }
    let value = candidates.first()?.2.clone();
    let (hint, value_without_hint) = split_type_hint(&value);
    let numeric = hint == Some("length") || looks_like_length(value_without_hint);
    let color = hint == Some("color") || (!numeric && looks_like_color(value_without_hint));
    if color == numeric {
        return None;
    }
    let kind = if color { "color" } else { "cells" };
    let (_, property, value, _) =
        candidates.into_iter().find(|(candidate, ..)| *candidate == kind)?;
    Some(UtilitySpec { property, value })
}

pub(super) fn utility_pattern_value<'a>(
    pattern: &'a str,
    body: &'a str,
) -> Option<(&'a str, &'a str)> {
    let open = pattern.find('<')?;
    let close = pattern[open..].find('>')? + open;
    let prefix = &pattern[..open];
    let suffix = &pattern[close + 1..];
    let value = body.strip_prefix(prefix)?.strip_suffix(suffix)?;
    (!value.is_empty()).then_some((&pattern[open + 1..close], value))
}

pub(super) fn utility_value<'a>(property: &str, raw: &'a str) -> Option<std::borrow::Cow<'a, str>> {
    let value = unwrap_arbitrary(raw)?;
    if property == "background-gradient-direction" {
        return gradient_angle(value).map(std::borrow::Cow::Owned);
    }
    if matches!(property, "width" | "height") {
        if let Some(percent) = fraction_percent(value) {
            return Some(std::borrow::Cow::Owned(percent));
        }
    }
    Some(std::borrow::Cow::Borrowed(value))
}

pub(in super::super) fn unwrap_arbitrary(value: &str) -> Option<&str> {
    if value.starts_with('[') || value.starts_with('(') {
        let close = if value.starts_with('[') { ']' } else { ')' };
        if !value.ends_with(close) || value.len() < 3 {
            return None;
        }
        return Some(&value[1..value.len() - 1]);
    }
    Some(value)
}

pub(super) fn split_property_pair(value: &str) -> Option<(&str, &str)> {
    let mut depth = 0_usize;
    for (index, character) in value.char_indices() {
        match character {
            '[' | '(' => depth = depth.checked_add(1)?,
            ']' | ')' => depth = depth.checked_sub(1)?,
            ':' if depth == 0 => {
                let property = value[..index].trim();
                let candidate = value[index + 1..].trim();
                if property.is_empty() || candidate.is_empty() {
                    return None;
                }
                return Some((property, candidate));
            }
            _ => {}
        }
    }
    None
}

pub(super) fn prefixed_source(parent: &UtilityToken, child: &UtilityToken) -> String {
    if parent.prefixes().is_empty() {
        return child.as_str().to_owned();
    }
    let prefixes = parent
        .prefixes()
        .iter()
        .map(crate::UtilityVariantPrefix::raw)
        .chain(child.prefixes().iter().map(crate::UtilityVariantPrefix::raw))
        .collect::<Vec<_>>();
    format!("{}:{}", prefixes.join(":"), child.body())
}

pub(super) fn fraction_percent(value: &str) -> Option<String> {
    let (numerator, denominator) = value.split_once('/')?;
    if numerator.is_empty()
        || denominator.is_empty()
        || !numerator.bytes().chain(denominator.bytes()).all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let numerator = numerator.parse::<u64>().ok()?;
    let denominator = denominator.parse::<u64>().ok()?;
    if numerator > 1_000_000 || denominator == 0 || denominator > 1_000_000 {
        return None;
    }
    let basis = (numerator * 10_000 + denominator / 2) / denominator;
    if basis > 100_000 {
        return None;
    }
    Some(format!("{}.{:02}%", basis / 100, basis % 100))
}

/// A whole-degree gradient angle: `45`, `-45` or `45deg`; keyword directions pass through.
pub(in super::super) fn gradient_angle(value: &str) -> Option<String> {
    if value.starts_with("to ") {
        return Some(value.to_owned());
    }
    let digits = value.strip_suffix("deg").unwrap_or(value);
    let magnitude = digits.strip_prefix('-').unwrap_or(digits);
    let valid = !magnitude.is_empty()
        && magnitude.len() <= 6
        && magnitude.bytes().all(|byte| byte.is_ascii_digit());
    valid.then(|| format!("{digits}deg"))
}
