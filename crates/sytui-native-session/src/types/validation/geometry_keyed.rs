//! What differs between two geometry lists whose keys differ too.

use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use super::super::ChunkedList;
use super::geometry_shift::{DeltaBuilder, PositionalDelta, Shift};

/// The entries the host is sent, and the keys it drops before it takes them.
pub(super) struct KeyedDelta<'a, T, K> {
    pub(super) entries: PositionalDelta<'a, T>,
    /// In ascending order.
    pub(super) removed: Vec<K>,
}

/// `current` against `baseline`, whose keys are distinct, for a host that drops the removed keys,
/// replaces a changed entry where it stands and puts a new one at the end.
///
/// Entries keep their place up to the first one that is new or out of order. From there on all
/// are sent again: those the baseline holds count as removed and new. `None` when that is most of
/// the list, or when `current` repeats a key.
pub(super) fn keyed_delta<'a, T: Clone, K: Copy + Eq + Hash + Ord>(
    baseline: &ChunkedList<T>,
    current: &'a ChunkedList<T>,
    key: impl Fn(&T) -> K,
    (same, shift_of): (impl Fn(&T, &T) -> bool, impl Fn(&T, &T) -> Option<Shift>),
) -> Option<KeyedDelta<'a, T, K>> {
    let head = baseline.iter().zip(current).take_while(|(old, new)| key(old) == key(new)).count();
    let later = baseline.iter().enumerate().skip(head);
    let previous: HashMap<K, usize> = later.map(|(from, old)| (key(old), from)).collect();

    let mut delta = DeltaBuilder::new(current);
    let mut stays = vec![false; baseline.len()];
    let mut next = 0;
    let mut kept = 0;
    for (to, new) in current.iter().enumerate() {
        let from = if to < head { Some(to) } else { previous.get(&key(new)).copied() };
        let Some(from) = from.filter(|from| *from >= next) else { break };
        let old = baseline.get(from)?;
        if same(old, new) {
            delta.unchanged();
        } else {
            delta.replaced(from, (to, new), shift_of(old, new));
        }
        stays[from] = true;
        next = from + 1;
        kept = to + 1;
    }

    let mut entries = delta.finish();
    let mut sent = HashSet::new();
    let mut again = 0;
    for new in current.iter().skip(kept) {
        let new_key = key(new);
        if !sent.insert(new_key) {
            return None;
        }
        again += usize::from(previous.contains_key(&new_key));
        entries.changed.push(new);
    }
    if again * 2 > current.len() || current.iter().take(kept).any(|new| sent.contains(&key(new))) {
        return None;
    }
    let gone = baseline.iter().zip(&stays).filter(|(_, stays)| !**stays);
    let mut removed: Vec<K> = gone.map(|(old, _)| key(old)).collect();
    removed.sort_unstable();
    Some(KeyedDelta { entries, removed })
}

#[cfg(test)]
mod tests {
    use super::*;

    type Entry = (char, i32);
    type Sent = (Vec<Entry>, Vec<char>);

    fn delta(baseline: &[Entry], current: &[Entry]) -> Option<Sent> {
        let (baseline, current) = (list(baseline), list(current));
        let shifted = |old: &Entry, new: &Entry| Some((0, new.1 - old.1));
        let found = keyed_delta(&baseline, &current, |(key, _)| *key, (PartialEq::eq, shifted))?;
        assert_eq!(found.entries.runs, []);
        Some((found.entries.changed.into_iter().copied().collect(), found.removed))
    }

    fn list(entries: &[Entry]) -> ChunkedList<Entry> {
        entries.iter().copied().collect()
    }

    /// What the host makes of a delta.
    fn applied(baseline: &[Entry], (changed, removed): &Sent) -> Vec<Entry> {
        let mut entries: Vec<Entry> =
            baseline.iter().filter(|(key, _)| !removed.contains(key)).copied().collect();
        for entry in changed {
            match entries.iter_mut().find(|(key, _)| *key == entry.0) {
                Some(known) => *known = *entry,
                None => entries.push(*entry),
            }
        }
        entries
    }

    #[test]
    fn keeps_only_changed_new_and_removed_entries() {
        let found = delta(&[('a', 1), ('b', 2), ('c', 3)], &[('a', 1), ('c', 9), ('d', 4)]);
        assert_eq!(found, Some((vec![('c', 9), ('d', 4)], vec!['b'])));
    }

    #[test]
    fn sends_what_follows_a_new_or_moved_entry_again() {
        let baseline = [('a', 1), ('b', 2), ('c', 3), ('d', 4), ('e', 5)];
        for (current, resent) in [
            (vec![('a', 1), ('b', 2), ('c', 3), ('n', 0), ('d', 4), ('e', 5)], vec!['d', 'e']),
            (vec![('a', 1), ('c', 3), ('n', 0), ('e', 5)], vec!['b', 'd', 'e']),
            (vec![('a', 1), ('b', 2), ('c', 3), ('e', 5), ('d', 4)], vec!['d']),
        ] {
            let found = delta(&baseline, &current).expect("delta");
            assert_eq!(found.1, resent);
            assert_eq!(applied(&baseline, &found), current);
        }
    }

    #[test]
    fn falls_back_to_a_snapshot_when_most_is_sent_again_or_a_key_repeats() {
        assert_eq!(delta(&[('a', 1), ('b', 2)], &[('n', 0), ('a', 1), ('b', 2)]), None);
        assert_eq!(delta(&[('a', 1)], &[('a', 1), ('a', 1)]), None);
        assert_eq!(delta(&[('a', 1)], &[('a', 1), ('n', 1), ('n', 1)]), None);
    }

    #[test]
    fn runs_that_moved_around_a_removed_entry_name_their_places_in_the_baseline() {
        let column = |rows: std::ops::Range<u32>, by: i32| -> ChunkedList<(u32, i32)> {
            rows.map(|row| (row, i32::try_from(row).expect("row") + by)).collect()
        };
        let baseline = column(0..60, 0);
        let mut current = column(0..60, -2).to_vec();
        current.remove(20);
        current.insert(57, (99, 7));
        let current = ChunkedList::from(current);
        let by = |old: &(u32, i32), new: &(u32, i32)| Some((0, new.1 - old.1));
        let found =
            keyed_delta(&baseline, &current, |(key, _)| *key, (PartialEq::eq, by)).expect("delta");
        let runs = found.entries.runs.iter().map(|run| (run.start, run.count, run.by));
        assert_eq!(runs.collect::<Vec<_>>(), [(0, 20, (0, -2)), (21, 37, (0, -2))]);
        assert_eq!(found.entries.changed, [&(99, 7), &(58, 56), &(59, 57)]);
        assert_eq!(found.removed, [20, 58, 59]);
    }
}
