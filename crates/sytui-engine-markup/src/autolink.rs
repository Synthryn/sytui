//! Web and mail addresses written in text without link marks.

use std::borrow::Cow;

use crate::markdown::{Kind, Node};

const SCHEMES: [&str; 3] = ["https://", "http://", "www."];

/// Most characters that may stand between emphasis closing in an address and the character that
/// says whether the address goes on.
const MAX_TRAIL: usize = 8;

/// What emphasis and strikethrough are written with, and what stands for each inside a bare
/// address while the source is parsed. Both are one byte and one UTF-16 unit, so source offsets
/// hold.
const MARKS: [(char, char); 3] = [('*', '\u{1}'), ('_', '\u{2}'), ('~', '\u{3}')];

fn mark_index(character: char) -> Option<usize> {
    MARKS.iter().position(|(mark, _)| *mark == character)
}

/// Keep the parser from reading the `*`, `_` and `~` inside a bare address as emphasis. The source
/// comes back borrowed when there is nothing to hide; otherwise pass the tree to
/// [`restore_marks`].
pub(crate) fn hide_address_marks(source: &str) -> Cow<'_, str> {
    let mut out = Cow::Borrowed(source);
    if !source.contains(|c: char| mark_index(c).is_some())
        || source.contains(|c: char| MARKS.iter().any(|(_, hidden)| *hidden == c))
    {
        return out;
    }
    let mut search = 0;
    let mut open = OpenMarks::default();
    while let Some((start, end)) = next_address(source, search) {
        search = end;
        if is_email(&source[start..end]) {
            continue;
        }
        open.read(source, start);
        let end = end_of_address(source, start, end, &open);
        search = end;
        open.at = end;
        for (at, mark) in source[start..end].char_indices() {
            let at = start + at;
            if let Some(index) = mark_index(mark)
                && !source[..at].ends_with('\\')
            {
                let mut hidden = [0; 4];
                out.to_mut().replace_range(at..=at, MARKS[index].1.encode_utf8(&mut hidden));
            }
        }
    }
    out
}

/// Put back the marks [`hide_address_marks`] replaced.
pub(crate) fn restore_marks(nodes: &mut [Node]) {
    for node in nodes {
        for value in [&mut node.text, &mut node.info] {
            for (mark, hidden) in MARKS {
                if value.contains(hidden) {
                    *value = value.replace(hidden, mark.encode_utf8(&mut [0; 4]));
                }
            }
        }
        restore_marks(&mut node.children);
    }
}

/// The emphasis and strikethrough open at one place of a paragraph.
#[derive(Default)]
struct OpenMarks {
    /// How far the source has been read.
    at: usize,
    /// The lengths of the runs still open, outermost first, for each of [`MARKS`].
    runs: [Vec<usize>; MARKS.len()],
}

impl OpenMarks {
    /// Read on to byte `to`. A blank line ends the paragraph and all that is open in it.
    fn read(&mut self, source: &str, to: usize) {
        let bytes = source.as_bytes();
        while self.at < to {
            match bytes[self.at] {
                b'\\' => self.at += 2,
                b'\n' => {
                    self.at += 1;
                    let next = bytes[self.at..].iter().find(|byte| !b" \t\r".contains(byte));
                    if next.is_none_or(|byte| *byte == b'\n') {
                        self.runs.iter_mut().for_each(Vec::clear);
                    }
                }
                byte => match mark_index(char::from(byte)) {
                    Some(index) => {
                        let end = run_end(source, self.at);
                        self.take_run(source, self.at, end, index);
                        self.at = end;
                    }
                    None => self.at += 1,
                },
            }
        }
    }

    fn take_run(&mut self, source: &str, start: usize, end: usize, index: usize) {
        let (opens, closes) = flanks(source, start, end);
        let runs = &mut self.runs[index];
        let mut left = end - start;
        while closes && left > 0 {
            let Some(run) = runs.last_mut() else { break };
            let used = left.min(*run);
            *run -= used;
            left -= used;
            if *run == 0 {
                runs.pop();
            }
        }
        if opens && left > 0 {
            runs.push(left);
        }
    }

    /// Whether a run of `len` closes what is open: one run, several whole ones, or a part of a run
    /// of three and more, which holds both emphasis and strong emphasis.
    fn closed_by(&self, index: usize, len: usize) -> bool {
        let mut sum = 0;
        for run in self.runs[index].iter().rev() {
            sum += run;
            if sum >= len {
                return sum == len || *run > 2;
            }
        }
        false
    }
}

/// Where the address at `start..end` ends at the latest: at the run that closes emphasis opened
/// before it, and in `[text](address)` at the bracket that closes the link.
fn end_of_address(source: &str, start: usize, end: usize, open: &OpenMarks) -> usize {
    let mut end = end;
    if source[..start].ends_with("](") {
        let mut depth = 0_usize;
        let closing = source[start..end].find(|c: char| {
            depth += usize::from(c == '(');
            let closes = c == ')' && depth == 0;
            depth -= usize::from(c == ')' && depth > 0);
            closes
        });
        end = closing.map_or(end, |at| start + at);
    }
    let mut at = start;
    while let Some(found) = source[at..end].find(|c: char| mark_index(c).is_some()) {
        let run = at + found;
        at = run_end(source, run).min(end);
        let index = source[run..].chars().next().and_then(mark_index);
        if index.is_some_and(|index| open.closed_by(index, at - run))
            && !source[..run].ends_with('\\')
            && flanks(source, run, at).1
            && !address_goes_on(&source[at..])
        {
            return start + trimmed_len(&source[start..run]);
        }
    }
    end
}

/// The end of the run of one mark that starts at `start`.
fn run_end(source: &str, start: usize) -> usize {
    let bytes = source.as_bytes();
    start + bytes[start..].iter().take_while(|byte| **byte == bytes[start]).count()
}

/// Whether the run of marks at `start..end` can open and can close emphasis, as `CommonMark` tells
/// it from the characters around the run.
fn flanks(source: &str, start: usize, end: usize) -> (bool, bool) {
    let space = |c: Option<char>| c.is_none_or(char::is_whitespace);
    let punctuation =
        |c: Option<char>| c.is_some_and(|c| !c.is_alphanumeric() && !c.is_whitespace());
    let (before, after) = (source[..start].chars().next_back(), source[end..].chars().next());
    let left = !space(after) && (!punctuation(after) || space(before) || punctuation(before));
    let right = !space(before) && (!punctuation(before) || space(after) || punctuation(after));
    if source[start..].starts_with('_') {
        (left && (!right || punctuation(before)), right && (!left || punctuation(after)))
    } else {
        (left, right)
    }
}

/// Whether `rest`, behind a run of marks inside an address, still belongs to it: `/**/x`, `*.js`.
fn address_goes_on(rest: &str) -> bool {
    rest.chars()
        .take(MAX_TRAIL)
        .find(|c| !".?:*_~".contains(*c))
        .is_some_and(|c| c.is_ascii_alphanumeric() || "/&=#%+-@$".contains(c))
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
    use super::{Kind, Node, split_autolinks};

    #[test]
    fn localhost_and_email_addresses_become_links() {
        let links: Vec<String> = split_autolinks("see http://localhost:3000/a or bo@ex.co.")
            .into_iter()
            .filter(|node| node.kind == Kind::Link)
            .map(|node| node.text)
            .collect();
        assert_eq!(links, ["http://localhost:3000/a", "mailto:bo@ex.co"]);
    }

    /// The links and the kinds around them, as `strong(https://a.io)`.
    fn links(source: &str) -> String {
        fn walk(nodes: &[Node], out: &mut Vec<String>) {
            for node in nodes {
                let mut inner = Vec::new();
                walk(&node.children, &mut inner);
                match node.kind {
                    Kind::Link => out.push(node.text.clone()),
                    Kind::Emphasis | Kind::Strong | Kind::Strikethrough => {
                        out.push(format!("{}({})", node.kind.name(), inner.join(" ")));
                    }
                    _ => out.append(&mut inner),
                }
            }
        }
        let mut out = Vec::new();
        walk(&crate::parse(source), &mut out);
        out.join(" ")
    }

    #[test]
    fn emphasis_around_an_address_ends_it_whatever_follows() {
        for after in [
            "。", "，", "、", "！", "(note)", "[1]", ";", "です", "」", ")", ".", "", " f", "\"q\"",
        ] {
            for (open, close, kind) in [
                ("**", "**", "strong(https://a.io/x)"),
                ("*", "*", "emphasis(https://a.io/x)"),
                ("~~", "~~", "strikethrough(https://a.io/x)"),
                ("***", "***", "emphasis(strong(https://a.io/x))"),
                ("**see ", "**", "strong(https://a.io/x)"),
                ("*a **", "***", "emphasis(strong(https://a.io/x))"),
            ] {
                let source = format!("{open}https://a.io/x{close}{after}");
                assert_eq!(links(&source), kind, "{source}");
            }
        }
        for after in ["。", "(note)", ";", ""] {
            assert_eq!(links(&format!("_https://a.io/x_{after}")), "emphasis(https://a.io/x)");
            assert_eq!(
                links(&format!("**_https://a.io/x_**{after}")),
                "strong(emphasis(https://a.io/x))"
            );
            assert_eq!(
                links(&format!("**~~https://a.io/x~~**{after}")),
                "strong(strikethrough(https://a.io/x))"
            );
        }
    }

    #[test]
    fn an_address_keeps_the_marks_that_belong_to_it() {
        for address in [
            "https://a.io/x*y*z",
            "https://a.io/**/x",
            "https://a.io/_next/a_b_",
            "https://a.io/_a_/b",
            "https://a.io/~~x~~/~bob",
            "https://a.io/*.js",
        ] {
            let end = address.trim_end_matches('_');
            assert_eq!(links(&format!("{address} and")), end);
            assert_eq!(links(&format!("**{address}**;")), format!("strong({end})"));
            assert_eq!(links(&format!("a **b** c {address} d")), format!("strong() {end}"));
        }
        // Emphasis of the paragraph before is not open any more.
        assert_eq!(links("**a\n\nhttps://a.io/x**;y"), "https://a.io/x**;y");
        assert_eq!(links("bob_a_b@x.io **c**"), "mailto:bob_a_b@x.io strong()");
        assert_eq!(
            links("**[a](https://a.io/_x_(y))**; _b_"),
            "strong(https://a.io/_x_(y)) emphasis()"
        );
    }

    /// What is drawn while a text arrives may still change, but not to a worse reading of it.
    #[test]
    fn emphasis_around_an_address_holds_while_more_text_arrives() {
        let source = "**https://a.io/x**。次は_https://b.io/y_z";
        let closed = "**https://a.io/x**".len();
        for end in closed..=source.len() {
            if source.is_char_boundary(end) {
                assert!(
                    links(&source[..end]).starts_with("strong(https://a.io/x)"),
                    "{}",
                    &source[..end]
                );
            }
        }
    }

    #[test]
    fn a_www_address_in_any_case_gets_a_scheme() {
        assert_eq!(split_autolinks("WWW.Example.com")[0].text, "http://WWW.Example.com");
    }
}
