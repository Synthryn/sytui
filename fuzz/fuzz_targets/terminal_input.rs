//! Terminal input: keys, mouse, bracketed paste, focus and terminal replies.
//!
//! Byte 0 selects the mouse encoding, the chunk size and the time between chunks; the rest is
//! the byte stream a terminal (or a program writing to it) could send. Every record is passed
//! on to the reply parsers and to the event assembler, as the session does.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_protocol::SessionId;
use sytui_terminal::{
    GeometryProbe, GeometryProbeKind, InputEvent, InputParser, KittyQueryId, MouseEncoding,
    TerminalEventAssembler, TerminalInputEvent, is_device_attributes, parse_cursor_position_report,
    parse_device_attributes, parse_key, parse_kitty_reply, parse_kitty_reply_payload,
    parse_mouse_with_encoding, parse_synchronized_output_reply,
};

fn route(events: Vec<TerminalInputEvent>, assembler: &mut TerminalEventAssembler) {
    for record in events {
        if let InputEvent::Reply { payload, .. } = &record.event {
            let _ = parse_kitty_reply(&record);
            let _ = parse_device_attributes(&record);
            let _ = is_device_attributes(&record);
            let _ = parse_cursor_position_report(payload);
            let _ = parse_synchronized_output_reply(payload);
            let _ = GeometryProbe::parse_report(GeometryProbeKind::CellDimensions, payload);
            let _ = GeometryProbe::parse_report(GeometryProbeKind::WindowPixels, payload);
            if let Ok(id) = KittyQueryId::new(31) {
                let _ = parse_kitty_reply_payload(id, payload);
            }
        }
        let _ = assembler.assemble(record);
    }
}

fuzz_target!(|data: &[u8]| {
    let Some((&control, stream)) = data.split_first() else { return };
    let encoding = match control & 3 {
        0 => MouseEncoding::X10,
        1 => MouseEncoding::Sgr,
        2 => MouseEncoding::SgrPixels,
        _ => MouseEncoding::Unknown,
    };
    let _ = parse_key(stream);
    let _ = parse_mouse_with_encoding(stream, encoding);

    let Ok(session) = SessionId::new(1) else { return };
    let Ok(mut assembler) = TerminalEventAssembler::new(session) else { return };
    let mut parser = InputParser::new();
    parser.set_mouse_encoding(encoding);
    let step = match (control >> 2) & 3 {
        0 => usize::MAX,
        1 => 1,
        2 => 3,
        _ => 17,
    };
    let gap_ms = match (control >> 4) & 3 {
        0 => 0,
        1 => 1,
        2 => 40,
        _ => 5_000,
    };
    let mut now = 0_u64;
    for chunk in stream.chunks(step.min(stream.len().max(1))) {
        let mut pending = chunk.to_vec();
        for _ in 0..64 {
            if pending.is_empty() {
                break;
            }
            let result = parser.feed(&pending, now);
            // The parser must account for every byte: accepted plus returned remainder.
            assert_eq!(result.accepted_bytes + result.remainder.len(), pending.len());
            assert_eq!(&pending[result.accepted_bytes..], &result.remainder[..]);
            let stalled = result.accepted_bytes == 0;
            route(result.events, &mut assembler);
            if stalled {
                break;
            }
            pending = result.remainder;
        }
        now += gap_ms;
        route(parser.advance(now), &mut assembler);
    }
    now += 10_000;
    route(parser.advance(now), &mut assembler);
    route(parser.eof(now), &mut assembler);
});
