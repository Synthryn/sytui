//! Pointer-motion coalescing at input admission.
//!
//! A drag or a fast hover arrives as one report per cell crossed, often many in a single read.
//! Each report would become its own event and, in the app, its own render; only the newest
//! position of an unbroken run matters, so the older reports of the run are dropped before they
//! take a sequence number. Anything else (a press, a release, a key, a wheel step) ends a run and
//! is always kept.

use sytui_terminal::{InputEvent, MouseAction, MouseEvent, TerminalInputEvent};

fn motion(record: &TerminalInputEvent) -> Option<&MouseEvent> {
    match &record.event {
        InputEvent::Mouse(mouse) if matches!(mouse.action, MouseAction::Motion) => Some(mouse),
        _ => None,
    }
}

fn same_pointer(older: &MouseEvent, newer: &MouseEvent) -> bool {
    older.button == newer.button
        && older.modifiers == newer.modifiers
        && older.encoding == newer.encoding
        && older.coordinate_unit == newer.coordinate_unit
}

/// Drop every motion report that the report right after it supersedes; `offsets` stays parallel
/// to `records`.
pub(super) fn coalesce_pointer_motion(
    records: &mut Vec<TerminalInputEvent>,
    offsets: &mut Vec<Option<u64>>,
) {
    let superseded: Vec<bool> = records
        .iter()
        .zip(records.iter().skip(1))
        .map(|(older, newer)| {
            matches!((motion(older), motion(newer)), (Some(older), Some(newer)) if same_pointer(older, newer))
        })
        .chain(std::iter::once(false))
        .collect();
    if !superseded.contains(&true) {
        return;
    }
    let mut index = 0;
    records.retain(|_| {
        index += 1;
        !superseded[index - 1]
    });
    index = 0;
    offsets.retain(|_| {
        index += 1;
        !superseded[index - 1]
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use sytui_terminal::InputParser;

    fn parse(bytes: &[u8]) -> (Vec<TerminalInputEvent>, Vec<Option<u64>>) {
        let mut parser = InputParser::with_generation(1, "r1").expect("parser");
        let (parsed, offsets) = parser.feed_with_generation_and_offsets(bytes, 1, 1, "r1");
        assert_eq!(parsed.accepted_bytes, bytes.len());
        (parsed.events, offsets)
    }

    fn columns(records: &[TerminalInputEvent]) -> Vec<(bool, u16)> {
        records
            .iter()
            .filter_map(|record| match &record.event {
                InputEvent::Mouse(mouse) => {
                    Some((matches!(mouse.action, MouseAction::Motion), mouse.column))
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_run_of_motion_keeps_only_its_newest_report() {
        let (mut records, mut offsets) =
            parse(b"\x1b[<35;5;4M\x1b[<35;6;4M\x1b[<35;7;4M\x1b[<35;8;4M");
        coalesce_pointer_motion(&mut records, &mut offsets);
        assert_eq!(columns(&records), [(true, 7)]);
        assert_eq!(offsets.len(), records.len());
    }

    #[test]
    fn a_press_between_motion_runs_is_kept_and_splits_them() {
        let (mut records, mut offsets) =
            parse(b"\x1b[<35;5;4M\x1b[<35;6;4M\x1b[<0;6;4M\x1b[<35;7;4M\x1b[<35;8;4M\x1b[<0;8;4m");
        coalesce_pointer_motion(&mut records, &mut offsets);
        assert_eq!(columns(&records), [(true, 5), (false, 5), (true, 7), (false, 7)]);
        assert_eq!(offsets.len(), records.len());
    }

    #[test]
    fn drag_motion_of_different_buttons_is_not_merged() {
        let (mut records, mut offsets) = parse(b"\x1b[<32;5;4M\x1b[<34;6;4M");
        coalesce_pointer_motion(&mut records, &mut offsets);
        assert_eq!(records.len(), 2);
    }

    #[test]
    fn keys_and_wheel_steps_are_never_dropped() {
        let (mut records, mut offsets) = parse(b"jjj\x1b[<65;5;4M\x1b[<65;5;4M");
        let before = records.len();
        coalesce_pointer_motion(&mut records, &mut offsets);
        assert_eq!(records.len(), before);
    }
}
