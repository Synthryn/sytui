//! Whole-entry translations between two geometries, which the host follows without receiving the entries.

use super::super::{
    ChunkedList, NativeGeometryHitRegion, NativeGeometryPlacement, NativeGeometryRect,
};

/// The cell offset a translated entry moved by, as columns then rows.
pub(crate) type Shift = (i32, i32);

/// The offset that moves `old` onto `new`, when they differ only in position.
pub(super) fn rect_shift(old: &NativeGeometryRect, new: &NativeGeometryRect) -> Option<Shift> {
    (old.width == new.width && old.height == new.height).then_some(())?;
    Some((new.column.checked_sub(old.column)?, new.row.checked_sub(old.row)?))
}

/// `rect` moved by `by`; `None` when a coordinate leaves the cell range.
pub(super) fn shifted_by(rect: &NativeGeometryRect, by: Shift) -> Option<NativeGeometryRect> {
    Some(NativeGeometryRect {
        column: rect.column.checked_add(by.0)?,
        row: rect.row.checked_add(by.1)?,
        ..*rect
    })
}

/// Whether `new` is `old` moved by `by`: `old`'s optional rectangle shifted, or absent in both.
pub(super) fn optional_shifted_by(
    old: Option<&NativeGeometryRect>,
    new: Option<&NativeGeometryRect>,
    by: Shift,
) -> bool {
    match (old, new) {
        (None, None) => true,
        (Some(old), Some(new)) => shifted_by(old, by).as_ref() == Some(new),
        _ => false,
    }
}

/// The offset that moves placement `old` onto `new` when nothing else about them differs; `None`
/// for an unmoved or otherwise changed placement.
pub(super) fn placement_shift(
    old: &NativeGeometryPlacement,
    new: &NativeGeometryPlacement,
) -> Option<Shift> {
    let by = rect_shift(&old.rect, &new.rect).filter(|by| *by != (0, 0))?;
    (optional_shifted_by(Some(&old.content_rect), Some(&new.content_rect), by)
        && optional_shifted_by(old.clipped_rect.as_ref(), new.clipped_rect.as_ref(), by)
        && NativeGeometryPlacement {
            rect: new.rect,
            content_rect: new.content_rect,
            clipped_rect: new.clipped_rect,
            ..*old
        } == *new)
        .then_some(by)
}

/// Whether hit region `new` differs from `old` in nothing but where it sits, and neither is
/// visible. A region that cannot be hit has no position anyone acts on, so the host keeps its
/// last record instead of receiving the new position; the position is sent when the region
/// becomes visible or changes in any other way.
pub(super) fn is_unseen_move(old: &NativeGeometryHitRegion, new: &NativeGeometryHitRegion) -> bool {
    #[expect(
        clippy::unneeded_field_pattern,
        reason = "naming every field makes a new one a compile error here, not a silent omission"
    )]
    let NativeGeometryHitRegion {
        target,
        owner,
        rect: _,
        clip_rect: _,
        owner_span: _,
        parts: _,
        scroll_offset,
        visible,
        paint_order,
        backdrop,
        modal_scope,
        pointer_events,
        disabled,
        rounded_mask,
    } = new;
    !old.visible
        && !visible
        && old.target == *target
        && old.owner == *owner
        && old.scroll_offset == *scroll_offset
        && old.paint_order == *paint_order
        && old.backdrop == *backdrop
        && old.modal_scope == *modal_scope
        && old.pointer_events == *pointer_events
        && old.disabled == *disabled
        && old.rounded_mask == *rounded_mask
}

/// The fewest consecutive entries worth a shift record: a shorter run costs less sent whole.
const MIN_RUN: usize = 16;

/// Consecutive entries, by position, that all moved by one offset.
#[derive(Debug, PartialEq, Eq)]
pub(super) struct ShiftRun {
    pub(super) start: usize,
    pub(super) count: usize,
    pub(super) by: Shift,
}

/// What differs between two lists that hold the same keys in the same order.
pub(super) struct PositionalDelta<'a, T> {
    /// Entries of `current` that changed otherwise than by shifting, in order.
    pub(super) changed: Vec<&'a T>,
    /// Runs of entries of `current` that are their baseline's entry shifted.
    pub(super) runs: Vec<ShiftRun>,
}

/// `current` against `baseline` position by position: the entries `same` rejects are changed,
/// and those among them that merely moved by one offset are grouped into runs. `None` when the
/// lists differ in length or in the key at some position, which only a keyed delta can describe.
/// A chunk both lists share holds the same entries on both sides and is skipped whole.
pub(super) fn positional_delta<'a, T: Clone, K: PartialEq>(
    baseline: &ChunkedList<T>,
    current: &'a ChunkedList<T>,
    key: impl Fn(&T) -> K,
    (same, shift_of): (impl Fn(&T, &T) -> bool, impl Fn(&T, &T) -> Option<Shift>),
) -> Option<PositionalDelta<'a, T>> {
    if baseline.len() != current.len() {
        return None;
    }
    let mut delta = PositionalDelta { changed: Vec::new(), runs: Vec::new() };
    let mut open: Option<ShiftRun> = None;
    let mut position = 0;
    for (old_chunk, new_chunk) in baseline.chunks().zip(current.chunks()) {
        if std::ptr::eq(old_chunk, new_chunk) {
            close_run(&mut delta, open.take(), current);
            position += new_chunk.len();
            continue;
        }
        for (old, new) in old_chunk.iter().zip(new_chunk) {
            if key(old) != key(new) {
                return None;
            }
            let unchanged = same(old, new);
            let by = if unchanged { None } else { shift_of(old, new) };
            match (&mut open, by) {
                (Some(run), Some(by)) if run.by == by => run.count += 1,
                _ => {
                    close_run(&mut delta, open.take(), current);
                    open = by.map(|by| ShiftRun { start: position, count: 1, by });
                }
            }
            if by.is_none() && !unchanged {
                delta.changed.push(new);
            }
            position += 1;
        }
    }
    close_run(&mut delta, open, current);
    Some(delta)
}

/// Records `run` as one, or sends its entries whole when it is too short to pay for a record.
fn close_run<'a, T: Clone>(
    delta: &mut PositionalDelta<'a, T>,
    run: Option<ShiftRun>,
    current: &'a ChunkedList<T>,
) {
    let Some(run) = run else { return };
    if run.count >= MIN_RUN {
        delta.runs.push(run);
    } else {
        delta.changed.extend((run.start..run.start + run.count).filter_map(|at| current.get(at)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn by_row(old: &(usize, i32), new: &(usize, i32)) -> Option<Shift> {
        (old.0 == new.0).then(|| (0, new.1 - old.1)).filter(|by| *by != (0, 0))
    }

    fn delta<'a>(
        baseline: &ChunkedList<(usize, i32)>,
        current: &'a ChunkedList<(usize, i32)>,
    ) -> Option<PositionalDelta<'a, (usize, i32)>> {
        positional_delta(baseline, current, |entry| entry.0, (|old, new| old == new, by_row))
    }

    fn column(rows: impl Iterator<Item = i32>) -> ChunkedList<(usize, i32)> {
        rows.enumerate().collect()
    }

    #[test]
    fn a_long_uniform_run_is_one_record_and_the_rest_is_sent_whole() {
        let baseline = column(0..40);
        let mut rows = column((0..40).map(|row| row - 1)).to_vec();
        rows[10] = (10, 99);
        rows[11] = (11, 11);
        let current = ChunkedList::from(rows);
        let found = delta(&baseline, &current).expect("same keys");
        assert_eq!(found.runs, [ShiftRun { start: 12, count: 28, by: (0, -1) }]);
        // Entry 10 changed otherwise, entry 11 did not change, and the first ten are too few.
        let sent = found.changed.iter().map(|entry| entry.0).collect::<Vec<_>>();
        assert_eq!(sent, (0..11).collect::<Vec<_>>());
    }

    #[test]
    fn runs_break_at_a_different_offset_and_short_runs_are_sent_whole() {
        let baseline = column(0..40);
        let current = column((0..40).map(|row| if row < 20 { row + 1 } else { row + 2 }));
        let found = delta(&baseline, &current).expect("same keys");
        assert_eq!(
            found.runs,
            [
                ShiftRun { start: 0, count: 20, by: (0, 1) },
                ShiftRun { start: 20, count: 20, by: (0, 2) },
            ]
        );
        assert_eq!(found.changed, [] as [&(usize, i32); 0]);
        let short = column((0..40).map(|row| if row < 8 { row + 1 } else { row }));
        let found = delta(&baseline, &short).expect("same keys");
        assert_eq!(found.runs, [] as [ShiftRun; 0]);
        assert_eq!(found.changed.len(), 8);
    }

    #[test]
    fn a_different_length_or_key_order_is_not_positional() {
        let baseline = column(0..20);
        assert!(delta(&baseline, &column(0..19)).is_none());
        let mut rows = baseline.to_vec();
        rows.swap(3, 4);
        assert!(delta(&baseline, &ChunkedList::from(rows)).is_none());
    }

    #[test]
    fn chunks_the_lists_share_are_skipped_and_edits_elsewhere_are_found() {
        let baseline = column(0..1000);
        let mut current = baseline.clone();
        *current.get_mut(700).expect("entry") = (700, 5);
        let found = delta(&baseline, &current).expect("same keys");
        assert_eq!(found.changed, [&(700, 5)]);
        assert_eq!(found.runs, [] as [ShiftRun; 0]);
    }
}
