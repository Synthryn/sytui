use syntect::parsing::{ParseState, ScopeStack};

/// Inputs with fewer lines than this are parsed straight; remembering would cost more than it saves.
pub(crate) const CACHE_MIN_LINES: usize = 256;
/// Lines between two remembered checkpoints.
pub(crate) const INTERVAL: usize = 128;
/// Inputs remembered at once; the least recently used one is dropped first.
const ENTRIES: usize = 2;

/// Parser state at the start of a line.
pub(crate) struct Checkpoint {
    pub(crate) line: usize,
    pub(crate) byte: usize,
    pub(crate) parser: (ParseState, ScopeStack),
}

struct Entry {
    language: String,
    code: String,
    points: Vec<Checkpoint>,
    /// State at the start of the last line, where highlighting code that grew resumes.
    tail: Option<Checkpoint>,
}

/// Checkpoints of the most recently highlighted inputs.
pub(crate) struct CheckpointCache {
    entries: Vec<Entry>,
}

impl CheckpointCache {
    pub(crate) const fn new() -> Self {
        Self { entries: Vec::new() }
    }

    /// The latest checkpoint at or before line `first_line` that is still valid for `code`.
    ///
    /// Makes the entry for `language` current: points past the first byte where `code` differs
    /// from what they were taken from are dropped, and later [`Self::remember`] calls belong to
    /// `code`.
    pub(crate) fn resume(
        &mut self,
        language: &str,
        code: &str,
        first_line: usize,
    ) -> Option<Checkpoint> {
        let position = self.entries.iter().position(|entry| entry.language == language);
        let mut entry = match position {
            Some(index) => self.entries.remove(index),
            None => Entry {
                language: language.to_owned(),
                code: String::new(),
                points: Vec::new(),
                tail: None,
            },
        };
        let common = common_prefix(entry.code.as_bytes(), code.as_bytes());
        entry.points.retain(|point| point.byte <= common);
        entry.tail.take_if(|point| point.byte > common);
        if entry.code != code {
            code.clone_into(&mut entry.code);
        }
        let reaches = |point: &&Checkpoint| point.line <= first_line;
        let best = entry.points.iter().rev().find(reaches);
        let best = best.into_iter().chain(entry.tail.iter().filter(reaches));
        let best = best.max_by_key(|point| point.line).map(|point| Checkpoint {
            line: point.line,
            byte: point.byte,
            parser: point.parser.clone(),
        });
        self.entries.push(entry);
        if self.entries.len() > ENTRIES {
            self.entries.remove(0);
        }
        best
    }

    /// Remember the parser state at the start of the last line of the current entry.
    pub(crate) fn remember_tail(
        &mut self,
        line: usize,
        byte: usize,
        parser: &(ParseState, ScopeStack),
    ) {
        let Some(entry) = self.entries.last_mut() else { return };
        entry.tail = Some(Checkpoint { line, byte, parser: parser.clone() });
    }

    /// Remember the parser state at the start of `line` for the current entry.
    pub(crate) fn remember(&mut self, line: usize, byte: usize, parser: &(ParseState, ScopeStack)) {
        let Some(entry) = self.entries.last_mut() else { return };
        if entry.points.last().is_none_or(|last| last.line < line) {
            entry.points.push(Checkpoint { line, byte, parser: parser.clone() });
        }
    }
}

fn common_prefix(left: &[u8], right: &[u8]) -> usize {
    let limit = left.len().min(right.len());
    let mut low = 0;
    let mut high = limit;
    // Longest prefix on which the slices are equal; equality of a prefix is monotonic.
    while low < high {
        let middle = low + (high - low).div_ceil(2);
        if left[..middle] == right[..middle] {
            low = middle;
        } else {
            high = middle - 1;
        }
    }
    low
}
