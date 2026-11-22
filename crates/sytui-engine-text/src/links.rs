//! Interned hyperlink targets: cells carry a small id, never the URL.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, PoisonError};

/// Longest link target admitted, in bytes.
pub const MAX_LINK_BYTES: usize = 16_384;
/// Most distinct targets a process interns; past it a link is simply dropped.
pub const MAX_LINK_TARGETS: usize = 65_535;

/// Schemes that become terminal hyperlinks.
const SAFE_SCHEMES: [&str; 4] = ["http", "https", "mailto", "file"];

struct LinkTable {
    urls: Vec<Arc<str>>,
    ids: BTreeMap<Arc<str>, u32>,
}

static LINKS: Mutex<LinkTable> = Mutex::new(LinkTable { urls: Vec::new(), ids: BTreeMap::new() });

/// Whether `url` may be written into an OSC 8 sequence: a bounded `http`, `https`, `mailto` or
/// `file` address with no control character, whitespace or bidi override.
fn is_safe(url: &str) -> bool {
    if url.is_empty() || url.len() > MAX_LINK_BYTES {
        return false;
    }
    if url.chars().any(|ch| {
        ch.is_control()
            || ch.is_whitespace()
            || matches!(ch, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
    }) {
        return false;
    }
    let Some((scheme, rest)) = url.split_once(':') else { return false };
    let scheme = scheme.to_ascii_lowercase();
    if !SAFE_SCHEMES.contains(&scheme.as_str()) {
        return false;
    }
    match scheme.as_str() {
        "http" | "https" => {
            let authority = rest
                .strip_prefix("//")
                .map(|tail| tail.split(['/', '?', '#']).next().unwrap_or_default());
            authority.is_some_and(|value| !value.is_empty() && !value.contains('@'))
        }
        "file" => rest.starts_with("//"),
        _ => !rest.is_empty() && !rest.starts_with("//"),
    }
}

/// Intern `url` and return its non-zero id, or `None` when the target is unsafe or the table is full.
#[must_use]
pub fn intern_link(url: &str) -> Option<u32> {
    if !is_safe(url) {
        return None;
    }
    let mut table = LINKS.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(id) = table.ids.get(url) {
        return Some(*id);
    }
    if table.urls.len() >= MAX_LINK_TARGETS {
        return None;
    }
    let id = u32::try_from(table.urls.len().saturating_add(1)).ok()?; // at most 65_535: fits a cell's 16-bit link
    let target: Arc<str> = Arc::from(url);
    table.urls.push(Arc::clone(&target));
    table.ids.insert(target, id);
    Some(id)
}

/// The target an id interned, if any.
#[must_use]
pub fn link_target(id: u32) -> Option<Arc<str>> {
    let index = usize::try_from(id.checked_sub(1)?).ok()?;
    LINKS.lock().unwrap_or_else(PoisonError::into_inner).urls.get(index).cloned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interning_is_stable_and_resolves() {
        let first = intern_link("https://example.test/a").expect("link");
        assert_eq!(intern_link("https://example.test/a"), Some(first));
        assert_eq!(link_target(first).as_deref(), Some("https://example.test/a"));
        assert_ne!(intern_link("mailto:a@example.test"), Some(first));
        assert_eq!(link_target(0), None);
    }

    #[test]
    fn unsafe_targets_are_refused() {
        for url in [
            "",
            "javascript:alert(1)",
            "https://exa\u{1b}mple.test",
            "https://exa\u{7}mple.test",
            "https://a b.test",
            "https://user@example.test/",
            "https:example.test",
            "ssh://example.test",
            "https://\u{202e}example.test",
        ] {
            assert_eq!(intern_link(url), None, "{url:?}");
        }
        assert!(intern_link("file:///tmp/a.txt").is_some());
    }
}
