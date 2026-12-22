use crate::markdown::{Kind, Node};

const SCHEMES: [&str; 3] = ["https://", "http://", "www."];

/// Split `text` into text and link nodes around its bare web addresses.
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
            text: if starts_with_ignore_case(shown, "www.") {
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
    host.contains('.') && host.chars().all(|c| c.is_alphanumeric() || "-._:@".contains(c))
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
    fn a_www_address_in_any_case_gets_a_scheme() {
        assert_eq!(split_autolinks("WWW.Example.com")[0].text, "http://WWW.Example.com");
    }
}
