use super::*;
use crate::child_vt_model::totals::RECOUNTS;
use crate::parse_child_vt;

#[test]
fn a_flood_of_queries_is_cheap_and_its_replies_stay_bounded() {
    let bytes = Arc::new(Mutex::new(Vec::new()));
    let blocked = Arc::new(AtomicBool::new(true));
    let process = FakeProcess::waiting(ChildPtyExit { code: None, signal: Some(9) }, false);
    let spawner = InputSpawner {
        writer: RecordingWriter::blocked(Arc::clone(&bytes), Arc::clone(&blocked)),
        process,
    };
    let options = ChildPtyOptions::new("fake", TerminalSize::new(80, 24));
    let mut child = ChildPty::spawn_with(options, &spawner).expect("PTY spawn");
    let history = parse_child_vt("a line of output\r\n".repeat(2_000).as_bytes());
    child.apply_feed_answering(&history).expect("history");
    let queries = parse_child_vt("a\x1b[c".repeat(1_024).as_bytes());
    RECOUNTS.set(0);
    // The child never reads: each poll's replies would pile up.
    for _ in 0..200 {
        child.replies_left = CHILD_PTY_POLL_REPLIES;
        child.apply_feed_answering(&queries).expect("queries");
    }
    assert_eq!(RECOUNTS.get(), 0);
    assert!(child.pending_input_bytes() <= MAX_CHILD_PTY_QUEUED_REPLY_BYTES);
    child.cancel().expect("cancel PTY");
}
