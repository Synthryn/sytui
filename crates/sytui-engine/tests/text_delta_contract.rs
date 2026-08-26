use sytui_engine::{MAX_TEXT_DELTA_BYTES, TextDelta, TextDeltaBuffer, TextDeltaError};

#[test]
fn public_delta_buffer_keeps_append_streams_bounded_and_tail_anchored() {
    let mut stream = TextDeltaBuffer::new("head", 8).expect("stream");
    let receipt = stream.apply(TextDelta::append("-012345")).expect("delta");

    assert!(receipt.truncated);
    assert_eq!(stream.text(), "d-012345");
    assert!(stream.bytes() <= stream.maximum());
}

#[test]
fn public_delta_buffer_rejects_cancelled_and_oversized_sources_atomically() {
    let mut stream = TextDeltaBuffer::new("seed", 16).expect("stream");
    assert_eq!(
        stream.apply(TextDelta::append(&"x".repeat(MAX_TEXT_DELTA_BYTES + 1))),
        Err(TextDeltaError::SourceTooLarge {
            actual: MAX_TEXT_DELTA_BYTES + 1,
            maximum: MAX_TEXT_DELTA_BYTES,
        })
    );
    assert_eq!(stream.text(), "seed");
    stream.cancel();
    assert_eq!(stream.apply(TextDelta::replace("next")), Err(TextDeltaError::Cancelled));
    assert_eq!(stream.text(), "seed");
}

#[test]
fn public_delta_buffer_uses_utf8_bytes_for_astral_source_admission() {
    let mut stream = TextDeltaBuffer::new("seed", 16).expect("stream");
    let source = "😀".repeat(MAX_TEXT_DELTA_BYTES / 4 + 1);
    let actual = source.len();

    assert_eq!(
        stream.apply(TextDelta::append(&source)),
        Err(TextDeltaError::SourceTooLarge { actual, maximum: MAX_TEXT_DELTA_BYTES })
    );
    assert_eq!(stream.text(), "seed");
}
