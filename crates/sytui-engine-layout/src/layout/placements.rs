//! The placements of a layout, and what is asked of them more than once.

use std::sync::{Arc, OnceLock};

use super::helpers::{
    IdMap, fingerprint_bool, fingerprint_hashed, fingerprint_i32, fingerprint_option_u64,
    fingerprint_rect, fingerprint_u64,
};
use super::inline::InlineFragment;
use super::model::LayoutPlacement;
use super::scroll_style::LayoutScrollStyle;
use super::units::LayoutUnits;

/// The parts of each inline box or text leaf, one per line it is on, by node.
pub(crate) type Fragments = Arc<IdMap<u64, Arc<[InlineFragment]>>>;

/// Placements in preorder/source order.
///
/// A clone shares the array and the facts computed for it, so handing a result to the cache, to
/// geometry binding and to paint costs a reference count each, and the facts of an unchanged
/// array are computed once however many consumers ask. Editing copies a shared array first and
/// forgets them.
#[derive(Clone, Debug, Default)]
pub struct LayoutPlacements {
    items: Arc<Vec<LayoutPlacement>>,
    /// The parts of inline boxes and of the text leaves that flow with them.
    fragments: Fragments,
    /// The placements as they were solved, in units finer than a cell.
    exact: Option<Arc<(LayoutUnits, LayoutPlacements)>>,
    facts: Arc<Facts>,
}

/// What one array of placements is asked more than once.
#[derive(Debug, Default)]
struct Facts {
    digest: OnceLock<u64>,
    in_view: OnceLock<Box<[usize]>>,
    places: OnceLock<IdMap<u64, usize>>,
    half_rows: OnceLock<bool>,
}

impl LayoutPlacements {
    /// The positions, ascending, of the placements of which something lies inside their clip:
    /// the only ones a frame paints.
    #[must_use]
    pub fn in_view(&self) -> &[usize] {
        self.facts.in_view.get_or_init(|| {
            let shown = |(index, placement): (usize, &LayoutPlacement)| {
                placement.clipped_rect.is_some().then_some(index)
            };
            self.items.iter().enumerate().filter_map(shown).collect()
        })
    }

    /// The placements [`in_view`](Self::in_view), each with its position.
    pub fn shown(&self) -> impl Iterator<Item = (usize, LayoutPlacement)> + '_ {
        self.in_view().iter().filter_map(|index| Some((*index, self.at(*index)?)))
    }

    /// Whether any box stands, or holds its content, half a row off its cells.
    #[must_use]
    pub fn have_half_rows(&self) -> bool {
        *self.facts.half_rows.get_or_init(|| {
            self.items.iter().any(|item| item.row_shift != 0 || item.paint_lift != 0)
        })
    }

    /// How many placements there are.
    #[must_use]
    pub fn len(&self) -> usize {
        self.items.len()
    }

    /// Whether nothing was laid out.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    /// The placement at `index` in cells from the top left corner of the viewport.
    #[must_use]
    pub fn at(&self, index: usize) -> Option<LayoutPlacement> {
        self.items.get(index).copied()
    }

    /// The same in the units of the solve; `None` where those are cells.
    #[must_use]
    pub fn exact_at(&self, index: usize) -> Option<LayoutPlacement> {
        self.exact.as_deref()?.1.at(index)
    }

    /// The units of the solve.
    #[must_use]
    pub fn units(&self) -> LayoutUnits {
        self.exact.as_deref().map_or(LayoutUnits::CELL, |(units, _)| *units)
    }

    /// Where the placement of the node `id` stands, which is not that of its copy in an overlay.
    #[must_use]
    pub fn index_of(&self, id: u64) -> Option<usize> {
        let places = self.facts.places.get_or_init(|| {
            let nodes = self.items.iter().enumerate().filter(|(_, item)| !item.is_overlay);
            nodes.map(|(index, item)| (item.id, index)).collect()
        });
        places.get(&id).copied()
    }

    /// The parts, in cells, of the box at `index` on the lines of its block: see
    /// [`Self::fragments`].
    #[must_use]
    pub fn parts_at(&self, index: usize) -> Option<Arc<[InlineFragment]>> {
        let item = self.items.get(index)?;
        let source = item.owner_id.filter(|_| item.is_overlay).unwrap_or(item.id);
        self.fragments(source).map(Arc::clone)
    }

    /// The same in the units of the solve; `None` where those are cells.
    #[must_use]
    pub fn exact_parts_at(&self, index: usize) -> Option<Arc<[InlineFragment]>> {
        self.exact.as_deref()?.1.parts_at(index)
    }

    /// Whether both hold the same boxes, which at most stand elsewhere because what is around
    /// them was scrolled.
    #[must_use]
    pub fn same_items(&self, other: &Self) -> bool {
        self.shares_array_with(other)
    }

    /// A deterministic digest of every placement's geometry, computed once per array.
    pub(super) fn digest(&self) -> u64 {
        *self.facts.digest.get_or_init(|| {
            let mut hash = 14_695_981_039_346_656_037_u64;
            for placement in self.items.iter() {
                fingerprint_u64(&mut hash, placement_digest(placement));
            }
            // The map has no order of its own.
            let parts = self.fragments.iter().map(fragments_digest).fold(0, u64::wrapping_add);
            fingerprint_u64(&mut hash, parts);
            if let Some((units, exact)) = self.exact.as_deref() {
                fingerprint_hashed(&mut hash, units);
                fingerprint_u64(&mut hash, exact.digest());
            }
            hash
        })
    }

    pub(super) fn with_fragments(self, fragments: Fragments) -> Self {
        Self { fragments, facts: Arc::default(), ..self }
    }

    pub(super) fn with_exact(self, units: LayoutUnits, solved: Self) -> Self {
        Self { exact: Some(Arc::new((units, solved))), facts: Arc::default(), ..self }
    }

    /// The same placements in the units they were solved in, one for each of these, when those
    /// are finer than cells. Their parts of lines are in units too.
    #[must_use]
    pub fn exact(&self) -> Option<(LayoutUnits, &Self)> {
        self.exact.as_deref().map(|(units, solved)| (*units, solved))
    }

    pub(super) const fn all_fragments(&self) -> &Fragments {
        &self.fragments
    }

    /// The parts of a node that flows in the lines of its block, one per line, or none for a box
    /// or a text of its own. A node that no line shows, such as one past the last line of
    /// `line-clamp`, has an empty list.
    #[must_use]
    pub fn fragments(&self, id: u64) -> Option<&Arc<[InlineFragment]>> {
        self.fragments.get(&id)
    }

    /// The array when nothing else shares it, so its allocation can serve the next solve.
    pub(super) fn into_unique(self) -> Option<Vec<LayoutPlacement>> {
        Arc::try_unwrap(self.items).ok()
    }

    /// Whether both hold the very same array.
    #[must_use]
    pub fn shares_array_with(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.items, &other.items)
            && Arc::ptr_eq(&self.fragments, &other.fragments)
            && match (&self.exact, &other.exact) {
                (Some(exact), Some(other)) => Arc::ptr_eq(exact, other),
                (None, None) => true,
                _ => false,
            }
    }
}

impl From<Vec<LayoutPlacement>> for LayoutPlacements {
    fn from(items: Vec<LayoutPlacement>) -> Self {
        Self { items: Arc::new(items), ..Self::default() }
    }
}

impl FromIterator<LayoutPlacement> for LayoutPlacements {
    fn from_iter<T: IntoIterator<Item = LayoutPlacement>>(iter: T) -> Self {
        iter.into_iter().collect::<Vec<_>>().into()
    }
}

impl Extend<LayoutPlacement> for LayoutPlacements {
    fn extend<T: IntoIterator<Item = LayoutPlacement>>(&mut self, iter: T) {
        self.facts = Arc::default();
        Arc::make_mut(&mut self.items).extend(iter);
    }
}

impl std::ops::Deref for LayoutPlacements {
    type Target = [LayoutPlacement];

    fn deref(&self) -> &[LayoutPlacement] {
        &self.items
    }
}

impl std::ops::DerefMut for LayoutPlacements {
    fn deref_mut(&mut self) -> &mut [LayoutPlacement] {
        self.facts = Arc::default();
        Arc::make_mut(&mut self.items).as_mut_slice()
    }
}

impl<'placements> IntoIterator for &'placements LayoutPlacements {
    type Item = &'placements LayoutPlacement;
    type IntoIter = std::slice::Iter<'placements, LayoutPlacement>;

    fn into_iter(self) -> Self::IntoIter {
        self.items.iter()
    }
}

impl PartialEq for LayoutPlacements {
    fn eq(&self, other: &Self) -> bool {
        self.shares_array_with(other)
            || (self.items == other.items
                && self.fragments == other.fragments
                && self.exact == other.exact)
    }
}

impl Eq for LayoutPlacements {}

fn fragments_digest((id, parts): (&u64, &Arc<[InlineFragment]>)) -> u64 {
    let mut hash = *id;
    fingerprint_hashed(&mut hash, parts);
    hash
}

/// One placement's digest. Four independent chains keep its multiplies, and those of the
/// placements after it, in flight together instead of serializing every word.
fn placement_digest(placement: &LayoutPlacement) -> u64 {
    let mut lanes = [14_695_981_039_346_656_037_u64; 4];
    fingerprint_u64(&mut lanes[0], placement.id);
    fingerprint_u64(&mut lanes[0], placement.generation);
    fingerprint_option_u64(&mut lanes[0], placement.owner_id);
    fingerprint_rect(&mut lanes[1], placement.rect);
    fingerprint_rect(&mut lanes[1], placement.content_rect);
    match placement.clipped_rect {
        Some(rect) => {
            fingerprint_u64(&mut lanes[2], 1);
            fingerprint_rect(&mut lanes[2], rect);
        }
        None => fingerprint_u64(&mut lanes[2], 0),
    }
    fingerprint_u64(&mut lanes[3], u64::from(placement.scroll_extent.width));
    fingerprint_u64(&mut lanes[3], u64::from(placement.scroll_extent.height));
    fingerprint_u64(&mut lanes[3], u64::from(placement.scroll_offset.columns));
    fingerprint_u64(&mut lanes[3], u64::from(placement.scroll_offset.rows));
    fingerprint_bool(&mut lanes[0], placement.scroll_axes.columns);
    fingerprint_bool(&mut lanes[0], placement.scroll_axes.rows);
    fingerprint_bool(&mut lanes[0], placement.user_scroll_axes.columns);
    fingerprint_bool(&mut lanes[0], placement.user_scroll_axes.rows);
    if placement.scroll_style != LayoutScrollStyle::default() {
        fingerprint_hashed(&mut lanes[0], &placement.scroll_style);
    }
    fingerprint_bool(&mut lanes[0], placement.visible);
    fingerprint_bool(&mut lanes[0], placement.is_overlay);
    fingerprint_bool(&mut lanes[0], placement.cell_fallback);
    fingerprint_i32(&mut lanes[2], placement.paint_lift);
    fingerprint_i32(&mut lanes[2], placement.column_shift);
    fingerprint_i32(&mut lanes[2], placement.row_shift);
    fingerprint_i32(&mut lanes[2], placement.z_index);
    fingerprint_u64(&mut lanes[1], u64::try_from(placement.source_order).unwrap_or(u64::MAX));
    let mut digest = lanes[0];
    for (lane, turn) in lanes.iter().skip(1).zip([13, 26, 39]) {
        fingerprint_u64(&mut digest, lane.rotate_left(turn));
    }
    digest
}
