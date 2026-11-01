use crate::style_authoring_data::VIEWPORT_BREAKPOINTS;
use crate::{MAX_LAYOUT_DIMENSION, ResponsiveRange};

pub(crate) fn viewport_range(prefix: &str) -> Option<ResponsiveRange> {
    let (name, maximum) = if let Some(name) = prefix.strip_prefix("max-") {
        (name, true)
    } else {
        (prefix.strip_prefix("min-").unwrap_or(prefix), false)
    };
    let value = value(name, VIEWPORT_BREAKPOINTS)?;
    let boundary = integer_boundary(value.ceil());
    if maximum {
        Some(ResponsiveRange::width(None, Some(boundary.checked_sub(1)?.min(MAX_LAYOUT_DIMENSION))))
    } else if boundary <= MAX_LAYOUT_DIMENSION {
        Some(ResponsiveRange::width(Some(boundary), None))
    } else {
        None
    }
}

pub(crate) fn ordered_value(name: &str, breakpoints: &[(&str, u32)]) -> Option<u32> {
    value(name, breakpoints).map(|value| integer_boundary(value.round()))
}

fn value(name: &str, breakpoints: &[(&str, u32)]) -> Option<f64> {
    if let Ok(index) = breakpoints.binary_search_by_key(&name, |(key, _)| *key) {
        return Some(f64::from(breakpoints[index].1));
    }
    let number = if let Some(name) = name.strip_prefix('[') {
        name.strip_suffix(']')?
    } else if name.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        name
    } else {
        return None;
    };
    let (number, multiplier) = if let Some(number) = number.strip_suffix("rem") {
        (number, 16.0)
    } else if let Some(number) = number.strip_suffix("em") {
        (number, 16.0)
    } else {
        (number.strip_suffix("px").unwrap_or(number), 1.0)
    };
    let unsigned = number.strip_prefix('-').unwrap_or(number);
    let (integer, fraction) = unsigned
        .split_once('.')
        .map_or((unsigned, None), |(integer, fraction)| (integer, Some(fraction)));
    if integer.is_empty()
        || !integer.bytes().all(|byte| byte.is_ascii_digit())
        || fraction.is_some_and(|fraction| {
            fraction.is_empty() || !fraction.bytes().all(|byte| byte.is_ascii_digit())
        })
    {
        return None;
    }
    let value = number.parse::<f64>().ok()? * multiplier;
    (value.is_finite() && (0.0..=65_536.0).contains(&value)).then_some(value)
}

#[expect(
    clippy::cast_possible_truncation,
    clippy::cast_sign_loss,
    reason = "validated nonnegative threshold rounded within 0..=65536"
)]
fn integer_boundary(value: f64) -> u32 {
    value as u32
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::LayoutViewport;

    #[test]
    fn authored_units_and_fractional_bounds_keep_integer_viewport_semantics() {
        for (prefix, width, expected) in [
            ("min-640px", 640, true),
            ("min-40rem", 640, true),
            ("min-40em", 639, false),
            ("min-[640.5px]", 640, false),
            ("min-[640.5px]", 641, true),
            ("max-[640.5px]", 640, true),
            ("max-[640.5px]", 641, false),
            ("max-65536px", MAX_LAYOUT_DIMENSION, true),
            ("min-65536px", MAX_LAYOUT_DIMENSION, false),
            ("max-0", 0, false),
        ] {
            let actual = viewport_range(prefix).is_some_and(|range| {
                range.is_valid()
                    && range.matches_current_viewport(
                        Some(LayoutViewport { columns: width, rows: 24 }),
                        1,
                    )
            });
            assert_eq!(actual, expected, "{prefix}");
        }
        assert_eq!(ordered_value("[640.5px]", VIEWPORT_BREAKPOINTS), Some(641));
        assert_eq!(ordered_value("40rem", VIEWPORT_BREAKPOINTS), Some(640));
        for name in [
            "[-1px]",
            "[65537px]",
            "[1e2px]",
            "[+640px]",
            "[640.px]",
            "640.5px",
            "NaN",
            "infinity",
            "[1_000px]",
        ] {
            assert_eq!(ordered_value(name, VIEWPORT_BREAKPOINTS), None, "{name}");
        }
    }
}
