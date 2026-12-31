//! What a child tells its terminal through OSC strings.

use super::{ChildVtFeed, ChildVtParser};

/// Longest OSC 52 string kept, in base64 bytes.
const MAX_CLIPBOARD_BYTES: usize = 1024 * 1024;

impl ChildVtParser {
    /// A title over the limit is cut there instead of dropped.
    pub(super) fn title_is_full(&self, limit: usize) -> bool {
        // Two bytes stay free for the terminator, which counts against the limit.
        self.sequence_len.saturating_add(2) >= limit
            && (self.string.starts_with(b"0;") || self.string.starts_with(b"2;"))
    }

    /// Clipboard text is far longer than any other control string.
    pub(super) fn string_limit(&self) -> usize {
        if self.string.starts_with(b"52;") {
            self.limits.max_escape_bytes.max(MAX_CLIPBOARD_BYTES)
        } else {
            self.limits.max_escape_bytes
        }
    }

    /// Reads the finished OSC. A clipboard query is ignored: a child must not read the clipboard.
    pub(super) fn finish_string(&mut self, result: &mut ChildVtFeed) {
        let string = std::mem::take(&mut self.string);
        let Some((code, rest)) = split_field(&string) else { return };
        match code {
            b"0" | b"2" => {
                // A cut may fall inside a character; its first bytes are not part of the title.
                let whole = match std::str::from_utf8(rest) {
                    Err(error) if error.error_len().is_none() => &rest[..error.valid_up_to()],
                    _ => rest,
                };
                let title = String::from_utf8_lossy(whole);
                result.notices.title =
                    Some(title.chars().filter(|character| !character.is_control()).collect());
            }
            b"52" => {
                let text = split_field(rest)
                    .and_then(|(_, data)| decode_base64(data))
                    .and_then(|bytes| String::from_utf8(bytes).ok());
                if text.is_some() {
                    result.notices.clipboard = text;
                }
            }
            _ => {}
        }
    }
}

fn split_field(bytes: &[u8]) -> Option<(&[u8], &[u8])> {
    let at = bytes.iter().position(|byte| *byte == b';')?;
    Some((&bytes[..at], &bytes[at + 1..]))
}

/// Whether `bytes` ends inside a multi-byte UTF-8 character.
pub(super) fn awaits_continuation(bytes: &[u8]) -> bool {
    let tail = &bytes[bytes.len().saturating_sub(3)..];
    let Some(back) = tail.iter().rev().position(|byte| byte & 0xC0 != 0x80) else { return false };
    let width = match tail[tail.len() - 1 - back] {
        0xC2..=0xDF => 2,
        0xE0..=0xEF => 3,
        0xF0..=0xF4 => 4,
        _ => 1,
    };
    back + 1 < width
}

fn decode_base64(input: &[u8]) -> Option<Vec<u8>> {
    let end = input.iter().rposition(|byte| *byte != b'=').map_or(0, |last| last + 1);
    let digits = &input[..end];
    if digits.len() % 4 == 1 {
        return None;
    }
    let mut output = Vec::with_capacity(digits.len() / 4 * 3 + 2);
    let mut pending = 0_u32;
    let mut bits = 0_u32;
    for digit in digits {
        let value = match digit {
            b'A'..=b'Z' => digit - b'A',
            b'a'..=b'z' => digit - b'a' + 26,
            b'0'..=b'9' => digit - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        pending = (pending << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            output.push((pending >> bits).to_be_bytes()[3]);
            pending &= (1 << bits) - 1;
        }
    }
    Some(output)
}

#[cfg(test)]
mod tests {
    use super::super::{ChildVtNotices, ChildVtParser, parse_child_vt};

    fn title(bytes: &[u8]) -> Option<String> {
        parse_child_vt(bytes).notices.title
    }

    #[test]
    fn titles_are_reported_whichever_way_they_end() {
        assert_eq!(title(b"\x1b]0;one\x07"), Some(String::from("one")));
        assert_eq!(title(b"\x1b]2;two; still\x1b\\"), Some(String::from("two; still")));
        assert_eq!(title(b"\x1b]2;\x07"), Some(String::new()));
        assert_eq!(title(b"\x1b]0;cancelled\x18"), None);
        assert_eq!(title(b"\x1b]8;;https://example.com\x07"), None);
    }

    #[test]
    fn a_title_keeps_characters_that_hold_the_c1_terminator_byte() {
        let feed = parse_child_vt("\u{1b}]2;日本\u{7}x".as_bytes());
        assert_eq!(feed.notices.title, Some(String::from("日本")));
        assert_eq!(feed.operations.len(), 1);
        assert_eq!(title(b"\x1b]2;plain\x9c"), Some(String::from("plain")));
    }

    #[test]
    fn clipboard_text_is_decoded_across_feeds_and_queries_are_ignored() {
        let mut parser = ChildVtParser::new();
        let mut notices = ChildVtNotices::default();
        notices.merge(parser.feed(b"\x1b]52;c;aGVs").notices);
        assert_eq!(notices, ChildVtNotices::default());
        notices.merge(parser.feed(b"bG8=\x07").notices);
        assert_eq!(notices.clipboard, Some(String::from("hello")));
        assert_eq!(parse_child_vt(b"\x1b]52;c;?\x07").notices.clipboard, None);
        assert_eq!(parse_child_vt(b"\x1b]52;c;a*b\x07").notices.clipboard, None);
    }

    #[test]
    fn a_long_clipboard_write_is_kept_and_an_endless_one_is_dropped() {
        let write = |groups: usize| {
            let mut parser = ChildVtParser::new();
            let mut notices = ChildVtNotices::default();
            let bytes = [b"\x1b]52;c;".as_slice(), &b"YWFh".repeat(groups), b"\x07"].concat();
            for part in bytes.chunks(4096) {
                notices.merge(parser.feed(part).notices);
            }
            notices.clipboard.map(|text| text.len())
        };
        assert_eq!(write(50_000), Some(150_000));
        assert_eq!(write(300_000), None);
    }

    #[test]
    fn a_long_title_is_cut_between_characters() {
        let title = parse_child_vt(&[b"\x1b]0;".as_slice(), &b"a".repeat(400), b"\x07x"].concat());
        let title = title.notices.title.unwrap_or_default();
        assert!((200..=256).contains(&title.len()) && title.bytes().all(|byte| byte == b'a'));
        // Two-byte characters: the cut may not leave half of one.
        let wide = parse_child_vt(
            &[b"\x1b]2;".as_slice(), "é".repeat(400).as_bytes(), b"\x1b\\"].concat(),
        );
        assert!(wide.notices.title.unwrap_or_default().chars().all(|character| character == 'é'));
    }

    #[test]
    fn a_dropped_clipboard_text_is_reported() {
        let mut parser = ChildVtParser::new();
        let mut notices = ChildVtNotices::default();
        let bytes = [b"\x1b]52;c;".as_slice(), &b"YWFh".repeat(300_000), b"\x07"].concat();
        for part in bytes.chunks(4096) {
            notices.merge(parser.feed(part).notices);
        }
        assert!(notices.clipboard_refused && notices.clipboard.is_none());
    }

    #[test]
    fn bells_are_counted_but_not_the_one_that_ends_a_string() {
        assert_eq!(parse_child_vt(b"\x07a\x07\x1b]0;t\x07").notices.bells, 2);
    }
}
