#![expect(
    clippy::expect_used,
    reason = "Contract fixtures use immediate-failure setup assertions in actual tests."
)]

use sytui_protocol::SemanticEvent;
use sytui_terminal::{
    AssembledInput, CompositionPhase, InputErrorCode, InputEvent, InputParser, InputParserLimits,
    Key, KeyboardProtocol, TerminalEventAssembler, TerminalInputEvent,
};

fn only_event(parser: &mut InputParser, input: &str, at_ms: u64) -> TerminalInputEvent {
    let result = parser.feed(input.as_bytes(), at_ms);
    assert_eq!(result.remainder, [] as [u8; 0]);
    assert_eq!(result.events.len(), 1);
    result.events.into_iter().next().expect("one parser event")
}

#[test]
fn legacy_utf8_commits_preserve_dead_key_combining_and_full_width_text_once() {
    let corpus = ["é", "e\u{301}", "界Ａ"];
    let mut parser = InputParser::new();

    for (index, expected) in corpus.into_iter().enumerate() {
        let record = only_event(&mut parser, expected, (index + 1) as u64);
        assert!(matches!(record.event, InputEvent::Text(text) if text == expected));
    }

    let expected = "e\u{301}界Ａ";
    let mut parser = InputParser::new();
    let mut committed = String::new();
    for (index, byte) in expected.as_bytes().iter().copied().enumerate() {
        for record in parser.feed(&[byte], (index + 1) as u64).events {
            let InputEvent::Text(text) = record.event else {
                panic!("expected committed text event")
            };
            committed.push_str(&text);
        }
    }
    assert_eq!(committed, expected);
}

#[test]
fn kitty_associated_text_keeps_physical_key_and_dead_key_commit_distinct() {
    let mut parser = InputParser::new();
    let record = only_event(&mut parser, "\x1b[101;1;233u", 1);
    let InputEvent::Key(key) = &record.event else { panic!("expected Kitty key event") };
    assert_eq!(key.key, Key::Character('e'));
    assert_eq!(key.protocol, KeyboardProtocol::Kitty);
    assert_eq!(key.text.as_deref(), Some("é"));

    let mut event_assembler =
        TerminalEventAssembler::new(sytui_protocol::SessionId::new(1).expect("session"))
            .expect("assembler");
    let protocol = event_assembler.assemble(record).expect("assembled key");
    let AssembledInput::Protocol(events) = protocol else { panic!("expected protocol key event") };
    let [SemanticEvent::Key { key, text, .. }] = events.as_slice() else {
        panic!("expected one protocol key event")
    };
    assert_eq!(key.as_str(), "e");
    assert!(text.as_ref().is_some_and(|value| value.as_str() == "é"));
}

#[test]
fn terminal_owned_preedit_limits_reject_oversized_updates_and_recover() {
    let limits = InputParserLimits { max_text_bytes: 4, ..InputParserLimits::default() };
    let mut parser = InputParser::with_limits(limits).expect("limits");

    let start = parser.composition(CompositionPhase::Start, "é", 1, 1);
    assert!(matches!(start.as_slice(), [TerminalInputEvent {
        event: InputEvent::Composition { phase: CompositionPhase::Start, preedit, cursor: 1 },
        ..
    }] if preedit == "é"));

    let rejected = parser.composition(CompositionPhase::Update, "界界", 2, 2);
    assert!(matches!(rejected.as_slice(), [TerminalInputEvent {
        event: InputEvent::Error(error),
        ..
    }] if error.code == InputErrorCode::LimitExceeded));

    let end = parser.composition(CompositionPhase::End, "é", 1, 3);
    assert!(matches!(end.as_slice(), [TerminalInputEvent {
        event: InputEvent::Composition { phase: CompositionPhase::End, preedit, cursor: 1 },
        ..
    }] if preedit == "é"));
}
