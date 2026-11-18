//! Property tests for the input parser. `PROPTEST_CASES=20000 cargo test -p sytui-terminal
//! key::tests::property` runs a longer search than the default case count.

use proptest::prelude::*;

use super::*;

/// Complete terminal-shaped fragments, so generated streams reach the escape, paste, mouse,
/// string-control and UTF-8 states that uniformly random bytes almost never reach.
const FRAGMENTS: &[&[u8]] = &[
    b"\x1b[A",
    b"\x1bOB",
    b"\x1b\x1b[A",
    b"\x1b[1;5D",
    b"\x1b[3~",
    b"\x1b[97;5u",
    b"\x1b[97:65;2u",
    b"\x1b[27;5;13~",
    b"\x1b[200~pasted\x1b[201~",
    b"\x1b[201~",
    b"\x1b[<0;5;7M",
    b"\x1b[<0;5;7m",
    b"\x1b[I",
    b"\x1b[O",
    b"\x1b]0;title\x07",
    b"\x1b]52;c;aGk=\x1b\\",
    b"\x1bP1$r\x1b\\",
    b"\x1b\\",
    b"\x1b[?1;2c",
    b"\r",
    b"\x03",
    b"\x7f",
    b"a",
    b"hello",
    b"\xc3\xa9",
    b"\xe6\xbc\xa2",
    b"\xf0\x9f\x98\x80",
    b";",
    b"1",
];

/// Streams that end in the ground state. A read that stops inside a control string is taken as
/// typing once its time bound passes, and one that does not stop there is a reply, so the read
/// boundary is meaningful for an unfinished string (see `terminal_reply_tests`). Every complete
/// stream must be independent of where its reads end.
fn stream() -> impl Strategy<Value = Vec<u8>> {
    let text = any::<char>()
        .prop_filter("a character that is not a control", |character| !character.is_control())
        .prop_map(|character| character.to_string().into_bytes());
    let piece = prop_oneof![
        3 => proptest::sample::select(FRAGMENTS).prop_map(<[u8]>::to_vec),
        1 => text,
    ];
    proptest::collection::vec(piece, 0..12).prop_map(|pieces| pieces.concat())
}

/// Merge adjacent text records, because a feed boundary legitimately ends a text run.
fn normalized(events: Vec<TerminalInputEvent>) -> Vec<InputEvent> {
    let mut merged: Vec<InputEvent> = Vec::new();
    for record in events {
        if let (InputEvent::Text(next), Some(InputEvent::Text(last))) =
            (&record.event, merged.last_mut())
        {
            last.push_str(next);
        } else {
            merged.push(record.event);
        }
    }
    merged
}

fn drain(mut parser: InputParser, mut events: Vec<TerminalInputEvent>) -> Vec<InputEvent> {
    events.extend(parser.advance(10_000));
    events.extend(parser.eof(20_000));
    normalized(events)
}

proptest! {
    #[test]
    fn never_panics_on_any_bytes(bytes in proptest::collection::vec(any::<u8>(), 0..512)) {
        let mut parser = InputParser::new();
        let _fed = parser.feed(&bytes, 0);
        let _advanced = parser.advance(10_000);
        let _ended = parser.eof(20_000);
        let _plain = InputParser::new().push(&bytes);
        let _single = parse_key(&bytes);
    }

    #[test]
    fn never_panics_on_terminal_shaped_streams(bytes in stream()) {
        let mut parser = InputParser::new();
        let _fed = parser.feed(&bytes, 0);
        let _ended = parser.eof(20_000);
    }

    #[test]
    fn splitting_a_stream_anywhere_yields_the_same_events(
        bytes in stream(),
        cut in any::<prop::sample::Index>(),
    ) {
        let split = if bytes.is_empty() { 0 } else { cut.index(bytes.len() + 1) };
        let (head, tail) = bytes.split_at(split);

        let mut whole = InputParser::new();
        let events = whole.feed(&bytes, 0).events;
        prop_assume!(!whole.has_pending());
        let expected = drain(whole, events);

        let mut parts = InputParser::new();
        let mut events = parts.feed(head, 0).events;
        events.extend(parts.feed(tail, 0).events);
        let actual = drain(parts, events);

        prop_assert_eq!(actual, expected);
    }

    #[test]
    fn feeding_one_byte_at_a_time_yields_the_same_events(bytes in stream()) {
        let mut whole = InputParser::new();
        let events = whole.feed(&bytes, 0).events;
        prop_assume!(!whole.has_pending());
        let expected = drain(whole, events);

        let mut single = InputParser::new();
        let mut events = Vec::new();
        for byte in &bytes {
            events.extend(single.feed(std::slice::from_ref(byte), 0).events);
        }
        let actual = drain(single, events);

        prop_assert_eq!(actual, expected);
    }
}
