//! Reads input until a terminal has answered the question an exit or a suspend ends with.

use std::os::fd::AsFd;
use std::time::Instant;

use rustix::event::{PollFd, PollFlags, Timespec, poll};
use rustix::io::Errno;

const STATUS_ANSWER: &[u8] = b"\x1b[0n";

/// Watches input for the end of the closing question's answer.
#[derive(Debug)]
struct ClosingAnswer {
    /// Status answers still to come if none was read before.
    owed: usize,
    /// The escape sequence being read.
    sequence: Vec<u8>,
    /// What came right before it.
    before: ClosingPart,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum ClosingPart {
    Other,
    Status,
    AttributesAfterStatus,
}

impl ClosingAnswer {
    const fn new(owed: usize) -> Self {
        Self { owed, sequence: Vec::new(), before: ClosingPart::Other }
    }

    /// Takes one byte; returns whether the answer is complete.
    fn ends_with(&mut self, byte: u8) -> bool {
        if byte == b'\x1b' {
            if !self.sequence.is_empty() {
                self.before = ClosingPart::Other;
            }
            self.sequence.clear();
        } else if self.sequence.is_empty() {
            self.before = ClosingPart::Other;
            return false;
        }
        self.sequence.push(byte);
        match self.sequence.as_slice() {
            STATUS_ANSWER => {
                self.owed = self.owed.saturating_sub(1);
                let marked = self.before == ClosingPart::AttributesAfterStatus;
                self.sequence.clear();
                self.before = ClosingPart::Status;
                marked || self.owed == 0
            }
            [b'\x1b', b'[', b'?', .., b'c'] => {
                self.sequence.clear();
                self.before = match self.before {
                    ClosingPart::Status => ClosingPart::AttributesAfterStatus,
                    _ => ClosingPart::Other,
                };
                false
            }
            [b'\x1b']
            | [b'\x1b', b'[']
            | [b'\x1b', b'[', b'0' | b'?']
            | [b'\x1b', b'[', b'?', .., b'0'..=b'9' | b';'] => false,
            _ => {
                self.sequence.clear();
                self.before = ClosingPart::Other;
                false
            }
        }
    }
}

/// Most reads of what already waits: a terminal that never stops sending must not hold the exit.
const WAITING_READS: usize = 64;

/// Read input into `unread` until the closing question is answered, with `owed` status answers in
/// all or the marked pair at its end, the input ends or `deadline` passes.
pub(super) fn read_until_answered(
    input: impl AsFd,
    owed: usize,
    deadline: Instant,
    unread: &mut Vec<u8>,
) {
    let mut answer = ClosingAnswer::new(owed);
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return;
        }
        let timeout = Timespec {
            tv_sec: i64::try_from(left.as_secs()).unwrap_or(i64::MAX),
            tv_nsec: left.subsec_nanos().into(),
        };
        let before = unread.len();
        match read_within(&input, &timeout, unread) {
            Ok(true) => {}
            Err(Errno::INTR | Errno::AGAIN) => continue,
            Ok(false) | Err(_) => return,
        }
        // To the end of the chunk: what stays unread would be typed into the shell.
        let mut answered = false;
        for &byte in &unread[before..] {
            answered |= answer.ends_with(byte);
        }
        if answered {
            return;
        }
    }
}

/// Read the input that already waits into `unread`.
pub(super) fn read_waiting(input: impl AsFd, unread: &mut Vec<u8>) {
    let now = Timespec { tv_sec: 0, tv_nsec: 0 };
    for _ in 0..WAITING_READS {
        match read_within(&input, &now, unread) {
            Ok(true) | Err(Errno::INTR) => {}
            Ok(false) | Err(_) => return,
        }
    }
}

/// Append one chunk to `unread`; false if none came in time or the input ended.
fn read_within(input: impl AsFd, timeout: &Timespec, unread: &mut Vec<u8>) -> Result<bool, Errno> {
    if poll(&mut [PollFd::new(&input, PollFlags::IN)], Some(timeout))? == 0 {
        return Ok(false);
    }
    let mut chunk = [0_u8; 1024];
    let read = rustix::io::read(&input, &mut chunk)?;
    unread.extend_from_slice(&chunk[..read]);
    Ok(read > 0)
}
