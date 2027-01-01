use super::*;

#[test]
fn kitty_named_keys_and_associated_text_are_preserved() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[57358;1u\x1b[97;1;9u", 1);
    assert!(matches!(
        result.events[0].event,
        InputEvent::Key(KeyEvent { key: Key::Named(ref name), .. }) if name == "caps-lock"
    ));
    assert!(matches!(
        result.events[1].event,
        InputEvent::Key(KeyEvent { text: Some(ref text), .. }) if text == "\t"
    ));
    assert!(matches!(
        result.events[1].event,
        InputEvent::Key(KeyEvent { protocol: KeyboardProtocol::Kitty, .. })
    ));
}

#[test]
fn kitty_decodes_super_hyper_release_and_base_layout_fields() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[97:65:99;10:2u\x1b[97;17:3u\x1b[97;33u", 1);

    assert!(matches!(
        result.events[0].event,
        InputEvent::Key(KeyEvent {
            key: Key::Character('a'),
            modifiers,
            phase: KeyPhase::Repeat,
            shifted_key: Some('A'),
            base_layout_key: Some('c'),
            protocol: KeyboardProtocol::Kitty,
            ..
        }) if modifiers.bits() == Modifiers::SHIFT | Modifiers::SUPER
    ));
    assert!(matches!(
        result.events[1].event,
        InputEvent::Key(KeyEvent {
            modifiers,
            phase: KeyPhase::Release,
            protocol: KeyboardProtocol::Kitty,
            ..
        }) if modifiers.bits() == Modifiers::HYPER
    ));
    assert!(matches!(
        result.events[2].event,
        InputEvent::Key(KeyEvent { modifiers, phase: KeyPhase::Press, .. })
            if modifiers.bits() == Modifiers::META
    ));
}

#[test]
fn ambiguous_kitty_super_functional_reports_are_rejected() {
    for input in [b"\x1b[1;9A".as_slice(), b"\x1b[3;9~"] {
        let mut parser = InputParser::new();
        let complete = parser.feed(input, 1).events;
        assert!(matches!(
            complete.as_slice(),
            [TerminalInputEvent {
                event: InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. },
                ..
            }]
        ));

        let mut split = InputParser::new();
        let mut split_events = Vec::new();
        for (index, byte) in input.iter().enumerate() {
            split_events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
        }
        assert_eq!(split_events, complete);
    }
}

#[test]
fn kitty_shifted_alternate_without_shift_is_not_guessed() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[97:65;1u", 1);

    assert!(matches!(
        result.events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. },
            ..
        }]
    ));
}

#[test]
fn kitty_text_only_events_emit_text_once_and_split_stably() {
    let input = b"\x1b[0;;65:33u";
    let mut parser = InputParser::new();
    let complete = parser.feed(input, 1).events;
    assert!(matches!(
        complete.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "A!"
    ));

    let mut split = InputParser::new();
    let mut split_events = Vec::new();
    for (index, byte) in input.iter().enumerate() {
        split_events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
    }
    assert_eq!(split_events, complete);
}

#[test]
fn kitty_text_only_requires_nonempty_valid_associated_text() {
    for input in [b"\x1b[0;;u".as_slice(), b"\x1b[0;;:65u", b"\x1b[0;;65::33u", b"\x1b[0;;65:u"] {
        let mut parser = InputParser::new();
        let result = parser.feed(input, 1);
        assert!(result.events.iter().all(|record| matches!(
            record.event,
            InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
        )));

        let mut split = InputParser::new();
        let mut split_events = Vec::new();
        for (index, byte) in input.iter().enumerate() {
            split_events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
        }
        assert_eq!(split_events, result.events);
    }
}

#[test]
fn kitty_associated_text_allows_pua_but_key_codes_do_not() {
    let mut parser = InputParser::new();
    let text = parser.feed(b"\x1b[0;;57344u", 1).events;
    assert!(matches!(
        text.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(value), .. }] if value == "\u{e000}"
    ));

    let mut parser = InputParser::new();
    let key_with_text = parser.feed(b"\x1b[97;1;57344u", 1).events;
    assert!(matches!(
        key_with_text.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Key(KeyEvent { text: Some(value), .. }),
            ..
        }] if value == "\u{e000}"
    ));

    let mut parser = InputParser::new();
    let pua_key = parser.feed(b"\x1b[57344;1u", 1).events;
    assert!(matches!(
        pua_key.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. },
            ..
        }]
    ));
}

#[test]
fn kitty_modifier_event_subfields_must_be_complete() {
    for input in [b"\x1b[97;:2u".as_slice(), b"\x1b[97;1:u"] {
        let mut parser = InputParser::new();
        let complete = parser.feed(input, 1).events;
        assert!(complete.iter().all(|record| matches!(
            record.event,
            InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
        )));

        let mut split = InputParser::new();
        let mut split_events = Vec::new();
        for (index, byte) in input.iter().enumerate() {
            split_events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
        }
        assert_eq!(split_events, complete);
    }
}

#[test]
fn classic_csi_key_reports_retain_classic_provenance() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[1;5A", 1);
    assert!(matches!(
        result.events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Key(KeyEvent { protocol: KeyboardProtocol::Classic, .. }),
            ..
        }]
    ));
}

#[test]
fn kitty_keyboard_query_reply_keeps_flags_typed_and_strips_private_marker() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[?31u", 1);
    assert!(matches!(
        result.events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Reply {
                kind: InputReplyKind::Csi,
                command,
                payload,
            },
            ..
        }] if command == "u" && payload == "31"
    ));
}

#[test]
fn a_terminal_known_to_speak_kitty_gives_super_and_hyper_with_functional_keys() {
    let (arrow, f3) = (Key::Up, Key::Function(3));
    for (input, key, modifiers, phase) in [
        ("\x1b[1;9A", arrow.clone(), Modifiers::SUPER, KeyPhase::Press),
        ("\x1b[1;17A", arrow.clone(), Modifiers::HYPER, KeyPhase::Press),
        ("\x1b[1;10:3A", arrow.clone(), Modifiers::SUPER | Modifiers::SHIFT, KeyPhase::Release),
        // With Caps Lock and Num Lock on.
        ("\x1b[1;201A", arrow, Modifiers::SUPER, KeyPhase::Press),
        ("\x1b[1;9H", Key::Home, Modifiers::SUPER, KeyPhase::Press),
        ("\x1b[3;9~", Key::Delete, Modifiers::SUPER, KeyPhase::Press),
        ("\x1b[15;17~", Key::Function(5), Modifiers::HYPER, KeyPhase::Press),
        ("\x1b[1;9P", Key::Function(1), Modifiers::SUPER, KeyPhase::Press),
        ("\x1b[1;9R", f3, Modifiers::SUPER, KeyPhase::Press),
    ] {
        let mut whole = InputParser::new();
        whole.set_keys_disambiguated(true);
        let events = whole.feed(input.as_bytes(), 1).events;
        let [TerminalInputEvent { event: InputEvent::Key(event), .. }] = events.as_slice() else {
            panic!("one key from {input:?}: {events:?}")
        };
        assert_eq!(
            (&event.key, event.modifiers.bits(), event.phase),
            (&key, modifiers, phase),
            "{input:?}"
        );

        let mut split = InputParser::new();
        split.set_keys_disambiguated(true);
        let mut parts = Vec::new();
        for (at, byte) in (1..).zip(input.as_bytes()) {
            parts.extend(split.feed(std::slice::from_ref(byte), at).events);
        }
        assert_eq!(parts, events, "{input:?}");
    }
}

#[test]
fn unsupported_modifier_bits_become_typed_controls() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[1;17A", 1);
    assert!(matches!(
        result.events[0].event,
        InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
    ));
}

#[test]
fn parser_is_split_stable_and_reports_timeout_and_eof() {
    let mut parser = InputParser::with_limits(InputParserLimits {
        sequence_timeout_ms: 10,
        standalone_escape_timeout_ms: 10,
        ..InputParserLimits::default()
    })
    .expect("limits");
    assert!(parser.feed(b"\x1b[1;5", 1).events.is_empty(), "nothing is emitted");
    assert!(matches!(
        parser.feed(b"A", 2).events[0].event,
        InputEvent::Key(KeyEvent { key: Key::Up, .. })
    ));
    assert!(parser.feed(b"\x1b[", 3).events.is_empty(), "nothing is emitted");
    assert!(matches!(
        parser.feed(b"", 14).events[0].event,
        InputEvent::Error(InputParserError { code: InputErrorCode::SequenceTimeout, .. })
    ));
    assert!(matches!(parser.eof(15).last().map(|event| &event.event), Some(InputEvent::Eof)));
}

#[test]
fn parser_keeps_text_before_malformed_input_diagnostic() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"ok\xff", 1);

    assert!(matches!(result.events[0].event, InputEvent::Text(ref text) if text == "ok"));
    assert!(matches!(
        result.events[1].event,
        InputEvent::Error(InputParserError { code: InputErrorCode::MalformedUtf8, .. })
    ));
}

#[test]
fn parser_preserves_route_and_external_semantics() {
    let mut parser = InputParser::new();
    assert!(parser.begin_route("next", 1).is_empty(), "nothing is emitted");
    assert_eq!(parser.session_generation(), 1);
    let resize = parser.resize(80, 24, 2);
    assert!(matches!(resize[0].event, InputEvent::Resize(TerminalSize { columns: 80, rows: 24 })));
    let signal = parser.signal(TerminalSignal::Suspend, 3);
    assert!(matches!(signal[0].event, InputEvent::Signal(TerminalSignal::Suspend)));
    assert_eq!(resize[0].route_generation, "next");
}

#[test]
fn resize_fences_replies_only_when_the_size_changed() {
    let mut parser = InputParser::new();
    let generation = parser.session_generation();
    let kept = parser.resize_unchanged(80, 24, 2);
    assert!(matches!(kept[0].event, InputEvent::Resize(TerminalSize { columns: 80, rows: 24 })));
    assert_eq!(kept[0].session_generation, generation);
    assert_eq!(parser.session_generation(), generation, "an unchanged size fences nothing");

    let changed = parser.resize(100, 30, 3);
    assert_eq!(changed[0].session_generation, generation, "the record keeps the observed stamp");
    assert_eq!(parser.session_generation(), generation + 1);
}

#[test]
fn bracketed_paste_is_opaque_split_stable_and_exactly_once() {
    let input = "\x1b[200~A\n\x1b[I👩‍💻e\u{301}\x1b[201~";
    let mut parser = InputParser::new();
    let result = parser.feed(input.as_bytes(), 1);
    assert!(matches!(
        result.events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }]
            if text == "A\n\x1b[I👩‍💻e\u{301}"
    ));
    assert_eq!(parser.state(), InputParserState::Ground);

    let mut split = InputParser::new();
    let mut events = Vec::new();
    for (index, byte) in input.as_bytes().iter().enumerate() {
        events.extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
    }
    assert_eq!(events, result.events);
}

#[test]
fn partial_paste_parser_clones_share_chunks_and_diverge_safely() {
    let mut parser = InputParser::new();
    parser.feed(b"\x1b[200~", 1);
    let prefix = "a".repeat(80);
    parser.feed(prefix.as_bytes(), 2);
    let mut fork = parser.clone();
    let parser_tail = parser.paste_bytes.tail.as_ref().expect("paste chunk");
    let fork_tail = fork.paste_bytes.tail.as_ref().expect("shared paste chunk");
    assert!(std::sync::Arc::ptr_eq(parser_tail, fork_tail));

    parser.feed(b"-original", 3);
    fork.feed(b"-fork", 3);
    let original = parser.feed(b"\x1b[201~", 4);
    let forked = fork.feed(b"\x1b[201~", 4);
    let original_text = format!("{prefix}-original");
    let forked_text = format!("{prefix}-fork");

    assert!(matches!(
        original.events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text == &original_text
    ));
    assert!(matches!(
        forked.events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text == &forked_text
    ));
}

#[test]
fn malformed_and_oversized_paste_are_bounded_and_recover() {
    let mut malformed = InputParser::new();
    let malformed_bytes =
        [b'\x1b', b'[', b'2', b'0', b'0', b'~', 0xff, b'\x1b', b'[', b'2', b'0', b'1', b'~'];
    let malformed_result = malformed.feed(&malformed_bytes, 1);
    assert!(matches!(
        malformed_result.events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text == "\u{fffd}"
    ));
    assert_eq!(malformed.state(), InputParserState::Ground);
    assert!(matches!(
        malformed.feed(b"next", 2).events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "next"
    ));

    let mut oversized = InputParser::with_limits(InputParserLimits {
        max_paste_bytes: 3,
        ..InputParserLimits::default()
    })
    .expect("limits");
    let oversized_result = oversized.feed(b"\x1b[200~abcd\x1b[201~", 1);
    assert!(matches!(
        oversized_result.events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Error(InputParserError { code: InputErrorCode::LimitExceeded, .. }),
            ..
        }]
    ));
    assert_eq!(oversized.state(), InputParserState::Ground);
    assert!(matches!(
        oversized.feed(b"next", 2).events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "next"
    ));
}

#[test]
fn interrupted_paste_clears_on_timeout_and_route_change() {
    let mut timed_out = InputParser::with_limits(InputParserLimits {
        sequence_timeout_ms: 10,
        standalone_escape_timeout_ms: 10,
        ..InputParserLimits::default()
    })
    .expect("limits");
    assert!(timed_out.feed(b"\x1b[200~partial", 1).events.is_empty(), "nothing is emitted");
    assert!(matches!(
        timed_out.advance(11).as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Error(InputParserError {
                code: InputErrorCode::SequenceTimeout,
                ..
            }),
            ..
        }]
    ));
    assert_eq!(timed_out.state(), InputParserState::Ground);
    assert!(matches!(timed_out.feed_with_route(b"stale\x1b[201~", 12, "0").events.as_slice(), []));
    assert!(matches!(
        timed_out.feed(b"next", 13).events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "next"
    ));

    let mut routed = InputParser::new();
    assert!(routed.feed(b"\x1b[200~old", 1).events.is_empty(), "nothing is emitted");
    assert!(routed.begin_route("next", 2).is_empty(), "nothing is emitted");
    assert!(
        routed.feed_with_route(b"\x1b[201~", 3, "next").events.is_empty(),
        "nothing is emitted"
    );
    assert!(matches!(
        routed
            .feed_with_route(b"\x1b[200~new\x1b[201~", 4, "next")
            .events
            .as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text == "new"
    ));

    let mut stale_route = InputParser::new();
    assert!(stale_route.feed(b"\x1b[200~old", 1).events.is_empty(), "nothing is emitted");
    assert!(stale_route.begin_route("new", 2).is_empty(), "nothing is emitted");
    assert!(matches!(
        stale_route.feed_with_route(b"\x1b[201~", 3, "old").events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Error(InputParserError {
                code: InputErrorCode::RouteTailQuarantined,
                ..
            }),
            ..
        }]
    ));
    assert!(matches!(
        stale_route.feed_with_route(b"fresh", 4, "new").events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
    ));

    let mut current_route = InputParser::new();
    assert!(current_route.feed(b"\x1b[200~old", 1).events.is_empty(), "nothing is emitted");
    assert!(current_route.begin_route("new", 2).is_empty(), "nothing is emitted");
    assert!(
        current_route.feed_with_route(b"stale", 3, "new").events.is_empty(),
        "nothing is emitted"
    );
    assert!(
        current_route.feed_with_route(b"\x1b[201~", 4, "new").events.is_empty(),
        "nothing is emitted"
    );
    assert!(matches!(
        current_route.feed_with_route(b"fresh", 5, "new").events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
    ));
}

#[test]
fn interrupted_paste_quarantine_covers_lifecycle_fences_reset_and_expiry() {
    for operation in 0..5 {
        let mut parser = InputParser::new();
        assert!(parser.feed(b"\x1b[200~old", 1).events.is_empty(), "nothing is emitted");
        match operation {
            0 => {
                let _ = parser.composition(CompositionPhase::Cancel, "", 0, 2);
            }
            1 => assert!(matches!(
                parser.signal(TerminalSignal::Suspend, 2).as_slice(),
                [TerminalInputEvent { event: InputEvent::Signal(TerminalSignal::Suspend), .. }]
            )),
            2 => {
                assert!(matches!(
                    parser.signal(TerminalSignal::Interrupt, 2).as_slice(),
                    [TerminalInputEvent {
                        event: InputEvent::Signal(TerminalSignal::Interrupt),
                        ..
                    }]
                ));
            }
            3 => parser.reset(),
            _ => assert!(matches!(
                parser.resize(80, 24, 2).as_slice(),
                [TerminalInputEvent { event: InputEvent::Resize(_), .. }]
            )),
        }
        let route = parser.route_generation().to_owned();
        assert!(
            parser.feed_with_route(b"stale\x1b[201~", 3, &route).events.is_empty(),
            "nothing is emitted"
        );
        assert!(matches!(
            parser.feed(b"fresh", 4).events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
        ));
    }

    let mut expiring = InputParser::with_limits(InputParserLimits {
        sequence_timeout_ms: 10,
        standalone_escape_timeout_ms: 10,
        ..InputParserLimits::default()
    })
    .expect("limits");
    assert!(expiring.feed(b"\x1b[200~old", 1).events.is_empty(), "nothing is emitted");
    assert!(matches!(
        expiring.advance(11).as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Error(InputParserError {
                code: InputErrorCode::SequenceTimeout,
                ..
            }),
            ..
        }]
    ));
    assert!(expiring.advance(22).is_empty(), "nothing is emitted");
    assert!(matches!(
        expiring.feed_with_route(b"fresh", 23, "0").events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
    ));
}

#[test]
fn kitty_disambiguated_enter_tab_and_backspace_keep_their_modifiers() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[13;5u\x1b[13;2u\x1b[13;3u\x1b[9;5u\x1b[127;3u", 1);
    let reports: Vec<_> = result
        .events
        .iter()
        .map(|record| match &record.event {
            InputEvent::Key(KeyEvent {
                key, modifiers, protocol: KeyboardProtocol::Kitty, ..
            }) => (key.clone(), modifiers.bits()),
            other => panic!("expected a Kitty key, got {other:?}"),
        })
        .collect();

    assert_eq!(
        reports,
        [
            (Key::Enter, Modifiers::CONTROL),
            (Key::Enter, Modifiers::SHIFT),
            (Key::Enter, Modifiers::ALT),
            (Key::Tab, Modifiers::CONTROL),
            (Key::Backspace, Modifiers::ALT),
        ]
    );
}

#[test]
fn kitty_csi_u_masks_caps_lock_and_num_lock_bits_without_dropping_keys() {
    let mut parser = InputParser::new();
    // 65 = 1 + 64 (Caps Lock), 129 = 1 + 128 (Num Lock),
    // 198 = 1 + 64 + 128 + 1 (Shift) + 4 (Ctrl), 73 = 1 + 64 + 8 (Super) with release (:3).
    let result = parser.feed(b"\x1b[97;65u\x1b[97;129u\x1b[97;198u\x1b[97;73:3u", 1);
    let reports: Vec<_> = result
        .events
        .iter()
        .map(|record| match &record.event {
            InputEvent::Key(KeyEvent {
                key,
                modifiers,
                phase,
                protocol: KeyboardProtocol::Kitty,
                ..
            }) => (key.clone(), modifiers.bits(), *phase),
            other => panic!("expected a Kitty key, got {other:?}"),
        })
        .collect();

    assert_eq!(
        reports,
        [
            (Key::Character('a'), 0, KeyPhase::Press),
            (Key::Character('a'), 0, KeyPhase::Press),
            (Key::Character('a'), Modifiers::SHIFT | Modifiers::CONTROL, KeyPhase::Press),
            (Key::Character('a'), Modifiers::SUPER, KeyPhase::Release),
        ]
    );
}

#[test]
fn a_slow_paste_is_one_paste_however_long_it_takes() {
    let mut parser = InputParser::new();
    let mut events = parser.feed(b"\x1b[200~", 0).events;
    for at_ms in [3_000, 6_000, 9_000, 12_000] {
        events.extend(parser.advance(at_ms));
        events.extend(parser.feed(b"rm x\n", at_ms).events);
    }
    events.extend(parser.feed(b"\x1b[201~", 12_001).events);
    assert!(matches!(
        events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }]
            if *text == "rm x\n".repeat(4)
    ));
}

#[test]
fn a_stalled_paste_discards_its_late_tail_until_it_falls_silent() {
    let mut parser = InputParser::new();
    parser.feed(b"\x1b[200~head", 0);
    assert!(matches!(
        parser.advance(5_000).as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Error(InputParserError {
                code: InputErrorCode::SequenceTimeout,
                ..
            }),
            ..
        }]
    ));
    for at_ms in [8_000, 11_000, 14_000] {
        assert_eq!(parser.advance(at_ms), []);
        assert_eq!(parser.feed(b"late\n", at_ms).events, []);
    }
    assert_eq!(parser.pending_deadline_at_ms(), Some(19_000));
    assert_eq!(parser.advance(19_000), []);
    assert_eq!(parser.pending_deadline_at_ms(), None);
    assert!(matches!(
        parser.feed(b"typed", 19_001).events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "typed"
    ));
}

#[test]
fn a_slow_over_limit_paste_is_discarded_to_its_end() {
    let mut parser = InputParser::with_limits(InputParserLimits {
        max_paste_bytes: 3,
        ..InputParserLimits::default()
    })
    .expect("limits");
    let mut events = parser.feed(b"\x1b[200~abcd", 0).events;
    for at_ms in [3_000, 6_000, 9_000] {
        events.extend(parser.advance(at_ms));
        events.extend(parser.feed(b"rm x\n", at_ms).events);
    }
    events.extend(parser.feed(b"\x1b[201~", 9_001).events);
    assert!(matches!(
        events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Error(InputParserError { code: InputErrorCode::LimitExceeded, received, .. }),
            ..
        }] if received == "paste of 19 bytes exceeds the 3 byte limit"
    ));
    assert_eq!(parser.state(), InputParserState::Ground);
}

#[test]
fn a_paste_keeps_its_text_around_a_stray_byte() {
    assert!(matches!(
        InputParser::new().feed(b"\x1b[200~a\xffb\x1b[201~", 0).events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text == "a\u{fffd}b"
    ));
}

#[test]
fn a_lone_ctrl_c_ends_the_discard_of_a_broken_paste() {
    for ctrl_c in [&b"\x03"[..], b"\x1b[99;5u", b"\x1b[99;133u"] {
        let mut stalled = InputParser::new();
        stalled.feed(b"\x1b[200~head", 0);
        stalled.advance(5_000);
        assert_eq!(stalled.feed(b"late\x03", 6_000).events, []);
        let mut over_limit = InputParser::with_limits(InputParserLimits {
            max_paste_bytes: 3,
            ..InputParserLimits::default()
        })
        .expect("limits");
        over_limit.feed(b"\x1b[200~abcd", 6_000);
        for parser in [&mut stalled, &mut over_limit] {
            let mut events = parser.feed(ctrl_c, 6_001).events;
            // The over-limit paste is reported as it ends.
            events.retain(|event| !matches!(event.event, InputEvent::Error(_)));
            assert!(
                matches!(
                    events.as_slice(),
                    [TerminalInputEvent { event: InputEvent::Key(key), .. }]
                        if matches!(key.key, Key::Character('c') | Key::Control('c'))
                ),
                "{ctrl_c:?} {:?} {events:?}",
                parser.state()
            );
            assert_eq!(parser.state(), InputParserState::Ground);
            assert_eq!(parser.pending_deadline_at_ms(), None);
        }
    }
}

fn decoded_keys(bytes: &[u8]) -> Vec<(Key, u16)> {
    let mut parser = InputParser::new();
    parser
        .feed(bytes, 1)
        .events
        .iter()
        .filter_map(|event| match &event.event {
            InputEvent::Key(key) => Some((key.key.clone(), key.modifiers.bits())),
            _ => None,
        })
        .collect()
}

#[test]
fn kitty_lock_bits_on_legacy_form_keys_are_ignored() {
    // Bytes recorded from Kitty 0.32.2 with flag 1 set and Num Lock (128) or Caps Lock (64) on.
    assert_eq!(
        decoded_keys(b"\x1b[1;129A\x1b[1;65B\x1b[5;129~\x1b[15;65~\x1b[1;133A\x1b[3;129~"),
        vec![
            (Key::Up, 0),
            (Key::Down, 0),
            (Key::PageUp, 0),
            (Key::Function(5), 0),
            (Key::Up, Modifiers::CONTROL),
            (Key::Delete, 0),
        ]
    );
}

#[test]
fn kitty_f1_f2_f4_csi_forms_decode() {
    // Kitty with flag 1 sends F1 as CSI P, F2 as CSI Q, F4 as CSI S (F3 stays CSI 13 ~).
    assert_eq!(
        decoded_keys(b"\x1b[P\x1b[Q\x1b[13~\x1b[S\x1b[1;5P\x1b[1;129P"),
        vec![
            (Key::Function(1), 0),
            (Key::Function(2), 0),
            (Key::Function(3), 0),
            (Key::Function(4), 0),
            (Key::Function(1), Modifiers::CONTROL),
            (Key::Function(1), 0),
        ]
    );
}
