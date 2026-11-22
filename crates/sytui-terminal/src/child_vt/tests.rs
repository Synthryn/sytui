use super::*;
use crate::ChildVtModel;

fn operations(bytes: &[u8]) -> Vec<ChildVtOperation> {
    ChildVtParser::new().feed(bytes).operations
}

#[test]
fn text_and_utf8_are_emitted_without_escape_bytes() {
    assert_eq!(
        operations("hello é".as_bytes()),
        vec![ChildVtOperation::Text(String::from("hello é"))]
    );
    assert_eq!(
        operations(b"red\x1b[31m text"),
        vec![
            ChildVtOperation::Text(String::from("red")),
            ChildVtOperation::Style(ChildVtStyle { params: vec![31] }),
            ChildVtOperation::Text(String::from(" text")),
        ]
    );
}

#[test]
fn split_utf8_and_controls_recover_across_feeds() {
    let mut parser = ChildVtParser::new();
    assert!(parser.feed(&[0xC3]).operations.is_empty(), "a partial sequence emits nothing");
    assert_eq!(
        parser.feed(&[0xA9, b'\n']).operations,
        vec![
            ChildVtOperation::Text(String::from("é")),
            ChildVtOperation::Control(ChildVtControl::LineFeed),
        ]
    );
    assert_eq!(parser.state(), ChildVtParserState::Ground);
}

#[test]
fn cursor_erase_style_mode_and_alternate_screen_are_typed() {
    let feed = ChildVtParser::new()
        .feed(b"\x1b[2A\x1b[4;8H\x1b[2J\x1b[K\x1b[3X\x1b[1;38;5;196m\x1b[?25l\x1b[?1049h");
    assert_eq!(
        feed.operations,
        vec![
            ChildVtOperation::Cursor(ChildVtCursor::Up(2)),
            ChildVtOperation::Cursor(ChildVtCursor::Position { row: 4, column: 8 }),
            ChildVtOperation::Erase(ChildVtErase::Display(2)),
            ChildVtOperation::Erase(ChildVtErase::Line(0)),
            ChildVtOperation::Erase(ChildVtErase::Characters(3)),
            ChildVtOperation::Style(ChildVtStyle { params: vec![1, 38, 5, 196] }),
            ChildVtOperation::Mode(ChildVtMode { private: true, mode: 25, enabled: false }),
            ChildVtOperation::AlternateScreen { enabled: true },
        ]
    );
    assert!(feed.diagnostics.is_empty(), "supported controls raise no diagnostics");
}

#[test]
fn cell_and_pixel_mouse_modes_are_retained_as_child_state() {
    let feed = ChildVtParser::new().feed(b"\x1b[?1000h\x1b[?1016h");
    assert_eq!(
        feed.operations,
        vec![
            ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1000, enabled: true }),
            ChildVtOperation::Mode(ChildVtMode { private: true, mode: 1016, enabled: true }),
        ]
    );
    let mut model = ChildVtModel::new(20, 4).expect("child model");
    model.apply_feed(&feed).expect("mouse modes");
    assert!(model.mode(true, 1000));
    assert!(model.mode(true, 1016));
}

#[test]
fn unsupported_strings_and_private_controls_are_consumed() {
    let feed = ChildVtParser::new().feed(b"a\x1b]0;title\x07b\x1b_GiVBORw==\x1b\\c\x1b[?9999h d");
    assert_eq!(
        feed.operations,
        vec![
            ChildVtOperation::Text(String::from("a")),
            ChildVtOperation::Text(String::from("b")),
            ChildVtOperation::Text(String::from("c")),
            ChildVtOperation::Text(String::from(" d")),
        ]
    );
    assert_eq!(
        feed.diagnostics.iter().map(|diagnostic| diagnostic.kind).collect::<Vec<_>>(),
        vec![
            ChildVtDiagnosticKind::Unsupported,
            ChildVtDiagnosticKind::Unsupported,
            ChildVtDiagnosticKind::UnsupportedPrivate,
        ]
    );
}

#[test]
fn eight_bit_string_controls_are_consumed_to_st_and_recover() {
    let feed = ChildVtParser::new().feed(b"a\x9d0;title\x9cb\x90qpayload\x9cc\x9f_Gimage\x9cd");
    assert_eq!(
        feed.operations,
        vec![
            ChildVtOperation::Text(String::from("a")),
            ChildVtOperation::Text(String::from("b")),
            ChildVtOperation::Text(String::from("c")),
            ChildVtOperation::Text(String::from("d")),
        ]
    );
    assert_eq!(feed.diagnostics.len(), 3);
    assert_eq!(
        feed.diagnostics.iter().map(|diagnostic| diagnostic.family).collect::<Vec<_>>(),
        vec![ChildVtControlFamily::Osc, ChildVtControlFamily::Dcs, ChildVtControlFamily::Apc,]
    );
}

#[test]
fn string_terminators_recover_after_the_escape_byte_limit() {
    let limits = ChildVtLimits { max_escape_bytes: 8, ..ChildVtLimits::DEFAULT };
    for (introducer, family) in [
        (&b"\x1b]"[..], ChildVtControlFamily::Osc),
        (&b"\x1b_"[..], ChildVtControlFamily::Apc),
        (&b"\x1bP"[..], ChildVtControlFamily::Dcs),
    ] {
        for body_len in [4, 5, 6] {
            let mut input = introducer.to_vec();
            input.extend_from_slice(&[b'x'; 6][..body_len]);
            input.extend_from_slice(b"\x1b\\OK");

            let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
            let feed = parser.feed(&input);
            let mut expected_diagnostics = vec![ChildVtDiagnostic {
                kind: ChildVtDiagnosticKind::Unsupported,
                family,
                byte: None,
            }];
            if body_len >= 5 {
                expected_diagnostics.push(ChildVtDiagnostic {
                    kind: ChildVtDiagnosticKind::SequenceLimit,
                    family,
                    byte: None,
                });
            }

            assert_eq!(feed.operations, vec![ChildVtOperation::Text(String::from("OK"))]);
            assert_eq!(feed.diagnostics, expected_diagnostics);
            assert_eq!(feed.accepted_bytes, input.len());
            assert_eq!(feed.dropped_bytes, 0);
            assert_eq!(parser.limits(), limits);
            assert_eq!(parser.state(), ChildVtParserState::Ground);
            assert_eq!(parser.pending_len(), 0);
        }
    }
}

#[test]
fn split_string_st_recovers_when_backslash_crosses_the_byte_limit() {
    let limits = ChildVtLimits { max_escape_bytes: 8, ..ChildVtLimits::DEFAULT };
    for (introducer, family, state) in [
        (&b"\x1b]"[..], ChildVtControlFamily::Osc, ChildVtParserState::Osc),
        (&b"\x1b_"[..], ChildVtControlFamily::Apc, ChildVtParserState::Apc),
        (&b"\x1bP"[..], ChildVtControlFamily::Dcs, ChildVtParserState::Dcs),
    ] {
        let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
        let mut prefix = introducer.to_vec();
        prefix.extend_from_slice(b"xxxxx\x1b");

        let first = parser.feed(&prefix);
        assert!(first.operations.is_empty(), "an unterminated string emits nothing");
        assert_eq!(
            first.diagnostics,
            vec![ChildVtDiagnostic {
                kind: ChildVtDiagnosticKind::Unsupported,
                family,
                byte: None,
            }]
        );
        assert_eq!(parser.state(), state);
        assert_eq!(parser.pending_len(), limits.max_escape_bytes);

        let second = parser.feed(b"\\OK");
        assert_eq!(second.operations, vec![ChildVtOperation::Text(String::from("OK"))]);
        assert_eq!(
            second.diagnostics,
            vec![ChildVtDiagnostic {
                kind: ChildVtDiagnosticKind::SequenceLimit,
                family,
                byte: None,
            }]
        );
        assert_eq!(second.accepted_bytes, 3);
        assert_eq!(second.dropped_bytes, 0);
        assert_eq!(parser.state(), ChildVtParserState::Ground);
        assert_eq!(parser.pending_len(), 0);
    }
}

#[test]
fn discarded_strings_recognize_terminators_after_escape() {
    let limits = ChildVtLimits { max_escape_bytes: 8, ..ChildVtLimits::DEFAULT };
    for (introducer, family) in [
        (&b"\x1b]"[..], ChildVtControlFamily::Osc),
        (&b"\x1b_"[..], ChildVtControlFamily::Apc),
        (&b"\x1bP"[..], ChildVtControlFamily::Dcs),
    ] {
        for (ending, osc_only) in [
            (&b"\x9cOK"[..], false),
            (&b"\x07OK"[..], true),
            (&b"\x18OK"[..], false),
            (&b"\x1aOK"[..], false),
        ] {
            if osc_only && family != ChildVtControlFamily::Osc {
                continue;
            }
            let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
            let mut oversized = introducer.to_vec();
            oversized.extend_from_slice(b"xxxxxxx");
            let first = parser.feed(&oversized);
            assert_eq!(parser.state(), ChildVtParserState::Discard);
            assert!(parser.pending_len() <= limits.max_escape_bytes);
            assert_eq!(first.accepted_bytes, oversized.len());
            assert_eq!(first.dropped_bytes, 0);
            assert_eq!(
                first.diagnostics,
                vec![
                    ChildVtDiagnostic {
                        kind: ChildVtDiagnosticKind::Unsupported,
                        family,
                        byte: None,
                    },
                    ChildVtDiagnostic {
                        kind: ChildVtDiagnosticKind::SequenceLimit,
                        family,
                        byte: None,
                    },
                ]
            );

            assert!(parser.feed(b"\x1b").operations.is_empty(), "a lone escape emits nothing");
            assert_eq!(parser.state(), ChildVtParserState::Discard);

            let recovered = parser.feed(ending);
            assert_eq!(recovered.operations, vec![ChildVtOperation::Text(String::from("OK"))]);
            assert!(recovered.diagnostics.is_empty(), "recovery raises no diagnostics");
            assert_eq!(recovered.accepted_bytes, ending.len());
            assert_eq!(recovered.dropped_bytes, 0);
            assert_eq!(parser.state(), ChildVtParserState::Ground);
            assert_eq!(parser.pending_len(), 0);
            assert_eq!(parser.limits(), limits);
        }
    }
}

#[test]
fn discarded_string_requires_a_complete_st_before_emitting_text() {
    let limits = ChildVtLimits { max_escape_bytes: 8, ..ChildVtLimits::DEFAULT };
    let input = b"\x1b]xxxxx\x1bx\\hidden\x1b\\OK";
    let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
    let feed = parser.feed(input);

    assert_eq!(feed.operations, vec![ChildVtOperation::Text(String::from("OK"))]);
    assert_eq!(
        feed.diagnostics,
        vec![
            ChildVtDiagnostic {
                kind: ChildVtDiagnosticKind::Unsupported,
                family: ChildVtControlFamily::Osc,
                byte: None,
            },
            ChildVtDiagnostic {
                kind: ChildVtDiagnosticKind::SequenceLimit,
                family: ChildVtControlFamily::Osc,
                byte: None,
            },
        ]
    );
    assert_eq!(feed.accepted_bytes, input.len());
    assert_eq!(feed.dropped_bytes, 0);
    assert_eq!(parser.limits(), limits);
    assert_eq!(parser.state(), ChildVtParserState::Ground);
    assert_eq!(parser.pending_len(), 0);
}

#[test]
fn eight_bit_csi_is_supported_without_becoming_text() {
    let feed = ChildVtParser::new().feed(b"left\x9b2Aright");
    assert_eq!(
        feed.operations,
        vec![
            ChildVtOperation::Text(String::from("left")),
            ChildVtOperation::Cursor(ChildVtCursor::Up(2)),
            ChildVtOperation::Text(String::from("right")),
        ]
    );
    assert!(feed.diagnostics.is_empty(), "an eight-bit CSI raises no diagnostics");
}

#[test]
fn sequence_limits_recover_at_final_and_string_terminators() {
    let limits = ChildVtLimits { max_escape_bytes: 6, ..ChildVtLimits::DEFAULT };
    let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
    let feed = parser.feed(b"\x1b[123456789mA\x1b]0;123456789\x07B");
    assert_eq!(
        feed.operations,
        vec![ChildVtOperation::Text(String::from("A")), ChildVtOperation::Text(String::from("B")),]
    );
    assert!(
        feed.diagnostics
            .iter()
            .any(|diagnostic| diagnostic.kind == ChildVtDiagnosticKind::SequenceLimit)
    );
    assert_eq!(parser.state(), ChildVtParserState::Ground);
}

#[test]
fn malformed_and_eof_input_do_not_poison_the_next_feed() {
    let mut parser = ChildVtParser::new();
    let malformed = parser.feed(b"\x1b[31:");
    assert!(malformed.diagnostics.is_empty(), "an incomplete CSI waits for more input");
    let eof = parser.end_of_stream();
    assert_eq!(eof.diagnostics[0].kind, ChildVtDiagnosticKind::Malformed);
    assert_eq!(parser.feed(b"ok").operations, vec![ChildVtOperation::Text(String::from("ok"))]);

    let mut parser = ChildVtParser::new();
    parser.feed(b"\x1b[");
    let eof = parser.end_of_stream();
    assert_eq!(eof.diagnostics[0].kind, ChildVtDiagnosticKind::Truncated);
    assert_eq!(
        parser.feed(b"after").operations,
        vec![ChildVtOperation::Text(String::from("after"))]
    );

    let feed = ChildVtParser::new().feed(b"x\x1b\xffok");
    assert_eq!(
        feed.operations,
        vec![ChildVtOperation::Text(String::from("x")), ChildVtOperation::Text(String::from("ok")),]
    );
}

#[test]
fn input_text_parameter_and_operation_bounds_are_visible() {
    let limits = ChildVtLimits {
        max_input_bytes: 3,
        max_operations: 1,
        max_escape_bytes: 8,
        max_text_bytes: 2,
        max_params: 2,
        max_param_value: 9,
    };
    let mut parser = ChildVtParser::with_limits(limits).expect("valid limits");
    let feed = parser.feed(b"abcd\x1b[10;1;2m");
    assert_eq!(feed.accepted_bytes, 3);
    assert_eq!(feed.dropped_bytes, 10);
    assert!(
        feed.diagnostics
            .iter()
            .any(|diagnostic| diagnostic.kind == ChildVtDiagnosticKind::InputLimit)
    );

    let limits = ChildVtLimits { max_text_bytes: 2, ..ChildVtLimits::DEFAULT };
    let feed = ChildVtParser::with_limits(limits).expect("valid limits").feed(b"abcd");
    assert_eq!(feed.operations, vec![ChildVtOperation::Text(String::from("ab"))]);
    assert!(
        feed.diagnostics
            .iter()
            .any(|diagnostic| diagnostic.kind == ChildVtDiagnosticKind::TextLimit)
    );
}

#[test]
fn reset_discards_partial_state_and_never_emits_raw_bytes() {
    let mut parser = ChildVtParser::new();
    parser.feed(b"\x1b[31");
    parser.reset();
    let feed = parser.feed(b"ok\x1b_Gimage\x1b\\done");
    assert_eq!(
        feed.operations,
        vec![
            ChildVtOperation::Text(String::from("ok")),
            ChildVtOperation::Text(String::from("done")),
        ]
    );
    assert!(feed.operations.iter().all(
        |operation| !matches!(operation, ChildVtOperation::Text(text) if text.contains('\x1b'))
    ));
}

#[test]
fn one_shot_parse_reports_truncated_controls() {
    let result = parse_child_vt(b"ok\x1b[");
    assert_eq!(result.operations, vec![ChildVtOperation::Text(String::from("ok"))]);
    assert_eq!(
        result.diagnostics,
        vec![ChildVtDiagnostic {
            kind: ChildVtDiagnosticKind::Truncated,
            family: ChildVtControlFamily::Csi,
            byte: None,
        }]
    );
}

#[test]
fn parser_is_deterministic_for_bounded_arbitrary_bytes() {
    let input: Vec<u8> = (0..=255).cycle().take(8_192).collect();
    let mut left = ChildVtParser::new();
    let mut right = ChildVtParser::new();
    assert_eq!(left.feed(&input), right.feed(&input));
    assert_eq!(left.end_of_stream(), right.end_of_stream());
}

#[test]
fn terminal_questions_become_reports_and_edits_become_edit_operations() {
    use crate::{ChildVtEdit, ChildVtReport};

    let feed = parse_child_vt(b"\x1b[5n\x1b[6n\x1b[c\x1b[0c\x1b[?996n\x1b[2;4r\x1b[r\x1b[3L\x1b[M\x1b[2@\x1b[P\x1b[S\x1b[4T");
    assert_eq!(
        feed.operations,
        [
            ChildVtOperation::Report(ChildVtReport::Status),
            ChildVtOperation::Report(ChildVtReport::CursorPosition),
            ChildVtOperation::Report(ChildVtReport::DeviceAttributes),
            ChildVtOperation::Report(ChildVtReport::DeviceAttributes),
            ChildVtOperation::Report(ChildVtReport::ColorScheme),
            ChildVtOperation::ScrollRegion { top: 2, bottom: 4 },
            ChildVtOperation::ScrollRegion { top: 1, bottom: 0 },
            ChildVtOperation::Edit(ChildVtEdit::InsertLines(3)),
            ChildVtOperation::Edit(ChildVtEdit::DeleteLines(1)),
            ChildVtOperation::Edit(ChildVtEdit::InsertCharacters(2)),
            ChildVtOperation::Edit(ChildVtEdit::DeleteCharacters(1)),
            ChildVtOperation::Edit(ChildVtEdit::ScrollUp(1)),
            ChildVtOperation::Edit(ChildVtEdit::ScrollDown(4)),
        ]
    );
    assert_eq!(feed.diagnostics.len(), 0);
}
