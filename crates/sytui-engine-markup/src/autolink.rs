use std::borrow::Cow;

use crate::markdown::{Kind, Node};

const SCHEMES: [&str; 3] = ["https://", "http://", "www."];

/// Stands for a `*` inside a bare address while the source is parsed. It is one byte and one
/// UTF-16 unit, like the star, so source offsets hold.
const STAR: char = '\u{1}';

/// Keep the parser from reading the stars inside a bare address as emphasis. The source comes
/// back borrowed when there is nothing to hide; otherwise pass the tree to [`restore_stars`].
pub(crate) fn hide_address_stars(source: &str) -> Cow<'_, str> {
    let mut out = Cow::Borrowed(source);
    if !source.contains('*') || source.contains(STAR) {
        return out;
    }
    let mut search = 0;
    while let Some((start, end)) = next_address(source, search) {
        search = end;
        for (at, _) in source[start..end].match_indices('*') {
            let at = start + at;
            if !source[..at].ends_with('\\') {
                out.to_mut().replace_range(at..=at, "\u{1}");
            }
        }
    }
    out
}

/// Put back the stars [`hide_address_stars`] replaced.
pub(crate) fn restore_stars(nodes: &mut [Node]) {
    for node in nodes {
        for value in [&mut node.text, &mut node.info] {
            if value.contains(STAR) {
                *value = value.replace(STAR, "*");
            }
        }
        restore_stars(&mut node.children);
    }
}

/// Split `text` into text and link nodes around its bare web and email addresses.
pub(crate) fn split_autolinks(text: &str) -> Vec<Node> {
    let mut out = Vec::new();
    let mut plain_start = 0;
    let mut search = 0;
    while let Some((start, end)) = next_address(text, search) {
        if plain_start < start {
            out.push(text_node(Kind::Text, &text[plain_start..start]));
        }
        let shown = &text[start..end];
        let mut link = Node {
            text: if is_email(shown) {
                format!("mailto:{shown}")
            } else if starts_with_ignore_case(shown, "www.") {
                format!("http://{shown}")
            } else {
                shown.to_owned()
            },
            ..Node::new(Kind::Link)
        };
        link.children.push(text_node(Kind::Text, shown));
        out.push(link);
        plain_start = end;
        search = end;
    }
    if plain_start < text.len() || out.is_empty() {
        out.push(text_node(Kind::Text, &text[plain_start..]));
    }
    out
}

fn text_node(kind: Kind, text: &str) -> Node {
    Node { text: text.to_owned(), ..Node::new(kind) }
}

fn next_address(text: &str, from: usize) -> Option<(usize, usize)> {
    let mut at = from;
    while at < text.len() {
        let rest = &text[at..];
        if rest.starts_with('@')
            && let Some(found) = email_around(text, from, at)
        {
            return Some(found);
        }
        let candidate = SCHEMES.iter().find(|scheme| starts_with_ignore_case(rest, scheme));
        if let Some(scheme) = candidate
            && boundary_before(text, at)
        {
            let end = at + trimmed_len(&rest[..address_len(rest)]);
            if end - at > scheme.len() && has_host(&text[at + scheme.len()..end]) {
                return Some((at, end));
            }
        }
        at += rest.chars().next().map_or(1, char::len_utf8);
    }
    None
}

fn is_email(shown: &str) -> bool {
    !shown.contains('/') && shown.contains('@') && !starts_with_ignore_case(shown, "www.")
}

/// The email address around the `@` at byte `at`, starting no earlier than `from`.
fn email_around(text: &str, from: usize, at: usize) -> Option<(usize, usize)> {
    let local = |c: char| c.is_ascii_alphanumeric() || "._+-".contains(c);
    let start = from + text[from..at].trim_end_matches(local).len();
    let domain = &text[at + 1..];
    let len = domain.find(|c: char| !(c.is_ascii_alphanumeric() || ".-_".contains(c)));
    let domain = domain[..len.unwrap_or(domain.len())].trim_end_matches(['.', '-', '_']);
    let tld = domain.rsplit_once('.').map(|(_, tld)| tld);
    (start < at
        && boundary_before(text, start)
        && tld.is_some_and(|tld| tld.len() > 1 && tld.chars().all(char::is_alphabetic)))
    .then(|| (start, at + 1 + domain.len()))
}

fn starts_with_ignore_case(text: &str, prefix: &str) -> bool {
    text.get(..prefix.len()).is_some_and(|head| head.eq_ignore_ascii_case(prefix))
}

fn boundary_before(text: &str, at: usize) -> bool {
    text[..at].chars().next_back().is_none_or(|c| c.is_whitespace() || "*_~(".contains(c))
}

fn address_len(rest: &str) -> usize {
    rest.find(|c: char| c.is_whitespace() || c == '<').unwrap_or(rest.len())
}

fn has_host(after_scheme: &str) -> bool {
    let host = after_scheme.split(['/', '?', '#']).next().unwrap_or("");
    let name = host.split(':').next().unwrap_or("");
    (host.contains('.') || name.eq_ignore_ascii_case("localhost"))
        && host.chars().all(|c| c.is_alphanumeric() || "-._:@".contains(c))
}

/// Drop the trailing punctuation and unbalanced `)` GFM leaves outside an address.
fn trimmed_len(address: &str) -> usize {
    let mut end = address.len();
    while let Some(last) = address[..end].chars().next_back() {
        let drop = match last {
            '?' | '!' | '.' | ',' | ':' | '*' | '_' | '~' | '\'' | '"' => true,
            ')' => {
                let body = &address[..end];
                body.matches(')').count() > body.matches('(').count()
            }
            _ => false,
        };
        if !drop {
            break;
        }
        end -= last.len_utf8();
    }
    end
}

#[cfg(test)]
mod tests {
    use super::split_autolinks;

    #[test]
    fn localhost_and_email_addresses_become_links() {
        let links: Vec<String> = split_autolinks("see http://localhost:3000/a or bo@ex.co.")
            .into_iter()
            .filter(|node| node.kind == super::Kind::Link)
            .map(|node| node.text)
            .collect();
        assert_eq!(links, ["http://localhost:3000/a", "mailto:bo@ex.co"]);
    }

    #[test]
    fn a_www_address_in_any_case_gets_a_scheme() {
        assert_eq!(split_autolinks("WWW.Example.com")[0].text, "http://WWW.Example.com");
    }
}
