mod encoding;
mod model;
mod modifier;
mod parsing;
mod parsing_core;
mod parsing_records;
mod parsing_recovery;
mod validation;

#[cfg(test)]
use sytui_protocol::{KeyPhase, Modifiers};

#[cfg(test)]
use crate::{
    KeyboardProtocol, MouseAction, MouseButton, MouseCoordinateUnit, MouseEncoding, MouseEvent,
    TerminalSignal, TerminalSize,
};

pub use model::{
    CompositionPhase, DEFAULT_MAX_EVENTS_PER_FEED, DEFAULT_MAX_INPUT_BYTES,
    DEFAULT_SEQUENCE_TIMEOUT_MS, DEFAULT_STANDALONE_ESCAPE_TIMEOUT_MS, InputControlKind,
    InputErrorClass, InputErrorCode, InputEvent, InputFeedResult, InputParserError,
    InputParserLimits, InputParserState, InputReplyKind, InputStringKind, Key, KeyEvent,
    KeyParseError, MAX_INPUT_BUFFER_BYTES, TerminalInputEvent,
};
pub use parsing::InputParser;
pub use validation::parse_key;

#[cfg(test)]
use encoding::key_from_codepoint;
use encoding::{
    csi_key, kitty_key, kitty_text_only, modify_other_keys, mouse_button, parse_csi,
    parse_sgr_mouse, tilde_key,
};
use modifier::{csi_modifiers, kitty_modifiers, mouse_modifiers, without_shift};
use validation::{
    completes_escape_sequence, is_prefix, is_utf8_continuation, safe_payload, utf8_expected_length,
    valid_utf16_offset,
};

const PASTE_END_BYTES: &[u8] = b"\x1b[201~";

#[cfg(test)]
mod terminal_reply_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_control_and_arrow_keys() {
        assert_eq!(parse_key(b"\x1b[A"), Ok(Key::Up));
        assert_eq!(parse_key(b"\x1bOB"), Ok(Key::Down));
        assert_eq!(parse_key(b"\r"), Ok(Key::Enter));
        assert_eq!(parse_key(b"\x03"), Ok(Key::Control('c')));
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
            [
                None,
                Some(1),
                Some((1 + sgr.len()) as u64),
                Some((1 + sgr.len() + arrow.len()) as u64),
            ]
        );
    }

    #[test]
    fn parser_offsets_split_sgr_and_x10_at_their_first_byte() {
        let mut parser = InputParser::new();
        let sgr = b"\x1b[<0;2;3M";
        let (first, first_offsets) = parser.feed_with_generation_and_offsets(&sgr[..5], 1, 0, "0");
        assert!(first.events.is_empty());
        assert!(first_offsets.is_empty());

        let (rest, rest_offsets) = parser.feed_with_generation_and_offsets(&sgr[5..], 2, 0, "0");
        assert!(matches!(rest.events[0].event, InputEvent::Mouse(_)));
        assert_eq!(rest_offsets, [Some(0)]);

        let x10_start = sgr.len() as u64;
        let (header, header_offsets) =
            parser.feed_with_generation_and_offsets(b"\x1b[M", 3, 0, "0");
        assert!(header.events.is_empty());
        assert!(header_offsets.is_empty());
        let (payload, payload_offsets) =
            parser.feed_with_generation_and_offsets(&[96, 33], 4, 0, "0");
        assert!(payload.events.is_empty());
        assert!(payload_offsets.is_empty());
        let (last, last_offsets) = parser.feed_with_generation_and_offsets(&[34], 5, 0, "0");
        assert!(matches!(last.events[0].event, InputEvent::Mouse(_)));
        assert_eq!(last_offsets, [Some(x10_start)]);
    }

    #[test]
    fn parser_offsets_skip_malformed_and_timed_out_discarded_prefixes() {
        let mut parser = InputParser::new();
        let malformed = b"\x1b[1;\x80";
        let (invalid, invalid_offsets) =
            parser.feed_with_generation_and_offsets(malformed, 1, 0, "0");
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
        assert!(discarded.events.is_empty());
        assert!(offsets.is_empty());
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
        assert!(parser.feed(b"\x1b", 100).events.is_empty());
        assert_eq!(parser.pending_deadline_at_ms(), Some(150));
        assert!(parser.advance(149).is_empty());
        assert_eq!(parser.advance(150)[0].event, InputEvent::Key(KeyEvent::plain(Key::Escape)));
        // What stays pending is only the gate in which a late control string may still begin.
        assert_eq!(parser.pending_deadline_at_ms(), Some(170));
        assert!(parser.advance(5_100).is_empty());
        assert_eq!(parser.pending_deadline_at_ms(), None);

        let mut parser = InputParser::with_limits(InputParserLimits {
            standalone_escape_timeout_ms: 125,
            ..InputParserLimits::default()
        })
        .expect("limits");
        assert!(parser.feed(b"\x1b", 1).events.is_empty());
        assert!(parser.advance(125).is_empty());
        assert_eq!(parser.advance(126)[0].event, InputEvent::Key(KeyEvent::plain(Key::Escape)));
        assert!(parser.set_standalone_escape_timeout_ms(0).is_err());
        assert!(
            InputParser::with_limits(InputParserLimits {
                standalone_escape_timeout_ms: 0,
                ..InputParserLimits::default()
            })
            .is_err()
        );
    }

    #[test]
    fn escape_continuations_keep_sequence_alt_and_paste_contracts() {
        let mut parser = InputParser::new();
        assert!(parser.feed(b"\x1b", 100).events.is_empty());
        assert_eq!(
            parser.feed(b"[A", 149).events[0].event,
            InputEvent::Key(KeyEvent::plain(Key::Up))
        );

        assert!(parser.feed(b"\x1b", 200).events.is_empty());
        assert!(parser.feed(b"[", 249).events.is_empty());
        assert_eq!(parser.pending_deadline_at_ms(), Some(5_249));
        assert!(parser.advance(300).is_empty());
        assert_eq!(
            parser.feed(b"A", 301).events[0].event,
            InputEvent::Key(KeyEvent::plain(Key::Up))
        );

        assert!(parser.feed(b"\x1b", 400).events.is_empty());
        let alt = parser.feed(b"x", 449);
        assert!(matches!(&alt.events[0].event, InputEvent::Key(event)
            if event.key == Key::Character('x') && event.modifiers.bits() == Modifiers::ALT));

        assert!(parser.feed(b"\x1b", 500).events.is_empty());
        assert!(parser.feed(b"[200~hello\x1b", 549).events.is_empty());
        assert!(parser.advance(600).is_empty());
        assert_eq!(
            parser.feed(b"[201~", 601).events[0].event,
            InputEvent::Paste(String::from("hello"))
        );

        assert!(parser.feed(b"\x1b[", 700).events.is_empty());
        assert!(parser.advance(5_699).is_empty());
        assert!(matches!(parser.advance(5_700)[0].event, InputEvent::Error(_)));
    }

    #[test]
    fn parser_route_reset_starts_a_new_offset_stream_and_rejects_stale_bytes() {
        let mut parser = InputParser::new();
        let (partial, offsets) = parser.feed_with_generation_and_offsets(b"\x1b[", 1, 0, "0");
        assert!(partial.events.is_empty());
        assert!(offsets.is_empty());
        assert!(parser.begin_route("route-2", 2).is_empty());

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
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::LimitExceeded,
                    ..
                }),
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
                    event: InputEvent::Control {
                        kind: InputControlKind::Csi,
                        recognized: false,
                        ..
                    },
                    ..
                }]
            ));

            let mut split = InputParser::new();
            let mut split_events = Vec::new();
            for (index, byte) in input.iter().enumerate() {
                split_events
                    .extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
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
        for input in [b"\x1b[0;;u".as_slice(), b"\x1b[0;;:65u", b"\x1b[0;;65::33u", b"\x1b[0;;65:u"]
        {
            let mut parser = InputParser::new();
            let result = parser.feed(input, 1);
            assert!(result.events.iter().all(|record| matches!(
                record.event,
                InputEvent::Control { kind: InputControlKind::Csi, recognized: false, .. }
            )));

            let mut split = InputParser::new();
            let mut split_events = Vec::new();
            for (index, byte) in input.iter().enumerate() {
                split_events
                    .extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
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
                split_events
                    .extend(split.feed(std::slice::from_ref(byte), (index + 1) as u64).events);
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
        assert!(parser.feed(b"\x1b[1;5", 1).events.is_empty());
        assert!(matches!(
            parser.feed(b"A", 2).events[0].event,
            InputEvent::Key(KeyEvent { key: Key::Up, .. })
        ));
        assert!(parser.feed(b"\x1b[", 3).events.is_empty());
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
        assert!(parser.begin_route("next", 1).is_empty());
        assert_eq!(parser.session_generation(), 1);
        let resize = parser.resize(80, 24, 2);
        assert!(matches!(
            resize[0].event,
            InputEvent::Resize(TerminalSize { columns: 80, rows: 24 })
        ));
        let signal = parser.signal(TerminalSignal::Suspend, 3);
        assert!(matches!(signal[0].event, InputEvent::Signal(TerminalSignal::Suspend)));
        assert_eq!(resize[0].route_generation, "next");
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
            [TerminalInputEvent {
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::MalformedUtf8,
                    ..
                }),
                ..
            }]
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
                event: InputEvent::Error(InputParserError {
                    code: InputErrorCode::LimitExceeded,
                    ..
                }),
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
        assert!(timed_out.feed(b"\x1b[200~partial", 1).events.is_empty());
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
        assert!(matches!(
            timed_out.feed_with_route(b"stale\x1b[201~", 12, "0").events.as_slice(),
            []
        ));
        assert!(matches!(
            timed_out.feed(b"next", 13).events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "next"
        ));

        let mut routed = InputParser::new();
        assert!(routed.feed(b"\x1b[200~old", 1).events.is_empty());
        assert!(routed.begin_route("next", 2).is_empty());
        assert!(routed.feed_with_route(b"\x1b[201~", 3, "next").events.is_empty());
        assert!(matches!(
            routed
                .feed_with_route(b"\x1b[200~new\x1b[201~", 4, "next")
                .events
                .as_slice(),
            [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text == "new"
        ));

        let mut stale_route = InputParser::new();
        assert!(stale_route.feed(b"\x1b[200~old", 1).events.is_empty());
        assert!(stale_route.begin_route("new", 2).is_empty());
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
        assert!(current_route.feed(b"\x1b[200~old", 1).events.is_empty());
        assert!(current_route.begin_route("new", 2).is_empty());
        assert!(current_route.feed_with_route(b"stale", 3, "new").events.is_empty());
        assert!(current_route.feed_with_route(b"\x1b[201~", 4, "new").events.is_empty());
        assert!(matches!(
            current_route.feed_with_route(b"fresh", 5, "new").events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
        ));
    }

    #[test]
    fn interrupted_paste_quarantine_covers_lifecycle_fences_reset_and_expiry() {
        for operation in 0..5 {
            let mut parser = InputParser::new();
            assert!(parser.feed(b"\x1b[200~old", 1).events.is_empty());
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
            assert!(parser.feed_with_route(b"stale\x1b[201~", 3, &route).events.is_empty());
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
        assert!(expiring.feed(b"\x1b[200~old", 1).events.is_empty());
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
        assert!(expiring.advance(22).is_empty());
        assert!(matches!(
            expiring.feed_with_route(b"fresh", 23, "0").events.as_slice(),
            [TerminalInputEvent { event: InputEvent::Text(text), .. }] if text == "fresh"
        ));
    }
}
