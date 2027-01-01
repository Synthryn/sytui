//! A start asks its questions together and judges each answer by itself.

use sytui_terminal::GeometryProbeKind;

use super::super::NativeTerminal;
use super::probes::{
    answer_with, csi_reply, device_attributes, expire_armed_probe, geometry_active,
};

/// Answer as Kitty does: every question by itself, DA1 requests included.
fn answer_like_kitty(terminal: &mut NativeTerminal, written: &str) {
    answer_as(terminal, written, "kitty(0.49.2)", None);
}

/// Answer as a terminal called `name` that ignores the question `ignored`.
pub(super) fn answer_as(
    terminal: &mut NativeTerminal,
    written: &str,
    name: &str,
    ignored: Option<&str>,
) {
    use std::fmt::Write as _;

    let mut replies = String::new();
    let mut cursor = "1;1";
    let mut deleted = false;
    for query in written.split('\x1b') {
        if ignored.is_some_and(|ignored| query.strip_prefix('[') == Some(ignored)) {
        } else if query == "[>q" {
            write!(replies, "\x1bP>|{name}\x1b\\").expect("reply");
        } else if query == "[>c" {
            replies.push_str("\x1b[>1;4000;29c");
        } else if query == "[c" {
            replies.push_str("\x1b[?62;52c");
        } else if let Some(position) = query.strip_prefix('[').and_then(|q| q.strip_suffix('H')) {
            cursor = position;
        } else if query == "[6n" {
            write!(replies, "\x1b[{cursor}R").expect("reply");
        } else if query == "[?2026$p" {
            replies.push_str("\x1b[?2026;2$y");
        } else if query == "[14t" {
            let (rows, columns) = (terminal.session_size().rows, terminal.session_size().columns);
            let (height, width) = (u32::from(rows) * 16, u32::from(columns) * 8);
            write!(replies, "\x1b[4;{height};{width}t").expect("reply");
        } else if query == "[16t" {
            replies.push_str("\x1b[6;16;8t");
        } else if let Some(graphics) = query.strip_prefix("_G") {
            let keys = graphics.split(';').next().unwrap_or_default();
            let key = |name| keys.split(',').find(|key: &&str| key.starts_with(name));
            deleted |= keys.starts_with("a=d");
            if let Some(image) = key("i=") {
                let placement = key("p=").map(|placement| format!(",{placement}"));
                let placement = placement.unwrap_or_default();
                // Kitty repeats the keys of a feature question, which is how it says it knows them.
                let feature = keys.split_once(",e=").map(|(_, keys)| format!(",e={keys}"));
                let feature = feature.unwrap_or_default();
                let frame = if keys.starts_with("a=f") { ",r=1" } else { "" };
                let answer = if deleted && keys.starts_with("a=p") { "ENOENT" } else { "OK" };
                if answer == "OK" && key("q=").is_some() {
                    continue;
                }
                write!(
                    replies,
                    "\x1b_Gi={}{placement}{frame}{feature};{answer}\x1b\\",
                    &image[2..]
                )
                .expect("reply");
            }
        }
    }
    answer_with(terminal, replies.as_bytes());
}

#[test]
fn a_kitty_start_sends_only_the_da1_requests_written_before_it_said_who_it_is() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    let mut all = String::new();
    let mut writes = 0;
    // The identity question went out before the harness dropped its DA1 from the queue.
    terminal.unanswered_da1_probes.push_front(None);
    for _ in 0..32 {
        let written = terminal.take_output(usize::MAX).expect("output");
        if written.is_empty() {
            break;
        }
        let written = String::from_utf8_lossy(&written).into_owned();
        answer_like_kitty(&mut terminal, &written);
        all.push_str(&written);
        writes += 1;
    }
    // Each write costs a round trip on a slow link.
    assert!(writes <= 3, "{writes} question writes: {all:?}");
    for question in ["\x1b[14t", "\x1b[16t", "e=T", "e=p", "o=z", "a=f", "t=t"] {
        assert_eq!(all.matches(question).count(), 1, "{question:?} once: {all:?}");
    }
    assert!(all.contains("f=32"), "the graphics proof ran: {all:?}");
    let requests = all.matches("\x1b[c").count();
    assert!(requests <= 3, "{requests} DA1 requests: {all:?}");
    assert!(
        terminal
            .geometry_probe
            .as_ref()
            .and_then(sytui_terminal::GeometryProbe::window_pixels)
            .is_some()
    );
    assert!(terminal.has_current_cursor_proof());
}

#[test]
fn a_lost_kitty_answer_makes_the_later_questions_go_out_again() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_with(&mut terminal, b"\x1bP>|kitty(0.49.2)\x1b\\");
    let mut written = String::new();
    for _ in 0..8 {
        written = String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("output"))
            .into_owned();
        if written.contains("\x1b[14t") {
            break;
        }
        answer_like_kitty(&mut terminal, &written);
    }
    assert!(written.contains("a=q"), "asked together: {written:?}");
    // The pixel size and everything behind it is lost.
    let (heard, _lost) = written.split_once("\x1b[14t").expect("size question");
    answer_like_kitty(&mut terminal, heard);

    let mut again = String::new();
    for _ in 0..32 {
        let written = String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("output"))
            .into_owned();
        if written.is_empty() {
            if terminal.next_probe_deadline().is_none() {
                break;
            }
            expire_armed_probe(&mut terminal);
            continue;
        }
        answer_like_kitty(&mut terminal, &written);
        again.push_str(&written);
    }
    assert!(again.contains("a=q") && again.contains("a=f"), "asked again: {again:?}");
    assert!(terminal.next_probe_deadline().is_none(), "the start settles");
}

#[test]
fn a_resize_over_an_open_size_query_on_kitty_marks_where_the_old_answers_end() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    answer_with(&mut terminal, b"\x1bP>|kitty(0.49.2)\x1b\\");
    terminal.observe_probe_record(&device_attributes(&terminal)).expect("cursor DA1");
    terminal.observe_probe_record(&csi_reply(&terminal, "y", "2026;2$")).expect("mode reply");
    assert!(geometry_active(&terminal, GeometryProbeKind::WindowPixels));
    let first = terminal.take_output(usize::MAX).expect("first queries");
    let first = String::from_utf8_lossy(&first).into_owned();
    let (_, asked_after_size) = first.split_once("\x1b[14t").expect("size question");

    terminal.resize(100, 30).expect("resize");
    let output = terminal.take_output(usize::MAX).expect("restarted queries");
    assert!(output.starts_with(b"\x1b[c"), "{:?}", String::from_utf8_lossy(&output));
    // The old size arrives first and is not taken for the new one.
    answer_with(&mut terminal, b"\x1b[4;384;640t");
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_none());
    answer_like_kitty(&mut terminal, asked_after_size);
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_none());
    answer_with(&mut terminal, b"\x1b[?62c");
    let mut written = String::from_utf8_lossy(&output[3..]).into_owned();
    for _ in 0..32 {
        answer_like_kitty(&mut terminal, &written);
        written = String::from_utf8_lossy(&terminal.take_output(usize::MAX).expect("output"))
            .into_owned();
    }
    let geometry = terminal.geometry_probe.as_ref().expect("geometry probe");
    assert!(geometry.window_pixels().is_some());
}

#[test]
#[cfg(not(windows))]
fn a_terminal_that_may_ignore_a_question_gets_them_together_each_with_its_own_da1() {
    for ignored in [None, Some("16t")] {
        let mut terminal = NativeTerminal::new_probing_for_test();
        let mut all = String::new();
        let mut writes = 0;
        terminal.unanswered_da1_probes.push_front(None);
        for _ in 0..32 {
            let written = terminal.take_output(usize::MAX).expect("output");
            if written.is_empty() {
                break;
            }
            let written = String::from_utf8_lossy(&written).into_owned();
            answer_as(&mut terminal, &written, "WezTerm 20240203", ignored);
            all.push_str(&written);
            writes += 1;
        }
        assert!(writes <= 3, "{ignored:?}: {writes} question writes: {all:?}");
        for question in ["\x1b[14t", "\x1b[16t", "e=T", "o=z", "a=f", "t=t"] {
            assert_eq!(all.matches(question).count(), 1, "{ignored:?} {question:?}: {all:?}");
        }
        assert!(terminal.next_probe_deadline().is_none(), "{ignored:?}: the start settles");
        assert!(
            terminal
                .kitty_static_probe
                .as_ref()
                .is_some_and(sytui_terminal::KittyStaticProbe::is_complete)
        );
    }
}

/// It draws pictures and names itself neither in the environment nor in an answer.
#[test]
#[cfg(not(windows))]
fn a_terminal_without_a_name_is_asked_for_its_whole_proof_in_one_write_after_a_resize() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal.unanswered_da1_probes.push_front(None);
    for _ in 0..32 {
        let written = terminal.take_output(usize::MAX).expect("output");
        answer_as(&mut terminal, &String::from_utf8_lossy(&written), "", Some(">q"));
    }
    assert!(terminal.next_probe_deadline().is_none(), "the start settles");
    terminal.resize(100, 30).expect("resize");
    let written = terminal.take_output(usize::MAX).expect("output");
    let written = String::from_utf8_lossy(&written);
    for question in ["\x1b[14t", "o=z", "a=f", "t=t"] {
        assert!(written.contains(question), "{question:?}: {written:?}");
    }
}

/// The footer of a Ghostty asks for the cursor in the last corner while the start still asks where it is.
#[test]
fn a_footer_that_asks_for_its_size_leaves_the_start_its_answer() {
    let mut terminal = NativeTerminal::new_probing_for_test();
    terminal
        .enable_split_footer(super::super::SplitFooterSettings { rows: 3, ..Default::default() });
    crate::terminal::split_footer::tests::answer(&mut terminal, "ghostty 1.2.3");
    let challenge = terminal.cursor_probe.as_ref().expect("cursor probe").challenge();
    terminal
        .write_above(&["item".to_owned()], &std::sync::atomic::AtomicBool::new(false))
        .expect("print");
    assert!(terminal.footer_holds_operation(), "the footer has asked");
    let answer = csi_reply(&terminal, "R", &challenge.reply_payload());
    terminal.observe_probe_record(&answer).expect("answer");
    assert!(terminal.has_current_cursor_proof());
}
