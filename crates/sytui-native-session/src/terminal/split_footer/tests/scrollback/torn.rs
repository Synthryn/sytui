//! Frames of a tall footer that a tmux pane reads while it gets another size.

use super::super::super::bytes;
use super::resizes::doubled;
use super::*;

const TALL: u16 = 10;

/// A reply that takes most of the pane, and the next frame of it, which asks for the pane's size.
fn reply(rows: u16, caret: Option<u16>) -> (Inline, Vec<u8>) {
    let mut inline = Inline::new(false, 20, Emulated::Tmux);
    inline.write(6);
    inline.set_rows(rows);
    inline.paint(rows, caret);
    inline.pass(100);
    let bytes = next_frame(&mut inline, rows, caret);
    (inline, bytes)
}

fn next_frame(inline: &mut Inline, rows: u16, caret: Option<u16>) -> Vec<u8> {
    let frame = inline.composed(rows, caret);
    let bytes = inline.terminal.frame_cells_or_wait(frame.as_bytes()).expect("split footer");
    assert!(bytes.is_empty(), "the frame waits for lines");
    inline.terminal.pass_time_for_test(10);
    inline.terminal.take_output(usize::MAX).expect("output")
}

/// The pane changes between two sequences of a frame, wherever that is, and back once the app has drawn.
fn each_tear(height: u16, caret: Option<u16>, size: (u16, u16), check: impl Fn(usize, &str)) {
    let (columns, rows) = size;
    let mut part = 0;
    loop {
        let (mut inline, bytes) = reply(height, caret);
        if part > bytes.len() {
            break;
        }
        let (head, tail) = bytes.split_at(part);
        inline.screen.apply(head);
        inline.screen.resize(columns, rows);
        inline.read(tail);
        inline.resize(columns, rows);
        inline.paint(height.min(rows), None);
        inline.resize(COLUMNS, ROWS);
        inline.paint(height, caret);
        let at = format!("{height} rows, caret {caret:?}, {part} bytes read before {size:?}");
        assert_eq!(names(&inline.screen), inline.written, "{at}");
        check(doubled(&inline, usize::from(height)), &at);
        part += tail.first().map_or(1, |_| bytes::token_length(tail));
    }
}

/// As tall again, the pane shows all rows it had no room for, and they are erased. A frame asks on eight rows each
/// way at most, and those between two of them may stay, and as many as are below the caret at the end of the frame.
#[test]
fn a_pane_that_gets_shorter_while_it_reads_a_tall_footer_keeps_no_copy_of_it() {
    for height in [TALL, ROWS] {
        for caret in [None, Some(7)] {
            for rows in [8, 4] {
                let most = height.div_ceil(8) + caret.map_or(0, |row| height - 1 - row);
                each_tear(height, caret, (COLUMNS, rows), |left, at| {
                    assert!(left <= usize::from(most), "{at}: {left} rows stayed");
                });
            }
        }
    }
}

/// A narrower pane wraps the rows that were drawn, and has moved half of those it has no room for into the
/// scrollback for good: with its new footer it is as full as before when it is wide again.
#[test]
fn a_pane_that_gets_narrower_while_it_reads_a_tall_footer_keeps_only_what_it_has_no_room_for() {
    for height in [TALL, ROWS] {
        for (columns, rows) in [(30, ROWS), (25, 8)] {
            let most = (2 * height - rows).div_ceil(2);
            each_tear(height, None, (columns, rows), |left, at| {
                assert!(left <= usize::from(most), "{at}: {left} rows stayed");
            });
        }
    }
}

/// tmux wraps the rows in the scrollback too, and takes them back where the pane gets taller.
#[test]
fn rows_a_narrower_pane_had_no_room_for_are_erased_when_they_come_back() {
    for columns in [30, 25, 15] {
        for told in [true, false] {
            let (mut inline, bytes) = reply(TALL, None);
            inline.read(&bytes);
            inline.screen.resize(columns, ROWS);
            if !told {
                // The app draws on before it hears of that.
                let bytes = next_frame(&mut inline, TALL, None);
                inline.read(&bytes);
            }
            inline.resize(columns, ROWS);
            inline.paint(TALL, None);
            inline.resize(COLUMNS, 30);
            inline.paint(TALL, None);
            assert_eq!(names(&inline.screen), inline.written, "{columns} columns, told {told}");
            assert_eq!(doubled(&inline, usize::from(TALL)), 0, "{columns} columns, told {told}");
        }
    }
}

/// An app that lays out a long reply takes in the answers late, though tmux gave them at once. A frame that did not
/// ask after that would leave the rows a shorter pane has no room for once more, and nobody would know.
#[test]
fn a_busy_app_leaves_no_copy_in_a_pane_that_got_shorter_before_it_heard_of_that() {
    for height in [TALL, ROWS] {
        for rows in [8, 4] {
            let (mut inline, mut bytes) = reply(height, None);
            for _ in 0..3 {
                inline.screen.apply(&bytes);
                inline.terminal.pass_time_for_test(60);
                inline.answer_sizes();
                bytes = next_frame(&mut inline, height, None);
            }
            inline.screen.resize(COLUMNS, rows);
            inline.read(&bytes);
            inline.resize(COLUMNS, rows);
            inline.paint(rows, None);
            inline.resize(COLUMNS, ROWS);
            inline.paint(height, None);
            assert_eq!(names(&inline.screen), inline.written, "{height} rows on {rows}");
            assert_eq!(doubled(&inline, usize::from(height)), 0, "{height} rows on {rows}");
        }
    }
}
