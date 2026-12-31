//! Suspending and leaving the app, and what the shell writes then.

use super::*;

#[test]
fn suspending_and_resuming_a_tall_footer_keeps_every_line() {
    for height in [8, ROWS] {
        each(|inline| {
            inline.write(4);
            inline.size(height);
            inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
            inline.drain();
            inline.shell("meanwhile", 3);
            inline.terminal.resume().expect("resume");
            inline.place(height);
            inline.check();
            inline.write(2);
            // The suspended footer's copy stays on screen.
            inline.set_rows(3);
            inline.paint(3, None);
            inline.check();
        });
    }
}

#[test]
fn leaving_a_tall_footer_keeps_every_line() {
    for height in [8, ROWS] {
        each(|inline| {
            inline.write(4);
            inline.size(height);
            inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
            inline.drain();
            inline.shell("after", 2);
            inline.check();
        });
    }
}

#[test]
fn leaving_after_a_shrink_puts_what_follows_right_after_the_written_lines() {
    for clear_on_exit in [false, true] {
        each(|inline| {
            inline.write(4);
            inline.size(8);
            inline.size(3);
            inline.terminal.split_footer.as_mut().expect("footer").settings.clear_on_exit =
                clear_on_exit;
            inline.terminal.write_split_footer_exit(false, &AtomicBool::new(false)).expect("exit");
            inline.drain();
            inline.shell("after", 2);
            inline.check();
        });
    }
}

/// Rows an app lays out again after a width change are not looked for above other output.
#[test]
fn a_rewrite_after_resuming_leaves_the_scrollback_alone() {
    each(|inline| {
        inline.write(2);
        let replaced = inline.written[inline.written.len() - 2..].to_vec();
        inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
        inline.drain();
        inline.shell("meanwhile", 2);
        inline.terminal.resume().expect("resume");
        inline.place(3);
        inline
            .terminal
            .rewrite_above(&replaced, &replaced, 0, &AtomicBool::new(false))
            .expect("rewrite");
        inline.drain();
        inline.paint(3, None);
        inline.check();
    });
}

/// `WezTerm` moves a cursor in the first column up with a new width. The app hears of one the shell saw
/// when it is back.
#[test]
fn a_width_that_changed_while_the_shell_had_the_terminal_costs_no_line() {
    for anchor in [false, true] {
        for columns in [COLUMNS - 1, COLUMNS + 1, 25] {
            let mut inline = Inline::new(anchor, 1, Emulated::WezTerm);
            inline.write(1);
            inline.terminal.suspend(&AtomicBool::new(false)).expect("suspend");
            inline.drain();
            inline.shell("shell", 2);
            inline.screen.resize(columns, ROWS);
            inline.terminal.resume().expect("resume");
            inline.terminal.resize(columns, ROWS).expect("resize");
            inline.drain();
            inline.paint(3, None);
            inline.write(1);
            assert_eq!(names(&inline.screen), inline.written, "{anchor}, {columns}");
        }
    }
}
