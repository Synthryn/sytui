//! Interned hyperlink targets: cells carry a small id, never the URL.

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Once, PoisonError};

/// Longest link target admitted, in bytes.
pub const MAX_LINK_BYTES: usize = 16_384;
/// Most distinct targets a process interns; past it a new link is dropped and one warning logged.
/// An id is never reused: cells already on the screen would silently change target.
pub const MAX_LINK_TARGETS: usize = 65_535;

const SAFE_SCHEMES: [&str; 4] = ["http", "https", "mailto", "file"];

struct LinkTable {
    urls: Vec<Arc<str>>,
    ids: BTreeMap<Arc<str>, u32>,
}

static LINKS: Mutex<LinkTable> = Mutex::new(LinkTable { urls: Vec::new(), ids: BTreeMap::new() });

/// Local files are opt-in: a click opens whatever the address names on this machine.
static FILE_LINKS: AtomicBool = AtomicBool::new(false);

/// Let [`intern_link`] accept local `file` addresses, or refuse them again. The host that reads
/// the user's configuration decides.
pub fn set_file_links(allowed: bool) {
    FILE_LINKS.store(allowed, Ordering::Relaxed);
}

/// Characters Unicode lets a renderer draw as nothing (`Default_Ignorable_Code_Point`).
const fn is_ignorable(character: char) -> bool {
    matches!(
        character,
        '\u{ad}'
            | '\u{34f}'
            | '\u{61c}'
            | '\u{115f}'
            | '\u{1160}'
            | '\u{17b4}'
            | '\u{17b5}'
            | '\u{180b}'..='\u{180f}'
            | '\u{200b}'..='\u{200f}'
            | '\u{202a}'..='\u{202e}'
            | '\u{2060}'..='\u{206f}'
            | '\u{3164}'
            | '\u{fe00}'..='\u{fe0f}'
            | '\u{feff}'
            | '\u{ffa0}'
            | '\u{fff0}'..='\u{fff8}'
            | '\u{1bca0}'..='\u{1bca3}'
            | '\u{1d173}'..='\u{1d17a}'
            | '\u{e0000}'..='\u{e0fff}'
    )
}

/// The part of a hierarchical address that names the host.
fn authority(rest: &str) -> Option<&str> {
    rest.strip_prefix("//").map(|tail| tail.split(['/', '?', '#']).next().unwrap_or_default())
}

/// Whether `url` may be written into an OSC 8 sequence: a bounded `http`, `https`, `mailto` or,
/// with `file_links`, local `file` address that reads as what it is. Controls, white space, direction controls and
/// tag characters are refused anywhere; other invisible characters in the host and in `mailto`.
/// A path may hold joiners and variation selectors, as pasted emoji and Persian words do.
fn is_safe(url: &str, file_links: bool) -> bool {
    if url.is_empty() || url.len() > MAX_LINK_BYTES {
        return false;
    }
    if url.chars().any(|ch| {
        ch.is_control()
            || ch.is_whitespace()
            || matches!(
                ch,
                '\u{61c}'
                    | '\u{200e}'
                    | '\u{200f}'
                    | '\u{202a}'..='\u{202e}'
                    | '\u{2066}'..='\u{2069}'
                    | '\u{e0000}'..='\u{e007f}'
            )
    }) {
        return false;
    }
    let Some((scheme, rest)) = url.split_once(':') else { return false };
    let scheme = scheme.to_ascii_lowercase();
    if !SAFE_SCHEMES.contains(&scheme.as_str()) {
        return false;
    }
    match scheme.as_str() {
        "http" | "https" => authority(rest).is_some_and(|host| {
            !host.is_empty() && !host.contains('@') && !host.chars().any(is_ignorable)
        }),
        // Another host would have the terminal open a file on that machine.
        "file" => {
            file_links
                && authority(rest)
                    .is_some_and(|host| host.is_empty() || host.eq_ignore_ascii_case("localhost"))
        }
        _ => !rest.is_empty() && !rest.starts_with("//") && !rest.chars().any(is_ignorable),
    }
}

/// Intern `url` and return its non-zero id, or `None` when the target is unsafe or the table is full.
#[must_use]
pub fn intern_link(url: &str) -> Option<u32> {
    if !is_safe(url, FILE_LINKS.load(Ordering::Relaxed)) {
        return None;
    }
    let mut table = LINKS.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(id) = table.ids.get(url) {
        return Some(*id);
    }
    if table.urls.len() >= MAX_LINK_TARGETS {
        static FULL: Once = Once::new();
        FULL.call_once(|| {
            tracing::warn!(
                "link table full: {MAX_LINK_TARGETS} addresses, new ones are plain text"
            );
        });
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
            "file:///tmp/a.txt",
            "file://other.example/x",
            "https://exa\u{200b}mple.test/",
            "https://exa\u{61c}mple.test/",
            "https://example.test/\u{e0041}",
            "mailto:a\u{ad}@example.test",
        ] {
            assert_eq!(intern_link(url), None, "{url:?}");
        }
        assert!(is_safe("file:///tmp/a.txt", true));
        assert!(is_safe("file://localhost/tmp/a.txt", true));
        assert!(!is_safe("file://other.example/x", true));
        assert!(intern_link("https://example.test/\u{1f469}\u{200d}\u{1f4bb}\u{fe0f}").is_some());
    }
}
