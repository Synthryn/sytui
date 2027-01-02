use super::totals::RECOUNTS;
use super::{ChildVtModel, ChildVtModelLimits};
use crate::{ChildVtParser, parse_child_vt};

/// How much of `full` a test sends: Miri runs it thousands of times slower and gets `least`, which
/// still passes the limit under test.
pub(super) const fn amount(full: usize, least: usize) -> usize {
    if cfg!(miri) { least } else { full }
}

fn feed(model: &mut ChildVtModel, output: &str) {
    model.apply_feed(parse_child_vt(output.as_bytes())).expect("child output");
}

fn cell_text(model: &ChildVtModel, column: usize) -> &str {
    model.text_at(0, column).unwrap_or_default()
}

#[test]
fn repeated_marks_stop_growing_a_cell_and_the_child_goes_on() {
    let mut model = ChildVtModel::new(8, 2).expect("model");
    // One parser, as for a child: a repeat takes the character before it.
    let mut parser = ChildVtParser::default();
    let mut send = |model: &mut ChildVtModel, output: &str| {
        model.apply_feed(parser.feed(output.as_bytes())).expect("child output");
    };
    send(&mut model, "a\u{301}");
    for _ in 0..amount(200, 2) {
        send(&mut model, "\x1b[512b");
    }
    assert_eq!(cell_text(&model, 0).len(), 63);
    feed(&mut model, "b");
    assert_eq!(cell_text(&model, 1), "b");
    feed(&mut model, &format!("\x1b[1;3Hx{}", "\u{301}".repeat(amount(1_000, 40))));
    assert_eq!(cell_text(&model, 2).len(), 63);
}

#[test]
fn real_clusters_stay_whole() {
    let mut model = ChildVtModel::new(12, 1).expect("model");
    let kiss =
        "\u{1f469}\u{1f3fd}\u{200d}\u{2764}\u{fe0f}\u{200d}\u{1f48b}\u{200d}\u{1f468}\u{1f3ff}";
    let stack = "\u{f67}\u{f90}\u{fb5}\u{fa8}\u{fb3}\u{fba}\u{fbc}\u{fbb}\u{f82}";
    feed(&mut model, kiss);
    feed(&mut model, stack);
    assert_eq!(cell_text(&model, 0), kiss);
    assert_eq!(cell_text(&model, 2), stack);
}

#[test]
fn at_the_byte_limit_old_history_goes_and_recounts_stay_rare() {
    let limits = ChildVtModelLimits { max_bytes: 4_096, ..ChildVtModelLimits::DEFAULT };
    let mut model = ChildVtModel::with_limits(8, 2, limits).expect("model");
    let line = format!("a{}\r\n", "\u{301}".repeat(30));
    // 67 lines reach the limit.
    for _ in 0..amount(200, 80) {
        feed(&mut model, &line);
    }
    assert!(model.retained_bytes() <= 4_096);
    assert!(model.scrollback_len() > 10);
    RECOUNTS.set(0);
    for _ in 0..100 {
        feed(&mut model, &line);
    }
    // 100 lines are 6 KiB; a quarter of the limit is freed each time it is reached.
    assert!(RECOUNTS.get() <= 8, "recounted {} times", RECOUNTS.get());
}

#[test]
fn scrolling_a_row_heavy_with_combining_marks_adds_no_bytes() {
    let limits = ChildVtModelLimits { max_bytes: 2_048, ..ChildVtModelLimits::DEFAULT };
    let mut model = ChildVtModel::with_limits(2, 2, limits).expect("visible cells");
    feed(&mut model, &format!("a{}", "\u{301}".repeat(amount(1_000, 40))));
    RECOUNTS.set(0);
    feed(&mut model, &"\r\n".repeat(amount(200, 40)));
    assert_eq!(RECOUNTS.get(), 0, "scrolled rows were charged as new bytes");
    assert_eq!(model.retained_bytes(), 63, "the row moves into history whole");
}
