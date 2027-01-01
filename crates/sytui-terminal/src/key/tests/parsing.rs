use super::*;

#[test]
fn parses_control_and_arrow_keys() {
    assert_eq!(parse_key(b"\x1b[A"), Ok(Key::Up));
    assert_eq!(parse_key(b"\x1bOB"), Ok(Key::Down));
    assert_eq!(parse_key(b"\r"), Ok(Key::Enter));
    assert_eq!(parse_key(b"\x03"), Ok(Key::Control('c')));
}

#[test]
fn line_feed_is_ctrl_j_while_carriage_return_stays_enter() {
    assert_eq!(parse_key(b"\n"), Ok(Key::Control('j')));
    assert_eq!(parse_key(b"\r"), Ok(Key::Enter));
    let mut parser = InputParser::new();
    assert_eq!(
        parser.feed(b"\x1b[200~a\nb\x1b[201~", 0).events[0].event,
        InputEvent::Paste(String::from("a\nb"))
    );
}

#[test]
fn escape_b_and_f_are_alt_characters() {
    for (bytes, key) in [(&b"\x1bb"[..], 'b'), (&b"\x1bf"[..], 'f')] {
        let mut parser = InputParser::new();
        let events = parser.feed(bytes, 0).events;
        assert!(matches!(&events[0].event, InputEvent::Key(event)
            if event.key == Key::Character(key) && event.modifiers.bits() == Modifiers::ALT));
    }
}

#[test]
fn parses_the_legacy_control_punctuation_keys() {
    assert_eq!(parse_key(b"\x1c"), Ok(Key::Control('\\')));
    assert_eq!(parse_key(b"\x1d"), Ok(Key::Control(']')));
    assert_eq!(parse_key(b"\x1e"), Ok(Key::Control('^')));
    assert_eq!(parse_key(b"\x1f"), Ok(Key::Control('_')));
}

#[test]
fn maps_kitty_keypad_codepoints_exactly() {
    let expected = [
        "kp-0",
        "kp-1",
        "kp-2",
        "kp-3",
        "kp-4",
        "kp-5",
        "kp-6",
        "kp-7",
        "kp-8",
        "kp-9",
        "kp-decimal",
        "kp-divide",
        "kp-multiply",
        "kp-subtract",
        "kp-add",
        "kp-enter",
        "kp-equal",
        "kp-separator",
        "kp-left",
        "kp-right",
        "kp-up",
        "kp-down",
        "kp-pageup",
        "kp-pagedown",
        "kp-home",
        "kp-end",
        "kp-insert",
        "kp-delete",
        "kp-begin",
    ];

    for (code, name) in (57399..=57427).zip(expected) {
        assert_eq!(key_from_codepoint(code), Some(Key::Named(String::from(name))));
    }
}

#[test]
fn parses_kitty_keypad_begin_classic_routes() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[1E\x1b[57427~", 1);

    assert!(matches!(
        result.events.as_slice(),
        [
            TerminalInputEvent {
                event: InputEvent::Key(KeyEvent {
                    key: Key::Named(name),
                    protocol: KeyboardProtocol::Classic,
                    modifiers,
                    phase: KeyPhase::Press,
                    ..
                }),
                ..
            },
            TerminalInputEvent {
                event: InputEvent::Key(KeyEvent {
                    key: Key::Named(second_name),
                    protocol: KeyboardProtocol::Classic,
                    modifiers: second_modifiers,
                    phase: KeyPhase::Press,
                    ..
                }),
                ..
            }
        ] if name == "kp-begin"
            && second_name == "kp-begin"
            && modifiers.bits() == 0
            && second_modifiers.bits() == 0
    ));
}

#[test]
fn keypad_begin_classic_routes_require_exact_parameters() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[1;2E\x1b[57427;2~\x1b[?57427~", 1);

    assert!(result.events.iter().all(|event| matches!(
        event.event,
        InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
    )));
}

#[test]
fn parses_one_unicode_character() {
    assert_eq!(parse_key("界".as_bytes()), Ok(Key::Character('界')));
    assert_eq!(parse_key("界a".as_bytes()), Err(KeyParseError::UnsupportedSequence));
}

#[test]
fn rejects_unbounded_or_malformed_input() {
    assert_eq!(parse_key(&[]), Err(KeyParseError::Empty));
    assert_eq!(parse_key(&[0xff]), Err(KeyParseError::InvalidUtf8));
    assert_eq!(parse_key(&[b'x'; MAX_INPUT_BUFFER_BYTES + 1]), Err(KeyParseError::TooLong));
}

#[test]
fn parser_can_start_at_a_shared_ownership_generation() {
    let parser = InputParser::with_generation(17, "direct").expect("generation");
    assert_eq!(parser.session_generation(), 17);
    assert_eq!(parser.route_generation(), "direct");
    assert_eq!(
        InputParser::with_generation(17, "").expect_err("empty route"),
        KeyParseError::InvalidConfiguration
    );
}

#[test]
fn parser_preserves_modifier_kitty_paste_focus_and_control_records() {
    let mut parser = InputParser::new();
    let result = parser.feed(b"\x1b[1;5A\x1b[97:65:99;6:2u\x1b[I\x1b[200~draft\x1b[201~", 1);
    assert!(matches!(result.events[0].event, InputEvent::Key(KeyEvent { key: Key::Up, .. })));
    assert!(matches!(
        result.events[1].event,
        InputEvent::Key(KeyEvent { phase: KeyPhase::Repeat, .. })
    ));
    assert!(matches!(result.events[2].event, InputEvent::Focus(true)));
    assert!(matches!(result.events[3].event, InputEvent::Paste(ref text) if text == "draft"));
}

#[test]
fn parser_offsets_semantic_events_at_sequence_starts() {
    let sgr = b"\x1b[<0;2;3M";
    let arrow = b"\x1b[A";
    let focus = b"\x1b[I";
    let input = [b"x".as_slice(), sgr, arrow, focus].concat();
    let mut parser = InputParser::new();
    let (result, offsets) = parser.feed_with_generation_and_offsets(&input, 1, 0, "0");

    assert!(matches!(
        result.events.as_slice(),
        [
            TerminalInputEvent { event: InputEvent::Text(text), .. },
            TerminalInputEvent { event: InputEvent::Mouse(_), .. },
            TerminalInputEvent { event: InputEvent::Key(KeyEvent { key: Key::Up, .. }), .. },
            TerminalInputEvent { event: InputEvent::Focus(true), .. },
        ] if text == "x"
    ));
    assert_eq!(
        offsets,
        [None, Some(1), Some((1 + sgr.len()) as u64), Some((1 + sgr.len() + arrow.len()) as u64),]
    );
}

#[test]
fn parser_offsets_split_sgr_and_x10_at_their_first_byte() {
    let mut parser = InputParser::new();
    let sgr = b"\x1b[<0;2;3M";
    let (first, first_offsets) = parser.feed_with_generation_and_offsets(&sgr[..5], 1, 0, "0");
    assert!(first.events.is_empty(), "nothing is emitted");
    assert!(first_offsets.is_empty(), "nothing is emitted");

    let (rest, rest_offsets) = parser.feed_with_generation_and_offsets(&sgr[5..], 2, 0, "0");
    assert!(matches!(rest.events[0].event, InputEvent::Mouse(_)));
    assert_eq!(rest_offsets, [Some(0)]);

    let x10_start = sgr.len() as u64;
    let (header, header_offsets) = parser.feed_with_generation_and_offsets(b"\x1b[M", 3, 0, "0");
    assert!(header.events.is_empty(), "nothing is emitted");
    assert!(header_offsets.is_empty(), "nothing is emitted");
    let (payload, payload_offsets) = parser.feed_with_generation_and_offsets(&[96, 33], 4, 0, "0");
    assert!(payload.events.is_empty(), "nothing is emitted");
    assert!(payload_offsets.is_empty(), "nothing is emitted");
    let (last, last_offsets) = parser.feed_with_generation_and_offsets(&[34], 5, 0, "0");
    assert!(matches!(last.events[0].event, InputEvent::Mouse(_)));
    assert_eq!(last_offsets, [Some(x10_start)]);
}

#[test]
fn parser_offsets_skip_malformed_and_timed_out_discarded_prefixes() {
    let mut parser = InputParser::new();
    let malformed = b"\x1b[1;\x80";
    let (invalid, invalid_offsets) = parser.feed_with_generation_and_offsets(malformed, 1, 0, "0");
    assert!(matches!(invalid.events[0].event, InputEvent::Error(_)));
    assert_eq!(invalid_offsets, [None]);
    let (key, key_offsets) = parser.feed_with_generation_and_offsets(b"\x1b[A", 2, 0, "0");
    assert!(matches!(key.events[0].event, InputEvent::Key(_)));
    assert_eq!(key_offsets, [Some(malformed.len() as u64)]);

    let mut parser = InputParser::with_limits(InputParserLimits {
        sequence_timeout_ms: 10,
        standalone_escape_timeout_ms: 10,
        ..InputParserLimits::default()
    })
    .expect("limits");
    parser.feed_with_generation_and_offsets(b"\x1b[1;", 1, 0, "0");
    let (timed_out, offsets) = parser.advance_with_offsets(11);
    assert!(matches!(timed_out[0].event, InputEvent::Error(_)));
    assert_eq!(offsets, [None]);
    let (discarded, offsets) = parser.feed_with_generation_and_offsets(b"7;A", 12, 0, "0");
    assert!(discarded.events.is_empty(), "nothing is emitted");
    assert!(offsets.is_empty(), "nothing is emitted");
    let (key, offsets) = parser.feed_with_generation_and_offsets(b"\x1b[A", 13, 0, "0");
    assert!(matches!(key.events[0].event, InputEvent::Key(_)));
    assert_eq!(offsets, [Some(7)]);
}

#[test]
fn parser_timeout_escape_keeps_its_sequence_start_offset() {
    let mut parser = InputParser::with_limits(InputParserLimits {
        sequence_timeout_ms: 10,
        standalone_escape_timeout_ms: 10,
        ..InputParserLimits::default()
    })
    .expect("limits");
    let (partial, offsets) = parser.feed_with_generation_and_offsets(b"x\x1b", 1, 0, "0");
    assert!(matches!(partial.events.as_slice(), [TerminalInputEvent {
        event: InputEvent::Text(text), ..
    }] if text == "x"));
    assert_eq!(offsets, [None]);

    let (timed_out, offsets) = parser.advance_with_offsets(11);
    assert!(matches!(
        timed_out.as_slice(),
        [TerminalInputEvent { event: InputEvent::Key(KeyEvent { key: Key::Escape, .. }), .. }]
    ));
    assert_eq!(offsets, [Some(1)]);
}

#[test]
fn standalone_escape_uses_its_own_configurable_deadline() {
    let mut parser = InputParser::new();
    assert!(parser.feed(b"\x1b", 100).events.is_empty(), "nothing is emitted");
    assert_eq!(parser.pending_deadline_at_ms(), Some(150));
    assert!(parser.advance(149).is_empty(), "nothing is emitted");
    assert_eq!(parser.advance(150)[0].event, InputEvent::Key(KeyEvent::plain(Key::Escape)));
    // What stays pending is only the gate in which a late control string may still begin.
    assert_eq!(parser.pending_deadline_at_ms(), Some(170));
    assert!(parser.advance(5_100).is_empty(), "nothing is emitted");
    assert_eq!(parser.pending_deadline_at_ms(), None);

    let mut parser = InputParser::with_limits(InputParserLimits {
        standalone_escape_timeout_ms: 125,
        ..InputParserLimits::default()
    })
    .expect("limits");
    assert!(parser.feed(b"\x1b", 1).events.is_empty(), "nothing is emitted");
    assert!(parser.advance(125).is_empty(), "nothing is emitted");
    assert_eq!(parser.advance(126)[0].event, InputEvent::Key(KeyEvent::plain(Key::Escape)));
    assert!(parser.set_standalone_escape_timeout_ms(0).is_err());
    InputParser::with_limits(InputParserLimits {
        standalone_escape_timeout_ms: 0,
        ..InputParserLimits::default()
    })
    .unwrap_err();
}

#[test]
fn escape_o_alone_is_alt_shift_o_once_the_escape_window_passes() {
    let mut parser = InputParser::new();
    // One read carries both bytes: they may still be the start of an SS3 key such as ESC O A.
    assert!(parser.feed(b"\x1bO", 100).events.is_empty(), "nothing is emitted");
    assert_eq!(parser.pending_deadline_at_ms(), Some(150));
    assert!(parser.advance(149).is_empty(), "nothing is emitted");
    let alt_o = parser.advance(150);
    assert!(matches!(
        alt_o.as_slice(),
        [TerminalInputEvent { event: InputEvent::Key(KeyEvent {
            key: Key::Character('O'), modifiers, ..
        }), .. }] if *modifiers == Modifiers::new(Modifiers::ALT).expect("alt")
    ));
    assert_eq!(parser.pending_deadline_at_ms(), None);
    assert_eq!(
        parser.feed(b"\x1bOA", 200).events[0].event,
        InputEvent::Key(KeyEvent::plain(Key::Up))
    );
}

#[test]
fn ctrl_c_right_after_escape_is_both_keys_in_one_read_or_two() {
    for reads in [vec![b"\x1b\x03".as_slice()], vec![b"\x1b".as_slice(), b"\x03".as_slice()]] {
        let mut parser = InputParser::new();
        let keys = reads
            .into_iter()
            .flat_map(|read| parser.feed(read, 1).events)
            .filter_map(|record| match record.event {
                InputEvent::Key(key) => Some(key.key),
                _ => None,
            })
            .collect::<Vec<_>>();
        assert_eq!(keys, [Key::Escape, Key::Control('c')]);
        assert!(parser.is_empty());
    }
}

#[test]
fn escape_continuations_keep_sequence_alt_and_paste_contracts() {
    let mut parser = InputParser::new();
    assert!(parser.feed(b"\x1b", 100).events.is_empty(), "nothing is emitted");
    assert_eq!(parser.feed(b"[A", 149).events[0].event, InputEvent::Key(KeyEvent::plain(Key::Up)));

    assert!(parser.feed(b"\x1b", 200).events.is_empty(), "nothing is emitted");
    assert!(parser.feed(b"[", 249).events.is_empty(), "nothing is emitted");
    assert_eq!(parser.pending_deadline_at_ms(), Some(5_249));
    assert!(parser.advance(300).is_empty(), "nothing is emitted");
    assert_eq!(parser.feed(b"A", 301).events[0].event, InputEvent::Key(KeyEvent::plain(Key::Up)));

    assert!(parser.feed(b"\x1b", 400).events.is_empty(), "nothing is emitted");
    let alt = parser.feed(b"x", 449);
    assert!(matches!(&alt.events[0].event, InputEvent::Key(event)
        if event.key == Key::Character('x') && event.modifiers.bits() == Modifiers::ALT));

    assert!(parser.feed(b"\x1b", 500).events.is_empty(), "nothing is emitted");
    assert!(parser.feed(b"[200~hello\x1b", 549).events.is_empty(), "nothing is emitted");
    assert!(parser.advance(600).is_empty(), "nothing is emitted");
    assert_eq!(
        parser.feed(b"[201~", 601).events[0].event,
        InputEvent::Paste(String::from("hello"))
    );

    assert!(parser.feed(b"\x1b[", 700).events.is_empty(), "nothing is emitted");
    assert!(parser.advance(5_699).is_empty(), "nothing is emitted");
    assert!(matches!(parser.advance(5_700)[0].event, InputEvent::Error(_)));
}

#[test]
fn parser_route_reset_starts_a_new_offset_stream_and_rejects_stale_bytes() {
    let mut parser = InputParser::new();
    let (partial, offsets) = parser.feed_with_generation_and_offsets(b"\x1b[", 1, 0, "0");
    assert!(partial.events.is_empty(), "nothing is emitted");
    assert!(offsets.is_empty(), "nothing is emitted");
    assert!(parser.begin_route("route-2", 2).is_empty(), "nothing is emitted");

    let (stale, stale_offsets) = parser.feed_with_generation_and_offsets(b"\x1b[A", 3, 0, "0");
    assert_eq!(stale.accepted_bytes, 0);
    assert_eq!(stale_offsets, [None]);

    let generation = parser.session_generation();
    let route = parser.route_generation().to_owned();
    let (current, current_offsets) =
        parser.feed_with_generation_and_offsets(b"\x1b[A", 3, generation, &route);
    assert!(matches!(current.events[0].event, InputEvent::Key(_)));
    assert_eq!(current_offsets, [Some(0)]);
}

#[test]
fn parser_offset_accounting_fails_closed_at_u64_limit() {
    let mut parser = InputParser::new();
    parser.stream_offset = u64::MAX;
    let (result, offsets) = parser.feed_with_generation_and_offsets(b"x", 1, 0, "0");

    assert_eq!(result.accepted_bytes, 0);
    assert_eq!(result.remainder, b"x");
    assert!(matches!(
        result.events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Error(InputParserError { code: InputErrorCode::LimitExceeded, .. }),
            ..
        }]
    ));
    assert_eq!(offsets, [None]);
}

#[test]
fn parser_keeps_mouse_encoding_and_coordinate_provenance() {
    let mut parser = InputParser::new();
    let cell = parser.feed(b"\x1b[<0;2;3M", 1);
    assert!(matches!(
        cell.events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Mouse(MouseEvent {
                encoding: MouseEncoding::Sgr,
                coordinate_unit: MouseCoordinateUnit::Cell,
                ..
            }),
            ..
        }]
    ));

    parser.set_mouse_encoding(MouseEncoding::SgrPixels);
    let pixels = parser.feed(b"\x1b[<0;240;120M", 2);
    assert!(matches!(
        pixels.events.as_slice(),
        [TerminalInputEvent {
            event: InputEvent::Mouse(MouseEvent {
                encoding: MouseEncoding::SgrPixels,
                coordinate_unit: MouseCoordinateUnit::Pixel,
                column: 239,
                row: 119,
                ..
            }),
            ..
        }]
    ));
    parser.begin_route("route-2", 3);
    assert_eq!(parser.mouse_encoding(), MouseEncoding::Sgr);
}

#[test]
fn parser_reads_a_buttonless_move_ending_in_m_as_motion_and_a_drag_end_as_release() {
    let mut parser = InputParser::new();
    let update = parser.feed(b"\x1b[<35;13;19m\x1b[<32;13;19m\x1b[<0;13;19m", 1);
    let actions: Vec<_> = update
        .events
        .iter()
        .filter_map(|event| match &event.event {
            InputEvent::Mouse(mouse) => Some(mouse.action),
            _ => None,
        })
        .collect();
    assert_eq!(actions, [MouseAction::Motion, MouseAction::Release, MouseAction::Release]);
}

#[test]
fn parser_uses_one_wheel_direction_for_sgr_and_x10_reports() {
    let mut parser = InputParser::new();
    let sgr = parser.feed(b"\x1b[<64;2;3M\x1b[<65;2;3M", 1);
    assert!(matches!(
        sgr.events.as_slice(),
        [
            TerminalInputEvent {
                event: InputEvent::Mouse(MouseEvent {
                    action: MouseAction::Wheel { delta: -1, delta_column: 0 },
                    button: MouseButton::None,
                    ..
                }),
                ..
            },
            TerminalInputEvent {
                event: InputEvent::Mouse(MouseEvent {
                    action: MouseAction::Wheel { delta: 1, delta_column: 0 },
                    button: MouseButton::None,
                    ..
                }),
                ..
            }
        ]
    ));

    let x10 = parser.feed(&[0x1b, b'[', b'M', 96, 33, 34, 0x1b, b'[', b'M', 97, 33, 34], 2);
    assert!(matches!(
        x10.events.as_slice(),
        [
            TerminalInputEvent {
                event: InputEvent::Mouse(MouseEvent {
                    action: MouseAction::Wheel { delta: -1, delta_column: 0 },
                    button: MouseButton::None,
                    ..
                }),
                ..
            },
            TerminalInputEvent {
                event: InputEvent::Mouse(MouseEvent {
                    action: MouseAction::Wheel { delta: 1, delta_column: 0 },
                    button: MouseButton::None,
                    ..
                }),
                ..
            }
        ]
    ));
}

#[test]
fn parser_reads_wheel_left_and_right_as_horizontal() {
    let mut parser = InputParser::new();
    let sgr = parser.feed(b"\x1b[<66;2;3M\x1b[<67;2;3M", 1);
    let x10 = parser.feed(&[0x1b, b'[', b'M', 98, 33, 34, 0x1b, b'[', b'M', 99, 33, 34], 2);
    for events in [sgr.events, x10.events] {
        let actions: Vec<_> = events
            .iter()
            .filter_map(|event| match &event.event {
                InputEvent::Mouse(mouse) => Some(mouse.action),
                _ => None,
            })
            .collect();
        assert_eq!(
            actions,
            [
                MouseAction::Wheel { delta: 0, delta_column: -1 },
                MouseAction::Wheel { delta: 0, delta_column: 1 },
            ]
        );
    }
}

#[test]
fn classic_chords_have_one_name_each() {
    const CTRL: u16 = Modifiers::CONTROL;
    const ALT: u16 = Modifiers::ALT;
    const SHIFT: u16 = Modifiers::SHIFT;
    let cases: [(&[u8], Key, u16, bool); 13] = [
        (b"\x1b\r", Key::Enter, ALT, false),
        (b"\x1b\x7f", Key::Backspace, ALT, false),
        (b"\x1b\x08", Key::Backspace, ALT, false),
        (b"\x1b\t", Key::Tab, ALT, false),
        (b"\x1b\x01", Key::Control('a'), CTRL | ALT, false),
        (b"\x1bOM", Key::Enter, 0, true),
        (b"\x1b[57414u", Key::Enter, 0, true),
        (b"\x1b[29~", Key::Named(String::from("menu")), 0, false),
        (b"\x1b[1;2R", Key::Function(3), SHIFT, false),
        (b"\x1b[Z", Key::Tab, SHIFT, false),
        (b"\x1b[1;5Z", Key::Tab, CTRL | SHIFT, false),
        (b"\x00", Key::Control(' '), CTRL, false),
        (b"\x1b[57400u", Key::Character('1'), 0, true),
    ];
    for (bytes, key, modifiers, keypad) in cases {
        // Whole, and split at every byte boundary.
        for split in 1..=bytes.len() {
            let mut parser = InputParser::new();
            let mut events = parser.feed(&bytes[..split], 0).events;
            events.extend(parser.feed(&bytes[split..], 1).events);
            assert!(
                matches!(events.as_slice(), [TerminalInputEvent { event: InputEvent::Key(event), .. }]
                    if event.key == key && event.modifiers.bits() == modifiers
                        && event.keypad == keypad),
                "{bytes:?} split at {split}: {events:?}"
            );
        }
    }
}

#[test]
fn konsoles_super_prefix_never_reads_as_control_x() {
    let mut parser = InputParser::new();
    let events = parser.feed(b"\x18@sk", 0).events;
    assert!(matches!(events.as_slice(), [TerminalInputEvent { event: InputEvent::Key(event), .. }]
        if event.key == Key::Character('k') && event.modifiers.bits() == Modifiers::SUPER));

    // Ctrl+X typed on its own, with the same characters in a later read, is itself.
    let events = InputParser::new().feed(b"\x18", 0).events;
    assert!(matches!(events.as_slice(), [TerminalInputEvent { event: InputEvent::Key(event), .. }]
        if event.key == Key::Control('x')));
}

#[test]
fn a_disambiguating_terminal_gets_a_longer_escape_window() {
    let mut parser = InputParser::new();
    parser.set_keys_disambiguated(true);
    assert_eq!(parser.feed(b"\x1b", 0).events, []);
    assert_eq!(parser.advance(900), []);
    assert!(matches!(
        parser.feed(b"[A", 901).events.as_slice(),
        [TerminalInputEvent { event: InputEvent::Key(event), .. }] if event.key == Key::Up
    ));
}

#[test]
fn back_and_forward_buttons_are_not_primary_or_middle_presses() {
    let mut parser = InputParser::new();
    for bytes in [&b"\x1b[<128;5;5M"[..], b"\x1b[<129;5;5M", b"\x1b[<128;5;5m", b"\x1b[M\xa0%%"] {
        assert_eq!(parser.feed(bytes, 0).events, Vec::new(), "{bytes:?}");
    }
    let next = parser.feed(b"\x1b[<0;5;5M", 0).events;
    assert!(matches!(&*next, [TerminalInputEvent { event: InputEvent::Mouse(_), .. }]));
}

#[test]
fn a_size_answer_nobody_asked_for_is_not_a_resize_and_a_bare_csi_e_is_keypad_5() {
    let events = InputParser::new().feed(b"\x1b[8;12;50t\x1b[E", 1).events;
    assert!(!events.iter().any(|record| matches!(record.event, InputEvent::Resize(_))));
    assert!(events.iter().any(|record| matches!(
        &record.event,
        InputEvent::Key(KeyEvent { key: Key::Named(name), .. }) if name == "kp-begin"
    )));
}

#[test]
fn a_move_without_a_button_forgets_a_lost_release() {
    // Press, then a move with no button (the release was lost), then the pointer leaves.
    let events = InputParser::new().feed(b"\x1b[<0;2;1M\x1b[<35;3;1M\x1b[<291;4;1M", 1).events;
    assert_eq!(events.len(), 3, "the leave report is kept");
}

#[test]
fn a_run_of_malformed_bytes_is_one_error() {
    // A stray byte, a cut sequence, another stray byte and an overlong one; then a run of its own.
    let bytes = b"a\xff\xfe\xc3\xff\xe0\x80\x80\xe2\x82b\xffc";
    let shape = |events: Vec<TerminalInputEvent>| -> String {
        events
            .into_iter()
            .map(|record| match record.event {
                InputEvent::Text(text) => text,
                InputEvent::Error(error) if error.code == InputErrorCode::MalformedUtf8 => {
                    String::from("!")
                }
                other => format!("{other:?}"),
            })
            .collect()
    };
    assert_eq!(shape(InputParser::new().feed(bytes, 0).events), "a!b!c");
    let mut parser = InputParser::new();
    let parts = bytes.iter().map(|byte| shape(parser.feed(&[*byte], 0).events));
    assert_eq!(parts.collect::<String>(), "a!b!c", "one byte per read");
}
