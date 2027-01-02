//! Segmentation of text runs into atoms and source units with UTF-16 boundaries.

use crate::{UnicodeClusterKind, UnicodeProfile};

use super::{
    MAX_TEXT_BUFFER_BYTES,
    model::{FNV_OFFSET, GlyphId, SourceMapRange, TextRun, TextStyle, fnv1a},
    validation::TextRunError,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(super) struct TextAtom {
    pub(super) text: String,
    pub(super) source_start: usize,
    pub(super) source_end: usize,
    pub(super) source_utf16_start: usize,
    pub(super) source_utf16_end: usize,
    pub(super) source_tracked: bool,
    pub(super) source_owner: Option<u64>,
    pub(super) width: usize,
    pub(super) kind: UnicodeClusterKind,
    pub(super) style: TextStyle,
    pub(super) selectable: bool,
    pub(super) glyph: GlyphId,
}

impl TextAtom {
    /// Whether a blank that stands for nothing at `at` of the source is the rest of this one: a tab
    /// is laid out as several blanks, and only the first of them stands for it.
    fn takes_blank(&self, at: usize, range: &TextStyleRange, owner: Option<u64>) -> bool {
        self.source_utf16_start < self.source_utf16_end
            && self.source_utf16_end == at
            && self.style == range.style
            && self.source_owner == owner
            && !self.text.is_empty()
            && self.text.bytes().all(|byte| byte == b' ')
    }

    /// Widen a tab by one blank, which ends at `end` of the drawn text.
    fn add_blank(&mut self, end: usize, profile: UnicodeProfile, run_index: usize) {
        self.text.push(' ');
        self.width += 1;
        self.source_end = end;
        let input = GlyphIdentityInput {
            style: self.style,
            run_index,
            source_range: (self.source_start, self.source_end),
            source_utf16_range: (self.source_utf16_start, self.source_utf16_end),
            source_tracked: self.source_tracked,
            source_owner: self.source_owner,
            text: &self.text,
        };
        self.glyph = GlyphId::new(profile, &input);
    }
}

#[derive(Clone, Copy, Debug)]
pub(super) struct TextStyleRange {
    pub(super) start: usize,
    pub(super) end: usize,
    pub(super) style: TextStyle,
    pub(super) run_index: usize,
    pub(super) source_tracked: bool,
    pub(super) selectable: bool,
}

#[derive(Clone, Copy, Debug)]
pub(super) struct SourceUnit {
    normalized_end: usize,
    source_start: usize,
    source_end: usize,
    source_utf16_start: usize,
    source_utf16_end: usize,
    replacement: bool,
    source_owner: Option<u64>,
}

struct SourceUnitContext<'a> {
    decoded: &'a crate::unicode::DecodedText,
    display: &'a [u8],
    source: &'a [u8],
    source_text: &'a str,
    source_utf16_boundaries: &'a [usize],
    normalized_offset: usize,
    source_offset: usize,
    source_utf16_offset: usize,
    source_owner: Option<u64>,
}

pub(super) fn source_units_for_run(
    run: &TextRun,
    decoded: &crate::unicode::DecodedText,
    normalized_offset: usize,
    source_offset: usize,
    source_utf16_offset: usize,
) -> Result<Vec<SourceUnit>, TextRunError> {
    let Some(ranges) = run.source_map() else {
        return source_units_for_decoded_run(
            decoded,
            normalized_offset,
            source_offset,
            source_utf16_offset,
            run,
        );
    };
    let source = run.source_bytes();
    let source_text = std::str::from_utf8(source).map_err(|_| TextRunError::InvalidSourceMap)?;
    let source_utf16_boundaries = source_utf16_boundaries(source_text);
    let display = decoded.text.as_bytes();
    let context = SourceUnitContext {
        decoded,
        display,
        source,
        source_text,
        source_utf16_boundaries: &source_utf16_boundaries,
        normalized_offset,
        source_offset,
        source_utf16_offset,
        source_owner: run.source_owner(),
    };
    source_units_for_mapped_run(&context, ranges)
}

fn source_units_for_decoded_run(
    decoded: &crate::unicode::DecodedText,
    normalized_offset: usize,
    source_offset: usize,
    source_utf16_offset: usize,
    run: &TextRun,
) -> Result<Vec<SourceUnit>, TextRunError> {
    let source_owner = run.source_owner();
    let (skipped, blanks) = run.source_blanks();
    let mut breaks = blanks.iter().peekable();
    let mut source_utf16_cursor = skipped;
    let mut units = Vec::with_capacity(decoded.units.len());
    for unit in &decoded.units {
        let character = decoded
            .text
            .get(unit.normalized_start..unit.normalized_end)
            .ok_or(TextRunError::InvalidSourceMap)?;
        let character_utf16_length = match breaks.next_if(|&&(at, _)| at == unit.normalized_start) {
            Some(&(_, units)) => units,
            None => character.encode_utf16().count(),
        };
        let source_utf16_start = source_utf16_cursor;
        source_utf16_cursor = source_utf16_cursor.checked_add(character_utf16_length).ok_or(
            TextRunError::InputTooLarge { actual: usize::MAX, maximum: MAX_TEXT_BUFFER_BYTES },
        )?;
        units.push(SourceUnit {
            normalized_end: normalized_offset.saturating_add(unit.normalized_end),
            source_start: source_offset.saturating_add(unit.source_start),
            source_end: source_offset.saturating_add(unit.source_end),
            source_utf16_start: source_utf16_offset.saturating_add(source_utf16_start),
            source_utf16_end: source_utf16_offset.saturating_add(source_utf16_cursor),
            replacement: unit.replacement,
            source_owner,
        });
    }
    Ok(units)
}

fn source_units_for_mapped_run(
    context: &SourceUnitContext<'_>,
    ranges: &[SourceMapRange],
) -> Result<Vec<SourceUnit>, TextRunError> {
    let mut units = Vec::with_capacity(context.decoded.units.len());
    let mut decoded_unit_cursor = 0_usize;
    let mut display_cursor = 0_usize;
    let mut source_cursor = 0_usize;
    for range in ranges {
        if range.display_start < display_cursor
            || range.display_end <= range.display_start
            || range.display_end > context.display.len()
            || range.source_start < source_cursor
            || range.source_end <= range.source_start
            || range.source_end > context.source.len()
            || !context.decoded.text.is_char_boundary(range.display_start)
            || !context.decoded.text.is_char_boundary(range.display_end)
            || !context.source_text.is_char_boundary(range.source_start)
            || !context.source_text.is_char_boundary(range.source_end)
        {
            return Err(TextRunError::InvalidSourceMap);
        }
        append_identity_units(
            &mut units,
            context,
            &mut decoded_unit_cursor,
            display_cursor,
            range.display_start,
            source_cursor,
            range.source_start,
        )?;
        let mapped_start = decoded_unit_cursor;
        let source_utf16_start = *context
            .source_utf16_boundaries
            .get(range.source_start)
            .ok_or(TextRunError::InvalidSourceMap)?;
        let source_utf16_end = *context
            .source_utf16_boundaries
            .get(range.source_end)
            .ok_or(TextRunError::InvalidSourceMap)?;
        while let Some(unit) = context.decoded.units.get(decoded_unit_cursor) {
            if unit.normalized_start < range.display_start {
                return Err(TextRunError::InvalidSourceMap);
            }
            if unit.normalized_start >= range.display_end {
                break;
            }
            if unit.normalized_end > range.display_end {
                return Err(TextRunError::InvalidSourceMap);
            }
            if unit.normalized_start != range.display_start && decoded_unit_cursor == mapped_start {
                return Err(TextRunError::InvalidSourceMap);
            }
            units.push(SourceUnit {
                normalized_end: context.normalized_offset.saturating_add(unit.normalized_end),
                source_start: context.source_offset.saturating_add(range.source_start),
                source_end: context.source_offset.saturating_add(range.source_end),
                source_utf16_start: context.source_utf16_offset.saturating_add(source_utf16_start),
                source_utf16_end: context.source_utf16_offset.saturating_add(source_utf16_end),
                replacement: unit.replacement,
                source_owner: context.source_owner,
            });
            decoded_unit_cursor += 1;
        }
        if decoded_unit_cursor == mapped_start {
            return Err(TextRunError::InvalidSourceMap);
        }
        display_cursor = range.display_end;
        source_cursor = range.source_end;
    }
    append_identity_units(
        &mut units,
        context,
        &mut decoded_unit_cursor,
        display_cursor,
        context.display.len(),
        source_cursor,
        context.source.len(),
    )?;
    Ok(units)
}

fn append_identity_units(
    units: &mut Vec<SourceUnit>,
    context: &SourceUnitContext<'_>,
    decoded_unit_cursor: &mut usize,
    display_start: usize,
    display_end: usize,
    source_start: usize,
    source_end: usize,
) -> Result<(), TextRunError> {
    if display_end < display_start
        || source_end < source_start
        || source_end > context.source.len()
        || display_end - display_start != source_end.saturating_sub(source_start)
        || context.display.get(display_start..display_end)
            != context.source.get(source_start..source_end)
    {
        return Err(TextRunError::InvalidSourceMap);
    }
    while let Some(unit) = context.decoded.units.get(*decoded_unit_cursor) {
        if unit.normalized_start < display_start {
            return Err(TextRunError::InvalidSourceMap);
        }
        if unit.normalized_start >= display_end {
            break;
        }
        if unit.normalized_end > display_end {
            return Err(TextRunError::InvalidSourceMap);
        }
        let relative_start = unit.normalized_start - display_start;
        let relative_end = unit.normalized_end - display_start;
        let source_unit_start =
            source_start.checked_add(relative_start).ok_or(TextRunError::InvalidSourceMap)?;
        let source_unit_end =
            source_start.checked_add(relative_end).ok_or(TextRunError::InvalidSourceMap)?;
        let source_utf16_start = *context
            .source_utf16_boundaries
            .get(source_unit_start)
            .ok_or(TextRunError::InvalidSourceMap)?;
        let source_utf16_end = *context
            .source_utf16_boundaries
            .get(source_unit_end)
            .ok_or(TextRunError::InvalidSourceMap)?;
        units.push(SourceUnit {
            normalized_end: context.normalized_offset.saturating_add(unit.normalized_end),
            source_start: context.source_offset.saturating_add(source_unit_start),
            source_end: context.source_offset.saturating_add(source_unit_end),
            source_utf16_start: context.source_utf16_offset.saturating_add(source_utf16_start),
            source_utf16_end: context.source_utf16_offset.saturating_add(source_utf16_end),
            replacement: unit.replacement,
            source_owner: context.source_owner,
        });
        *decoded_unit_cursor += 1;
    }
    Ok(())
}

fn source_utf16_boundaries(source: &str) -> Vec<usize> {
    let mut boundaries = vec![0; source.len().saturating_add(1)];
    let mut utf16_offset = 0usize;
    for (start, character) in source.char_indices() {
        boundaries[start] = utf16_offset;
        utf16_offset = utf16_offset.saturating_add(character.len_utf16());
        boundaries[start.saturating_add(character.len_utf8())] = utf16_offset;
    }
    boundaries
}

/// The owner all of `units` have in common.
fn owner_of(units: &[SourceUnit]) -> Option<u64> {
    let owner = units.first()?.source_owner;
    owner.filter(|_| units.iter().all(|unit| unit.source_owner == owner))
}

pub(super) fn materialize_atoms(
    segmented: &crate::UnicodeText,
    source_units: &[SourceUnit],
    style_ranges: &[TextStyleRange],
    profile: UnicodeProfile,
) -> Vec<TextAtom> {
    let mut atoms = Vec::<TextAtom>::with_capacity(segmented.clusters().len());
    let mut style_index = 0usize;
    let mut source_unit_index = 0usize;
    // Where unseen characters that open the text begin, for the cluster after them.
    let mut unseen_start = None;
    for cluster in segmented.clusters() {
        while source_units
            .get(source_unit_index)
            .is_some_and(|unit| unit.normalized_end <= cluster.source_start)
        {
            source_unit_index = source_unit_index.saturating_add(1);
        }
        let cluster_unit_start = source_unit_index;
        while source_units
            .get(source_unit_index)
            .is_some_and(|unit| unit.normalized_end <= cluster.source_end)
        {
            source_unit_index = source_unit_index.saturating_add(1);
        }
        let Some(first_unit) = source_units.get(cluster_unit_start) else {
            debug_assert!(false, "every segmented cluster must map to source units");
            continue;
        };
        let Some(last_unit) = source_units.get(source_unit_index.saturating_sub(1)) else {
            debug_assert!(false, "every segmented cluster must map to source units");
            continue;
        };
        let source_start = first_unit.source_start;
        let source_end = last_unit.source_end;
        let source_utf16_start = first_unit.source_utf16_start;
        let source_utf16_end = last_unit.source_utf16_end;
        let units = &source_units[cluster_unit_start..source_unit_index];
        let source_owner = owner_of(units);
        let replacement = units.iter().any(|unit| unit.replacement);
        while style_ranges.get(style_index).is_some_and(|range| source_start >= range.end) {
            style_index = style_index.saturating_add(1);
        }
        let Some(style_range) = style_ranges.get(style_index) else {
            debug_assert!(false, "every segmented cluster must belong to a style run");
            continue;
        };
        if source_start < style_range.start || source_start >= style_range.end {
            debug_assert!(false, "segmented cluster must start inside a style run");
            continue;
        }
        if cluster.width == 0 && cluster.kind != UnicodeClusterKind::HardBreak {
            // A character that takes no cell belongs to the one before it, so offsets and copied
            // text keep it.
            match atoms.last_mut() {
                Some(last) if last.kind != UnicodeClusterKind::HardBreak => {
                    last.source_end = source_end;
                    last.source_utf16_end = source_utf16_end;
                }
                _ => {
                    unseen_start.get_or_insert((source_start, source_utf16_start));
                }
            }
            continue;
        }
        let (source_start, source_utf16_start) =
            unseen_start.take().unwrap_or((source_start, source_utf16_start));
        let is_made = source_utf16_start == source_utf16_end;
        if is_made
            && cluster.text == " "
            && let Some(tab) = atoms.last_mut()
            && tab.takes_blank(source_utf16_start, style_range, source_owner)
        {
            tab.add_blank(source_end, profile, style_range.run_index);
            continue;
        }
        // Such a blank, the ellipsis after a text that ends where its line is cut, and the second
        // letter of one that takes two in upper case come from no source.
        let source_tracked = style_range.source_tracked && !is_made;
        atoms.push(TextAtom {
            text: if cluster.kind == UnicodeClusterKind::HardBreak {
                String::new()
            } else {
                cluster.text.clone()
            },
            source_start,
            source_end,
            source_utf16_start,
            source_utf16_end,
            source_tracked,
            source_owner,
            width: if cluster.kind == UnicodeClusterKind::HardBreak { 0 } else { cluster.width },
            kind: if replacement { UnicodeClusterKind::Replacement } else { cluster.kind },
            style: style_range.style,
            selectable: style_range.selectable,
            glyph: GlyphId::new(
                profile,
                &GlyphIdentityInput {
                    style: style_range.style,
                    run_index: style_range.run_index,
                    source_range: (source_start, source_end),
                    source_utf16_range: (source_utf16_start, source_utf16_end),
                    source_tracked,
                    source_owner,
                    text: &cluster.text,
                },
            ),
        });
    }
    atoms
}

struct GlyphIdentityInput<'a> {
    style: TextStyle,
    run_index: usize,
    source_range: (usize, usize),
    source_utf16_range: (usize, usize),
    source_tracked: bool,
    source_owner: Option<u64>,
    text: &'a str,
}

impl GlyphId {
    fn new(profile: UnicodeProfile, input: &GlyphIdentityInput<'_>) -> Self {
        let mut hash = fnv1a(FNV_OFFSET, profile.id.as_bytes());
        for value in [
            input.style.id(),
            u64::from(input.style.link()),
            input.run_index as u64,
            input.source_range.0 as u64,
            input.source_range.1 as u64,
            input.source_utf16_range.0 as u64,
            input.source_utf16_range.1 as u64,
            u64::from(input.source_tracked),
        ] {
            hash = fnv1a(hash, &value.to_le_bytes());
        }
        hash = match input.source_owner {
            Some(owner) => fnv1a(fnv1a(hash, &[1]), &owner.to_le_bytes()),
            None => fnv1a(hash, &[0]),
        };
        hash = fnv1a(hash, input.text.as_bytes());
        Self::from_hash(hash)
    }
}
