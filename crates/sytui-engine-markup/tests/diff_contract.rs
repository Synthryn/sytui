//! Diff contract: the unified hunk is a faithful, minimal line edit script of old into new.

use sytui_engine_markup::{MAX_EDITS, diff};

/// Rebuilds both sides from the hunk's markers.
fn sides(patch: &str) -> (Vec<String>, Vec<String>) {
    let (mut old, mut new) = (Vec::new(), Vec::new());
    for line in patch.lines().skip(1) {
        let (marker, text) = line.split_at(1);
        match marker {
            " " => {
                old.push(text.to_owned());
                new.push(text.to_owned());
            }
            "-" => old.push(text.to_owned()),
            other => {
                assert_eq!(other, "+", "every line is context, deleted or inserted");
                new.push(text.to_owned());
            }
        }
    }
    (old, new)
}

fn count(patch: &str, marker: char) -> usize {
    patch.lines().skip(1).filter(|line| line.starts_with(marker)).count()
}

#[test]
fn a_change_in_the_middle_keeps_the_context_and_marks_only_the_edit() {
    let patch = diff("a\nb\nc\nd\n", "a\nb\nX\nd\n");
    assert_eq!(patch, "@@ -1,4 +1,4 @@\n a\n b\n-c\n+X\n d\n");
}

#[test]
fn equal_texts_are_all_context() {
    let patch = diff("a\nb\n", "a\nb");
    assert_eq!(patch, "@@ -1,2 +1,2 @@\n a\n b\n");
}

#[test]
fn empty_sides_use_a_zero_range() {
    assert_eq!(diff("", ""), "");
    assert_eq!(diff("", "a\n"), "@@ -0,0 +1,1 @@\n+a\n");
    assert_eq!(diff("a\n", ""), "@@ -1,1 +0,0 @@\n-a\n");
}

#[test]
fn the_script_is_minimal_and_rebuilds_both_sides() {
    let old = "a\nb\nc\nd\ne\nf\ng";
    let new = "b\nc\nX\ne\nf\ng\nh";
    let patch = diff(old, new);
    let (rebuilt_old, rebuilt_new) = sides(&patch);
    assert_eq!(rebuilt_old.join("\n"), old);
    assert_eq!(rebuilt_new.join("\n"), new);
    // Delete a and d, insert X and h.
    assert_eq!(count(&patch, '-') + count(&patch, '+'), 4);
}

#[test]
fn a_swap_of_far_apart_lines_still_rebuilds() {
    let old = "1\n2\n3\n4\n5\n6";
    let new = "6\n2\n3\n4\n5\n1";
    let (rebuilt_old, rebuilt_new) = sides(&diff(old, new));
    assert_eq!(rebuilt_old.join("\n"), old);
    assert_eq!(rebuilt_new.join("\n"), new);
}

#[test]
fn a_pair_beyond_the_edit_bound_becomes_one_replaced_block() {
    let old: Vec<String> = (0..MAX_EDITS).map(|i| format!("old {i}")).collect();
    let new: Vec<String> = (0..MAX_EDITS).map(|i| format!("new {i}")).collect();
    let patch = diff(&old.join("\n"), &new.join("\n"));
    assert_eq!(count(&patch, '-'), MAX_EDITS);
    assert_eq!(count(&patch, '+'), MAX_EDITS);
    let (rebuilt_old, rebuilt_new) = sides(&patch);
    assert_eq!(rebuilt_old, old);
    assert_eq!(rebuilt_new, new);
}
