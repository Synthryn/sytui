//! Lookup of what can overlap an area without visiting the rest of the page.

use super::validation::union_rect;
use crate::{PaintRect, cell_lowering::Footprint};

/// Strips the page is divided into at most.
const MAX_STRIPS: i64 = 1024;
/// Least height of a strip: about a line of text.
const MIN_STRIP_HEIGHT: i64 = 16;
/// Strips an entry or an area may touch before it is kept, or looked up, apart from them.
const MAX_SPAN: usize = 32;

/// Numbered rectangles sorted into horizontal strips of the page.
///
/// A screen of text holds thousands of entries, and comparing each text with all of them grows
/// with the square of the page. A lookup answers with every entry that can overlap the area and
/// few others; an entry that touches several strips can come more than once.
#[derive(Clone, Debug)]
pub struct NearbyEntries {
    all: Vec<usize>,
    /// Entries without an outer bound, and those that touch many strips.
    anywhere: Vec<usize>,
    strips: Vec<Vec<usize>>,
    top: i64,
    height: i64,
}

impl NearbyEntries {
    /// An empty lookup whose strips cover `page`. Entries may reach past it.
    #[must_use]
    pub fn on_page(page: PaintRect) -> Self {
        let (top, bottom) = rows(page);
        let height = ((bottom - top) / MAX_STRIPS + 1).max(MIN_STRIP_HEIGHT);
        let count = usize::try_from((bottom - top) / height + 1).unwrap_or(1);
        Self { all: Vec::new(), anywhere: Vec::new(), strips: vec![Vec::new(); count], top, height }
    }

    /// A lookup of `entries` by the area their footprints cover.
    pub(super) fn of(entries: &[(usize, Footprint)]) -> Self {
        let bounds = entries.iter().map(|(_, footprint)| footprint.bounds());
        let mut nearby = Self::on_page(bounds.fold(None, union_rect).unwrap_or_default());
        for &(entry, footprint) in entries {
            if footprint != Footprint::Empty {
                nearby.add(entry, footprint.bounds());
            }
        }
        nearby
    }

    /// Add `entry`, which covers `bounds`, or an unknown part of the page.
    pub fn add(&mut self, entry: usize, bounds: Option<PaintRect>) {
        self.all.push(entry);
        match self.touched(bounds) {
            Some((first, last)) => {
                for strip in &mut self.strips[first..=last] {
                    strip.push(entry);
                }
            }
            None => self.anywhere.push(entry),
        }
    }

    /// Every entry that can overlap `area`, or an unknown part of the page, in no particular order.
    pub fn around(&self, area: Option<PaintRect>) -> impl Iterator<Item = usize> + '_ {
        let (apart, strips) = match self.touched(area) {
            Some((first, last)) => (&self.anywhere, &self.strips[first..=last]),
            None => (&self.all, &[][..]),
        };
        apart.iter().chain(strips.iter().flatten()).copied()
    }

    /// The strips of `bounds`, or `None` when they are unknown or too many.
    fn touched(&self, bounds: Option<PaintRect>) -> Option<(usize, usize)> {
        let (top, bottom) = rows(bounds?);
        let last = self.strips.len() - 1;
        // What lies beside the strips is clamped to the nearest one.
        let strip = |y: i64| usize::try_from((y - self.top) / self.height).unwrap_or(0).min(last);
        let (first, last) = (strip(top), strip(bottom));
        (last - first < MAX_SPAN).then_some((first, last))
    }
}

fn rows(bounds: PaintRect) -> (i64, i64) {
    (i64::from(bounds.y), i64::from(bounds.y) + i64::from(bounds.height))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_lookup_answers_with_every_entry_that_overlaps_the_area() {
        let mut state = 0x9e37_79b9_u32;
        let mut next = |bound: u32| {
            state ^= state << 13;
            state ^= state >> 17;
            state ^= state << 5;
            state % bound
        };
        for page in [40_u32, 3_000, 2_000_000] {
            let mut bounds = || {
                let y = i32::try_from(next(page)).expect("row") - 100;
                let tall = if next(8) == 0 { page } else { 30 };
                let x = i32::try_from(next(900)).expect("column");
                (next(12) != 0).then(|| PaintRect::new(x, y, 40, 1 + next(tall)))
            };
            let mut nearby = NearbyEntries::on_page(PaintRect::new(0, 0, 900, page));
            let entries: Vec<_> = (0..400).map(|_| bounds()).collect();
            for (entry, bounds) in entries.iter().enumerate() {
                nearby.add(entry, *bounds);
            }
            for _ in 0..200 {
                let area = bounds();
                let found: std::collections::BTreeSet<_> = nearby.around(area).collect();
                for (entry, other) in entries.iter().enumerate() {
                    let meet = Footprint::Uncertain(area).may_overlap(Footprint::Uncertain(*other));
                    assert!(!meet || found.contains(&entry), "{area:?} misses {other:?}");
                }
            }
        }
    }

    #[test]
    fn a_line_of_text_meets_its_own_lines_only() {
        let line = |row: i32| Some(PaintRect::new(0, row * 20, 30, 20));
        let mut nearby = NearbyEntries::on_page(PaintRect::new(0, 0, 1_500, 2_000));
        for token in 0..5_000 {
            nearby.add(token, line(i32::try_from(token / 50).expect("row")));
        }
        assert!(nearby.around(line(20)).count() <= 250);
    }
}
