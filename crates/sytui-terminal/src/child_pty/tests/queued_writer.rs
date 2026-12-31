use super::super::queued_writer::QueuedWriter;
use super::*;
use std::io::Write;

/// Takes a chunk only when `permits` lets it, as a pipe nobody reads; fails once they are gone.
struct SlowPipe {
    permits: mpsc::Receiver<()>,
    taken: mpsc::Sender<Vec<u8>>,
}

impl Write for SlowPipe {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.permits.recv().map_err(|_| io::Error::from(io::ErrorKind::BrokenPipe))?;
        self.taken.send(bytes.to_vec()).map_err(io::Error::other)?;
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn a_pipe_nobody_reads_does_not_hold_the_writer_and_loses_nothing() {
    let (permit, permits) = mpsc::channel();
    let (taken, received) = mpsc::channel();
    let mut writer = QueuedWriter::new(SlowPipe { permits, taken }).expect("writer thread");
    let input: Vec<u8> = (0..=u8::MAX).cycle().take(200_000).collect();
    let mut sent = 0;
    while let Ok(count) = writer.write(&input[sent..]) {
        sent += count;
    }
    assert_eq!(
        writer.write(b"x").expect_err("the queue is full").kind(),
        io::ErrorKind::WouldBlock
    );
    assert!((64 * 1024..=68 * 1024).contains(&sent), "{sent} bytes wait");

    let mut arrived = Vec::new();
    while arrived.len() < input.len() {
        permit.send(()).expect("the thread runs");
        arrived.extend(received.recv().expect("a chunk"));
        while sent < input.len() {
            let Ok(count) = writer.write(&input[sent..]) else { break };
            sent += count;
        }
    }
    assert!(arrived == input, "the bytes arrive in order");

    drop(permit);
    let error = loop {
        match writer.write(b"x") {
            Ok(_) => thread::yield_now(),
            Err(error) if error.kind() == io::ErrorKind::WouldBlock => thread::yield_now(),
            Err(error) => break error,
        }
    };
    assert_eq!(error.kind(), io::ErrorKind::BrokenPipe);
}
