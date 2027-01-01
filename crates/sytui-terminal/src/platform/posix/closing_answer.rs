//! Reads input until a terminal has answered the question an exit or a suspend ends with.

use std::os::fd::AsFd;
use std::time::Instant;

use rustix::io::Errno;

const STATUS_ANSWER: &[u8] = b"\x1b[0n";

/// Ctrl+C: the byte, and the key as the Kitty keyboard protocol says it.
const INTERRUPTS: [&[u8]; 3] = [b"\x03", b"\x1b[99;5u", b"\x1b[99;5:1u"];

/// Finds a Ctrl+C in what is read and dropped.
#[derive(Debug, Default)]
struct Interrupt {
    found: bool,
    /// The end of what was read, in which a key may have begun.
    tail: Vec<u8>,
}

impl Interrupt {
    fn read(&mut self, chunk: &[u8]) {
        self.tail.extend_from_slice(chunk);
        self.found |= INTERRUPTS
            .iter()
            .any(|key| self.tail.windows(key.len()).any(|window| window == *key));
        let begun = INTERRUPTS.iter().map(|key| key.len()).max().unwrap_or(1) - 1;
        self.tail.drain(..self.tail.len().saturating_sub(begun));
    }
}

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

/// Read and drop input until the closing question is answered, with `owed` status answers in all
/// or the marked pair at its end, the input ends or `deadline` passes. Tells whether a Ctrl+C was
/// dropped.
pub(super) fn read_until_answered(input: impl AsFd, owed: usize, deadline: Instant) -> bool {
    use rustix::event::{PollFd, PollFlags, Timespec, poll};

    let mut answer = ClosingAnswer::new(owed);
    let mut interrupt = Interrupt::default();
    let mut chunk = [0_u8; 1024];
    loop {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return interrupt.found;
        }
        let timeout = Timespec {
            tv_sec: i64::try_from(left.as_secs()).unwrap_or(i64::MAX),
            tv_nsec: left.subsec_nanos().into(),
        };
        match poll(&mut [PollFd::new(&input, PollFlags::IN)], Some(&timeout)) {
            Ok(0) => return interrupt.found,
            Ok(_) => {}
            Err(Errno::INTR) => continue,
            Err(_) => return interrupt.found,
        }
        let read = match rustix::io::read(&input, &mut chunk) {
            Ok(0) => return interrupt.found,
            Ok(read) => read,
            Err(Errno::INTR | Errno::AGAIN) => continue,
            Err(_) => return interrupt.found,
        };
        // To the end of the chunk: what stays unread would be typed into the shell.
        interrupt.read(&chunk[..read]);
        let mut answered = false;
        for &byte in &chunk[..read] {
            answered |= answer.ends_with(byte);
        }
        if answered {
            return interrupt.found;
        }
    }
}
