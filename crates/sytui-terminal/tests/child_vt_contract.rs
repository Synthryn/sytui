use sytui_terminal::{
    ChildVtControlFamily, ChildVtDiagnosticKind, ChildVtOperation, ChildVtParser,
    ChildVtParserState, parse_child_vt,
};

#[test]
fn hostile_corpus_is_bounded_and_never_returns_escape_text() {
    for seed in 0..256_u16 {
        let mut bytes = Vec::with_capacity(512);
        let mut value = u32::from(seed);
        for _ in 0..512 {
            value = value.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            bytes.push(value.to_be_bytes()[0]);
        }

        let mut parser = ChildVtParser::new();
        let feed = parser.feed(&bytes);
        assert!(feed.accepted_bytes <= parser.limits().max_input_bytes);
        assert!(feed.operations.len() <= parser.limits().max_operations);
        assert!(feed.operations.iter().all(|operation| {
            !matches!(operation, ChildVtOperation::Text(text) if text.contains('\x1b'))
        }));
        assert!(parser.pending_len() <= parser.limits().max_escape_bytes.max(4));

        let end = parser.end_of_stream();
        assert_eq!(parser.state(), ChildVtParserState::Ground);
        assert!(end.operations.iter().all(|operation| {
            !matches!(operation, ChildVtOperation::Text(text) if text.contains('\x1b'))
        }));
    }
}

#[test]
fn supported_corpus_survives_one_byte_chunking() {
    let bytes = b"start\x1b[2A\x1b[3;4H\x1b[2J\x1b[31mred\x1b[?25l\x1b[?1049h\x1b]0;ignored\x07end";
    let whole = parse_child_vt(bytes);
    let mut parser = ChildVtParser::new();
    let mut chunked = Vec::new();
    let mut diagnostics = Vec::new();
    for byte in bytes {
        let result = parser.feed(&[*byte]);
        chunked.extend(result.operations);
        diagnostics.extend(result.diagnostics);
    }
    let end = parser.end_of_stream();
    chunked.extend(end.operations);
    diagnostics.extend(end.diagnostics);

    let text = |operations: &[ChildVtOperation]| {
        operations
            .iter()
            .filter_map(|operation| match operation {
                ChildVtOperation::Text(text) => Some(text.as_str()),
                _ => None,
            })
            .collect::<String>()
    };
    assert_eq!(text(&whole.operations), text(&chunked));
    assert_eq!(whole.diagnostics.len(), diagnostics.len());
    assert!(diagnostics.iter().any(|diagnostic| diagnostic.family == ChildVtControlFamily::Osc));
    assert!(
        diagnostics
            .iter()
            .all(|diagnostic| diagnostic.kind != ChildVtDiagnosticKind::MalformedUtf8)
    );
}

#[test]
fn private_cursor_and_erase_controls_fail_closed() {
    for bytes in [
        b"\x1b[?2A".as_slice(),
        b"\x1b[?4;8H".as_slice(),
        b"\x1b[?2J".as_slice(),
        b"\x1b[?2K".as_slice(),
        b"\x1b[?3X".as_slice(),
    ] {
        let feed = parse_child_vt(bytes);
        assert_eq!(feed.operations, [] as [sytui_terminal::ChildVtOperation; 0]);
        assert_eq!(feed.diagnostics.len(), 1);
        assert_eq!(feed.diagnostics[0].family, ChildVtControlFamily::Csi);
        assert_eq!(feed.diagnostics[0].kind, ChildVtDiagnosticKind::UnsupportedPrivate);
    }
}

#[test]
fn encoded_c1_scalars_are_rejected_before_text_operations() {
    for codepoint in 0x80_u32..=0x9F {
        let character = char::from_u32(codepoint).expect("C1 scalar is valid Unicode");
        let mut encoded = [0; 4];
        let bytes = character.encode_utf8(&mut encoded).as_bytes();
        let feed = parse_child_vt(bytes);
        assert_eq!(feed.operations, [] as [sytui_terminal::ChildVtOperation; 0]);
        assert_eq!(feed.diagnostics.len(), 1);
        assert_eq!(feed.diagnostics[0].family, ChildVtControlFamily::Utf8);
        assert_eq!(feed.diagnostics[0].kind, ChildVtDiagnosticKind::Unsupported);
        assert_eq!(feed.diagnostics[0].byte, u8::try_from(codepoint).ok());
    }
}

#[test]
fn sos_and_pm_remain_discarded_across_split_terminators() {
    for (start, terminator) in [
        (b"\x1bX".as_slice(), b"\x1b\\".as_slice()),
        (b"\x1b^".as_slice(), b"\x1b\\".as_slice()),
        (b"\x98".as_slice(), b"\x9C".as_slice()),
        (b"\x9E".as_slice(), b"\x9C".as_slice()),
    ] {
        let mut parser = ChildVtParser::new();
        assert_eq!(parser.feed(start).operations, [] as [sytui_terminal::ChildVtOperation; 0]);
        assert_eq!(parser.state(), ChildVtParserState::Discard);
        assert_eq!(parser.feed(b"payload").operations, [] as [sytui_terminal::ChildVtOperation; 0]);
        assert_eq!(
            parser.feed(&terminator[..1]).operations,
            [] as [sytui_terminal::ChildVtOperation; 0]
        );
        assert_eq!(
            parser.feed(&terminator[1..]).operations,
            [] as [sytui_terminal::ChildVtOperation; 0]
        );
        assert_eq!(
            parser.feed(b"after").operations,
            vec![ChildVtOperation::Text(String::from("after"))]
        );
        assert_eq!(parser.state(), ChildVtParserState::Ground);
    }
}
