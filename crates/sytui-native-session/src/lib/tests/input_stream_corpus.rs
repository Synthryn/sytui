//! Byte corpus shared with the TypeScript parser tests (`packages/sytui/test/host/input-native-parity.test.ts`):
//! a session with no terminal behind it decodes caller-fed bytes into the events the host forwards.

use super::{prelude::*, support::*};

fn describe(event: &crate::NativeInputEvent) -> String {
    let key = event.key.as_deref().unwrap_or("");
    let modifiers = event.modifiers.as_deref().unwrap_or_default().join("+");
    match event.kind.as_str() {
        "key" => format!(
            "key {key} {} [{modifiers}] text={:?}",
            event.event_type.as_deref().unwrap_or(""),
            event.text
        ),
        "mouse" => format!(
            "mouse {} {} {},{} d={} [{modifiers}]",
            event.action.as_deref().unwrap_or(""),
            event.button.as_deref().unwrap_or(""),
            event.column.unwrap_or_default(),
            event.row.unwrap_or_default(),
            event.delta.unwrap_or_default()
        ),
        "focus" => format!("focus {}", event.focused.unwrap_or_default()),
        "text" | "paste" => format!(
            "{} {:?}",
            event.kind,
            event.text.as_deref().or(event.payload.as_deref()).unwrap_or("")
        ),
        other => other.to_owned(),
    }
}

fn decode(bytes: &[&[u8]]) -> Vec<String> {
    let session = NativeSession::with_event_limit(16);
    let mut admitted = 0;
    for chunk in bytes {
        admitted += session.feed_input_handle(chunk).expect("stream bytes accepted");
    }
    let count = u32::try_from(admitted).expect("small corpus");
    drain_ready_input(&session, count).events.iter().map(describe).collect()
}

#[test]
fn caller_fed_bytes_decode_to_the_corpus_events() {
    let corpus: &[(&[u8], &[&str])] = &[
        (b"a", &["text \"a\""]),
        ("é".as_bytes(), &["text \"é\""]),
        (b"\r", &["key Enter press [] text=None"]),
        (b"\t", &["key Tab press [] text=None"]),
        (b"\x7f", &["key Backspace press [] text=None"]),
        (b"\x03", &["key c press [ctrl] text=None"]),
        (b"\x1b[A", &["key ArrowUp press [] text=None"]),
        (b"\x1b[1;5C", &["key ArrowRight press [ctrl] text=None"]),
        (b"\x1b[3~", &["key Delete press [] text=None"]),
        (b"\x1bOP", &["key F1 press [] text=None"]),
        (b"\x1b[Z", &["key Previous press [] text=None"]),
        (b"\x1bx", &["key x press [alt] text=None"]),
        (b"\x1b[97;5u", &["key a press [ctrl] text=None"]),
        (b"\x1b[13;2u", &["key Enter press [shift] text=None"]),
        (b"\x1b[1;3A", &["key ArrowUp press [alt] text=None"]),
        (b"\x1b[<0;2;3M", &["mouse press primary 1,2 d=0 []"]),
        (b"\x1b[<0;2;3m", &["mouse release primary 1,2 d=0 []"]),
        (b"\x1b[<2;10;11M", &["mouse press secondary 9,10 d=0 []"]),
        (b"\x1b[<64;5;5M", &["mouse wheel none 4,4 d=-1 []"]),
        (b"\x1b[<35;4;4M", &["mouse move none 3,3 d=0 []"]),
        (b"\x1b[I", &["focus true"]),
        (b"\x1b[O", &["focus false"]),
        (b"\x1b[200~hi\x1b[201~", &["paste \"hi\""]),
        (
            b"\x1b[<0;2;3M\x1b[<0;2;3m",
            &["mouse press primary 1,2 d=0 []", "mouse release primary 1,2 d=0 []"],
        ),
    ];
    for (bytes, expected) in corpus {
        assert_eq!(decode(&[bytes]), *expected, "{bytes:?}");
    }
}

#[test]
fn caller_fed_bytes_decode_the_same_when_split_across_reads() {
    assert_eq!(decode(&[b"\x1b[<0;2", b";3M"]), ["mouse press primary 1,2 d=0 []"]);
    assert_eq!(decode(&[b"\x1b", b"[1;5C"]), ["key ArrowRight press [ctrl] text=None"]);
    assert_eq!(decode(&[b"\x1b[200~h", b"i\x1b[201", b"~"]), ["paste \"hi\""]);
}
