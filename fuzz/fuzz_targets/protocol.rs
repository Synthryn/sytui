//! The binary wire protocol between JS and native, and the other packet decoders.
//!
//! Byte 0 selects the decoder.
#![no_main]

use libfuzzer_sys::fuzz_target;
use sytui_engine_paint::{PaintRect, canvas_path};
use sytui_protocol::{EventBatch, MutationBatch, decode_style_authoring, decode_stylesheet_syntax};

fuzz_target!(|data: &[u8]| {
    let Some((&mode, rest)) = data.split_first() else { return };
    match mode % 5 {
        0 => {
            if let Ok(batch) = MutationBatch::decode(rest) {
                // Whatever decodes must encode, and decode again to the same value.
                if let Ok(bytes) = batch.encode() {
                    let again = MutationBatch::decode(&bytes);
                    assert_eq!(again.as_ref(), Ok(&batch), "mutation batch does not round-trip");
                }
            }
        }
        1 => {
            if let Ok(batch) = EventBatch::decode(rest) {
                if let Ok(bytes) = batch.encode() {
                    assert_eq!(bytes.len(), batch.encoded_size(), "event size estimate is wrong");
                    let again = EventBatch::decode(&bytes);
                    assert_eq!(again.as_ref(), Ok(&batch), "event batch does not round-trip");
                }
            }
        }
        2 => {
            if let Ok(authoring) = decode_style_authoring(rest) {
                let _ = format!("{authoring:?}").len();
            }
        }
        3 => {
            if let Ok(syntax) = decode_stylesheet_syntax(rest) {
                let _ = format!("{syntax:?}").len();
            }
        }
        _ => {
            let bounds = PaintRect { x: 0, y: 0, width: 640, height: 480 };
            if let Ok(paths) = canvas_path::decode(rest, bounds) {
                let _ = format!("{paths:?}").len();
            }
        }
    }
});
