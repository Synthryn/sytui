//! Caret queries: matching a hit receipt to an input target and the displayed value.

use super::input::native_hit_test_receipt;
use super::types::{AppliedCommit, NativeHitTestWitness, parse_binding_id};
use super::{
    BindingError, BindingResult, NativeHitTestReceipt, NativeInputTarget, NativeSession,
    TargetBinding,
};
use crate::session::types::lock_state;
use crate::{NativeInputCaretCandidate, NativeInputCaretQuery};

fn input_caret_receipt_witness(
    receipt: &NativeHitTestReceipt,
    applied: &AppliedCommit,
) -> BindingResult<NativeHitTestWitness> {
    let transaction =
        parse_binding_id(&receipt.transaction, "native input caret transaction", false)?;
    let session_generation = parse_binding_id(
        &receipt.session_generation,
        "native input caret session generation",
        true,
    )?;
    let scene_revision =
        parse_binding_id(&receipt.scene_revision, "native input caret scene revision", true)?;
    let root_epoch = parse_binding_id(&receipt.root_epoch, "native input caret root epoch", true)?;
    if transaction != applied.transaction
        || session_generation != applied.context.session_generation
        || scene_revision != applied.context.scene_revision
        || root_epoch != applied.context.root_epoch
    {
        return Err(BindingError::invalid_state(
            "native input caret hit receipt is stale for the current applied commit",
        ));
    }
    let sequence = parse_binding_id(&receipt.sequence, "native input caret sequence", true)?;
    let admission_id = match (sequence, receipt.admission_id.as_deref()) {
        (0, None) => None,
        (0, Some(_)) => {
            return Err(BindingError::invalid_input(
                "native diagnostic hit receipts cannot carry an admission identifier",
            ));
        }
        (_, Some(admission_id)) => {
            Some(parse_binding_id(admission_id, "native input caret admission identifier", false)?)
        }
        (_, None) => {
            return Err(BindingError::invalid_input(
                "native event hit receipts require an admission identifier",
            ));
        }
    };
    let pointer_id =
        parse_binding_id(&receipt.pointer_id, "native input caret pointer identifier", true)?;
    Ok(NativeHitTestWitness {
        sequence,
        admission_id,
        transaction,
        session_generation,
        scene_revision,
        root_epoch,
        pointer_id,
    })
}

fn parse_input_caret_target(target: &NativeInputTarget) -> BindingResult<(u64, u64, u64)> {
    Ok((
        parse_binding_id(&target.session, "native input caret target session", false)?,
        parse_binding_id(&target.node, "native input caret target node", true)?,
        parse_binding_id(&target.generation, "native input caret target generation", false)?,
    ))
}

fn input_targets_match(left: &NativeInputTarget, right: &NativeInputTarget) -> bool {
    left.session == right.session && left.node == right.node && left.generation == right.generation
}

fn hit_test_receipts_match(left: &NativeHitTestReceipt, right: &NativeHitTestReceipt) -> bool {
    left.sequence == right.sequence
        && left.admission_id == right.admission_id
        && left.transaction == right.transaction
        && left.session_generation == right.session_generation
        && left.scene_revision == right.scene_revision
        && left.root_epoch == right.root_epoch
        && left.pointer_id == right.pointer_id
        && input_targets_match(&left.target, &right.target)
        && input_targets_match(&left.owner, &right.owner)
        && left.column == right.column
        && left.row == right.row
        && left.visible_rect.column == right.visible_rect.column
        && left.visible_rect.row == right.visible_rect.row
        && left.visible_rect.width == right.visible_rect.width
        && left.visible_rect.height == right.visible_rect.height
        && left.layer == right.layer
        && left.paint_order == right.paint_order
        && left.captured == right.captured
}

fn input_caret_candidate(
    applied: &AppliedCommit,
    target: NativeInputTarget,
    source_offset_utf16: u32,
    affinity: &str,
) -> NativeInputCaretCandidate {
    NativeInputCaretCandidate {
        transaction: applied.transaction.to_string(),
        session_generation: applied.context.session_generation.to_string(),
        scene_revision: applied.context.scene_revision.to_string(),
        root_epoch: applied.context.root_epoch.to_string(),
        target,
        source_offset_utf16,
        affinity: String::from(affinity),
    }
}

fn input_caret_displayed_value_matches(
    applied: &AppliedCommit,
    native_node: &str,
    expected_displayed_value: &str,
) -> bool {
    let Some(semantic) = applied.observables.semantic_node(native_node) else {
        return false;
    };
    // A masked field publishes no value; its caller may only name the bullets it shows.
    let bullets = expected_displayed_value.chars().all(|c| c == '\u{2022}');
    if semantic.role != "textbox"
        || (semantic.redacted && !bullets)
        || (!semantic.redacted && semantic.value.as_deref() != Some(expected_displayed_value))
    {
        return false;
    }
    applied.observables.scene_node(native_node).is_some_and(|node| {
        let is_text = node.kind == "text";
        // The public standalone Input can be the scene's text-bearing root.
        let is_standalone_input_root = node.kind == "view"
            && applied.observables.scene_root_id() == Some(native_node)
            && node.children.is_empty();
        (is_text || is_standalone_input_root)
            && node.text.as_deref() == Some(expected_displayed_value)
    })
}

fn native_geometry_rect_contains_cell(
    rect: &crate::NativeGeometryRect,
    column: u32,
    row: u32,
) -> bool {
    let column = i64::from(column);
    let row = i64::from(row);
    let left = i64::from(rect.column);
    let top = i64::from(rect.row);
    column >= left
        && column < left + i64::from(rect.width)
        && row >= top
        && row < top + i64::from(rect.height)
}

fn input_caret_point_is_visible_content(
    applied: &AppliedCommit,
    binding: &TargetBinding,
    column: u32,
    row: u32,
) -> bool {
    let Some(placement) = applied.applied.geometry.placements.iter().find(|placement| {
        placement.native_node.get() == binding.native_node
            && placement.node.get() == binding.public_node
            && placement.generation.get() == binding.generation
    }) else {
        return false;
    };
    if !placement.visible {
        return false;
    }
    let Some(clipped_rect) = placement.clipped_rect.as_ref() else { return false };
    // These same-commit rectangles already include ancestor scroll translation.
    native_geometry_rect_contains_cell(&placement.content_rect, column, row)
        && native_geometry_rect_contains_cell(clipped_rect, column, row)
}

fn validate_input_caret_receipt(
    applied: &AppliedCommit,
    query: &NativeInputCaretQuery,
) -> BindingResult<(u64, u64)> {
    let witness = input_caret_receipt_witness(&query.hit_test, applied)?;
    let (_, public_node, generation) = parse_input_caret_target(&query.expected_target)?;
    if !input_targets_match(&query.expected_target, &query.hit_test.target) {
        return Err(BindingError::invalid_input(
            "native input caret target does not match the hit receipt",
        ));
    }
    let result = applied
        .hit_test
        .resolve_pointer_hit(
            witness.pointer_id,
            i64::from(query.hit_test.column),
            i64::from(query.hit_test.row),
            (0, 0),
        )
        .map_err(|error| {
            BindingError::invalid_input(format!("native input caret hit receipt failed: {error}"))
        })?
        .ok_or_else(|| {
            BindingError::invalid_input("native input caret hit receipt has no matching hit")
        })?;
    let resolved = native_hit_test_receipt(&result, &applied.context.target_bindings, witness)?;
    if !hit_test_receipts_match(&query.hit_test, &resolved) {
        return Err(BindingError::invalid_input(
            "native input caret hit receipt does not match the applied hit",
        ));
    }
    Ok((public_node, generation))
}

/// Whether the `cell` of `text`, which covers `width` of them, is on the side it is read from.
fn is_first_half(text: &str, cell: u32, width: u32) -> bool {
    if sytui_engine::reads_right_to_left(text) {
        cell >= width / 2
    } else {
        cell < width.div_ceil(2)
    }
}

/// A letter of a row: its first cell, its text and its range in the source.
type Letter<'a> = (u32, &'a str, (u32, u32));

/// The end of the text of `native_node` a blank cell of its row is beside.
fn blank_caret(
    applied: &AppliedCommit,
    native_node: &str,
    hit: &NativeHitTestReceipt,
) -> BindingResult<Option<(u32, &'static str)>> {
    let row = (0..u32::from(applied.context.columns))
        .map(|column| applied.applied.native_frame.caret_span_at(column, hit.row))
        .collect::<BindingResult<Vec<_>>>()?;
    let mut letters: Vec<Letter<'_>> = row
        .iter()
        .flatten()
        .filter(|span| span.source_node.as_deref() == Some(native_node))
        .filter_map(|span| Some((span.column, &*span.text, (span.source_start?, span.source_end?))))
        .collect();
    // A letter on two cells is one.
    letters.dedup_by_key(|(column, ..)| *column);
    Ok(near_end(&letters, hit.column))
}

/// The end of a row of `letters`, given from left to right, that the blank at `blank` is beside.
fn near_end(letters: &[Letter<'_>], blank: u32) -> Option<(u32, &'static str)> {
    let near = (0..letters.len()).min_by_key(|index| letters[*index].0.abs_diff(blank))?;
    let (column, text, (start, end)) = letters[near];
    let after = column < blank;
    let inner = if after { near.checked_sub(1) } else { near.checked_add(1) };
    // Whether the text is read towards the blank: its next letter says, or the letter itself.
    let onwards = inner.and_then(|index| letters.get(index)).map_or_else(
        || after != sytui_engine::reads_right_to_left(text),
        |(.., (inner_start, _))| *inner_start < start,
    );
    Some(if onwards { (end, "trailing") } else { (start, "leading") })
}

impl NativeSession {
    /// Resolve a structural source-map caret candidate from a same-frame hit receipt.
    ///
    /// The candidate is not proof of admitted input and does not authorize mutation.
    ///
    /// # Errors
    ///
    /// Returns `InvalidState` for a stale receipt or disposed session and `InvalidInput` for an
    /// altered or malformed receipt.
    pub fn input_caret_at_handle(
        &self,
        query: &NativeInputCaretQuery,
    ) -> BindingResult<Option<NativeInputCaretCandidate>> {
        let state = lock_state(&self.state)?;
        if state.disposed {
            return Err(BindingError::invalid_state("native session is already disposed"));
        }
        let Some(applied) = state.last_applied_commit.as_ref() else {
            return Err(BindingError::invalid_state(
                "native input caret query requires a current applied commit",
            ));
        };
        let (public_node, generation) = validate_input_caret_receipt(applied, query)?;
        if !applied.applied.native_frame.contains_cell(query.hit_test.column, query.hit_test.row) {
            return Ok(None);
        }
        let Some(binding) =
            applied.context.target_bindings.iter().find(|binding| {
                binding.public_node == public_node && binding.generation == generation
            })
        else {
            return Ok(None);
        };
        if !input_caret_point_is_visible_content(
            applied,
            binding,
            query.hit_test.column,
            query.hit_test.row,
        ) {
            return Ok(None);
        }
        let native_node = binding.native_node.to_string();
        if !input_caret_displayed_value_matches(
            applied,
            &native_node,
            &query.expected_displayed_value,
        ) {
            return Ok(None);
        }

        let span = applied
            .applied
            .native_frame
            .caret_span_at(query.hit_test.column, query.hit_test.row)?;
        if query.expected_displayed_value.is_empty() {
            if span.is_some() {
                return Ok(None);
            }
            return Ok(Some(input_caret_candidate(
                applied,
                query.expected_target.clone(),
                0,
                "leading",
            )));
        }
        let Some(span) = span else {
            let beside = blank_caret(applied, &native_node, &query.hit_test)?;
            return Ok(beside.map(|(offset, affinity)| {
                input_caret_candidate(applied, query.expected_target.clone(), offset, affinity)
            }));
        };
        let (Some(source_start), Some(source_end), Some(source_node)) =
            (span.source_start, span.source_end, span.source_node)
        else {
            return Ok(None);
        };
        if source_node != native_node || source_start > source_end {
            return Ok(None);
        }
        let local_cell = query.hit_test.column.saturating_sub(span.column);
        let first_half = is_first_half(&span.text, local_cell, span.width);
        let (source_offset_utf16, affinity) =
            if first_half { (source_start, "leading") } else { (source_end, "trailing") };
        Ok(Some(input_caret_candidate(
            applied,
            query.expected_target.clone(),
            source_offset_utf16,
            affinity,
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::{is_first_half, near_end};

    #[test]
    fn a_letter_starts_on_the_side_it_is_read_from() {
        let halves =
            |text, width| (0..width).map(|cell| is_first_half(text, cell, width)).collect();
        let cases: [(&str, u32, &[bool]); 4] = [
            ("W", 2, &[true, false]),
            ("\u{5e9}", 2, &[false, true]),
            ("\u{5e9}", 1, &[true]),
            ("\u{628}", 3, &[false, true, true]),
        ];
        for (text, width, expected) in cases {
            let found: Vec<bool> = halves(text, width);
            assert_eq!(found, expected, "{text} on {width}");
        }
    }

    #[test]
    fn a_blank_is_beside_the_start_or_the_end_of_the_text_as_it_is_drawn() {
        let latin = [(4, "a", (0, 1)), (5, "b", (1, 2)), (6, "c", (2, 3))];
        // Pixels draw the first letter at the right.
        let hebrew = [(4, "\u{5d2}", (2, 3)), (5, "\u{5d1}", (1, 2)), (6, "\u{5d0}", (0, 1))];
        assert_eq!(near_end(&latin, 1), Some((0, "leading")));
        assert_eq!(near_end(&latin, 9), Some((3, "trailing")));
        assert_eq!(near_end(&hebrew, 1), Some((3, "trailing")));
        assert_eq!(near_end(&hebrew, 9), Some((0, "leading")));
        assert_eq!(near_end(&hebrew[..1], 9), Some((2, "leading")));
        assert_eq!(near_end(&latin[..1], 9), Some((1, "trailing")));
        assert_eq!(near_end(&[], 3), None);
    }
}
