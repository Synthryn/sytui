//! A terminal reply is never typed text or a key, however the reads split it.

use super::*;

const REPLY: &[u8] = b"\x1b_Gi=48,p=25;OK\x1b\\";

fn reply() -> InputEvent {
    InputEvent::Reply {
        kind: InputReplyKind::Apc,
        command: String::from("Gi=48,p=25"),
        payload: String::from("OK"),
    }
}

fn text(value: &str) -> InputEvent {
    InputEvent::Text(String::from(value))
}

fn escape() -> InputEvent {
    InputEvent::Key(KeyEvent::plain(Key::Escape))
}

/// Feed like the native session does: what one feed hands back is fed on.
fn feed(parser: &mut InputParser, bytes: &[u8], at_ms: u64) -> Vec<InputEvent> {
    let mut events = Vec::new();
    let mut unread = bytes.to_vec();
    while !unread.is_empty() {
        let result = parser.feed(&unread, at_ms);
        assert!(result.accepted_bytes > 0, "the parser makes progress");
        events.extend(result.events.into_iter().map(|record| record.event));
        unread = result.remainder;
    }
    events
}

fn without_errors(events: Vec<InputEvent>) -> Vec<InputEvent> {
    events.into_iter().filter(|event| !matches!(event, InputEvent::Error(_))).collect()
}

fn short_timeouts() -> InputParser {
    InputParser::with_limits(InputParserLimits {
        sequence_timeout_ms: 10,
        standalone_escape_timeout_ms: 10,
        ..InputParserLimits::default()
    })
    .expect("limits")
}

#[test]
fn a_kitty_reply_is_one_reply_at_every_split() {
    for first in 0..=REPLY.len() {
        for second in first..=REPLY.len() {
            let mut parser = InputParser::new();
            let mut events = feed(&mut parser, &REPLY[..first], 1);
            events.extend(feed(&mut parser, &REPLY[first..second], 2));
            events.extend(feed(&mut parser, &REPLY[second..], 3));
            assert_eq!(events, [reply()], "split at {first} and {second}");
            assert_eq!(parser.state(), InputParserState::Ground);
        }
    }
}

#[test]
fn keys_around_a_kitty_reply_stay_apart_from_it_at_every_split() {
    let input = [b"ab".as_slice(), REPLY, b"cd\r"].concat();
    for split in 0..=input.len() {
        let mut parser = InputParser::new();
        let mut events = feed(&mut parser, &input[..split], 1);
        events.extend(feed(&mut parser, &input[split..], 2));
        let typed = events
            .iter()
            .filter_map(|event| match event {
                InputEvent::Text(typed) => Some(typed.as_str()),
                _ => None,
            })
            .collect::<String>();
        assert_eq!(typed, "abcd", "split at {split}");
        let others = events
            .into_iter()
            .filter(|event| !matches!(event, InputEvent::Text(_)))
            .collect::<Vec<_>>();
        assert_eq!(others, [reply(), InputEvent::Key(KeyEvent::plain(Key::Enter))]);
    }
}

#[test]
fn bel_does_not_end_an_apc_string_and_its_bytes_are_not_typed() {
    let mut parser = InputParser::new();
    let events = feed(&mut parser, b"\x1b_Gi=1;OK\x07typed\x1b\\after", 1);
    assert!(
        matches!(
            events.as_slice(),
            [InputEvent::Reply { kind: InputReplyKind::Apc, command, .. }, InputEvent::Text(after)]
                if command == "Gi=1" && after == "after"
        ),
        "{events:?}"
    );
}

#[test]
fn an_oversized_apc_string_is_dropped_whole_wherever_the_limit_falls() {
    for body in 0..48 {
        let mut input = b"\x1b_G".to_vec();
        input.extend(std::iter::repeat_n(b'z', body));
        input.extend_from_slice(b"\x1b\\\x1b[A");
        for split in 0..=input.len() {
            let mut parser = InputParser::with_limits(InputParserLimits {
                max_apc_bytes: 16,
                ..InputParserLimits::default()
            })
            .expect("limits");
            let mut events = feed(&mut parser, &input[..split], 1);
            events.extend(feed(&mut parser, &input[split..], 2));
            let events = without_errors(events)
                .into_iter()
                .filter(|event| !matches!(event, InputEvent::Reply { .. }))
                .collect::<Vec<_>>();
            assert_eq!(
                events,
                [InputEvent::Key(KeyEvent::plain(Key::Up))],
                "body of {body} bytes split at {split}"
            );
        }
    }
}

#[test]
fn an_unterminated_apc_string_ends_at_the_sequence_timeout() {
    for body in [4, 64] {
        let mut parser = InputParser::with_limits(InputParserLimits {
            max_apc_bytes: 16,
            sequence_timeout_ms: 10,
            ..InputParserLimits::default()
        })
        .expect("limits");
        let mut input = b"\x1b_G".to_vec();
        input.extend(std::iter::repeat_n(b'z', body));
        assert_eq!(without_errors(feed(&mut parser, &input, 1)), []);
        assert_eq!(without_errors(feed(&mut parser, b"swallowed", 5)), []);
        assert_eq!(parser.pending_deadline_at_ms(), Some(11));
        let timed_out = parser.advance(11);
        assert!(matches!(
            timed_out.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::SequenceTimeout,
                    ..
                }),
                ..
            }]
        ));
        assert_eq!(feed(&mut parser, b"next", 12), [text("next")]);
    }
}

#[test]
fn a_reply_tail_read_after_the_escape_window_is_still_the_reply() {
    // Late by the feed's own clock: no timer ran in between.
    let mut parser = short_timeouts();
    assert_eq!(feed(&mut parser, b"ab\x1b", 100), [text("ab")]);
    assert_eq!(feed(&mut parser, &[&REPLY[1..], b"chart"].concat(), 400), [reply(), text("chart")]);

    // The timer already gave the ESC up as an Escape key: the tail is still no text.
    let mut parser = short_timeouts();
    assert_eq!(feed(&mut parser, b"\x1b", 100), []);
    let flushed = parser.advance(110).into_iter().map(|record| record.event).collect::<Vec<_>>();
    assert_eq!(flushed, [escape()]);
    assert_eq!(feed(&mut parser, &[&REPLY[1..], b"chart"].concat(), 111), [reply(), text("chart")]);

    // Other reply families split the same way.
    for tail in [b"[3;4R".as_slice(), b"[?62;22c", b"]11;rgb:1e1e/1e1e/2e2e\x07", b"P1$r0m\x1b\\"] {
        let mut parser = short_timeouts();
        assert_eq!(feed(&mut parser, b"\x1b", 100), []);
        assert_eq!(parser.advance(110).len(), 1);
        let events = feed(&mut parser, tail, 111);
        assert!(
            matches!(events.as_slice(), [InputEvent::Reply { .. }]),
            "{:?} gave {events:?}",
            String::from_utf8_lossy(tail)
        );
    }
}

#[test]
fn an_escape_key_press_is_still_an_escape_key() {
    let mut parser = short_timeouts();
    assert_eq!(feed(&mut parser, b"\x1b", 100), []);
    let flushed = parser.advance(110).into_iter().map(|record| record.event).collect::<Vec<_>>();
    assert_eq!(flushed, [escape()]);
    assert_eq!(feed(&mut parser, b"chart", 111), [text("chart")]);

    // Typed after Escape, late: an introducer with no terminator in the read is typing.
    for typed in ["_G", "P", "]", "[", "[A", "x"] {
        let mut parser = short_timeouts();
        assert_eq!(feed(&mut parser, b"\x1b", 100), []);
        assert_eq!(
            feed(&mut parser, typed.as_bytes(), 400),
            [escape(), text(typed)],
            "Escape, then {typed:?}"
        );
    }

    // Typing between the flushed Escape and a complete control string keeps both apart.
    let mut parser = short_timeouts();
    assert_eq!(feed(&mut parser, b"\x1b", 100), []);
    assert_eq!(parser.advance(110).len(), 1);
    assert_eq!(feed(&mut parser, b"x", 111), [text("x")]);
    assert_eq!(feed(&mut parser, b"_G", 112), [text("_G")]);

    // Inside the window the next byte still decides: Alt+x.
    let mut parser = short_timeouts();
    assert_eq!(feed(&mut parser, b"\x1b", 100), []);
    assert!(matches!(
        feed(&mut parser, b"x", 105).as_slice(),
        [InputEvent::Key(KeyEvent { key: Key::Character('x'), modifiers, .. })]
            if modifiers.bits() == Modifiers::ALT
    ));
}

#[test]
fn a_resize_signal_or_composition_inside_a_reply_drops_the_rest_of_it() {
    for cut in 2..REPLY.len() {
        for operation in 0..3 {
            let mut parser = InputParser::new();
            assert_eq!(feed(&mut parser, &REPLY[..cut], 1), []);
            match operation {
                0 => assert_eq!(parser.resize(80, 24, 2).len(), 1),
                1 => assert_eq!(parser.signal(TerminalSignal::WindowChange, 2).len(), 1),
                _ => assert_eq!(parser.composition(CompositionPhase::Cancel, "", 0, 2).len(), 1),
            }
            assert_eq!(
                feed(&mut parser, &[&REPLY[cut..], b"ok"].concat(), 3),
                [text("ok")],
                "operation {operation} after {cut} bytes"
            );
        }
    }

    // After a lone ESC the stream is not cut either: the reply arrives whole.
    let mut parser = InputParser::new();
    assert_eq!(feed(&mut parser, b"\x1b", 1), []);
    assert_eq!(parser.resize(80, 24, 2).len(), 1);
    assert_eq!(feed(&mut parser, &[&REPLY[1..], b"ok"].concat(), 3), [reply(), text("ok")]);
}

#[test]
fn an_escape_key_read_just_before_a_resize_signal_or_composition_is_never_lost() {
    let device_attributes = InputEvent::Reply {
        kind: InputReplyKind::Csi,
        command: String::from("c"),
        payload: String::from("62;22"),
    };
    for operation in 0..3 {
        let interrupt = |parser: &mut InputParser, at_ms| match operation {
            0 => parser.resize(80, 24, at_ms).len(),
            1 => parser.signal(TerminalSignal::WindowChange, at_ms).len(),
            _ => parser.composition(CompositionPhase::Cancel, "", 0, at_ms).len(),
        };
        // Its window elapses with no further read.
        let mut parser = InputParser::new();
        assert_eq!(feed(&mut parser, b"\x1b", 0), []);
        assert_eq!(interrupt(&mut parser, 1), 1);
        assert_eq!(parser.pending_deadline_at_ms(), Some(50), "operation {operation}");
        assert_eq!(advance(&mut parser, 50), [escape()], "operation {operation}");

        // The next read is a reply of its own.
        let mut parser = InputParser::new();
        assert_eq!(feed(&mut parser, b"\x1b", 0), []);
        assert_eq!(interrupt(&mut parser, 1), 1);
        assert_eq!(
            feed(&mut parser, b"\x1b[?62;22c", 2),
            [escape(), device_attributes.clone()],
            "operation {operation}"
        );
    }
}

fn control_c() -> InputEvent {
    InputEvent::Key(KeyEvent::plain(Key::Control('c')))
}

#[test]
fn an_unterminated_string_swallows_one_second_from_its_introducer_whatever_arrives() {
    for introducer in [b"\x1b_G".as_slice(), b"\x1bPq", b"\x1b]0;z", b"\x9f"] {
        for resized in [false, true] {
            let mut parser = InputParser::new();
            assert_eq!(feed(&mut parser, introducer, 1_000), []);
            if resized {
                assert_eq!(parser.resize(80, 24, 1_050).len(), 1);
            }
            for at_ms in (1_100..2_000).step_by(100) {
                assert_eq!(feed(&mut parser, b"swallowed\x03", at_ms), []);
                assert_eq!(parser.pending_deadline_at_ms(), Some(2_000), "not re-armed");
            }
            assert_eq!(
                without_errors(feed(&mut parser, b"\x03", 2_000)),
                [control_c()],
                "{:?}, resized {resized}",
                String::from_utf8_lossy(introducer)
            );
            assert_eq!(parser.state(), InputParserState::Ground);
        }
    }
}

#[test]
fn an_unterminated_string_swallows_no_more_than_the_sequence_byte_limit() {
    let limit = InputParserLimits::default().max_sequence_bytes;
    for introducer in [b"\x1b_G".as_slice(), b"\x1bPq", b"\x1b]0;z"] {
        for resized in [false, true] {
            let mut parser = InputParser::new();
            assert_eq!(feed(&mut parser, introducer, 1), []);
            if resized {
                assert_eq!(parser.resize(80, 24, 1).len(), 1);
            }
            // Mouse motion keeps arriving, each report with an ESC a discard must not restart on.
            let reports = b"\x1b[<35;1;1M".repeat(limit / 10);
            assert_eq!(without_errors(feed(&mut parser, &reports[..limit - 100], 1)), []);
            let after = without_errors(feed(&mut parser, &[&reports[..200], b"\x03"].concat(), 1));
            assert_eq!(
                after.last(),
                Some(&control_c()),
                "{:?}, resized {resized}",
                String::from_utf8_lossy(introducer)
            );
        }
    }
}

fn advance(parser: &mut InputParser, at_ms: u64) -> Vec<InputEvent> {
    parser.advance(at_ms).into_iter().map(|record| record.event).collect()
}

const REPLY_BODY: &[u8] = b"_Gi=48,p=25;OK";

#[test]
fn a_reply_tail_spanning_reads_after_the_escape_window_is_still_the_reply() {
    // Late by the feed's own clock: the ESC is still pending and no Escape key is owed.
    let mut parser = InputParser::new();
    assert_eq!(feed(&mut parser, b"\x1b", 0), []);
    assert_eq!(feed(&mut parser, REPLY_BODY, 300), []);
    assert_eq!(parser.pending_deadline_at_ms(), Some(1_000), "bounded from the ESC");
    assert_eq!(feed(&mut parser, b"\x1b", 301), []);
    assert_eq!(feed(&mut parser, b"\\chart", 302), [reply(), text("chart")]);

    // The timer already published Escape: the tail right behind it is still no typing.
    let mut parser = InputParser::new();
    assert_eq!(feed(&mut parser, b"\x1b", 0), []);
    assert_eq!(advance(&mut parser, 50), [escape()]);
    assert_eq!(parser.pending_deadline_at_ms(), Some(70), "the gate for a late string");
    assert_eq!(feed(&mut parser, REPLY_BODY, 69), []);
    assert_eq!(parser.pending_deadline_at_ms(), Some(1_000), "bounded from the ESC");
    assert_eq!(feed(&mut parser, b"\x1b\\chart", 400), [reply(), text("chart")]);
}

#[test]
fn an_introducer_typed_after_escape_is_never_lost() {
    for typed in ["_", "P", "]"] {
        // Past the gate the key is text at once, whether or not a timer closed the gate.
        for close_gate in [false, true] {
            let mut parser = InputParser::new();
            assert_eq!(feed(&mut parser, b"\x1b", 0), []);
            assert_eq!(advance(&mut parser, 50), [escape()]);
            if close_gate {
                assert_eq!(advance(&mut parser, 70), []);
                assert_eq!(parser.pending_deadline_at_ms(), None);
            }
            assert_eq!(feed(&mut parser, typed.as_bytes(), 70), [text(typed)], "{typed:?}");
            assert_eq!(
                feed(&mut parser, b"ab\r", 71),
                [text("ab"), InputEvent::Key(KeyEvent::plain(Key::Enter))]
            );
        }

        // Inside the gate it is held with the keys after it, to one second from the ESC.
        let mut parser = InputParser::new();
        assert_eq!(feed(&mut parser, b"\x1b", 0), []);
        assert_eq!(advance(&mut parser, 50), [escape()]);
        assert_eq!(feed(&mut parser, typed.as_bytes(), 69), []);
        assert_eq!(feed(&mut parser, b"ab\r", 500), []);
        assert_eq!(parser.pending_deadline_at_ms(), Some(1_000));
        assert_eq!(advance(&mut parser, 999), []);
        assert_eq!(
            advance(&mut parser, 1_000),
            [text(&format!("{typed}ab")), InputEvent::Key(KeyEvent::plain(Key::Enter))],
            "{typed:?}"
        );
        assert_eq!(feed(&mut parser, b"c", 1_001), [text("c")]);

        // Read while the ESC was still pending: the Escape key is delivered with the keys.
        let mut parser = InputParser::new();
        assert_eq!(feed(&mut parser, b"\x1b", 0), []);
        assert_eq!(feed(&mut parser, typed.as_bytes(), 300), []);
        assert_eq!(feed(&mut parser, b"x", 400), []);
        assert_eq!(
            feed(&mut parser, b"y", 1_000),
            [escape(), text(&format!("{typed}x")), text("y")]
        );
    }
}

#[test]
fn a_provisional_string_longer_than_typing_is_terminal_output() {
    let mut parser = InputParser::new();
    assert_eq!(feed(&mut parser, b"\x1b", 0), []);
    let mut body = b"_G".to_vec();
    body.extend(std::iter::repeat_n(b'z', MAX_INPUT_BUFFER_BYTES));
    assert_eq!(feed(&mut parser, &body, 300), []);
    assert_eq!(without_errors(advance(&mut parser, 1_000)), []);
    assert_eq!(feed(&mut parser, b"next", 1_001), [text("next")]);
}

#[test]
fn an_escape_inside_a_late_reply_tail_does_not_end_it() {
    for tail in [b"_abc\x1bXdef\x1b\\after".as_slice(), b"]0;a\x1b\x1b\\b\x07after"] {
        let mut parser = InputParser::new();
        assert_eq!(feed(&mut parser, b"\x1b", 0), []);
        assert_eq!(advance(&mut parser, 50), [escape()]);
        let events = feed(&mut parser, tail, 500);
        assert!(
            matches!(events.as_slice(), [InputEvent::Reply { .. }, InputEvent::Text(after)] if after == "after"),
            "{:?} gave {events:?}",
            String::from_utf8_lossy(tail)
        );
    }
    // An ESC that takes the following `\` as payload leaves the string open.
    assert!(!completes_escape_sequence(b"_a\x1b\x1b\\"));
}

#[test]
fn a_string_is_bounded_from_its_escape_in_time_and_bytes() {
    let mut parser = InputParser::new();
    assert_eq!(feed(&mut parser, b"\x1b", 0), []);
    assert_eq!(feed(&mut parser, b"_", 49), []);
    assert_eq!(parser.pending_deadline_at_ms(), Some(1_000));
    assert_eq!(feed(&mut parser, b"\x03", 999), []);
    assert_eq!(feed(&mut parser, b"\x03", 1_000), [escape(), text("_"), control_c(), control_c()]);
}

#[test]
fn the_escape_is_the_first_counted_byte_and_the_byte_past_the_limit_is_input_again() {
    for split in [0, 1] {
        let mut parser = InputParser::with_limits(InputParserLimits {
            max_sequence_bytes: 8,
            ..InputParserLimits::default()
        })
        .expect("limits");
        let input = b"\x1b_abcdefghij";
        let mut events = feed(&mut parser, &input[..split], 1);
        events.extend(feed(&mut parser, &input[split..], 2));
        assert_eq!(without_errors(events), [text("ghij")], "split at {split}");
    }
}

#[test]
fn a_clipboard_data_chunk_is_one_reply_at_every_split() {
    // A full 4096-byte chunk is 5464 base64 bytes, past the old 4096-byte string limit.
    let chunk = "A".repeat(5464);
    let input = format!("\x1b]5522;type=read:status=DATA:mime=aW1hZ2UvcG5n;{chunk}\x1b\\");
    for split in (0..=input.len()).step_by(997) {
        let mut parser = InputParser::new();
        let mut events = feed(&mut parser, &input.as_bytes()[..split], 1);
        events.extend(feed(&mut parser, &input.as_bytes()[split..], 2));
        let expected = InputEvent::Reply {
            kind: InputReplyKind::Osc,
            command: String::from("5522"),
            payload: format!("type=read:status=DATA:mime=aW1hZ2UvcG5n;{chunk}"),
        };
        assert_eq!(events, [expected], "split at {split}");
    }
}

#[test]
fn a_clipboard_mode_report_is_a_reply_and_other_modes_stay_controls() {
    let mut parser = InputParser::new();
    let events = feed(&mut parser, b"\x1b[?5522;2$y\x1b[?1048;2$y", 1);
    assert_eq!(
        events[0],
        InputEvent::Reply {
            kind: InputReplyKind::Csi,
            command: String::from("y"),
            payload: String::from("5522;2"),
        }
    );
    assert!(!matches!(events[1], InputEvent::Reply { .. }), "{events:?}");
}

#[test]
fn a_graphics_answer_in_two_reads_is_one_record() {
    for split in 1..REPLY.len() {
        let mut parser = InputParser::new();
        let mut events = feed(&mut parser, &REPLY[..split], 1);
        events.extend(feed(&mut parser, &REPLY[split..], 30));
        assert!(matches!(events.as_slice(), [InputEvent::Reply { .. }]), "{split}: {events:?}");
    }
}

#[test]
fn a_graphics_answer_past_its_deadline_is_never_typed() {
    // Split inside the string, and between its ESC and `\`.
    for split in (3..REPLY.len()).chain([1]) {
        let mut parser = InputParser::new();
        let mut events = feed(&mut parser, &REPLY[..split], 1);
        if split > 1 {
            events.extend(advance(&mut parser, 1_500));
        }
        events.extend(feed(&mut parser, &REPLY[split..], 6_000));
        let typed = without_errors(events)
            .into_iter()
            .filter(|event| !matches!(event, InputEvent::Reply { .. }))
            .filter(|event| *event != escape())
            .collect::<Vec<_>>();
        assert_eq!(typed, [], "split at {split}");
        assert_eq!(feed(&mut parser, b"next", 6_100), [text("next")], "split at {split}");
    }
}

#[test]
fn a_device_status_answer_is_a_reply() {
    let events = feed(&mut InputParser::new(), b"\x1b[0n", 1);
    assert!(
        matches!(
            events.as_slice(),
            [InputEvent::Reply { kind: InputReplyKind::Csi, command, payload }]
                if command == "n" && payload == "0"
        ),
        "{events:?}"
    );
}

#[test]
fn a_reply_that_began_before_the_first_question_is_dropped_wherever_it_ends() {
    let waiting = b"a\x1b[?62;4cb\x1b_Gi=48,p=25;OK\x1b\\";
    for split in 0..=waiting.len() {
        let mut parser = InputParser::new();
        parser.disown_waiting_replies(split as u64);
        let mut events = feed(&mut parser, waiting, 1);
        events.extend(feed(&mut parser, REPLY, 2));
        // A reply counts from its first byte on.
        let old = [(1, "c"), (10, "Gi=48,p=25")]
            .into_iter()
            .filter(|(start, _)| split <= *start)
            .map(|(_, command)| command);
        let commands = events.iter().filter_map(|event| match event {
            InputEvent::Reply { command, .. } => Some(command.as_str()),
            _ => None,
        });
        assert!(commands.eq(old.chain(["Gi=48,p=25"])), "{split}: {events:?}");
        let typed = events.iter().filter_map(|event| match event {
            InputEvent::Text(text) => Some(text.as_str()),
            _ => None,
        });
        assert_eq!(typed.collect::<String>(), "ab", "{split}");
        assert_eq!(parser.waiting_bytes(), 0);
    }
}

#[test]
fn a_new_route_still_owes_the_waiting_bytes_it_has_not_read() {
    let mut parser = InputParser::new();
    parser.disown_waiting_replies(REPLY.len() as u64 + 1);
    assert_eq!(feed(&mut parser, b"a", 1), [text("a")]);
    parser.begin_route("next", 2);
    assert_eq!(feed(&mut parser, REPLY, 3), []);
    assert_eq!(feed(&mut parser, REPLY, 4), [reply()]);
}
