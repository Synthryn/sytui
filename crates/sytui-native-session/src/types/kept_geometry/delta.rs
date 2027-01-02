//! What differs between two lists of entries, each found by its position and known by its key.

use std::collections::{HashMap, HashSet};
use std::hash::Hash;
use std::ops::Range;

/// The offset a moved entry has from where it was, across and down.
pub(super) type Shift = (i32, i32);

/// The fewest consecutive entries worth a shift record: a shorter run costs less sent whole.
const MIN_RUN: usize = 16;

/// Consecutive entries, by position in the baseline, that all moved by one offset.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct ShiftRun {
    pub(super) start: usize,
    pub(super) count: usize,
    pub(super) by: Shift,
}

/// How an entry compares with the one it stands for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Change {
    Same,
    Moved(Shift),
    Other,
}

/// What a host that holds the baseline is sent: it drops the removed keys, moves the runs,
/// replaces a changed entry where it stands and puts a new one at the end.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct Delta<K> {
    /// Positions in the current list of what is sent whole, ascending.
    pub(super) changed: Vec<usize>,
    pub(super) runs: Vec<ShiftRun>,
    /// In ascending order.
    pub(super) removed: Vec<K>,
}

impl<K> Default for Delta<K> {
    fn default() -> Self {
        Self { changed: Vec::new(), runs: Vec::new(), removed: Vec::new() }
    }
}

/// Gathers the changes of entries both lists hold, taken in order.
struct Builder<K> {
    delta: Delta<K>,
    /// The run still growing, and where its first entry is in the current list.
    open: Option<(ShiftRun, usize)>,
}

impl<K> Builder<K> {
    const fn new() -> Self {
        let delta = Delta { changed: Vec::new(), runs: Vec::new(), removed: Vec::new() };
        Self { delta, open: None }
    }

    /// The entry at `to` stands for that at `from` of the baseline.
    fn push(&mut self, from: usize, to: usize, change: Change) {
        let Change::Moved(by) = change else {
            self.close();
            if change == Change::Other {
                self.delta.changed.push(to);
            }
            return;
        };
        if let Some((run, _)) = &mut self.open
            && run.by == by
            && run.start + run.count == from
        {
            run.count += 1;
            return;
        }
        self.close();
        self.open = Some((ShiftRun { start: from, count: 1, by }, to));
    }

    /// Records the open run as one, or sends its entries whole when it is too short to pay for a
    /// record.
    fn close(&mut self) {
        let Some((run, at)) = self.open.take() else { return };
        if run.count >= MIN_RUN {
            self.delta.runs.push(run);
        } else {
            self.delta.changed.extend(at..at + run.count);
        }
    }

    fn finish(mut self) -> Delta<K> {
        self.close();
        self.delta
    }
}

/// The delta between two lists, the baseline with distinct keys, that hold the same keys up to
/// `head`. Of those only the ones in `stretches`, ascending, can differ; `tails` are the keys from
/// there on, of the baseline and now. `change` compares the entry at the first position, in the
/// baseline, with that at the second.
///
/// Entries keep their place up to the first one that is new or out of order. From there on all
/// are sent again: those the baseline holds count as removed and new. `None` when that is most of
/// the list, or when a key repeats.
pub(super) fn from_head<K: Copy + Eq + Hash + Ord>(
    head: usize,
    stretches: impl IntoIterator<Item = Range<usize>>,
    (before, now): (&[K], &[K]),
    change: impl Fn(usize, usize) -> Change,
) -> Option<Delta<K>> {
    let mut delta = Builder::new();
    for index in stretches.into_iter().flatten() {
        delta.push(index, index, change(index, index));
    }
    let shared = before.iter().zip(now).take_while(|(old, new)| old == new).count();
    let previous: HashMap<K, usize> =
        before.iter().enumerate().skip(shared).map(|(from, old)| (*old, from)).collect();
    let mut stays = vec![false; before.len()];
    let mut next = 0;
    let mut kept = 0;
    for (to, new) in now.iter().enumerate() {
        let from = if to < shared { Some(to) } else { previous.get(new).copied() };
        let Some(from) = from.filter(|from| *from >= next) else { break };
        delta.push(head + from, head + to, change(head + from, head + to));
        *stays.get_mut(from)? = true;
        next = from + 1;
        kept = to + 1;
    }

    let mut delta = delta.finish();
    let mut sent = HashSet::new();
    let mut again = 0;
    for (to, new) in now.iter().enumerate().skip(kept) {
        if !sent.insert(*new) {
            return None;
        }
        again += usize::from(previous.contains_key(new));
        delta.changed.push(head + to);
    }
    if again * 2 > head + now.len() || now.iter().take(kept).any(|new| sent.contains(new)) {
        return None;
    }
    let gone = before.iter().zip(&stays).filter(|(_, stays)| !**stays);
    delta.removed = gone.map(|(old, _)| *old).collect();
    delta.removed.sort_unstable();
    Some(delta)
}

#[cfg(test)]
mod tests {
    use super::*;

    type Entry = (char, i32);
    type Sent = (Vec<Entry>, Vec<char>);

    fn keyed(before: &[Entry], now: &[Entry]) -> Option<Sent> {
        let keys = |entries: &[Entry]| entries.iter().map(|(key, _)| *key).collect::<Vec<_>>();
        let change = |from: usize, to: usize| {
            if before[from] == now[to] { Change::Same } else { Change::Other }
        };
        let found = from_head(0, [], (&keys(before), &keys(now)), change)?;
        assert_eq!(found.runs, []);
        Some((found.changed.iter().map(|at| now[*at]).collect(), found.removed))
    }

    /// What the host makes of a delta.
    fn applied(before: &[Entry], (changed, removed): &Sent) -> Vec<Entry> {
        let mut entries: Vec<Entry> =
            before.iter().filter(|(key, _)| !removed.contains(key)).copied().collect();
        for entry in changed {
            match entries.iter_mut().find(|(key, _)| *key == entry.0) {
                Some(known) => *known = *entry,
                None => entries.push(*entry),
            }
        }
        entries
    }

    fn moved(before: &[i32], now: &[i32]) -> Change {
        match (before, now) {
            ([old], [new]) if old == new => Change::Same,
            ([old], [new]) => Change::Moved((0, new - old)),
            _ => Change::Other,
        }
    }

    fn within(stretches: &[(usize, usize)], before: &[i32], now: &[i32]) -> Delta<u32> {
        assert_eq!(before.len(), now.len());
        let change = |from: usize, to: usize| moved(&before[from..=from], &now[to..=to]);
        from_head(now.len(), stretches.iter().map(|(from, to)| *from..*to), (&[], &[]), change)
            .expect("delta")
    }

    #[test]
    fn keeps_only_changed_new_and_removed_entries() {
        let found = keyed(&[('a', 1), ('b', 2), ('c', 3)], &[('a', 1), ('c', 9), ('d', 4)]);
        assert_eq!(found, Some((vec![('c', 9), ('d', 4)], vec!['b'])));
    }

    #[test]
    fn sends_what_follows_a_new_or_moved_entry_again() {
        let before = [('a', 1), ('b', 2), ('c', 3), ('d', 4), ('e', 5)];
        for (now, resent) in [
            (vec![('a', 1), ('b', 2), ('c', 3), ('n', 0), ('d', 4), ('e', 5)], vec!['d', 'e']),
            (vec![('a', 1), ('c', 3), ('n', 0), ('e', 5)], vec!['b', 'd', 'e']),
            (vec![('a', 1), ('b', 2), ('c', 3), ('e', 5), ('d', 4)], vec!['d']),
        ] {
            let found = keyed(&before, &now).expect("delta");
            assert_eq!(found.1, resent);
            assert_eq!(applied(&before, &found), now);
        }
    }

    #[test]
    fn falls_back_to_a_snapshot_when_most_is_sent_again_or_a_key_repeats() {
        assert_eq!(keyed(&[('a', 1), ('b', 2)], &[('n', 0), ('a', 1), ('b', 2)]), None);
        assert_eq!(keyed(&[('a', 1)], &[('a', 1), ('a', 1)]), None);
        assert_eq!(keyed(&[('a', 1)], &[('a', 1), ('n', 1), ('n', 1)]), None);
    }

    #[test]
    fn runs_that_moved_around_a_removed_entry_name_their_places_in_the_baseline() {
        let before: Vec<u32> = (0..60).collect();
        let mut now = before.clone();
        now.remove(20);
        now.insert(57, 99);
        let found =
            from_head(0, [], (&before, &now), |_, _| Change::Moved((0, -2))).expect("delta");
        let runs = found.runs.iter().map(|run| (run.start, run.count, run.by));
        assert_eq!(runs.collect::<Vec<_>>(), [(0, 20, (0, -2)), (21, 37, (0, -2))]);
        let sent: Vec<u32> = found.changed.iter().map(|at| now[*at]).collect();
        assert_eq!(sent, [99, 58, 59]);
        assert_eq!(found.removed, [20, 58, 59]);
    }

    #[test]
    fn what_follows_a_shared_head_is_told_by_its_place_in_the_whole_list() {
        let (before, now) = ([30_u32, 31, 32], [30, 99, 31, 32]);
        let change = |from: usize, to: usize| match (from, to) {
            (4, 4) | (30, 30) => Change::Other,
            _ => Change::Same,
        };
        let found = from_head(30, std::iter::once(3..6), (&before, &now), change).expect("delta");
        assert_eq!(found.changed, [4, 30, 31, 32, 33]);
        assert_eq!(found.removed, [31, 32]);
    }

    #[test]
    fn a_long_uniform_run_is_one_record_and_the_rest_is_sent_whole() {
        let before: Vec<i32> = (0..40).collect();
        let mut now: Vec<i32> = (0..40).map(|row| row - 1).collect();
        now[11] = 11;
        let found = within(&[(0, 40)], &before, &now);
        assert_eq!(found.runs, [ShiftRun { start: 12, count: 28, by: (0, -1) }]);
        // Entry 11 did not change, and the eleven before it are too few.
        assert_eq!(found.changed, (0..11).collect::<Vec<_>>());
    }

    #[test]
    fn runs_break_at_a_different_offset_and_between_stretches() {
        let before: Vec<i32> = (0..60).collect();
        let now: Vec<i32> = (0..60).map(|row| if row < 20 { row + 1 } else { row + 2 }).collect();
        let found = within(&[(0, 40), (44, 60)], &before, &now);
        assert_eq!(
            found.runs,
            [
                ShiftRun { start: 0, count: 20, by: (0, 1) },
                ShiftRun { start: 20, count: 20, by: (0, 2) },
                ShiftRun { start: 44, count: 16, by: (0, 2) },
            ]
        );
        assert_eq!(found.changed, [] as [usize; 0]);
    }
}
