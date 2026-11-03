use super::property_order_data::{ALIASES, ENTRIES};

pub(super) fn family_key(body: &str) -> u32 {
    if matches!(body, "bold" | "dim" | "inverse" | "italic" | "not-italic" | "underline")
        || matches!(body, "font-sans" | "font-mono")
        || body.strip_prefix("font-").is_some_and(|weight| {
            matches!(
                weight,
                "thin"
                    | "extralight"
                    | "light"
                    | "normal"
                    | "medium"
                    | "semibold"
                    | "bold"
                    | "extrabold"
                    | "black"
            )
        })
    {
        return u32::from_be_bytes(*b"200\0");
    }
    if body == "disabled" {
        return u32::from_be_bytes(*b"220\0");
    }
    let (head, tail) = canonical_parts(body);
    let mut winner: Option<(bool, usize, u32)> = None;
    for &(root, pattern, order) in ENTRIES {
        if !matches_root(head, tail, root, pattern) {
            continue;
        }
        let replace = match winner {
            None => true,
            Some((previous_pattern, length, previous_order)) => {
                (previous_pattern && !pattern)
                    || (previous_pattern == pattern && root.len() > length)
                    || (previous_pattern == pattern
                        && root.len() == length
                        && order < previous_order)
            }
        };
        if replace {
            winner = Some((pattern, root.len(), order));
        }
    }
    winner.map_or(u32::from_be_bytes(*b"9999"), |(_, _, order)| order)
}

fn canonical_parts(body: &str) -> (&str, &str) {
    for &(alias, target) in ALIASES {
        if let Some(suffix) = body.strip_prefix(alias) {
            if suffix.is_empty() || suffix.starts_with('-') {
                return (target, suffix);
            }
        }
    }
    (body, "")
}

fn matches_root(head: &str, tail: &str, root: &str, pattern: bool) -> bool {
    let (rest, tail) = if let Some(rest) = head.strip_prefix(root) {
        (rest, tail)
    } else if let Some(root_tail) = root.strip_prefix(head) {
        let Some(rest) = tail.strip_prefix(root_tail) else {
            return false;
        };
        (rest, "")
    } else {
        return false;
    };
    let next = rest.as_bytes().first().or_else(|| tail.as_bytes().first());
    next.is_none() || (pattern && next == Some(&b'-'))
}

pub(super) fn ignores_variant_order(family: u32) -> bool {
    family == u32::from_be_bytes(*b"200\0") || family == u32::from_be_bytes(*b"220\0")
}
