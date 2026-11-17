//! Native `@supports` decisions: a feature query holds exactly when declaration lowering
//! accepts its `(property: value)` test, so the branch the compiler emitted for it only applies
//! when the engine can actually represent what it declares.
use super::{props::lower_property, tokens::tokenize};

/// Split `text` at top-level (parenthesis depth 0) whitespace-delimited `keyword`.
fn split_top<'t>(text: &'t str, keyword: &str) -> Vec<&'t str> {
    let mut parts = Vec::new();
    let mut depth = 0_u32;
    let mut start = 0;
    let bytes = text.as_bytes();
    let needle = format!(" {keyword} ");
    for (index, byte) in bytes.iter().enumerate() {
        match byte {
            b'(' => depth += 1,
            b')' => depth = depth.saturating_sub(1),
            b' ' if depth == 0 && text[index..].starts_with(&needle) => {
                parts.push(&text[start..index]);
                start = index + needle.len();
            }
            _ => {}
        }
    }
    parts.push(&text[start..]);
    parts
}

/// The text inside one fully enclosing pair of parentheses, if `text` is exactly that.
fn unwrap(text: &str) -> Option<&str> {
    let inner = text.strip_prefix('(')?.strip_suffix(')')?;
    let mut depth = 0_u32;
    for byte in inner.bytes() {
        match byte {
            b'(' => depth += 1,
            b')' => depth = depth.checked_sub(1)?,
            _ => {}
        }
    }
    (depth == 0).then_some(inner)
}

/// Decide one `@supports` condition: `Some(verdict)` when lowering can answer, `None` for
/// constructs it cannot judge (`selector()`, `font-tech()`, malformed text).
#[must_use]
pub fn supports_query(query: &str) -> Option<bool> {
    let query = query.trim();
    if let Some(rest) = query.strip_prefix("not ") {
        return supports_query(rest).map(|verdict| !verdict);
    }
    let ands = split_top(query, "and");
    if ands.len() > 1 {
        return ands.into_iter().try_fold(true, |all, part| Some(supports_query(part)? && all));
    }
    let ors = split_top(query, "or");
    if ors.len() > 1 {
        return ors.into_iter().try_fold(false, |any, part| Some(supports_query(part)? || any));
    }
    let inner = unwrap(query)?.trim();
    if unwrap(inner).is_some() || inner.starts_with("not ") {
        return supports_query(inner);
    }
    let (property, value) = inner.split_once(':')?;
    let property = property.trim().to_ascii_lowercase();
    let Ok(tokens) = tokenize(value.trim()) else { return Some(false) };
    Some(lower_property(&property, &tokens).is_ok())
}
