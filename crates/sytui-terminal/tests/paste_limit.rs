//! The default paste limit at its real size. These are megabytes of input, so they stay out of the
//! unit tests, which Miri also runs.

use sytui_terminal::{InputEvent, InputParser, TerminalInputEvent};

fn paste(length: usize) -> Vec<TerminalInputEvent> {
    let mut bytes = b"\x1b[200~".to_vec();
    bytes.resize(bytes.len() + length, b'a');
    bytes.extend_from_slice(b"\x1b[201~");
    let mut parser = InputParser::new();
    let mut events = Vec::new();
    for chunk in bytes.chunks(65_536) {
        events.extend(parser.feed(chunk, 0).events);
    }
    events
}

#[test]
fn a_paste_under_four_mebibytes_arrives_whole() {
    assert!(matches!(
        paste(3 << 20).as_slice(),
        [TerminalInputEvent { event: InputEvent::Paste(text), .. }] if text.len() == 3 << 20
    ));
}

#[test]
fn a_paste_over_four_mebibytes_is_reported_with_its_size() {
    assert!(matches!(
        paste(5 << 20).as_slice(),
        [TerminalInputEvent { event: InputEvent::Error(error), .. }]
            if error.received == "paste of 5242880 bytes exceeds the 4194304 byte limit"
    ));
}
