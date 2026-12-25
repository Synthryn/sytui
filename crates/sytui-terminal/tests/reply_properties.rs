//! Property tests for the mouse parser and the terminal reply parsers: any bytes are either
//! decoded or refused, and a well-formed mouse report decodes to what it says.

use proptest::prelude::*;
use sytui_terminal::{
    GeometryProbe, GeometryProbeKind, InputParser, KittyQueryId, MouseEncoding,
    is_device_attributes, parse_cursor_position_report, parse_device_attributes, parse_kitty_reply,
    parse_kitty_reply_payload, parse_mouse, parse_mouse_with_encoding,
    parse_synchronized_output_reply,
};

const ENCODINGS: [MouseEncoding; 4] =
    [MouseEncoding::X10, MouseEncoding::Sgr, MouseEncoding::SgrPixels, MouseEncoding::Unknown];

/// Reply-shaped streams: random bytes almost never open and close a control string.
fn reply_stream() -> impl Strategy<Value = Vec<u8>> {
    let opener = prop::sample::select(vec!["\x1b[", "\x1b[?", "\x1b]", "\x1bP", "\x1b_G", ""]);
    let body = "[0-9;:?$=,a-zA-Z\u{e9}]{0,24}";
    let closer = prop::sample::select(vec!["c", "R", "t", "$y", "\x1b\\", "\x07", ""]);
    prop::collection::vec((opener, body, closer), 1..6).prop_map(|parts| {
        parts.into_iter().flat_map(|(a, b, c)| format!("{a}{b}{c}").into_bytes()).collect()
    })
}

proptest! {
    #![proptest_config(ProptestConfig { failure_persistence: None, ..ProptestConfig::default() })]

    #[test]
    fn mouse_reports_never_panic(
        bytes in prop::collection::vec(any::<u8>(), 0..80),
        prefix in prop::sample::select(vec!["", "\x1b[<", "\x1b[M"]),
    ) {
        let bytes = [prefix.as_bytes(), &bytes].concat();
        for encoding in ENCODINGS {
            let _parsed = parse_mouse_with_encoding(&bytes, encoding);
        }
    }

    #[test]
    fn an_sgr_report_keeps_its_cell(column in 1_u16.., row in 1_u16.., release in any::<bool>()) {
        let end = if release { 'm' } else { 'M' };
        let event = parse_mouse(format!("\x1b[<0;{column};{row}{end}").as_bytes());
        let event = event.map_err(|error| TestCaseError::fail(error.to_string()))?;
        prop_assert_eq!((event.column, event.row), (column - 1, row - 1));
    }

    #[test]
    fn reply_parsers_never_panic(stream in reply_stream(), payload in "\\PC{0,64}") {
        let mut parser = InputParser::new();
        let mut events = parser.feed(&stream, 0).events;
        events.extend(parser.eof(10_000));
        for record in &events {
            let _parsed = parse_kitty_reply(record);
            let _parsed = parse_device_attributes(record);
            let _parsed = is_device_attributes(record);
        }
        let _parsed = parse_cursor_position_report(&payload);
        let _parsed = parse_synchronized_output_reply(&payload);
        let _parsed = GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, &payload);
        let _parsed = GeometryProbe::parse_report(GeometryProbeKind::WindowPixels, &payload);
        if let Ok(id) = KittyQueryId::new(31) {
            let _parsed = parse_kitty_reply_payload(id, &payload);
        }
    }
}
